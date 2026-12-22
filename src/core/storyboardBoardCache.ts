import { HeightCache, ViewportCache } from './boardSwitchCache';
import { normalizeVaultFolder } from './projects';
import { extractBoardAssetPaths } from './storyboardMarkdown';
import type { BoardDocument } from './types';

export interface FileStamp {
  readonly mtime: number;
  readonly size: number;
}

export function fileStampFromStat(stat?: { mtime?: number; size?: number } | null): FileStamp | null {
  const { mtime, size } = stat ?? {};
  return typeof mtime === 'number' && Number.isFinite(mtime) && typeof size === 'number' && Number.isFinite(size)
    ? { mtime, size }
    : null;
}

export function stampsEqual(a: FileStamp | null | undefined, b: FileStamp | null | undefined): boolean {
  return !!a && !!b && a.mtime === b.mtime && a.size === b.size;
}

export interface CachedBoardRecord {
  readonly filePath: string;
  readonly stamp: FileStamp;
  readonly raw: string;
  readonly board: BoardDocument;
  readonly userNotes: string;
  readonly customFrontmatter?: readonly string[];
}

// The raw Markdown can be large and strings are immutable. Only copy mutable data.
function copyRecord(record: CachedBoardRecord, filePath = record.filePath): CachedBoardRecord {
  return {
    filePath, stamp: { ...record.stamp }, raw: record.raw, userNotes: record.userNotes,
    board: structuredClone(record.board), customFrontmatter: record.customFrontmatter?.slice(),
  };
}

// A copied note can have the same ID as its original. Only the path identifies a file.
export class StoryboardBoardCache {
  private readonly records = new Map<string, CachedBoardRecord>();
  private readonly pending = new Set<{ path: string }>();

  constructor(private readonly maxEntries = 24, private readonly onEvict?: (id: string) => void) {}

  // A watcher can fire while read/process is in flight, even for identical stamps.
  // Release the ticket on settlement, retaining no history of unrelated vault files.
  track(filePath: string): () => boolean {
    const ticket = { path: normalizeVaultFolder(filePath) ?? filePath };
    this.pending.add(ticket);
    return () => this.pending.delete(ticket);
  }

  get(filePath: string, currentStamp: FileStamp | null | undefined): CachedBoardRecord | null {
    if (!currentStamp) return null;
    const key = normalizeVaultFolder(filePath);
    const entry = key && this.records.get(key);
    if (!entry) return null;
    if (!stampsEqual(entry.stamp, currentStamp)) {
      this.invalidatePath(entry.filePath);
      this.onEvict?.(entry.board.id);
      return null;
    }
    this.records.delete(entry.filePath);
    this.records.set(entry.filePath, entry);
    return copyRecord(entry);
  }

  set(record: CachedBoardRecord): void {
    const filePath = normalizeVaultFolder(record.filePath);
    if (!filePath || !fileStampFromStat(record.stamp) || this.maxEntries < 1) return;
    const previous = this.records.get(filePath);
    if (previous && previous.board.id !== record.board.id) this.onEvict?.(previous.board.id);
    this.records.delete(filePath);
    this.records.set(filePath, copyRecord(record, filePath));
    if (this.records.size > this.maxEntries) {
      const oldest = this.records.values().next().value!;
      this.records.delete(oldest.filePath);
      this.onEvict?.(oldest.board.id);
    }
  }

  invalidatePath(filePath: string): string | null {
    const key = normalizeVaultFolder(filePath);
    for (const ticket of this.pending) if (ticket.path === key) this.pending.delete(ticket);
    const record = key && this.records.get(key);
    if (!record) return null;
    this.records.delete(record.filePath);
    return record.board.id;
  }

  renamePath(oldPath: string, newPath: string): string[] {
    const from = normalizeVaultFolder(oldPath);
    const to = normalizeVaultFolder(newPath);
    if (!from || !to || from === to) return [];
    const matches = (path: string) => path === from || path.startsWith(from + '/');
    for (const ticket of this.pending) if (matches(ticket.path)) this.pending.delete(ticket);
    const invalidated = new Set<string>();
    const moved: CachedBoardRecord[] = [];
    for (const [path, record] of this.records) {
      if (record.board.items.some(item => item.vaultLink && matches(item.vaultLink.path)) ||
          extractBoardAssetPaths(record.board).some(matches)) {
        // Even a board in the moved folder can link to a sibling that moved with it.
        invalidated.add(record.board.id);
        this.invalidatePath(path);
      } else if (matches(path)) {
        this.records.delete(path);
        moved.push({ ...record, filePath: to + path.slice(from.length) });
      }
    }
    for (const record of moved) {
      const replaced = this.invalidatePath(record.filePath);
      if (replaced) invalidated.add(replaced);
      this.records.set(record.filePath, record);
    }
    return [...invalidated];
  }

  clear(): void {
    this.pending.clear();
    this.records.clear();
  }
}

export class BoardLayoutCache {
  readonly heights = new HeightCache();
  readonly viewports = new ViewportCache();
  readonly heightSignatures = new Map<string, Map<string, string>>();
  private readonly listeners = new Set<(boardId?: string) => void>();

  // A still-mounted pane must not put a stale viewport back during teardown.
  onEvict(listener: (boardId?: string) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  evict(boardId: string): void {
    this.heights.delete(boardId);
    this.viewports.delete(boardId);
    this.heightSignatures.delete(boardId);
    for (const listener of this.listeners) listener(boardId);
  }

  clear(): void {
    this.heights.clear();
    this.viewports.clear();
    this.heightSignatures.clear();
    for (const listener of this.listeners) listener();
  }
}
