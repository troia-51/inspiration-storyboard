import { count, detectSourceKind, list, parseGitHubUrl, parseXUrl, text } from './sourceUrlParsers.ts';
import { isHttpUrl, isRecord, type InboxItem, type SourceKind, type XPostData } from './types.ts';

type CaptureHost = 'server' | 'vault';
const imageFailureNote = 'Some images failed to download. Try pasting a screenshot.';

export function assetFilename(hash: string, extension: string) {
  return hash + '.' + extension;
}

export function imageDataPrefix(dataUrl: string, host: CaptureHost) {
  const match = /^data:(image\/(?:png|jpeg|jpg|pjpeg|webp|gif|avif));base64,/.exec(dataUrl);
  return match && (host === 'server' || match[1] !== 'image/avif') ? match : null;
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

function imageType(bytes: Uint8Array, host: CaptureHost) {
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
  if (host === 'server' && bytes.length >= 16 && (matches(bytes, 4, 'ftypavif') || matches(bytes, 4, 'ftypavis')) &&
    view.getUint32(0) >= 16 && view.getUint32(0) <= bytes.length) return 'avif';
  return null;
}

export function imageExtension(bytes: Uint8Array, mime: string | null | undefined, host: CaptureHost) {
  const type = imageType(bytes, host);
  if (mime === 'image/jpg' || mime === 'image/pjpeg') mime = 'image/jpeg';
  if (!type || (mime && mime !== 'application/octet-stream' && mime !== 'image/' + type)) return;
  return type === 'jpeg' ? 'jpg' : type;
}

const basicEntities = new Map(Object.entries({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' }));
const vaultEntities = new Map([...basicEntities, ...Object.entries({ ndash: '–', mdash: '—', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©' })]);

function decodeEntities(value: string, host: CaptureHost) {
  return value.replace(/&(#[0-9]+|#x[0-9a-f]+|\w+);/gi, (whole, key: string) => {
    if (!key.startsWith('#')) return (host === 'vault' ? vaultEntities : basicEntities).get(key.toLowerCase()) ?? whole;
    const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return n > 0 && n <= 0x10ffff && (host === 'server' || n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : whole;
  }).trim();
}

// Read inert text only. Creating a live HTML document could trigger unguarded image requests.
function openGraph(html: string, host: CaptureHost) {
  const meta = new Map<string, string>();
  const page = host === 'server' ? html : html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  for (const [tag] of page.matchAll(/<meta\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attrs = new Map<string, string>();
    for (const [, key, double, single, bare] of tag.matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attrs.set(key.toLowerCase(), double ?? single ?? bare);
    }
    const key = (attrs.get('property') || attrs.get('name'))?.toLowerCase();
    const value = attrs.get('content');
    if (key && value && !meta.has(key)) meta.set(key, decodeEntities(value, host));
  }
  const twitter = (key: string) => host === 'vault' ? meta.get('twitter:' + key) : undefined;
  return {
    title: meta.get('og:title') || twitter('title') ||
      decodeEntities(/<title\b[^>]*>([^<]*)<\/title>/i.exec(page)?.[1] ?? '', host),
    description: meta.get('og:description') || meta.get('description') || twitter('description'),
    image: meta.get('og:image') || meta.get('og:image:secure_url') || twitter('image') || twitter('image:src'),
  };
}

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

function postText(tweet: Record<string, unknown>, article: Record<string, unknown> | undefined, preview: string, host: CaptureHost) {
  const caption = (host === 'vault' && text(tweet.full_text)) || text(tweet.text);
  if (!article) return caption;
  const blocks = isRecord(article.content) ? article.content.blocks : undefined;
  const paragraphs = list(blocks).map(block => isRecord(block) ? text(block.text) : '').filter(Boolean);
  const fullText = paragraphs.join('\n\n') || (host === 'vault' && (text(article.full_text) || text(article.fullText)));
  if (fullText) return fullText;
  if (preview && (Array.isArray(blocks) || !caption || /^https?:\/\/t\.co\/\S+$/.test(caption))) return preview;
  return caption;
}

type Post = NonNullable<ReturnType<typeof parseXUrl>>;
type Repository = NonNullable<ReturnType<typeof parseGitHubUrl>>;

function normalizePost(tweet: unknown, { handle, tweetId }: Post, host: CaptureHost) {
  if (!isRecord(tweet) || (tweet.id !== undefined && String(tweet.id) !== tweetId)) {
    throw new Error('Could not find the requested X post.');
  }
  const author = isRecord(tweet.author) ? tweet.author : {};
  const article = isRecord(tweet.article) ? tweet.article : undefined;
  const media = isRecord(tweet.media) ? tweet.media : {};
  const cover = imageUrl(article?.cover_media);
  const urls = new Set<string>();
  const mediaLimit = host === 'vault' ? 4 : 32;
  for (const group of [media.photos, media.all, media.videos, article?.media_entities]) {
    for (const entry of list(group)) {
      if (urls.size === mediaLimit) break;
      const url = imageUrl(entry);
      if (url && url !== cover) urls.add(url);
    }
  }

  const name = text(author.screen_name) || handle;
  const previewText = text(article?.preview_text);
  const body = postText(tweet, article, previewText, host);
  if (!body && !text(article?.title) && !urls.size) throw new Error('The X post is empty.');
  const avatar = text(author.avatar_url);
  const timestamp = count(tweet.created_timestamp);
  const date = new Date(timestamp * 1000);
  const useTimestamp = timestamp !== 0 && Number.isFinite(date.getTime());
  const xData: XPostData = {
    tweetId, handle: name, authorName: text(author.name) || name,
    verified: author.verified === true || (isRecord(author.verification) && author.verification.verified === true),
    text: body,
    createdAt: text(tweet.created_at) || (useTimestamp ? date.toISOString() : ''),
    metrics: {
      replies: count(tweet.replies), reposts: count(tweet.retweets),
      likes: count(tweet.likes), views: count(tweet.views),
    },
    avatarAsset: undefined,
    mediaAssets: [],
  };
  if (article) xData.article = { title: text(article.title), previewText, coverAsset: undefined };
  return { xData, avatar, cover, urls };
}

interface CaptureIO {
  metadata(url: string): Promise<Record<string, unknown>>;
  page(url: string): Promise<{ html: string; url: string }>;
  onPageMetadata?(fields: Pick<InboxItem, 'title' | 'description'>): void;
  cacheImage(input: string, base?: string): Promise<string | undefined>;
  checkImageUrl?(url: string): void;
  isRepositoryRateLimit?(error: unknown): boolean;
}

async function capturePost(source: Post, host: CaptureHost, io: CaptureIO) {
  const data = await io.metadata(`https://api.fxtwitter.com/${source.handle}/status/${source.tweetId}`);
  const { xData, avatar, cover, urls } = normalizePost(data.tweet, source, host);
  if (io.checkImageUrl) {
    for (const url of [avatar, cover, ...urls]) if (url) io.checkImageUrl(url);
  }
  xData.avatarAsset = await io.cacheImage(avatar);
  if (xData.article) xData.article.coverAsset = await io.cacheImage(cover);
  for (const url of urls) {
    const asset = await io.cacheImage(url);
    if (asset && !xData.mediaAssets.includes(asset)) xData.mediaAssets.push(asset);
  }
  return { title: xData.article?.title || xData.text.split('\n')[0].slice(0, 120) || '@' + xData.handle,
    thumbnailAsset: xData.article?.coverAsset ?? xData.mediaAssets[0], xData };
}

async function capturePage(url: string, host: CaptureHost, io: CaptureIO) {
  const page = await io.page(url);
  const { title, description, image } = openGraph(page.html, host);
  if (!title && !description && !image) throw new Error('The page has no readable title, description or preview.');
  const fields = { title: title || url, description };
  io.onPageMetadata?.(fields);
  return { ...fields, thumbnailAsset: await io.cacheImage(image ?? '', page.url) };
}

async function captureRepository({ owner, repo }: Repository, host: CaptureHost, io: CaptureIO) {
  const path = owner + '/' + repo;
  let data;
  try {
    data = await io.metadata('https://api.github.com/repos/' + path);
  } catch (error) {
    if (!io.isRepositoryRateLimit?.(error)) throw error;
    const page = await capturePage('https://github.com/' + path, host, io);
    return {
      ...page,
      githubData: { owner, repo, description: page.description ?? '', stars: 0, ogAsset: page.thumbnailAsset },
      notes: 'GitHub API access was limited. Repository statistics are unavailable.',
    };
  }
  if (!text(data.full_name) && !text(data.name)) throw new Error('Could not find the GitHub repository.');
  const description = text(data.description);
  const topics = list(data.topics).map(text).filter(Boolean);
  const ogAsset = await io.cacheImage('https://opengraph.githubassets.com/1/' + path);
  return {
    title: text(data.full_name) || path, thumbnailAsset: ogAsset, description, tags: topics,
    githubData: {
      owner, repo, description, topics, ogAsset, stars: count(data.stargazers_count),
      forks: count(data.forks_count), language: text(data.language) || undefined,
    },
  };
}

/** Both transports supply their own network, resource limits, image storage and error policy. */
export async function captureSource(url: string, kind: SourceKind, host: CaptureHost, io: CaptureIO): Promise<Partial<InboxItem>> {
  const post = parseXUrl(url);
  if (post) return capturePost(post, host, io);
  const repo = parseGitHubUrl(url);
  if (repo) return captureRepository(repo, host, io);
  const page = await capturePage(url, host, io);
  return kind === 'pinterest' ? { ...page, pinterestData: { description: page.description, imageAsset: page.thumbnailAsset } } : page;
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

export function publicUrl(input: string, base?: string) {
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
  readonly status: number;
  constructor(status: number) {
    super('The site blocked the request or is unavailable (HTTP ' + status + ').');
    this.status = status;
  }
}

interface SourceResponse {
  status: number;
  headers: Headers;
  url?: string;
  bytes: Uint8Array<ArrayBuffer>;
  readonly text: string;
  readonly json?: unknown;
}

interface SourceTransport {
  request(url: URL, image: boolean, signal?: AbortSignal): Promise<SourceResponse>;
  saveImage(bytes: Uint8Array<ArrayBuffer>, ext: string): Promise<string>;
}

export async function captureUrl(raw: string, id: string, host: CaptureHost, transport: SourceTransport): Promise<InboxItem> {
  const vault = host === 'vault';
  const url = vault ? text(raw) : raw;
  if (vault) publicUrl(url);
  else if (!isHttpUrl(url)) throw new TypeError('Invalid HTTP URL');
  const sourceKind = detectSourceKind(url);
  const item: InboxItem = { id, url, sourceKind, title: url, tags: [], createdAt: new Date().toISOString() };
  const byUrl = new Map<string, string | undefined>();

  async function download(target: URL, image = false) {
    // Node streams share a deadline across redirects. requestUrl times out each buffered request.
    const signal = vault ? undefined : AbortSignal.timeout(15_000);
    for (let redirects = 0; redirects <= 5; redirects++) {
      const response = await transport.request(target, image, signal);
      const { status, headers } = response;
      const location = [301, 302, 303, 307, 308].includes(status) && headers.get('location');
      if (location) {
        target = publicUrl(location, target.href);
        continue;
      }
      if (status !== 200) throw new HttpError(status);
      return { response, url: response.url || target.href };
    }
    throw new Error('The site redirected too many times.');
  }

  async function cacheImage(input: string, base?: string) {
    if (!input) return;
    let target: URL | undefined;
    try {
      target = publicUrl(input, base);
      if (vault) target.hash = '';
      if (byUrl.has(target.href)) return byUrl.get(target.href);
      const { response } = await download(target, true);
      const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      const ext = imageExtension(response.bytes, mime, host);
      const path = ext ? await transport.saveImage(response.bytes, ext) : undefined;
      if (vault) byUrl.set(target.href, path);
      if (path) return path;
    } catch (error) {
      if (vault && !(error instanceof HttpError && error.status === 404)) throw error;
      if (vault && target) byUrl.set(target.href, undefined);
    }
    item.notes = imageFailureNote;
  }

  try {
    return Object.assign(item, await captureSource(url, sourceKind, host, {
      cacheImage,
      checkImageUrl: vault ? publicUrl : undefined,
      isRepositoryRateLimit: error => vault && error instanceof HttpError && [403, 429].includes(error.status),
      // In server JSON, page metadata precedes any warning added while the preview downloads.
      onPageMetadata: fields => { if (!vault) Object.assign(item, fields); },
      async page(input) {
        const page = await download(publicUrl(input));
        return { html: page.response.text, url: page.url };
      },
      async metadata(input) {
        const { response } = await download(publicUrl(input));
        const body = response.text;
        try {
          const data: unknown = response.json ?? JSON.parse(body);
          if (isRecord(data)) return data;
        } catch {
          // Obsidian may parse JSON lazily. Never expose the response body.
        }
        throw new Error('The site returned invalid metadata.');
      },
    }));
  } catch (error) {
    if (vault) throw error;
    item.notes = 'We saved the link but could not load the page. Paste text or a screenshot to add context.';
    return item;
  }
}
