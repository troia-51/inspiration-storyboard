import { describe, expect, it, vi } from 'vitest';
import {
  buildCardPaperGeometry, clampStarRating, defaultCardRating, getChorusCaption, seedFromItemId,
} from '../src/core/risoPaper';
import { buildTornEdgePath, buildWobblyFramePath } from '../src/core/tactileEngine';
import type { StarRating } from '../src/core/types';

const ratings = [0, 1, 2, 3, 4, 5] as const;

describe('star chorus', () => {
  it('preserves every whole rating when clamping', () => {
    expect(ratings.map(clampStarRating)).toEqual(ratings);
  });

  it.each([
    [-Number.MAX_VALUE, 0], [-0.1, 0], [-0, 0], [0.49, 0], [0.5, 1], [2.49, 2], [2.5, 3],
    [4.5, 5], [5.1, 5], [Number.MAX_VALUE, 5],
  ])('rounds and clamps %s to %i', (value, expected) => {
    expect(clampStarRating(value)).toBe(expected);
  });

  it('ignores non-finite inputs and never coerces non-numeric values', () => {
    for (const value of [NaN, Infinity, -Infinity, '4', true, null, undefined, [3], {}, 3n, Symbol()]) {
      expect(clampStarRating(value)).toBe(0);
    }
  });

  it.each([['keep', 4], ['reject', 1], ['none', 3]] as const)(
    'defaults %s to %i only when there is no valid stored rating', (verdict, expected) => {
      expect(defaultCardRating(verdict)).toBe(expected);
      for (const value of [-1, 6, 3.5, NaN, '5', null]) {
        expect(defaultCardRating(verdict, value as StarRating)).toBe(expected);
      }
      for (const rating of ratings) {
        expect(defaultCardRating(verdict, rating)).toBe(rating);
      }
    });

  it('gives every rating its own single-line caption', () => {
    expect(ratings.map(getChorusCaption)).toEqual([
      'All 5 asleep — wake a star', '1 star awake', '2 stars kicking',
      '3 stars in rhythm', '4 stars cheering', 'Full 5-star chorus!',
    ]);
  });
});

describe('seedFromItemId', () => {
  it.each([['', 0x811c9dc5], ['a', 0xe40c292c], ['hello', 0x4f9f2cab], ['foobar', 0xbf9cf968]] as const)(
    'maps the unsigned FNV-1a hash of "%s" into the tactile seed range', (id, hash) => {
      expect(seedFromItemId(id)).toBe(1 + hash % 2147483646);
    });

  it('returns repeatable positive integers for empty, Unicode and long IDs', () => {
    for (const id of ['', '★', '📎', 'card-1', 'card-2', 'x'.repeat(4096)]) {
      const seed = seedFromItemId(id);
      expect(seedFromItemId(id)).toBe(seed);
      expect(Number.isSafeInteger(seed)).toBe(true);
      expect(seed).toBeGreaterThanOrEqual(1);
      expect(seed).toBeLessThanOrEqual(2147483646);
    }
  });
});

describe('buildCardPaperGeometry', () => {
  it.each(['source', 'ai', 'cuts'] as const)('draws closed, finite %s paths with the same tactile seed', kind => {
    const card = buildCardPaperGeometry('post', kind, 320.5, 128);
    expect(buildCardPaperGeometry('post', kind, 320.5, 128)).toEqual(card);
    expect(card.tornPath).toBe(buildTornEdgePath(320.5, 128, card.seed));
    expect(card.wobblyPath).toBe(buildWobblyFramePath(320.5, 128, 12, card.seed));
    for (const path of [card.tornPath, card.wobblyPath]) {
      expect(path).toMatch(/^M .+ Z$/);
      const coordinates = path.split(' ').filter(token => !['M', 'L', 'C', 'Z'].includes(token));
      expect(coordinates.length).toBeGreaterThan(6);
      expect(coordinates.map(Number).every(Number.isFinite)).toBe(true);
    }
  });

  it('varies the marks by item and card kind while keeping both tilts stable through resizing', () => {
    const { seed, tornPath, wobblyPath, stickerTiltDeg, tabTiltDeg } = buildCardPaperGeometry('post', 'source');
    for (const other of [
      buildCardPaperGeometry('pin', 'source'), buildCardPaperGeometry('post', 'ai'), buildCardPaperGeometry('post', 'cuts'),
    ]) {
      expect(other.seed).not.toBe(seed);
      expect(other.tornPath).not.toBe(tornPath);
      expect(other.wobblyPath).not.toBe(wobblyPath);
    }
    const resized = buildCardPaperGeometry('post', 'source', 150, 200);
    expect(resized).toMatchObject({ seed, stickerTiltDeg, tabTiltDeg });
    expect(resized.tornPath).not.toBe(tornPath);
    expect(resized.wobblyPath).not.toBe(wobblyPath);
  });

  it('uses the deck size for missing or invalid dimensions, preserving each usable dimension', () => {
    const defaults = buildCardPaperGeometry('', 'ai');
    expect(defaults).toEqual(buildCardPaperGeometry('', 'ai', 780, 590));
    for (const value of [0, -1, NaN, Infinity, Number.MAX_VALUE]) {
      expect(buildCardPaperGeometry('', 'ai', value, 90)).toEqual(buildCardPaperGeometry('', 'ai', 780, 90));
      expect(buildCardPaperGeometry('', 'ai', 80, value)).toEqual(buildCardPaperGeometry('', 'ai', 80, 590));
    }
  });

  it('keeps both tilts within the paper limits without ambient randomness', () => {
    const random = vi.spyOn(Math, 'random');
    try {
      const cards = Array.from({ length: 128 }, (_, i) => buildCardPaperGeometry('card-' + i, 'cuts', 48, 32));
      expect(random).not.toHaveBeenCalled();
      for (const { stickerTiltDeg, tabTiltDeg } of cards) {
        expect(Math.abs(stickerTiltDeg)).toBeLessThanOrEqual(3.2);
        expect(Math.abs(tabTiltDeg)).toBeLessThanOrEqual(1.8);
      }
      for (const key of ['stickerTiltDeg', 'tabTiltDeg'] as const) {
        expect(cards.some(card => card[key] < 0)).toBe(true);
        expect(cards.some(card => card[key] > 0)).toBe(true);
      }
    } finally {
      random.mockRestore();
    }
  });
});
