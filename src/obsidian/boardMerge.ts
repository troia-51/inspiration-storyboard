import { detachNotesFromSources, nodeIds } from '../core/store';
import { isRecord, type BoardDocument } from '../core/types';
import type { DeletedPositions } from '../core/undoHistory';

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

export function semanticEqual(a: unknown, b: unknown): boolean {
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

export function mergeBoard(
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
