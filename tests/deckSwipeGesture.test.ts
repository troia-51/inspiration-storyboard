// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EvidenceDrawer } from '../src/components/EvidenceDrawer';
import {
  INITIAL_DECK_SWIPE_STATE, normalizeWheelPixels, stepDeckSwipe,
  type DeckSwipeState, type DeckWheelSample,
} from '../src/core/deckSwipeGesture';
import { INITIAL_DECK_ORDER, stepDeckCard } from '../src/core/indexDeck';
import { createBoard } from '../src/core/store';
import type { InboxItem } from '../src/core/types';

const cycles = [
  { swipe: 'right to left', sign: 1, fronts: ['source', 'ai', 'cuts', 'source'] },
  { swipe: 'left to right', sign: -1, fronts: ['source', 'cuts', 'ai', 'source'] },
] as const;

function sample(timeStamp: number, deltaX: number, deltaY = 0): DeckWheelSample {
  return { timeStamp, deltaX, deltaY };
}

function ticks(deltas: number[], interval = 16, start = 0) {
  return deltas.map((dx, i) => sample(start + i * interval, dx));
}

function repeatSwipe(deltas: number[], interval: number, gap: number, count = 3) {
  const period = (deltas.length - 1) * interval + gap;
  return Array.from({ length: count }, (_, i) => ticks(deltas, interval, i * period)).flat();
}

const decay60Hz = [25, 45, 70, 50, 36, 24, 18];
const drag120Hz = [12, 16, 20, 19, 18, 17, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 4];

const trackpadCases = [
  {
    name: 'A: crisp flicks with a short tail',
    events: repeatSwipe([12, 20, 24, 18, 12], 16, 120),
    flipTimes: [32, 216, 400],
  },
  {
    name: 'B: fast flicks after a 45 to 12px decay',
    events: repeatSwipe([20, 35, 45, 30, 20, 14, 12], 16, 50),
    flipTimes: [16, 162, 308],
  },
  {
    name: 'C: continuous 60Hz flicks without a lift',
    events: repeatSwipe([55, 65, 54, 39, 26, 18, 10, 6, 3, 1], 16, 16),
    flipTimes: [0, 160, 320],
  },
  {
    name: 'D: steady drags without a tail',
    events: repeatSwipe([12, 14, 14, 14, 12], 16, 90),
    flipTimes: [48, 202, 356],
  },
  {
    name: 'E: second flick 82ms after the first flip',
    events: repeatSwipe([25, 30, 15, 5], 8, 66, 2),
    flipTimes: [8, 98],
  },
  {
    name: 'F: gentle 120Hz swipe over a 4px tail without a lift',
    events: ticks([...drag120Hz, 6, 8, 10, 10, 9, 8, 6], 8),
    flipTimes: [16, 176],
  },
  {
    name: 'consecutive swipes with 50ms ticks and 75ms between swipes',
    events: repeatSwipe([10, 18, 24, 22, 16, 10, 5, 3, 2, 1, 1], 50, 75),
    flipTimes: [100, 675, 1250],
  },
  {
    name: '60ms lift before a 30px peak has fully decayed to 55%',
    events: [...ticks([22, 30, 26, 22, 18]), ...ticks([20, 35, 45, 30, 20, 14, 12], 16, 124)],
    flipTimes: [16, 140],
  },
  {
    name: '50ms lift with a 16px onset below the 18px trough',
    events: [...ticks([20, 35, 45, 30, 24, 18]), ...ticks([16, 20, 22, 18, 12], 16, 130)],
    flipTimes: [16, 162],
  },
  ...[
    { tail: 1, gap: 56, flick: [55, 45, 35, 25] },
    { tail: 1, gap: 56, flick: [55, 25, 10] },
    { tail: 1, gap: 50, flick: [65, 45, 30] },
    { tail: 10, gap: 55, flick: [45, 30, 20, 12] },
    { tail: 12, gap: 50, flick: [40, 32, 24, 16] },
  ].map(({ tail, gap, flick }) => ({
    name: `confirms a ${flick[0]} to ${flick[1]}px flick on tick two after a ${tail}px tail and ${gap}ms lift`,
    events: [...ticks([55, 40, 25, 16, tail]), ...ticks(flick, 16, 64 + gap)],
    flipTimes: [0, 64 + gap + 16],
  })),
  {
    name: 'a sustained 12 to 14px push below the pre-lift speed keeps its onset distance',
    events: [...ticks([25, 45, 70, 50, 36, 24, 16]), ...ticks([12, 14, 14, 8], 16, 140)],
    flipTimes: [16, 188],
  },
  {
    name: 'steady 4px drag at 120Hz after a 1px tail and 30ms gap',
    events: [...ticks([...drag120Hz, 3, 2, 1], 8), ...ticks(Array(14).fill(4), 8, 182)],
    flipTimes: [16, 278],
  },
  {
    name: 'gradual 120Hz acceleration from a 4px tail',
    events: ticks([...drag120Hz, 5, 6, 7, 7, 7, 7, 6, 6, 5], 8),
    flipTimes: [16, 192],
  },
  {
    name: 'continuous 120Hz ramps without a lift',
    events: repeatSwipe([6, 7, 8, 9, 9, 9, 11, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2.5, 2, 1.5, 1, 1], 8, 8),
    flipTimes: [40, 216, 392],
  },
  {
    name: '60Hz momentum with 56px coalesced over 32ms',
    events: [...ticks([25, 45, 70, 59, 50, 42, 35]), ...ticks([56, 22, 19], 16, 128)],
    flipTimes: [16],
  },
  {
    name: 'decaying 60Hz momentum with 22ms then 10ms between ticks',
    events: [...ticks(decay60Hz), sample(118, 16), sample(128, 15), ...ticks([14, 13, 12, 10, 8], 16, 144)],
    flipTimes: [16],
  },
  {
    name: 'decaying 60Hz momentum with 24ms then 8ms between ticks',
    events: [...ticks(decay60Hz), sample(120, 16), sample(128, 15), ...ticks([13, 11, 10, 8, 6], 16, 144)],
    flipTimes: [16],
  },
  {
    name: 'decaying 120Hz momentum with 12ms then 4ms between ticks',
    events: [
      ...ticks([16, 24, 36, 40, 35, 30, 26, 22, 19, 17, 16, 16, 16], 8),
      sample(108, 15), sample(112, 14), ...ticks([13, 12, 11, 10, 9, 8], 8, 120),
    ],
    flipTimes: [16],
  },
  {
    name: 'decaying 60Hz momentum with a 2ms same-frame flush',
    events: [...ticks([...decay60Hz, 15]), sample(114, 14), ...ticks([13, 12, 10, 8, 6], 16, 128)],
    flipTimes: [16],
  },
  {
    name: 'brisk 120Hz momentum with 33px coalesced over 16ms',
    events: [
      ...ticks([16, 24, 36, 40, 37, 34, 31, 29, 26, 24, 22, 20, 18], 8),
      sample(112, 33), ...ticks([15, 14, 13, 12, 11, 10, 9, 8, 7, 6], 8, 120),
    ],
    flipTimes: [16],
  },
  {
    name: 'moderate 120Hz momentum with 14px coalesced over 16ms',
    events: [
      ...ticks([12, 16, 20, 16, 15, 14, 13, 12, 11, 10, 9, 8], 8),
      sample(104, 14), ...ticks([7, 6, 6, 5, 5, 5, 4, 4, 3, 3, 2], 8, 112),
    ],
    flipTimes: [16],
  },
  {
    name: 'momentum slowing across a 120Hz to 60Hz switch',
    events: [...ticks([10, 14, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6], 8), ...ticks([11, 10, 9, 8, 7, 6], 16, 104)],
    flipTimes: [24],
  },
  {
    name: '120Hz rebound below the flick threshold during cooldown',
    events: ticks([12, 12, 12, 11, 2, 11, 10, 10, 9, 9, 8, 8, 7, 7, 7, 7, 6, 6, 5, 5, 4, 4, 3, 3], 8),
    flipTimes: [32],
  },
  {
    name: 'steady 10px rebound after locking on a 2px tick',
    events: ticks([24, 16, 7, 2, 10, 10, 10, 10, 10, 10, 10, 10, 10]),
    flipTimes: [48],
  },
  {
    name: '80ms main-thread pause after the flip',
    events: [...ticks([25, 30]), ...ticks([55, 35], 16, 96)],
    flipTimes: [16],
  },
  {
    name: 'coalesced 56px onset followed by decaying momentum after a 48ms pause',
    events: [...ticks([55, 42, 30, 24, 18]), ...ticks([56, 22, 19], 16, 112)],
    flipTimes: [0],
  },
  {
    name: 'decaying momentum with 48ms between all tail ticks',
    events: [...ticks([55, 42, 30, 24, 18]), ...ticks([56, 22, 19], 48, 112)],
    flipTimes: [0],
  },
  {
    name: 'steady 10px momentum after a 56ms pause',
    events: [...ticks([55, 40, 25, 16, 10]), ...ticks([10, 10, 10, 10, 10], 16, 120)],
    flipTimes: [0],
  },
  {
    name: '14 to 15px jitter below a 20px tail after a 44ms pause',
    events: [...ticks([25, 45, 70, 50, 36, 24, 20]), ...ticks([14, 15, 13, 11, 9], 16, 140)],
    flipTimes: [16],
  },
  {
    name: '9 to 10px jitter below a 16px tail after a 44ms pause',
    events: [...ticks([25, 45, 70, 50, 36, 24, 16]), ...ticks([9, 10, 10, 9, 8, 7], 16, 140)],
    flipTimes: [16],
  },
  ...[
    { name: '15 decaying momentum ticks', tail: [83, 72, 61, 50, 39, 30, 22, 16, 11, 7, 4.5, 3, 1.8, 0.9, 0.3] },
    { name: 'quantized jitter and isolated 6px bumps', tail: [65, 39, 20, 11, 5, 3, 2, 3, 2, 1, 2, 1, 6, 1, 6, 1, 6, 1, 0.5] },
    { name: 'one coalesced spike', tail: [65, 50, 36, 24, 15, 10, 15, 8, 6, 4, 4, 4, 4, 3, 2, 1] },
    { name: 'one 16px spike above a 10px trough', tail: [65, 50, 36, 24, 15, 10, 16, 8, 6, 4, 4, 4, 4, 3, 2, 1] },
    { name: '15px spike already decaying at 13px', tail: [65, 50, 36, 24, 15, 10, 15, 13, 11, 9, 7] },
    { name: 'flat momentum', tail: [65, 50, 36, 24, 15, 10, 10, 10, 10, 10, 10] },
  ].map(({ name, tail }) => ({ name, events: ticks([17, 35, ...tail]), flipTimes: [16] })),
];

function sequence(...samples: DeckWheelSample[]) {
  let state: DeckSwipeState = INITIAL_DECK_SWIPE_STATE;
  return samples.map(input => {
    const result = stepDeckSwipe(state, input);
    state = result.state;
    return result;
  });
}

describe('stepDeckSwipe', () => {
  it.each(cycles)('accumulates a $swipe swipe and locks at 48px', ({ sign }) => {
    const [first, second] = sequence(sample(0, sign * 27), sample(12, sign * 21));
    expect(first).toMatchObject({ state: { phase: 'tracking' }, direction: 0 });
    expect(second).toMatchObject({ state: { phase: 'locked' }, direction: sign, consume: true });
  });

  it('consumes clear horizontal intent from 12px but does not flip until 48px', () => {
    const steps = sequence(sample(0, -11, 2), sample(8, -1), sample(16, -35), sample(24, -1));
    expect(steps.map(s => s.consume)).toEqual([false, true, true, true]);
    expect(steps.map(s => s.direction)).toEqual([0, 0, 0, -1]);
    expect(sequence(sample(0, 27, 20))[0].consume).toBe(false);
  });

  it.each(cycles)('cycles through all three cards swiping $swipe', ({ sign, fronts }) => {
    let order = INITIAL_DECK_ORDER;
    const seen = [order[0]];
    for (const { direction } of sequence(...[0, 200, 400].map(t => sample(t, sign * 60)))) {
      if (direction) order = stepDeckCard(order, direction);
      seen.push(order[0]);
    }
    expect(seen).toEqual(fronts);
  });

  describe.each(cycles)('trackpad $swipe', ({ sign }) => {
    it.each(trackpadCases)('$name', ({ events, flipTimes }) => {
      const steps = sequence(...events.map(({ timeStamp, deltaX }) => sample(timeStamp, sign * deltaX)));
      const flips = steps.flatMap(({ direction }, i) => direction ? [[events[i].timeStamp, direction]] : []);
      expect(flips).toEqual(flipTimes.map(time => [time, sign]));
      const lastFlip = events.findIndex(event => event.timeStamp === flipTimes.at(-1));
      for (const step of steps.slice(lastFlip + 1)) {
        expect(step).toMatchObject({ state: { phase: 'locked' }, consume: true });
      }
    });
  });

  it.each([
    {
      hz: 120, jitter: 2, flipAt: 19,
      events: [
        sample(0, 12, 1), sample(7, 23, 2), sample(19, 27, 2), sample(25, 25, 2),
        sample(35, 23, 2), sample(42, 21, 1), sample(50, 20, 1), sample(58, 18, 1),
        sample(65, 17, 1), sample(76, 16, 1), sample(82, 15, 1), sample(94, 14, 1),
        sample(102, 13, 1), sample(108, 12, 1), sample(117, 11, 1), sample(124, 10, 1),
        sample(133, 9, 1),
      ],
    },
    {
      hz: 60, jitter: 4, flipAt: 12.7,
      events: [
        sample(0, 27, -1), sample(12.7, 50, -2), sample(36.9, 59, -2), sample(46.1, 52, -2),
        sample(62.8, 46, -1), sample(87.2, 40, -1), sample(101.7, 36, -1),
        sample(114.2, 31, -1), sample(130.3, 28, -1), sample(153, 24, -1),
      ],
    },
  ])('flips only once as momentum decays at $hz Hz with ±$jitter ms timestamp jitter', ({ events, flipAt }) => {
    const steps = sequence(...events);
    const flips = steps.flatMap(({ direction }, i) => direction ? [[events[i].timeStamp, direction]] : []);
    expect(flips).toEqual([[flipAt, 1]]);
  });

  it.each([
    { swipe: [24, 16, 7, 2], peak: 24 },
    { swipe: [25, 22, 1], peak: 25 },
  ])('recognizes a second swipe when $swipe slows down crossing 48px', ({ swipe, peak }) => {
    const steps = sequence(...ticks([...swipe, 1, 1, 1, 1, 24, 24]));
    expect(steps[swipe.length - 1]).toMatchObject({
      state: { phase: 'locked', peakSpeed: peak / 16, troughSpeed: swipe.at(-1)! / 16 },
    });
    expect(steps.slice(swipe.length - 1).map(s => s.direction)).toEqual([1, 0, 0, 0, 0, 0, 1]);
  });

  it('keeps a nonzero trough and rejects momentum after a vertical correction completes the swipe', () => {
    const [diagonal, correction, ...tail] = sequence(
      sample(0, 50, 38), sample(8, 0, -2),
      ...ticks([13, 12, 11, 10, 9, 8, 8, 7, 7, 6, 6, 5, 5], 16, 24),
    );
    expect(diagonal.direction).toBe(0);
    expect(correction).toMatchObject({ state: { phase: 'locked', peakSpeed: 50 / 16, troughSpeed: 50 / 16 }, direction: 1 });
    for (const step of tail) expect(step).toMatchObject({ state: { phase: 'locked' }, direction: 0, consume: true });
  });

  const gentleSwipe = ticks([8, 8, 8, 8, 8, 8], 8);

  it('counts a gentle onset that narrowly exceeds the previous peak', () => {
    const steps = sequence(
      ...gentleSwipe, ...ticks([7, 6, 5, 4], 16, 56),
      ...ticks([8.5, 16, 24, 24], 8, 120),
    );
    expect(steps.slice(-4).map(s => s.direction)).toEqual([0, 0, 1, 0]);
  });

  it.each([
    { trough: 1, ramp: [3, 6, 9, 12, 14, 10], directions: [0, 0, 0, 0, 0, 1] },
    { trough: 1, ramp: [4, 8, 12, 14, 14], directions: [0, 0, 0, 0, 1] },
    { trough: 10, ramp: [10, 15, 17, 17, 16, 15], directions: [0, 0, 0, 1, 0, 0] },
    { trough: 10, ramp: [10, 15, 13, 12, 10], directions: [0, 0, 0, 1, 0] },
    { trough: 10, ramp: [10, 18, 1, 19], directions: [0, 0, 0, 1] },
  ])('counts a gentle ramp $ramp after a 56ms lift at $trough px', ({ trough, ramp, directions }) => {
    const steps = sequence(
      ...ticks([12, 16, 20, 18, 16, 14, 12, trough], 8),
      ...ticks(ramp, 8, 112),
    );
    expect(steps.slice(-ramp.length).map(s => s.direction)).toEqual(directions);
  });

  it.each([{ gap: 39, direction: 0 }, { gap: 40, direction: 1 }])(
    'counts a start at the 4px trough only after a lift ($gap ms)', ({ gap, direction }) => {
      const steps = sequence(...ticks([55, 30, 16, 8, 4]), ...ticks([4, 7, 8, 9, 10, 10], 8, 64 + gap));
      expect(steps.at(-1)?.direction).toBe(direction);
    },
  );

  it.each([{ onset: 5, direction: 0 }, { onset: 6, direction: 1 }])(
    'requires 14px of rise before a dip ($onset + 8px)', ({ onset, direction }) => {
      const steps = sequence(...ticks([55, 30, 16, 8, 3]), ...ticks([onset, 8, 4, 31], 8, 80));
      expect(steps.slice(-4).map(s => s.direction)).toEqual([0, 0, 0, direction]);
    },
  );

  it('keeps the peak of buffered ticks when the next swipe starts tracking', () => {
    const steps = sequence(
      ...ticks([55, 30, 12, 6, 1]),
      ...ticks([10, 9, 8, 7, 7, 7], 16, 80),
    );
    expect(steps.slice(-6).map(s => s.direction)).toEqual([0, 0, 0, 0, 0, 1]);
    expect(steps.at(-1)?.state).toMatchObject({ phase: 'locked', peakSpeed: 10 / 16 });
  });

  it('waits for a real tick after a lift even if the onset alone exceeds 48px', () => {
    const steps = sequence(...ticks([55, 30, 12, 6, 1]), sample(120, 55), sample(136, 56));
    expect(steps.slice(-2).map(s => s.direction)).toEqual([0, 1]);
  });

  it('counts a smaller but faster follow-up over a quiet tail and waits for the next lift to confirm', () => {
    const steps = sequence(
      ...ticks([55, 30, 12, 6, 1]),
      ...ticks([10, 6, 7, 9, 9, 7], 8, 120),
      ...ticks([6, 6, 5], 16, 176), sample(248, 48), sample(264, 48),
    );
    expect(steps.slice(-11).map(s => s.direction)).toEqual([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  });

  it.each([
    { peak: 65, trough: 1 },
    { peak: 9, trough: 1 },
    { peak: 20, trough: 10 },
  ])('flips on tick three of a 120 Hz ramp after a clean lift ($peak → $trough px)', ({ peak, trough }) => {
    const steps = sequence(
      ...gentleSwipe, ...ticks([peak, peak, peak, trough], 8, 48),
      ...ticks([10, 16, 22, 20], 8, 128),
    );
    expect(steps.slice(-4).map(s => s.direction)).toEqual([0, 0, 1, 0]);
  });

  it.each([
    { peak: 30, trough: 11, direction: 1 },
    { peak: 20, trough: 11, direction: 1 },
    { peak: 16, trough: 9, direction: 0 },
  ])('requires decay to at most 55% of peak without a lift ($peak → $trough px)', ({ peak, trough, direction }) => {
    const steps = sequence(...gentleSwipe, ...ticks([peak, peak, peak, ...Array(7).fill(trough), 55], 8, 48));
    expect(steps.at(-1)?.direction).toBe(direction);
  });

  it.each([
    { tail: [10, 10, 10, 10, 10] },
    { tail: [10, 14, 13, 12, 10] },
    { tail: [10, 14, 13, 12, 12] },
    { tail: [15, 8, 6, 4, 4, 4, 4, 3] },
  ])('requires a confirmed rise after a pause, even with 48px of tail movement ($tail)', ({ tail }) => {
    const steps = sequence(...ticks([55, 40, 25, 16, 10]), ...ticks(tail, 8, 120));
    expect(steps.filter(s => s.direction).map(s => s.direction)).toEqual([1]);
  });

  it('keeps a steady tail locked across a lift even at the 14px flick threshold', () => {
    const steps = sequence(...ticks([55, 40, 25, 16, 14]), ...ticks([14, 14, 14, 14], 16, 120));
    for (const step of steps.slice(-4)) expect(step).toMatchObject({ state: { phase: 'locked' }, direction: 0 });
  });

  it.each([sample(88, 1), sample(88, -2), sample(88, 0), sample(88, 1, 30)])(
    'discards a tentative ramp interrupted by ($deltaX, $deltaY)', interruption => {
      const steps = sequence(
        ...ticks([55, 30, 16, 8, 1, 9]), interruption, sample(96, 39), sample(104, 9),
      );
      expect(steps.slice(-4).map(s => s.direction)).toEqual([0, 0, 0, 1]);
    },
  );

  it('ignores a surge at 79ms and its continuing momentum after the cooldown', () => {
    const steps = sequence(...ticks([55, 30, 16, 8, 1]), sample(79, 50), sample(95, 49));
    expect(steps.map(s => s.direction)).toEqual([1, 0, 0, 0, 0, 0, 0]);
  });

  it.each([{ trough: 1, direction: 1 }, { trough: 6, direction: 1 }, { trough: 8, direction: 0 }])(
    'requires a strong surge for a single 14px flick at 80ms over a $trough px tail', ({ trough, direction }) => {
      const steps = sequence(...ticks([55, 30, 16, 10, trough, 14, 2, 32]));
      expect(steps.map(s => s.direction)).toEqual([1, 0, 0, 0, 0, 0, 0, direction]);
    },
  );

  it('uses a 4ms minimum interval for events with duplicate timestamps', () => {
    const steps = sequence(sample(0, 24), sample(0, 24));
    expect(steps[1].state).toMatchObject({ phase: 'locked', peakSpeed: 6, troughSpeed: 6 });
  });

  it('includes both axes of the new ramp when checking horizontal intent', () => {
    const steps = sequence(
      ...ticks([55, 30, 16, 8, 1]), sample(80, 9, 8), sample(88, 9, 5),
      sample(96, 30, 23), sample(104, 3),
    );
    expect(steps.at(-2)).toMatchObject({ direction: 0, consume: false });
    expect(steps.at(-1)?.direction).toBe(1);
  });

  it('keeps the lock for 85ms after the last horizontal tick and expires it at 86ms', () => {
    const steps = sequence(sample(0, 48), sample(16, 48), sample(101, 48), sample(187, 48));
    expect(steps.map(s => s.direction)).toEqual([1, 0, 0, 1]);
    expect(steps.at(-1)?.state).toMatchObject({ peakSpeed: 48 / 16 });
  });

  it('buffers a lift during cooldown and counts its onset once confirmed after cooldown', () => {
    const steps = sequence(sample(0, 48), sample(76, 12), sample(84, 36));
    expect(steps.map(s => s.direction)).toEqual([1, 0, 1]);
  });

  it('keeps a partial swipe for 180ms and resets it at 181ms', () => {
    const steps = sequence(sample(0, 40), sample(180, 8), sample(361, 40), sample(542, 8));
    expect(steps.map(s => s.direction)).toEqual([0, 1, 0, 0]);
  });

  it('ignores small rebounds but counts the first 14px of an opposite flick immediately', () => {
    const steps = sequence(sample(0, 50), sample(8, -13), sample(16, -14), sample(24, -34), sample(32, 50));
    expect(steps[1]).toMatchObject({ state: { phase: 'locked' }, consume: true });
    expect(steps.map(s => s.direction)).toEqual([1, 0, 0, -1, 1]);
  });

  it('leaves vertical reading, accumulated diagonal motion and the 1.35 ratio boundary alone', () => {
    const steps = sequence(
      sample(0, 3, 5), sample(8, 0, 90), sample(16, 10, 10), sample(24, 10, 9),
      sample(32, -72, 68), sample(40, 54, 40),
    );
    for (const step of steps) expect(step).toMatchObject({ direction: 0, consume: false });
  });

  it('passes vertical scroll through a lock without rearming the horizontal tail', () => {
    const [, vertical, tail] = sequence(sample(0, 56), sample(16, 2, 70), sample(32, 51));
    expect(vertical).toMatchObject({ direction: 0, consume: false });
    expect(tail).toMatchObject({ direction: 0, consume: true });
  });

  it.each([{ dy: 15, lastEventAt: 16 }, { dy: 15.1, lastEventAt: 0 }])(
    'only extends a lock up to the 1.5 diagonal boundary (10, $dy)', ({ dy, lastEventAt }) => {
      const [, bend] = sequence(sample(0, 56), sample(16, 10, dy));
      expect(bend).toMatchObject({ state: { phase: 'locked', lastEventAt }, direction: 0, consume: false });
    },
  );

  it('expires the lock after 85ms without horizontal input even while reading vertically', () => {
    const [locked, vertical, drift, stationary, next] = sequence(
      sample(0, 48), sample(16, 0, 70), sample(48, -15, 60), sample(85, 0), sample(86, 48),
    );
    for (const step of [vertical, drift, stationary]) {
      expect(step).toEqual({ state: locked.state, direction: 0, consume: false });
    }
    expect(next.direction).toBe(1);
  });

  it.each(cycles)('passes the diagonal bend of a $swipe stroke through without rearming', ({ sign }) => {
    const events = [
      sample(0, 25, 12), sample(16, 25, 14), sample(32, 12, 13), sample(48, 11, 12),
      sample(64, 10, 11), sample(80, 9, 10), sample(96, 20, 10), sample(112, 18, 8), sample(128, 15, 6),
    ];
    const steps = sequence(...events.map(({ timeStamp, deltaX, deltaY }) => sample(timeStamp, sign * deltaX, deltaY)));
    expect(steps.map(s => s.direction)).toEqual([0, sign, 0, 0, 0, 0, 0, 0, 0]);
    expect(steps.map(s => s.consume)).toEqual([true, true, false, false, false, false, true, true, true]);
    for (const [i, step] of steps.entries()) {
      if (i > 0) expect(step.state).toMatchObject({ phase: 'locked', lastEventAt: events[i].timeStamp });
    }
  });

  it.each(cycles)('counts a second $swipe flick after a tiny diagonal tail', ({ sign }) => {
    const events = [
      ...ticks([55, 65, 54, 39, 26, 18, 10, 6, 3]), sample(144, 2, 3),
      ...ticks([55, 65, 54, 39, 26], 16, 160),
    ];
    const steps = sequence(...events.map(({ timeStamp, deltaX, deltaY }) => sample(timeStamp, sign * deltaX, deltaY)));
    expect(steps[9]).toMatchObject({ state: { phase: 'locked', lastEventAt: 144 }, consume: false });
    expect(steps.flatMap((step, i) => step.direction ? [[events[i].timeStamp, step.direction]] : []))
      .toEqual([[0, sign], [160, sign]]);
  });

  it('starts a new gesture if time goes backwards during tracking or a lock', () => {
    const steps = sequence(sample(100, 40), sample(99, 8), sample(110, 40), sample(90, 48));
    expect(steps.map(s => s.direction)).toEqual([0, 0, 1, 1]);
    expect(steps[1].state).toMatchObject({ phase: 'tracking', accumX: 8, lastEventAt: 99 });
  });

  it('ignores pinch zoom and non-finite input without disturbing a gesture', () => {
    const [tracking, locked] = sequence(sample(0, 24), sample(10, 24));
    for (const state of [INITIAL_DECK_SWIPE_STATE, tracking.state, locked.state]) {
      for (const input of [
        { ...sample(20, 80), ctrlKey: true }, sample(20, Infinity), sample(20, 50, NaN),
        sample(NaN, 60), sample(Infinity, 60), sample(-Infinity, 60),
      ]) {
        expect(stepDeckSwipe(state, input)).toEqual({ state, direction: 0, consume: false });
      }
    }
  });

  it('normalizes pixel, line and page deltas on both axes before comparing thresholds', () => {
    expect(normalizeWheelPixels(0.5, 0)).toBe(0.5);
    expect(normalizeWheelPixels(-3, 1)).toBe(-48);
    expect(normalizeWheelPixels(1, 2)).toBe(800);
    const steps = sequence(
      { ...sample(0, 3, 3), deltaMode: 1 },
      { ...sample(10, -3), deltaMode: 1 },
      { ...sample(210, 1), deltaMode: 2 },
    );
    expect(steps.map(s => s.direction)).toEqual([0, -1, 1]);
  });
});

describe('EvidenceDrawer wheel gestures', () => {
  let root: Root;
  let host: HTMLElement;
  let deck: HTMLElement;
  const front = () => deck.querySelector<HTMLElement>('[data-deck-card][data-pos="0"]')!.dataset.deckCard;

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await renderDrawer({ id: 'photo', title: 'Photo', sourceKind: 'other', thumbnailAsset: 'photo.png' });
  });

  async function renderDrawer(source: Omit<InboxItem, 'tags' | 'createdAt'>) {
    const board = createBoard({ slug: 'deck', title: 'Deck', updatedAt: '2026-12-21T00:00:00Z' });
    board.items.push({
      ...source, tags: [], verdict: 'none', x: 0, y: 0, width: 320, createdAt: board.updatedAt,
    });
    await act(async () => root.render(createElement(EvidenceDrawer, {
      board, item: board.items[0], editable: false, onClose: vi.fn(),
    })));
    deck = host.querySelector<HTMLElement>('.sb-fan-deck')!;
  }

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  async function wheel(timeStamp: number, deltaX: number, deltaY = 0, target: Node = deck) {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX, deltaY });
    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    await act(async () => { target.dispatchEvent(event); });
    return event.defaultPrevented;
  }

  it.each(cycles)('cycles $swipe and keeps the lock across card rerenders', async ({ sign, fronts }) => {
    const seen = [front()];
    for (const t of [0, 240, 480]) {
      expect(await wheel(t, sign * 55)).toBe(true);
      seen.push(front());
      expect(await wheel(t + 16, sign * 65)).toBe(true);
      expect(front()).toBe(seen.at(-1));
    }
    expect(seen).toEqual(fronts);
  });

  describe.each(cycles)('trackpad $swipe', ({ sign, fronts }) => {
    it.each(trackpadCases)('$name', async ({ events, flipTimes }) => {
      let index = 0;
      expect(front()).toBe(fronts[index]);
      for (const { timeStamp, deltaX } of events) {
        const consumed = await wheel(timeStamp, sign * deltaX);
        if (timeStamp >= flipTimes[0]) expect(consumed).toBe(true);
        if (flipTimes.includes(timeStamp)) index++;
        expect(front(), `front at ${timeStamp}ms`).toBe(fronts[index]);
      }
    });

    it('clears the lock on pointerdown inside the front card', async () => {
      await wheel(0, sign * 48);
      expect(front()).toBe(fronts[1]);
      const card = deck.querySelector('[data-deck-card][data-pos="0"]')!;
      card.addEventListener('pointerdown', event => event.stopPropagation(), { once: true });
      await act(async () => {
        card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      });
      expect(front()).toBe(fronts[1]);
      await wheel(8, sign * 48);
      expect(front()).toBe(fronts[2]);
    });
  });

  it('drops partial wheel progress on a tap', async () => {
    await wheel(0, 36);
    await act(async () => {
      deck.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
    });
    await wheel(8, 12);
    expect(front()).toBe('source');
    await wheel(16, 36);
    expect(front()).toBe('ai');
  });

  it('leaves vertical reading and already handled wheels alone', async () => {
    const body = deck.querySelector('.sb-fan-body')!;
    expect(await wheel(0, 52, 90, body)).toBe(false);
    body.addEventListener('wheel', e => e.preventDefault(), { once: true });
    await wheel(20, 60, 0, body);
    expect(front()).toBe('source');
  });

  it('flips over a clipped .sb-fan-body even if its content is wider than the viewport', async () => {
    const body = deck.querySelector<HTMLElement>('.sb-fan-body')!;
    body.style.overflowX = 'hidden';
    Object.defineProperties(body, { scrollWidth: { value: 300 }, clientWidth: { value: 100 } });
    expect(await wheel(0, 60, 0, body)).toBe(true);
    expect(front()).toBe('ai');
  });

  it.each(['articleData', 'githubData'])('renders %s blocks and contains horizontal wheels at both code edges', async field => {
    const body = '##### Steps\n\n> Check first.\n\n- Read\n- Run\n\n```ts\nconst ready = true;\n```';
    await renderDrawer({
      id: 'guide', title: 'Guide',
      ...(field === 'githubData'
        ? { sourceKind: 'github', githubData: { owner: 'a', repo: 'b', description: 'Preview', stars: 0, body } }
        : { sourceKind: 'other', articleData: { content: body, mediaAssets: [] } }),
    });
    const prose = deck.querySelector('[data-deck-card="source"] .sb-tear-prose')!;
    const heading = prose.querySelector('h4')!;
    expect(heading.textContent).toBe('Steps');
    expect(prose.querySelector('blockquote')?.textContent).toBe('Check first.');
    expect(Array.from(prose.querySelectorAll('ul > li'), li => li.textContent)).toEqual(['Read', 'Run']);
    const pre = prose.querySelector('pre')!;
    expect(pre.getAttribute('data-scroll-x-contain')).toBe('true');
    const code = pre.querySelector('code')!;
    expect(code.textContent).toBe('const ready = true;');
    Object.defineProperties(pre, { clientWidth: { value: 100 }, scrollWidth: { value: 300 } });
    pre.scrollLeft = 0;
    expect(await wheel(0, -60, 0, code)).toBe(false);
    expect(front()).toBe('source');
    pre.scrollLeft = pre.scrollWidth - pre.clientWidth;
    expect(await wheel(200, 60, 0, code)).toBe(false);
    expect(front()).toBe('source');
    expect(await wheel(400, 60, 0, heading)).toBe(true);
    expect(front()).toBe('ai');
  });

  function codeBlock(range: number, position: number) {
    const pre = document.createElement('pre');
    pre.setAttribute('data-scroll-x-contain', '');
    pre.style.overflowX = 'auto';
    Object.defineProperties(pre, { clientWidth: { value: 100 }, scrollWidth: { value: 100 + range } });
    deck.querySelector('.sb-fan-body')!.appendChild(pre);
    pre.scrollLeft = position;
    return pre.appendChild(document.createElement('code')).appendChild(document.createTextNode('let n = 1;'));
  }

  it.each([[-60, 0], [60, 200], [60, 100]])('contains code wheel %i at position %i and clears partial swipes', async (dx, position) => {
    const code = codeBlock(200, position);
    await wheel(0, 36);
    expect(await wheel(8, dx, 0, code)).toBe(false);
    expect(await wheel(16, dx, 0, code)).toBe(false);
    expect(front()).toBe('source');
    await wheel(24, 12);
    expect(front()).toBe('source');
    await wheel(32, 36);
    expect(front()).toBe('ai');
  });

  it.each([0, 1])('allows a deck swipe over code with only %i px of overflow', async range => {
    expect(await wheel(0, 60, 0, codeBlock(range, 0))).toBe(true);
    expect(front()).toBe('ai');
  });

  it('prevents browser navigation on the first horizontal wheel before the card flips', async () => {
    expect(await wheel(0, 12)).toBe(true);
    expect(front()).toBe('source');
    expect(await wheel(16, 36)).toBe(true);
    expect(front()).toBe('ai');
  });

  it('disables the deck behind ImageLightbox and drops partial progress on reopening', async () => {
    await wheel(0, 36);
    await act(async () => deck.querySelector<HTMLElement>('.sb-tear-plate')!.click());
    expect(host.querySelector('[data-image-lightbox]')).not.toBeNull();
    expect(await wheel(10, 60)).toBe(false);
    expect(front()).toBe('source');
    await act(async () => host.querySelector<HTMLElement>('[aria-label="Close image lightbox"]')!.click());
    await wheel(20, 12);
    expect(front()).toBe('source');
    await wheel(30, 36);
    expect(front()).toBe('ai');
  });

  it.each([
    ['auto', 60, 200, 'ai'],
    ['scroll', -60, 0, 'cuts'],
  ] as const)('defers to an overflow-x %s ancestor until its directional edge', async (overflow, dx, edge, card) => {
    const gallery = deck.querySelector<HTMLElement>('.sb-tear-gallery')!;
    const image = gallery.querySelector('img')!;
    gallery.style.overflowX = overflow;
    Object.defineProperties(gallery, { scrollWidth: { value: 300 }, clientWidth: { value: 100 } });
    gallery.scrollLeft = 100;
    expect(await wheel(0, dx, 0, image)).toBe(false);
    expect(front()).toBe('source');
    gallery.scrollLeft = edge;
    expect(await wheel(16, dx, 0, image)).toBe(true);
    expect(front()).toBe(card);
  });

  it.each([
    [60, 198.5, 199.5, 'ai'],
    [-60, 1.5, 0.5, 'cuts'],
  ] as const)('defers text-node wheels to the scroller until 1px from its edge (deltaX %i)', async (dx, inside, edge, card) => {
    const scroller = deck.querySelector<HTMLElement>('.sb-tear-gallery')!;
    const text = scroller.appendChild(document.createTextNode('Caption'));
    scroller.style.overflowX = 'auto';
    Object.defineProperties(scroller, { scrollWidth: { value: 300 }, clientWidth: { value: 100 } });
    scroller.scrollLeft = inside;
    expect(await wheel(0, dx, 0, text)).toBe(false);
    expect(front()).toBe('source');
    scroller.scrollLeft = edge;
    expect(await wheel(16, dx, 0, text)).toBe(true);
    expect(front()).toBe(card);
  });
});
