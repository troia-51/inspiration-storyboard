import type { WorkspaceAdapter } from '../api/storageAdapter';
import { assetFilename } from '../core/sourceFetchCore';
import { orderBoards } from '../core/boardOrder';
import {
  fileStampFromStat, stampsEqual, type BoardLayoutCache, type StoryboardBoardCache,
} from '../core/storyboardBoardCache';
import type { VaultNoteCaptureResult } from '../core/obsidianLinkParser';
import {
  isValidProjectKey,
  normalizeVaultFolder,
  fileBasename,
  projectFolderPath,
  projectKeyFromBoardPath,
  projectKeyFromName,
  storyboardFilenameStem,
  type ProjectKey,
} from '../core/projects';
import {
  canvasItemToInboxItem, createBoard, deleteNode, demoteBoardItemToInbox, detachNotesFromSources,
  nodeIds, promoteInboxItemToBoard, renameBoard, rewriteVaultLinkPath,
} from '../core/store';
import {
  extractBoardAssetPaths, isStoryboardMarkdownPath, parseBoardFromMarkdown, rewriteBoardAssetPaths,
  serializeAndValidateBoardToMarkdown, STORYBOARD_MD_SUFFIX,
} from '../core/storyboardMarkdown';
import { isBoardOrder, isRecord, isValidBoardSlug, normalizeSiteTitle, validateBoardDocument } from '../core/types';
import type { BoardDocument, InboxItem, SiteConfig, WorkspaceState } from '../core/types';
import { reconcileDeletedPositions, restoreDeletionDetailed, type DeletedPositions } from '../core/undoHistory';
import { captureImageInObsidian, captureUrlInObsidian, type ObsidianFetcherDeps } from './obsidianFetchers';

export interface ObsidianStoryboardSettings {
  boardsFolder: string;
  attachmentsFolder: string;
  autoOpenStoryboardMarkdown: boolean;
  site: SiteConfig;
  inbox: InboxItem[];
}

export const DEFAULT_OBSIDIAN_SETTINGS: ObsidianStoryboardSettings = {
  boardsFolder: 'Storyboard',
  attachmentsFolder: 'Attachment transfer🚒/Storyboard',
  autoOpenStoryboardMarkdown: true,
  site: { title: 'Storyboard', subtitle: '', author: '', handle: '', bio: '' },
  inbox: [],
};

export interface VaultFileLike {
  path: string;
  stat?: { mtime?: number; size?: number };
}

export type VaultChangeListener = (path: string, kind: 'modify' | 'delete' | 'create', file?: VaultFileLike) => void;

interface PendingDraft {
  board: BoardDocument;
  base: BoardDocument;
  file?: VaultFileLike;
  invalidated?: boolean;
}

export interface ObsidianVaultHost {
  pendingDrafts?: Map<string, PendingDraft>;
  boardCache?: StoryboardBoardCache;
  layoutCache?: BoardLayoutCache;
  markInternalWrite?(filePath: string, raw: string, expectedSize?: number): void;
  getMarkdownFiles(): VaultFileLike[];
  getFileByPath(path: string): VaultFileLike | null;
  isSameFile?(a: VaultFileLike, b: VaultFileLike): boolean;
  readFile(file: VaultFileLike): Promise<string>;
  createFile(path: string, content: string): Promise<VaultFileLike>;
  processFile(file: VaultFileLike, updater: (current: string) => string): Promise<string>;
  trashFile(file: VaultFileLike): Promise<void>;
  ensureFolder(folderPath: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  createBinary(path: string, data: ArrayBuffer): Promise<VaultFileLike>;
  getResourcePath(path: string): string;
  requestUrl: ObsidianFetcherDeps['requestUrl'];
  getSettings(): ObsidianStoryboardSettings;
  saveSettings(next: ObsidianStoryboardSettings): Promise<void>;
  updateSettings?(updater: (latest: ObsidianStoryboardSettings) => ObsidianStoryboardSettings): Promise<void>;
  onOpenAsMarkdown?(filePath: string): void;
  onOpenLeafAsMarkdown?(filePath: string, leaf: unknown): void;
  renameFile?(file: VaultFileLike, newPath: string): Promise<VaultFileLike>;
  listProjectFolders?(boardsFolder: string): string[];
  revealFile?(filePath: string): Promise<boolean>;
  pickVaultFile?(): Promise<string | null>;
  resolveDroppedVaultFiles?(dataTransfer: DataTransfer | null, currentBoardPath?: string | null): string[];
  resolveVaultNoteLink?(rawInput: string, currentBoardPath?: string | null): Promise<VaultNoteCaptureResult>;
  openVaultFile?(vaultPath: string): Promise<void>;
  subscribeVaultRename?(listener: (oldPath: string, newPath: string) => void): () => void;
  subscribeVaultChange?(listener: VaultChangeListener): () => void;
}

export interface CorruptBoardNotice {
  filePath: string;
  error: string;
  conflictDetected: boolean;
}

interface LinkRename {
  oldPath: string;
  newPath: string;
  itemIds: Set<string>;
  assets: Map<string, string>;
}

function movedPath(path: string, oldPath: string, newPath: string) {
  return path === oldPath || path.startsWith(oldPath + '/') ? newPath + path.slice(oldPath.length) : path;
}

function applyAssetRename(board: BoardDocument, assets: ReadonlyMap<string, string>) {
  return assets.size ? rewriteBoardAssetPaths(board, path => assets.get(path) ?? path) : board;
}

function applyLinkRenames(board: BoardDocument, renames: readonly LinkRename[]): BoardDocument {
  for (const { oldPath, newPath, itemIds, assets } of renames) {
    board = applyAssetRename(rewriteVaultLinkPath(board, oldPath, newPath, itemIds), assets);
  }
  return board;
}

function recordLinkRename(board: BoardDocument, renames: LinkRename[], oldPath: string, newPath: string) {
  const updated = rewriteVaultLinkPath(board, oldPath, newPath);
  const assets = new Map<string, string>();
  for (const path of extractBoardAssetPaths(board)) {
    const next = movedPath(path, oldPath, newPath);
    if (next !== path) assets.set(path, next);
  }
  if (updated === board && !assets.size) return board;
  // Rewriting assets copies every card. Identify changed wikilinks before that copy.
  const itemIds = new Set(updated.items.filter((item, i) => item !== board.items[i]).map(item => item.id));
  renames.push({ oldPath, newPath, itemIds, assets });
  return applyAssetRename(updated, assets);
}

interface BoardEntry {
  filePath: string;
  file?: VaultFileLike;
  invalidated?: boolean;
  userNotes: string;
  customFrontmatterLines?: string[];
  lastKnownBoard: BoardDocument;
  linkRenames: LinkRename[];
  sourceMarkdown?: string;
  deletedPositions?: DeletedPositions[];
}

interface DeletedEntry extends BoardEntry {
  deletedBoard: BoardDocument;
}

// All panes registered by one plugin share the host, but each has its own
// workspace index and its own baseline for detecting concurrent edits.
const hostQueues = new WeakMap<ObsidianVaultHost, Map<string, Promise<unknown>>>();

function folderPath(path: string) {
  const folder = normalizeVaultFolder(path);
  if (folder === null) throw new Error('Invalid vault folder');
  return folder;
}

function inFolder(folder: string, name: string) {
  return folder ? folder + '/' + name : name;
}

function parentFolder(path: string) {
  return path.substring(0, path.lastIndexOf('/'));
}

function filenameStem({ title, slug }: BoardDocument) {
  return storyboardFilenameStem(title, slug);
}

function isJsonNull(value: unknown) {
  return value === null || (typeof value === 'number' && !Number.isFinite(value));
}

// Synchronous recursive comparisons borrow disjoint ranges of one reusable scratch buffer.
// Clear the references on exit, retaining only its high-water capacity between saves.
const comparisonKeys: (string | undefined)[] = [];
let keyTop = 0;

// Preserve JSON key order. Undefined fields disappear in objects but occupy a null slot in arrays.
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i] ?? null, b[i] ?? null)) return false;
    }
    return true;
  }
  if (!isRecord(a) || !isRecord(b)) return isJsonNull(a) && isJsonNull(b);
  const start = keyTop;
  try {
    for (const key in a) {
      if (Object.hasOwn(a, key) && a[key] !== undefined) comparisonKeys[keyTop++] = key;
    }
    let i = start;
    for (const key in b) {
      if (!Object.hasOwn(b, key) || b[key] === undefined) continue;
      if (comparisonKeys[i++] !== key || !deepEqual(a[key], b[key])) return false;
    }
    return i === keyTop;
  } finally {
    while (keyTop > start) comparisonKeys[--keyTop] = undefined;
  }
}

function ownValue<T extends object>(obj: T, key: keyof T) {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function semanticEqual(a: unknown, b: unknown): boolean {
  if (a === b || (Number.isNaN(a) && Number.isNaN(b))) return true;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!semanticEqual(ownValue(a, i) ?? null, ownValue(b, i) ?? null)) return false;
    }
    return true;
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  for (const key of Object.keys(a)) {
    if (!semanticEqual(a[key], ownValue(b, key))) return false;
  }
  return Object.keys(b).every(key => b[key] === undefined || Object.hasOwn(a, key));
}

function conflict(field: string): never {
  throw new Error('Conflicting storyboard edits to ' + field + '. Reload before saving.');
}

function isCollection(value: unknown): value is { id: string }[] | undefined {
  return value === undefined || (Array.isArray(value) &&
    value.every(item => isRecord(item) && typeof item.id === 'string'));
}

// Board collections have stable identities. A deletion in one pane must not
// shift the other pane's edits to a different node at the same array index.
function mergeCollection(
  base: { id: string }[], local: { id: string }[], disk: { id: string }[], field: string,
) {
  const before = new Map(base.map(item => [item.id, item]));
  const edits = new Map(local.map(item => [item.id, item]));
  const current = new Map(disk.map(item => [item.id, item]));
  if (before.size !== base.length || edits.size !== local.length || current.size !== disk.length) {
    throw new Error('Duplicate storyboard IDs in ' + field + '.');
  }
  const shared = (id: string) => before.has(id) && edits.has(id) && current.has(id);
  const baseOrder = [...before.keys()].filter(shared);
  const localOrder = [...edits.keys()].filter(shared);
  const diskOrder = [...current.keys()].filter(shared);
  const localReordered = !semanticEqual(baseOrder, localOrder);
  const diskReordered = !semanticEqual(baseOrder, diskOrder);
  if (localReordered && diskReordered && !semanticEqual(localOrder, diskOrder)) conflict(field + ' order');
  // Keep the disk order unless this pane reordered existing rows. Insert new
  // rows before their next shared neighbour (e.g. a restored card).
  const [primary, secondary] = localReordered ? [edits, current] : [current, edits];
  const insertions = new Map<string, string[]>();
  const tail: string[] = [];
  for (const id of secondary.keys()) {
    if (!primary.has(id)) tail.push(id);
    else if (tail.length) insertions.set(id, tail.splice(0));
  }
  const order = [...primary.keys()].flatMap(id => [...(insertions.get(id) ?? []), id]);
  const result = [];
  for (const id of [...order, ...tail]) {
    const item = mergeValue(before.get(id), edits.get(id), current.get(id), field + '.' + id);
    if (item !== undefined) result.push(item);
  }
  return result;
}

function mergeValue(base: unknown, local: unknown, disk: unknown, field: string): unknown {
  if (semanticEqual(local, base)) return disk;
  if (semanticEqual(disk, base) || semanticEqual(local, disk)) return local;
  if (isRecord(base) && isRecord(local) && isRecord(disk)) {
    const keys = new Set([...Object.keys(disk), ...Object.keys(local), ...Object.keys(base)]);
    const merged: [string, unknown][] = [];
    for (const key of keys) {
      const value = mergeValue(ownValue(base, key), ownValue(local, key), ownValue(disk, key),
        field ? field + '.' + key : key);
      if (value !== undefined) merged.push([key, value]);
    }
    return Object.fromEntries(merged);
  }
  if (['items', 'aiNotes', 'judgmentNotes', 'connections', 'strokes', 'texts'].includes(field) &&
      isCollection(base) && isCollection(local) && isCollection(disk)) {
    return mergeCollection(base ?? [], local ?? [], disk ?? [], field);
  }
  conflict(field);
}

function matchesDeletion(history: readonly DeletedPositions[], field: DeletedPositions['collection'], row: { id: string }) {
  for (let i = history.length - 1; i >= 0; i--) {
    const { collection, slots, originalIds } = history[i];
    if (collection !== field) continue;
    const slot = slots.find(({ index }) => originalIds?.[index] === row.id);
    if (slot) return semanticEqual(JSON.parse(slot.value), row);
  }
  return false;
}

function mergeBoard(
  base: BoardDocument, local: BoardDocument, disk: BoardDocument, deletions: readonly DeletedPositions[] = [],
): BoardDocument {
  if (semanticEqual(base, disk)) return local;
  const localIds = nodeIds(local);
  const diskIds = nodeIds(disk);
  const removed = new Set([...nodeIds(base)].filter(id => !localIds.has(id) || !diskIds.has(id)));
  const restoredSources = new Map<string, string>();
  if (removed.size) {
    for (const field of ['judgmentNotes', 'aiNotes'] as const) {
      const sources = new Map(base[field].map(note => [note.id, note.sourceItemId]));
      for (const pane of [local, disk]) {
        for (const note of pane[field]) {
          const source = note.sourceItemId;
          if (source === undefined || !removed.has(source) || sources.get(note.id) === source) continue;
          // A stale Undo can restore an original note after its source disappears.
          // Never detach a new link or expose a restored private Vault note.
          if (pane === local && !sources.has(note.id) && matchesDeletion(deletions, field, note) &&
              base.items.some(item => item.id === source && !item.vaultLink)) {
            restoredSources.set(note.id, source);
          } else {
            conflict(field + '.' + note.id + '.sourceItemId');
          }
        }
      }
    }
  }
  const detach = (board: BoardDocument) => detachNotesFromSources(board, removed);
  // Timestamps belong to persistence and do not represent a user edit.
  const edits = { ...detach(local), updatedAt: base.updatedAt };
  const merged = mergeValue(detach(base), edits, detach(disk), '') as BoardDocument;
  if (!removed.size) return merged;
  const surviving = nodeIds(merged);
  const baseEdges = new Map(base.connections.map(edge => [edge.id, edge]));
  return {
    ...merged,
    connections: merged.connections.filter(edge => {
      if (surviving.has(edge.fromId) && surviving.has(edge.toId)) return true;
      const original = baseEdges.get(edge.id);
      if (!original && (restoredSources.get(edge.fromId) === edge.toId || restoredSources.get(edge.toId) === edge.fromId) &&
          matchesDeletion(deletions, 'connections', edge)) return false;
      if (!original || !semanticEqual(edge, original)) conflict('connections.' + edge.id);
      return false;
    }),
  };
}

export function createObsidianVaultAdapter(
  host: ObsidianVaultHost,
  options: {
    extraFilePath?: string;
    singleFilePath?: string;
    onCorruptBoards?: (notices: CorruptBoardNotice[]) => void;
  } = {},
): WorkspaceAdapter &
  Required<
    Pick<
      WorkspaceAdapter,
      | 'peekCachedWorkspace'
      | 'preloadWorkspace'
      | 'revalidateWorkspace'
      | 'getLayoutCache'
      | 'onSaveSuperseded'
      | 'getLastDeletedBoard'
      | 'demoteToInbox'
      | 'resolveAssetUrl'
      | 'openAsMarkdown'
      | 'supportsPublishToggle'
      | 'getBoardProjectKey'
      | 'getBoardFilePath'
      | 'listProjects'
      | 'createProject'
      | 'renameBoardFile'
      | 'moveBoardToProject'
      | 'revealBoardInVault'
      | 'vaultFileExists'
    >
  > & {
    getBoardIdForFilePath(filePath: string): string | null;
    getCorruptBoards(): CorruptBoardNotice[];
    dispose(): void;
    setSingleFilePath?(nextPath: string): void;
  } {
  let activeSingleFilePath = options.singleFilePath === undefined ? undefined : folderPath(options.singleFilePath);
  let entries = new Map<string, BoardEntry>();
  let protectedPaths = new Map<string, CorruptBoardNotice>();
  const extraProjects = new Set<ProjectKey>();
  const deletedEntries = new Map<string, DeletedEntry>();
  const pending = hostQueues.get(host) ?? new Map<string, Promise<unknown>>();
  hostQueues.set(host, pending);
  let loaded = false;
  let loading: Promise<WorkspaceState> | undefined;
  let scanRenames: Pick<LinkRename, 'oldPath' | 'newPath'>[] | undefined = [];
  const recovered = new Map<string, PendingDraft>();
  const issued = new WeakMap<object, BoardDocument>();
  const baseFiles = new WeakMap<BoardDocument, VaultFileLike>();
  const collections = ['items', 'aiNotes', 'judgmentNotes', 'connections', 'texts', 'strokes'] as const;
  const submissions = new Map<string, {
    ancestor: BoardDocument; submitted: BoardDocument; superseded: boolean;
  }>();

  // A deletion can replace every collection. Keep untouched rows as a second
  // way to find the baseline, without reparenting an older draft on save.
  function issue(board: BoardDocument, base: BoardDocument, file = entries.get(board.id)?.file) {
    // An explicit reload can replace the index while an edit still descends from the old file.
    if (file && host.isSameFile) baseFiles.set(base, file);
    const result = { ...board };
    issued.set(result, base);
    for (const key of collections) {
      const rows = board[key];
      if (!rows) continue;
      const unique = rows.map(row => {
        const uniqueRow = issued.has(row) ? { ...row } : row;
        issued.set(uniqueRow, base);
        return uniqueRow;
      });
      Object.assign(result, { [key]: unique });
      issued.set(unique, base);
    }
    return result;
  }

  function ancestorOf(board: BoardDocument) {
    const direct = issued.get(board);
    if (direct) return direct;
    for (const key of collections) {
      const rows = board[key];
      const ancestor = rows && issued.get(rows);
      if (ancestor?.id === board.id) return ancestor;
    }
    for (const key of collections) {
      for (const row of board[key] ?? []) {
        const ancestor = issued.get(row);
        if (ancestor?.id === board.id) return ancestor;
      }
    }
  }

  function submissionBase(board: BoardDocument, entry: BoardEntry) {
    const previous = submissions.get(board.id);
    const ancestor = ancestorOf(board) ?? (previous?.superseded ? previous.ancestor : entry.lastKnownBoard);
    const base = previous?.ancestor === ancestor ? previous.submitted : ancestor;
    return { ancestor, base };
  }

  function clearDraft(id: string, path: string) {
    const draft = recovered.get(id);
    if (draft && host.pendingDrafts?.get(folderPath(path)) === draft) host.pendingDrafts.delete(folderPath(path));
    recovered.delete(id);
  }

  // A failed operation rejects its own caller but does not block the next operation.
  function enqueue<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = pending.get(key) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    pending.set(key, result);
    return result.finally(() => {
      if (pending.get(key) === result) pending.delete(key);
    });
  }

  function getCorruptBoards() {
    return Array.from(protectedPaths.values(), notice => ({ ...notice }));
  }

  function invalidate(filePath: string) {
    const evicted = host.boardCache?.invalidatePath(filePath);
    if (evicted) host.layoutCache?.evict(evicted);
  }

  function moveCachedPath(oldPath: string, newPath: string) {
    for (const id of host.boardCache?.renamePath(oldPath, newPath) ?? []) host.layoutCache?.evict(id);
  }

  function matchesFile(entry: BoardEntry, file: VaultFileLike) {
    return !entry.invalidated && (!entry.file || host.isSameFile?.(entry.file, file) !== false);
  }

  function stillAtPath(file: VaultFileLike, path: string) {
    if (!host.isSameFile) return true;
    const current = host.getFileByPath(path);
    return !!current && host.isSameFile(file, current);
  }

  function cacheEntry(file: VaultFileLike, entry: BoardEntry) {
    const stamp = fileStampFromStat(file.stat);
    if (!host.boardCache || !stamp || entry.sourceMarkdown === undefined || entry.linkRenames.length > 0) return;
    host.boardCache.set({
      filePath: file.path, stamp, raw: entry.sourceMarkdown, board: entry.lastKnownBoard,
      userNotes: entry.userNotes, customFrontmatter: entry.customFrontmatterLines,
    });
  }

  function singleWorkspace(board: BoardDocument): WorkspaceState {
    const { site, inbox } = host.getSettings();
    return { mode: 'local', site: structuredClone(site), boards: [board], inbox: structuredClone(inbox) };
  }

  function peekCachedWorkspace(): WorkspaceState | null {
    if (activeSingleFilePath === undefined || !host.boardCache || scanRenames?.length) return null;
    const file = host.getFileByPath(activeSingleFilePath);
    const stamp = fileStampFromStat(file?.stat);
    if (!file || !stamp) return null;
    const cached = host.boardCache.get(file.path, stamp);
    if (!cached) return null;
    const current = entries.get(cached.board.id);
    // A later peek must never advance a live pane's merge base behind its back.
    if (loaded && (!current || !matchesFile(current, file) ||
        current.sourceMarkdown !== cached.raw || current.linkRenames.length)) return null;
    if (!current) {
      entries.clear();
      entries.set(cached.board.id, {
        file, filePath: file.path, userNotes: cached.userNotes,
        customFrontmatterLines: cached.customFrontmatter ? [...cached.customFrontmatter] : undefined,
        lastKnownBoard: structuredClone(cached.board), sourceMarkdown: cached.raw, linkRenames: [],
      });
    }
    loaded = true;
    scanRenames = undefined;
    if (protectedPaths.size) {
      protectedPaths.clear();
      options.onCorruptBoards?.([]);
    }
    return singleWorkspace(issue(cached.board, entries.get(cached.board.id)!.lastKnownBoard));
  }

  // Never pair the bytes from before a Sync operation with the stamp from after it.
  async function readSnapshot(file: VaultFileLike) {
    const path = file.path;
    const stamp = fileStampFromStat(file.stat);
    const finish = host.boardCache?.track(path);
    try {
      const raw = await host.readFile(file);
      if ((finish?.() === false && host.boardCache) || path !== file.path ||
          (stamp && !stampsEqual(stamp, fileStampFromStat(file.stat)))) {
        return null;
      }
      return raw;
    } catch (error) {
      finish?.();
      throw error;
    }
  }

  function workspaceFiles(boardsFolder: string) {
    if (activeSingleFilePath !== undefined) {
      const file = host.getFileByPath(activeSingleFilePath);
      return file ? [file] : [];
    }
    const files = host.getMarkdownFiles().filter(({ path }) =>
      isStoryboardMarkdownPath(path) && projectKeyFromBoardPath(path, boardsFolder) !== null);
    const extra = options.extraFilePath && host.getFileByPath(folderPath(options.extraFilePath));
    if (extra && !files.some(file => file.path === extra.path)) files.push(extra);
    return files;
  }

  async function scanWorkspace(rechecking = false): Promise<WorkspaceState> {
    const { boardsFolder, site, inbox } = structuredClone(host.getSettings());
    const pathAtStart = activeSingleFilePath;
    const renames = scanRenames ??= [];
    const index = new Map<string, BoardEntry>();
    const notices = new Map<string, CorruptBoardNotice>();
    const passStart = renames.length;
    for (let file of workspaceFiles(boardsFolder)) {
      const filePath = file.path;
      try {
        let snapshot = await readSnapshot(file);
        if (snapshot === null && activeSingleFilePath === pathAtStart) {
          const replacement = host.getFileByPath(filePath);
          if (!replacement) continue;
          if (host.isSameFile?.(file, replacement) === false) throw new Error('Storyboard changed during read.');
          file = replacement;
          snapshot = await readSnapshot(file);
        }
        if (activeSingleFilePath !== pathAtStart) break;
        // A busy Sync file must not hold the index queue. Open the bytes once
        // without publishing a stamp we could not verify.
        const raw = snapshot ?? await host.readFile(file);
        if (!stillAtPath(file, filePath)) throw new Error('Storyboard changed during read.');
        const parsed = parseBoardFromMarkdown(raw);
        if (!parsed.ok) {
          invalidate(filePath);
          notices.set(filePath, { filePath, error: parsed.error, conflictDetected: parsed.conflictDetected });
          continue;
        }
        const { userNotes, customFrontmatter } = parsed;
        const previous = entries.get(parsed.board.id);
        const linkRenames = previous && matchesFile(previous, file) ? previous.linkRenames.slice() : [];
        let board = applyLinkRenames(parsed.board, linkRenames);
        for (const { oldPath, newPath } of renames) {
          board = recordLinkRename(board, linkRenames, oldPath, newPath);
        }
        if (index.has(board.id)) throw new Error('Duplicate storyboard ID: ' + board.id);
        const entry: BoardEntry = {
          file, filePath, userNotes, customFrontmatterLines: customFrontmatter,
          lastKnownBoard: board, sourceMarkdown: parsed.warnings.length ? undefined : raw, linkRenames,
        };
        index.set(board.id, entry);
        if (snapshot !== null && activeSingleFilePath === pathAtStart) cacheEntry(file, entry);
      } catch (error) {
        invalidate(filePath);
        notices.set(filePath, { filePath, error: String(error), conflictDetected: false });
      }
    }
    // FileView.onRename can arrive while readFile is pending.
    if (activeSingleFilePath !== pathAtStart) return scanWorkspace();
    // Refresh the folder listing once for files moved before their read. Also
    // replay moves during the second pass, including files already indexed.
    if (pathAtStart === undefined && renames.length && !rechecking) return scanWorkspace(true);
    // The fresh listing already reflects earlier moves and may reuse their old paths.
    for (const { oldPath, newPath } of renames.slice(passStart)) renameIndex(index, notices, oldPath, newPath);
    scanRenames = undefined;
    const boards = Array.from(index.values(), entry => {
      entry.lastKnownBoard = applyLinkRenames(entry.lastKnownBoard, entry.linkRenames);
      return issue(structuredClone(entry.lastKnownBoard), entry.lastKnownBoard, entry.file);
    });
    entries = index;
    protectedPaths = notices;
    loaded = true;
    options.onCorruptBoards?.(getCorruptBoards());
    return { mode: 'local' as const, site, boards: orderBoards(boards, site.boardOrder), inbox };
  }

  function loadWorkspace() {
    return loading ??= enqueue('index', () => scanWorkspace()).finally(() => { loading = undefined; });
  }

  function parseDiskBoard(raw: string, entry?: BoardEntry) {
    const previousBoard = entry?.lastKnownBoard;
    return previousBoard?.items.some(item => item.vaultLink)
      ? parseBoardFromMarkdown(raw, { previousBoard })
      : parseBoardFromMarkdown(raw);
  }

  function revalidateWorkspace(canApply?: () => boolean) {
    if (activeSingleFilePath === undefined) return Promise.resolve(null);
    const path = activeSingleFilePath;
    const id = entries.keys().next().value;
    return enqueue(id ? 'board:' + id : 'index', async () => {
      if (activeSingleFilePath !== path) return null;
      const initial = host.getFileByPath(path);
      if (!initial) {
        invalidate(path);
        return null;
      }
      let file = initial;
      const entry = id ? entries.get(id) : undefined;
      const current = () => activeSingleFilePath === path &&
        (id ? !!entry && entries.get(id) === entry && matchesFile(entry, file) : entries.size === 0);
      if (!current()) return null;
      let raw = await readSnapshot(file);
      // Retry a concurrent edit once, but never rebind this pane to another file.
      if (raw === null && current()) {
        const latest = host.getFileByPath(path);
        if (!latest || host.isSameFile?.(file, latest) === false) return null;
        file = latest;
        raw = await readSnapshot(file);
      }
      if (raw === null || !current() || !stillAtPath(file, path)) return null;
      const linkRenames = entry?.linkRenames ?? [];
      if (entry?.sourceMarkdown === raw) {
        const board = applyLinkRenames(entry.lastKnownBoard, linkRenames);
        return { changed: false, workspace: singleWorkspace(issue(structuredClone(board), entry.lastKnownBoard)) };
      }
      const parsed = parseDiskBoard(raw, entry);
      invalidate(path);
      if (id) host.layoutCache?.evict(id);
      if (!parsed.ok) {
        if (canApply && !canApply()) return null;
        if (entry) entry.sourceMarkdown = undefined;
        protectedPaths.set(path, { filePath: path, error: parsed.error, conflictDetected: parsed.conflictDetected });
        options.onCorruptBoards?.(getCorruptBoards());
        return null;
      }
      const board = applyLinkRenames(parsed.board, linkRenames);
      const fresh: BoardEntry = {
        file, filePath: path, userNotes: parsed.userNotes, customFrontmatterLines: parsed.customFrontmatter,
        lastKnownBoard: structuredClone(board), sourceMarkdown: parsed.warnings.length ? undefined : raw, linkRenames,
      };
      cacheEntry(file, fresh);
      if (board.id !== id) host.layoutCache?.evict(board.id);
      // The global cache tracks disk. A dirty pane must still merge against what it saw.
      if (canApply && !canApply()) return null;
      const renameCount = linkRenames.length;
      const commit = () => {
        if (!current() || linkRenames.length !== renameCount || (canApply && (!canApply() || !stillAtPath(file, path)))) return false;
        entries.clear();
        entries.set(board.id, fresh);
        loaded = true;
        if (protectedPaths.delete(path)) options.onCorruptBoards?.(getCorruptBoards());
        return true;
      };
      const workspace = singleWorkspace(issue(board, fresh.lastKnownBoard, file));
      if (canApply) return { changed: true, workspace, commit };
      return commit() ? { changed: true, workspace } : null;
    });
  }

  function withBoard<T>(id: string, operation: (entry?: BoardEntry) => Promise<T>) {
    const expected = entries.get(id);
    return enqueue('board:' + id, async () => {
      if (!loaded) {
        await enqueue('index', async () => {
          if (!loaded) await scanWorkspace();
        });
      }
      const entry = entries.get(id);
      if (expected && entry?.file && !matchesFile(expected, entry.file)) {
        throw new Error('Storyboard file changed. Reload before continuing.');
      }
      return operation(entry);
    });
  }

  function currentBoard(id: string, filePath: string, raw: string) {
    // A failed parse must also invalidate the cache so a repair clears the notice.
    const entry = entries.get(id);
    if (entry) entry.sourceMarkdown = undefined;
    const parsed = parseDiskBoard(raw, entry);
    if (parsed.ok && parsed.warnings.length) {
      invalidate(filePath);
      throw new Error('Refusing to overwrite storyboard file: ' + parsed.warnings.join(' '));
    }
    if (!parsed.ok) {
      invalidate(filePath);
      protectedPaths.set(filePath, { filePath, error: parsed.error, conflictDetected: parsed.conflictDetected });
      options.onCorruptBoards?.(getCorruptBoards());
      const reason = parsed.conflictDetected ? 'conflicted' : 'corrupt';
      throw new Error('Refusing to overwrite ' + reason + ' storyboard file: ' + filePath);
    }
    if (parsed.board.id !== id) throw new Error('Storyboard file now belongs to a different board');
    if (protectedPaths.delete(filePath)) options.onCorruptBoards?.(getCorruptBoards());
    return parsed;
  }

  async function checkBoardIdentity(board: BoardDocument) {
    if (entries.has(board.id) || Array.from(entries.values()).some(entry => entry.lastKnownBoard.slug === board.slug)) {
      throw new Error('Board ID or slug already exists');
    }
    // Even an indexed filename can have been replaced by sync since the scan.
    for (const file of host.getMarkdownFiles()) {
      if (!isStoryboardMarkdownPath(file.path)) continue;
      const parsed = parseBoardFromMarkdown(await host.readFile(file));
      if (parsed.ok && (parsed.board.id === board.id || parsed.board.slug === board.slug)) {
        throw new Error('Board ID or slug already exists');
      }
    }
  }

  function createFile(
    board: BoardDocument,
    deleted?: DeletedEntry,
    originalPath?: string,
    projectKey: ProjectKey = '.',
  ) {
    // Check and allocate together so different board IDs can safely share a title.
    return enqueue('index', async () => {
      if (activeSingleFilePath === undefined) {
        await checkBoardIdentity(board);
      } else if (!deleted) {
        // A stale save must never create a sibling of a missing or damaged file.
        throw new Error('Cannot create another board in a single-file view');
      }
      const { userNotes = '', customFrontmatterLines } = deleted ?? {};
      const raw = serializeAndValidateBoardToMarkdown(board, {
        userNotes, customFrontmatterLines, sourceMarkdown: deleted?.sourceMarkdown,
      });
      const lastKnownBoard = structuredClone(board);
      let path = activeSingleFilePath ?? originalPath;
      if (!path || protectedPaths.has(path) || await host.exists(path)) {
        if (activeSingleFilePath !== undefined) throw new Error('Cannot restore storyboard at ' + activeSingleFilePath);
        const targetDir = originalPath
          ? parentFolder(originalPath)
          : projectFolderPath(projectKey, host.getSettings().boardsFolder);
        const base = inFolder(targetDir, filenameStem(board));
        path = base + STORYBOARD_MD_SUFFIX;
        for (let i = 2; protectedPaths.has(path) || await host.exists(path); i++) {
          path = base + ' ' + i + STORYBOARD_MD_SUFFIX;
        }
      }
      const folder = parentFolder(path);
      if (folder) await host.ensureFolder(folder);
      if (activeSingleFilePath !== undefined && path !== activeSingleFilePath) throw new Error('Storyboard moved during restore');
      const file = await host.createFile(path, raw);
      if (!stillAtPath(file, path)) throw new Error('Storyboard changed during creation.');
      const entry = { file, filePath: file.path, userNotes, customFrontmatterLines, lastKnownBoard, sourceMarkdown: raw, linkRenames: [] };
      host.layoutCache?.evict(board.id);
      cacheEntry(file, entry);
      entries.set(board.id, entry);
      deletedEntries.delete(board.id);
      submissions.delete(board.id);
      return issue(board, entry.lastKnownBoard);
    });
  }

  function lookup(entry: BoardEntry) {
    const file = host.getFileByPath(entry.filePath);
    if (!file) throw new Error('Storyboard file not found: ' + entry.filePath);
    if (entries.get(entry.lastKnownBoard.id) !== entry || !matchesFile(entry, file)) {
      throw new Error('Storyboard file changed. Reload before continuing.');
    }
    return host.isSameFile && entry.file ? entry.file : file;
  }

  async function renameDestination(base: string, current: string, suffix = STORYBOARD_MD_SUFFIX) {
    for (let i = 1; ; i++) {
      const candidate = base + (i === 1 ? '' : ' ' + i) + suffix;
      if (candidate.toLowerCase() === current.toLowerCase()) return current;
      if (!protectedPaths.has(candidate) && !await host.exists(candidate)) return candidate;
    }
  }

  async function readForFileChange(id: string, entry: BoardEntry, path: string) {
    const file = lookup(entry);
    const raw = await readSnapshot(file);
    if (raw === null || file.path !== path || entry.filePath !== path) {
      throw new Error('Storyboard changed during read. Reload before continuing.');
    }
    lookup(entry);
    if (raw === entry.sourceMarkdown) {
      return { file, sourceMarkdown: raw, board: entry.lastKnownBoard, userNotes: entry.userNotes,
        customFrontmatter: entry.customFrontmatterLines };
    }
    invalidate(path);
    return { file, sourceMarkdown: raw, ...currentBoard(id, path, raw) };
  }

  async function relocateBoard(id: string, entry: BoardEntry, base: string, suffix = STORYBOARD_MD_SUFFIX) {
    const path = entry.filePath;
    const destination = await renameDestination(base, path, suffix);
    const { file } = await readForFileChange(id, entry, path);
    lookup(entry);
    if (destination === path) return;
    const moved = await host.renameFile!(file, destination);
    if (!matchesFile(entry, moved) || !stillAtPath(moved, moved.path)) {
      throw new Error('Storyboard file changed during rename.');
    }
    moveCachedPath(path, moved.path);
    setSingleFilePath(moved.path);
    entry.filePath = moved.path;
  }

  // Run both plain saves and inbox promotions against the text supplied by Vault.process.
  async function saveBoard(
    id: string, entry: BoardEntry, update: (current: BoardDocument) => BoardDocument,
    commitInbox?: () => Promise<void>, deletedPositions = entry.deletedPositions,
  ) {
    const finish = host.boardCache?.track(entry.filePath);
    try {
      const { saved, written, expectedSize, next, appliedRenames } = await writeBoard(id, entry, update, commitInbox);
      const freshFile = lookup(entry);
      if (appliedRenames) next.linkRenames.splice(0, appliedRenames);
      next.filePath = entry.filePath;
      next.deletedPositions = deletedPositions;
      entries.set(id, next);
      if (finish?.()) {
        if (written === next.sourceMarkdown && freshFile.stat?.size === expectedSize) cacheEntry(freshFile, next);
        else invalidate(next.filePath);
      }
      submissions.delete(id);
      clearDraft(id, next.filePath);
      return issue(saved, next.lastKnownBoard);
    } catch (error) {
      finish?.();
      invalidate(entry.filePath);
      throw error;
    }
  }

  async function writeBoard(
    id: string, entry: BoardEntry, update: (current: BoardDocument) => BoardDocument,
    commitInbox?: () => Promise<void>,
  ) {
    const file = lookup(entry);
    let saved: BoardDocument | undefined;
    let next: BoardEntry | undefined;
    let original = '';
    let expectedSize = 0;
    let appliedRenames = 0;
    const written = await host.processFile(file, raw => {
      lookup(entry);
      original = raw;
      let { lastKnownBoard: current, userNotes, customFrontmatterLines } = entry;
      if (entry.sourceMarkdown === undefined || raw !== entry.sourceMarkdown) {
        const parsed = currentBoard(id, file.path, raw);
        current = parsed.board;
        userNotes = parsed.userNotes;
        customFrontmatterLines = parsed.customFrontmatter;
      }
      appliedRenames = entry.linkRenames.length;
      saved = { ...update(applyLinkRenames(current, entry.linkRenames)), updatedAt: new Date().toISOString() };
      const sourceMarkdown = serializeAndValidateBoardToMarkdown(saved, { userNotes, customFrontmatterLines, sourceMarkdown: raw });
      next = {
        ...entry, filePath: file.path, userNotes, customFrontmatterLines,
        lastKnownBoard: structuredClone(saved), sourceMarkdown,
      };
      expectedSize = new TextEncoder().encode(sourceMarkdown).byteLength;
      if (sourceMarkdown !== original) host.markInternalWrite?.(file.path, sourceMarkdown, expectedSize);
      return sourceMarkdown;
    });
    if (!saved || !next) throw new Error('Storyboard file was not updated');
    if (commitInbox) {
      lookup(entry);
      try {
        await commitInbox();
      } catch (error) {
        entry.sourceMarkdown = undefined;
        // Undo only our promotion. A sync or manual edit may already have changed the note.
        lookup(entry);
        await host.processFile(file, raw => {
          lookup(entry);
          if (raw !== written) {
            throw new Error('Inbox save failed and the storyboard changed. Check both copies.', { cause: error });
          }
          return original;
        });
        throw error;
      }
    }
    return { saved, written, expectedSize, next, appliedRenames };
  }

  const deps: ObsidianFetcherDeps = {
    requestUrl: request => host.requestUrl(request),
    saveBinaryAsset(bytes, ext, hashHex) {
      const folder = folderPath(host.getSettings().attachmentsFolder);
      const path = inFolder(folder, assetFilename(hashHex, ext));
      return enqueue('asset:' + path, async () => {
        if (folder) await host.ensureFolder(folder);
        if (!await host.exists(path)) await host.createBinary(path, bytes.slice().buffer);
        return path;
      });
    },
  };

  async function withSettings<T>(operation: (draft: ObsidianStoryboardSettings) => T): Promise<T> {
    if (host.updateSettings) {
      let result!: T;
      await host.updateSettings(draft => {
        result = operation(draft);
        return draft;
      });
      return result;
    }
    // Hosts without a plugin settings queue share the adapter queue.
    return enqueue('settings', async () => {
      const previous = host.getSettings();
      const draft = structuredClone(previous);
      const result = operation(draft);
      try {
        await host.saveSettings(draft);
      } catch (error) {
        // Some hosts publish the draft before their disk write completes.
        if (host.getSettings() === draft) Object.assign(draft, previous);
        throw error;
      }
      return result;
    });
  }

  function prepend(item: InboxItem) {
    return withSettings(draft => {
      draft.inbox.unshift(item);
      return item;
    });
  }

  function renameIndex(
    index: Map<string, BoardEntry>, notices: Map<string, CorruptBoardNotice>, oldPath: string, newPath: string,
  ) {
    const rewritePath = (candidate: string) => movedPath(candidate, oldPath, newPath);
    // Preserve the merge baseline. A subscriber may immediately save an older snapshot;
    // the disk board, its base and the submitted edits all need the same file-identity update.
    function recordRename(entry: BoardEntry, board: BoardDocument) {
      entry.filePath = rewritePath(entry.filePath);
      const current = applyLinkRenames(board, entry.linkRenames);
      recordLinkRename(current, entry.linkRenames, oldPath, newPath);
    }
    for (const entry of index.values()) recordRename(entry, entry.lastKnownBoard);
    if (index === entries) {
      if (activeSingleFilePath !== undefined) activeSingleFilePath = rewritePath(activeSingleFilePath);
      for (const entry of deletedEntries.values()) recordRename(entry, entry.deletedBoard);
    }
    const movedNotices: Array<[string, CorruptBoardNotice]> = [];
    for (const [key, notice] of notices) {
      const nextPath = rewritePath(key);
      if (nextPath !== key) {
        notices.delete(key);
        movedNotices.push([nextPath, { ...notice, filePath: nextPath }]);
      }
    }
    for (const [nextPath, notice] of movedNotices) {
      notices.set(nextPath, notice);
    }
    if (index === entries && activeSingleFilePath !== undefined && movedNotices.length) {
      options.onCorruptBoards?.(getCorruptBoards());
    }
  }

  function applyVaultRename(oldPath: string, newPath: string) {
    scanRenames?.push({ oldPath, newPath });
    renameIndex(entries, protectedPaths, oldPath, newPath);
  }

  function setSingleFilePath(nextPath: string) {
    if (activeSingleFilePath === undefined) return;
    const normalized = folderPath(nextPath);
    if (normalized !== activeSingleFilePath) applyVaultRename(activeSingleFilePath, normalized);
  }

  // A FileView can start preloading before React subscribes.
  const listeners = new Set<(oldPath: string, newPath: string) => void>();
  const stopRename = host.subscribeVaultRename?.((oldPath, newPath) => {
    applyVaultRename(oldPath, newPath);
    for (const listener of listeners) listener(oldPath, newPath);
  });
  const stopChange = host.subscribeVaultChange?.((path, kind, file) => {
    if (kind === 'modify') return;
    const draft = host.pendingDrafts?.get(path);
    if (draft) draft.invalidated = true;
    for (const entry of entries.values()) {
      if (entry.filePath !== path && !entry.filePath.startsWith(path + '/')) continue;
      if (kind === 'create' && file && matchesFile(entry, file)) continue;
      // Leave the old binding in place so a stale save cannot become a new file.
      entry.invalidated = true;
      invalidate(entry.filePath);
    }
  });

  return {
    dispose() {
      stopRename?.();
      stopChange?.();
      listeners.clear();
    },
    setSingleFilePath: activeSingleFilePath === undefined ? undefined : setSingleFilePath,
    getBoardFilePath: id => entries.get(id)?.filePath ?? null,
    getBoardIdForFilePath(filePath) {
      const normalized = normalizeVaultFolder(filePath);
      if (normalized === null) return null;
      for (const [id, entry] of entries) {
        if (folderPath(entry.filePath) === normalized) return id;
      }
      return null;
    },
    getLastDeletedBoard(id) {
      const entry = deletedEntries.get(id);
      return entry ? structuredClone(applyLinkRenames(entry.deletedBoard, entry.linkRenames)) : null;
    },
    getCorruptBoards,
    loadWorkspace,
    preloadWorkspace: loadWorkspace,
    peekCachedWorkspace,
    revalidateWorkspace,
    getLayoutCache: () => host.layoutCache ?? null,
    getPendingBoard(board) {
      const entry = entries.get(board.id);
      if (!entry || entry.invalidated) return;
      const draft = host.pendingDrafts?.get(folderPath(entry.filePath));
      if (draft?.board.id === board.id && !draft.invalidated && (!draft.file || matchesFile(entry, draft.file))) {
        recovered.set(board.id, draft);
        const local = applyLinkRenames(structuredClone(draft.board), entry.linkRenames);
        return { board: issue(local, draft.base), recovered: true };
      }
      if (entry.linkRenames.length) {
        return { board: applyLinkRenames(board, entry.linkRenames), recovered: false };
      }
    },
    keepPendingDraft(board) {
      const entry = entries.get(board.id);
      if (!entry || !host.pendingDrafts) return;
      const { base, ancestor } = submissionBase(board, entry);
      const path = folderPath(entry.filePath);
      const file = baseFiles.get(ancestor) ?? entry.file;
      const invalidated = entry.invalidated || (file && !stillAtPath(file, path));
      if (invalidated && host.pendingDrafts.has(path)) return;
      const draft = { board: structuredClone(board), base, file, invalidated };
      host.pendingDrafts.set(path, draft);
      recovered.set(board.id, draft);
    },
    onSaveSuperseded(submitted) {
      // Even a draft that replaced all six arrays still descends from this save.
      const previous = submissions.get(submitted.id);
      if (previous?.submitted === submitted) previous.superseded = true;
    },
    saveBoard(board) {
      if (!validateBoardDocument(board, 'vault')) {
        return Promise.reject(new Error('Cannot save storyboard: Board Data failed BoardDocument validation.'));
      }
      // Edits made while this write is queued can reuse new arrays or rows
      // from the submission, even when the returned board shares them.
      const inherited = ancestorOf(board);
      if (inherited) {
        issued.set(board, inherited);
        for (const key of collections) {
          const rows = board[key];
          if (!rows || issued.has(rows)) continue;
          issued.set(rows, inherited);
          for (const row of rows) if (!issued.has(row)) issued.set(row, inherited);
        }
      }
      return withBoard(board.id, async entry => {
        if (!entry && deletedEntries.has(board.id)) throw new Error('Cannot save a deleted board. Restore it first.');
        const source = inherited && baseFiles.get(inherited);
        if (source && (!entry || !matchesFile(entry, source))) throw new Error('Storyboard file changed. Reload before saving.');
        if (!entry) return createFile({ ...board, updatedAt: new Date().toISOString() });
        const { ancestor, base } = submissionBase(board, entry);
        const edit = reconcileDeletedPositions(base, board, entry.deletedPositions);
        const saved = await saveBoard(board.id, entry,
          current => mergeBoard(applyLinkRenames(base, entry.linkRenames),
            applyLinkRenames(edit.board, entry.linkRenames), current, entry.deletedPositions),
          undefined, edit.positions);
        // Publish inside the queue. The next submission may run before the
        // caller has received this merge or called onSaveSuperseded.
        submissions.set(board.id, { ancestor, submitted: board, superseded: false });
        return saved;
      });
    },
    async createBoard(input) {
      if (!isValidBoardSlug(input.slug)) throw new Error('Invalid board slug');
      const targetProject = input.projectKey ?? '.';
      if (!isValidProjectKey(targetProject)) throw new Error('Invalid target project');
      const board = createBoard({ ...input, updatedAt: new Date().toISOString() });
      return withBoard(board.id, () => createFile(board, undefined, undefined, targetProject));
    },
    deleteBoard(id) {
      return withBoard(id, async entry => {
        if (!entry) throw new Error('Board not found');
        const filePath = entry.filePath;
        const { file, board, userNotes, customFrontmatter, sourceMarkdown } = await readForFileChange(id, entry, filePath);
        lookup(entry);
        await host.trashFile(file);
        invalidate(filePath);
        host.layoutCache?.evict(id);
        const previous = submissions.get(id);
        deletedEntries.set(id, {
          filePath, userNotes, customFrontmatterLines: customFrontmatter, sourceMarkdown,
          lastKnownBoard: previous?.superseded ? previous.submitted : entry.lastKnownBoard,
          deletedBoard: board, linkRenames: entry.linkRenames,
        });
        entries.delete(id);
        submissions.delete(id);
        clearDraft(id, filePath);
      });
    },
    restoreBoard(board) {
      // A caller can queue save/rename, delete and recreate together. Follow
      // the requested title only for a generated name, never a custom path.
      const pendingEntry = entries.get(board.id);
      const pendingRename = pendingEntry && pendingEntry.lastKnownBoard.title !== board.title &&
        fileBasename(pendingEntry.filePath) === filenameStem(pendingEntry.lastKnownBoard) + STORYBOARD_MD_SUFFIX;
      return withBoard(board.id, () => {
        const deleted = deletedEntries.get(board.id);
        if (!deleted) return createFile(board);
        const renames = deleted.linkRenames;
        const restored = mergeBoard(applyLinkRenames(deleted.lastKnownBoard, renames), applyLinkRenames(board, renames),
          applyLinkRenames(deleted.deletedBoard, renames));
        const path = pendingRename ? inFolder(parentFolder(deleted.filePath), filenameStem(restored) + STORYBOARD_MD_SUFFIX) : deleted.filePath;
        return createFile(restored, deleted, path);
      });
    },
    saveSite(patch) {
      return withSettings(({ site }) => {
        if (Object.hasOwn(patch, 'title')) {
          const title = normalizeSiteTitle(patch.title);
          if (!title) throw new Error('Invalid site title');
          site.title = title;
        }
        if (Object.hasOwn(patch, 'boardOrder')) {
          if (!isBoardOrder(patch.boardOrder)) throw new Error('Invalid board order');
          site.boardOrder = [...patch.boardOrder];
        }
        return site;
      });
    },
    async captureUrl(url) {
      return prepend(await captureUrlInObsidian(url, deps));
    },
    async pasteImage(input) {
      return prepend(await captureImageInObsidian(input, deps));
    },
    deleteInboxItem(id) {
      return withSettings(draft => {
        const inbox = draft.inbox.filter(item => item.id !== id);
        if (inbox.length === draft.inbox.length) throw new Error('Inbox item not found');
        draft.inbox = inbox;
      });
    },
    promoteInbox(id, boardId, x, y, restore) {
      return withBoard(boardId, async entry => {
        if (!entry) throw new Error('Board not found');
        const source = host.getSettings().inbox.find(item => item.id === id);
        if (!source) throw new Error('Inbox item not found');
        let inbox!: InboxItem[];
        const board = await saveBoard(boardId, entry, current => {
          if (restore) {
            const original = restore.before.items.find(item => item.id === restore.itemId);
            if (!original || !deepEqual({ ...canvasItemToInboxItem(original), id }, source)) {
              throw new Error('Inbox item changed. Cannot undo this transfer.');
            }
            // Restore layout, detached notes and edges in the same Markdown write.
            const restored = restoreDeletionDetailed(current, restore.before, { kind: 'card', id: restore.itemId });
            if (!restored.applied) throw new Error('Cannot restore this card');
            return restored.board;
          }
          const result = promoteInboxItemToBoard([source], current, id, { x, y });
          if (result.board === current) throw new Error('Cannot promote this item');
          return result.board;
        }, () => withSettings(draft => {
          const index = draft.inbox.findIndex(item => item.id === id);
          if (!deepEqual(draft.inbox[index], source)) throw new Error('Inbox item changed while pinning');
          draft.inbox.splice(index, 1);
          inbox = draft.inbox;
        }));
        return { board, inbox };
      });
    },
    demoteToInbox(itemId, boardId) {
      return withBoard(boardId, async entry => {
        if (!entry) throw new Error('Board not found');
        const { board: disk } = await readForFileChange(boardId, entry, entry.filePath);
        const before = applyLinkRenames(disk, entry.linkRenames);
        const source = before.items.find(item => item.id === itemId);
        if (!source) throw new Error('Board item not found');
        // Once the copy is durable a failed removal can leave two copies, never zero.
        const transfer = await withSettings(draft => {
          const result = demoteBoardItemToInbox(draft.inbox, before, itemId);
          if (!result.returnedItem) throw new Error('Cannot return this item');
          draft.inbox = result.inbox;
          return { inbox: draft.inbox, inboxItemId: result.returnedItem.id };
        });
        const board = await saveBoard(boardId, entry, current => {
          if (!deepEqual(current.items.find(item => item.id === itemId), source)) {
            throw new Error('Card changed while returning it. Check both copies.');
          }
          return deleteNode(current, itemId);
        });
        return { board, before, ...transfer };
      });
    },
    resolveAssetUrl(assetPath) {
      if (/^(?:https?|data|blob|app|capacitor):/i.test(assetPath)) return assetPath;
      return host.getResourcePath(assetPath.replace(/^\/+/, ''));
    },
    openAsMarkdown(boardId) {
      const entry = entries.get(boardId);
      if (entry) host.onOpenAsMarkdown?.(entry.filePath);
    },
    supportsPublishToggle: false,
    getBoardProjectKey(boardId) {
      const entry = entries.get(boardId);
      if (!entry) return null;
      return projectKeyFromBoardPath(entry.filePath, host.getSettings().boardsFolder);
    },
    listProjects() {
      const boardsFolder = host.getSettings().boardsFolder;
      const keys = new Set<ProjectKey>(['.']);
      for (const k of extraProjects) keys.add(k);
      for (const entry of entries.values()) {
        const key = projectKeyFromBoardPath(entry.filePath, boardsFolder);
        if (key) keys.add(key);
      }
      const folders = activeSingleFilePath === undefined ? host.listProjectFolders?.(boardsFolder) : undefined;
      for (const name of folders ?? []) {
        const key = projectKeyFromName(name);
        if (key) keys.add(key);
      }
      return [...keys];
    },
    async createProject(name) {
      const key = projectKeyFromName(name);
      if (!key) throw new Error('Invalid project folder name');
      const targetDir = projectFolderPath(key, host.getSettings().boardsFolder);
      await host.ensureFolder(targetDir);
      extraProjects.add(key);
      return key;
    },
    renameBoardFile(boardId, nextTitle) {
      const trimmed = nextTitle.trim();
      if (!trimmed) return Promise.reject(new Error('Invalid board title'));
      return withBoard(boardId, async entry => {
        if (!entry) throw new Error('Board not found');
        const updated = await saveBoard(boardId, entry, current => renameBoard(current, trimmed));
        if (!host.renameFile) return updated;
        return enqueue('index', async () => {
          const latest = entries.get(boardId);
          if (!latest?.file || latest.invalidated || !matchesFile(entry, latest.file)) {
            throw new Error('Storyboard file changed during rename.');
          }
          const dir = parentFolder(latest.filePath);
          await relocateBoard(boardId, latest, inFolder(dir, filenameStem(updated)));
          return updated;
        });
      });
    },
    moveBoardToProject(boardId, targetProject) {
      if (!isValidProjectKey(targetProject)) return Promise.reject(new Error('Invalid target project'));
      return withBoard(boardId, async entry => {
        if (!entry) throw new Error('Board not found');
        if (!host.renameFile) throw new Error('Moving boards is not supported by this host');
        return enqueue('index', async () => {
          lookup(entry);
          const targetDir = projectFolderPath(targetProject, host.getSettings().boardsFolder);
          if (targetDir) await host.ensureFolder(targetDir);
          const name = isStoryboardMarkdownPath(entry.filePath)
            ? fileBasename(entry.filePath)
            : filenameStem(entry.lastKnownBoard) + STORYBOARD_MD_SUFFIX;
          const base = inFolder(targetDir, name.slice(0, -STORYBOARD_MD_SUFFIX.length));
          await relocateBoard(boardId, entry, base, name.slice(-STORYBOARD_MD_SUFFIX.length));
          if (targetProject !== '.') extraProjects.add(targetProject);
          return entry.filePath;
        });
      });
    },
    async revealBoardInVault(boardId) {
      const entry = entries.get(boardId);
      if (!entry) return false;
      if (host.revealFile) return host.revealFile(entry.filePath);
      return false;
    },
    pickVaultFile: host.pickVaultFile ? () => host.pickVaultFile!() : undefined,
    resolveDroppedVaultFiles: host.resolveDroppedVaultFiles
      ? (dt, activeBoardId) => host.resolveDroppedVaultFiles!(dt, activeBoardId ? entries.get(activeBoardId)?.filePath ?? null : null)
      : undefined,
    resolveVaultNoteLink: host.resolveVaultNoteLink
      ? (raw, id) => host.resolveVaultNoteLink!(raw, id ? entries.get(id)?.filePath ?? null : null)
      : undefined,
    openVaultFile: host.openVaultFile ? path => host.openVaultFile!(path) : undefined,
    vaultFileExists: path => Boolean(host.getFileByPath(path)),
    subscribeVaultRename: host.subscribeVaultRename
      ? listener => {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        }
      : undefined,
  };
}
