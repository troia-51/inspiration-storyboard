import type { DeckCardId } from './indexDeck.ts';
import { buildTornEdgePath, buildWobblyFramePath } from './tactileEngine.ts';
import { isStarRating, type StarRating, type Verdict } from './types.ts';

export function clampStarRating(value: unknown): StarRating {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(5, Math.round(value))) as StarRating;
}

export function defaultCardRating(verdict: Verdict, stored?: StarRating): StarRating {
  if (stored !== undefined && isStarRating(stored)) return stored;
  if (verdict === 'keep') return 4;
  if (verdict === 'reject') return 1;
  return 3;
}

const CHORUS_CAPTIONS = [
  'All 5 asleep — wake a star',
  '1 star awake',
  '2 stars kicking',
  '3 stars in rhythm',
  '4 stars cheering',
  'Full 5-star chorus!',
] as const;

export function getChorusCaption(rating: StarRating): string {
  return CHORUS_CAPTIONS[rating];
}

/** Map unsigned FNV-1a to the seed range used by the tactile engine. */
export function seedFromItemId(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193);
  return 1 + (hash >>> 0) % 2147483646;
}

function paperDimension(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && value > 0 && value <= Number.MAX_SAFE_INTEGER ? value : fallback;
}

export function buildCardPaperGeometry(itemId: string, cardKind: DeckCardId, width?: number, height?: number) {
  const seed = seedFromItemId(`${itemId}:${cardKind}`);
  const w = paperDimension(width, 780);
  const h = paperDimension(height, 590);

  // Separate tenths-of-a-degree steps keep the two tilts stable through resizes.
  return {
    seed,
    tornPath: buildTornEdgePath(w, h, seed),
    wobblyPath: buildWobblyFramePath(w, h, 12, seed),
    stickerTiltDeg: (seed % 65 - 32) / 10,
    tabTiltDeg: (Math.floor(seed / 65) % 37 - 18) / 10,
  };
}
