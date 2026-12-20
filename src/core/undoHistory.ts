import type { BoardDocument } from './types';

export type DeletedTarget = { kind: 'card' | 'note' | 'connection'; id: string };

export type WorkspaceUndoEntry =
  | {
      kind: 'board-snapshot';
      boardId: string;
      label: string;
      before: BoardDocument;
      deleted?: DeletedTarget;
    }
  | {
      kind: 'board-delete';
      board: BoardDocument;
      prevOrder: string[];
      prevIndex: number;
      label: string;
    }
  | {
      kind: 'stroke-op';
      boardId: string;
    };

export const MAX_UNDO_HISTORY = 50;

// Insert runs after their nearest surviving predecessor, preserving live edits and order.
function insertInOriginalOrder<T extends { id: string }>(current: T[], originalIds: readonly string[], additions: Map<string, T>) {
  if (!additions.size) return current;
  const existing = new Set(current.map(row => row.id));
  const after = new Map<string | null, T[]>();
  let previous: string | null = null;
  for (const id of originalIds) {
    if (existing.has(id)) previous = id;
    else if (additions.has(id)) {
      const group = after.get(previous) ?? [];
      group.push(additions.get(id)!);
      after.set(previous, group);
    }
  }
  const result = after.get(null) ?? [];
  for (const row of current) {
    result.push(row);
    const group = after.get(row.id);
    if (group) result.push(...group);
  }
  return result;
}

export function restoreDeletion(
  live: BoardDocument, before: BoardDocument, deleted: DeletedTarget,
): BoardDocument {
  const { kind, id } = deleted;
  const strokeIds = new Set(live.strokes?.map(stroke => stroke.id));
  if (strokeIds.has(id) || (kind !== 'connection' &&
    [live.items, live.aiNotes, live.judgmentNotes].some(rows => rows.some(row => row.id === id)))) return live;
  function insertMissing<T extends { id: string }>(current: T[], original: T[], include: (row: T) => boolean) {
    const existing = new Set(current.map(row => row.id));
    const additions = new Map<string, T>();
    for (const row of original) {
      if (!existing.has(row.id) && include(row)) additions.set(row.id, structuredClone(row));
    }
    return additions.size ? insertInOriginalOrder(current, original.map(row => row.id), additions) : current;
  }
  const items = insertMissing(live.items, before.items, item => kind === 'card' && item.id === id);
  function restoreNotes<T extends { id: string; sourceItemId?: string }>(current: T[], original: T[]) {
    if (kind === 'note') {
      const restored = insertMissing(current, original, note => note.id === id);
      if (restored === current) return current;
      // Only the newly inserted row is a clone. Its source may have gone away
      // in a different pane while the note was absent.
      const note = restored.find(row => row.id === id);
      if (note?.sourceItemId !== undefined && !items.some(item => item.id === note.sourceItemId)) {
        delete note.sourceItemId;
      }
      return restored;
    }
    if (kind !== 'card' || items.length === live.items.length) return current;
    const detached = new Set(original.filter(note => note.sourceItemId === id).map(note => note.id));
    return current.map(note => detached.has(note.id) && note.sourceItemId === undefined
      ? { ...note, sourceItemId: id } : note);
  }
  const aiNotes = restoreNotes(live.aiNotes, before.aiNotes);
  const judgmentNotes = restoreNotes(live.judgmentNotes, before.judgmentNotes);
  const nodes = new Set([...items, ...aiNotes, ...judgmentNotes].map(node => node.id));
  const pairs = new Set(live.connections.map(edge => edge.fromId + ':' + edge.toId));
  const connections = insertMissing(live.connections, before.connections, edge =>
    (kind === 'connection' ? edge.id === id : edge.fromId === id || edge.toId === id) &&
    nodes.has(edge.fromId) && nodes.has(edge.toId) && !strokeIds.has(edge.id) && !pairs.has(edge.fromId + ':' + edge.toId));
  return { ...live, items, aiNotes, judgmentNotes, connections, updatedAt: new Date().toISOString() };
}

type OrderedCollection = 'items' | 'aiNotes' | 'judgmentNotes' | 'connections';
export interface DeletedPositions {
  collection: OrderedCollection;
  slots: { index: number; value: string }[];
  originalIds?: string[];
}

// A deletion undo can append the missing rows to the live document. Recover
// their slots only for an exact inverse addition, leaving the live rows intact.
export function reconcileDeletedPositions(
  before: BoardDocument, edited: BoardDocument, history: readonly DeletedPositions[] = [],
) {
  const positions = [...history];
  function reconcile<T extends { id: string }>(collection: OrderedCollection, rows: T[]): T[] {
    const prior = before[collection];
    if (rows.length < prior.length) {
      const remaining = new Set(rows.map(row => row.id));
      const slots = prior.flatMap((row, index) =>
        remaining.has(row.id) ? [] : [{ index, value: JSON.stringify(row) }]);
      positions.push({ collection, slots, originalIds: prior.map(row => row.id) });
    }
    if (rows.length <= prior.length || prior.some((row, i) => row.id !== rows[i].id)) return rows;

    const added = rows.slice(prior.length);
    for (let i = positions.length - 1; i >= 0; i--) {
      const deletion = positions[i];
      if (deletion.collection !== collection) continue;
      const { slots } = deletion;
      if (slots.length !== added.length || slots.some((slot, j) => slot.value !== JSON.stringify(added[j]))) continue;
      positions.splice(i, 1);
      const restored = rows.slice(0, prior.length);
      if (deletion.originalIds) {
        return insertInOriginalOrder(restored, deletion.originalIds, new Map(added.map(row => [row.id, row])));
      }
      slots.forEach(({ index }, j) => restored.splice(index, 0, added[j]));
      return restored;
    }
    return rows;
  }

  const board = {
    ...edited,
    items: reconcile('items', edited.items),
    aiNotes: reconcile('aiNotes', edited.aiNotes),
    judgmentNotes: reconcile('judgmentNotes', edited.judgmentNotes),
    connections: reconcile('connections', edited.connections),
  };
  return { board, positions: positions.slice(-MAX_UNDO_HISTORY) };
}

export function pushUndoEntry(
  stack: readonly WorkspaceUndoEntry[],
  entry: WorkspaceUndoEntry,
  limit = MAX_UNDO_HISTORY,
): WorkspaceUndoEntry[] {
  const safeLimit = Math.max(1, limit);
  const next = [...stack, entry];
  return next.length > safeLimit ? next.slice(next.length - safeLimit) : next;
}

export function latestUndoForBoard(
  stack: readonly WorkspaceUndoEntry[],
  activeBoardId: string | null,
): WorkspaceUndoEntry | null {
  for (let i = stack.length - 1; i >= 0; i--) {
    const entry = stack[i];
    if (entry.kind === 'board-delete' || entry.boardId === activeBoardId) return entry;
  }
  return null;
}

export function canUndoForBoard(stack: readonly WorkspaceUndoEntry[], activeBoardId: string | null): boolean {
  return latestUndoForBoard(stack, activeBoardId) !== null;
}

export function popUndoForBoard(
  stack: readonly WorkspaceUndoEntry[],
  activeBoardId: string | null,
): { entry: WorkspaceUndoEntry | null; nextStack: WorkspaceUndoEntry[] } {
  const entry = latestUndoForBoard(stack, activeBoardId);
  const nextStack = [...stack];
  if (entry) nextStack.splice(nextStack.lastIndexOf(entry), 1);
  return { entry, nextStack };
}

export function dropStrokeUndoEntriesForBoard(
  stack: readonly WorkspaceUndoEntry[],
  boardId: string,
): WorkspaceUndoEntry[] {
  return stack.filter(entry => !(entry.kind === 'stroke-op' && entry.boardId === boardId));
}
