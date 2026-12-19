export function orderBoards<T extends { slug: string }>(boards: readonly T[], boardOrder?: readonly string[]): T[] {
  if (!boardOrder?.length) return [...boards];

  const rank = new Map<string, number>();
  for (const slug of boardOrder) {
    if (!rank.has(slug)) rank.set(slug, rank.size);
  }
  // Stable sort keeps unlisted boards in their original order.
  return [...boards].sort((a, b) => (rank.get(a.slug) ?? rank.size) - (rank.get(b.slug) ?? rank.size));
}

export function reorderBoards<T extends { slug: string }>(boards: readonly T[], fromSlug: string, toIndex: number): T[] {
  const from = boards.findIndex(board => board.slug === fromSlug);
  const to = Math.max(0, Math.min(boards.length - 1, Math.trunc(toIndex)));
  if (from === -1 || from === to || Number.isNaN(to)) return boards as T[];

  const result = [...boards];
  result.splice(from, 1);
  result.splice(to, 0, boards[from]);
  return result;
}
