import { checkJsonNumber, parseBoardDataJson } from './boardDataJson.ts';
import { customFields, readFrontmatter, scanYaml, supportsSchema, updateYaml } from './frontmatterYaml.ts';
import { fileTitleFromVaultPath, normalizeVaultLinkPath } from './projects.ts';
import { isRecord, isVaultAssetPath, normalizeAssetPath, validateBoardDocument } from './types.ts';
import type { AIBreakdown, BoardDocument, CanvasItem } from './types.ts';

export { hasStoryboardFrontmatter } from './frontmatterYaml.ts';

export const STORYBOARD_MD_SUFFIX = '.storyboard.md';
export const STORYBOARD_SCHEMA_VERSION = 1;

const notice = '==Switch to Storyboard View using the top-right toggle or ribbon icon.==';
const indexHeading = '# Storyboard Data';
const linkedHeading = '## Linked Files';
const filesHeading = '## Embedded Files';
const boardHeading = '## Board Data';
const generatedHeadings = ['## Clipped Cards', '## AI Reads', '## Margin Notes', '## Canvas Text', linkedHeading, filesHeading];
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

function frontmatter(board: BoardDocument, options: SerializeOptions, yaml: ReturnType<typeof readFrontmatter>): string {
  const { extraFrontmatter: extra = {}, customFrontmatterLines: custom = [] } = options;
  const fields = managedFields(board);
  if (yaml) return yaml.opening + updateYaml(yaml, fields) + yaml.closing;
  if (custom.some(line => /[\r\n]|^---(?:\s|$)/.test(line))) {
    throw new Error('Invalid frontmatter line');
  }
  const lines = Object.entries(fields).map(([key, value]) => key + (key === 'tags' ? ':' : ': ') + value);
  for (const key of Object.keys(extra).sort()) {
    if (Object.hasOwn(fields, key)) continue;
    const label = yamlIdentifier(key);
    lines.push(`${label}: ${yamlString(extra[key])}`);
  }
  if (custom.length) {
    const source = custom.join('\n') + '\n';
    lines.push(...(conflictMarker.test(source) ? custom : customFields(scanYaml(source), { ...fields, ...extra })));
  }
  return ['---', ...lines, '---'].join('\n');
}

function bullet(...parts: Array<string | undefined>): string {
  // A pasted post must not introduce Markdown headings, fences or conflict markers.
  const text = parts.filter(Boolean).join(' · ').replace(/[\r\n]+/g, ' ');
  return '- ' + text.replace(/%%/g, '&#37;&#37;');
}

function cardBullet(item: CanvasItem): string {
  const { xData: post, githubData: repo, articleData } = item;
  return bullet(
    item.title, post?.authorName, post?.handle && '@' + post.handle,
    articleData?.author, articleData?.siteName,
    repo && `${repo.owner}/${repo.repo}`, repo?.filePath, repo?.number ? '#' + repo.number : undefined, repo?.state, item.url,
    item.verdict !== 'none' ? item.verdict : undefined,
    item.rating === undefined ? undefined : `${item.rating}/5`,
    item.description, post?.text, post?.article?.title, post?.article?.previewText,
    item.pinterestData?.description, repo?.description !== item.description ? repo?.description : undefined,
    item.screenshotData?.caption, item.notes,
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
  const { id, thumbnailAsset, xData, articleData, pinterestData, githubData, screenshotData } = item;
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
  if (articleData) {
    const copy = dest && { ...articleData, mediaAssets: new Array<string>(articleData.mediaAssets.length) };
    for (let i = 0; i < articleData.mediaAssets.length; i++) {
      const path = visit(articleData.mediaAssets[i], id, 'article', i);
      if (copy) copy.mediaAssets[i] = path;
    }
    if (dest && copy) dest.articleData = copy;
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
const placeholderName = /^storyboard-vault-(asset-[\w-]+)(?:\.\d+)?\.[^./]+$/;
type StoredBoard = BoardDocument & { vaultAssetPlaceholders?: Record<string, string> };

function boardForStorage(board: BoardDocument, keys: Map<string, string>): StoredBoard {
  const references = new Map<string, string>();
  const vaultAssetPlaceholders: Record<string, string> = {};
  for (const [path, key] of keys) {
    if (normalizeAssetPath(path)) continue;
    const extension = path.slice(path.lastIndexOf('.'));
    const stem = 'storyboard-vault-' + key;
    let name = stem + extension;
    for (let i = 1; keys.has(name); i++) name = stem + '.' + i + extension;
    references.set(path, name);
    vaultAssetPlaceholders[name] = key;
  }
  if (references.size) {
    return { ...rewriteBoardAssetPaths(board, path => references.get(path) ?? path), vaultAssetPlaceholders };
  }
  for (const path of keys.keys()) {
    if (path.startsWith('storyboard-vault-asset-')) return { ...board, vaultAssetPlaceholders };
  }
  return board;
}

interface SerializeOptions {
  sourceMarkdown?: string;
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

function trimBlankLines(lines: readonly string[]): string {
  let first = 0, end = lines.length;
  while (first < end && !lines[first].trim()) first++;
  while (end > first && !lines[end - 1].trim()) end--;
  return lines.slice(first, end).join('\n');
}

function outsideFences(lines: readonly string[]) {
  let fence = '';
  const visible = lines.map(line => {
    const run = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (run && run[1].startsWith(fence) && /^[ \t]*$/.test(run[2])) fence = '';
      return undefined;
    }
    if (!run || (run[1][0] === '`' && run[2].includes('`'))) return line;
    fence = run[1];
    return undefined;
  });
  return { visible, unclosedFence: Boolean(fence) };
}

function proseConflict(visible: readonly (string | undefined)[]): boolean {
  return visible.some((line, i) => {
    if (!line) return false;
    if (/^ {0,3}(?:<<<<<<<|>>>>>>>)/.test(line)) return true;
    if (!line.startsWith('=======')) return false;
    const previous = visible[i - 1];
    return !/^=+[ \t]*$/.test(line) || !previous?.trim() || previous === notice || /^ {0,3}#{1,6}(?:[ \t]|$)/.test(previous);
  });
}

interface WikiLink {
  path: string;
  suffix: string;
}

function readIndex(lines: string[], visible: (string | undefined)[], index: number) {
  const sections = new Map<string, string[]>([[indexHeading, []]]);
  const linked = new Map<string, WikiLink>();
  const embedded = new Map<string, WikiLink>();
  const seen = new Set<string>();
  const warnings: string[] = [];
  let heading = indexHeading;
  let generated = false;
  for (let i = index + 1; i < lines.length; i++) {
    const line = visible[i];
    if (line && generatedHeadings.includes(line)) {
      heading = line;
      generated = true;
      if (!sections.has(heading)) sections.set(heading, []);
      continue;
    }
    if (line && /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line)) generated = false;
    if (generated && line?.trim()) {
      if (heading === linkedHeading) {
        const link = /^-\s*(?:link-)?([\w-]+):\s*\[\[([^\[\]|#]+)((?:#[^\[\]|]*)?(?:\|[^\[\]]*)?)\]\]\s*$/.exec(line);
        if (link) {
          const [, id, raw, suffix] = link;
          const path = normalizeVaultLinkPath(raw);
          if (!path || linked.has(id)) throw new Error('Unsafe or duplicate linked file entry: ' + id);
          linked.set(id, { path, suffix });
          continue;
        }
        if (/^-\s*(?:link-|[\w-]+:\s*\[\[)/.test(line)) throw new Error('Invalid linked file entry.');
      } else if (heading === filesHeading) {
        const link = /^([\w-]+):\s*!\[\[([^\[\]|]*)((?:\|[^\[\]]*)?)\]\]\s*$/.exec(line);
        if (link) {
          const [, key, path, suffix] = link;
          if (seen.has(key)) {
            embedded.delete(key);
            warnings.push('Ignored duplicate embedded file key ' + key + '.');
          } else if (!isVaultAssetPath(path) || key === '__proto__') {
            warnings.push('Ignored unsafe embedded file entry for ' + key + '.');
          } else {
            embedded.set(key, { path, suffix });
          }
          seen.add(key);
          continue;
        }
        if (/^(?:asset-|[\w-]+:\s*!\[\[)/.test(line)) warnings.push('Ignored an unrecognized embedded file entry.');
      } else if (line.startsWith('- ')) continue;
    }
    if (lines[i].trim() && heading !== linkedHeading && heading !== filesHeading) generated = false;
    sections.get(heading)!.push(lines[i]);
  }
  return { sections, linked, embedded, warnings };
}

function readSource(markdown: string) {
  const raw = markdown.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n').trimEnd();
  let yaml;
  try {
    yaml = readFrontmatter(raw);
  } catch (error) {
    if (conflictMarker.test(raw)) throw new Error(conflictError);
    throw error;
  }
  const start = yaml?.bodyStart ?? 0;
  const marker = '%%\n' + boardHeading + '\n';
  const comment = raw.lastIndexOf(marker);
  const lines = raw.slice(start, comment < start ? undefined : comment).split('\n');
  const { visible, unclosedFence } = outsideFences(lines);
  const competing = visible.findIndex((line, i) => line === boardHeading && visible[i - 1] === '%%');
  const dataStart = competing < 0 ? lines.length : competing;
  const index = visible.lastIndexOf(indexHeading, dataStart);
  const proseEnd = index < 0 ? dataStart : index;
  if ((yaml && conflictMarker.test(yaml.source)) || proseConflict(visible.slice(0, proseEnd)) ||
      lines.slice(proseEnd).some(line => conflictMarker.test(line)) ||
      (comment >= start && conflictMarker.test(raw.slice(comment)))) throw new Error(conflictError);
  if (yaml && !supportsSchema(yaml, STORYBOARD_SCHEMA_VERSION)) throw new Error('Unsupported storyboard schema version.');
  if (comment < start || (comment > 0 && raw[comment - 1] !== '\n') || !raw.endsWith('\n%%') ||
      unclosedFence) throw new Error('Missing or incomplete Board Data comment.');
  if (competing >= 0) throw new Error('Multiple Board Data comments.');
  const opening = comment + marker.length;
  const jsonStart = raw.indexOf('\n', opening) + 1;
  const closing = raw.lastIndexOf('\n', raw.length - 4) + 1;
  const fence = /^(`{3,}|~{3,})json[ \t]*$/.exec(raw.slice(opening, jsonStart - 1));
  if (!fence || closing <= jsonStart || raw.slice(closing, -3).trimEnd() !== fence[1]) {
    throw new Error('Missing or incomplete Board Data JSON fence.');
  }
  const prose = lines.slice(0, proseEnd);
  const toggle = visible.indexOf(notice);
  const hasNotice = toggle >= 0 && toggle < proseEnd;
  const userNotes = hasNotice
    ? [trimBlankLines(prose.slice(0, toggle)), trimBlankLines(prose.slice(toggle + 1))].filter(Boolean).join('\n\n')
    : trimBlankLines(prose);
  return {
    yaml, userNotes, prose: hasNotice ? trimBlankLines(prose) : undefined,
    index: readIndex(lines, visible, proseEnd), json: raw.slice(jsonStart, closing),
  };
}

function writeMarkdown(board: BoardDocument, options: SerializeOptions, validate: boolean): string {
  const source = options.sourceMarkdown === undefined ? undefined : readSource(options.sourceMarkdown);
  const index = source?.index;
  const keys = assetKeys(board);
  const paths = [...keys.keys()];
  const storageBoard = boardForStorage(board, keys);
  const json = JSON.stringify(storageBoard, validate ? checkJsonNumber : undefined, 2);
  const userNotes = trimBlankLines((options.userNotes ?? source?.userNotes ?? '').split(/\r?\n/));
  if (validate) {
    if (index?.warnings.length) throw new Error('Cannot save storyboard: ' + index.warnings.join(' '));
    const { visible, unclosedFence } = outsideFences(userNotes.split('\n'));
    if (proseConflict(visible) ||
        options.customFrontmatterLines?.some(line => conflictMarker.test(line)) || conflictMarker.test(json)) {
      throw new Error('Cannot save storyboard: ' + conflictError);
    }
    if (unclosedFence) throw new Error('Cannot save storyboard: Unclosed code fence in user notes.');
    if (!validateBoardDocument(storageBoard) || paths.some(path => !isVaultAssetPath(path))) {
      throw new Error('Cannot save storyboard: ' + validationError);
    }
  }
  const displays = new Map<string, string>();
  if (index) for (const { path, suffix } of index.embedded.values()) displays.set(path, suffix);
  const links = paths.sort().map(path => {
    const key = keys.get(path)!;
    const display = index?.embedded.get(key)?.suffix ?? displays.get(path) ?? '';
    return key + ': ![[' + path + display + ']]';
  });
  const linkedFileLines = board.items
    .filter((item): item is CanvasItem & { vaultLink: { path: string } } => Boolean(item.vaultLink?.path))
    .map(item => '- link-' + item.id + ': [[' + item.vaultLink.path + (index?.linked.get(item.id)?.suffix ?? '') + ']]');
  let length = 3;
  if (json.includes('```')) {
    for (const [run] of json.matchAll(/`{3,}/g)) length = Math.max(length, run.length + 1);
  }
  const fence = '`'.repeat(length);
  const prose = source?.prose && userNotes === source.userNotes
    ? source.prose : [notice, userNotes].filter(Boolean).join('\n\n');
  const generated = new Map<string, string[]>([
    [indexHeading, []],
    ['## Clipped Cards', board.items.map(cardBullet)],
    ['## AI Reads', board.aiNotes.map(note => bullet(
      note.title, note.commentary, ...breakdownText(note.breakdown),
      note.verdict && note.verdict !== 'none' ? note.verdict : undefined,
    ))],
    ['## Margin Notes', board.judgmentNotes.map(note => bullet(
      note.text, note.verdict && note.verdict !== 'none' ? note.verdict : undefined,
    ))],
    ['## Canvas Text', board.texts?.map(item => bullet(item.text)) ?? []],
    [linkedHeading, linkedFileLines],
    [filesHeading, links],
  ]);
  const parts = [frontmatter(board, options, source?.yaml), prose];
  for (const [heading, rows] of generated) {
    if (rows.length || (heading !== '## Canvas Text' && heading !== linkedHeading)) parts.push(section(heading, rows));
    const extra = index?.sections.get(heading);
    if (extra?.length) parts.push(trimBlankLines(extra));
  }
  const result = [parts.filter(Boolean).join('\n\n'), '', '%%', boardHeading, fence + 'json', json, fence, '%%', ''].join('\n');
  const bom = options.sourceMarkdown?.startsWith('\uFEFF') ? '\uFEFF' : '';
  return bom + (options.sourceMarkdown?.includes('\r\n') ? result.replaceAll('\n', '\r\n') : result);
}

export function parseBoardFromMarkdown(markdown: string, options?: { previousBoard?: BoardDocument }): ParseStoryboardResult {
  function failure(error: string, conflictDetected = false): ParseStoryboardResult {
    return { ok: false, error, raw: markdown, conflictDetected };
  }

  let source;
  try {
    source = readSource(markdown);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return failure(message, message === conflictError);
  }
  let stored: unknown;
  try {
    stored = parseBoardDataJson(source.json);
  } catch {
    return failure('Malformed Board Data JSON.');
  }
  if (!validateBoardDocument(stored)) return failure(validationError);
  const { vaultAssetPlaceholders: placeholders, ...data } = stored as StoredBoard;
  if (placeholders !== undefined && (!isRecord(placeholders) ||
      Object.entries(placeholders).some(([name, key]) => !normalizeAssetPath(name) || placeholderName.exec(name)?.[1] !== key))) {
    return failure('Invalid vault asset placeholders.');
  }

  const { yaml, userNotes, index: { warnings, embedded, linked } } = source;
  const customFrontmatter = yaml ? customFields(yaml, managedFields(data)) : [];
  const renames = new Map<string, string>();
  for (const [oldPath, key] of assetKeys(data)) {
    const reference = placeholders === undefined ? placeholderName.exec(oldPath)?.[1] : placeholders[oldPath];
    const path = embedded.get(reference ?? key)?.path;
    if (reference && !path) return failure('Missing or unsafe embedded file for vault reference ' + reference + '.');
    if (path && path !== oldPath) renames.set(oldPath, path);
  }
  let board = renames.size ? rewriteBoardAssetPaths(data, path => renames.get(path) ?? path) : data;
  if (linked.size) {
    const previous = new Map(options?.previousBoard?.items.map(item => [item.id, item.vaultLink?.path]));
    const items = [...board.items];
    for (const [i, item] of items.entries()) {
      if (!item.vaultLink) continue;
      const path = linked.get(item.id)?.path;
      const jsonPath = item.vaultLink.path;
      if (!path || path === jsonPath) continue;
      const base = previous.get(item.id);
      if (path === base) continue;
      if (base !== undefined && jsonPath !== base) return failure('Conflicting linked file paths for ' + item.id + '.', true);
      const title = item.title === fileTitleFromVaultPath(jsonPath) ? fileTitleFromVaultPath(path) : item.title;
      items[i] = { ...item, title, vaultLink: { path } };
    }
    board = { ...board, items };
  }
  const embeddedFiles = Object.fromEntries([...embedded].map(([key, link]) => [key, link.path]));
  return { ok: true, board, userNotes, embeddedFiles, warnings,
    ...(customFrontmatter.length ? { customFrontmatter } : {}) };
}
