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
