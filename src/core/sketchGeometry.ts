import { seedFromItemId as deriveStrokeSeed } from './risoPaper.ts';
import { roundCoordinate } from './canvasCoordinates.ts';
import type { RedlineStroke, SketchKind } from './types.ts';

export const CURATED_SKETCH_INKS = [
  { id: 'crimson', label: 'Crimson Red', hex: '#b8255f' },
  { id: 'navy', label: 'Blueprint Navy', hex: '#26246e' },
  { id: 'charcoal', label: 'Charcoal Ink', hex: '#252323' },
  { id: 'terracotta', label: 'Terracotta', hex: '#c85a32' },
] as const;

type Point = readonly [number, number];
type Cubic = readonly [Point, Point, Point, Point];
type Random = () => number;
type Bounds = { minX: number; minY: number; maxX: number; maxY: number };
type ShapePoints = [[number, number], [number, number]];

export type ShapeResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export const SHAPE_RESIZE_HANDLES: readonly ShapeResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
export const MIN_RESIZED_SHAPE_SIZE = 8;

const TAU = 2 * Math.PI;
const KAPPA = 4 * (Math.SQRT2 - 1) / 3;
const ROUGHNESS = 1.05;
const MAX_WING = 22;
const INK_HIT_SLOP = 5;

export { deriveStrokeSeed };

export function translateStrokePoints(points: readonly Point[], dx: number, dy: number): Array<[number, number]> {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return points.map(([x, y]) => [x, y]);
  return points.map(([x, y]) => [Math.round(x + dx), Math.round(y + dy)]);
}

export function getNormalizedShapeBounds(points: readonly Point[]): (Bounds & { width: number; height: number }) | null {
  if (points.length < 2) return null;
  const [ax, ay] = points[0], [bx, by] = points[points.length - 1];
  if (![ax, ay, bx, by].every(Number.isFinite)) return null;
  const width = Math.abs(bx - ax), height = Math.abs(by - ay);
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  return {
    minX: Math.min(ax, bx), minY: Math.min(ay, by),
    maxX: Math.max(ax, bx), maxY: Math.max(ay, by), width, height,
  };
}

export function resizeShapePoints(points: readonly [Point, Point], handle: ShapeResizeHandle, target: Point,
  { shiftKey, minSize = MIN_RESIZED_SHAPE_SIZE }: { shiftKey?: boolean; minSize?: number } = {}): ShapePoints {
  const roundZero = (n: number) => Math.round(n) || 0;
  function original(): ShapePoints {
    const safe = (n: number) => Number.isFinite(n) ? roundZero(n) : 0;
    const ax = safe(points[0][0]), ay = safe(points[0][1]);
    const bx = safe(points[1][0]), by = safe(points[1][1]);
    return [[Math.min(ax, bx), Math.min(ay, by)], [Math.max(ax, bx), Math.max(ay, by)]];
  }

  const bounds = getNormalizedShapeBounds(points);
  if (!bounds || !Number.isFinite(target[0]) || !Number.isFinite(target[1])) return original();
  const { minX, minY, maxX, maxY, width, height } = bounds;
  const minimum = Number.isFinite(minSize) ? Math.max(1, minSize) : MIN_RESIZED_SHAPE_SIZE;
  const dirX = handle.includes('w') ? -1 : handle.includes('e') ? 1 : 0;
  const dirY = handle.includes('n') ? -1 : handle.includes('s') ? 1 : 0;
  const anchorX = dirX < 0 ? maxX : minX, anchorY = dirY < 0 ? maxY : minY;
  const dx = target[0] - anchorX, dy = target[1] - anchorY;
  const signX = Math.sign(dx) || dirX, signY = Math.sign(dy) || dirY;
  let [x, y] = target;
  if (shiftKey && dirX && dirY) {
    const [baseW, baseH] = width > 0 && height > 0 ? [width, height] : [1, 1];
    const scale = Math.max(Math.abs(dx) / baseW, Math.abs(dy) / baseH, minimum / baseW, minimum / baseH);
    x = anchorX + signX * baseW * scale;
    y = anchorY + signY * baseH * scale;
  }

  function axis(anchor: number, edge: number, sign: number): [number, number] {
    const fixed = roundZero(anchor), roundedEdge = roundZero(edge);
    const pixels = Math.ceil(minimum);
    const limit = fixed + sign * pixels;
    let moved = sign < 0 ? Math.min(roundedEdge, limit) : Math.max(roundedEdge, limit);
    // At very large coordinates even adding the minimum can round back to the anchor.
    if (Math.abs(moved - fixed) < pixels) moved += sign * Math.ceil(Math.abs(moved) * Number.EPSILON);
    return sign < 0 ? [moved, fixed] : [fixed, moved];
  }
  const [left, right] = dirX ? axis(anchorX, x, signX) : [roundZero(minX), roundZero(maxX)];
  const [top, bottom] = dirY ? axis(anchorY, y, signY) : [roundZero(minY), roundZero(maxY)];
  if (!Number.isFinite(right - left) || !Number.isFinite(bottom - top)) return original();
  return [[left, top], [right, bottom]];
}

export function SeededRandom(seed: number): Random {
  return () => {
    seed = Math.imul(48271, seed) & 0x7fffffff;
    return seed / 0x80000000;
  };
}

export function constrainShapeEndpoint(kind: Exclude<SketchKind, 'freehand'>, start: Point, current: Point,
  shiftKey: boolean): [number, number] {
  if (!shiftKey) return [Math.round(current[0]), Math.round(current[1])];
  const dx = current[0] - start[0];
  const dy = current[1] - start[1];
  if (kind === 'arrow') {
    const step = Math.PI / 12;
    const index = Math.round(Math.atan2(dy, dx) / step);
    const angle = index * step;
    const length = Math.hypot(dx, dy);
    return [
      Math.abs(index) === 6 ? start[0] : start[0] + length * Math.cos(angle),
      index % 12 === 0 ? start[1] : start[1] + length * Math.sin(angle),
    ];
  }
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  return [start[0] + (dx < 0 ? -side : side), start[1] + (dy < 0 ? -side : side)];
}

function svgPoint([x, y]: Point): string {
  return `${roundCoordinate(x)} ${roundCoordinate(y)}`;
}

export function smoothStrokeSvgPath(points: readonly Point[]): string {
  if (!points.length) return '';
  let path = `M ${svgPoint(points[0])}`;
  for (let i = 1; i < points.length - 1; i++) {
    const point = points[i];
    const [x, y] = point;
    const [nextX, nextY] = points[i + 1];
    path += ` Q ${svgPoint(point)} ${svgPoint([x / 2 + nextX / 2, y / 2 + nextY / 2])}`;
  }
  if (points.length > 1) path += ` L ${svgPoint(points[points.length - 1])}`;
  return path;
}

export function getRoundedRectRadius(width: number, height: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return 0;
  return Math.min(Math.min(width, height) * 0.25, 32);
}

function roundedRectEdges({ minX, minY, maxX, maxY }: Bounds, r: number): [Point, Point][] {
  return [
    [[minX + r, minY], [maxX - r, minY]],
    [[maxX, minY + r], [maxX, maxY - r]],
    [[maxX - r, maxY], [minX + r, maxY]],
    [[minX, maxY - r], [minX, minY + r]],
  ];
}

function roughnessGain(length: number): number {
  if (length < 200) return 1;
  if (length > 500) return 0.4;
  return 1 - (length - 200) * 0.002;
}

function jitter(random: Random, amount: number): number {
  return (random() * 2 - 1) * amount;
}

function roundedRectPath(a: Point, b: Point, random: Random): string {
  const bounds = getNormalizedShapeBounds([a, b]);
  if (!bounds) return '';
  const { width, height } = bounds;
  const r = getRoundedRectRadius(width, height);
  const edges = roundedRectEdges(bounds, r);
  const gain = ROUGHNESS * roughnessGain(width / 2 + height / 2);

  function pass(strength: number): string {
    const noise = Math.min(1.6 * gain, r * 0.18) * strength;
    const vary = ([x, y]: Point): Point => [x + jitter(random, noise), y + jitter(random, noise)];
    const sides = edges.map(([p, q]) => {
      const start = vary(p), end = vary(q);
      const dx = end[0] - start[0], dy = end[1] - start[1];
      const length = Math.hypot(dx, dy) || 1;
      const ux = dx / length, uy = dy / length;
      const bow = jitter(random, Math.min(0.045 * roughnessGain(length), 9 / length, r / length)) * strength;
      const reach = () => length * (1 / 3 + jitter(random, 0.06));
      // Extend each edge tangent through its join to form the adjacent corner control.
      const along = (point: Point, distance: number, slope: number): Point => [
        point[0] + distance * (ux - slope * uy),
        point[1] + distance * (uy + slope * ux),
      ];
      return {
        start, end,
        c1: along(start, reach(), bow), c2: along(end, -reach(), -bow),
        before: along(start, -KAPPA * r, bow), after: along(end, KAPPA * r, -bow),
      };
    });
    let path = `M ${svgPoint(sides[0].start)}`;
    for (const [i, side] of sides.entries()) {
      const next = sides[(i + 1) % 4];
      path += ` C ${svgPoint(side.c1)} ${svgPoint(side.c2)} ${svgPoint(side.end)}` +
        ` C ${svgPoint(side.after)} ${svgPoint(next.before)} ${svgPoint(next.start)}`;
    }
    return path + ' Z';
  }
  return `${pass(1)} ${pass(0.5)}`;
}

// Two independently bowed passes. Keep the arrow tip fixed so the wings meet both passes.
function doubleLine(a: Point, b: Point, random: Random): [Cubic, Cubic] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  const gain = ROUGHNESS * roughnessGain(length);
  const offset = Math.min(2 * gain, length / 10);
  function pass(first: boolean): Cubic {
    const noise = first ? offset : offset / 2;
    const diverge = 0.2 + random() * 0.2;
    const bow = jitter(random, Math.min(length * 0.01 * gain, 6)) / length;
    const point = (t: number, bend = 0): Point => [
      a[0] + t * dx - bend * dy + jitter(random, noise),
      a[1] + t * dy + bend * dx + jitter(random, noise),
    ];
    return [point(0), point(diverge, bow), point(2 * diverge, bow), b];
  }
  return [pass(true), pass(false)];
}

function cubicPath([a, c1, c2, b]: Cubic): string {
  return `M ${svgPoint(a)} C ${svgPoint(c1)} ${svgPoint(c2)} ${svgPoint(b)}`;
}

function arrowWings(tip: Point, backAngle: number, length: number): [Point, Point] {
  const wing = Math.min(MAX_WING, 0.45 * length);
  const angle = (30 - 10 * Math.min(1, length / 200)) * Math.PI / 180;
  const end = (theta: number): Point => [tip[0] + wing * Math.cos(theta), tip[1] + wing * Math.sin(theta)];
  return [end(backAngle - angle), end(backAngle + angle)];
}

function quadraticControl(a: number, mid: number, b: number): number {
  return mid + (mid - (a / 2 + b / 2));
}

function doubleCurvedArrow(a: Point, mid: Point, tip: Point, length: number, random: Random): [Cubic, Cubic] | undefined {
  const qx = quadraticControl(a[0], mid[0], tip[0]);
  const qy = quadraticControl(a[1], mid[1], tip[1]);
  const baseC1: Point = [a[0] + (2 / 3) * (qx - a[0]), a[1] + (2 / 3) * (qy - a[1])];
  const baseC2: Point = [tip[0] + (2 / 3) * (qx - tip[0]), tip[1] + (2 / 3) * (qy - tip[1])];
  if (![...baseC1, ...baseC2].every(Number.isFinite)) return;
  const gain = ROUGHNESS * roughnessGain(length);
  const offset = Math.min(2 * gain, length / 10);
  function pass(first: boolean): Cubic {
    const noise = first ? offset : offset / 2;
    const j = (p: Point): Point => [p[0] + jitter(random, noise), p[1] + jitter(random, noise)];
    return [j(a), j(baseC1), j(baseC2), tip];
  }
  return [pass(true), pass(false)];
}

function arrowPath(a: Point, tip: Point, length: number, random: Random, mid?: Point): string {
  const shaft = mid ? doubleCurvedArrow(a, mid, tip, length, random) : doubleLine(a, tip, random);
  if (!shaft) return '';
  const [start, c1, c2] = shaft[0];
  // Evaluate the reversed cubic at t = 0.3 relative to the tip for a stable backward tangent.
  const t = 0.3;
  const back = (i: 0 | 1) => 3 * (1 - t) ** 2 * t * (c2[i] - tip[i]) +
    3 * (1 - t) * t ** 2 * (c1[i] - tip[i]) + t ** 3 * (start[i] - tip[i]);
  const [left, right] = arrowWings(tip, Math.atan2(back(1), back(0)), length);
  return `${shaft.map(cubicPath).join(' ')} M ${svgPoint(left)} L ${svgPoint(tip)} L ${svgPoint(right)}`;
}

export function getArrowMidpoint(stroke: Pick<RedlineStroke, 'points'>): [number, number] | null {
  const { points } = stroke;
  if (points.length < 2) return null;
  if (points.length === 3) return [points[1][0], points[1][1]];
  const a = points[0], b = points[points.length - 1];
  return [roundCoordinate(a[0] / 2 + b[0] / 2), roundCoordinate(a[1] / 2 + b[1] / 2)];
}

function ellipseGeometry(a: Point, b: Point) {
  const rx = Math.abs(b[0] - a[0]) / 2;
  const ry = Math.abs(b[1] - a[1]) / 2;
  const cx = Math.min(a[0], b[0]) + rx;
  const cy = Math.min(a[1], b[1]) + ry;
  const point = (angle: number): Point => [cx + rx * Math.cos(angle), cy + ry * Math.sin(angle)];
  return { rx, ry, point };
}

// Uniform Catmull-Rom through the interior points. The first and last only set tangents.
function spline(points: Point[], move = true): string {
  let path = move ? `M ${svgPoint(points[1])}` : '';
  for (let i = 1; i < points.length - 2; i++) {
    const prev = points[i - 1], a = points[i], b = points[i + 1], next = points[i + 2];
    const c1: Point = [a[0] + (b[0] - prev[0]) / 6, a[1] + (b[1] - prev[1]) / 6];
    const c2: Point = [b[0] - (next[0] - a[0]) / 6, b[1] - (next[1] - a[1]) / 6];
    path += ` C ${svgPoint(c1)} ${svgPoint(c2)} ${svgPoint(b)}`;
  }
  return path;
}

function ellipsePath(a: Point, b: Point, random: Random): string {
  const { rx, ry, point } = ellipseGeometry(a, b);
  const perimeter = Math.PI * Math.SQRT2 * Math.hypot(rx, ry);
  if (!Number.isFinite(perimeter)) return '';
  const steps = Math.max(9, Math.min(64, Math.ceil(Math.sqrt(perimeter) * 0.65)));
  const offset = Math.min(1.5 * ROUGHNESS, Math.min(rx, ry) / 8);
  function pass(first: boolean): string {
    const phase = random() * TAU;
    const noise = first ? offset : offset / 2;
    function sample(i: number): Point {
      const [x, y] = point(phase + TAU * i / steps);
      return [x + jitter(random, noise), y + jitter(random, noise)];
    }
    const ring = Array.from({ length: steps }, (_, i) => sample(i));
    // Carry the first stroke just past the seam with three fresh samples.
    const tail = first ? [sample(0), sample(0.45), sample(0.9)] : [ring[0]];
    return spline([ring[steps - 1], ...ring, ...tail, first ? sample(1.35) : ring[1]]);
  }
  return `${pass(true)} ${pass(false)}`;
}

type SketchStroke = Pick<RedlineStroke, 'id' | 'points' | 'kind' | 'seed'>;
const sketchPaths = new WeakMap<SketchStroke, SketchStroke & { count: number; path: string }>();

export function buildSketchPath(stroke: SketchStroke): string {
  const { points, kind, seed, id } = stroke;
  const cached = sketchPaths.get(stroke);
  if (cached?.points === points && cached.count === points.length && cached.kind === kind &&
    cached.seed === seed && cached.id === id) return cached.path;
  const path = renderSketch(stroke);
  sketchPaths.set(stroke, { points, count: points.length, kind, seed, id, path });
  return path;
}

function renderSketch(stroke: SketchStroke): string {
  const { kind, points } = stroke;
  if (!kind || kind === 'freehand') return smoothStrokeSvgPath(points);
  if (points.length < 2) return '';
  const a = points[0], b = points[points.length - 1];
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!length || !Number.isFinite(length)) return '';
  const random = SeededRandom(stroke.seed ?? deriveStrokeSeed(stroke.id));
  if (kind === 'arrow') {
    const mid = points.length === 3 ? points[1] : undefined;
    const curveLen = mid
      ? Math.hypot(mid[0] - a[0], mid[1] - a[1]) + Math.hypot(b[0] - mid[0], b[1] - mid[1])
      : length;
    return Number.isFinite(curveLen) ? arrowPath(a, b, curveLen, random, mid) : '';
  }
  if (a[0] === b[0] || a[1] === b[1]) return `M ${svgPoint(a)} L ${svgPoint(b)}`;
  if (kind === 'ellipse') return ellipsePath(a, b, random);
  return roundedRectPath(a, b, random);
}

function pointToSegmentSquared(p: Point, a: Point, b: Point, dx: number, dy: number, lengthSq: number): number {
  const px = p[0] - a[0], py = p[1] - a[1];
  const projection = px * dx + py * dy;
  if (projection <= 0) return px * px + py * py;
  if (projection >= lengthSq) {
    const ex = p[0] - b[0], ey = p[1] - b[1];
    return ex * ex + ey * ey;
  }
  const cross = px * dy - py * dx;
  return cross * (cross / lengthSq);
}

// A representable distance can have an unrepresentable square. Unit directions avoid
// squaring tiny gaps to a very long segment. Only exceptional geometry takes this path.
function extremeDistance(a: Point, b: Point, c: Point, d: Point): number {
  if (![a, b, c, d].every(p => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return NaN;
  function component(v: number, origin: number, weight: number) {
    const delta = v - origin;
    return Number.isFinite(delta) ? delta * weight : v * weight - origin * weight;
  }
  function project(v: Point, origin: Point, x: number, y: number) {
    const sum = component(v[0], origin[0], x) + component(v[1], origin[1], y);
    if (!Number.isNaN(sum)) return sum;
    return 2 * ((v[0] / 2 - origin[0] / 2) * x + (v[1] / 2 - origin[1] / 2) * y);
  }
  function line(start: Point, end: Point, p: Point, q: Point) {
    let dx = end[0] - start[0], dy = end[1] - start[1];
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
      dx = end[0] / 2 - start[0] / 2;
      dy = end[1] / 2 - start[1] / 2;
    }
    const scale = Math.max(Math.abs(dx), Math.abs(dy)) || 1;
    const norm = Math.hypot(dx / scale, dy / scale) || 1;
    const ux = dx / scale / norm, uy = dy / scale / norm;
    function endpoint(v: Point) {
      const x = v[0] - start[0], y = v[1] - start[1];
      const ex = v[0] - end[0], ey = v[1] - end[1];
      const near = Math.max(Math.abs(x), Math.abs(y)) <= Math.max(Math.abs(ex), Math.abs(ey)) ? start : end;
      const side = project(v, near, uy, -ux);
      if (project(v, start, ux, uy) <= 0) return { side, distance: Math.hypot(x, y) };
      if (project(v, end, ux, uy) >= 0) return { side, distance: Math.hypot(ex, ey) };
      return { side, distance: Math.abs(side) };
    }
    const left = endpoint(p), right = endpoint(q);
    return { crosses: (left.side < 0 && right.side > 0) || (left.side > 0 && right.side < 0),
      distance: Math.min(left.distance, right.distance) };
  }
  const ab = line(a, b, c, d), cd = line(c, d, a, b);
  return ab.crosses && cd.crosses ? 0 : Math.min(ab.distance, cd.distance);
}

function segmentDistance(a: Point, b: Point, c: Point, d: Point, squared: boolean): number {
  const ax = b[0] - a[0], ay = b[1] - a[1], bx = d[0] - c[0], by = d[1] - c[1];
  const det = ax * by - ay * bx;
  if (det !== 0) {
    const rx = c[0] - a[0], ry = c[1] - a[1];
    const t = rx * by - ry * bx, u = rx * ay - ry * ax;
    if ((det > 0 ? t >= 0 && t <= det && u >= 0 && u <= det : t <= 0 && t >= det && u <= 0 && u >= det) && Number.isFinite(det)) return 0;
  }
  const aSq = ax * ax + ay * ay, bSq = bx * bx + by * by;
  if (!Number.isFinite(aSq + bSq)) {
    const distance = extremeDistance(a, b, c, d);
    return squared ? distance * distance : distance;
  }
  let distanceSq: number;
  if (ax === 0 && ay === 0) distanceSq = pointToSegmentSquared(a, c, d, bx, by, bSq);
  else if (bx === 0 && by === 0) distanceSq = pointToSegmentSquared(c, a, b, ax, ay, aSq);
  else distanceSq = Math.min(pointToSegmentSquared(a, c, d, bx, by, bSq), pointToSegmentSquared(b, c, d, bx, by, bSq),
    pointToSegmentSquared(c, a, b, ax, ay, aSq), pointToSegmentSquared(d, a, b, ax, ay, aSq));
  if (Number.isFinite(distanceSq) && (squared || distanceSq > 0)) return squared ? distanceSq : Math.sqrt(distanceSq);
  const distance = extremeDistance(a, b, c, d);
  return squared ? distance * distance : distance;
}

export function segmentToSegmentDistance(a: Point, b: Point, c: Point, d: Point): number {
  return segmentDistance(a, b, c, d, false);
}

type ErasableStroke = Pick<RedlineStroke, 'points' | 'kind' | 'width'>;

// Stored strokes are immutable. Keep world bounds independent of the current
// zoom and pen width, and also invalidate on replacement or extension of a path.
const strokeBounds = new WeakMap<ErasableStroke, {
  points: RedlineStroke['points']; count: number; kind: SketchKind;
  minX: number; minY: number; maxX: number; maxY: number;
}>();

function getStrokeBounds(stroke: ErasableStroke, kind: SketchKind) {
  const { points } = stroke;
  const cached = strokeBounds.get(stroke);
  if (cached?.points === points && cached.count === points.length && cached.kind === kind) return cached;
  const a = points[0], b = points[points.length - 1];
  let minX = Math.min(a[0], b[0]), maxX = Math.max(a[0], b[0]);
  let minY = Math.min(a[1], b[1]), maxY = Math.max(a[1], b[1]);
  if (kind === 'freehand' || (kind === 'arrow' && points.length === 3)) {
    for (let i = 1; i < points.length - 1; i++) {
      const [x, y] = points[i];
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    if (kind === 'arrow' && points.length === 3) {
      const mid = points[1];
      const qx = quadraticControl(a[0], mid[0], b[0]);
      const qy = quadraticControl(a[1], mid[1], b[1]);
      minX = Math.min(minX, qx);
      maxX = Math.max(maxX, qx);
      minY = Math.min(minY, qy);
      maxY = Math.max(maxY, qy);
    }
  }
  const bounds = { points, count: points.length, kind, minX, minY, maxX, maxY };
  strokeBounds.set(stroke, bounds);
  return bounds;
}

export function strokeIntersectsEraserSegment(stroke: ErasableStroke,
  segStart: Point, segEnd: Point, zoom = 1): boolean {
  const { points, kind = 'freehand' } = stroke;
  if (!points.length) return false;
  // The collision primitives use the ideal outline. Keep the original ink
  // allowance for jitter and add the full wing reach before rounding at the bounds.
  const tolerance = Math.max((stroke.width ?? 2.6) * 0.5 + INK_HIT_SLOP, 10 / Math.max(0.25, zoom));
  const padding = tolerance + (kind === 'arrow' ? MAX_WING : 0);
  const bounds = getStrokeBounds(stroke, kind);
  const { minX, minY, maxX, maxY } = bounds;
  if (Math.max(segStart[0], segEnd[0]) < minX - padding || Math.min(segStart[0], segEnd[0]) > maxX + padding ||
    Math.max(segStart[1], segEnd[1]) < minY - padding || Math.min(segStart[1], segEnd[1]) > maxY + padding) return false;

  const a = points[0], b = points[points.length - 1];
  const left = Math.min(segStart[0], segEnd[0]), right = Math.max(segStart[0], segEnd[0]);
  const top = Math.min(segStart[1], segEnd[1]), bottom = Math.max(segStart[1], segEnd[1]);
  const radiusSq = tolerance * tolerance;
  function outside(p: Point, q: Point) {
    return left - Math.max(p[0], q[0]) > tolerance || Math.min(p[0], q[0]) - right > tolerance ||
      top - Math.max(p[1], q[1]) > tolerance || Math.min(p[1], q[1]) - bottom > tolerance;
  }
  function hit(p: Point, q: Point) {
    return !outside(p, q) && segmentDistance(segStart, segEnd, p, q, true) <= radiusSq;
  }
  if (points.length === 1) return hit(a, a);
  switch (kind) {
    case 'freehand':
      for (let i = 1; i < points.length; i++) if (hit(points[i - 1], points[i])) return true;
      return false;
    case 'rect': {
      const width = maxX - minX, height = maxY - minY;
      if (!Number.isFinite(width) || !Number.isFinite(height)) return false;
      const r = getRoundedRectRadius(width, height);
      if (!r) return hit(a, b);
      const edges = roundedRectEdges(bounds, r);
      if (edges.some(([p, q]) => hit(p, q))) return true;
      for (let i = 0; i < 4; i++) {
        const start = edges[i][1], end = edges[(i + 1) % 4][0];
        if (outside(start, end)) continue;
        const cx = i % 2 === 0 ? start[0] : end[0];
        const cy = i % 2 === 0 ? end[1] : start[1];
        let prev = start;
        for (let j = 1; j < 4; j++) {
          const angle = (i - 1 + j / 4) * Math.PI / 2;
          const next: Point = [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
          if (hit(prev, next)) return true;
          prev = next;
        }
        if (hit(prev, end)) return true;
      }
      return false;
    }
    case 'ellipse': {
      const { point } = ellipseGeometry(a, b);
      const first = point(0);
      let prev = first;
      for (let i = 1; i < 28; i++) {
        const next = point(TAU * i / 28);
        if (hit(prev, next)) return true;
        prev = next;
      }
      return hit(prev, first);
    }
    case 'arrow': {
      if (points.length === 3) {
        const mid = points[1];
        const qx = quadraticControl(a[0], mid[0], b[0]);
        const qy = quadraticControl(a[1], mid[1], b[1]);
        const evalQ = (t: number): Point => {
          const u = 1 - t;
          return [
            u * u * a[0] + 2 * u * t * qx + t * t * b[0],
            u * u * a[1] + 2 * u * t * qy + t * t * b[1],
          ];
        };
        let prev: Point = a;
        for (let i = 1; i <= 10; i++) {
          const next = evalQ(i / 10);
          if (hit(prev, next)) return true;
          prev = next;
        }
        const backDx = qx - b[0], backDy = qy - b[1];
        const curveLen = Math.hypot(mid[0] - a[0], mid[1] - a[1]) + Math.hypot(b[0] - mid[0], b[1] - mid[1]);
        const [left, right] = arrowWings(b, Math.atan2(backDy, backDx), curveLen);
        return hit(b, left) || hit(b, right);
      }
      if (hit(a, b)) return true;
      const dx = a[0] - b[0], dy = a[1] - b[1];
      const [left, right] = arrowWings(b, Math.atan2(dy, dx), Math.hypot(dx, dy));
      return hit(b, left) || hit(b, right);
    }
  }
}

export interface EraserTrailSample {
  x: number;
  y: number;
  time: number;
}

function easeOut(t: number): number {
  return 1 - (1 - t) ** 2;
}

// Round the end between two opposite offsets using their perpendicular as the cap direction.
function cap(from: Point, to: Point): string {
  const dx = (from[1] - to[1]) / 2, dy = (to[0] - from[0]) / 2;
  const mid: Point = [from[0] / 2 + to[0] / 2 + dx, from[1] / 2 + to[1] / 2 + dy];
  return ` Q ${svgPoint([from[0] + dx, from[1] + dy])} ${svgPoint(mid)}` +
    ` Q ${svgPoint([to[0] + dx, to[1] + dy])} ${svgPoint(to)}`;
}

export function buildEraserTrailPath(samples: readonly EraserTrailSample[], now: number,
  { decayTimeMs = 250, decayLength = 20, baseRadius = 6 }:
  { decayTimeMs?: number; decayLength?: number; baseRadius?: number } = {}): string {
  if (decayLength < 2 || decayTimeMs <= 0 || baseRadius <= 0) return '';
  const active: EraserTrailSample[] = [];
  for (const sample of samples.slice(-Math.floor(decayLength))) {
    if (now - sample.time >= decayTimeMs) continue;
    const prev = active.at(-1);
    if (prev && sample.x === prev.x && sample.y === prev.y) active.pop();
    active.push(sample);
  }
  if (active.length < 2) return '';

  const left: Point[] = [], right: Point[] = [];
  const last = active.length - 1;
  for (let i = 0; i <= last; i++) {
    const p = active[i], prev = active[i - 1] ?? p, next = active[i + 1] ?? p;
    const age = Math.max(0, now - p.time);
    const radius = baseRadius * easeOut(1 - age / decayTimeMs) * easeOut((i + 1) / active.length);
    // Use the incoming direction at a complete reversal.
    const end = next.x === prev.x && next.y === prev.y ? p : next;
    const dx = end.x - prev.x, dy = end.y - prev.y;
    const length = Math.hypot(dx, dy);
    const nx = -dy / length * radius, ny = dx / length * radius;
    left.push([p.x + nx, p.y + ny]);
    right.push([p.x - nx, p.y - ny]);
  }
  right.reverse();
  return spline([left[0], ...left, left[last]]) + cap(left[last], right[0]) +
    spline([right[0], ...right, right[last]], false) + cap(right[last], left[0]) + ' Z';
}
