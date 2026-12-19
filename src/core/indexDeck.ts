export type DeckCardId = 'source' | 'ai' | 'cuts';
export const DECK_CARDS: readonly DeckCardId[] = ['source', 'ai', 'cuts'] as const;
export type DeckOrder = readonly [DeckCardId, DeckCardId, DeckCardId];
export const INITIAL_DECK_ORDER: DeckOrder = ['source', 'ai', 'cuts'];

function adjacentCard(card: DeckCardId, direction: 1 | -1): DeckCardId {
  const index = DECK_CARDS.indexOf(card);
  return DECK_CARDS[(index + direction + DECK_CARDS.length) % DECK_CARDS.length];
}

export function bringDeckCardToFront(order: DeckOrder, target: DeckCardId): DeckOrder {
  if (order[0] === target) return order;
  return [target, adjacentCard(target, 1), adjacentCard(target, -1)];
}

export function stepDeckCard(order: DeckOrder, direction: 1 | -1): DeckOrder {
  return bringDeckCardToFront(order, adjacentCard(order[0], direction));
}

export function getDeckPosition(order: DeckOrder, card: DeckCardId): 0 | 1 | 2 {
  if (order[0] === card) return 0;
  return order[1] === card ? 1 : 2;
}

export function resolveDeckShortcut(event: {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}, isEditingText: boolean): DeckCardId | 1 | -1 | null {
  if (isEditingText || event.isComposing || event.keyCode === 229) return null;
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;

  switch (event.key) {
    case '1': return 'source';
    case '2': return 'ai';
    case '3': return 'cuts';
    case '[': return -1;
    case ']': return 1;
    default: return null;
  }
}
