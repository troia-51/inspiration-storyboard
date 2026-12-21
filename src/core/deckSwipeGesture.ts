interface SwipeMotion {
  accumX: number;
  accumY: number;
  peakSpeed: number;
  peakAbsDx: number;
}

interface PendingSwipe extends SwipeMotion {
  lastSpeed: number | null;
  liftOnsetAbsDx: number;
}

interface LockedSwipe {
  phase: 'locked';
  lockedDirection: -1 | 1;
  lockedAt: number;
  lastEventAt: number;
  peakSpeed: number;
  troughSpeed: number;
  troughAbsDx: number;
  pending: PendingSwipe | null;
}

export type DeckSwipeState =
  | { phase: 'idle' }
  | ({ phase: 'tracking'; lastEventAt: number } & SwipeMotion)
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

const DEFAULT_FRAME_MS = 16;
const TRACKING_GAP_MS = 180;
const LOCK_GAP_MS = 85;
const SAME_DIRECTION_COOLDOWN_MS = 80;
const LIFT_GAP_MS = 40;
const DECAY_RATIO = 0.55;
const INTENT_PX = 12;
const FLICK_PX = 14;
const REACCEL_PX = 14;
const SWIPE_PX = 48;

export function normalizeWheelPixels(delta: number, deltaMode = 0): number {
  if (deltaMode === 1) return delta * 16; // line
  if (deltaMode === 2) return delta * 800; // page
  return delta;
}

function isSpeedSurge(speed: number, trough: number): boolean {
  return speed >= trough * 2 && speed - trough >= 0.5;
}

function confirmsLift(pending: PendingSwipe, absDx: number, speed: number, trough: number): boolean {
  const { liftOnsetAbsDx: onset, lastSpeed } = pending;
  if (absDx > onset) {
    // A small onset needs a clear rise or two growing samples to rule out an isolated bump.
    return (absDx >= onset + 2 || speed > trough) &&
      (onset >= FLICK_PX || absDx >= onset * 1.5 || (lastSpeed !== null && speed >= lastSpeed));
  }
  if (speed < 0.5) return false;
  // Equal deltas should only count if the new push is faster than the pre-pause tail.
  if (absDx === onset) return onset >= FLICK_PX && pending.peakSpeed > trough && speed > trough;
  // A faster cadence can produce smaller deltas. Require a clear speed jump in that case.
  return isSpeedSurge(speed, trough);
}

function updateMomentumLock(
  state: LockedSwipe, dx: number, dy: number, speed: number, lastEventAt: number,
): LockedSwipe | null {
  const absDx = Math.abs(dx);
  const { peakSpeed, troughSpeed, troughAbsDx, pending } = state;
  // The pause could be a lift or missed frames. Keep the distance but wait for a timed sample.
  if (!pending && lastEventAt - state.lastEventAt >= LIFT_GAP_MS) {
    return {
      ...state, lastEventAt,
      pending: { accumX: dx, accumY: dy, peakSpeed: speed, peakAbsDx: absDx, lastSpeed: null, liftOnsetAbsDx: absDx },
    };
  }

  const decayed = troughSpeed <= peakSpeed * DECAY_RATIO;
  const cooled = lastEventAt - state.lockedAt >= SAME_DIRECTION_COOLDOWN_MS;
  const ready = cooled && decayed;
  const riseThreshold = Math.max(troughSpeed * 1.5, troughSpeed + 0.25);
  // Closely spaced timestamps can inflate speed even as displacement shrinks.
  const flickSurge = absDx >= FLICK_PX && isSpeedSurge(speed, troughSpeed) &&
    absDx >= troughAbsDx * 1.5 && absDx - troughAbsDx >= 6;
  if (ready && !pending && flickSurge) return null;

  const rising = speed >= Math.max(troughSpeed * 1.25, troughSpeed + 0.125) &&
    absDx >= Math.max(troughAbsDx * 1.25, troughAbsDx + 1);
  const lift = pending?.liftOnsetAbsDx ? pending : null;
  const sustained = !pending || speed >= (pending.lastSpeed ?? pending.peakSpeed) * 0.9 ||
    (lift?.lastSpeed === null && (absDx >= lift.liftOnsetAbsDx || flickSurge));
  if (sustained && (lift || (ready && rising))) {
    const accumX = (pending?.accumX ?? 0) + dx;
    const reaccelPeakSpeed = Math.max(pending?.peakSpeed ?? 0, speed);
    const reaccelPeakAbsDx = Math.max(pending?.peakAbsDx ?? 0, absDx);
    const confirmed = lift
      ? confirmsLift(lift, absDx, speed, troughSpeed)
      : reaccelPeakSpeed >= riseThreshold && reaccelPeakAbsDx >= Math.max(troughAbsDx * 1.5, troughAbsDx + 2);
    if (cooled && pending && confirmed && Math.abs(accumX) >= REACCEL_PX) return null;

    if (!lift || confirmed || (lift.lastSpeed === null && absDx > lift.liftOnsetAbsDx)) {
      return {
        ...state, lastEventAt,
        pending: {
          accumX, accumY: (pending?.accumY ?? 0) + dy, peakSpeed: reaccelPeakSpeed,
          peakAbsDx: reaccelPeakAbsDx,
          lastSpeed: speed, liftOnsetAbsDx: pending?.liftOnsetAbsDx ?? 0,
        },
      };
    }
  }

  // A rebound during cooldown belongs to the same stroke.
  const restartDecay = speed > peakSpeed || (decayed && speed >= riseThreshold);
  return {
    ...state, lastEventAt, pending: null,
    peakSpeed: Math.max(peakSpeed, speed),
    troughSpeed: restartDecay ? speed : Math.min(troughSpeed, speed),
    troughAbsDx: restartDecay ? absDx : Math.min(troughAbsDx, absDx),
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
  const maxGap = state.phase === 'locked' ? LOCK_GAP_MS : TRACKING_GAP_MS;
  const continuing = gap >= 0 && gap <= maxGap;
  const tracking = continuing && state.phase === 'tracking' ? state : null;
  const absDx = Math.abs(dx);
  const dt = !continuing || (state.phase === 'locked' && !state.pending && gap >= LIFT_GAP_MS)
    ? DEFAULT_FRAME_MS : Math.max(gap, 4);
  const speed = absDx / dt;
  let motion: SwipeMotion | null = tracking;
  if (continuing && state.phase === 'locked') {
    if (dx === 0 || Math.abs(dy) > absDx * 1.5) {
      return { state: state.pending ? { ...state, pending: null } : state, direction: 0, consume: false };
    }
    const sameDirection = Math.sign(dx) === state.lockedDirection;
    if (absDx < Math.abs(dy)) {
      const bend = { ...state, lastEventAt, pending: null };
      if (sameDirection) {
        const distance = Math.hypot(dx, dy);
        bend.troughSpeed = Math.min(state.troughSpeed, distance / dt);
        bend.troughAbsDx = Math.min(state.troughAbsDx, distance);
      }
      return { state: bend, direction: 0, consume: false };
    }
    if (sameDirection) {
      const lock = updateMomentumLock(state, dx, dy, speed, lastEventAt);
      if (lock) return { state: lock, direction: 0, consume: true };
      motion = state.pending;
    } else if (absDx < FLICK_PX) {
      return { state: { ...state, lastEventAt, pending: null }, direction: 0, consume: true };
    }
  }

  const accumX = (motion?.accumX ?? 0) + dx;
  const accumY = (motion?.accumY ?? 0) + dy;
  const peakSpeed = Math.max(motion?.peakSpeed ?? 0, speed);
  const peakAbsDx = Math.max(motion?.peakAbsDx ?? 0, absDx);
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
        peakSpeed, troughSpeed: absDx > 0 ? speed : peakSpeed,
        troughAbsDx: absDx > 0 ? absDx : peakAbsDx, pending: null,
      },
      direction, consume: true,
    };
  }

  return { state: { phase: 'tracking', accumX, accumY, peakSpeed, peakAbsDx, lastEventAt }, direction: 0, consume };
}
