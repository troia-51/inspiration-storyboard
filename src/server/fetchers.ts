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
import type { InboxItem, XPostData } from '../core/types.ts';
import { count, detectSourceKind, hostname, list, parseGitHubUrl, parseXUrl, text, xHosts } from '../core/sourceUrlParsers.ts';

export { count, detectSourceKind, hostname, list, parseGitHubUrl, parseXUrl, text, xHosts };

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

function isWebP(bytes: Buffer) {
  if (bytes.length <= 20 || bytes.toString('latin1', 0, 4) !== 'RIFF' ||
    !/^WEBPVP8[ LX]$/.test(bytes.toString('latin1', 8, 16))) return false;
  const end = bytes.readUInt32LE(4) + 8;
  if (end === bytes.length) return bytes.readUInt32LE(16) <= bytes.length - 20;
  if (Math.abs(end - bytes.length) !== 1) return false;
  // Some encoders omit the final odd chunk's pad byte from the size or the file.
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4);
    const chunkEnd = offset + 8 + size;
    if (size % 2 && chunkEnd === Math.min(end, bytes.length)) {
      return chunkEnd === bytes.length || bytes[chunkEnd] === 0;
    }
    offset = chunkEnd + size % 2;
  }
  return false;
}

function imageType(bytes: Buffer) {
  if (bytes.length >= 57 && bytes.toString('hex', 0, 16) === '89504e470d0a1a0a0000000d49484452' &&
    bytes.readUInt32BE(16) && bytes.readUInt32BE(20) && bytes.includes('IDAT', 33) &&
    bytes.toString('hex', bytes.length - 12) === '0000000049454e44ae426082') return 'png';
  if (bytes.length >= 20 && bytes.toString('hex', 0, 3) === 'ffd8ff') {
    const scan = bytes.indexOf(Buffer.from([0xff, 0xda]));
    if (scan >= 0 && bytes.includes(Buffer.from([0xff, 0xd9]), scan + 2)) return 'jpeg';
  }
  if (bytes.length >= 26 && /^GIF8[79]a/.test(bytes.toString('latin1', 0, 6)) &&
    bytes.readUInt16LE(6) && bytes.readUInt16LE(8) && bytes.includes(0x2c, 13) && bytes.at(-1) === 0x3b) return 'gif';
  if (isWebP(bytes)) return 'webp';
  if (bytes.length >= 16 && /^ftypavi[fs]$/.test(bytes.toString('latin1', 4, 12)) &&
    bytes.readUInt32BE(0) >= 16 && bytes.readUInt32BE(0) <= bytes.length) return 'avif';
  return null;
}

async function saveImage(bytes: Buffer, assetsDir: string, mime: string | null) {
  const type = imageType(bytes);
  if (mime === 'image/jpg' || mime === 'image/pjpeg') mime = 'image/jpeg';
  if (!type || (mime && mime !== 'application/octet-stream' && mime !== 'image/' + type)) {
    throw new TypeError('Invalid or mismatched image');
  }
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
  const name = hash + '.' + (type === 'jpeg' ? 'jpg' : type);
  await ensureDirectory(assetsDir);
  await atomicWriteFile(join(assetsDir, name), bytes);
  return '/content/assets/' + name;
}

export async function saveBase64ImageAsset(dataUrl: string, assetsDir: string, _filenameHint?: string) {
  if (typeof dataUrl !== 'string' || dataUrl.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3) + 32) {
    throw new TypeError('Image exceeds 10 MiB');
  }
  const match = /^data:(image\/(?:png|jpeg|jpg|pjpeg|webp|gif|avif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) throw new TypeError('Invalid image data URL');
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length > MAX_IMAGE_BYTES || bytes.toString('base64') !== match[2]) {
    throw new TypeError('Invalid or oversized base64');
  }
  // Ignore the clipboard filename. Both name and extension come from the content.
  return saveImage(bytes, assetsDir, match[1]);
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
    const location = response.headers.get('location');
    if (location && [301, 302, 303, 307, 308].includes(response.status)) {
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
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? null;
    return { bytes: Buffer.concat(chunks), url: response.url || url.href, mime };
  }
  throw new Error('Too many redirects');
}

function imageUrl(value: unknown): string {
  if (!isRecord(value)) return text(value);
  if (value.type === 'video' || value.type === 'gif') return text(value.thumbnail_url);
  if (isRecord(value.media_info)) return imageUrl(value.media_info);
  return text(value.thumbnail_url) || text(value.original_img_url) || text(value.media_url_https) || text(value.url);
}

function decodeEntities(value: string) {
  const entities = new Map(Object.entries({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' }));
  return value.replace(/&(#[0-9]+|#x[0-9a-f]+|\w+);/gi, (whole, key: string) => {
    if (!key.startsWith('#')) return entities.get(key.toLowerCase()) ?? whole;
    const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
  }).trim();
}

function openGraph(html: string) {
  const meta = new Map<string, string>();
  const tags = html.matchAll(/<meta\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi);
  for (const [tag] of tags) {
    const attrs = new Map<string, string>();
    for (const [, key, double, single, bare] of tag.matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attrs.set(key.toLowerCase(), double ?? single ?? bare);
    }
    const key = (attrs.get('property') || attrs.get('name'))?.toLowerCase();
    const value = attrs.get('content');
    if (key && value && !meta.has(key)) meta.set(key, decodeEntities(value));
  }
  return {
    title: meta.get('og:title') || decodeEntities(/<title\b[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? ''),
    description: meta.get('og:description') || meta.get('description'),
    image: meta.get('og:image') || meta.get('og:image:secure_url'),
  };
}

async function metadata(url: string, options: FetchOptions) {
  const { bytes } = await download(url, MAX_METADATA_BYTES, options);
  const data: unknown = JSON.parse(bytes.toString('utf8'));
  if (!isRecord(data)) throw new Error('Invalid metadata');
  return data;
}

type CacheImage = (url: string, base?: string) => Promise<string | undefined>;

async function captureX(source: NonNullable<ReturnType<typeof parseXUrl>>, cache: CacheImage, options: FetchOptions) {
  const { handle, tweetId } = source;
  const { tweet } = await metadata('https://api.fxtwitter.com/' + handle + '/status/' + tweetId, options);
  if (!isRecord(tweet) || (tweet.id !== undefined && String(tweet.id) !== tweetId)) throw new Error('Missing post');
  const author = isRecord(tweet.author) ? tweet.author : {};
  const article = isRecord(tweet.article) ? tweet.article : undefined;
  const media = isRecord(tweet.media) ? tweet.media : {};
  const cover = imageUrl(article?.cover_media);
  const urls = new Set([
    ...list(media.photos), ...list(media.all), ...list(media.videos), ...list(article?.media_entities),
  ].map(imageUrl).filter(url => url && url !== cover));
  const name = text(author.screen_name) || handle;
  const previewText = text(article?.preview_text);
  const blocks = isRecord(article?.content) ? article.content.blocks : undefined;
  let body = text(tweet.text);
  if (Array.isArray(blocks)) {
    const paragraphs = blocks.map(block => isRecord(block) ? text(block.text) : '').filter(Boolean);
    body = paragraphs.join('\n\n') || previewText || body;
  } else if (previewText && (!body || /^https?:\/\/t\.co\/\S+$/.test(body))) {
    body = previewText;
  }
  if (!body && !text(article?.title) && !urls.size) throw new Error('Empty post');
  const xData: XPostData = {
    tweetId, handle: name, authorName: text(author.name) || name,
    verified: author.verified === true || (isRecord(author.verification) && author.verification.verified === true),
    text: body,
    createdAt: text(tweet.created_at) || (count(tweet.created_timestamp) ?
      new Date(count(tweet.created_timestamp) * 1000).toISOString() : ''),
    metrics: {
      replies: count(tweet.replies), reposts: count(tweet.retweets),
      likes: count(tweet.likes), views: count(tweet.views),
    },
    avatarAsset: await cache(text(author.avatar_url)),
    mediaAssets: [],
  };
  if (article) {
    xData.article = { title: text(article.title), previewText, coverAsset: await cache(cover) };
  }
  for (const url of [...urls].slice(0, 32)) {
    const asset = await cache(url);
    if (asset && !xData.mediaAssets.includes(asset)) xData.mediaAssets.push(asset);
  }
  return {
    title: xData.article?.title || xData.text.split('\n')[0].slice(0, 120) || '@' + name,
    thumbnailAsset: xData.article?.coverAsset ?? xData.mediaAssets[0], xData,
  };
}

async function captureGitHub(source: NonNullable<ReturnType<typeof parseGitHubUrl>>, cache: CacheImage, options: FetchOptions) {
  const { owner, repo } = source;
  const path = owner + '/' + repo;
  const data = await metadata('https://api.github.com/repos/' + path, options);
  if (!text(data.full_name) && !text(data.name)) throw new Error('Missing repository');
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

export async function fetchUrlToInboxItem(url: string, assetsDir: string, options: FetchOptions = {}): Promise<InboxItem> {
  if (!isHttpUrl(url)) throw new TypeError('Invalid HTTP URL');
  const sourceKind = detectSourceKind(url);
  const item: InboxItem = {
    id: randomUUID(), url, sourceKind, title: url, tags: [], createdAt: new Date().toISOString(),
  };
  const cache: CacheImage = async (input, base) => {
    if (!input) return;
    try {
      const { bytes, mime } = await download(new URL(input, base).href, MAX_IMAGE_BYTES, options);
      return await saveImage(bytes, assetsDir, mime);
    } catch {
      item.notes = 'Some images failed to download. Try pasting a screenshot.';
    }
  };
  try {
    const post = parseXUrl(url);
    if (post) return Object.assign(item, await captureX(post, cache, options));
    const repo = parseGitHubUrl(url);
    if (repo) return Object.assign(item, await captureGitHub(repo, cache, options));

    const page = await download(url, MAX_METADATA_BYTES, options);
    const { title, description, image } = openGraph(page.bytes.toString('utf8'));
    if (!title && !description && !image) throw new Error('Missing page metadata');
    item.title = title || url;
    item.description = description;
    item.thumbnailAsset = await cache(image ?? '', page.url);
    if (sourceKind === 'pinterest') item.pinterestData = { description, imageAsset: item.thumbnailAsset };
  } catch {
    // Never save error messages from the network or filesystem into a shareable card.
    item.notes = 'We saved the link but could not load the page. Paste text or a screenshot to add context.';
  }
  return item;
}
