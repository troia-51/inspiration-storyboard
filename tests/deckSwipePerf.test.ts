// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AssetResolverProvider } from '../src/api/AssetResolverContext';
import { EvidenceDrawer } from '../src/components/EvidenceDrawer';
import * as notes from '../src/components/NoteCard';
import { pauseRubberHose } from '../src/core/rubberHoseBridge';
import { createBoard } from '../src/core/store';
import type { BoardDocument, CanvasItem } from '../src/core/types';

let root: Root;
let host: HTMLElement;
let board: BoardDocument;
let hose: { paused: boolean; now?: number };
const rate = vi.fn(() => hose.paused);
const resolveAsset = vi.fn((path: string) => '/assets/' + path);
const one = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
const front = () => one('[data-deck-card][data-pos="0"]').dataset.deckCard;
const key = (key: string) => act(async () => {
  one('[data-evidence-drawer]').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
});
const drawer = (item: CanvasItem | null = board.items[0]) => createElement(AssetResolverProvider, {
  resolver: resolveAsset,
  children: createElement(EvidenceDrawer, { item, board, editable: true, onSetRating: rate, onClose: vi.fn() }),
});
const render = (item?: CanvasItem | null) => act(async () => root.render(drawer(item)));

beforeEach(async () => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  hose = { paused: false };
  vi.stubGlobal('RubberHose', hose);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  board = createBoard({ slug: 'deck', title: 'Deck', updatedAt: '2026-12-21T00:00:00Z' });
  board.items.push({
    id: 'source', x: 0, y: 0, width: 320, title: 'Source', sourceKind: 'other', tags: [],
    description: 'First paragraph', verdict: 'none', createdAt: board.updatedAt,
  });
  await render();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('pauses synchronously on a swipe and settles 320 ms after the last actual flip', async () => {
  const writes: boolean[] = [];
  Object.defineProperty(hose, 'paused', {
    get: () => writes.at(-1) ?? false,
    set: (value: boolean) => writes.push(value),
  });
  await key('1');
  expect(hose.paused).toBe(false);
  await act(async () => {
    one('.sb-fan-deck').dispatchEvent(new WheelEvent('wheel', { deltaX: 60, cancelable: true }));
    expect(hose.paused).toBe(true);
  });
  expect(front()).toBe('ai');
  expect(host.querySelector('hose-rating')).toBeNull();
  vi.advanceTimersByTime(200);
  await key(']');
  expect(front()).toBe('cuts');
  vi.advanceTimersByTime(200);
  await key('3');
  vi.advanceTimersByTime(119);
  expect(hose.paused).toBe(true);
  vi.advanceTimersByTime(1);
  expect(writes).toEqual([true, false]);
});

it('releases an owned pause on item switch, close and unmount', async () => {
  await act(async () => one('[data-deck-card="cuts"]').click());
  expect(hose.paused).toBe(true);
  await render({ ...board.items[0], id: 'next' });
  expect(hose.paused).toBe(false);
  await key('[');
  expect(hose.paused).toBe(true);
  await render(null);
  expect(hose.paused).toBe(false);
  await render();
  await key('2');
  expect(hose.paused).toBe(true);
  await act(async () => root.render(null));
  expect(hose.paused).toBe(false);
});

it('keeps a shared pause until both drawers release their leases exactly once', () => {
  const resumeA = pauseRubberHose()!;
  expect(hose.paused).toBe(true);
  const resumeB = pauseRubberHose()!;
  resumeA();
  expect(hose.paused).toBe(true);
  resumeA();
  expect(hose.paused).toBe(true);
  resumeB();
  expect(hose.paused).toBe(false);

  hose.paused = true;
  resumeB();
  expect(pauseRubberHose()).toBeUndefined();
  expect(hose.paused).toBe(true);
});

it('leaves an external pause alone on settle and unmount', async () => {
  hose.paused = true;
  await key('2');
  vi.advanceTimersByTime(320);
  expect(hose.paused).toBe(true);
  await key('3');
  await act(async () => { one('hose-rating').dispatchEvent(new Event('change')); });
  expect(hose.paused).toBe(true);
  await act(async () => root.render(null));
  expect(hose.paused).toBe(true);
});

it('paints a pre-registered rating synchronously at the paused hose time', () => {
  // A separate registry keeps this definition out of the late-upgrade test.
  const iframe = document.createElement('iframe');
  iframe.srcdoc = '<body></body>';
  const pane = host.appendChild(iframe).contentDocument!.defaultView!;
  vi.stubGlobal('customElements', pane.customElements);
  class Rating extends pane.HTMLElement {
    ready = true;
    set = vi.fn();
    g = { setTransform: vi.fn() };
    frame = vi.fn();
  }
  customElements.define('hose-rating', Rating);
  const whenDefined = vi.spyOn(customElements, 'whenDefined');
  hose.paused = true;
  hose.now = 1234;
  act(() => root.render(createPortal(drawer(), pane.document.body)));

  const rating = pane.document.querySelector<Rating>('hose-rating')!;
  expect(whenDefined).not.toHaveBeenCalled();
  expect(rating.frame).toHaveBeenCalledOnce();
  expect(rating.frame).toHaveBeenCalledWith(hose.now, 0);
});

it('paints the initial rating once if the element upgrades during a flip', async () => {
  const frame = vi.fn();
  vi.spyOn(customElements, 'whenDefined').mockImplementationOnce(async () => {
    Object.assign(one('hose-rating'), { ready: true, set: vi.fn(), g: { setTransform: vi.fn() }, frame });
    return HTMLElement;
  });
  await key('3');
  expect(frame).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(319);
  expect(hose.paused).toBe(true);
  expect(frame).toHaveBeenCalledOnce();
});

it('resumes before delivering a rating change on either front card', async () => {
  for (const [shortcut, chorus] of [['3', 'pad'], ['1', 'compact']]) {
    await key(shortcut);
    expect(hose.paused).toBe(true);
    expect(host.querySelectorAll('hose-rating')).toHaveLength(1);
    const rating = one(`[data-star-chorus="${chorus}"] hose-rating`);
    Object.assign(rating, { value: 5 });
    await act(async () => { rating.dispatchEvent(new Event('change')); });
    expect(rate).toHaveBeenLastCalledWith(5);
    expect(rate).toHaveLastReturnedWith(false);
    expect(hose.paused).toBe(false);
  }
});

it('reuses the gallery, collaborator read and filing on flips but updates changed content and clips', async () => {
  type ReadNote = React.FC<React.ComponentProps<typeof notes.AINoteView>>;
  const read = vi.spyOn(notes.AINoteView as React.MemoExoticComponent<ReadNote>, 'type');
  const filing = vi.fn(() => 'Original note');
  board.aiNotes = [{
    id: 'ai', sourceItemId: 'source', x: 0, y: 0, width: 320, commentary: 'First read',
    breakdown: { sourceKind: 'other', keyTakeaway: '', tradeoff: '', whenToUse: '' },
  }];
  await render({ ...board.items[0], thumbnailAsset: 'first.png', get notes() { return filing(); } });
  expect(read).toHaveBeenCalledOnce();
  expect(resolveAsset).toHaveBeenCalledWith('first.png');
  expect(one<HTMLTextAreaElement>('.sb-paper-note-input').value).toBe('Original note');
  resolveAsset.mockClear();
  filing.mockClear();
  for (const card of ['ai', 'cuts', 'source']) {
    await act(async () => one(`[data-deck-card="${card}"]`).click());
    expect(front()).toBe(card);
  }
  expect(read).toHaveBeenCalledOnce();
  expect(resolveAsset).not.toHaveBeenCalled();
  expect(filing).not.toHaveBeenCalled();
  board = { ...board, aiNotes: [{ ...board.aiNotes[0], commentary: 'Revised read' }] };
  await render({ ...board.items[0], thumbnailAsset: 'next.png', description: 'New paragraph', notes: 'Filed' });
  expect(one('.sb-tear-gallery img').getAttribute('src')).toBe('/assets/next.png');
  expect(one('.sb-ai-note').textContent).toContain('Revised read');
  expect(one<HTMLTextAreaElement>('.sb-paper-note-input').value).toBe('Filed');
  await act(async () => one('[data-clip-para="0"]').click());
  expect(one('.sb-clip-para').dataset.clipped).toBe('true');
  await key('3');
  expect(one('.sb-cutout-text').textContent).toContain('New paragraph');
});
