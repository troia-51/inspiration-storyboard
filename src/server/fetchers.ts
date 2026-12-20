import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeStream } from 'node:stream/web';
import { isHttpUrl, isRecord } from '../core/types.ts';
import type { InboxItem } from '../core/types.ts';
import { detectSourceKind } from '../core/sourceUrlParsers.ts';
import { assetFilename, captureSource, imageDataPrefix, imageExtension, imageFailureNote, redirectLocation, responseMime } from '../core/sourceFetchCore.ts';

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

async function saveImage(bytes: Buffer, assetsDir: string, mime: string | null) {
  const ext = imageExtension(bytes, mime, 'server');
  if (!ext) throw new TypeError('Invalid or mismatched image');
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
  return saveImage(bytes, assetsDir, prefix[1]);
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

function assertPublicUrl(url: URL) {
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!isHttpUrl(url.href) || host === 'localhost' || host.endsWith('.localhost') ||
    host.endsWith('.local') || (isIP(host) && isBlocked(host))) throw new TypeError('Expected a public HTTP URL');
}

// assertPublicUrl has already rejected localhost and .local names.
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

async function download(input: string, limit: number, options: FetchOptions) {
  const request = options.fetchImpl ?? publicRequest;
  const signal = AbortSignal.timeout(15_000);
  let url = new URL(input);
  for (let redirects = 0; redirects <= 5; redirects++) {
    assertPublicUrl(url);
    const response = await request(url.href, { redirect: 'manual', signal });
    const location = redirectLocation(response.status, response.headers);
    if (location) {
      await response.body?.cancel();
      url = new URL(location, url);
      continue;
    }
    if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel();
      throw new Error('Remote resource unavailable');
    }
    const reader = response.body.getReader();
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
    const mime = responseMime(response.headers) ?? null;
    return { bytes: Buffer.concat(chunks), url: response.url || url.href, mime };
  }
  throw new Error('Too many redirects');
}

async function metadata(url: string, options: FetchOptions) {
  const { bytes } = await download(url, MAX_METADATA_BYTES, options);
  const data: unknown = JSON.parse(bytes.toString('utf8'));
  if (!isRecord(data)) throw new Error('Invalid metadata');
  return data;
}

export async function fetchUrlToInboxItem(url: string, assetsDir: string, options: FetchOptions = {}): Promise<InboxItem> {
  if (!isHttpUrl(url)) throw new TypeError('Invalid HTTP URL');
  const sourceKind = detectSourceKind(url);
  const item: InboxItem = {
    id: randomUUID(), url, sourceKind, title: url, tags: [], createdAt: new Date().toISOString(),
  };
  async function cacheImage(input: string, base?: string) {
    if (!input) return;
    try {
      const { bytes, mime } = await download(new URL(input, base).href, MAX_IMAGE_BYTES, options);
      return await saveImage(bytes, assetsDir, mime);
    } catch {
      item.notes = imageFailureNote;
    }
  }
  try {
    Object.assign(item, await captureSource(url, sourceKind, 'server', {
      metadata: input => metadata(input, options), cacheImage,
      // In server JSON, page metadata precedes any warning added while the preview downloads.
      onPageMetadata: fields => { Object.assign(item, fields); },
      async page(input) {
        const page = await download(input, MAX_METADATA_BYTES, options);
        return { html: page.bytes.toString('utf8'), url: page.url };
      },
    }));
  } catch {
    // Never save error messages from the network or filesystem into a shareable card.
    item.notes = 'We saved the link but could not load the page. Paste text or a screenshot to add context.';
  }
  return item;
}
