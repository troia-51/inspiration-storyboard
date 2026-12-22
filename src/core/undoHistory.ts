import { addStroke, deleteStrokes, reservedCanvasIds, restoreStrokesAt } from './store';
import { rewriteBoardAssetPaths } from './storyboardMarkdown';
import { isCanvasItem, isRecord, validateBoardDocument, type BoardDocument, type RedlineStroke } from './types';

export type DeletedTarget = { kind: 'card' | 'note' | 'connection' | 'text'; id: string };
export type RemovedStrokeSlot = { index: number; stroke: RedlineStroke };
export type StrokeUndoPayload =
  | { kind: 'add'; stroke: RedlineStroke }
  | { kind: 'erase'; entries: RemovedStrokeSlot[] };

const collections = ['items', 'aiNotes', 'judgmentNotes', 'connections', 'texts', 'strokes'] as const;
type Collection = typeof collections[number];
type Row = NonNullable<BoardDocument[Collection]>[number];
type RowSlot = { row: Row; prevId?: string; nextId?: string };
type Change<T> = { before: T; after: T };
type FieldChange = Change<unknown> & { key: string };
type CollectionDelta = {
  key: Collection;
  added: RowSlot[];
  removed: RowSlot[];
  updated: { id: string; fields: FieldChange[] }[];
  order?: Change<string[]>;
};
export type BoardDelta = { scalars: FieldChange[]; collections: CollectionDelta[] };
type DeltaEntry = { kind: 'board-delta'; boardId: string; label: string; delta: BoardDelta };
export type InboxDemoteEntry = {
  kind: 'inbox-demote';
  boardId: string;
  label: string;
  before: BoardDocument;
  itemId: string;
  inboxItemId: string;
};
type ReplayResult = { board: BoardDocument; applied: boolean; conflicts: string[] };
type Direction = 'undo' | 'redo';

export type WorkspaceUndoEntry =
  | DeltaEntry
  | InboxDemoteEntry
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
      op?: StrokeUndoPayload;
      loaded?: boolean;
    };

export type BoardRedoEntry =
  | DeltaEntry
  | InboxDemoteEntry
  | { kind: 'stroke-op'; boardId: string; label: string; op: StrokeUndoPayload }
  | { kind: 'board-snapshot'; boardId: string; label: string; after: BoardDocument; deleted?: DeletedTarget };

export const MAX_UNDO_HISTORY = 50;
export const MAX_UNDO_RETAINED_ROWS = 45_000;

function blocked(board: BoardDocument, conflict: string): ReplayResult {
  return { board, applied: false, conflicts: [conflict] };
}

function validReplay(board: BoardDocument) {
  // Live Obsidian cards can have vault-relative attachment paths. The stored
  // document validator expects filenames, so check those paths before mapping them.
  const { items } = board;
  return validateBoardDocument(board) || (items.every(isCanvasItem) &&
    validateBoardDocument(rewriteBoardAssetPaths(board, () => 'asset.png')));
}

// Optional fields set to undefined disappear on the round trip through Markdown.
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  for (const key of Object.keys(a)) {
    if (!sameValue(a[key], Object.hasOwn(b, key) ? b[key] : undefined)) return false;
  }
  return Object.keys(b).every(key => b[key] === undefined || Object.hasOwn(a, key));
}

function sameStrokeContent(a: RedlineStroke, b: RedlineStroke) {
  return a.id === b.id && a.kind === b.kind && a.seed === b.seed && a.color === b.color &&
    a.width === b.width && a.label === b.label && sameValue(a.points, b.points);
}

export function applyStrokeOp(live: BoardDocument, op: StrokeUndoPayload, direction: Direction): BoardDocument {
  if (op.kind === 'add') {
    if (direction === 'redo') return addStroke(live, op.stroke);
    return live.strokes?.some(stroke => sameStrokeContent(stroke, op.stroke))
      ? deleteStrokes(live, [op.stroke.id]) : live;
  }
  if (direction === 'undo') {
    // restoreStrokesAt skips occupied IDs. Only commit a complete erase reversal.
    const restored = restoreStrokesAt(live, op.entries);
    return (restored.strokes?.length ?? 0) - (live.strokes?.length ?? 0) === op.entries.length
      ? restored : live;
  }
  const strokes = new Map(live.strokes?.map(stroke => [stroke.id, stroke]));
  for (const { stroke } of op.entries) {
    const current = strokes.get(stroke.id);
    if (!current || !sameStrokeContent(current, stroke)) return live;
  }
  return deleteStrokes(live, op.entries.map(({ stroke }) => stroke.id));
}

function fieldValue(row: object, key: string) {
  return isRecord(row) && Object.hasOwn(row, key) ? row[key] : undefined;
}

function changedFields(before: object, after: object, keys: Iterable<string>): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const key of keys) {
    const a = fieldValue(before, key);
    const b = fieldValue(after, key);
    if (!sameValue(a, b)) changes.push({ key, before: a, after: b });
  }
  return changes;
}

// Anchor a whole run to its two surviving neighbours, even if one disappears later.
function splitRows(rows: Row[], other: Map<string, Row>) {
  const slots: RowSlot[] = [];
  const shared: string[] = [];
  let pending = 0;
  for (const row of rows) {
    if (!other.has(row.id)) {
      slots.push({ row, prevId: shared.at(-1) });
    } else {
      while (pending < slots.length) slots[pending++].nextId = row.id;
      shared.push(row.id);
    }
  }
  return { slots, shared };
}

export function computeBoardDelta(before: BoardDocument, after: BoardDocument): BoardDelta {
  const delta: BoardDelta = {
    scalars: changedFields(before, after, ['title', 'description', 'published', 'slug']),
    collections: [],
  };
  for (const key of collections) {
    if (before[key] === after[key]) continue;
    const left: Row[] = before[key] ?? [];
    const right: Row[] = after[key] ?? [];
    const previous = new Map(left.map(row => [row.id, row]));
    const current = new Map(right.map(row => [row.id, row]));
    const { slots: removed, shared: oldOrder } = splitRows(left, current);
    const { slots: added, shared: newOrder } = splitRows(right, previous);
    const updated: CollectionDelta['updated'] = [];
    for (const row of right) {
      const prior = previous.get(row.id);
      if (!prior || prior === row) continue;
      const fields = changedFields(prior, row, new Set([...Object.keys(prior), ...Object.keys(row)]));
      if (fields.length) updated.push({ id: row.id, fields });
    }
    const changes: CollectionDelta = { key, added, removed, updated };
    if (!sameValue(oldOrder, newOrder)) changes.order = { before: oldOrder, after: newOrder };
    if (added.length || removed.length || updated.length || changes.order) delta.collections.push(changes);
  }
  return structuredClone(delta);
}

function insertRows(rows: Row[], slots: RowSlot[]): Row[] {
  if (!slots.length) return rows;
  const positions = new Map(rows.map((row, i) => [row.id, i]));
  const groups = new Map<number, Row[]>();
  for (const { row, prevId, nextId } of slots) {
    const prev = prevId === undefined ? undefined : positions.get(prevId);
    const next = nextId === undefined ? undefined : positions.get(nextId);
    const index = prev !== undefined ? prev + 1 : next ?? rows.length;
    const group = groups.get(index) ?? [];
    group.push(structuredClone(row));
    groups.set(index, group);
  }
  const result: Row[] = [];
  for (let i = 0; i <= rows.length; i++) {
    for (const row of groups.get(i) ?? []) result.push(row);
    if (i < rows.length) result.push(rows[i]);
  }
  return result;
}

export function applyBoardDelta(live: BoardDocument, delta: BoardDelta, direction: Direction): ReplayResult {
  const from = direction === 'undo' ? 'after' : 'before';
  const to = direction === 'undo' ? 'before' : 'after';
  function patch<T extends object>(row: T, fields: FieldChange[]) {
    const copy = { ...row };
    for (const change of fields) {
      if (!sameValue(fieldValue(row, change.key), change[from])) return null;
      if (change[to] === undefined) Reflect.deleteProperty(copy, change.key);
      else Object.defineProperty(copy, change.key, {
        value: structuredClone(change[to]), enumerable: true, writable: true, configurable: true,
      });
    }
    return copy;
  }

  const candidate = patch(live, delta.scalars);
  if (!candidate) return blocked(live, 'Board details changed');
  let occupied: Set<string> | undefined;
  for (const { key, added, removed, updated, order } of delta.collections) {
    const rows: Row[] = live[key] ?? [];
    const byId = new Map(rows.map(row => [row.id, row]));
    const insert = direction === 'undo' ? removed : added;
    for (const { row } of insert) {
      occupied ??= reservedCanvasIds(live);
      if (occupied.has(row.id)) return blocked(live, row.id);
      occupied.add(row.id);
    }
    for (const { row } of direction === 'undo' ? added : removed) {
      if (!sameValue(byId.get(row.id), row)) return blocked(live, row.id);
      byId.delete(row.id);
    }
    for (const { id, fields } of updated) {
      const current = byId.get(id);
      const next = current && patch(current, fields);
      if (!next) return blocked(live, id);
      byId.set(id, next);
    }
    let result = [...byId.values()];
    if (order) {
      const shared = new Set(order[from]);
      const ids = [...byId.keys()].filter(id => shared.has(id));
      if (!sameValue(ids, order[from])) return blocked(live, key + ' order');
      let i = 0;
      result = result.map(row => shared.has(row.id) ? byId.get(order[to][i++])! : row);
    }
    Object.assign(candidate, { [key]: insertRows(result, insert) });
  }
  if (!validReplay(candidate)) return blocked(live, 'Invalid board references');
  return { board: candidate, applied: true, conflicts: [] };
}

export function restoreSnapshotWithPins(live: BoardDocument, snapshot: BoardDocument, deleted?: DeletedTarget) {
  const restored = { ...structuredClone(snapshot), updatedAt: new Date().toISOString() };
  // A later pin is the only copy outside the Inbox. A card being deleted again isn't a later pin.
  const savedIds = new Set(restored.items.map(item => item.id));
  const pins = live.items.filter(item => !item.vaultLink && !savedIds.has(item.id) &&
    !(deleted?.kind === 'card' && deleted.id === item.id));
  if (pins.length) {
    const ids = new Set(pins.map(item => item.id));
    restored.aiNotes = restored.aiNotes.filter(note => !ids.has(note.id));
    restored.judgmentNotes = restored.judgmentNotes.filter(note => !ids.has(note.id));
    restored.connections = restored.connections.filter(edge =>
      !ids.has(edge.id) && !ids.has(edge.fromId) && !ids.has(edge.toId));
    if (restored.strokes) restored.strokes = restored.strokes.filter(stroke => !ids.has(stroke.id));
    if (restored.texts) restored.texts = restored.texts.filter(text => !ids.has(text.id));
    restored.items = restored.items.concat(pins);
  }
  return validReplay(restored) ? restored : live;
}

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
  const result: T[] = [];
  for (const item of after.get(null) ?? []) result.push(item);
  for (const row of current) {
    result.push(row);
    for (const item of after.get(row.id) ?? []) result.push(item);
  }
  return result;
}

export function restoreDeletion(
  live: BoardDocument, before: BoardDocument, deleted: DeletedTarget,
): BoardDocument {
  return restoreDeletionDetailed(live, before, deleted).board;
}

export function restoreDeletionDetailed(
  live: BoardDocument, before: BoardDocument, deleted: DeletedTarget,
): ReplayResult {
  const { kind, id } = deleted;
  const occupied = reservedCanvasIds(live);
  if (occupied.has(id)) return blocked(live, id);
  const conflicts: string[] = [];
  function finish(board: BoardDocument): ReplayResult {
    return validReplay(board)
      ? { board, applied: true, conflicts }
      : blocked(live, id);
  }
  function insertMissing<T extends { id: string }>(current: T[], original: T[], include: (row: T) => boolean) {
    const additions = new Map<string, T>();
    for (const row of original) {
      if (include(row)) additions.set(row.id, structuredClone(row));
    }
    return additions.size ? insertInOriginalOrder(current, original.map(row => row.id), additions) : current;
  }
  if (kind === 'text') {
    const current = live.texts ?? [];
    const texts = insertMissing(current, before.texts ?? [], item => item.id === id);
    return texts === current ? blocked(live, id) : finish({ ...live, texts, updatedAt: new Date().toISOString() });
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
        conflicts.push(`source ${note.sourceItemId}`);
        delete note.sourceItemId;
      }
      return restored;
    }
    if (kind !== 'card' || items.length === live.items.length) return current;
    const detached = new Set(original.filter(note => note.sourceItemId === id).map(note => note.id));
    if (!detached.size) return current;
    return current.map(note => detached.has(note.id) && note.sourceItemId === undefined
      ? { ...note, sourceItemId: id } : note);
  }
  const aiNotes = restoreNotes(live.aiNotes, before.aiNotes);
  const judgmentNotes = restoreNotes(live.judgmentNotes, before.judgmentNotes);
  const nodes = new Set([...items, ...aiNotes, ...judgmentNotes].map(node => node.id));
  if (kind !== 'connection' && !nodes.has(id)) return blocked(live, id);
  const pairs = new Set(live.connections.map(edge => edge.fromId + ':' + edge.toId));
  const connections = insertMissing(live.connections, before.connections, edge => {
    if (kind === 'connection' ? edge.id !== id : edge.fromId !== id && edge.toId !== id) return false;
    if (occupied.has(edge.id) || nodes.has(edge.id) || !nodes.has(edge.fromId) || !nodes.has(edge.toId) ||
      pairs.has(edge.fromId + ':' + edge.toId)) {
      conflicts.push(`connection ${edge.id}`);
      return false;
    }
    return true;
  });
  if (kind === 'connection' && connections === live.connections) return blocked(live, id);
  return finish({ ...live, items, aiNotes, judgmentNotes, connections, updatedAt: new Date().toISOString() });
}

type OrderedCollection = 'items' | 'aiNotes' | 'judgmentNotes' | 'connections' | 'texts';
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
    const prior = before[collection] ?? [];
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

  const texts = reconcile('texts', edited.texts ?? []);
  const board = {
    ...edited,
    items: reconcile('items', edited.items),
    aiNotes: reconcile('aiNotes', edited.aiNotes),
    judgmentNotes: reconcile('judgmentNotes', edited.judgmentNotes),
    connections: reconcile('connections', edited.connections),
    ...(edited.texts === undefined ? {} : { texts }),
  };
  return { board, positions: positions.slice(-MAX_UNDO_HISTORY) };
}

type HistoryEntry = WorkspaceUndoEntry | BoardRedoEntry;

function snapshotOf(entry: Extract<HistoryEntry, { kind: 'board-snapshot' | 'inbox-demote' }>) {
  return 'before' in entry ? entry.before : entry.after;
}

function shareSnapshot(board: BoardDocument, previous: BoardDocument) {
  const copy = { ...board };
  for (const key of collections) {
    const rows: Row[] | undefined = board[key];
    if (!rows) continue;
    const prior: Row[] = previous[key] ?? [];
    const byId = new Map(prior.map(row => [row.id, row]));
    const shared = rows.map(row => {
      const old = byId.get(row.id);
      return old && sameValue(old, row) ? old : row;
    });
    Object.assign(copy, { [key]: shared });
  }
  return copy;
}

function countRows(entry: HistoryEntry, retained: Set<object>) {
  if (entry.kind === 'stroke-op') {
    if (entry.op?.kind === 'add') retained.add(entry.op.stroke);
    else if (entry.op) for (const slot of entry.op.entries) retained.add(slot.stroke);
  } else if (entry.kind === 'board-delta') {
    for (const changes of entry.delta.collections) {
      for (const slot of changes.added) retained.add(slot.row);
      for (const slot of changes.removed) retained.add(slot.row);
      for (const update of changes.updated) retained.add(update);
    }
  } else {
    const board = entry.kind === 'board-delete' ? entry.board : snapshotOf(entry);
    for (const key of collections) {
      for (const row of board[key] ?? []) retained.add(row);
    }
  }
}

function pushEntry<T extends HistoryEntry>(
  stack: readonly T[],
  entry: T,
  limit = MAX_UNDO_HISTORY,
): T[] {
  if (entry.kind === 'board-snapshot') {
    for (let i = stack.length - 1; i >= 0; i--) {
      const prior = stack[i];
      if (prior.kind === 'board-snapshot' && prior.boardId === entry.boardId) {
        const shared = shareSnapshot(snapshotOf(entry), snapshotOf(prior));
        entry = 'before' in entry ? { ...entry, before: shared } : { ...entry, after: shared };
        break;
      }
    }
  }
  const next = [...stack, entry].slice(-Math.max(1, limit));
  const retained = new Set<object>();
  for (let i = next.length - 1; i >= 0; i--) {
    countRows(next[i], retained);
    if (retained.size > MAX_UNDO_RETAINED_ROWS) return next.slice(Math.min(i + 1, next.length - 1));
  }
  return next;
}

function latestForBoard<T extends HistoryEntry>(
  stack: readonly T[],
  activeBoardId: string | null,
): T | null {
  for (let i = stack.length - 1; i >= 0; i--) {
    const entry = stack[i];
    if (entry.kind === 'board-delete' || entry.boardId === activeBoardId) return entry;
  }
  return null;
}

function canApplyForBoard<T extends HistoryEntry>(stack: readonly T[], activeBoardId: string | null): boolean {
  return latestForBoard(stack, activeBoardId) !== null;
}

function popForBoard<T extends HistoryEntry>(
  stack: readonly T[],
  activeBoardId: string | null,
): { entry: T | null; nextStack: T[] } {
  const entry = latestForBoard(stack, activeBoardId);
  const nextStack = [...stack];
  if (entry) nextStack.splice(nextStack.lastIndexOf(entry), 1);
  return { entry, nextStack };
}

export const pushUndoEntry = pushEntry<WorkspaceUndoEntry>;
export const latestUndoForBoard = latestForBoard<WorkspaceUndoEntry>;
export const canUndoForBoard = canApplyForBoard<WorkspaceUndoEntry>;
export const popUndoForBoard = popForBoard<WorkspaceUndoEntry>;

export const pushRedoEntry = pushEntry<BoardRedoEntry>;
export const latestRedoForBoard = latestForBoard<BoardRedoEntry>;
export const canRedoForBoard = canApplyForBoard<BoardRedoEntry>;
export const popRedoForBoard = popForBoard<BoardRedoEntry>;

export function clearRedoForBoard(stack: readonly BoardRedoEntry[], boardId: string): BoardRedoEntry[] {
  return stack.filter(entry => entry.boardId !== boardId);
}

export function dropStrokeUndoEntriesForBoard(
  stack: readonly WorkspaceUndoEntry[],
  boardId: string,
): WorkspaceUndoEntry[] {
  return stack.filter(entry => !(entry.kind === 'stroke-op' && entry.boardId === boardId));
}
