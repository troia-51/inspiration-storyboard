import { describe, expect, it } from 'vitest';
import {
  bringDeckCardToFront, DECK_CARDS, getDeckPosition, INITIAL_DECK_ORDER,
  resolveDeckShortcut, stepDeckCard,
} from '../src/core/indexDeck';
import type { DeckCardId, DeckOrder } from '../src/core/indexDeck';

const orders: Record<DeckCardId, DeckOrder> = {
  source: ['source', 'ai', 'cuts'],
  ai: ['ai', 'cuts', 'source'],
  cuts: ['cuts', 'source', 'ai'],
};

describe('bringDeckCardToFront', () => {
  it('starts with Source in front and the other cards in clockwise order', () => {
    expect(DECK_CARDS).toEqual(orders.source);
    expect(INITIAL_DECK_ORDER).toEqual(orders.source);
  });

  it.each(DECK_CARDS)('returns the same tuple when %s is already in front', front => {
    const order = orders[front];
    expect(bringDeckCardToFront(order, front)).toBe(order);
  });

  it.each(DECK_CARDS)('fans all three cards exactly once with %s in front', target => {
    for (const order of Object.values(orders)) {
      const result = bringDeckCardToFront(Object.freeze(order), target);
      expect(result).toEqual(orders[target]);
      expect(new Set(result).size).toBe(3);
    }
  });
});

describe('stepDeckCard', () => {
  it.each([
    ['source', 'ai', 'cuts'],
    ['ai', 'cuts', 'source'],
    ['cuts', 'source', 'ai'],
  ] as const)('steps from %s to %s clockwise and %s anticlockwise', (front, next, previous) => {
    const order = orders[front];
    expect(stepDeckCard(order, 1)).toEqual(orders[next]);
    expect(stepDeckCard(order, -1)).toEqual(orders[previous]);
  });

  it('follows the deck cycle even if the two peeking cards are swapped', () => {
    const order: DeckOrder = ['source', 'cuts', 'ai'];
    expect(stepDeckCard(order, 1)).toEqual(orders.ai);
    expect(stepDeckCard(order, -1)).toEqual(orders.cuts);
  });
});

describe('getDeckPosition', () => {
  it.each(DECK_CARDS)('identifies the front, right and left cards with %s in front', front => {
    const order = orders[front];
    const [, right, left] = order;
    expect(getDeckPosition(order, front)).toBe(0);
    expect(getDeckPosition(order, right)).toBe(1);
    expect(getDeckPosition(order, left)).toBe(2);
  });
});

describe('resolveDeckShortcut', () => {
  it.each([
    ['1', 'source'], ['2', 'ai'], ['3', 'cuts'], ['[', -1], [']', 1],
  ] as const)('maps %s to %s only outside editing, composition and modifier chords', (key, expected) => {
    expect(resolveDeckShortcut({ key }, false)).toBe(expected);
    expect(resolveDeckShortcut({ key }, true)).toBeNull();
    expect(resolveDeckShortcut({ key, isComposing: true }, false)).toBeNull();
    expect(resolveDeckShortcut({ key, isComposing: false, keyCode: 229 }, false)).toBeNull();
    for (const modifier of ['metaKey', 'ctrlKey', 'altKey']) {
      expect(resolveDeckShortcut({ key, [modifier]: true }, false)).toBeNull();
    }
  });

  it.each(['0', '4', 'Escape', 'ArrowRight', '{', '}'])('ignores unrelated key %s', key => {
    expect(resolveDeckShortcut({ key }, false)).toBeNull();
  });
});
