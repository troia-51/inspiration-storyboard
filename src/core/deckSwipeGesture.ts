export type DeckSwipeState =
  | { phase: 'idle' }
  | { phase: 'tracking'; accumX: number; accumY: number; lastEventAt: number }
  | { phase: 'locked'; lockedDirection: -1 | 1; lastEventAt: number };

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
const INTENT_PX = 12;
const REVERSE_FLICK_PX = 14;
const SWIPE_PX = 48;

export function normalizeWheelPixels(delta: number, deltaMode = 0): number {
  if (deltaMode === 1) return delta * 16; // line
  if (deltaMode === 2) return delta * 800; // page
  return delta;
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
  if (continuing && state.phase === 'locked') {
    if (dx === 0 || Math.abs(dx) < Math.abs(dy)) {
      return { state, direction: 0, consume: false };
    }
    const reverse = Math.sign(dx) === -state.lockedDirection && Math.abs(dx) >= REVERSE_FLICK_PX;
    if (!reverse) {
      return { state: { ...state, lastEventAt }, direction: 0, consume: true };
    }
  }

  // A reversal starts a fresh swipe, including the flick that broke the lock.
  const tracking = continuing && state.phase === 'tracking' ? state : null;
  const accumX = (tracking?.accumX ?? 0) + dx;
  const accumY = (tracking?.accumY ?? 0) + dy;
  const x = Math.abs(accumX);
  const y = Math.abs(accumY);
  if ((!tracking && y > x) || (y >= INTENT_PX && y > x * 0.9)) {
    return { state: INITIAL_DECK_SWIPE_STATE, direction: 0, consume: false };
  }

  // Cancel browser history navigation before the swipe is long enough to flip a card.
  const consume = x >= INTENT_PX && x > y * 1.35;
  if (consume && x >= SWIPE_PX) {
    const direction = accumX > 0 ? 1 : -1;
    return { state: { phase: 'locked', lockedDirection: direction, lastEventAt }, direction, consume: true };
  }

  return { state: { phase: 'tracking', accumX, accumY, lastEventAt }, direction: 0, consume };
}
