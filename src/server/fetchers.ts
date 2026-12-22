import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeStream } from 'node:stream/web';
import { assetFilename, captureUrl, imageDataPrefix, imageExtension } from '../core/sourceFetchCore.ts';

export * from '../core/sourceUrlParsers.ts';

export interface FetchOptions {
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
}

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_METADATA_BYTES = 4 * 1024 * 1024;

export async function ensureDirectory(dir: string) {
  await mkdir(dir, { recursive: true });
  if (!(await lstat(dir)).isDirectory()) throw new Error('Expected a directory, not a symbolic link');
}

export async function atomicWriteFile(path: string, data: string | Uint8Array) {
  const temp = join(dirname(path), '.' + randomUUID() + '.tmp');
  const file = await open(temp, 'wx');
  try {
    try {
      await file.writeFile(data);
    } finally {
      await file.close();
    }
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

async function saveImage(bytes: Uint8Array, assetsDir: string, ext: string) {
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
  const name = assetFilename(hash, ext);
  await ensureDirectory(assetsDir);
  await atomicWriteFile(join(assetsDir, name), bytes);
  return '/content/assets/' + name;
}

export async function saveBase64ImageAsset(dataUrl: string, assetsDir: string, _filenameHint?: string) {
  if (typeof dataUrl !== 'string' || dataUrl.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3) + 32) {
    throw new TypeError('Image exceeds 10 MiB');
  }
  const prefix = imageDataPrefix(dataUrl, 'server');
  const encoded = prefix && dataUrl.slice(prefix[0].length);
  if (!prefix || !encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new TypeError('Invalid image data URL');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > MAX_IMAGE_BYTES || bytes.toString('base64') !== encoded) {
    throw new TypeError('Invalid or oversized base64');
  }
  // Ignore the clipboard filename. Both name and extension come from the content.
  const ext = imageExtension(bytes, prefix[1], 'server');
  if (!ext) throw new TypeError('Invalid or mismatched image');
  return saveImage(bytes, assetsDir, ext);
}

// Check the actual address selected for the socket, including on each redirect and OG image.
const blocked = new BlockList();
for (const [ip, mask] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16],
  ['224.0.0.0', 3],
] as const) blocked.addSubnet(ip, mask);
blocked.addSubnet('::', 127, 'ipv6');
blocked.addSubnet('fc00::', 7, 'ipv6');
blocked.addSubnet('fe80::', 10, 'ipv6');
blocked.addSubnet('ff00::', 8, 'ipv6');

// macOS DNS proxies can synthesize these addresses for domain lookups only.
const dnsProxy = new BlockList();
dnsProxy.addSubnet('198.18.0.0', 15);

function isBlocked(address: string, allowDnsProxy = false) {
  const family = isIP(address) === 6 ? 'ipv6' : 'ipv4';
  return blocked.check(address, family) || (!allowDnsProxy && dnsProxy.check(address, family));
}

function canUseDnsProxy(host: string) {
  const name = host.replace(/\.$/, '');
  return !isIP(name) && name.length <= 253 && name.includes('.') &&
    name.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

function publicRequest(url: string, init: RequestInit) {
  const get = url.startsWith('https:') ? httpsGet : httpGet;
  return new Promise<{ url: string; status: number; headers: Headers; body: NodeStream<Uint8Array> | null }>((resolve, reject) => {
    get(url, {
      headers: { 'User-Agent': 'Inspiration-Storyboard/1.0', Accept: '*/*' },
      signal: init.signal ?? undefined,
      lookup(host, options, done) {
        lookup(host, { ...options, all: true }, (error, addresses) => {
          if (error) return done(error, '');
          const allowProxy = canUseDnsProxy(host);
          const safe = addresses.filter(entry => !isBlocked(entry.address, allowProxy));
          if (!safe.length) return done(new Error('Private address'), '');
          if (options.all) return done(null, safe);
          done(null, safe[0].address, safe[0].family);
        });
      },
    }, res => {
      const status = res.statusCode ?? 500;
      const headers = new Headers();
      for (const key of ['location', 'content-type', 'content-length']) {
        const value = res.headers[key];
        if (typeof value === 'string') headers.set(key, value);
      }
      if (status !== 200) res.destroy();
      resolve({ url, status, headers, body: status === 200 ? Readable.toWeb(res) : null });
    }).on('error', reject);
  });
}

export function fetchUrlToInboxItem(url: string, assetsDir: string, options: FetchOptions = {}) {
  const request = options.fetchImpl ?? publicRequest;
  return captureUrl(url, randomUUID(), 'server', {
    saveImage: (bytes, ext) => saveImage(bytes, assetsDir, ext),
    async request(target, image, signal) {
      const host = target.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
      if (isIP(host) && isBlocked(host)) throw new TypeError('Expected a public HTTP URL');
      const limit = image ? MAX_IMAGE_BYTES : MAX_METADATA_BYTES;
      const response = await request(target.href, { redirect: 'manual', signal });
      const { status, headers, url, body } = response;
      if (status !== 200 || !body || Number(headers.get('content-length')) > limit) {
        await body?.cancel();
        if (status === 200) throw new Error('Remote resource unavailable');
        return { status, headers, bytes: Buffer.alloc(0), text: '' };
      }
      const reader = body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > limit) {
          await reader.cancel();
          throw new Error('Remote resource too large');
        }
        chunks.push(chunk.value);
      }
      const bytes = Buffer.concat(chunks);
      return { status, headers, url, bytes, get text() { return bytes.toString('utf8'); } };
    },
  });
}
