import {
  conciseText, extractArticleFromHtml, extractPagePreview, fencedCode, MAX_ARTICLE_IMAGES,
  MAX_EXTRACTED_CHARS, parseReadableBlocks, truncateBody, type ExtractedArticle,
} from './articleExtractor.ts';
import { count, detectSourceKind, isPublicHttpUrl, list, parseGitHubTarget, parseXUrl, text, type GitHubTarget } from './sourceUrlParsers.ts';
import { isHttpUrl, isRecord, type GitHubData, type InboxItem, type SourceKind, type XPostData } from './types.ts';

type CaptureHost = 'server' | 'vault';
export const GITHUB_RATE_LIMIT_NOTE_PREFIX = 'GitHub API access was limited.';
export const IMAGE_CAPTURE_FAILURE_NOTE = 'Some images failed to download. Try pasting a screenshot.';
export const PAGE_CAPTURE_FAILURE_NOTE = 'We saved the link but could not load the page. Paste text or a screenshot to add context.';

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
  rawText?(url: string): Promise<{ text: string; url: string; contentType?: string }>;
  page(url: string): Promise<{ html: string; url: string }>;
  onPageMetadata?(fields: Pick<InboxItem, 'title' | 'description'>): void;
  cacheImage(input: string, base?: string, optional?: boolean): Promise<string | undefined>;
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

async function cacheArticleImages(
  images: string[], base: string, coverAsset: string | undefined, host: CaptureHost, io: CaptureIO,
) {
  const limit = host === 'vault' ? 4 : MAX_ARTICLE_IMAGES;
  const assets = new Set<string>();
  const seen = new Set<string>();
  for (const image of images) {
    if (seen.size >= limit) break;
    try {
      const url = publicUrl(image, base);
      url.hash = '';
      if (seen.has(url.href)) continue;
      seen.add(url.href);
      const asset = await io.cacheImage(url.href, undefined, true);
      if (asset && asset !== coverAsset) assets.add(asset);
    } catch {
      // An optional illustration may be private, unavailable or too large.
    }
  }
  return [...assets];
}

async function capturePage(url: string, host: CaptureHost, io: CaptureIO, previewOnly = false) {
  const page = await io.page(url);
  const extracted: ExtractedArticle = previewOnly
    ? { ...extractPagePreview(page.html, host === 'vault'), imageUrls: [] }
    : extractArticleFromHtml(page.html, page.url, { sourceUrl: url });
  const { title, description, coverImage, content, excerpt, author, siteName, publishedAt, truncated } = extracted;
  if (!title && !description && !coverImage && !content) {
    throw new Error('The page has no readable title, description or preview.');
  }
  const fields = { title: title || url, description: description ? conciseText(description) : excerpt };
  io.onPageMetadata?.(fields);
  const thumbnailAsset = await io.cacheImage(coverImage ?? '', page.url);
  if (!content) return { ...fields, thumbnailAsset };
  const mediaAssets = await cacheArticleImages(extracted.imageUrls, page.url, thumbnailAsset, host, io);
  return {
    ...fields, thumbnailAsset,
    articleData: { content, excerpt, author, siteName, publishedAt, truncated, mediaAssets },
  };
}

const githubApi = 'https://api.github.com/repos/';
const githubRaw = 'https://raw.githubusercontent.com/';
const githubOg = 'https://opengraph.githubassets.com/1/';

function repositoryStats(data: Record<string, unknown>) {
  return {
    stars: count(data.stargazers_count), forks: count(data.forks_count),
    language: text(data.language) || undefined, topics: list(data.topics).map(text).filter(Boolean),
  };
}

async function rawFile(path: string, io: CaptureIO) {
  if (!io.rawText) throw new Error('Raw file downloads are unavailable.');
  const file = await io.rawText(githubRaw + path);
  const mime = file.contentType?.split(';')[0].toLowerCase().trim();
  if (file.text.includes('\0') || (mime && !mime.startsWith('text/') &&
    !/^application\/(?:[\w.-]+\+)?(?:json|xml|javascript|typescript|yaml|toml|x-yaml|x-sh)$/.test(mime))) {
    throw new Error('Cannot capture a binary GitHub file.');
  }
  return file.text;
}

function markdownBody(raw: string) {
  const { text: body, truncated } = truncateBody(raw, MAX_EXTRACTED_CHARS);
  return { body, truncated };
}

async function readme(path: string, branch: string, io: CaptureIO) {
  try {
    const parts = branch.split('/');
    const ref = parts.every(part => part && part !== '.' && part !== '..')
      ? parts.map(encodeURIComponent).join('/') : 'HEAD';
    return markdownBody(await rawFile(path + '/' + ref + '/README.md', io));
  } catch (error) {
    if (!(error instanceof HttpError && error.status === 404)) return;
  }
  try {
    const data = await io.metadata(githubApi + path + '/readme');
    if ((data.encoding !== undefined && data.encoding !== 'base64') || typeof data.content !== 'string') return;
    const bytes = Uint8Array.from(atob(data.content), c => c.charCodeAt(0));
    const body = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!body.includes('\0')) return markdownBody(body);
  } catch {
    // Missing, invalid and rate-limited READMEs leave the repository metadata intact.
  }
}

async function githubPreview(io: CaptureIO, ...paths: string[]) {
  for (const path of paths) {
    try {
      const asset = await io.cacheImage(githubOg + path, undefined, true);
      if (asset) return { thumbnailAsset: asset };
    } catch {
      // An entity may have no preview. Try the repository preview if available.
    }
  }
  return { notes: IMAGE_CAPTURE_FAILURE_NOTE };
}

async function captureBlob(target: Extract<GitHubTarget, { kind: 'blob' }>, io: CaptureIO): Promise<Partial<InboxItem>> {
  const { owner, repo, ref, path: filePath } = target;
  const path = owner + '/' + repo;
  const raw = await rawFile(path + '/' + ref + '/' + filePath, io);
  const name = decodeURIComponent(filePath.split('/').at(-1)!);
  const extension = /\.([\w+-]+)$/.exec(name)?.[1].toLowerCase();
  let title, description, body, truncated;
  if (extension === 'md' || extension === 'mdx') {
    ({ body, truncated } = markdownBody(raw));
    const markdown = body.replace(/^\uFEFF/, '').replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '');
    const blocks = parseReadableBlocks(markdown);
    const first = blocks.find(block => block.kind === 'heading' && block.level === 1);
    title = first?.kind === 'heading' ? first.text : name;
    description = firstParagraph(blocks) || conciseText(filePath);
  } else {
    title = name + ' · ' + path;
    description = conciseText(filePath + ' · ' + ref);
    ({ text: body, truncated } = fencedCode(raw, extension));
  }
  const data = await io.metadata(githubApi + path).catch(() => ({}));
  const stats = repositoryStats(data);
  const preview = await githubPreview(io, path);
  return {
    title, description, tags: stats.topics, ...preview,
    githubData: { owner, repo, entityKind: 'blob', ref, filePath, body, truncated, description, ogAsset: preview.thumbnailAsset, ...stats },
  };
}

function firstParagraph(blocks: ReturnType<typeof parseReadableBlocks>) {
  for (const block of blocks) {
    if (block.kind !== 'paragraph') continue;
    const prose = block.text.split('\n').filter(line => !/^(?:<|!\[|\[!\[|\[[^\]]+\]:|---$)/.test(line));
    const summary = conciseText(prose.join(' '));
    if (summary) return summary;
  }
}

async function captureGitHub(
  url: string, target: GitHubTarget, host: CaptureHost, io: CaptureIO,
): Promise<Partial<InboxItem>> {
  if (target.kind === 'blob') return captureBlob(target, io);
  const { owner, repo, kind } = target;
  const path = owner + '/' + repo;
  const endpoint = kind === 'repo' ? path : path + (kind === 'issue' ? '/issues/' : '/pulls/') + target.number;
  let data;
  try {
    data = await io.metadata(githubApi + endpoint);
  } catch (error) {
    if (!io.isRepositoryRateLimit?.(error)) throw error;
    const page = await capturePage(kind === 'repo' ? 'https://github.com/' + path : url, host, io, true);
    const githubData: GitHubData = {
      owner, repo, entityKind: kind, description: page.description ?? '', stars: 0, ogAsset: page.thumbnailAsset,
    };
    if (kind === 'repo') Object.assign(githubData, await readme(path, 'HEAD', io));
    else githubData.number = target.number;
    return {
      ...page, githubData, notes: kind === 'repo'
        ? GITHUB_RATE_LIMIT_NOTE_PREFIX + ' Repository statistics are unavailable.'
        : GITHUB_RATE_LIMIT_NOTE_PREFIX + ' Saved the page preview.',
    };
  }
  if (kind === 'repo') {
    if (!text(data.full_name) && !text(data.name)) throw new Error('Could not find the GitHub repository.');
    const description = text(data.description);
    const stats = repositoryStats(data);
    const ogAsset = await io.cacheImage(githubOg + path);
    const content = await readme(path, text(data.default_branch) || 'HEAD', io);
    return {
      title: text(data.full_name) || path, thumbnailAsset: ogAsset, description, tags: stats.topics,
      githubData: { owner, repo, entityKind: kind, description, ...stats, ogAsset, ...content },
    };
  }

  const { number } = target;
  const title = text(data.title);
  if (!title || (data.number !== undefined && count(data.number) !== number)) {
    throw new Error('Could not find the requested GitHub issue or pull request.');
  }
  const state = kind === 'pr' && (data.merged === true || text(data.merged_at)) ? 'merged'
    : kind === 'pr' && data.state === 'open' && data.draft === true ? 'draft'
    : data.state === 'open' || data.state === 'closed' ? data.state : undefined;
  const author = isRecord(data.user) ? text(data.user.login) || undefined : undefined;
  const tags = list(data.labels).map(label => text(isRecord(label) ? label.name : label)).filter(Boolean);
  const content = markdownBody(typeof data.body === 'string' ? data.body : '');
  const description = firstParagraph(parseReadableBlocks(content.body)) || conciseText(content.body);
  const preview = await githubPreview(io, path + (kind === 'issue' ? '/issues/' : '/pull/') + number, path);
  return {
    title, description, tags, ...preview,
    githubData: { owner, repo, entityKind: kind, description, number, state, author, stars: 0, ogAsset: preview.thumbnailAsset, ...content },
  };
}

/** Both transports supply their own network, resource limits, image storage and error policy. */
export async function captureSource(url: string, kind: SourceKind, host: CaptureHost, io: CaptureIO): Promise<Partial<InboxItem>> {
  const post = parseXUrl(url);
  if (post) return capturePost(post, host, io);
  const target = parseGitHubTarget(url);
  if (target) return captureGitHub(url, target, host, io);
  if (kind === 'github') throw new TypeError('Invalid GitHub file, issue or pull request URL.');
  const page = await capturePage(url, host, io, kind === 'pinterest');
  return kind === 'pinterest' ? { ...page, pinterestData: { description: page.description, imageAsset: page.thumbnailAsset } } : page;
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
  if (!isPublicHttpUrl(url)) throw invalid;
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

  async function cacheImage(input: string, base?: string, optional = false) {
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
    if (!optional) item.notes = IMAGE_CAPTURE_FAILURE_NOTE;
  }

  try {
    return Object.assign(item, await captureSource(url, sourceKind, host, {
      cacheImage,
      checkImageUrl: vault ? publicUrl : undefined,
      isRepositoryRateLimit: error => error instanceof HttpError && [403, 429].includes(error.status),
      // In server JSON, page metadata precedes any warning added while the preview downloads.
      onPageMetadata: fields => { if (!vault) Object.assign(item, fields); },
      async page(input) {
        const page = await download(publicUrl(input));
        return { html: page.response.text, url: page.url };
      },
      async rawText(input) {
        const { response, url } = await download(publicUrl(input));
        if (response.bytes.includes(0)) throw new Error('Cannot capture a binary GitHub file.');
        return { text: response.text, url, contentType: response.headers.get('content-type') ?? undefined };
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
    item.notes = PAGE_CAPTURE_FAILURE_NOTE;
    return item;
  }
}
