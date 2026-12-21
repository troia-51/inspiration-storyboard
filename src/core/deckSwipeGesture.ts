interface LockedSwipe {
  phase: 'locked';
  lockedDirection: -1 | 1;
  lockedAt: number;
  lastEventAt: number;
  peakAbsDx: number;
  troughAbsDx: number;
  reaccelAccumX: number;
  reaccelAccumY: number;
  lastReaccelAbsDx: number;
  reaccelPeakAbsDx: number;
}

const EMPTY_REACCEL = {
  reaccelAccumX: 0, reaccelAccumY: 0, lastReaccelAbsDx: 0, reaccelPeakAbsDx: 0,
};

export type DeckSwipeState =
  | { phase: 'idle' }
  | { phase: 'tracking'; accumX: number; accumY: number; peakAbsDx: number; lastEventAt: number }
  | LockedSwipe;

export const INITIAL_DECK_SWIPE_STATE: DeckSwipeState = { phase: 'idle' };

export interface DeckWheelSample {
  timeStamp: number;
  deltaX: number;
  deltaY: number;
  deltaMode?: number;
  ctrlKey?: boolean;
}

interface DeckSwipeStep {
  state: DeckSwipeState;
  direction: -1 | 0 | 1;
  consume: boolean;
}

const QUIET_GAP_MS = 180;
const SAME_DIRECTION_COOLDOWN_MS = 120;
const LIFT_GAP_MS = 40;
const QUIET_TAIL_PX = 10;
const INTENT_PX = 12;
const FLICK_PX = 14;
const REACCEL_PX = 18;
const SWIPE_PX = 48;

export function normalizeWheelPixels(delta: number, deltaMode = 0): number {
  if (deltaMode === 1) return delta * 16; // line
  if (deltaMode === 2) return delta * 800; // page
  return delta;
}

function updateMomentumLock(state: LockedSwipe, dx: number, dy: number, lastEventAt: number): LockedSwipe | null {
  const absDx = Math.abs(dx);
  const { peakAbsDx: peak, troughAbsDx: trough } = state;
  const decayed = trough <= QUIET_TAIL_PX && trough <= peak * 0.5;
  const ready = decayed && lastEventAt - state.lockedAt >= SAME_DIRECTION_COOLDOWN_MS;
  const surge = absDx >= FLICK_PX && absDx >= trough * 2 && absDx - trough >= 6;
  if (ready) {
    const previous = state.lastReaccelAbsDx;
    const elevatedPx = Math.max(trough * 1.8, trough + 5);
    const elevated = absDx >= elevatedPx;
    const reaccelAccumX = state.reaccelAccumX + dx;
    const sustained = elevated && previous >= elevatedPx && Math.abs(reaccelAccumX) >= REACCEL_PX;
    const heldRise = Math.abs(state.reaccelAccumX) >= REACCEL_PX && absDx >= previous;
    if (surge || sustained || heldRise) return null;

    // A clean lift can start at the old tail speed. Buffer the onset until a rise confirms it.
    const afterLift = lastEventAt - state.lastEventAt >= LIFT_GAP_MS && absDx >= QUIET_TAIL_PX;
    const rising = previous > 0 ? absDx - previous >= 5 : afterLift;
    if (elevated || rising) {
      return {
        ...state, lastEventAt, reaccelAccumX, reaccelAccumY: state.reaccelAccumY + dy,
        lastReaccelAbsDx: absDx, reaccelPeakAbsDx: Math.max(state.reaccelPeakAbsDx, absDx),
      };
    }
  }

  // A burst during cooldown belongs to the first stroke. Wait for it to decay again.
  const restartDecay = !ready && (absDx > peak || (decayed && surge));
  return {
    ...state, lastEventAt, ...EMPTY_REACCEL,
    peakAbsDx: ready ? peak : Math.max(peak, absDx),
    troughAbsDx: restartDecay ? absDx : Math.min(trough, absDx),
  };
}

export function stepDeckSwipe(state: DeckSwipeState, sample: DeckWheelSample): DeckSwipeStep {
  const { timeStamp: lastEventAt, deltaMode } = sample;
  const dx = normalizeWheelPixels(sample.deltaX, deltaMode);
  const dy = normalizeWheelPixels(sample.deltaY, deltaMode);
  if (sample.ctrlKey || !Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(lastEventAt)) {
    return { state, direction: 0, consume: false };
  }

  const gap = state.phase === 'idle' ? Infinity : lastEventAt - state.lastEventAt;
  const continuing = gap >= 0 && gap <= QUIET_GAP_MS;
  const tracking = continuing && state.phase === 'tracking' ? state : null;
  let accumX = (tracking?.accumX ?? 0) + dx;
  let accumY = (tracking?.accumY ?? 0) + dy;
  const absDx = Math.abs(dx);
  let peakAbsDx = Math.max(tracking?.peakAbsDx ?? 0, absDx);
  if (continuing && state.phase === 'locked') {
    if (dx === 0 || absDx < Math.abs(dy)) {
      const lock = state.reaccelAccumX ? { ...state, ...EMPTY_REACCEL } : state;
      return { state: lock, direction: 0, consume: false };
    }
    if (Math.sign(dx) === state.lockedDirection) {
      const lock = updateMomentumLock(state, dx, dy, lastEventAt);
      if (lock) return { state: lock, direction: 0, consume: true };
      accumX += state.reaccelAccumX;
      accumY += state.reaccelAccumY;
      peakAbsDx = Math.max(state.reaccelPeakAbsDx, absDx);
    } else if (absDx < FLICK_PX) {
      return { state: { ...state, lastEventAt, ...EMPTY_REACCEL }, direction: 0, consume: true };
    }
  }

  const x = Math.abs(accumX);
  const y = Math.abs(accumY);
  if ((!tracking && y > x) || (y >= INTENT_PX && y > x * 0.9)) {
    return { state: INITIAL_DECK_SWIPE_STATE, direction: 0, consume: false };
  }

  // Cancel browser history navigation before the swipe is long enough to flip a card.
  const consume = x >= INTENT_PX && x > y * 1.35;
  if (consume && x >= SWIPE_PX) {
    const direction = accumX > 0 ? 1 : -1;
    return {
      state: {
        phase: 'locked', lockedDirection: direction, lockedAt: lastEventAt, lastEventAt,
        peakAbsDx, troughAbsDx: absDx, ...EMPTY_REACCEL,
      },
      direction, consume: true,
    };
  }

  return { state: { phase: 'tracking', accumX, accumY, peakAbsDx, lastEventAt }, direction: 0, consume };
}
