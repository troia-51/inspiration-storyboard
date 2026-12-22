import type { BoardDocument } from './types';

export function hasBoardHash(): boolean {
  return typeof window !== 'undefined' && /^#board=/i.test(window.location?.hash ?? '');
}

export function readBoardSlugFromHash(): string | null {
  if (typeof window === 'undefined' || !window.location?.hash) return null;
  const match = window.location.hash.match(/^#board=([a-z0-9-]+)$/i);
  return match ? match[1].toLowerCase() : null;
}

export function syncBoardHashIfPresent(boardSlug: string, isConfirmedFirstBoard: boolean): void {
  if (typeof window === 'undefined' || !window.history?.replaceState || !window.location) return;
  if (!hasBoardHash()) return;
  try {
    const nextUrl = isConfirmedFirstBoard
      ? `${window.location.pathname}${window.location.search}`
      : `${window.location.pathname}${window.location.search}#board=${boardSlug}`;
    window.history.replaceState(null, '', nextUrl);
  } catch {
    // Ignore history API restrictions in synthetic test/sandbox environments.
  }
}

export function slugifyBoard(input: string): string {
  const ascii = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/^-+|-+$/g, '');
  return ascii || `board-${Date.now().toString(36)}`;
}

export function uniqueBoardSlug(input: string, existingIdsOrSlugs: Iterable<string>): string {
  const taken = new Set(existingIdsOrSlugs);
  const base = slugifyBoard(input);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const trimmedBase = base.slice(0, Math.max(1, 48 - suffix.length)).replace(/-+$/, '') || 'board';
    const candidate = `${trimmedBase}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export function findBoardNode(board: BoardDocument | null | undefined, nodeId: string) {
  return board?.items.find(item => item.id === nodeId) ??
    board?.aiNotes.find(note => note.id === nodeId) ??
    board?.judgmentNotes.find(note => note.id === nodeId);
}

export function findFreeNotePosition(
  board: BoardDocument,
  baseX: number,
  baseY: number,
  stepX: number,
  stepY: number,
): { x: number; y: number } {
  let x = Math.round(baseX);
  let y = Math.round(baseY);
  let tries = 0;
  const occupied = (note: { x: number; y: number }) => note.x === x && note.y === y;
  while (tries < 60 && (board.judgmentNotes.some(occupied) || board.aiNotes.some(occupied))) {
    x += stepX;
    y += stepY;
    tries += 1;
  }
  return { x, y };
}

export function openingBoard(boards: BoardDocument[], hint: string | undefined, disableHashSync: boolean) {
  const explicit = hint ? boards.find(b => b.id === hint) ?? boards.find(b => b.slug === hint) : undefined;
  const hashSlug = disableHashSync ? null : readBoardSlugFromHash();
  const linked = explicit ?? (hashSlug ? boards.find(b => b.slug === hashSlug) : undefined);
  return { id: (linked ?? boards[0])?.id ?? null, linkedId: linked?.id ?? null };
}
