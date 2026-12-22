import type { BoardDocument, CanvasItem } from './types';

export const MIN_INSPECTOR_ZOOM = 0.75;
export const MAX_INSPECTOR_ZOOM = 1.8;
export const DEFAULT_INSPECTOR_ZOOM = 1;
export const INSPECTOR_ZOOM_STEP = 0.15;

export function clampInspectorZoom(z: number): number {
  if (!Number.isFinite(z)) return DEFAULT_INSPECTOR_ZOOM;
  return Math.min(MAX_INSPECTOR_ZOOM, Math.max(MIN_INSPECTOR_ZOOM, z));
}

export function stepInspectorZoom(z: number, delta: number): number {
  return clampInspectorZoom(Math.round((z + delta) * 100) / 100);
}

export function formatZoomPercent(z: number): string {
  return `${Math.round(clampInspectorZoom(z) * 100)}%`;
}

export function findLinkedSourceItem(
  board: BoardDocument,
  noteKind: 'ai' | 'judgment',
  noteId: string,
): CanvasItem | null {
  const notes = noteKind === 'ai' ? board.aiNotes : board.judgmentNotes;
  const note = notes.find(n => n.id === noteId);
  if (!note) return null;
  if (note.sourceItemId !== undefined) {
    const source = board.items.find(item => item.id === note.sourceItemId);
    if (source) return source;
  }

  const itemsById = new Map<string, CanvasItem>();
  for (const item of board.items) {
    if (!itemsById.has(item.id)) itemsById.set(item.id, item);
  }
  for (const { fromId, toId } of board.connections) {
    if (fromId !== noteId && toId !== noteId) continue;
    const otherId = fromId === noteId ? toId : fromId;
    const linked = itemsById.get(otherId);
    if (linked) return linked;
  }
  return null;
}
