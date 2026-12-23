import { normalizeVaultFolder, storyboardFilenameStem } from '../core/projects';
import { rewriteVaultLinkPath } from '../core/store';
import { extractBoardAssetPaths, rewriteBoardAssetPaths } from '../core/storyboardMarkdown';
import type { BoardDocument } from '../core/types';

export interface LinkRename {
  oldPath: string;
  newPath: string;
  itemIds: Set<string>;
  assets: Map<string, string>;
}

export function movedPath(path: string, oldPath: string, newPath: string) {
  return path === oldPath || path.startsWith(oldPath + '/') ? newPath + path.slice(oldPath.length) : path;
}

function applyAssetRename(board: BoardDocument, assets: ReadonlyMap<string, string>) {
  return assets.size ? rewriteBoardAssetPaths(board, path => assets.get(path) ?? path) : board;
}

export function applyLinkRenames(board: BoardDocument, renames: readonly LinkRename[]): BoardDocument {
  for (const { oldPath, newPath, itemIds, assets } of renames) {
    board = applyAssetRename(rewriteVaultLinkPath(board, oldPath, newPath, itemIds), assets);
  }
  return board;
}

export function recordLinkRename(board: BoardDocument, renames: LinkRename[], oldPath: string, newPath: string) {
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

interface RenameEntry {
  filePath: string;
  linkRenames: LinkRename[];
}

export function renameBoardIndex<Notice extends { filePath: string }>(
  index: ReadonlyMap<string, RenameEntry & { lastKnownBoard: BoardDocument }>,
  notices: Map<string, Notice>, oldPath: string, newPath: string,
  deletedEntries?: ReadonlyMap<string, RenameEntry & { deletedBoard: BoardDocument }>,
) {
  const rewritePath = (candidate: string) => movedPath(candidate, oldPath, newPath);
  // Preserve the merge baseline. A subscriber may immediately save an older snapshot;
  // the disk board, its base and the submitted edits all need the same file-identity update.
  function recordRename(entry: RenameEntry, board: BoardDocument) {
    entry.filePath = rewritePath(entry.filePath);
    const current = applyLinkRenames(board, entry.linkRenames);
    recordLinkRename(current, entry.linkRenames, oldPath, newPath);
  }
  for (const entry of index.values()) recordRename(entry, entry.lastKnownBoard);
  if (deletedEntries) {
    for (const entry of deletedEntries.values()) recordRename(entry, entry.deletedBoard);
  }

  const movedNotices: Array<[string, Notice]> = [];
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
  return movedNotices.length;
}

export function folderPath(path: string) {
  const folder = normalizeVaultFolder(path);
  if (folder === null) throw new Error('Invalid vault folder');
  return folder;
}

export function inFolder(folder: string, name: string) {
  return folder ? folder + '/' + name : name;
}

export function parentFolder(path: string) {
  return path.substring(0, path.lastIndexOf('/'));
}

export function filenameStem({ title, slug }: BoardDocument) {
  return storyboardFilenameStem(title, slug);
}
