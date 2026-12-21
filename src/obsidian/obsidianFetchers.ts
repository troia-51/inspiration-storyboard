import type { PasteImageInput } from '../api/storageAdapter';
import { isSourceKind } from '../core/types';
import type { InboxItem } from '../core/types';
import { captureUrl, imageDataPrefix, imageExtension, publicUrl } from '../core/sourceFetchCore';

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

function responseText(response: UrlResponse) {
  const body = response.text;
  checkSize(body.length);
  if (body.length > MAX_BYTES / 3) checkSize(new TextEncoder().encode(body).byteLength);
  return body;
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

function newId() {
  return globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
}

export function captureUrlInObsidian(rawUrl: string, deps: ObsidianFetcherDeps): Promise<InboxItem> {
  const byHash = new Map<string, string>();
  return captureUrl(rawUrl, newId(), 'vault', {
    async request(url) {
      const response = await request(url.href, deps);
      const headers = new Headers(response.headers);
      checkSize(Number(headers.get('content-length')));
      checkSize(response.arrayBuffer.byteLength);
      return {
        status: response.status, headers, bytes: new Uint8Array(response.arrayBuffer),
        get text() { return responseText(response); },
        get json() { return response.json; },
      };
    },
    async saveImage(bytes, ext) {
      const hash = await sha256(bytes);
      const path = byHash.get(hash) ?? await saveAsset(bytes, ext, hash, deps);
      byHash.set(hash, path);
      return path;
    },
  });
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
    id: newId(), sourceKind, title: caption?.trim() || 'Screenshot', url, tags: [], createdAt: new Date().toISOString(),
    thumbnailAsset: imageAsset, screenshotData: { imageAsset, caption },
  };
}
