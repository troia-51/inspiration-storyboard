import { roundCoordinate } from './canvasCoordinates.ts';
import { seedFromItemId } from './risoPaper.ts';
import type { Connection } from './types.ts';

export interface EdgeNodeBox {
  id: string;
  kind: 'item' | 'ai' | 'judgment';
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RoutedEdge {
  id: string;
  d: string;
  arrowHeadD: string;
  labelX: number;
  labelY: number;
  isSharedTrunk: boolean;
}

type Point = [x: number, y: number];

function round(value: number): number {
  return roundCoordinate(value) || 0;
}

function roundedPoint([x, y]: Point): Point {
  return [round(x), round(y)];
}

export function buildHandDrawnArrowhead(endX: number, endY: number, angleRad: number, seedId: string): string {
  if (!Number.isFinite(endX) || !Number.isFinite(endY) || !Number.isFinite(angleRad)) return '';

  // Park–Miller, with a fresh stream per connection so routing order never affects the ink.
  let seed = seedFromItemId(seedId);
  function random() {
    seed = seed * 16807 % 2147483647;
    return (seed - 1) / 2147483646;
  }

  const spread = (26 + 8 * random()) * Math.PI / 180;
  const length = 10.45 + 1.1 * random();
  const skew = (random() < 0.5 ? -1 : 1) * (0.15 + 0.3 * random());
  const overshoot = 0.4 + 0.6 * random();

  function point(x: number, y: number) {
    const roundedX = Math.abs(x) < Number.MAX_SAFE_INTEGER ? Math.round(x * 1000) / 1000 : x;
    const roundedY = Math.abs(y) < Number.MAX_SAFE_INTEGER ? Math.round(y * 1000) / 1000 : y;
    return `${roundedX} ${roundedY}`;
  }

  function wing(side: -1 | 1, offset: number) {
    const x = endX + offset * Math.cos(angleRad);
    const y = endY + offset * Math.sin(angleRad);
    const angle = angleRad + side * spread;
    const dx = -Math.cos(angle), dy = -Math.sin(angle);
    const size = length + side * skew;
    // Bow the control point normal to the wing, just off its midpoint.
    const along = size * (0.42 + 0.16 * random());
    const bow = side * (0.7 + 0.8 * random());
    const vertex = offset === 0 ? `${endX} ${endY}` : point(x, y);
    const control = point(x + dx * along - dy * bow, y + dy * along + dx * bow);
    return `M ${vertex} Q ${control} ${point(x + dx * size, y + dy * size)}`;
  }

  // Anchor one stroke at the join and let the other run slightly past it along the tangent.
  return `${wing(-1, 0)} ${wing(1, overshoot)}`;
}

// Evaluate the cubic at t = 0.5, excluding the straight trunk from label placement.
function midpoint(start: number, c1: number, c2: number, end: number): number {
  return round(start / 8 + (3 / 8) * c1 + (3 / 8) * c2 + end / 8);
}

const CHORD_LENGTH_SQ = 16 * 16;

function incomingAngle(start: Point, c1: Point, c2: Point, end: Point): number {
  const ax = end[0] - start[0], ay = end[1] - start[1];
  const bx = end[0] - c1[0], by = end[1] - c1[1];
  const cx = end[0] - c2[0], cy = end[1] - c2[1];
  let dx = 0, dy = 0;
  function chordSquared(t: number) {
    const u = 1 - t, a = t * t * t, b = 3 * t * t * u, c = 3 * t * u * u;
    dx = a * ax + b * bx + c * cx;
    dy = a * ay + b * by + c * cy;
    return dx * dx + dy * dy;
  }

  // Find the first 16px chord even if the curve doubles back, then refine its position.
  const step = 1 / 16;
  for (let t = step; t <= 1; t += step) {
    if (chordSquared(t) < CHORD_LENGTH_SQ) continue;
    let near = t - step, far = t;
    for (let i = 0; i < 10; i++) {
      const mid = (near + far) / 2;
      if (chordSquared(mid) < CHORD_LENGTH_SQ) near = mid;
      else far = mid;
    }
    chordSquared(far);
    return Math.atan2(dy, dx);
  }

  return Math.atan2(end[1] - start[1], end[0] - start[0]);
}

function cubicEdge(id: string, start: Point, c1: Point, c2: Point, end: Point, trunkStart?: Point): RoutedEdge {
  // An extreme but valid persisted offset can overflow a derived control point.
  if (![start, c1, c2, end].every(p => Number.isFinite(p[0]) && Number.isFinite(p[1]))) {
    return { id, d: '', arrowHeadD: '', labelX: 0, labelY: 0, isSharedTrunk: trunkStart !== undefined };
  }
  const origin = roundedPoint(start), first = roundedPoint(c1), second = roundedPoint(c2), tip = roundedPoint(end);
  const trunk = trunkStart ? `${roundedPoint(trunkStart).join(' ')} L ` : '';
  const angle = incomingAngle(origin, first, second, tip);
  return {
    id,
    d: `M ${trunk}${origin.join(' ')} C ${first.join(' ')}, ${second.join(' ')}, ${tip.join(' ')}`,
    arrowHeadD: buildHandDrawnArrowhead(tip[0], tip[1], angle, id),
    labelX: midpoint(start[0], c1[0], c2[0], end[0]),
    labelY: midpoint(start[1], c1[1], c2[1], end[1]),
    isSharedTrunk: trunkStart !== undefined,
  };
}

function bottomAnchorY(box: EdgeNodeBox): number {
  // The measured source wrapper already includes its outer caption.
  return box.y + box.height + (box.kind === 'item' ? 6 : 4);
}

function coincident(a: Point, b: Point): boolean {
  return round(a[0]) === round(b[0]) && round(a[1]) === round(b[1]);
}

function verticalEdge(id: string, start: Point, end: Point, direction: 1 | -1, trunkStart?: Point): RoutedEdge {
  // Borrow the final 4px of the trunk or source clearance if the anchors round to one point.
  if (coincident(start, end)) start = [end[0], end[1] - direction * 4];
  const [sx, sy] = start, [ex, ey] = end;
  const dx = ex - sx;
  const drop = Math.max(0, (ey - sy) * direction);
  const bend = Math.min(120, drop * 0.42);
  // Ease into a sideways elbow as the gap closes instead of jumping to the midpoint.
  const elbow = Math.max(0, 1 - drop / 18);
  const c1: Point = [sx + dx * elbow / 2, sy + direction * (trunkStart ? drop * 0.52 : bend)];

  // Keep stacked cards vertical. Ease the handle back across a third of the excess run,
  // with a shallow diagonal approach even when there's no vertical space left.
  const reach = Math.min(90, Math.max(0, Math.abs(dx) - drop / 2) / 3);
  const lift = Math.max(trunkStart ? drop * 0.72 : bend, reach * 0.4);
  const c2: Point = [ex - Math.sign(dx) * reach, ey - direction * lift];
  return cubicEdge(id, start, c1, c2, end, trunkStart);
}

function branch(id: string, from: EdgeNodeBox, to: EdgeNodeBox, minGap: number): RoutedEdge {
  const sx = from.x + from.width / 2;
  const sy = bottomAnchorY(from);
  const ex = to.x + to.width / 2;
  const ey = to.y - 4;
  const trunkY = sy + Math.min(46, Math.max(18, minGap * 0.42));
  return verticalEdge(id, [sx, trunkY], [ex, ey], 1, [sx, sy]);
}

function singleEdgeAnchors(from: EdgeNodeBox, to: EdgeNodeBox): { start: Point; end: Point; horizontal: boolean; down: boolean } {
  const fx = from.x + from.width / 2;
  const fy = from.y + from.height / 2;
  const tx = to.x + to.width / 2;
  const ty = to.y + to.height / 2;
  const dx = tx - fx;
  const dy = ty - fy;

  if (Math.abs(dy) * 100 < Math.abs(dx) * 55) {
    let sx = dx > 0 ? from.x + from.width : from.x;
    const ex = dx > 0 ? to.x - 4 : to.x + to.width + 4;
    if (coincident([sx, fy], [ex, ty])) sx = ex - Math.sign(dx) * 4;
    return { start: [sx, fy], end: [ex, ty], horizontal: true, down: dy >= 0 };
  }

  const down = dy >= 0;
  const sy = down ? bottomAnchorY(from) : from.y - 4;
  const ey = down ? to.y - 4 : bottomAnchorY(to);
  return { start: [fx, sy], end: [tx, ey], horizontal: false, down };
}

export function getConnectionStraightMidpoint(from: EdgeNodeBox, to: EdgeNodeBox): [number, number] {
  const { start, end } = singleEdgeAnchors(from, to);
  return [round(start[0] / 2 + end[0] / 2), round(start[1] / 2 + end[1] / 2)];
}

function bentEdge(id: string, from: EdgeNodeBox, to: EdgeNodeBox, bend: readonly [number, number]): RoutedEdge {
  const { start, end } = singleEdgeAnchors(from, to);
  // Elevate the quadratic directly: C1 = (2S + E + 4*bend)/3, C2 reverses S and E.
  function control(s: number, e: number, offset: number) {
    const delta = e - s;
    const third = Number.isFinite(delta) ? s + delta / 3 : (2 / 3) * s + e / 3;
    return third + offset + offset / 3;
  }
  const c1: Point = [control(start[0], end[0], bend[0]), control(start[1], end[1], bend[1])];
  const c2: Point = [control(end[0], start[0], bend[0]), control(end[1], start[1], bend[1])];
  return cubicEdge(id, start, c1, c2, end);
}

function singleEdge(id: string, from: EdgeNodeBox, to: EdgeNodeBox): RoutedEdge {
  const { start, end, horizontal, down } = singleEdgeAnchors(from, to);
  if (!horizontal) return verticalEdge(id, start, end, down ? 1 : -1);
  const [sx, sy] = start, [ex, ey] = end;
  const span = ex - sx, dist = Math.hypot(span, ey - sy);
  // Keep the handles in order even when the facing sides touch or overlap.
  const bend = Math.sign(span) * Math.min(Math.abs(span) / 2, 54, Math.max(18, dist * 0.22));
  return cubicEdge(id, start, [sx + bend, sy], [ex - bend, ey], end);
}

interface FanOut {
  count: number;
  minGap: number;
}

function isDownward(from: EdgeNodeBox, to: EdgeNodeBox): boolean {
  return to.y >= from.y + from.height - 20;
}

function routeConnections(connections: readonly Connection[],
  boxes: Readonly<Record<string, EdgeNodeBox>>): RoutedEdge[] {
  const groups = new Map<string, FanOut>();
  const edges: { id: string; from: EdgeNodeBox; to: EdgeNodeBox; bend?: [number, number]; group?: FanOut }[] = [];
  for (const { id, fromId, toId, bend } of connections) {
    const from = Object.hasOwn(boxes, fromId) ? boxes[fromId] : undefined;
    const to = Object.hasOwn(boxes, toId) ? boxes[toId] : undefined;
    if (!from || !to) continue;

    let group: FanOut | undefined;
    if (!bend && isDownward(from, to)) {
      group = groups.get(fromId) ?? { count: 0, minGap: Infinity };
      group.count++;
      group.minGap = Math.min(group.minGap, to.y - bottomAnchorY(from));
      groups.set(fromId, group);
    }
    edges.push({ id, from, to, bend, group });
  }

  // Only unbent downward edges share a group. Route in input order once every child is known.
  return edges.map(({ id, from, to, bend, group }) => bend
    ? bentEdge(id, from, to, bend)
    : group && group.count >= 2
      ? branch(id, from, to, group.minGap)
      : singleEdge(id, from, to));
}

function indexConnections(connections: readonly Connection[]) {
  const nodes = new Map<string, { incoming: number[]; outgoing: number[] }>();
  function node(id: string) {
    let entry = nodes.get(id);
    if (!entry) {
      entry = { incoming: [], outgoing: [] };
      nodes.set(id, entry);
    }
    return entry;
  }
  connections.forEach(({ fromId, toId }, i) => {
    node(fromId).outgoing.push(i);
    node(toId).incoming.push(i);
  });
  return nodes;
}

// Index a graph only if it actually moves. Successive frames share the index,
// without retaining old positions or adding metadata to the public edge objects.
const topologies = new WeakMap<readonly RoutedEdge[], {
  connections: readonly Connection[];
  nodes?: ReturnType<typeof indexConnections>;
}>();

export function computeRoutedEdges(connections: readonly Connection[],
  boxes: Readonly<Record<string, EdgeNodeBox>>): RoutedEdge[] {
  const routed = routeConnections(connections, boxes);
  if (routed.length === connections.length) topologies.set(routed, { connections });
  return routed;
}

/** Pass the previous frame, the same immutable connections and every box ID whose geometry changed. */
export function updateRoutedEdgesForMovedNodes(previous: readonly RoutedEdge[], connections: readonly Connection[],
  boxes: Readonly<Record<string, EdgeNodeBox>>, movedNodeIds: Iterable<string>): RoutedEdge[] {
  const topology = topologies.get(previous);
  // A changed graph or skipped endpoint invalidates the connection-to-route indices.
  if (topology?.connections !== connections || previous.length !== connections.length) {
    return computeRoutedEdges(connections, boxes);
  }
  const nodes = topology.nodes ??= indexConnections(connections);
  // Even an endpoint outside the moved fan-outs can disappear and shift route indices.
  for (const id of nodes.keys()) {
    if (!Object.hasOwn(boxes, id) || !boxes[id]) return computeRoutedEdges(connections, boxes);
  }
  const affected = new Set<number>();
  const parents = new Set<string>();
  for (const id of movedNodeIds) {
    const node = nodes.get(id);
    if (!node) continue;
    for (const i of node.outgoing) affected.add(i);
    for (const i of node.incoming) {
      affected.add(i);
      const { fromId } = connections[i];
      // A child can join a trunk, change its length, or leave it altogether.
      if (!connections[i].bend && (previous[i].isSharedTrunk || isDownward(boxes[fromId], boxes[id]))) parents.add(fromId);
    }
  }
  for (const parent of parents) {
    for (const i of nodes.get(parent)!.outgoing) {
      if (!connections[i].bend && isDownward(boxes[parent], boxes[connections[i].toId])) affected.add(i);
    }
  }

  const changed = routeConnections(Array.from(affected, i => connections[i]), boxes);
  if (changed.length !== affected.size) return computeRoutedEdges(connections, boxes);
  const next = previous.slice();
  let j = 0;
  for (const i of affected) next[i] = changed[j++];
  topologies.set(next, topology);
  return next;
}
