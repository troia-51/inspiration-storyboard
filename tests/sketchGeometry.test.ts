import { describe, expect, it, vi } from 'vitest';
import { buildPublicSnapshot } from '../src/core/publishFilter';
import { smoothStrokeSvgPath } from '../src/core/rubberHoseBridge';
import {
  buildEraserTrailPath, buildSketchPath, constrainShapeEndpoint, CURATED_SKETCH_INKS, deriveStrokeSeed,
  getNormalizedShapeBounds, getRoundedRectRadius, resizeShapePoints, SeededRandom, segmentToSegmentDistance,
  strokeIntersectsEraserSegment as hit,
} from '../src/core/sketchGeometry';
import type { EraserTrailSample } from '../src/core/sketchGeometry';
import { addStroke, createBoard, deleteStrokes, restoreStrokes } from '../src/core/store';
import { isRedlineStroke, validateBoardDocument } from '../src/core/types';
import type { BoardDocument, RedlineStroke, SketchKind } from '../src/core/types';
import {
  INITIAL_INTERACTION_STATE as initial, isEditOnlyTool, reconcileInteractionState, resolveCanvasShortcut,
  workspaceInteractionReducer as reduce,
} from '../src/core/workspaceOverlay';

const shapes = ['rect', 'ellipse', 'arrow'] as const;

function stroke(id: string, fields: Partial<RedlineStroke> = {}): RedlineStroke {
  return { id, points: [[0, 0], [180, 100]], ...fields };
}

describe('sketch inks and randomness', () => {
  it('offers the four curated solid inks', () => {
    expect(CURATED_SKETCH_INKS).toStrictEqual([
      { id: 'crimson', label: 'Crimson Red', hex: '#b8255f' },
      { id: 'navy', label: 'Blueprint Navy', hex: '#26246e' },
      { id: 'charcoal', label: 'Charcoal Ink', hex: '#252323' },
      { id: 'terracotta', label: 'Terracotta', hex: '#c85a32' },
    ]);
    for (const { hex } of CURATED_SKETCH_INKS) expect(isRedlineStroke(stroke('ink', { color: hex }))).toBe(true);
  });

  it('derives repeatable, valid seeds from IDs and keeps generator state local', () => {
    for (const id of ['a', 'stroke-1', 'stroke-2', 'X'.repeat(128)]) {
      const seed = deriveStrokeSeed(id);
      expect(deriveStrokeSeed(id)).toBe(seed);
      expect(isRedlineStroke(stroke(id, { seed }))).toBe(true);
    }
    expect(deriveStrokeSeed('stroke-1')).not.toBe(deriveStrokeSeed('stroke-2'));
    const first = SeededRandom(1), second = SeededRandom(1);
    expect([first(), first(), first()].map(n => n * 0x80000000)).toEqual([48271, 182605793, 1291342511]);
    expect(second()).toBe(48271 / 0x80000000);
  });
});

describe('shape constraints', () => {
  it.each(shapes)('rounds unconstrained %s coordinates without changing the input', kind => {
    const current = [-3.6, 12.25] as const;
    expect(constrainShapeEndpoint(kind, [0, 0], current, false)).toEqual([-4, 12]);
    expect(current).toEqual([-3.6, 12.25]);
    expect(constrainShapeEndpoint(kind, current, current, true)).toEqual(current);
  });

  it.each(['rect', 'ellipse'] as const)('uses the larger extent in every quadrant for %s', kind => {
    const start = [5, 10] as const;
    expect(constrainShapeEndpoint(kind, start, [9, 17], true)).toEqual([12, 17]);
    expect(constrainShapeEndpoint(kind, start, [-5, 12], true)).toEqual([-5, 20]);
    expect(constrainShapeEndpoint(kind, start, [6, 7], true)).toEqual([8, 7]);
    expect(constrainShapeEndpoint(kind, start, [-1, 8], true)).toEqual([-1, 4]);
    expect(constrainShapeEndpoint(kind, start, [5, 7], true)).toEqual([8, 7]);
  });

  it.each([[7, 0], [8, 15], [-53, -60], [97, 90], [143, 150], [-132, -135]])(
    'snaps %d° to %d° around the start without changing length', (degrees, snapped) => {
      const angle = degrees * Math.PI / 180;
      const [x, y] = constrainShapeEndpoint('arrow', [7, -4],
        [7 + 31 * Math.cos(angle), -4 + 31 * Math.sin(angle)], true);
      expect(Math.atan2(y + 4, x - 7) * 180 / Math.PI).toBeCloseTo(snapped, 9);
      expect(Math.hypot(x - 7, y + 4)).toBeCloseTo(31, 9);
    });

  it('keeps axis-aligned arrow coordinates exact after snapping', () => {
    expect(constrainShapeEndpoint('arrow', [0, 0], [1, 20], true)[0]).toBe(0);
    expect(constrainShapeEndpoint('arrow', [0, 0], [-20, 1], true)[1]).toBe(0);
  });
});

describe('normalized shape bounds', () => {
  it('normalizes each axis independently using only the first and last points', () => {
    for (const points of [
      [[-1.5, 3], [20, 15]], [[20, 15], [-1.5, 3]],
      [[20, 3], [-1.5, 15]], [[-1.5, 15], [500, -400], [20, 3]],
    ] as const) {
      const before = structuredClone(points);
      expect(getNormalizedShapeBounds(points)).toEqual({
        minX: -1.5, minY: 3, maxX: 20, maxY: 15, width: 21.5, height: 12,
      });
      expect(points).toEqual(before);
    }
  });

  it('keeps zero extents but rejects incomplete, non-finite or overflowing bounds', () => {
    expect(getNormalizedShapeBounds([[4, 9], [4, 9]])).toEqual({
      minX: 4, minY: 9, maxX: 4, maxY: 9, width: 0, height: 0,
    });
    const max = Number.MAX_VALUE;
    for (const points of [
      [], [[0, 0]], [[NaN, 0], [1, 2]], [[0, 0], [1, Infinity]],
      [[max, 0], [-max, 2]], [[0, -max], [1, max]],
    ] as const) {
      expect(getNormalizedShapeBounds(points)).toBeNull();
    }
  });
});

describe('shape resizing', () => {
  const box = [[20, 30], [140, 90]] as const;
  const reversed = [box[1], box[0]] as const;

  it.each([
    ['nw', [5, 10], [[5, 10], [140, 90]]],
    ['n', [200, 10], [[20, 10], [140, 90]]],
    ['ne', [170, 10], [[20, 10], [170, 90]]],
    ['e', [170, -50], [[20, 30], [170, 90]]],
    ['se', [170, 105], [[20, 30], [170, 105]]],
    ['s', [-50, 105], [[20, 30], [140, 105]]],
    ['sw', [5, 105], [[5, 30], [140, 105]]],
    ['w', [5, 150], [[5, 30], [140, 90]]],
  ] as const)('moves only the %s sides for either point order without mutating inputs', (handle, target, expected) => {
    for (const original of [box, reversed]) {
      const points = structuredClone(original), pointer = structuredClone(target);
      expect(resizeShapePoints(points, handle, pointer)).toEqual(expected);
      if (handle.length === 1) {
        expect(resizeShapePoints(points, handle, pointer, { shiftKey: true })).toEqual(expected);
      }
      expect(points).toEqual(original);
      expect(pointer).toEqual(target);
    }
  });

  it.each([
    ['n', [0, 120], [[20, 90], [140, 120]]],
    ['e', [-10, 0], [[-10, 30], [20, 90]]],
    ['s', [0, 10], [[20, 10], [140, 30]]],
    ['w', [160, 0], [[140, 30], [160, 90]]],
  ] as const)('flips the %s edge past its fixed opposite even with Shift', (handle, target, expected) => {
    for (const shiftKey of [false, true]) {
      expect(resizeShapePoints(reversed, handle, target, { shiftKey })).toEqual(expected);
    }
  });

  it('tracks the pointer on both sides of the minimum width and back without moving the anchor', () => {
    for (const [x, left, right] of [
      [29, 20, 29], [21, 20, 28], [20, 20, 28], [19, 12, 20], [11, 11, 20], [-10, -10, 20], [35, 20, 35],
    ]) {
      expect(resizeShapePoints(box, 'e', [x, 200])).toEqual([[left, 30], [right, 90]]);
    }
  });

  it('flips a corner horizontally, along both axes, vertically and back in one drag', () => {
    for (const [target, expected] of [
      [[-10, 80], [[-10, 30], [20, 80]]],
      [[-15, 10], [[-15, 10], [20, 30]]],
      [[50, 5], [[20, 5], [50, 30]]],
      [[60, 55], [[20, 30], [60, 55]]],
    ] as const) {
      expect(resizeShapePoints(box, 'se', target)).toEqual(expected);
    }
  });

  it.each([
    ['nw', 140, 90, -1, -1], ['ne', 20, 90, 1, -1],
    ['se', 20, 30, 1, 1], ['sw', 140, 30, -1, 1],
  ] as const)('locks the 2:1 aspect ratio at %s through flips and minimum sizes', (handle, x, y, sx, sy) => {
    // Distances are measured outward from the fixed corner. Negative values cross that axis.
    function check(dx: number, dy: number, width: number, height: number, minSize?: number) {
      const target = [x + sx * dx, y + sy * dy] as const;
      const farX = x + sx * width, farY = y + sy * height;
      expect(resizeShapePoints(reversed, handle, target, { shiftKey: true, minSize })).toEqual([
        [Math.min(x, farX), Math.min(y, farY)], [Math.max(x, farX), Math.max(y, farY)],
      ]);
    }
    check(160, 10, 160, 80);
    check(10, 70, 140, 70);
    check(-80, 5, -80, 40);
    check(5, -50, 100, -50);
    check(-10, -20, -40, -20);
    check(0, 0, 16, 8);
    check(-1, -1, -24, -12, 12);
  });

  it('protects the shorter side of a tall shape and uses a square for a collapsed shape with Shift', () => {
    expect(resizeShapePoints([[0, 0], [40, 120]], 'se', [2, 1], { shiftKey: true })).toEqual([[0, 0], [8, 24]]);
    expect(resizeShapePoints([[0, 0], [0, 120]], 'se', [10, 20], { shiftKey: true })).toEqual([[0, 0], [20, 20]]);
  });

  it('clamps both moved dimensions to whole pixels, including fractional or invalid limits', () => {
    expect(resizeShapePoints(box, 'nw', [139, 89])).toEqual([[132, 82], [140, 90]]);
    expect(resizeShapePoints(box, 'sw', [141, 31], { minSize: 12.5 })).toEqual([[140, 30], [153, 43]]);
    expect(resizeShapePoints(box, 's', [10, 30], { minSize: 0 })).toEqual([[20, 30], [140, 31]]);
    for (const minSize of [Infinity, NaN]) {
      expect(resizeShapePoints(box, 'ne', [21, 89], { minSize })).toEqual([[20, 82], [28, 90]]);
    }
  });

  it('rounds moved, fixed, untouched and fallback coordinates near zero without returning -0', () => {
    const nearZero = [[-0.2, -0.2], [140, 90]] as const;
    for (const resized of [
      resizeShapePoints(box, 'nw', nearZero[0]),
      resizeShapePoints(nearZero, 'e', nearZero[1]),
      resizeShapePoints(nearZero, 's', nearZero[1]),
      resizeShapePoints(nearZero, 'nw', [NaN, 0]),
    ]) {
      for (const coord of resized.flat()) expect(Object.is(coord, -0)).toBe(false);
      expect(resized).toEqual([[0, 0], [140, 90]]);
    }
  });

  it('returns safe normalized points for invalid inputs or overflowing extents', () => {
    for (const target of [[NaN, 10], [80, -Infinity], [Infinity, 20]] as const) {
      expect(resizeShapePoints(reversed, 'nw', target)).toEqual(box);
    }
    expect(resizeShapePoints([[140, 90], [NaN, -Infinity]], 'se', [80, 10])).toEqual([[0, 0], [140, 90]]);
    const max = Number.MAX_VALUE;
    expect(resizeShapePoints([[max, 30], [-max, 90]], 's', [0, 150])).toEqual([[-max, 30], [max, 90]]);
    const wide = [[0, 0], [1e308, 1]] as const;
    expect(resizeShapePoints(wide, 'se', [1, 10], { shiftKey: true })).toEqual(wide);
  });

  it('preserves a representable minimum at coordinates where adding eight rounds back to the anchor', () => {
    const large = 1e20;
    const [start, end] = resizeShapePoints([[large, large], [large + 1e6, large + 1e6]], 'se', [large, large]);
    expect(start).toEqual([large, large]);
    expect(end.every(Number.isFinite)).toBe(true);
    expect(end[0] - start[0]).toBeGreaterThanOrEqual(8);
    expect(end[1] - start[1]).toBeGreaterThanOrEqual(8);
  });
});

describe('rounded rectangle radius', () => {
  it('takes a quarter of the shorter side up to 32px', () => {
    expect(getRoundedRectRadius(2, 2)).toBe(0.5);
    expect(getRoundedRectRadius(200, 80)).toBe(20);
    expect(getRoundedRectRadius(45, 120)).toBe(11.25);
    expect(getRoundedRectRadius(128, 128)).toBe(32);
    expect(getRoundedRectRadius(800, 600)).toBe(32);
  });

  it('returns zero if either dimension is invalid', () => {
    for (const invalid of [0, -1, NaN, Infinity, -Infinity]) {
      expect(getRoundedRectRadius(80, invalid)).toBe(0);
      expect(getRoundedRectRadius(invalid, 80)).toBe(0);
    }
  });
});

describe('sketch SVG paths', () => {
  it('delegates both legacy and explicit freehand paths without changing any coordinates', () => {
    const points: RedlineStroke['points'] = [[-1.82, 1], [9, 10.67], [5.6, 0], [18, -23]];
    for (const samples of [[], points.slice(0, 1), points.slice(0, 2), points]) {
      const expected = smoothStrokeSvgPath(samples);
      expect(buildSketchPath({ id: 'old', points: samples })).toBe(expected);
      expect(buildSketchPath({ id: 'new', points: samples, kind: 'freehand', seed: 42 })).toBe(expected);
    }
  });

  it.each(shapes)('renders %s deterministically with an explicit seed or an ID fallback', kind => {
    const input = stroke('shape', { kind, points: [[-10.78, 2.36], [227.53, 159.77]] });
    const original = structuredClone(input);
    const random = vi.spyOn(Math, 'random');
    try {
      const path = buildSketchPath(input);
      expect(path).toMatch(/^M .* C /);
      expect(path).not.toMatch(/NaN|Infinity|\.\d{2}/);
      expect(buildSketchPath(input)).toBe(path);
      expect(buildSketchPath({ ...input, id: 'other' })).not.toBe(path);
      expect(buildSketchPath({ ...input, id: 'other', seed: deriveStrokeSeed(input.id) })).toBe(path);
      expect(buildSketchPath({ ...input, seed: 17 })).not.toBe(buildSketchPath({ ...input, seed: 18 }));
      expect(random).not.toHaveBeenCalled();
      expect(input).toStrictEqual(original);
    } finally {
      random.mockRestore();
    }
  });

  it.each(shapes)('handles incomplete, collapsed and extreme %s shapes', kind => {
    const cases: RedlineStroke['points'][] = [
      [], [[4, 5]], [[0, 0], [0, 0]], [[2, 1], [2, -8]], [[7, 0], [1, 0]], [[0, 0], [0.01, 0.01]],
      [[0, 0], [Number.MAX_VALUE, 50]], [[1e308, 10], [1e308, 100]], [[0, 0], [Number.MIN_VALUE, 0]],
    ];
    for (const points of cases) {
      const path = buildSketchPath({ id: 'small', points, kind });
      expect(path).not.toMatch(/NaN|Infinity|undefined/);
      if (points.length < 2 || points[0][0] === points[1][0] && points[0][1] === points[1][1]) expect(path).toBe('');
    }
  });

  it('draws two distinct, continuous closed passes through the inset edges and rounded corners', () => {
    const box = stroke('box', { kind: 'rect', seed: 42, points: [[160, 100], [0, 0]] });
    const path = buildSketchPath(box);
    expect(buildSketchPath(structuredClone(box))).toBe(path);
    expect(buildSketchPath({ ...box, seed: 43 })).not.toBe(path);
    expect(path.match(/M /g)).toHaveLength(2);
    expect(path.match(/C /g)).toHaveLength(16);
    expect(path.match(/Z/g)).toHaveLength(2);
    const passes = path.split('M ').slice(1);
    expect(passes[0].trim()).not.toBe(passes[1].trim());
    const joins = [[25, 0], [135, 0], [160, 25], [160, 75], [135, 100], [25, 100], [0, 75], [0, 25]];
    for (const pass of passes) {
      const parts = pass.trim().split(' C ');
      expect(parts).toHaveLength(9);
      expect(parts.at(-1)?.endsWith(' ' + parts[0] + ' Z')).toBe(true);
      for (const [i, [x, y]] of joins.entries()) {
        const [px, py] = parts[i].split(' ').slice(-2).map(Number);
        expect(Math.abs(px - x)).toBeLessThan(2);
        expect(Math.abs(py - y)).toBeLessThan(2);
      }
    }
  });

  it('keeps every control point and endpoint close to a 2×2 rectangle', () => {
    for (const seed of [1, 42, 2147483646]) {
      const path = buildSketchPath({ id: 'tiny', seed, points: [[2, 2], [0, 0]], kind: 'rect' });
      const coordinates = path.split(' ').filter(token => !['M', 'C', 'Z'].includes(token)).map(Number);
      expect(coordinates).toHaveLength(2 * (2 + 8 * 6));
      expect(Math.min(...coordinates)).toBeGreaterThanOrEqual(-0.4);
      expect(Math.max(...coordinates)).toBeLessThanOrEqual(2.4);
    }
  });

  it('keeps extreme rectangle coordinates out of invalid SVG commands', () => {
    const max = Number.MAX_VALUE;
    const cases: RedlineStroke['points'][] = [
      [[-max, 0], [max, 10]], [[0, 0], [1e307, 1e307]], [[0, 0], [NaN, 80]], [[0, -Infinity], [40, 80]],
    ];
    for (const points of cases) {
      expect(buildSketchPath({ id: 'extreme', kind: 'rect', points })).not.toMatch(/NaN|Infinity/);
    }
  });

  it('adapts ellipse sampling to perimeter and overlaps the seam on the first pass only', () => {
    function passes(size: number) {
      const path = buildSketchPath({ id: 'ring', kind: 'ellipse', points: [[0, 0], [size, size]] });
      const parts = path.split('M ').slice(1);
      expect(parts).toHaveLength(2);
      const [first, second] = parts.map(part => part.trim().split(' C '));
      expect(first.length).toBeGreaterThan(second.length);
      expect(first.at(-1)?.endsWith(first[0])).toBe(false);
      expect(second.at(-1)?.endsWith(second[0])).toBe(true);
      return second.length;
    }
    expect(passes(600)).toBeGreaterThan(passes(30));
  });

  it.each([20, 100, 500])('draws a double shaft and one open, length-limited V at length %d', length => {
    const path = buildSketchPath({ id: 'pointer', kind: 'arrow', points: [[0, 0], [length, 0]] });
    expect(path.match(/C /g)).toHaveLength(2);
    expect(path.match(/L /g)).toHaveLength(2);
    expect(path).not.toContain('Z');
    const [left, tip, right] = path.split('M ').at(-1)!.split(' L ').map(pair => pair.split(' ').map(Number));
    expect(tip).toEqual([length, 0]);
    for (const [x, y] of [left, right]) {
      expect(x).toBeLessThan(length);
      expect(Math.abs(Math.hypot(x - length, y) - Math.min(22, 0.45 * length))).toBeLessThan(0.08);
    }
    const spread = Math.atan2(left[1], length - left[0]) - Math.atan2(right[1], length - right[0]);
    expect(spread * 90 / Math.PI).toBeCloseTo(30 - 10 * Math.min(1, length / 200), 0);
  });
});

describe('segment distance', () => {
  const cases: [string, ...Parameters<typeof segmentToSegmentDistance>, number][] = [
    ['interior crossing', [-4, -4], [4, 4], [-5, 5], [5, -5], 0],
    ['touching endpoints', [0, 0], [6, 3], [6, 3], [6, 1], 0],
    ['collinear overlap', [-8, -8], [12, 12], [1, 1], [3, 3], 0],
    ['collinear gap', [-8, 0], [-1, 0], [2, 0], [6, 0], 3],
    ['parallel', [0, 0], [9, 0], [1, 4], [12, 4], 4],
    ['nearest endpoints', [0, 0], [0, 1], [3, 5], [8, 8], 5],
    ['disjoint with crossing extensions', [0, 0], [2, 0], [4, -2], [4, 4], 2],
    ['projected point', [-2, -2], [3, 3], [0, 2], [0, 2], Math.SQRT2],
    ['point on segment', [0, 0], [5, 0], [2, 0], [2, 0], 0],
    ['two points', [1, 2], [1, 2], [4, 6], [4, 6], 5],
    ['coincident points', [1, 2], [1, 2], [1, 2], [1, 2], 0],
  ];
  it.each(cases)('is symmetric for %s', (_, a, b, c, d, distance) => {
    expect(segmentToSegmentDistance(a, b, c, d)).toBeCloseTo(distance, 10);
    expect(segmentToSegmentDistance(d, c, a, b)).toBeCloseTo(distance, 10);
    expect(segmentToSegmentDistance(b, a, c, d)).toBeCloseTo(distance, 10);
  });
});

describe('swept eraser', () => {
  it('covers the whole drag including intermediate freehand vertices outside the endpoint bounds', () => {
    const points: RedlineStroke['points'] = [[0, 0], [50, 120], [100, 120], [150, 0]];
    for (const line of [{ points }, { points, kind: 'freehand' as const, width: 0.2 }]) {
      expect(hit(line, [75, 50], [75, 200])).toBe(true);
      expect(hit(line, [75, 0], [75, 50])).toBe(false);
      expect(hit(line, [-500, 80], [500, 80])).toBe(true);
      expect(hit(line, [1000, 80], [1100, 80])).toBe(false);
    }
  });

  it('handles clicks, empty strokes, repeated samples and point strokes', () => {
    expect(hit({ points: [] }, [0, 0], [0, 0])).toBe(false);
    expect(hit({ points: [[4, 8]] }, [-45, 8], [55, 8])).toBe(true);
    for (const kind of ['freehand', ...shapes] as const) {
      const point = stroke('dot', { kind, points: [[4, 8], [4, 8]] });
      expect(hit(point, [4, 8], [4, 8])).toBe(true);
      expect(hit(point, [15, 8], [15, 8])).toBe(false);
    }
  });

  it('includes the exact width and zoom tolerance, with a zoom floor', () => {
    const points: RedlineStroke['points'] = [[0, 0], [200, 0]];
    const click = (y: number, zoom?: number, width?: number) => hit({ points, width }, [80, y], [80, y], zoom);
    expect(click(10)).toBe(true);
    expect(click(10.01)).toBe(false);
    expect(click(6.3, 4)).toBe(true);
    expect(click(6.31, 4)).toBe(false);
    expect(click(25, 2, 40)).toBe(true);
    expect(click(25.1, 2, 40)).toBe(false);
    expect(click(20, 0.5)).toBe(true);
    expect(click(40, 0.01)).toBe(true);
    expect(click(41, 0)).toBe(false);
  });

  it.each(['rect', 'ellipse'] as const)('erases the hollow %s only at its perimeter in either drag direction', kind => {
    const shape = stroke('outline', { kind, points: [[200, 120], [0, 0]] });
    expect(hit(shape, [100, 60], [100, 60])).toBe(false);
    expect(hit(shape, [70, 60], [130, 60])).toBe(false);
    expect(hit(shape, [-200, 60], [400, 60])).toBe(true);
    expect(hit(shape, [100, 200], [100, -200])).toBe(true);
    for (const p of [[100, 0], [200, 60], [100, 120], [0, 60]] as const) expect(hit(shape, p, p)).toBe(true);
    expect(hit(shape, [0, 0], [0, 0])).toBe(false);
    expect(hit(shape, [171, 102], [171, 102])).toBe(kind === 'ellipse');
  });

  it('hits each rounded arc but leaves the empty square corners alone outside the eraser tolerance', () => {
    const shape = stroke('rounded', { kind: 'rect', points: [[0, 0], [200, 120]] });
    // The 45° point is more than 6.3px from both sides of a sharp box at 2× zoom.
    const inset = 30 * (1 - Math.SQRT1_2);
    for (const x of [0, 200]) {
      for (const y of [0, 120]) {
        const arc = [x === 0 ? inset : x - inset, y === 0 ? inset : y - inset] as const;
        expect(hit(shape, arc, arc, 2)).toBe(true);
        expect(hit(shape, [x, y], [x, y], 1)).toBe(false);
        expect(hit(shape, [x, y], [x, y], 0.5)).toBe(true);
      }
    }
  });

  it('detects both wings outside the shaft bounds and misses the mirrored positions at the tail', () => {
    const arrow = stroke('arrow', { kind: 'arrow', points: [[0, 0], [100, 0]] });
    expect(hit(arrow, [50, -100], [50, 100])).toBe(true);
    for (const y of [-10, 10]) {
      expect(hit(arrow, [80, y], [80, y], 2)).toBe(true);
      expect(hit(arrow, [20, y], [20, y], 2)).toBe(false);
      expect(hit({ points: arrow.points }, [80, y], [80, y], 2)).toBe(false);
    }
    expect(hit({ kind: 'arrow', points: [[0, 100], [0, 0]] }, [-10, 20], [-10, 20], 2)).toBe(true);
  });
});

describe('eraser trail', () => {
  const samples: EraserTrailSample[] = [0, 20, 40, 60].map(x => ({ x, y: 0, time: 100 }));
  const options = { decayTimeMs: 100, baseRadius: 8 };

  it('tapers both sides by index and age, closes around the head, then disappears', () => {
    const fresh = buildEraserTrailPath(samples, 100, options);
    expect(fresh).toMatch(/^M 0 3\.5 C .*60 8 Q .*60 -8 C .*0 -3\.5 Q .*0 3\.5 Z$/);
    const halfway = buildEraserTrailPath(samples, 150, options);
    expect(halfway).toMatch(/^M 0 2\.6 C .*60 6 Q .*60 -6 C .* Z$/);
    expect(buildEraserTrailPath(samples, 200, options)).toBe('');
    expect(buildEraserTrailPath(samples, 100, options)).toBe(fresh);
  });

  it('trims by time or sample count and requires two active samples', () => {
    const timed = samples.map(p => ({ ...p, time: p.x }));
    expect(buildEraserTrailPath(timed, 120, options)).toBe(buildEraserTrailPath(timed.slice(-2), 120, options));
    expect(buildEraserTrailPath(samples, 100, { decayLength: 2 })).toBe(buildEraserTrailPath(samples.slice(-2), 100));
    expect(buildEraserTrailPath(timed, 140, options)).toBe('');
    expect(buildEraserTrailPath([], 0)).toBe('');
    expect(buildEraserTrailPath(samples.slice(-1), 100)).toBe('');
    for (const opts of [{ decayLength: 1 }, { decayTimeMs: 0 }, { baseRadius: 0 }]) {
      expect(buildEraserTrailPath(samples, 100, opts)).toBe('');
    }
  });

  it('stays finite across pauses and exact direction reversals without mutating input', () => {
    const paused = [samples[0], samples[1], samples[1], samples[0]];
    const original = structuredClone(paused);
    const path = buildEraserTrailPath(paused, 100);
    expect(path).toMatch(/^M .* Z$/);
    expect(path).not.toMatch(/NaN|Infinity/);
    expect(paused).toStrictEqual(original);
    expect(buildEraserTrailPath([samples[0], samples[0]], 100)).toBe('');
    const tiny = buildEraserTrailPath([samples[0], { ...samples[1], x: Number.MIN_VALUE }], 100);
    expect(tiny).not.toMatch(/NaN|Infinity/);
  });
});

function board(): BoardDocument {
  return {
    ...createBoard({ slug: 'demo', title: 'Demo', updatedAt: '2026-12-01', published: true }),
    items: [{
      id: 'card', title: 'Card', sourceKind: 'other', tags: [], createdAt: '2026-12-01',
      x: 0, y: 0, width: 250, verdict: 'none',
    }],
    aiNotes: [{
      id: 'ai', x: 5, y: 3, width: 200,
      breakdown: { sourceKind: 'other', keyTakeaway: 'A', tradeoff: 'B', whenToUse: 'C' },
    }],
    judgmentNotes: [{ id: 'note', text: 'Try it', x: 10, y: 20, width: 50 }],
    connections: [{ id: 'edge', fromId: 'card', toId: 'note' }],
  };
}

describe('stroke metadata and batch edits', () => {
  it('keeps valid kinds, seed bounds and legacy object shapes on add', () => {
    const original = board();
    const kinds: SketchKind[] = ['freehand', ...shapes];
    for (const kind of kinds) {
      for (const seed of [1, 2147483646]) {
        const input = stroke('s', { kind, seed, color: '#26246e', width: 40 });
        expect(isRedlineStroke(input)).toBe(true);
        const next = addStroke(original, input);
        expect(next.strokes).toStrictEqual([input]);
        expect(next.strokes?.[0].points[0]).not.toBe(input.points[0]);
        expect(validateBoardDocument(next)).toBe(true);
      }
    }
    const legacy = stroke('legacy');
    const generated = stroke(expect.stringMatching(/^stroke-[\w-]+$/));
    expect(addStroke(original, { points: legacy.points }).strokes).toStrictEqual([generated]);
    expect(addStroke(original, { ...legacy, kind: undefined, seed: undefined }).strokes).toStrictEqual([legacy]);
    expect(addStroke(original, { points: legacy.points, kind: 'rect' }).strokes)
      .toStrictEqual([{ ...generated, kind: 'rect' }]);
    expect(addStroke(original, { points: legacy.points, seed: 42 }).strokes)
      .toStrictEqual([{ ...generated, seed: 42 }]);
  });

  it('rejects malformed kinds and seeds on read, add and restore', () => {
    const original = board();
    const invalid = [
      ...['pen', 'circle', 'RECT', '', 1, null, ['arrow']].map(kind => ({ kind })),
      ...[null, -1, 0, 0.1, NaN, Infinity, '1', 2147483647, Number.MAX_SAFE_INTEGER + 1].map(seed => ({ seed })),
    ];
    for (const fields of invalid) {
      const bad = Object.assign(stroke('bad'), fields);
      expect(isRedlineStroke(bad)).toBe(false);
      expect(validateBoardDocument({ ...original, strokes: [bad] })).toBe(false);
      expect(addStroke(original, bad)).toBe(original);
      expect(restoreStrokes(original, [bad])).toBe(original);
    }
  });

  it('deletes a batch with a set or array and returns the original board for every no-op', () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(id => stroke(id));
    const original = { ...board(), strokes: [a, b, c, d] };
    const ids = ['b', 'missing', 'd', 'b'] as const;
    for (const batch of [ids, new Set(ids)]) {
      const next = deleteStrokes(original, batch);
      expect(next.strokes).toStrictEqual([a, c]);
      expect(next.strokes?.[1]).toBe(c);
      expect(next.connections).toBe(original.connections);
      expect(original.strokes).toStrictEqual([a, b, c, d]);
      expect(deleteStrokes(next, batch)).toBe(next);
      expect(deleteStrokes(next, ['a', 'c']).strokes).toEqual([]);
    }
    for (const unchanged of [board(), { ...board(), strokes: [] }, original]) {
      expect(deleteStrokes(unchanged, ['unknown'])).toBe(unchanged);
      expect(deleteStrokes(unchanged, new Set())).toBe(unchanged);
      expect(restoreStrokes(unchanged, [])).toBe(unchanged);
    }
  });

  it('restores a batch in input order with independent point arrays and unchanged metadata', () => {
    const batch = [stroke('a', { kind: 'rect', seed: 10, color: '#252323' }), stroke('b', { width: 3 })];
    const original = { ...board(), strokes: structuredClone(batch) };
    const erased = deleteStrokes(original, ['a', 'b']);
    const restored = restoreStrokes(erased, batch);
    expect(restoreStrokes(board(), batch)).toStrictEqual(original);
    expect(restored).toStrictEqual(original);
    expect(restoreStrokes(restored, batch)).toBe(restored);
    expect(restored.items).toBe(erased.items);
    batch[0].points[0][0] = 111;
    batch[1].points.push([22, 33]);
    expect(restored.strokes).toStrictEqual(original.strokes);
    expect(erased.strokes).toEqual([]);
  });

  it('skips invalid entries and all drawable ID collisions, including duplicates in the same batch', () => {
    const existing = stroke('already');
    const original = { ...board(), strokes: [existing] };
    const blocked = ['card', 'note', 'ai', 'edge', 'already'].map(id => stroke(id));
    const bad = stroke('new', { points: [[1, 2]] });
    expect(restoreStrokes(original, [...blocked, bad])).toBe(original);
    const valid = stroke('new', { kind: 'arrow', seed: 14 });
    const next = restoreStrokes(original, [bad, valid, ...blocked, stroke('new'), stroke('last')]);
    expect(next.strokes).toStrictEqual([existing, valid, stroke('last')]);
    expect(next.strokes?.[0]).toBe(existing);
    expect(validateBoardDocument(next)).toBe(true);
  });

  it('publishes only defined stroke fields and clean point tuples', () => {
    const site = { title: 'Site', subtitle: '', author: 'A', handle: 'a', bio: '' };
    const expected = [
      stroke('legacy'), stroke('kind', { kind: 'ellipse' }), stroke('seed', { seed: 52 }),
      stroke('both', { kind: 'arrow', seed: 99, color: 'navy', width: 3 }),
    ];
    const strokes = structuredClone(expected);
    Object.assign(strokes[0], { kind: undefined, seed: undefined });
    Object.assign(strokes[3], { privateNote: 'secret' });
    Object.assign(strokes[3].points[0], { pressure: 0.7 });
    const result = buildPublicSnapshot(site, [{ ...board(), strokes }]).snapshot.boards[0];
    expect(result.strokes).toStrictEqual(expected);
    expect(result.strokes?.[3].points[0]).not.toBe(strokes[3].points[0]);
    expect(validateBoardDocument(result)).toBe(true);
  });
});

describe('sketch shortcuts', () => {
  const canvas = { editable: true, isEditingText: false, overlayKind: 'none' } as const;
  it.each([['o', 'ellipse'], ['r', 'rect'], ['l', 'arrow'], ['e', 'erase']] as const)(
    'toggles %s only for editors and resets the tool on loss of edit access', (key, tool) => {
      const action = { type: 'TOGGLE_TOOL', tool, editable: true } as const;
      expect(isEditOnlyTool(tool)).toBe(true);
      for (const letter of [key, key.toUpperCase()]) {
        expect(resolveCanvasShortcut({ key: letter }, canvas)).toStrictEqual({ kind: 'action', action });
      }
      for (const modifier of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey']) {
        expect(resolveCanvasShortcut({ key, [modifier]: true }, canvas)).toBeNull();
      }
      expect(resolveCanvasShortcut({ key }, { ...canvas, editable: false })).toBeNull();
      expect(resolveCanvasShortcut({ key }, { ...canvas, isEditingText: true })).toBeNull();
      expect(reduce(initial, { ...action, editable: false })).toBe(initial);
      const active = reduce(initial, action);
      expect(active.tool).toBe(tool);
      expect(reduce(active, action)).toEqual(initial);
      expect(reconcileInteractionState(active, [], false)).toEqual(initial);
    });

  it('respects the Shift rules for editing shortcuts', () => {
    for (const key of 'pki') {
      expect(resolveCanvasShortcut({ key, shiftKey: true }, canvas)).toStrictEqual(resolveCanvasShortcut({ key }, canvas));
    }
    expect(resolveCanvasShortcut({ key: 'a', shiftKey: true }, canvas)).toStrictEqual({
      kind: 'action', action: { type: 'TOGGLE_TOOL', tool: 'connect-dashed', editable: true },
    });
    for (const key of 'orletn') {
      expect(resolveCanvasShortcut({ key, shiftKey: true }, canvas), key).toBeNull();
    }
  });
});
