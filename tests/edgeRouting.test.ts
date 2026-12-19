import { describe, expect, it } from 'vitest';
import { buildHandDrawnArrowhead, computeRoutedEdges } from '../src/core/edgeRouting';
import type { EdgeNodeBox, RoutedEdge } from '../src/core/edgeRouting';
import type { Connection } from '../src/core/types';

function box(id: string, x: number, y: number, kind: EdgeNodeBox['kind'] = 'ai',
  width = 100, height = 60): EdgeNodeBox {
  return { id, x, y, kind, width, height };
}

function edge(fromId: string, toId: string): Connection {
  return { id: fromId + '-' + toId, fromId, toId };
}

function route(from: EdgeNodeBox, ...targets: EdgeNodeBox[]) {
  const boxes = Object.fromEntries([from, ...targets].map(node => [node.id, node]));
  return computeRoutedEdges(targets.map(to => edge(from.id, to.id)), boxes);
}

function parseCurve(edge: RoutedEdge) {
  const [move, cubic] = edge.d.split(' C ');
  const [sx, sy] = move.split(' ').slice(-2).map(Number);
  const [c1x, c1y, c2x, c2y, ex, ey] = cubic.split(/,? /).map(Number);
  expect([sx, sy, c1x, c1y, c2x, c2y, ex, ey].every(Number.isFinite)).toBe(true);
  return { sx, sy, c1x, c1y, c2x, c2y, ex, ey };
}

function expectDownwardArrival(edge: RoutedEdge, target: EdgeNodeBox) {
  const { sx, c2x, c2y, ex, ey } = parseCurve(edge);
  expect(ex).toBe(Math.round((target.x + target.width / 2) * 10) / 10);
  expect(ey).toBe(Math.round((target.y - 4) * 10) / 10);
  expect(c2x).toBeGreaterThanOrEqual(Math.min(sx, ex));
  expect(c2x).toBeLessThanOrEqual(Math.max(sx, ex));
  expect(c2y).toBeLessThan(ey);
  expect(Math.sin(expectChordAlignment(edge))).toBeGreaterThan(0);
}

const root = box('root', 100, 20, 'item', 200, 100);
const left = box('left', -20, 232);
const right = box('right', 370, 318, 'judgment', 120);
const sibling = box('sibling', 400, 20);

function parseArrowhead(path: string) {
  const number = String.raw`-?\d+(?:\.\d+)?`;
  const point = number + ' ' + number;
  const wing = 'M ' + point + ' Q ' + point + ' ' + point;
  expect(path).toMatch(new RegExp('^' + wing + ' ' + wing + '$'));
  return path.split('M ').slice(1).map(stroke => {
    const [x, y, cx, cy, wx, wy] = stroke.trim().replace('Q ', '').split(' ').map(Number);
    expect([x, y, cx, cy, wx, wy].every(Number.isFinite)).toBe(true);
    const dx = wx - x, dy = wy - y;
    const length = Math.hypot(dx, dy);
    const bow = Math.abs((cx - x) * dy - (cy - y) * dx) / length;
    return { x, y, dx, dy, length, bow };
  });
}

function angleDifference(a: number, b: number) {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) * 180 / Math.PI;
}

function expectChordAlignment(edge: RoutedEdge) {
  const { sx, sy, c1x, c1y, c2x, c2y, ex, ey } = parseCurve(edge);
  const [a, b] = parseArrowhead(edge.arrowHeadD);
  expect([a.x, a.y]).toEqual([ex, ey]);
  // Bisect the two unit wing vectors so pen overshoot and unequal lengths don't bias the angle.
  const angle = Math.atan2(-a.dy / a.length - b.dy / b.length, -a.dx / a.length - b.dx / b.length);

  // Walk the rendered SVG curve in small steps, measuring the last 16px of ink.
  let x = ex, y = ey, length = 0;
  for (let i = 1; i <= 4096 && length < 16; i++) {
    const t = 1 - i / 4096, u = 1 - t;
    const nextX = u ** 3 * sx + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t ** 3 * ex;
    const nextY = u ** 3 * sy + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t ** 3 * ey;
    length += Math.hypot(nextX - x, nextY - y);
    x = nextX;
    y = nextY;
  }
  expect(length).toBeGreaterThan(0);
  expect(angleDifference(angle, Math.atan2(ey - y, ex - x)), edge.d).toBeLessThan(8);
  return angle;
}

function expectAligned(path: string, endX: number, endY: number, angle: number) {
  const [first, second] = parseArrowhead(path);
  expect([first.x, first.y]).toEqual([endX, endY]);
  const ux = Math.cos(angle), uy = Math.sin(angle);
  const ox = second.x - endX, oy = second.y - endY;
  expect(ox * uy - oy * ux).toBeCloseTo(0, 2);
  expect(ox * ux + oy * uy).toBeGreaterThanOrEqual(0.399);
  expect(ox * ux + oy * uy).toBeLessThanOrEqual(1.001);

  // Measure signed angles from the backward tangent, independently of the shaft's start.
  const [a, b] = [first, second].map(({ dx, dy }) =>
    Math.atan2(dx * uy - dy * ux, -dx * ux - dy * uy) * 180 / Math.PI);
  expect(a).toBeCloseTo(-b, 1);
  expect(Math.abs(a)).toBeGreaterThanOrEqual(25.99);
  expect(Math.abs(a)).toBeLessThanOrEqual(34.01);
}

describe('hand-drawn arrowheads', () => {
  it('reproduces two open, bowed, slightly unequal wings per ID and varies the shape across IDs', () => {
    const draw = (id: string) => buildHandDrawnArrowhead(0, 0, 0, id);
    const paths = ['edge-1', 'edge-2', 'edge-3'].map(draw);
    expect(new Set(paths).size).toBe(paths.length);
    expect(draw('edge-1')).toBe(paths[0]);
    for (const path of paths) {
      const wings = parseArrowhead(path);
      for (const { length, bow } of wings) {
        expect(length).toBeGreaterThanOrEqual(9.999);
        expect(length).toBeLessThanOrEqual(12.001);
        expect(bow).toBeGreaterThanOrEqual(0.699);
        expect(bow).toBeLessThanOrEqual(1.501);
      }
      const difference = Math.abs(wings[0].length - wings[1].length);
      expect(difference).toBeGreaterThan(0.1);
      expect(difference).toBeLessThan(1);
    }
  });

  it.each([0, Math.PI, Math.PI / 2, -Math.PI / 2, 0.63, -2.13])(
    'anchors finite strokes to the supplied tip at %f radians', angle => {
      const path = buildHandDrawnArrowhead(-123.75432, 48.12567, angle, 'diagonal');
      expectAligned(path, -123.75432, 48.12567, angle);
    },
  );

  it('does not emit NaN or Infinity for non-finite geometry', () => {
    for (const value of [NaN, Infinity, -Infinity]) {
      expect(buildHandDrawnArrowhead(value, 0, 0, 'a')).toBe('');
      expect(buildHandDrawnArrowhead(0, value, 0, 'b')).toBe('');
      expect(buildHandDrawnArrowhead(0, 0, value, 'c')).toBe('');
    }
  });

  it('follows the visible chord on horizontal, vertical and shared-trunk routes', () => {
    const routes = [
      ...route(root, sibling), ...route(sibling, root),
      ...route(root, right), ...route(right, root),
      ...route(root, left, right, box('tight', -20, 100)),
      ...route(root, box('fractional', -14.23, 490.56)),
    ];
    for (const edge of routes) expectChordAlignment(edge);
  });

  it.each([-500, -250, 250, 500])('sweeps smoothly into shallow entries with dx=%i', dx => {
    const upper = box('upper', 0, 0, 'item', 200, 280);
    const lower = box('lower', dx, 320, 'ai', 200, 280);
    const elbow = { ...lower, y: 285 };
    const other = box('other', 50, 600);
    const [down] = route(upper, lower);
    const [up] = route(lower, upper);
    const [branch] = route(upper, lower, other);
    const [tight] = route(upper, elbow, other);
    for (const [edge, run, tipY, direction] of [
      [down, dx, 316, 1], [up, -dx, 286, -1],
      [branch, dx, 316, 1], [tight, dx, 281, 1],
    ] as const) {
      const { sx, c2x, c2y, ex, ey } = parseCurve(edge);
      expect(ex - sx).toBe(run);
      expect(ey).toBe(tipY);
      const angle = expectChordAlignment(edge);
      expect(Math.sign(run) * Math.cos(angle)).toBeGreaterThan(0.7);
      expect(direction * Math.sin(angle)).toBeGreaterThan(0);
      // Also check the shaft itself. Rotating only the wings would leave a hook at the tip.
      expect(angleDifference(angle, Math.atan2(ey - c2y, ex - c2x))).toBeLessThan(8);
    }
  });

  it('turns with the ink even when the endpoint derivative is exactly horizontal', () => {
    const [edge] = route(root, box('offset', 340, 105));
    const { c2y, ey } = parseCurve(edge);
    expect(c2y).toBe(ey);
    expect(expectChordAlignment(edge)).toBeGreaterThan(15 * Math.PI / 180);
  });

  it('keeps straight horizontal and stacked routes on axis in both directions', () => {
    const side = box('side', 600, 40);
    const below = box('below', 150, 550);
    const [branch] = route(root, below, left);
    for (const [edge, angle] of [
      [route(root, side)[0], 0], [route(side, root)[0], Math.PI],
      [route(root, below)[0], Math.PI / 2], [route(below, root)[0], -Math.PI / 2],
      [branch, Math.PI / 2],
    ] as const) {
      expect(angleDifference(expectChordAlignment(edge), angle)).toBeLessThan(0.01);
    }
    expect(parseCurve(branch)).toMatchObject({ sx: 200, c1x: 200, c2x: 200, ex: 200 });
  });

  it('uses the full stroke when less than 16px remain between anchors', () => {
    const [short] = route(root, box('close', 154, 138));
    expect(angleDifference(expectChordAlignment(short), Math.atan2(8, 4))).toBeLessThan(0.01);
  });

  it('keeps finite, non-collapsed strokes for coincident anchors and overlapping boxes', () => {
    const point = box('point', 0, 0, 'ai', 0, 0);
    const touching = box('touching', 150, 130);
    const [atFork] = route(root, box('atFork', 150, 148), right);
    const [nearFork] = route(root, box('nearFork', 170, 148), right);
    const routes = [
      ...route(point, { ...point, id: 'samePoint' }),
      ...route(root, { ...root, id: 'sameBox' }),
      ...route(root, box('overlap', 120, 95)),
      ...route(root, touching), ...route(touching, root),
      ...route(root, box('side', 304, 40)),
      ...route(root, box('fractional', 150.01, 130.02)),
      atFork, nearFork,
    ];
    for (const edge of routes) {
      const { sx, sy, ex, ey } = parseCurve(edge);
      expect([sx, sy]).not.toEqual([ex, ey]);
      expect([edge.labelX, edge.labelY].every(Number.isFinite)).toBe(true);
      expectChordAlignment(edge);
    }
  });

  it('avoids doubling back when facing anchors barely clear or cross each other', () => {
    for (const x of [280, 303, 305]) {
      const [edge] = route(root, box('side', x, 40));
      const { sx, c1x, c2x, ex } = parseCurve(edge);
      const direction = Math.sign(ex - sx);
      expect(direction * (c1x - sx)).toBeGreaterThanOrEqual(0);
      expect(direction * (c2x - c1x)).toBeGreaterThanOrEqual(0);
      expect(direction * (ex - c2x)).toBeGreaterThanOrEqual(0);
      expectChordAlignment(edge);
    }
    const tall = box('tall', 0, 0, 'item', 200, 280);
    const [overlap] = route(tall, { ...tall, id: 'overlap', x: 10, y: 100 });
    expectChordAlignment(overlap);
  });

  it('seeds routed arrows by connection ID even when the curve is identical', () => {
    const [a, b] = computeRoutedEdges(['one', 'two'].map(id => ({ ...edge('root', 'sibling'), id })),
      { root, sibling });
    expect(a.d).toBe(b.d);
    expect(a.arrowHeadD).not.toBe(b.arrowHeadD);
  });
});

describe('shared downward trunks', () => {
  it('uses the nearest child even when it comes last, with labels on each cubic branch', () => {
    const branches = route(root, right, left);
    expect(branches).toMatchObject([
      {
        id: 'root-right', d: 'M 200 126 L 200 170.5 C 200 245.1, 377.2 210.7, 430 314',
        labelX: 295.2, labelY: 231.5, isSharedTrunk: true,
      },
      {
        id: 'root-left', d: 'M 200 126 L 200 170.5 C 200 200.4, 77.1 186.6, 30 228',
        labelX: 132.7, labelY: 194.9, isSharedTrunk: true,
      },
    ]);
    branches.forEach(expectChordAlignment);
    expect(route(root, left, right)).toEqual([branches[1], branches[0]]);
  });

  it.each([
    [166, 144], // Minimum drop of 18
    [176, 147], // 42% of a 50-unit gap
    [326, 172], // Maximum drop of 46
  ])('clamps the common drop for a nearest child at y=%i', (y, trunkY) => {
    const children = [box('a', -600, y), box('b', 150, 520), box('c', 1000, 580)];
    const routes = route(root, ...children);
    expect(routes).toHaveLength(3);
    routes.forEach((branch, i) => {
      expect(branch.isSharedTrunk).toBe(true);
      expect(branch.d.startsWith('M 200 126 L 200 ' + trunkY + ' C ')).toBe(true);
      expectDownwardArrival(branch, children[i]);
    });
  });

  it('includes the exact 20-unit overlap boundary and keeps tight arrivals pointing down', () => {
    const outside = box('outside', -20, 99.99);
    expect(route(root, outside, right).map(r => r.isSharedTrunk)).toEqual([false, false]);
    for (const y of [100, 144, 148]) {
      const tight = box('tight', -20, y);
      const [a, b] = route(root, tight, right);
      expect(a.d).toMatch(/^M 200 126 L 200 144 C /);
      expect(b.d).toMatch(/^M 200 126 L 200 144 C /);
      expectDownwardArrival(a, tight);
      expectDownwardArrival(b, right);
    }
  });

  it('keeps a downward approach when fractional positions round onto the trunk', () => {
    const source = { ...root, y: -59.9 };
    const target = { ...left, y: 68.1 + 0.05 };
    const [branch] = route(source, target, right);
    expect(branch.d).toMatch(/^M 200 46.1 L 200 64.1 C /);
    expectDownwardArrival(branch, target);
  });

  it('keeps interleaved sources independent without grouping siblings or upward edges', () => {
    const note = box('note', 0, 0);
    const above = box('above', 140, -260);
    const boxes = { root, left, right, sibling, note, above };
    const connections = [
      edge('root', 'left'), edge('note', 'right'), edge('root', 'sibling'),
      edge('root', 'above'), edge('note', 'left'), edge('root', 'right'),
    ];
    const snapshot = structuredClone({ connections, boxes });
    const routes = computeRoutedEdges(connections, boxes);
    expect(routes.map(r => r.id)).toEqual(connections.map(c => c.id));
    expect(routes.map(r => r.isSharedTrunk)).toEqual([true, true, false, false, true, true]);
    for (const i of [0, 5]) expect(routes[i].d).toMatch(/^M 200 126 L 200 170\.5 C /);
    for (const i of [1, 4]) expect(routes[i].d).toMatch(/^M 50 64 L 50 110 C /);
    expect(routes[2]).toEqual(route(root, sibling)[0]);
    expect(routes[3]).toEqual(route(root, above)[0]);
    expect(computeRoutedEdges(connections, boxes)).toEqual(routes);
    expect({ connections, boxes }).toEqual(snapshot);
  });

  it('skips missing endpoints before counting children, including inherited property names', () => {
    const boxes = { root, left };
    const missing = [
      edge('root', 'right'), edge('absent', 'left'), edge('root', 'constructor'), edge('__proto__', 'root'),
    ];
    expect(computeRoutedEdges([], boxes)).toEqual([]);
    expect(computeRoutedEdges(missing, boxes)).toEqual([]);
    const routes = computeRoutedEdges([...missing, edge('root', 'left')], boxes);
    expect(routes).toEqual(route(root, left));
    expect(routes[0].isSharedTrunk).toBe(false);
  });
});

describe('individual curves', () => {
  it('stops 4px short of either facing side with symmetric horizontal handles', () => {
    const [forward] = route(root, sibling);
    const [reverse] = route(sibling, root);
    expect(forward).toMatchObject({
      id: 'root-sibling', d: 'M 300 70 C 321.6 70, 374.4 50, 396 50',
      labelX: 348, labelY: 60, isSharedTrunk: false,
    });
    expect(reverse).toMatchObject({
      id: 'sibling-root', d: 'M 400 50 C 378.4 50, 325.6 70, 304 70',
      labelX: 352, labelY: 60, isSharedTrunk: false,
    });
    expectChordAlignment(forward);
    expectChordAlignment(reverse);
  });

  it('bounds the horizontal bend at 18 and 54 when there is room', () => {
    expect(route(root, box('near', 340, 40))[0].d).toBe('M 300 70 C 318 70, 318 70, 336 70');
    expect(route(root, box('far', 1100, 40))[0].d).toBe('M 300 70 C 354 70, 1042 70, 1096 70');
  });

  it('uses center deltas and a strict 0.55 threshold even at an exact tie', () => {
    // The centers are 200 units apart horizontally and 110 units apart vertically.
    expect(route(root, box('tie', 350, 150))[0].d).toMatch(/^M 200 126 C 200 /);
    expect(route(root, box('flat', 350, 149.9))[0].d).toMatch(/^M 300 70 C /);
  });

  it('reverses vertical anchors and tangents for an upward connection', () => {
    const lower = box('lower', 200, 300);
    const [down] = route(root, lower);
    expect(down).toMatchObject({ isSharedTrunk: false, labelX: 225, labelY: 211 });
    expect(down.d).toMatch(/^M 200 126 C 200 /);
    expectDownwardArrival(down, lower);
    const [up] = route(lower, root);
    expect(up).toMatchObject({ isSharedTrunk: false, labelX: 225, labelY: 211 });
    const { c1x, c1y, c2x, c2y, ex, ey } = parseCurve(up);
    expect(up.d).toMatch(/^M 250 296 C /);
    expect(c1x).toBe(250);
    expect(c1y).toBeLessThan(296);
    expect([c2x, ex, ey]).toEqual([200, 200, 126]);
    expect(c2y).toBeGreaterThan(ey);
    expect(angleDifference(expectChordAlignment(up), -Math.PI / 2)).toBeLessThan(5);
  });

  it.each(['ai', 'judgment'] as const)('uses 4-unit bottom clearance for a %s note', kind => {
    const source = box('note', 0, 0, kind);
    expect(route(source, left)[0].d).toMatch(/^M 50 64 C /);
    expect(route(source, left, right)[0].d).toMatch(/^M 50 64 L /);
  });

  it('rounds paths and labels once to tenths with no negative zero or trailing decimal zeros', () => {
    const [edge] = route(box('a', -50.04, -30.03), box('b', -50.03, 121.62));
    expect(edge.d).toBe('M 0 34 C 0 69.1, 0 82.5, 0 117.6');
    expect(edge.labelX).toBe(0);
    expect(edge.labelY).toBe(75.8);
  });
});
