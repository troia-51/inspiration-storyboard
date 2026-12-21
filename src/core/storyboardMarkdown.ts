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
const conflictMarker = /(?:^\uFEFF?|\n)(?:<<<<<<<|=======|>>>>>>>)/;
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
  let end = markdown.indexOf('\n---');
  while (end !== -1) {
    const newline = markdown.indexOf('\n', end + 4);
    const lineEnd = newline === -1 ? markdown.length : newline;
    if (/^[ \t]*\r?$/.test(markdown.slice(end + 4, lineEnd))) {
      return /\nstoryboard-plugin[ \t]*:[ \t]+(?:parsed|"parsed"|'parsed')(?:[ \t]+#[^\r\n]*)?[ \t]*\r?(?:\n|$)/
        .test(markdown.slice(0, end));
    }
    end = markdown.indexOf('\n---', end + 4);
  }
  return false;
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

// Enumeration borrows each existing field. Only rewriting supplies a destination card.
function visitItemAssets(item: CanvasItem, visit: (path: string, id: string, slot: string, index?: number) => string,
  dest?: CanvasItem) {
  const { id, thumbnailAsset, xData, pinterestData, githubData, screenshotData } = item;
  if (thumbnailAsset !== undefined) {
    const path = visit(thumbnailAsset, id, 'thumbnail');
    if (dest) dest.thumbnailAsset = path;
  }
  if (xData) {
    const copy = dest && { ...xData, mediaAssets: new Array<string>(xData.mediaAssets.length) };
    for (let i = 0; i < xData.mediaAssets.length; i++) {
      const path = visit(xData.mediaAssets[i], id, 'media', i);
      if (copy) copy.mediaAssets[i] = path;
    }
    if (xData.avatarAsset !== undefined) {
      const path = visit(xData.avatarAsset, id, 'avatar');
      if (copy) copy.avatarAsset = path;
    }
    if (xData.article?.coverAsset !== undefined) {
      const path = visit(xData.article.coverAsset, id, 'cover');
      if (copy) copy.article = { ...xData.article, coverAsset: path };
    }
    if (dest && copy) dest.xData = copy;
  }
  if (pinterestData?.imageAsset !== undefined) {
    const path = visit(pinterestData.imageAsset, id, 'pin');
    if (dest) dest.pinterestData = { ...pinterestData, imageAsset: path };
  }
  if (githubData?.ogAsset !== undefined) {
    const path = visit(githubData.ogAsset, id, 'og');
    if (dest) dest.githubData = { ...githubData, ogAsset: path };
  }
  if (screenshotData) {
    const path = visit(screenshotData.imageAsset, id, 'screenshot');
    if (dest) dest.screenshotData = { ...screenshotData, imageAsset: path };
  }
}

function assetKeys(board: BoardDocument): Map<string, string> {
  const keys = new Map<string, string>();
  function collect(raw: string, id: string, slot: string, index?: number) {
    const path = vaultPath(raw);
    if (!path) return raw;
    const key = 'asset-' + id + '-' + slot + (index === undefined ? '' : '-' + index);
    const previous = keys.get(path);
    if (!previous || key < previous) keys.set(path, key);
    return raw;
  }
  for (const item of board.items) visitItemAssets(item, collect);
  return keys;
}

export function extractBoardAssetPaths(board: BoardDocument): string[] {
  const paths = new Set<string>();
  function collect(raw: string) {
    if (!paths.has(raw)) {
      const path = vaultPath(raw);
      if (path) paths.add(path);
    }
    return raw;
  }
  for (const item of board.items) visitItemAssets(item, collect);
  return [...paths].sort();
}

/** The mapper receives the same vault-relative names as extractBoardAssetPaths. */
export function rewriteBoardAssetPaths(board: BoardDocument, mapper: (assetPath: string) => string): BoardDocument {
  function rewrite(raw: string): string {
    const path = vaultPath(raw);
    if (!path) return raw;
    const replacement = mapper(path);
    return replacement === path ? raw : replacement;
  }
  return { ...board, items: board.items.map(item => {
    const copy = { ...item };
    visitItemAssets(item, rewrite, copy);
    return copy;
  }) };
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
  const userNotes = options.userNotes?.trim().replace(/\r\n/g, '\n');
  if (validate) {
    if (conflictMarker.test(userNotes ?? '') || options.customFrontmatterLines?.some(line => conflictMarker.test(line)) ||
        conflictMarker.test(json)) {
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
  const prose = [
    frontmatter(board, options.extraFrontmatter, options.customFrontmatterLines),
    notice,
    userNotes,
    indexHeading,
    section('## Clipped Cards', board.items.map(cardBullet)),
    section('## AI Reads', board.aiNotes.map(note => bullet(
      note.title, note.commentary, ...breakdownText(note.breakdown),
      note.verdict && note.verdict !== 'none' ? note.verdict : undefined,
    ))),
    section('## Margin Notes', board.judgmentNotes.map(note => bullet(
      note.text, note.verdict && note.verdict !== 'none' ? note.verdict : undefined,
    ))),
    board.texts?.length ? section('## Canvas Text', board.texts.map(item => bullet(item.text))) : '',
    linkedFileLines.length > 0 ? section(linkedHeading, linkedFileLines) : '',
    section(filesHeading, links),
  ].filter(Boolean).join('\n\n');
  return [prose, '', '%%', boardHeading, fence + 'json', json, fence, '%%', ''].join('\n');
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

  if (conflictMarker.test(markdown)) return failure(conflictError, true);
  const raw = (markdown.charCodeAt(0) === 0xfeff ? markdown.slice(1) : markdown).trimEnd();
  // Work backwards from the final comment. A fenced example in prose is not a recovery source.
  const heading = raw.lastIndexOf('\n' + boardHeading);
  const comment = heading - (raw.charCodeAt(heading - 1) === 13 ? 3 : 2);
  const headingEnd = heading + 1 + boardHeading.length;
  const opening = headingEnd + (raw.charCodeAt(headingEnd) === 13 ? 2 : 1);
  if (comment < 0 || !raw.startsWith('%%', comment) || (comment > 0 && raw[comment - 1] !== '\n') ||
    raw[opening - 1] !== '\n' || !raw.endsWith('\n%%')) {
    return failure('Missing or incomplete Board Data comment.');
  }
  const jsonStart = raw.indexOf('\n', opening) + 1;
  const closing = raw.lastIndexOf('\n', raw.length - 4) + 1;
  const fence = /^(`{3,})json[ \t]*\r?$/.exec(raw.slice(opening, jsonStart - 1));
  if (!fence || jsonStart <= opening || closing <= jsonStart || raw.slice(closing, -3).trimEnd() !== fence[1]) {
    return failure('Missing or incomplete Board Data JSON fence.');
  }
  let data: unknown;
  try {
    data = JSON.parse(raw.slice(jsonStart, closing));
  } catch {
    return failure('Malformed Board Data JSON.');
  }
  if (!validateBoardDocument(data)) return failure(validationError);

  const warnings: string[] = [];
  const lines = raw.slice(0, comment).split(/\r?\n/);
  const headerEnd = frontmatterEnd(lines);
  const customFrontmatter = headerEnd > 0 ? customFields(lines.slice(1, headerEnd), managedFields(data)) : [];
  const body = lines.slice(headerEnd + 1);
  const index = body.lastIndexOf(indexHeading);
  if (index >= 0 && body.some((line, i) => i > index && line === boardHeading && body[i - 1] === '%%')) {
    return failure('Multiple Board Data comments after the storyboard index.');
  }
  const prose = body.slice(0, index < 0 ? body.length : index);
  const start = prose.indexOf(notice);
  const userNotes = start < 0 ? prose.join('\n').trim() :
    [prose.slice(0, start), prose.slice(start + 1)].map(lines => lines.join('\n').trim()).filter(Boolean).join('\n\n');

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
