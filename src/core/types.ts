export type SourceKind = 'x' | 'pinterest' | 'github' | 'screenshot' | 'other';
export type Verdict = 'none' | 'keep' | 'reject';
export type StarRating = 0 | 1 | 2 | 3 | 4 | 5;

export interface VaultLink {
  path: string;
}

export interface XMetrics {
  replies: number;
  reposts: number;
  likes: number;
  views: number;
}

export interface XArticleMeta {
  title: string;
  previewText: string;
  coverAsset?: string;
}

export interface XPostData {
  tweetId: string;
  authorName: string;
  /** Screen name without the leading @. */
  handle: string;
  verified?: boolean;
  avatarAsset?: string;
  text: string;
  createdAt: string;
  metrics: XMetrics;
  mediaAssets: string[];
  article?: XArticleMeta;
}

export interface PinterestData {
  description?: string;
  imageAsset?: string;
}

export interface ArticleData {
  content: string;
  excerpt?: string;
  author?: string;
  siteName?: string;
  publishedAt?: string;
  mediaAssets: string[];
  truncated?: boolean;
}

export type GitHubEntityKind = 'repo' | 'blob' | 'issue' | 'pr';
export type GitHubIssueState = 'open' | 'closed' | 'merged' | 'draft';

export interface GitHubData {
  owner: string;
  repo: string;
  description: string;
  stars: number;
  forks?: number;
  language?: string;
  topics?: string[];
  ogAsset?: string;
  entityKind?: GitHubEntityKind;
  body?: string;
  ref?: string;
  filePath?: string;
  number?: number;
  state?: GitHubIssueState;
  author?: string;
  truncated?: boolean;
}

export interface ScreenshotData {
  imageAsset: string;
  caption?: string;
}

export type AIBreakdown =
  | { sourceKind: 'x'; problem: string; tradeoff: string; agentPattern: string; boundary: string; openQuestion?: string }
  | { sourceKind: 'pinterest'; layout: string; palette: string; typography: string; whyItWorks: string }
  | { sourceKind: 'github'; purpose: string; replaces: string; whenToUse: string; friction: string }
  | { sourceKind: 'other'; keyTakeaway: string; tradeoff: string; whenToUse: string };

// A capture can be a bare link, or a pasted screenshot attributed to any source.
export interface InboxItem {
  id: string;
  sourceKind: SourceKind;
  title: string;
  url?: string;
  description?: string;
  thumbnailAsset?: string;
  tags: string[];
  notes?: string;
  createdAt: string;
  xData?: XPostData;
  articleData?: ArticleData;
  pinterestData?: PinterestData;
  githubData?: GitHubData;
  screenshotData?: ScreenshotData;
}

export interface CanvasNode {
  id: string;
  x: number;
  y: number;
  width: number;
}

export interface CanvasItem extends CanvasNode, InboxItem {
  verdict: Verdict;
  rating?: StarRating;
  vaultLink?: VaultLink;
}

export interface AINoteCard extends CanvasNode {
  sourceItemId?: string;
  title?: string;
  commentary?: string;
  breakdown: AIBreakdown;
  verdict?: Verdict;
}

export interface JudgmentNoteCard extends CanvasNode {
  sourceItemId?: string;
  text: string;
  verdict?: Verdict;
}

export interface CanvasTextItem {
  id: string;
  x: number;
  y: number;
  text: string;
  fontSize: number;
  color?: string;
}

export const DEFAULT_FREE_TEXT_FONT_SIZE = 24;
export const MIN_FREE_TEXT_FONT_SIZE = 10;
export const MAX_FREE_TEXT_FONT_SIZE = 320;
export const MAX_FREE_TEXT_LENGTH = 4000;
export const DEFAULT_FREE_TEXT_COLOR = '#252323';

export interface Connection {
  id: string;
  fromId: string;
  toId: string;
  label?: string;
  style?: 'curved' | 'solid' | 'dashed';
  /** Custom Excalidraw-style midpoint bend offset [dx, dy] from straight midpoint. */
  bend?: [number, number];
}

export type SketchKind = 'freehand' | 'ellipse' | 'rect' | 'arrow';

export interface RedlineStroke {
  id: string;
  points: Array<[number, number]>;
  color?: string;
  width?: number;
  kind?: SketchKind;
  seed?: number;
  /** Optional Excalidraw-style inline label centered on an arrow stroke. */
  label?: string;
}

export interface BoardDocument {
  id: string;
  slug: string;
  title: string;
  description: string;
  published: boolean;
  updatedAt: string;
  items: CanvasItem[];
  aiNotes: AINoteCard[];
  judgmentNotes: JudgmentNoteCard[];
  connections: Connection[];
  strokes?: RedlineStroke[];
  texts?: CanvasTextItem[];
}

export interface SiteConfig {
  title: string;
  subtitle: string;
  author: string;
  handle: string;
  bio: string;
  boardOrder?: string[];
}

export type SiteTitlePatch = Pick<SiteConfig, 'title'>;
export type SitePatch = Partial<SiteTitlePatch & Pick<SiteConfig, 'boardOrder'>>;
export const MAX_SITE_TITLE_LENGTH = 80;

export interface WorkspaceState {
  mode: 'local' | 'public';
  site: SiteConfig;
  boards: BoardDocument[];
  inbox: InboxItem[];
}

export function isValidBoardSlug(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 96 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

export function isBoardOrder(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length > 200) return false;
  const seen = new Set<string>();
  for (const slug of value) {
    if (!isValidBoardSlug(slug) || seen.has(slug)) return false;
    seen.add(slug);
  }
  return true;
}

export function isValidId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

export function normalizeAssetPath(value: unknown): string | null {
  if (typeof value !== 'string' || value.includes('..')) return null;
  const name = value.replace(/^\/?content\/assets\//, '');
  if (!/^[a-z0-9_-][a-z0-9_.-]{0,239}\.(?:png|jpe?g|webp|gif|avif)$/i.test(name)) return null;
  return '/content/assets/' + name;
}

export function isVaultAssetPath(value: unknown): boolean {
  return typeof value === 'string' && value === value.trim() && !value.includes('..') &&
    !/[:\\|?#\[\]\x00-\x1f\x7f-\x9f]|%(?:25|2e|2f|3a|5c)/i.test(value) &&
    value.split('/').every(part => part !== '' && part !== '.') &&
    /\.(?:png|jpe?g|webp|gif|avif)$/i.test(value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isSourceKind(value: unknown): value is SourceKind {
  return value === 'x' || value === 'pinterest' || value === 'github' ||
    value === 'screenshot' || value === 'other';
}

export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || value.length > 8192) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}

function hasStrings(value: Record<string, unknown>, ...keys: string[]) {
  return keys.every(key => typeof value[key] === 'string');
}

function optionalString(value: unknown) {
  return value === undefined || typeof value === 'string';
}

function isStringArray(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  // Array.every skips holes, which become null in the stored JSON.
  for (const item of value) if (typeof item !== 'string') return false;
  return true;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function optionalAsset(value: unknown) {
  return value === undefined || normalizeAssetPath(value) !== null || isVaultAssetPath(value);
}

// Raw JSON uses web filenames. Vault links are resolved only after Markdown validation.
function optionalStoredAsset(value: unknown) {
  return value === undefined || normalizeAssetPath(value) !== null;
}

export function isSiteConfig(value: unknown): value is SiteConfig {
  return isRecord(value) && hasStrings(value, 'title', 'subtitle', 'author', 'handle', 'bio') &&
    (value.boardOrder === undefined || isBoardOrder(value.boardOrder));
}

export function normalizeSiteTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const title = value.trim();
  return title.length >= 1 && title.length <= MAX_SITE_TITLE_LENGTH ? title : null;
}

function isXPost(data: unknown, asset: typeof optionalAsset): data is XPostData {
  if (!isRecord(data) || !hasStrings(data, 'tweetId', 'authorName', 'handle', 'text', 'createdAt')) return false;
  const { metrics, article, verified, avatarAsset, mediaAssets } = data;
  return (verified === undefined || typeof verified === 'boolean') && asset(avatarAsset) &&
    isStringArray(mediaAssets) && mediaAssets.every(asset) &&
    isRecord(metrics) && isCount(metrics.replies) && isCount(metrics.reposts) &&
    isCount(metrics.likes) && isCount(metrics.views) &&
    (article === undefined || (isRecord(article) && hasStrings(article, 'title', 'previewText') &&
      asset(article.coverAsset)));
}

function isArticleData(data: unknown, asset: typeof optionalAsset): data is ArticleData {
  return isRecord(data) && typeof data.content === 'string' &&
    optionalString(data.excerpt) && optionalString(data.author) &&
    optionalString(data.siteName) && optionalString(data.publishedAt) &&
    isStringArray(data.mediaAssets) && data.mediaAssets.every(asset) &&
    (data.truncated === undefined || typeof data.truncated === 'boolean');
}

function isGitHub(data: unknown, asset: typeof optionalAsset): data is GitHubData {
  return isRecord(data) && hasStrings(data, 'owner', 'repo', 'description') &&
    isCount(data.stars) && (data.forks === undefined || isCount(data.forks)) &&
    optionalString(data.language) && (data.topics === undefined || isStringArray(data.topics)) &&
    optionalString(data.body) && optionalString(data.ref) && optionalString(data.filePath) && optionalString(data.author) &&
    (data.number === undefined || (isCount(data.number) && data.number > 0)) &&
    (data.entityKind === undefined || data.entityKind === 'repo' || data.entityKind === 'blob' ||
      data.entityKind === 'issue' || data.entityKind === 'pr') &&
    (data.state === undefined || data.state === 'open' || data.state === 'closed' ||
      data.state === 'merged' || data.state === 'draft') &&
    (data.truncated === undefined || typeof data.truncated === 'boolean') &&
    asset(data.ogAsset);
}

function validInboxItem(value: unknown, asset: typeof optionalAsset): value is InboxItem {
  if (!isRecord(value) || !isValidId(value.id) || !isSourceKind(value.sourceKind) ||
    !hasStrings(value, 'title', 'createdAt') || !isStringArray(value.tags) ||
    !optionalString(value.description) || !optionalString(value.notes) ||
    !asset(value.thumbnailAsset) || (value.url !== undefined && !isHttpUrl(value.url))) return false;
  const { xData, articleData, pinterestData, githubData, screenshotData } = value;
  return (xData === undefined || isXPost(xData, asset)) &&
    (articleData === undefined || isArticleData(articleData, asset)) &&
    (githubData === undefined || isGitHub(githubData, asset)) &&
    (pinterestData === undefined || (isRecord(pinterestData) &&
      asset(pinterestData.imageAsset) && optionalString(pinterestData.description))) &&
    (screenshotData === undefined || (isRecord(screenshotData) &&
      typeof screenshotData.imageAsset === 'string' && asset(screenshotData.imageAsset) && optionalString(screenshotData.caption)));
}

export function isInboxItem(value: unknown): value is InboxItem {
  return validInboxItem(value, optionalStoredAsset);
}

function isBreakdown(value: unknown): value is AIBreakdown {
  if (!isRecord(value)) return false;
  switch (value.sourceKind) {
    case 'x': return hasStrings(value, 'problem', 'tradeoff', 'agentPattern', 'boundary') &&
      optionalString(value.openQuestion);
    case 'pinterest': return hasStrings(value, 'layout', 'palette', 'typography', 'whyItWorks');
    case 'github': return hasStrings(value, 'purpose', 'replaces', 'whenToUse', 'friction');
    case 'other': return hasStrings(value, 'keyTakeaway', 'tradeoff', 'whenToUse');
    default: return false;
  }
}

function isNode(value: unknown): value is CanvasNode {
  return isRecord(value) && isValidId(value.id) && Number.isFinite(value.x) && Number.isFinite(value.y) &&
    typeof value.width === 'number' && Number.isFinite(value.width) && value.width > 0;
}

export function isStarRating(value: unknown): value is StarRating {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 5;
}

export function isVerdict(value: unknown): value is Verdict {
  return value === 'none' || value === 'keep' || value === 'reject';
}

/**
 * Validate a single Vault-relative file path for local Markdown / file linking.
 * Rejects traversal, absolute root, Windows drive letters, backslashes, control chars,
 * and Obsidian wikilink/URI delimiters.
 */
export function normalizeVaultLinkPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) return null;
  if (/[\\\x00-\x1f\x7f-\x9f|?#\[\]]|%(?:25|2e|2f|3a|5c)/i.test(trimmed)) return null;
  const parts = trimmed.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) return null;
  return parts.join('/');
}

export function isVaultLink(value: unknown): value is VaultLink {
  return isRecord(value) && typeof value.path === 'string' && normalizeVaultLinkPath(value.path) === value.path;
}

function validCanvasItem(value: unknown, asset: typeof optionalAsset): value is CanvasItem {
  if (!isRecord(value) || !isNode(value) || !validInboxItem(value, asset) ||
    (value.rating !== undefined && !isStarRating(value.rating)) ||
    !isVerdict(value.verdict)) {
    return false;
  }
  if (value.vaultLink !== undefined) {
    if (!isVaultLink(value.vaultLink)) return false;
    if (value.sourceKind !== 'other') return false;
    if (value.url !== undefined || value.thumbnailAsset !== undefined ||
      value.xData !== undefined || value.articleData !== undefined || value.pinterestData !== undefined ||
      value.githubData !== undefined || value.screenshotData !== undefined) {
      return false;
    }
  }
  return true;
}

export function isCanvasItem(value: unknown): value is CanvasItem {
  return validCanvasItem(value, optionalAsset);
}

// Solid CSS colors only. Use the same grammar in Node and the browser, without SVG paint servers or variables.
const namedColors = new Set(`aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue
  blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue
  darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid
  darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink
  deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold
  goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush
  lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey
  lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime
  limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen
  mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin
  navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise
  palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue
  saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow
  springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen
  transparent currentcolor`.split(/\s+/));

function isStrokeColor(value: unknown) {
  if (typeof value !== 'string' || value.length > 128) return false;
  const color = value.trim().toLowerCase();
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.test(color) || namedColors.has(color)) return true;
  const match = /^(rgba?|hsla?|hwb|(?:ok)?lab|(?:ok)?lch)\(([^()]*)\)$/.exec(color);
  if (!match) return false;
  const [, name, args] = match;
  const channel = /^[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?%?$/;
  const angle = /^[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?(?:deg|grad|rad|turn)?$/;
  let channels: string[];
  if (args.includes(',')) {
    // Legacy rgb()/hsl() separate the optional alpha with another comma.
    if (!['rgb', 'rgba', 'hsl', 'hsla'].includes(name)) return false;
    channels = args.split(',').map(part => part.trim());
    if (channels.length === 4 && !channel.test(channels.pop() ?? '')) return false;
    if (name.startsWith('rgb') && channels.some(v => v.endsWith('%') !== channels[0].endsWith('%'))) return false;
  } else {
    const [values, alpha, extra] = args.split('/');
    if (extra !== undefined || (alpha !== undefined && !channel.test(alpha.trim()))) return false;
    channels = values.trim().split(/\s+/);
  }
  if (channels.length !== 3) return false;
  const [a, b, c] = channels;
  if (name.startsWith('h')) {
    return angle.test(a) && channel.test(b) && channel.test(c) && b.endsWith('%') && c.endsWith('%');
  }
  if (name.endsWith('lch')) return channel.test(a) && channel.test(b) && angle.test(c);
  return channels.every(v => channel.test(v));
}

export function isCanvasTextItem(value: unknown): value is CanvasTextItem {
  if (!isRecord(value) || !isValidId(value.id)) return false;
  const { x, y, text, fontSize, color } = value;
  return Number.isFinite(x) && Number.isFinite(y) &&
    typeof text === 'string' && text.length <= MAX_FREE_TEXT_LENGTH && text.trim().length > 0 &&
    typeof fontSize === 'number' && Number.isFinite(fontSize) &&
    fontSize >= MIN_FREE_TEXT_FONT_SIZE && fontSize <= MAX_FREE_TEXT_FONT_SIZE &&
    (color === undefined || isStrokeColor(color));
}

export function isRedlineStroke(value: unknown): value is RedlineStroke {
  if (!isRecord(value) || !isValidId(value.id)) return false;
  const { points, color, width, kind, seed, label } = value;
  if (kind !== undefined && kind !== 'freehand' && kind !== 'ellipse' && kind !== 'rect' && kind !== 'arrow') return false;
  if (seed !== undefined && (typeof seed !== 'number' || !Number.isSafeInteger(seed) ||
    seed < 1 || seed > 2147483646)) return false;
  if (label !== undefined && (typeof label !== 'string' || label.length > 240)) return false;
  if (!Array.isArray(points) || points.length < 2 || points.length > 2000 ||
    (color !== undefined && !isStrokeColor(color)) ||
    (width !== undefined && (typeof width !== 'number' || !Number.isFinite(width) || width <= 0 || width > 40))) return false;
  for (const point of points) {
    if (!Array.isArray(point) || point.length !== 2 ||
      !Number.isFinite(point[0]) || !Number.isFinite(point[1])) return false;
  }
  return true;
}

export function validateBoardDocument(value: unknown, assets: 'vault'): value is BoardDocument;
export function validateBoardDocument(value: unknown): value is BoardDocument;
export function validateBoardDocument(value: unknown, assets?: 'vault'): value is BoardDocument {
  if (!isRecord(value) || !isValidId(value.id) || !isValidBoardSlug(value.slug) ||
    !hasStrings(value, 'title', 'description', 'updatedAt') || typeof value.published !== 'boolean' ||
    !Array.isArray(value.items) || !Array.isArray(value.aiNotes) ||
    !Array.isArray(value.judgmentNotes) || !Array.isArray(value.connections)) return false;

  const validAsset = assets === 'vault' ? optionalAsset : optionalStoredAsset;
  const nodes = new Set<string>();
  for (const item of value.items) {
    if (!validCanvasItem(item, validAsset) || nodes.has(item.id)) return false;
    nodes.add(item.id);
  }
  const sources = new Set(nodes);
  for (const [kind, notes] of [['ai', value.aiNotes], ['judgment', value.judgmentNotes]] as const) {
    for (const note of notes) {
      if (!isRecord(note) || !isNode(note) || nodes.has(note.id)) return false;
      if (note.sourceItemId !== undefined &&
        (typeof note.sourceItemId !== 'string' || !sources.has(note.sourceItemId))) return false;
      if (note.verdict !== undefined && !isVerdict(note.verdict)) return false;
      if (kind === 'ai') {
        if (!isBreakdown(note.breakdown) || !optionalString(note.title) || !optionalString(note.commentary)) return false;
      } else if (typeof note.text !== 'string') return false;
      nodes.add(note.id);
    }
  }
  const ids = new Set<string>();
  const edges = new Set<string>();
  for (const edge of value.connections) {
    if (!isRecord(edge) || !isValidId(edge.id) || nodes.has(edge.id) || ids.has(edge.id) ||
      !isValidId(edge.fromId) || !isValidId(edge.toId) || edge.fromId === edge.toId ||
      !nodes.has(edge.fromId) || !nodes.has(edge.toId) || !optionalString(edge.label)) return false;
    if (edge.style !== undefined && edge.style !== 'curved' &&
      edge.style !== 'solid' && edge.style !== 'dashed') return false;
    if (edge.bend !== undefined && (
      !Array.isArray(edge.bend) || edge.bend.length !== 2 ||
      typeof edge.bend[0] !== 'number' || !Number.isFinite(edge.bend[0]) ||
      typeof edge.bend[1] !== 'number' || !Number.isFinite(edge.bend[1])
    )) return false;
    const key = edge.fromId + ':' + edge.toId;
    if (edges.has(key)) return false;
    edges.add(key);
    ids.add(edge.id);
  }
  if (value.strokes !== undefined) {
    if (!Array.isArray(value.strokes)) return false;
    for (const stroke of value.strokes) {
      if (!isRedlineStroke(stroke) || nodes.has(stroke.id) || ids.has(stroke.id)) return false;
      ids.add(stroke.id);
    }
  }
  if (value.texts !== undefined) {
    if (!Array.isArray(value.texts)) return false;
    for (const item of value.texts) {
      if (!isCanvasTextItem(item) || nodes.has(item.id) || ids.has(item.id)) return false;
      ids.add(item.id);
    }
  }
  return true;
}
