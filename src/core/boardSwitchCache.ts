const MAX_BOARDS = 32;
const STAGE_TOLERANCE_PX = 24;

// Map iteration order runs from least to most recently used.
function rememberBoard<T>(boards: Map<string, T>, boardId: string, value: T): T {
  boards.delete(boardId);
  boards.set(boardId, value);
  if (boards.size > MAX_BOARDS) boards.delete(boards.keys().next().value!);
  return value;
}

export type NodeHeights = Readonly<Record<string, number>>;

const EMPTY_HEIGHTS: NodeHeights = Object.freeze(Object.create(null));

function copyHeights(heights: NodeHeights): Record<string, number> {
  return Object.assign(Object.create(null), heights);
}

export class HeightCache {
  private readonly boards = new Map<string, NodeHeights>();

  /** An unmeasured board opens with an empty snapshot. Reads also prune deleted nodes. */
  get(boardId: string, liveNodeIds: Iterable<string>): NodeHeights {
    if (!this.boards.has(boardId)) return EMPTY_HEIGHTS;
    return this.merge(boardId, EMPTY_HEIGHTS, liveNodeIds);
  }

  set(boardId: string, heights: NodeHeights): void {
    rememberBoard(this.boards, boardId, Object.freeze(copyHeights(heights)));
  }

  merge(boardId: string, partialHeights: NodeHeights, liveNodeIds: Iterable<string>): NodeHeights {
    const saved = this.boards.get(boardId) ?? EMPTY_HEIGHTS;
    const live: ReadonlySet<string> = liveNodeIds instanceof Set ? liveNodeIds : new Set(liveNodeIds);
    let updated: Record<string, number> | undefined;
    for (const id of Object.keys(saved)) {
      if (!live.has(id)) {
        updated ??= copyHeights(saved);
        delete updated[id];
      }
    }
    for (const id of Object.keys(partialHeights)) {
      if (live.has(id) && partialHeights[id] !== saved[id]) {
        updated ??= copyHeights(saved);
        updated[id] = partialHeights[id];
      }
    }
    return rememberBoard(this.boards, boardId, updated ? Object.freeze(updated) : saved);
  }

  delete(boardId: string): boolean {
    return this.boards.delete(boardId);
  }

  clear(): void {
    this.boards.clear();
  }
}

export interface CachedViewport {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly userTouched: boolean;
  readonly stageWidth: number;
  readonly stageHeight: number;
}

export class ViewportCache {
  private readonly boards = new Map<string, CachedViewport>();

  /** A miss signals that the caller should compute the board's opening fit. */
  get(boardId: string, currentStageWidth: number, currentStageHeight: number): CachedViewport | undefined {
    const saved = this.boards.get(boardId);
    if (!saved || !Number.isFinite(currentStageWidth) || !Number.isFinite(currentStageHeight) ||
      Math.abs(saved.stageWidth - currentStageWidth) > STAGE_TOLERANCE_PX ||
      Math.abs(saved.stageHeight - currentStageHeight) > STAGE_TOLERANCE_PX) return undefined;
    return rememberBoard(this.boards, boardId, saved);
  }

  set(boardId: string, { x, y, scale, userTouched, stageWidth, stageHeight }: CachedViewport): void {
    if (![x, y, scale, stageWidth, stageHeight].every(Number.isFinite) || scale <= 0) {
      this.delete(boardId);
      return;
    }
    rememberBoard(this.boards, boardId, Object.freeze({ x, y, scale, userTouched, stageWidth, stageHeight }));
  }

  delete(boardId: string): boolean {
    return this.boards.delete(boardId);
  }

  clear(): void {
    this.boards.clear();
  }
}

export function shouldCommitHeightPatch(prev: NodeHeights, next: NodeHeights, partial: boolean, tolerancePx = 2): boolean {
  const ids = Object.keys(next);
  if (!partial && ids.length !== Object.keys(prev).length) return true;
  return ids.some(id => {
    const previousHasId = Object.hasOwn(prev, id);
    if (!partial && !previousHasId) return true;
    const before = previousHasId ? prev[id] : 0;
    const delta = Math.abs(next[id] - before);
    return delta > 0 && delta >= tolerancePx;
  });
}

export function resolveEagerProjectIndex(
  scrollLeft: number, clientWidth: number, count: number, currentIdx: number, hysteresis = 0.08,
): number {
  if (!Number.isFinite(count) || count < 2 || !Number.isFinite(currentIdx)) return 0;
  const last = Math.trunc(count) - 1;
  const current = Math.max(0, Math.min(last, Math.trunc(currentIdx)));
  if (!Number.isFinite(scrollLeft) || !Number.isFinite(clientWidth) || clientWidth <= 0 ||
    !Number.isFinite(hysteresis)) return current;

  const position = Math.max(0, Math.min(last, scrollLeft / clientWidth));
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const midpoint = lower + 0.5;
  const margin = Math.max(0, Math.min(0.5, hysteresis));
  if (position >= midpoint + margin) return upper;
  if (position <= midpoint - margin) return lower;
  // Inside the band, keep the active page or its nearest neighbour after a multi-page fling.
  return Math.max(lower, Math.min(upper, current));
}

interface PendingFrame {
  callback: () => void;
  handle?: number;
}

/** Run outside the frame that presents the canvas. Cancel both stages on teardown. */
export function afterPaint(run: () => void) {
  let timer: number | undefined;
  const frame = typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function'
    ? requestAnimationFrame(() => { timer = window.setTimeout(run, 0); })
    : undefined;
  if (frame === undefined) timer = window.setTimeout(run, 0);
  return () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    if (timer !== undefined) window.clearTimeout(timer);
  };
}

/** Each frame runs the latest scheduled callback. flush() runs pending work immediately. */
export function createFrameCoalescer(scheduleRaf: (callback: () => void) => number, cancelRaf: (handle: number) => void) {
  let pending: PendingFrame | undefined;

  function cancel(): void {
    const frame = pending;
    pending = undefined;
    if (frame?.handle !== undefined) cancelRaf(frame.handle);
  }

  return {
    schedule(callback: () => void): void {
      if (pending) {
        pending.callback = callback;
        return;
      }
      const frame: PendingFrame = { callback };
      pending = frame;
      try {
        frame.handle = scheduleRaf(() => {
          if (pending !== frame) return;
          pending = undefined;
          frame.callback();
        });
      } catch (error) {
        if (pending === frame) pending = undefined;
        throw error;
      }
    },
    flush(): void {
      const callback = pending?.callback;
      cancel();
      callback?.();
    },
    cancel,
  };
}
