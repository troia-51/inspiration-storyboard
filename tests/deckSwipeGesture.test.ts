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

const cycles = [
  { swipe: 'right to left', sign: 1, fronts: ['source', 'ai', 'cuts', 'source'] },
  { swipe: 'left to right', sign: -1, fronts: ['source', 'cuts', 'ai', 'source'] },
] as const;

const flick60Hz = [55, 65, 54, 39, 26, 18, 10, 6, 3, 1];

function sample(timeStamp: number, deltaX: number, deltaY = 0): DeckWheelSample {
  return { timeStamp, deltaX, deltaY };
}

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

  it('swallows all 15 decaying macOS momentum events, including those past 180ms', () => {
    const tail = [83, 72, 61, 50, 39, 30, 22, 16, 11, 7, 4.5, 3, 1.8, 0.9, 0.3];
    const steps = sequence(sample(0, 17), sample(16, 35), ...tail.map((dx, i) => sample(32 + i * 16, dx)));
    expect(steps.filter(s => s.direction).map(s => s.direction)).toEqual([1]);
    for (const step of steps.slice(2)) {
      expect(step).toMatchObject({ state: { phase: 'locked' }, direction: 0, consume: true });
    }
  });

  describe.each([
    { hz: 60, interval: 16, flick: flick60Hz, flipAt: 0 },
    {
      hz: 120, interval: 8, flipAt: 5,
      flick: [6, 7, 8, 9, 9, 9, 11, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2.5, 2, 1.5, 1, 1],
    },
  ])('continuous $hz Hz trackpad input', ({ interval, flick, flipAt }) => {
    it.each(cycles)('cycles $swipe without a quiet gap', ({ sign, fronts }) => {
      const stream = [...flick, ...flick, ...flick].map((dx, i) => sample(i * interval, sign * dx));
      let order = INITIAL_DECK_ORDER;
      const seen = [order[0]];
      for (const [i, { direction }] of sequence(...stream).entries()) {
        if (!direction) continue;
        expect(i % flick.length).toBe(flipAt);
        order = stepDeckCard(order, direction);
        seen.push(order[0]);
      }
      expect(seen).toEqual(fronts);
    });
  });

  it.each([
    { swipe: [24, 16, 7, 2], peak: 24 },
    { swipe: [25, 22, 1], peak: 25 },
  ])('recognizes a second swipe when $swipe slows down crossing 48px', ({ swipe, peak }) => {
    const steps = sequence(
      ...swipe.map((dx, i) => sample(i * 8, dx)),
      sample(160, 24), sample(168, 24),
    );
    expect(steps.at(-3)).toMatchObject({ state: { phase: 'locked', peakAbsDx: peak, troughAbsDx: swipe.at(-1) } });
    expect(steps.slice(-3).map(s => s.direction)).toEqual([1, 0, 1]);
  });

  it('keeps the horizontal peak when a vertical correction completes the swipe', () => {
    const [diagonal, correction] = sequence(sample(0, 50, 38), sample(8, 0, -2));
    expect(diagonal.direction).toBe(0);
    expect(correction).toMatchObject({ state: { phase: 'locked', peakAbsDx: 50, troughAbsDx: 0 }, direction: 1 });
  });

  const gentleSwipe = [8, 8, 8, 8, 8, 8].map((dx, i) => sample(i * 8, dx));

  it('stays ready when a gentle onset narrowly exceeds the previous peak', () => {
    const steps = sequence(
      ...gentleSwipe, sample(144, 4),
      ...[8.5, 16, 24, 24].map((dx, i) => sample(160 + i * 8, dx)),
    );
    expect(steps.slice(-6).map(s => s.direction)).toEqual([1, 0, 0, 0, 0, 1]);
  });

  it.each([
    { trough: 1, ramp: [3, 6, 9, 12, 14, 10], directions: [0, 0, 0, 0, 0, 1] },
    { trough: 1, ramp: [4, 8, 12, 14, 14], directions: [0, 0, 0, 0, 1] },
    { trough: 10, ramp: [10, 15, 17, 17, 16, 15], directions: [0, 0, 0, 1, 0, 0] },
  ])('counts a gentle ramp $ramp after a 56ms lift at $trough px', ({ trough, ramp, directions }) => {
    const steps = sequence(
      sample(0, 12), sample(8, 16), sample(16, 20), sample(104, trough),
      ...ramp.map((dx, i) => sample(160 + i * 8, dx)),
    );
    expect(steps.map(s => s.direction)).toEqual([0, 0, 1, 0, ...directions]);
  });

  it('keeps the peak of buffered ticks when the next swipe starts tracking', () => {
    const steps = sequence(
      sample(0, 55), sample(104, 1),
      ...[10, 6, 7, 9, 9, 7].map((dx, i) => sample(160 + i * 8, dx)),
      sample(280, 5), sample(320, 48),
    );
    expect(steps.map(s => s.direction)).toEqual([1, 0, 0, 0, 0, 0, 0, 1, 0, 1]);
  });

  it.each([
    { peak: 65, trough: 1 },
    { peak: 9, trough: 1 },
    { peak: 20, trough: 10 },
  ])('flips on tick three of a 120 Hz ramp after a clean lift ($peak → $trough px)', ({ peak, trough }) => {
    const steps = sequence(
      ...gentleSwipe, sample(48, peak), sample(144, trough),
      ...[10, 16, 22, 20].map((dx, i) => sample(200 + i * 8, dx)),
    );
    expect(steps.slice(-4).map(s => s.direction)).toEqual([0, 0, 1, 0]);
  });

  it.each([
    { peak: 30, trough: 11 },
    { peak: 16, trough: 9 },
  ])('keeps the lock without enough decay ($peak → $trough px)', ({ peak, trough }) => {
    const steps = sequence(...gentleSwipe, sample(48, peak), sample(128, trough), sample(180, 55));
    expect(steps.slice(-4).map(s => s.direction)).toEqual([1, 0, 0, 0]);
  });

  it('rejects quantized momentum and isolated bumps even after the cooldown', () => {
    const tail = [5, 3, 2, 3, 2, 1, 2, 1, 6, 1, 6, 1, 6, 1, 0.5];
    const steps = sequence(sample(0, 55), sample(16, 65), ...tail.map((dx, i) => sample(120 + i * 16, dx)));
    for (const step of steps.slice(1)) {
      expect(step).toMatchObject({ state: { phase: 'locked' }, direction: 0, consume: true });
    }
  });

  it.each([
    { tail: [10, 10, 10, 10, 10] },
    { tail: [10, 15, 13, 12, 10] },
    { tail: [10, 18, 1, 19] },
  ])('requires a confirmed rise after a pause, even with 48px of tail movement ($tail)', ({ tail }) => {
    const steps = sequence(sample(0, 55), sample(104, 10), ...tail.map((dx, i) => sample(160 + i * 8, dx)));
    expect(steps.filter(s => s.direction).map(s => s.direction)).toEqual([1]);
  });

  it.each([sample(128, 1), sample(128, -2), sample(128, 0), sample(128, 1, 30)])(
    'discards a tentative ramp interrupted by ($deltaX, $deltaY)', interruption => {
      const steps = sequence(
        sample(0, 55), sample(96, 1), sample(120, 9), interruption, sample(136, 39), sample(144, 9),
      );
      expect(steps.map(s => s.direction)).toEqual([1, 0, 0, 0, 0, 1]);
    },
  );

  it('ignores a surge before 120ms and its continuing momentum after the cooldown', () => {
    const steps = sequence(sample(0, 55), sample(50, 8), sample(90, 1), sample(119, 50), sample(135, 49));
    expect(steps.map(s => s.direction)).toEqual([1, 0, 0, 0, 0]);
  });

  it('rearms on a single 14px flick at 120ms, even if the next tick is small', () => {
    const steps = sequence(sample(0, 55), sample(96, 7), sample(120, 14), sample(128, 2), sample(136, 32));
    expect(steps.map(s => s.direction)).toEqual([1, 0, 0, 0, 1]);
  });

  it('includes both axes of the new ramp when checking horizontal intent', () => {
    const steps = sequence(
      sample(0, 55), sample(96, 1), sample(120, 9, 8), sample(128, 9, 5),
      sample(136, 30, 23), sample(144, 3),
    );
    expect(steps[4]).toMatchObject({ direction: 0, consume: false });
    expect(steps[5].direction).toBe(1);
  });

  it('resets both a lock and a partial swipe only after more than 180ms of quiet', () => {
    const steps = sequence(sample(0, 48), sample(180, 48), sample(361, 48), sample(550, 40), sample(731, 8));
    expect(steps.map(s => s.direction)).toEqual([1, 0, 1, 0, 0]);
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

  it('expires the lock 180ms after the last horizontal event even while reading vertically', () => {
    const [locked, vertical, drift, stationary, next] = sequence(
      sample(0, 48), sample(100, 0, 70), sample(170, -15, 60), sample(180, 0), sample(181, 48),
    );
    for (const step of [vertical, drift, stationary]) {
      expect(step).toEqual({ state: locked.state, direction: 0, consume: false });
    }
    expect(next.direction).toBe(1);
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
    const board = createBoard({ slug: 'deck', title: 'Deck', updatedAt: '2026-12-21T00:00:00Z' });
    board.items.push({
      id: 'photo', title: 'Photo', sourceKind: 'other', thumbnailAsset: 'photo.png', tags: [],
      verdict: 'none', x: 0, y: 0, width: 320, createdAt: board.updatedAt,
    });
    await act(async () => root.render(createElement(EvidenceDrawer, {
      board, item: board.items[0], editable: false, onClose: vi.fn(),
    })));
    deck = host.querySelector<HTMLElement>('.sb-fan-deck')!;
  });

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

  it('cycles source → ai → cuts → source in one continuous wheel stream', async () => {
    let timeStamp = 0;
    expect(front()).toBe('source');
    for (const card of ['ai', 'cuts', 'source']) {
      for (const dx of flick60Hz) {
        expect(await wheel(timeStamp, dx)).toBe(true);
        expect(front()).toBe(card);
        timeStamp += 16;
      }
    }
  });

  it('leaves vertical reading and already handled wheels alone', async () => {
    const body = deck.querySelector('.sb-fan-body')!;
    expect(await wheel(0, 52, 90, body)).toBe(false);
    body.addEventListener('wheel', e => e.preventDefault(), { once: true });
    await wheel(20, 60, 0, body);
    expect(front()).toBe('source');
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
