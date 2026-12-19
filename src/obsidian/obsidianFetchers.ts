import type { PasteImageInput } from '../api/storageAdapter';
import { isHttpUrl, isRecord, isSourceKind } from '../core/types';
import type { InboxItem, SourceKind, XPostData } from '../core/types';
import { count, detectSourceKind, hostname, list, parseGitHubUrl, parseXUrl, text, xHosts } from '../core/sourceUrlParsers';

export { count, detectSourceKind, hostname, list, parseGitHubUrl, parseXUrl, text, xHosts };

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

function matches(bytes: Uint8Array, offset: number, signature: string) {
  for (let i = 0; i < signature.length; i++) {
    if (bytes[offset + i] !== signature.charCodeAt(i)) return false;
  }
  return true;
}

function findMarker(bytes: Uint8Array, start: number, marker: string) {
  const first = marker.charCodeAt(0);
  for (let i = bytes.indexOf(first, start); i !== -1; i = bytes.indexOf(first, i + 1)) {
    if (matches(bytes, i, marker)) return i;
  }
  return -1;
}

function isWebP(bytes: Uint8Array, view: DataView) {
  if (bytes.length <= 20 || !matches(bytes, 0, 'RIFF') || !matches(bytes, 8, 'WEBPVP8') ||
    ![0x20, 0x4c, 0x58].includes(bytes[15])) return false;
  const end = view.getUint32(4, true) + 8;
  if (end === bytes.length) return view.getUint32(16, true) <= bytes.length - 20;
  if (Math.abs(end - bytes.length) !== 1) return false;
  // An odd final chunk may omit its pad byte from either the file or the RIFF size.
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = view.getUint32(offset + 4, true);
    const chunkEnd = offset + 8 + size;
    if (size % 2 && chunkEnd === Math.min(end, bytes.length)) {
      return chunkEnd === bytes.length || bytes[chunkEnd] === 0;
    }
    offset = chunkEnd + size % 2;
  }
  return false;
}

function imageType(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (bytes.length >= 57 && matches(bytes, 0, '\x89PNG\r\n\x1a\n\0\0\0\rIHDR') &&
    view.getUint32(16) && view.getUint32(20) && findMarker(bytes, 33, 'IDAT') >= 0 &&
    matches(bytes, bytes.length - 12, '\0\0\0\0IEND\xae\x42\x60\x82')) return 'png';
  if (bytes.length >= 20 && matches(bytes, 0, '\xff\xd8\xff')) {
    const scan = findMarker(bytes, 0, '\xff\xda');
    if (scan >= 0 && findMarker(bytes, scan + 2, '\xff\xd9') >= 0) return 'jpeg';
  }
  if (bytes.length >= 26 && (matches(bytes, 0, 'GIF87a') || matches(bytes, 0, 'GIF89a')) &&
    view.getUint16(6, true) && view.getUint16(8, true) && bytes.includes(0x2c, 13) && bytes.at(-1) === 0x3b) return 'gif';
  if (isWebP(bytes, view)) return 'webp';
  return null;
}

function imageExtension(bytes: Uint8Array, mime?: string) {
  const type = imageType(bytes);
  if (mime === 'image/jpg' || mime === 'image/pjpeg') mime = 'image/jpeg';
  if (!type || (mime && mime !== 'application/octet-stream' && mime !== 'image/' + type)) return;
  return type === 'jpeg' ? 'jpg' : type;
}

export function decodeDataUrlImage(dataUrl: string) {
  const invalid = new TypeError('Invalid image data URL. Paste a base64 PNG, JPEG, WebP or GIF.');
  if (typeof dataUrl !== 'string') throw invalid;
  const prefix = /^data:(image\/(?:png|jpeg|jpg|pjpeg|webp|gif));base64,/.exec(dataUrl);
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
  const ext = imageExtension(bytes, prefix[1]);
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
    const location = headers.get('location');
    if (location && [301, 302, 303, 307, 308].includes(response.status)) {
      url = publicUrl(location, url.href);
      continue;
    }
    if (response.status !== 200) throw new HttpError(response.status);
    const mime = headers.get('content-type')?.split(';')[0].trim().toLowerCase();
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

const entities = new Map(Object.entries({
  amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©',
}));

function decodeEntities(value: string) {
  return value.replace(/&(#[0-9]+|#x[0-9a-f]+|\w+);/gi, (whole, key: string) => {
    if (!key.startsWith('#')) return entities.get(key.toLowerCase()) ?? whole;
    const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : whole;
  }).trim();
}

// Read inert text only. Creating a live HTML document could trigger unguarded image requests.
function openGraph(html: string) {
  const meta = new Map<string, string>();
  const page = html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  for (const [tag] of page.matchAll(/<meta\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attrs = new Map<string, string>();
    for (const [, key, double, single, bare] of tag.matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attrs.set(key.toLowerCase(), double ?? single ?? bare);
    }
    const key = (attrs.get('property') || attrs.get('name'))?.toLowerCase();
    const value = attrs.get('content');
    if (key && value && !meta.has(key)) meta.set(key, decodeEntities(value));
  }
  return {
    title: meta.get('og:title') || meta.get('twitter:title') ||
      decodeEntities(/<title\b[^>]*>([^<]*)<\/title>/i.exec(page)?.[1] ?? ''),
    description: meta.get('og:description') || meta.get('description') || meta.get('twitter:description'),
    image: meta.get('og:image') || meta.get('og:image:secure_url') || meta.get('twitter:image') || meta.get('twitter:image:src'),
  };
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
      const ext = imageExtension(bytes, image.mime);
      if (ext) {
        const hash = await sha256(bytes);
        const path = byHash.get(hash) ?? await saveAsset(bytes, ext, hash, deps);
        byHash.set(hash, path);
        byUrl.set(url.href, path);
        return path;
      }
    }
    item.notes = 'Some images failed to download. Try pasting a screenshot.';
    byUrl.set(url.href, undefined);
  };
}

type CacheImage = ReturnType<typeof imageCache>;

function imageUrl(value: unknown): string {
  while (isRecord(value)) {
    if (value.type === 'video' || value.type === 'gif') return text(value.thumbnail_url);
    if (!isRecord(value.media_info)) {
      return text(value.thumbnail_url) || text(value.original_img_url) || text(value.media_url_https) || text(value.url);
    }
    value = value.media_info;
  }
  return text(value);
}

function postText(tweet: Record<string, unknown>, article: Record<string, unknown> | undefined, preview: string) {
  const caption = text(tweet.full_text) || text(tweet.text);
  if (!article) return caption;
  const blocks = isRecord(article.content) ? article.content.blocks : undefined;
  const paragraphs = list(blocks).map(block => isRecord(block) ? text(block.text) : '').filter(Boolean);
  const fullText = paragraphs.join('\n\n') || text(article.full_text) || text(article.fullText);
  if (fullText) return fullText;
  if (preview && (Array.isArray(blocks) || !caption || /^https?:\/\/t\.co\/\S+$/.test(caption))) return preview;
  return caption;
}

async function captureX(
  { handle, tweetId }: NonNullable<ReturnType<typeof parseXUrl>>, cache: CacheImage, deps: ObsidianFetcherDeps,
) {
  const { tweet } = await metadata('https://api.fxtwitter.com/' + handle + '/status/' + tweetId, deps);
  if (!isRecord(tweet) || (tweet.id !== undefined && String(tweet.id) !== tweetId)) {
    throw new Error('Could not find the requested X post.');
  }
  const author = isRecord(tweet.author) ? tweet.author : {};
  const article = isRecord(tweet.article) ? tweet.article : undefined;
  const media = isRecord(tweet.media) ? tweet.media : {};
  const cover = imageUrl(article?.cover_media);
  const urls = new Set<string>();
  for (const group of [media.photos, media.all, media.videos, article?.media_entities]) {
    for (const entry of list(group)) {
      if (urls.size === 4) break;
      const url = imageUrl(entry);
      if (url && url !== cover) urls.add(url);
    }
  }

  const name = text(author.screen_name) || handle;
  const previewText = text(article?.preview_text);
  const body = postText(tweet, article, previewText);
  if (!body && !text(article?.title) && !urls.size) throw new Error('The X post is empty.');
  const avatar = text(author.avatar_url);
  // Reject unsafe targets before writing any other asset from this post.
  for (const url of [avatar, cover, ...urls]) if (url) publicUrl(url);
  const date = new Date(count(tweet.created_timestamp) * 1000);
  const xData: XPostData = {
    tweetId, handle: name, authorName: text(author.name) || name,
    verified: author.verified === true || (isRecord(author.verification) && author.verification.verified === true),
    text: body,
    createdAt: text(tweet.created_at) || (date.getTime() ? date.toISOString() : ''),
    metrics: {
      replies: count(tweet.replies), reposts: count(tweet.retweets),
      likes: count(tweet.likes), views: count(tweet.views),
    },
    avatarAsset: await cache(avatar),
    mediaAssets: [],
  };
  if (article) xData.article = { title: text(article.title), previewText, coverAsset: await cache(cover) };
  for (const url of urls) {
    const asset = await cache(url);
    if (asset && !xData.mediaAssets.includes(asset)) xData.mediaAssets.push(asset);
  }
  return {
    title: xData.article?.title || body.split('\n')[0].slice(0, 120) || '@' + name,
    thumbnailAsset: xData.article?.coverAsset ?? xData.mediaAssets[0], xData,
  };
}

async function capturePage(url: string, cache: CacheImage, deps: ObsidianFetcherDeps) {
  const page = await download(url, deps);
  const { title, description, image } = openGraph(responseText(page.response));
  if (!title && !description && !image) throw new Error('The page has no readable title, description or preview.');
  return { title: title || url, description, thumbnailAsset: await cache(image, page.url) };
}

async function captureGitHub(
  { owner, repo }: NonNullable<ReturnType<typeof parseGitHubUrl>>, cache: CacheImage, deps: ObsidianFetcherDeps,
) {
  const path = owner + '/' + repo;
  let data;
  try {
    data = await metadata('https://api.github.com/repos/' + path, deps);
  } catch (error) {
    if (!(error instanceof HttpError) || ![403, 429].includes(error.status)) throw error;
    const page = await capturePage('https://github.com/' + path, cache, deps);
    return {
      ...page,
      githubData: { owner, repo, description: page.description ?? '', stars: 0, ogAsset: page.thumbnailAsset },
      notes: 'GitHub API access was limited. Repository statistics are unavailable.',
    };
  }
  if (!text(data.full_name) && !text(data.name)) throw new Error('Could not find the GitHub repository.');
  const description = text(data.description);
  const topics = list(data.topics).map(text).filter(Boolean);
  const ogAsset = await cache('https://opengraph.githubassets.com/1/' + path);
  return {
    title: text(data.full_name) || path, thumbnailAsset: ogAsset, description, tags: topics,
    githubData: {
      owner, repo, description, topics, ogAsset, stars: count(data.stargazers_count),
      forks: count(data.forks_count), language: text(data.language) || undefined,
    },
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
  const cache = imageCache(item, deps);
  const post = parseXUrl(url);
  if (post) return Object.assign(item, await captureX(post, cache, deps));
  const repo = parseGitHubUrl(url);
  if (repo) return Object.assign(item, await captureGitHub(repo, cache, deps));

  Object.assign(item, await capturePage(url, cache, deps));
  if (item.sourceKind === 'pinterest') {
    item.pinterestData = { description: item.description, imageAsset: item.thumbnailAsset };
  }
  return item;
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
