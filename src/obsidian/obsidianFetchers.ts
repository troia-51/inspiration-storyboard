import type { PasteImageInput } from '../api/storageAdapter';
import { isHttpUrl, isRecord, isSourceKind } from '../core/types';
import type { InboxItem, SourceKind } from '../core/types';
import { detectSourceKind, text } from '../core/sourceUrlParsers';
import { captureSource, imageDataPrefix, imageExtension, imageFailureNote, redirectLocation, responseMime } from '../core/sourceFetchCore';

export * from '../core/sourceUrlParsers';

interface UrlResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
  json?: unknown;
  arrayBuffer: ArrayBuffer;
}

export interface ObsidianFetcherDeps {
  requestUrl: (req: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    throw?: boolean;
  }) => Promise<UrlResponse>;
  /** Reuse the file for this hash if a previous capture already saved it in the vault. */
  saveBinaryAsset: (bytes: Uint8Array, ext: string, hashHex: string) => Promise<string>;
}

const MAX_BYTES = 12 * 1024 * 1024;

function checkSize(size: number) {
  if (size > MAX_BYTES) throw new RangeError('File exceeds the 12 MiB limit.');
}

// SHA-256 (FIPS 180-4) for WebViews where SubtleCrypto is unavailable.
const roundConstants = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function rotateRight(x: number, bits: number) {
  return (x >>> bits) | (x << (32 - bits));
}

function sha256Fallback(bytes: Uint8Array) {
  const state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const words = new Uint32Array(64);
  const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const tailStart = bytes.length - bytes.length % 64;
  const tail = new Uint8Array(bytes.length % 64 < 56 ? 64 : 128);
  tail.set(bytes.subarray(tailStart));
  tail[bytes.length % 64] = 0x80;
  const padding = new DataView(tail.buffer);
  // The 12 MiB bound keeps the bit length in the low 32 bits.
  padding.setUint32(tail.length - 4, bytes.length * 8);

  for (let offset = 0; offset < tailStart + tail.length; offset += 64) {
    const view = offset < tailStart ? input : padding;
    const start = offset < tailStart ? offset : offset - tailStart;
    for (let i = 0; i < 16; i++) words[i] = view.getUint32(start + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = words[i - 15], y = words[i - 2];
      const s0 = rotateRight(x, 7) ^ rotateRight(x, 18) ^ (x >>> 3);
      const s1 = rotateRight(y, 17) ^ rotateRight(y, 19) ^ (y >>> 10);
      words[i] = words[i - 16] + s0 + words[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, h] = state;
    for (let i = 0; i < 64; i++) {
      const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const t1 = h + sum1 + ((e & f) ^ (~e & g)) + roundConstants[i] + words[i];
      const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const t2 = sum0 + ((a & b) ^ (a & c) ^ (b & c));
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    const block = [a, b, c, d, e, f, g, h];
    for (let i = 0; i < 8; i++) state[i] += block[i];
  }
  return Array.from(state, word => word.toString(16).padStart(8, '0')).join('');
}

async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  if (globalThis.crypto?.subtle?.digest) {
    try {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    } catch {
      // A WebView may expose the API but deny its use in the current context.
    }
  }
  return sha256Fallback(bytes);
}

export function decodeDataUrlImage(dataUrl: string) {
  const invalid = new TypeError('Invalid image data URL. Paste a base64 PNG, JPEG, WebP or GIF.');
  if (typeof dataUrl !== 'string') throw invalid;
  const prefix = imageDataPrefix(dataUrl, 'vault');
  if (!prefix) throw invalid;
  const encoded = dataUrl.slice(prefix[0].length);
  if (encoded.length > 4 * Math.ceil(MAX_BYTES / 3)) throw new RangeError('Image exceeds the 12 MiB limit.');
  let binary: string;
  try {
    binary = atob(encoded);
  } catch {
    throw invalid;
  }
  if (!binary || btoa(binary) !== encoded) throw invalid;
  checkSize(binary.length);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  const ext = imageExtension(bytes, prefix[1], 'vault');
  if (!ext) throw new TypeError('Invalid image or mismatched image type.');
  return { bytes, ext };
}

function blockedHost(host: string) {
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  // URL canonicalizes shortened, octal and hexadecimal IPv4 addresses and compresses IPv6.
  if (host.startsWith('[')) {
    const ip = host.slice(1, -1);
    if (ip === '::' || ip === '::1' || /^(?:f[cd][\da-f]{2}|fe[89ab][\da-f]|ff[\da-f]{2}):/.test(ip)) return true;
    const mapped = /^::(?:ffff:)?([\da-f]{1,4}):([\da-f]{1,4})$/.exec(ip);
    if (!mapped) return false;
    const high = parseInt(mapped[1], 16), low = parseInt(mapped[2], 16);
    host = [high >> 8, high & 255, low >> 8, low & 255].join('.');
  }
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
  const [a, b] = host.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19));
}

function publicUrl(input: string, base?: string) {
  const invalid = new TypeError('Blocked URL. Use a public HTTP or HTTPS URL without credentials.');
  if (!base && !isHttpUrl(input)) throw invalid;
  let url: URL;
  try {
    url = new URL(input, base);
  } catch {
    throw invalid;
  }
  if (!isHttpUrl(url.href) || blockedHost(url.hostname.replace(/\.+$/, ''))) throw invalid;
  return url;
}

class HttpError extends Error {
  constructor(readonly status: number) {
    super('The site blocked the request or is unavailable (HTTP ' + status + ').');
  }
}

async function request(url: string, deps: ObsidianFetcherDeps) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      deps.requestUrl({ url, method: 'GET', headers: { 'User-Agent': 'Inspiration-Storyboard/1.0', Accept: '*/*' }, throw: false }),
      new Promise<never>((_, reject) => { timer = setTimeout(reject, 15_000); }),
    ]);
  } catch {
    throw new Error('Could not reach the site. Check your internet connection or try again later.');
  } finally {
    clearTimeout(timer);
  }
}

// requestUrl buffers the body. DNS and any redirects followed internally belong to the transport.
async function download(input: string, deps: ObsidianFetcherDeps) {
  let url = publicUrl(input);
  for (let redirects = 0; redirects <= 5; redirects++) {
    const response = await request(url.href, deps);
    const headers = new Headers(response.headers);
    checkSize(Number(headers.get('content-length')));
    checkSize(response.arrayBuffer.byteLength);
    const location = redirectLocation(response.status, headers);
    if (location) {
      url = publicUrl(location, url.href);
      continue;
    }
    if (response.status !== 200) throw new HttpError(response.status);
    const mime = responseMime(headers);
    return { response, url: url.href, mime };
  }
  throw new Error('The site redirected too many times.');
}

function responseText(response: UrlResponse) {
  const body = response.text;
  checkSize(body.length);
  if (body.length > MAX_BYTES / 3) checkSize(new TextEncoder().encode(body).byteLength);
  return body;
}

async function metadata(url: string, deps: ObsidianFetcherDeps) {
  const { response } = await download(url, deps);
  const body = responseText(response);
  try {
    const data: unknown = response.json ?? JSON.parse(body);
    if (isRecord(data)) return data;
  } catch {
    // Obsidian may parse JSON lazily. Keep raw response details out of user-facing errors.
  }
  throw new Error('The site returned invalid metadata.');
}

async function saveAsset(bytes: Uint8Array, ext: string, hash: string, deps: ObsidianFetcherDeps) {
  try {
    const path = await deps.saveBinaryAsset(bytes, ext, hash);
    if (path?.trim()) return path;
  } catch {
    // The vault error may contain a private filesystem path.
  }
  throw new Error('Could not save the image in your vault. Check the attachment folder and available space.');
}

function imageCache(item: InboxItem, deps: ObsidianFetcherDeps) {
  const byUrl = new Map<string, string | undefined>();
  const byHash = new Map<string, string>();
  return async (input?: string, base?: string) => {
    if (!input) return;
    const url = publicUrl(input, base);
    url.hash = '';
    if (byUrl.has(url.href)) return byUrl.get(url.href);
    let image;
    try {
      image = await download(url.href, deps);
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 404) throw error;
    }
    if (image) {
      const bytes = new Uint8Array(image.response.arrayBuffer);
      const ext = imageExtension(bytes, image.mime, 'vault');
      if (ext) {
        const hash = await sha256(bytes);
        const path = byHash.get(hash) ?? await saveAsset(bytes, ext, hash, deps);
        byHash.set(hash, path);
        byUrl.set(url.href, path);
        return path;
      }
    }
    item.notes = imageFailureNote;
    byUrl.set(url.href, undefined);
  };
}

function newItem(sourceKind: SourceKind, title: string, url?: string): InboxItem {
  const id = globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  return { id, sourceKind, title, url, tags: [], createdAt: new Date().toISOString() };
}

export async function captureUrlInObsidian(rawUrl: string, deps: ObsidianFetcherDeps): Promise<InboxItem> {
  const url = text(rawUrl);
  publicUrl(url);
  const item = newItem(detectSourceKind(url), url, url);
  return Object.assign(item, await captureSource(url, item.sourceKind, 'vault', {
    metadata: input => metadata(input, deps), cacheImage: imageCache(item, deps), checkImageUrl: publicUrl,
    isRepositoryRateLimit: error => error instanceof HttpError && [403, 429].includes(error.status),
    async page(input) {
      const page = await download(input, deps);
      return { html: responseText(page.response), url: page.url };
    },
  }));
}

export async function captureImageInObsidian(input: PasteImageInput, deps: ObsidianFetcherDeps): Promise<InboxItem> {
  const { dataUrl, caption, sourceKind = 'screenshot' } = input;
  if ((caption !== undefined && typeof caption !== 'string') ||
    (input.url !== undefined && typeof input.url !== 'string') || !isSourceKind(sourceKind)) {
    throw new TypeError('Invalid screenshot.');
  }
  const url = input.url?.trim() || undefined;
  if (url) publicUrl(url);
  const { bytes, ext } = decodeDataUrlImage(dataUrl);
  const imageAsset = await saveAsset(bytes, ext, await sha256(bytes), deps);
  return {
    ...newItem(sourceKind, caption?.trim() || 'Screenshot', url),
    thumbnailAsset: imageAsset, screenshotData: { imageAsset, caption },
  };
}
