import { describe, expect, it, vi } from 'vitest';
import { buildTornEdgePath, buildWobblyFramePath, createInkBurst } from '../src/core/tactileEngine';

type Point = [number, number];

// Parse the absolute SVG subset used here. Bounding every control point also bounds each cubic.
function contours(path: string, width: number, height: number): Point[][] {
  const tokens = path.split(/\s+/);
  const loops: Point[][] = [];
  let loop: Point[] | undefined;
  for (let i = 0; i < tokens.length;) {
    const command = tokens[i++];
    if (command === 'M') {
      expect(loop).toBeUndefined();
      loop = [];
    }
    if (!loop) throw new Error('Expected a move before drawing');
    if (command === 'Z') {
      expect(loop.length).toBeGreaterThan(2);
      loops.push(loop);
      loop = undefined;
      continue;
    }
    if (!['M', 'L', 'C'].includes(command)) throw new Error(`Unexpected SVG command ${command}`);
    for (let j = 0; j < (command === 'C' ? 3 : 1); j++) {
      const x = Number(tokens[i++]), y = Number(tokens[i++]);
      if (!(x >= 0 && x <= width + 0.001 && y >= 0 && y <= height + 0.001)) {
        throw new Error(`Invalid point (${x}, ${y}) for ${width} × ${height}`);
      }
      loop.push([x, y]);
    }
  }
  expect(loop).toBeUndefined();
  return loops;
}

describe('seeded SVG geometry', () => {
  const drawings = {
    frame: (w: number, h: number, seed: number) => buildWobblyFramePath(w, h, 12, seed, 1.5),
    tear: buildTornEdgePath,
  };

  for (const [name, draw] of Object.entries(drawings)) {
    it(`${name} replays the same seed independently of call order`, () => {
      const paths = [0, 1, 2, -7, 4321].map(seed => draw(220, 94, seed));
      expect(new Set(paths).size).toBe(paths.length);
      createInkBurst(8, 10, 999);
      expect(draw(220, 94, 1)).toBe(paths[1]);
      expect(draw(220, 94, -7.2)).toBe(paths[3]);
      expect(draw(220, 94, 2147483647)).toBe(paths[1]);
      expect(draw(220, 94, NaN)).toBe(paths[0]);
      expect(draw(220, 94, Infinity)).toBe(paths[0]);
    });

    it(`${name} closes within narrow, fractional and very large bounds with bounded sampling`, () => {
      for (const [w, h] of [
        [Number.MIN_VALUE, 1], [1, 1], [3.5, 80], [90, 2.25], [241, 145],
        [1e7, 1e7], [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
      ]) {
        const path = draw(w, h, 587);
        expect(path.length).toBeLessThan(150_000);
        expect(contours(path, w, h)).toHaveLength(1);
      }
    });

    it(`${name} skips invalid and unmeasured boxes`, () => {
      for (const bad of [0, -1, Infinity, -Infinity, NaN, Number.MAX_VALUE]) {
        expect(draw(bad, 60, 5)).toBe('');
        expect(draw(80, bad, 5)).toBe('');
      }
    });
  }

  it('preserves sample marks from the lab for seed 1', () => {
    expect(buildWobblyFramePath(12, 8, 0, 1)).toMatch(/^M 0\.667 0\.667 C 2\.444 0\.667 4\.222 1\.007 6 1\.007 /);
    expect(buildTornEdgePath(12, 8, 1)).toBe('M 0 0 L 12 0 L 12 8 L 8.931 7.366 L 5.624 7.208 L 3.245 7.255 L 0 8 Z');
  });

  it('honours the radius limit and eliminates wobble at zero roughness', () => {
    const clean = buildWobblyFramePath(160, 80, 10, 17, 0);
    expect(clean).toMatch(/^M 10 0 /);
    expect(clean.match(/ C /g)).toHaveLength(4);
    for (const roughness of [0, -1, Infinity, NaN]) {
      expect(buildWobblyFramePath(160, 80, 10, 99, roughness)).toBe(clean);
    }
    expect(buildWobblyFramePath(160, 80, 200, 1, 0)).toBe(buildWobblyFramePath(160, 80, 40, 1, 0));
    expect(buildWobblyFramePath(160, 80, NaN, 1, 0)).toBe('M 0 0 L 160 0 L 160 80 L 0 80 L 0 0 Z');
    const ink = buildWobblyFramePath(160, 80, 10, 17, 1);
    expect(ink.match(/ C /g)?.length).toBeGreaterThan(4);
    expect(ink).not.toBe(buildWobblyFramePath(160, 80, 10, 17, 2));
    expect(contours(buildWobblyFramePath(10, 10, 50, 0, 1000), 10, 10)).toHaveLength(1);
  });

  it('tears only the bottom edge, with irregular teeth ordered right to left', () => {
    const [paper] = contours(buildTornEdgePath(200, 80, 82), 200, 80);
    expect(paper.slice(0, 3)).toEqual([[0, 0], [200, 0], [200, 80]]);
    expect(paper.at(-1)).toEqual([0, 80]);
    for (let i = 3; i < paper.length; i++) {
      expect(paper[i][0]).toBeLessThan(paper[i - 1][0]);
      expect(paper[i][1]).toBeGreaterThanOrEqual(70);
    }
    expect(new Set(paper.slice(2).map(p => p[1])).size).toBeGreaterThan(12);
  });

  it('uses no ambient randomness across paths and ink bursts', () => {
    const random = vi.spyOn(Math, 'random');
    try {
      for (const draw of Object.values(drawings)) draw(160, 80, 7);
      createInkBurst(0, 0, 7);
      expect(random).not.toHaveBeenCalled();
    } finally {
      random.mockRestore();
    }
  });
});

describe('createInkBurst', () => {
  it('matches the Park–Miller sequence after two warm-up draws', () => {
    const [p] = createInkBurst(0, 0, 1, 1);
    const turns = 1 + Math.atan2(p.vy, p.vx) / (2 * Math.PI);
    expect(turns).toBeCloseTo((1622650073 - 1) / 2147483646, 14);
    expect(Math.hypot(p.vx, p.vy)).toBeCloseTo(70 + 165 * (984943658 - 1) / 2147483646, 10);
  });

  it('replays a local burst and translates only its origins', () => {
    const burst = createInkBurst(10, 20, 7);
    expect(burst).toHaveLength(12);
    expect(createInkBurst(10, 20, 8)).not.toEqual(burst);
    expect(createInkBurst(10, 20, 7)).toEqual(burst);
    expect(createInkBurst(-5, 40, 7)).toEqual(burst.map(p => ({ ...p, x: -5, y: 40 })));
    expect(createInkBurst(NaN, Infinity, 7)).toEqual(createInkBurst(0, 0, 7));
    expect(createInkBurst(0, 0, NaN)).toEqual(createInkBurst(0, 0, 0));
  });

  it('launches both ink and stars, one particle per angular sector with bounded motion', () => {
    const burst = createInkBurst(42, 90, 27, 40);
    expect(burst).toHaveLength(40);
    expect(new Set(burst.map(p => p.type))).toEqual(new Set(['ink', 'star']));
    for (const [i, p] of burst.entries()) {
      const angle = Math.atan2(p.vy, p.vx) / (2 * Math.PI);
      expect(Math.floor((angle < 0 ? angle + 1 : angle) * burst.length)).toBe(i);
      expect([p.x, p.y]).toEqual([42, 90]);
      expect(Math.hypot(p.vx, p.vy)).toBeGreaterThanOrEqual(70);
      expect(Math.hypot(p.vx, p.vy)).toBeLessThan(235);
      expect(p.radius).toBeGreaterThanOrEqual(p.type === 'star' ? 2.5 : 0.7);
      expect(p.radius).toBeLessThan(p.type === 'star' ? 5 : 2.5);
      expect(p.rotation).toBeGreaterThanOrEqual(0);
      expect(p.rotation).toBeLessThan(2 * Math.PI);
      expect(Math.abs(p.spin)).toBeLessThanOrEqual(8);
      expect(p.lifetime).toBeGreaterThanOrEqual(0.22);
      expect(p.lifetime).toBeLessThan(0.5);
    }
  });

  it('takes only whole particles and ignores invalid counts', () => {
    for (const n of [0, -1, Infinity, NaN, 100_001, Number.MAX_VALUE]) expect(createInkBurst(0, 0, 1, n)).toEqual([]);
    expect(createInkBurst(0, 0, 1, 5.5)).toHaveLength(5);
  });
});
