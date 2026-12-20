import { fileTitleFromVaultPath, normalizeVaultLinkPath } from './projects.ts';
import { isVaultAssetPath, normalizeAssetPath, validateBoardDocument } from './types.ts';
import type { AIBreakdown, BoardDocument, CanvasItem } from './types.ts';

export const STORYBOARD_MD_SUFFIX = '.storyboard.md';
export const STORYBOARD_SCHEMA_VERSION = 1;

const notice = '==Switch to Storyboard View using the top-right toggle or ribbon icon.==';
const indexHeading = '# Storyboard Data';
const linkedHeading = '## Linked Files';
const filesHeading = '## Embedded Files';
const boardHeading = '## Board Data';
const conflictError = 'Unresolved merge conflict in Storyboard Markdown.';
const validationError = 'Board Data failed BoardDocument validation.';

export type ParseStoryboardResult =
  | { ok: true; board: BoardDocument; userNotes: string; customFrontmatter?: string[];
      embeddedFiles: Record<string, string>; warnings: string[] }
  | { ok: false; error: string; raw: string; conflictDetected: boolean };

export function isStoryboardMarkdownPath(path: string): boolean {
  return path.toLowerCase().endsWith(STORYBOARD_MD_SUFFIX);
}

function frontmatterEnd(lines: string[]): number {
  if (!/^\uFEFF?---[ \t]*$/.test(lines[0])) return -1;
  return lines.findIndex((line, i) => i > 0 && /^---[ \t]*$/.test(line));
}

export function hasStoryboardFrontmatter(markdown: string): boolean {
  if (!/^\uFEFF?---[ \t]*\r?\n/.test(markdown)) return false;
  const lines = markdown.split(/\r?\n/);
  const end = frontmatterEnd(lines);
  const marker = /^storyboard-plugin[ \t]*:[ \t]+(?:parsed|"parsed"|'parsed')(?:[ \t]+#.*)?[ \t]*$/;
  return end > 0 && lines.slice(1, end).some(line => marker.test(line));
}

function yamlString(value: string): string {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029]/g, c =>
    '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

function yamlIdentifier(value: string): string {
  // Valid board IDs and slugs can also be YAML booleans, nulls, numbers or dates.
  return /^[a-zA-Z_][\w-]*$/.test(value) && !/^(?:true|false|null|yes|no|on|off)$/i.test(value)
    ? value : yamlString(value);
}

function managedFields(board: BoardDocument) {
  return {
    'storyboard-plugin': 'parsed',
    'storyboard-id': yamlIdentifier(board.id),
    'storyboard-slug': yamlIdentifier(board.slug),
    'storyboard-title': yamlString(board.title),
    'schema-version': String(STORYBOARD_SCHEMA_VERSION),
    published: String(board.published),
    tags: '\n  - storyboard',
  };
}

// Keep the original YAML spelling, including nested mappings, block scalars and
// unindented sequence items. Only a new top-level key changes ownership.
function customFields(lines: readonly string[], managed: object): string[] {
  let keep = false;
  return lines.filter(line => {
    if (/^(?:#|\s*$)/.test(line)) return true;
    if (!/^(?:\s|-(?:\s|$))/.test(line)) {
      const key = /^(?:"((?:\\.|[^"\\])*)"|'((?:''|[^'])*)'|(.+?))[ \t]*:(?=\s|$)/.exec(line);
      if (key) keep = !Object.hasOwn(managed, key[1] ?? key[2] ?? key[3]);
    }
    return keep;
  });
}

function frontmatter(board: BoardDocument, extra: Record<string, string> = {}, custom: readonly string[] = []): string {
  if (custom.some(line => /[\r\n]|^---(?:\s|$)/.test(line))) {
    throw new Error('Invalid frontmatter line');
  }
  const fields = managedFields(board);
  const lines = Object.entries(fields).map(([key, value]) => key + (key === 'tags' ? ':' : ': ') + value);
  for (const key of Object.keys(extra).sort()) {
    if (Object.hasOwn(fields, key)) continue;
    const label = yamlIdentifier(key);
    lines.push(`${label}: ${yamlString(extra[key])}`);
  }
  return ['---', ...lines, ...customFields(custom, { ...fields, ...extra }), '---'].join('\n');
}

function bullet(...parts: Array<string | undefined>): string {
  // A pasted post must not introduce Markdown headings, fences or conflict markers.
  const text = parts.filter(Boolean).join(' · ').replace(/[\r\n]+/g, ' ');
  return '- ' + text.replace(/%%/g, '&#37;&#37;');
}

function cardBullet(item: CanvasItem): string {
  const { xData: post, githubData: repo } = item;
  return bullet(
    item.title, post?.authorName, post?.handle && '@' + post.handle,
    repo && `${repo.owner}/${repo.repo}`, item.url,
    item.verdict !== 'none' ? item.verdict : undefined,
    item.rating === undefined ? undefined : `${item.rating}/5`,
    item.description, post?.text, post?.article?.title, post?.article?.previewText,
    item.pinterestData?.description, repo?.description, item.screenshotData?.caption, item.notes,
  );
}

function breakdownText(data: AIBreakdown): Array<string | undefined> {
  switch (data.sourceKind) {
    case 'x': return [data.problem, data.tradeoff, data.agentPattern, data.boundary, data.openQuestion];
    case 'pinterest': return [data.layout, data.palette, data.typography, data.whyItWorks];
    case 'github': return [data.purpose, data.replaces, data.whenToUse, data.friction];
    case 'other': return [data.keyTakeaway, data.whenToUse, data.tradeoff];
  }
}

function section(heading: string, lines: string[]): string {
  return [heading, ...lines].join('\n');
}

// Only the old web app's exact asset prefix may have a leading slash in board JSON.
function vaultPath(path: string): string | undefined {
  if (path.startsWith('/') && normalizeAssetPath(path)) return path.slice(1);
  return isVaultAssetPath(path) ? path : undefined;
}

function mapItemAssets(item: CanvasItem, map: (path: string, slot: string) => string): CanvasItem {
  const next = { ...item };
  const { thumbnailAsset, xData, pinterestData, githubData, screenshotData } = item;
  if (thumbnailAsset !== undefined) next.thumbnailAsset = map(thumbnailAsset, 'thumbnail');
  if (xData) {
    next.xData = { ...xData, mediaAssets: xData.mediaAssets.map((path, i) => map(path, 'media-' + i)) };
    if (xData.avatarAsset !== undefined) next.xData.avatarAsset = map(xData.avatarAsset, 'avatar');
    if (xData.article?.coverAsset !== undefined) {
      next.xData.article = { ...xData.article, coverAsset: map(xData.article.coverAsset, 'cover') };
    }
  }
  if (pinterestData?.imageAsset !== undefined) {
    next.pinterestData = { ...pinterestData, imageAsset: map(pinterestData.imageAsset, 'pin') };
  }
  if (githubData?.ogAsset !== undefined) {
    next.githubData = { ...githubData, ogAsset: map(githubData.ogAsset, 'og') };
  }
  if (screenshotData) {
    next.screenshotData = { ...screenshotData, imageAsset: map(screenshotData.imageAsset, 'screenshot') };
  }
  return next;
}

function assetKeys(board: BoardDocument): Map<string, string> {
  const keys = new Map<string, string>();
  for (const item of board.items) {
    mapItemAssets(item, (raw, slot) => {
      const path = vaultPath(raw);
      if (path) {
        // Pick the same owner of a shared image regardless of card order or filename.
        const key = 'asset-' + item.id + '-' + slot;
        const previous = keys.get(path);
        if (!previous || key < previous) keys.set(path, key);
      }
      return raw;
    });
  }
  return keys;
}

export function extractBoardAssetPaths(board: BoardDocument): string[] {
  return [...assetKeys(board).keys()].sort();
}

/** The mapper receives the same vault-relative names as extractBoardAssetPaths. */
export function rewriteBoardAssetPaths(board: BoardDocument, mapper: (assetPath: string) => string): BoardDocument {
  function rewrite(raw: string): string {
    const path = vaultPath(raw);
    if (!path) return raw;
    const replacement = mapper(path);
    return replacement === path ? raw : replacement;
  }
  return { ...board, items: board.items.map(item => mapItemAssets(item, rewrite)) };
}

// The core validator permits only simple image names and content/assets paths.
// Keep native paths verbatim. For other vault paths the stable key doubles as
// a valid JSON filename, with the actual target stored in its editable wikilink.
function boardForStorage(board: BoardDocument, keys: Map<string, string>): BoardDocument {
  const references = new Map<string, string>();
  for (const [path, key] of keys) {
    if (normalizeAssetPath(path)) continue;
    const extension = path.slice(path.lastIndexOf('.'));
    const stem = 'storyboard-vault-' + key;
    let name = stem + extension;
    for (let i = 1; keys.has(name); i++) name = stem + '.' + i + extension;
    references.set(path, name);
  }
  return references.size ? rewriteBoardAssetPaths(board, path => references.get(path) ?? path) : board;
}

interface SerializeOptions {
  userNotes?: string;
  extraFrontmatter?: Record<string, string>;
  customFrontmatterLines?: readonly string[];
}

export function serializeBoardToMarkdown(board: BoardDocument, options: SerializeOptions = {}): string {
  return writeMarkdown(board, options, false);
}

export function serializeAndValidateBoardToMarkdown(board: BoardDocument, options: SerializeOptions = {}): string {
  return writeMarkdown(board, options, true);
}

function writeMarkdown(board: BoardDocument, options: SerializeOptions, validate: boolean): string {
  const keys = assetKeys(board);
  const paths = [...keys.keys()];
  const storageBoard = boardForStorage(board, keys);
  const json = JSON.stringify(storageBoard, null, 2);
  const userNotes = options.userNotes?.trim();
  if (validate) {
    const marker = /(?:^|\r?\n)(?:<<<<<<<|=======|>>>>>>>)/;
    if (marker.test(userNotes ?? '') || options.customFrontmatterLines?.some(line => marker.test(line)) ||
        marker.test(json)) {
      throw new Error('Cannot save storyboard: ' + conflictError);
    }
    if (!validateBoardDocument(storageBoard) || paths.some(path => !isVaultAssetPath(path))) {
      throw new Error('Cannot save storyboard: ' + validationError);
    }
  }
  const links = paths.sort().map(path => `${keys.get(path)}: ![[${path}]]`);
  const linkedFileLines = board.items
    .filter((item): item is CanvasItem & { vaultLink: { path: string } } => Boolean(item.vaultLink?.path))
    .map(item => `- link-${item.id}: [[${item.vaultLink.path}]]`);
  let length = 3;
  if (json.includes('```')) {
    for (const [run] of json.matchAll(/`{3,}/g)) length = Math.max(length, run.length + 1);
  }
  const fence = '`'.repeat(length);
  return [
    frontmatter(board, options.extraFrontmatter, options.customFrontmatterLines),
    notice,
    userNotes,
    indexHeading,
    section('## Clipped Cards', board.items.map(cardBullet)),
    section('## AI Reads', board.aiNotes.map(note => bullet(
      note.title, note.commentary, ...breakdownText(note.breakdown),
    ))),
    section('## Margin Notes', board.judgmentNotes.map(note => bullet(note.text))),
    linkedFileLines.length > 0 ? section(linkedHeading, linkedFileLines) : '',
    section(filesHeading, links),
    ['%%', boardHeading, fence + 'json', json, fence, '%%', ''].join('\n'),
  ].filter(Boolean).join('\n\n');
}

function readLinkedFiles(lines: string[], knownIds: ReadonlySet<string>, warnings: string[]): Map<string, string> {
  const seen = new Set<string>();
  const links = new Map<string, string>();
  for (const line of lines) {
    if (line.startsWith('#')) break;
    if (!line.trim()) continue;
    const match = /^-\s*(?:link-)?([\w-]+):\s*\[\[([^\[\]|]+)(?:\|[^\[\]]*)?\]\]\s*$/.exec(line);
    if (!match || !knownIds.has(match[1])) continue;
    const [, itemId, rawPath] = match;
    if (seen.has(itemId)) {
      links.delete(itemId);
      warnings.push(`Ignored duplicate linked file entry for ${itemId}.`);
    } else {
      const clean = normalizeVaultLinkPath(rawPath);
      if (clean) links.set(itemId, clean);
      else warnings.push(`Ignored unsafe linked file path for ${itemId}.`);
    }
    seen.add(itemId);
  }
  return links;
}

function readEmbeddedFiles(lines: string[], keys: Map<string, string>, warnings: string[]): Map<string, string> {
  const known = new Set(keys.values());
  const seen = new Set<string>();
  const links = new Map<string, string>();
  for (const line of lines) {
    if (line.startsWith('#')) break;
    if (!line.trim()) continue;
    const match = /^([\w-]+):\s*!\[\[([^\[\]|]+)(?:\|[^\[\]]*)?\]\]\s*$/.exec(line);
    if (!match || !known.has(match[1])) {
      warnings.push('Ignored an unrecognized embedded file entry.');
      continue;
    }
    const [, key, path] = match;
    if (seen.has(key)) {
      links.delete(key);
      warnings.push(`Ignored duplicate embedded file key ${key}.`);
    } else if (!isVaultAssetPath(path)) {
      warnings.push(`Ignored unsafe embedded file path for ${key}.`);
    } else {
      links.set(key, path);
    }
    seen.add(key);
  }
  return links;
}

export function parseBoardFromMarkdown(markdown: string): ParseStoryboardResult {
  function failure(error: string, conflictDetected = false): ParseStoryboardResult {
    return { ok: false, error, raw: markdown, conflictDetected };
  }

  const lines = markdown.replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  if (lines.some(line => /^(?:<<<<<<<|=======|>>>>>>>)/.test(line))) {
    return failure(conflictError, true);
  }

  // Anchor both ends of the final comment. An earlier example in the prose must
  // never become the recovery source when the real board has been truncated.
  const heading = lines.lastIndexOf(boardHeading);
  const end = lines.length - 1;
  if (heading < 1 || lines[heading - 1] !== '%%' || lines[end] !== '%%') {
    return failure('Missing or incomplete Board Data comment.');
  }
  const opening = /^(`{3,})json[ \t]*$/.exec(lines[heading + 1]);
  if (!opening || end <= heading + 3 || lines[end - 1].trimEnd() !== opening[1]) {
    return failure('Missing or incomplete Board Data JSON fence.');
  }

  let data: unknown;
  try {
    data = JSON.parse(lines.slice(heading + 2, end - 1).join('\n'));
  } catch {
    return failure('Malformed Board Data JSON.');
  }
  if (!validateBoardDocument(data)) return failure(validationError);

  const warnings: string[] = [];
  const headerEnd = frontmatterEnd(lines);
  const customFrontmatter = headerEnd > 0 ? customFields(lines.slice(1, headerEnd), managedFields(data)) : [];
  const body = lines.slice(headerEnd + 1, heading - 1);
  const start = body.indexOf(notice);
  const index = body.lastIndexOf(indexHeading);
  const userNotes = body.slice(start + 1, index < 0 ? body.length : index)
    .join('\n').trim();

  const linkedIdx = body.lastIndexOf(linkedHeading);
  const vaultItemIds = new Set(data.items.filter(item => item.vaultLink).map(item => item.id));
  const wikilinkUpdates = index >= 0 && linkedIdx > index && vaultItemIds.size > 0
    ? readLinkedFiles(body.slice(linkedIdx + 1), vaultItemIds, warnings)
    : new Map<string, string>();

  const files = body.lastIndexOf(filesHeading);
  const keys = assetKeys(data);
  const links = readEmbeddedFiles(index >= 0 && files > index ? body.slice(files + 1) : [], keys, warnings);
  const renames = new Map<string, string>();
  for (const [oldPath, key] of keys) {
    const path = links.get(key);
    if (!path && oldPath.startsWith('storyboard-vault-' + key + '.')) {
      return failure(`Missing or unsafe embedded file for vault reference ${key}.`);
    }
    if (path && path !== oldPath) renames.set(oldPath, path);
  }
  let board = renames.size ? rewriteBoardAssetPaths(data, path => renames.get(path) ?? path) : data;
  if (wikilinkUpdates.size > 0) {
    let itemsChanged = false;
    const nextItems = board.items.map(item => {
      if (!item.vaultLink) return item;
      const updatedPath = wikilinkUpdates.get(item.id);
      if (!updatedPath || updatedPath === item.vaultLink.path) return item;
      itemsChanged = true;
      const prevAutoTitle = fileTitleFromVaultPath(item.vaultLink.path);
      const nextTitle = item.title === prevAutoTitle ? fileTitleFromVaultPath(updatedPath) : item.title;
      return { ...item, title: nextTitle, vaultLink: { path: updatedPath } };
    });
    if (itemsChanged) board = { ...board, items: nextItems };
  }
  return { ok: true, board, userNotes, embeddedFiles: Object.fromEntries(links), warnings,
    ...(customFrontmatter.length ? { customFrontmatter } : {}) };
}
