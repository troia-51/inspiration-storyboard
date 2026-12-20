import { describe, expect, it, vi } from 'vitest';
import {
  createFrameCoalescer, HeightCache, resolveEagerProjectIndex, shouldCommitHeightPatch, ViewportCache,
  type CachedViewport,
} from '../src/core/boardSwitchCache';

const prototypeKeys = ['__proto__', 'constructor', 'toString'];

describe('HeightCache', () => {
  it('opens an unmeasured board with an empty null-prototype record', () => {
    const heights = new HeightCache().get('new', prototypeKeys);
    expect(Object.getPrototypeOf(heights)).toBeNull();
    expect(Object.keys(heights)).toEqual([]);
  });

  it('isolates boards with the same node IDs and replaces a board on a full measurement', () => {
    const cache = new HeightCache();
    const input = { shared: 90, old: 120 };
    const live = ['shared', 'old'];
    cache.set('A', input);
    cache.set('B', { shared: 300 });
    input.shared = 1;
    const first = cache.get('A', live);
    cache.set('A', { shared: 110 });
    expect(cache.get('A', live)).toEqual({ shared: 110 });
    expect(cache.get('B', live)).toEqual({ shared: 300 });
    expect(first).toEqual({ shared: 90, old: 120 });
  });

  it('merges the latest measurements while discarding late observer entries for deleted nodes', () => {
    const cache = new HeightCache();
    const first = cache.merge('A', { keep: 60, resize: 80, deleted: 100 }, ['keep', 'resize', 'deleted']);
    const patch = Object.freeze({ resize: 82, added: 0, deleted: 200 });
    const live = new Set(['keep', 'resize', 'added', 'unmeasured']);
    const merged = cache.merge('A', patch, live);
    expect(merged).toEqual({ keep: 60, resize: 82, added: 0 });
    expect(cache.get('A', [...live, 'deleted'])).toEqual(merged);
    expect(first).toEqual({ keep: 60, resize: 80, deleted: 100 });
    expect(Object.getPrototypeOf(merged)).toBeNull();
  });

  it('prunes on read, so a reused node ID starts without its deleted measurement', () => {
    const cache = new HeightCache();
    cache.set('A', { a: 10, b: 20 });
    expect(cache.get('A', ['b', 'unknown'])).toEqual({ b: 20 });
    expect(cache.get('A', ['a', 'b'])).toEqual({ b: 20 });
    expect(cache.get('A', [])).toEqual({});
    expect(cache.get('A', ['b'])).toEqual({});
  });

  it.each(prototypeKeys)('handles %s as an ordinary board and node ID', id => {
    const cache = new HeightCache();
    const heights = Object.fromEntries([[id, 30]]);
    const patch = Object.fromEntries([[id, 40]]);
    Object.setPrototypeOf(heights, { inherited: 500 });
    Object.setPrototypeOf(patch, { inherited: 600 });
    const live = [...prototypeKeys, 'inherited'];
    cache.set(id, heights);
    const first = cache.get(id, live);
    const updated = cache.merge(id, patch, live);
    expect(Object.entries(first)).toEqual([[id, 30]]);
    expect(Object.entries(updated)).toEqual([[id, 40]]);
    expect(Object.getPrototypeOf(first)).toBeNull();
    expect(Object.getPrototypeOf(updated)).toBeNull();
  });

  it('deletes one board and clears all remaining boards', () => {
    const cache = new HeightCache();
    cache.set('A', { n: 10 });
    cache.set('B', { n: 20 });
    cache.set('C', { n: 30 });
    cache.delete('A');
    expect(cache.get('A', ['n'])).toEqual({});
    expect(cache.get('B', ['n'])).toEqual({ n: 20 });
    cache.clear();
    expect(cache.get('B', ['n'])).toEqual({});
    expect(cache.get('C', ['n'])).toEqual({});
  });

  it('keeps 32 boards and refreshes recency on reads, replacements and merges', () => {
    const cache = new HeightCache();
    for (let i = 0; i < 32; i++) cache.set(String(i), { n: i });
    cache.get('missing', ['n']);
    expect(cache.get('0', ['n']).n).toBe(0);
    cache.set('1', { n: 1 });
    cache.merge('2', { n: 2 }, ['n']);
    cache.set('32', { n: 32 });
    for (let i = 0; i <= 32; i++) {
      expect(cache.get(String(i), ['n'])).toEqual(i === 3 ? {} : { n: i });
    }
  });
});

const viewport: CachedViewport = { x: -190, y: 75, scale: 0.65, userTouched: true, stageWidth: 900, stageHeight: 640 };

describe('ViewportCache', () => {
  it('restores the saved pan, zoom and touch state for each board until deleted', () => {
    const cache = new ViewportCache();
    const input = { ...viewport };
    const fitted = { ...viewport, x: 0, scale: 0.05, userTouched: false };
    cache.set('A', input);
    cache.set('B', fitted);
    input.x = 999;
    expect(cache.get('A', 900, 640)).toEqual(viewport);
    cache.delete('A');
    expect(cache.get('A', 900, 640)).toBeUndefined();
    expect(cache.get('B', 900, 640)).toEqual(fitted);
    cache.set('B', viewport);
    expect(cache.get('B', 900, 640)).toEqual(viewport);
  });

  it.each([[-24, -24], [24, 24], [-24, 24], [24, -24]])(
    'accepts stage deltas of %i px horizontally and %i px vertically', (dx, dy) => {
      const cache = new ViewportCache();
      cache.set('A', viewport);
      expect(cache.get('A', 900 + dx, 640 + dy)).toEqual(viewport);
    },
  );

  it.each([[-24.01, 0], [24.01, 0], [0, -24.01], [0, 24.01]])(
    'requests a new opening fit at stage deltas of %f px and %f px', (dx, dy) => {
      const cache = new ViewportCache();
      cache.set('A', viewport);
      // A successful restore near the limit must not move the saved size baseline.
      expect(cache.get('A', 900 + dx / 2, 640 + dy / 2)).toEqual(viewport);
      expect(cache.get('A', 900 + dx, 640 + dy)).toBeUndefined();
    },
  );

  it.each(['x', 'y', 'scale', 'stageWidth', 'stageHeight'] as const)('rejects non-finite saved %s', field => {
    const cache = new ViewportCache();
    for (const invalid of [NaN, Infinity, -Infinity]) {
      cache.set('A', viewport);
      cache.set('A', { ...viewport, [field]: invalid });
      expect(cache.get('A', 900, 640)).toBeUndefined();
    }
  });

  it.each([0, -1])('rejects a scale of %i', scale => {
    const cache = new ViewportCache();
    cache.set('A', { ...viewport, scale });
    expect(cache.get('A', 900, 640)).toBeUndefined();
  });

  it.each([NaN, Infinity, -Infinity])('requires both current stage dimensions to be finite (%s)', invalid => {
    const cache = new ViewportCache();
    cache.set('A', viewport);
    expect(cache.get('A', invalid, 640)).toBeUndefined();
    expect(cache.get('A', 900, invalid)).toBeUndefined();
  });

  it('keeps prototype-named boards independent', () => {
    const cache = new ViewportCache();
    for (const [x, id] of prototypeKeys.entries()) cache.set(id, { ...viewport, x });
    for (const [x, id] of prototypeKeys.entries()) expect(cache.get(id, 900, 640)?.x).toBe(x);
  });

  it('evicts the least recently restored or saved viewport when adding board 33', () => {
    const cache = new ViewportCache();
    for (let i = 0; i < 32; i++) cache.set(String(i), { ...viewport, x: i });
    expect(cache.get('0', 900, 640)?.x).toBe(0);
    cache.set('1', { ...viewport, x: 1 });
    expect(cache.get('2', 1250, 640)).toBeUndefined();
    cache.set('32', { ...viewport, x: 32 });
    for (let i = 0; i <= 32; i++) {
      expect(cache.get(String(i), 900, 640)?.x).toBe(i === 2 ? undefined : i);
    }
  });
});

describe('shouldCommitHeightPatch', () => {
  it.each([false, true])('commits at the inclusive 2 px threshold in either direction (partial=%s)', partial => {
    const prev = { a: 100, b: 200 };
    expect(shouldCommitHeightPatch(prev, { a: 101.99, b: 198.01 }, partial)).toBe(false);
    expect(shouldCommitHeightPatch(prev, { a: 101, b: 198 }, partial)).toBe(true);
    expect(shouldCommitHeightPatch(prev, { a: 102, b: 201 }, partial)).toBe(true);
  });

  it('treats a changed key count as a commit only for full measurements', () => {
    expect(shouldCommitHeightPatch({ a: 50 }, {}, false)).toBe(true);
    expect(shouldCommitHeightPatch({}, { a: 1 }, false)).toBe(true);
    expect(shouldCommitHeightPatch({ a: 50 }, {}, true)).toBe(false);
    expect(shouldCommitHeightPatch({ a: 50, b: 25 }, { b: 26 }, true)).toBe(false);
    expect(shouldCommitHeightPatch({}, {}, false)).toBe(false);
  });

  it('compares newly measured IDs against zero, including when a full snapshot replaces one ID', () => {
    expect(shouldCommitHeightPatch({}, { added: 1 }, true)).toBe(false);
    expect(shouldCommitHeightPatch({}, { added: 2 }, true)).toBe(true);
    expect(shouldCommitHeightPatch({ old: 50 }, { added: 50 }, false)).toBe(true);
  });

  it('accepts fractional tolerances and skips identical values even at zero tolerance', () => {
    const prev = { a: 40 };
    expect(shouldCommitHeightPatch(prev, { a: 40.25 }, true, 0.5)).toBe(false);
    expect(shouldCommitHeightPatch(prev, { a: 39.5 }, true, 0.5)).toBe(true);
    expect(shouldCommitHeightPatch(prev, prev, true, 0)).toBe(false);
    expect(shouldCommitHeightPatch(prev, { a: 40.1 }, true, 0)).toBe(true);
  });

  it.each(prototypeKeys)('compares only own measurements for %s', id => {
    const prev = Object.fromEntries([[id, 30]]);
    expect(shouldCommitHeightPatch({}, prev, true)).toBe(true);
    expect(shouldCommitHeightPatch(prev, Object.fromEntries([[id, 29]]), true)).toBe(false);
    expect(shouldCommitHeightPatch(prev, Object.fromEntries([[id, 32]]), true)).toBe(true);
    const inherited = Object.create(prev);
    expect(shouldCommitHeightPatch(inherited, prev, true)).toBe(true);
    expect(shouldCommitHeightPatch({}, inherited, false)).toBe(false);
  });
});

describe('resolveEagerProjectIndex', () => {
  it('switches at 58% going forward and 42% going back, staying stable through midpoint jitter', () => {
    let active = 0;
    const positions = [49, 51, 57.99, 58, 55, 49, 51, 42.01, 42, 51, 58];
    const indices = positions.map(scrollLeft => {
      active = resolveEagerProjectIndex(scrollLeft, 100, 3, active);
      return active;
    });
    expect(indices).toEqual([0, 0, 0, 1, 1, 1, 1, 1, 0, 0, 1]);
  });

  it('can skip several pages in one frame and respects the destination midpoint in either direction', () => {
    expect(resolveEagerProjectIndex(3.51 * 320, 320, 6, 0)).toBe(3);
    expect(resolveEagerProjectIndex(3.51 * 320, 320, 6, 5)).toBe(4);
    expect(resolveEagerProjectIndex(3.6 * 320, 320, 6, 0)).toBe(4);
    expect(resolveEagerProjectIndex(1.4 * 320, 320, 6, 5)).toBe(1);
    expect(resolveEagerProjectIndex(320, 320, 6, 5)).toBe(1);
  });

  it('uses a configurable midpoint margin between zero and half a page', () => {
    expect(resolveEagerProjectIndex(139, 200, 3, 0, 0.2)).toBe(0);
    expect(resolveEagerProjectIndex(140, 200, 3, 0, 0.2)).toBe(1);
    expect(resolveEagerProjectIndex(61, 200, 3, 1, 0.2)).toBe(1);
    expect(resolveEagerProjectIndex(60, 200, 3, 1, 0.2)).toBe(0);
    expect(resolveEagerProjectIndex(100, 200, 3, 0, 0)).toBe(1);
    expect(resolveEagerProjectIndex(99, 200, 3, 1, -1)).toBe(0);
    expect(resolveEagerProjectIndex(199, 200, 3, 0, 1)).toBe(0);
    expect(resolveEagerProjectIndex(200, 200, 3, 0, 1)).toBe(1);
  });

  it('clamps overscroll, handles an empty project list and keeps a valid index while layout is unavailable', () => {
    expect(resolveEagerProjectIndex(-80, 300, 4, 2)).toBe(0);
    expect(resolveEagerProjectIndex(5000, 300, 4, 0)).toBe(3);
    for (const count of [-1, 0, 1]) expect(resolveEagerProjectIndex(500, 300, count, 2)).toBe(0);
    expect(resolveEagerProjectIndex(500, 0, 4, 2)).toBe(2);
    expect(resolveEagerProjectIndex(500, -10, 4, 99)).toBe(3);
    expect(resolveEagerProjectIndex(500, 0, 4, -1)).toBe(0);
  });

  it.each([NaN, Infinity, -Infinity])('keeps non-finite inputs (%s) out of the active index', invalid => {
    expect(resolveEagerProjectIndex(invalid, 300, 4, 2)).toBe(2);
    expect(resolveEagerProjectIndex(0, invalid, 4, 2)).toBe(2);
    expect(resolveEagerProjectIndex(0, 300, invalid, 2)).toBe(0);
    expect(resolveEagerProjectIndex(900, 300, 4, invalid)).toBe(0);
    expect(resolveEagerProjectIndex(0, 300, 4, 2, invalid)).toBe(2);
  });
});

function manualFrames() {
  let nextHandle = 0;
  const queue = new Map<number, () => void>();
  const scheduleRaf = vi.fn((callback: () => void) => {
    const handle = nextHandle++;
    queue.set(handle, callback);
    return handle;
  });
  const cancelRaf = vi.fn((handle: number) => { queue.delete(handle); });
  const coalescer = createFrameCoalescer(scheduleRaf, cancelRaf);
  function advanceFrame() {
    for (const [handle, callback] of [...queue]) {
      if (queue.delete(handle)) callback();
    }
  }
  return { coalescer, scheduleRaf, cancelRaf, advanceFrame };
}

describe('createFrameCoalescer', () => {
  it('runs only the latest callback in each burst on the next animation frame', () => {
    const { coalescer, scheduleRaf, advanceFrame } = manualFrames();
    const first = vi.fn(), latest = vi.fn();
    coalescer.schedule(first);
    coalescer.schedule(latest);
    coalescer.schedule(latest);
    expect(scheduleRaf).toHaveBeenCalledTimes(1);
    expect(latest).not.toHaveBeenCalled();
    advanceFrame();
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
    coalescer.schedule(first);
    advanceFrame();
    advanceFrame();
    expect(first).toHaveBeenCalledTimes(1);
    expect(latest).toHaveBeenCalledTimes(1);
  });

  it.each(['cancel', 'flush'] as const)('%s releases the handle and a late frame cannot consume newer work', cleanup => {
    const { coalescer, scheduleRaf, cancelRaf, advanceFrame } = manualFrames();
    const old = vi.fn(), latest = vi.fn(), next = vi.fn();
    coalescer.schedule(old);
    coalescer.schedule(latest);
    const lateFrame = scheduleRaf.mock.calls[0][0];
    coalescer[cleanup]();
    coalescer.flush();
    coalescer.cancel();
    expect(cancelRaf.mock.calls).toEqual([[0]]);
    expect(old).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(cleanup === 'flush' ? 1 : 0);
    coalescer.schedule(next);
    lateFrame();
    expect(next).not.toHaveBeenCalled();
    advanceFrame();
    expect(next).toHaveBeenCalledTimes(1);
    expect(latest).toHaveBeenCalledTimes(cleanup === 'flush' ? 1 : 0);
  });

  it.each(['frame', 'flush'])('defers work queued from inside a %s callback until the next frame', mode => {
    const { coalescer, advanceFrame } = manualFrames();
    const next = vi.fn();
    coalescer.schedule(() => coalescer.schedule(next));
    if (mode === 'flush') coalescer.flush();
    else advanceFrame();
    expect(next).not.toHaveBeenCalled();
    advanceFrame();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('can schedule again after a scheduler failure or a callback exception', () => {
    const { coalescer, scheduleRaf, advanceFrame } = manualFrames();
    const next = vi.fn();
    scheduleRaf.mockImplementationOnce(() => { throw new Error('scheduler failed'); });
    expect(() => coalescer.schedule(next)).toThrow('scheduler failed');
    coalescer.flush();
    expect(next).not.toHaveBeenCalled();
    coalescer.schedule(() => { throw new Error('callback failed'); });
    expect(advanceFrame).toThrow('callback failed');
    coalescer.schedule(next);
    advanceFrame();
    expect(next).toHaveBeenCalledTimes(1);
  });
});
