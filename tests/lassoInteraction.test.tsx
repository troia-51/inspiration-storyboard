// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { defaultWebAdapter, type WorkspaceAdapter } from '../src/api/storageAdapter';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import type { BoardDocument } from '../src/core/types';
import { createObsidianVaultAdapter } from '../src/obsidian/vaultAdapter';
import { boardWithIds, memoryVault, site } from './propertyFixtures';

const path = 'Storyboard/Desk.storyboard.md';
const button = '[aria-label="Lasso select"]';
const frameSelector = '[data-lasso-selection-box="true"]';
const pathSelector = '[data-lasso-path="true"]';
const selectedSelector = '[data-lasso-selected="true"]';
const textSelector = '[data-free-text-id="caption"]';
type Point = [number, number];

function board(): BoardDocument {
  const b = boardWithIds('source', 'pinned', 'outside');
  Object.assign(b.items[0], { x: 20, y: 20, width: 180 });
  Object.assign(b.items[1], { x: 270, y: 20, width: 180, verdict: 'keep' });
  Object.assign(b.items[2], { x: 670, y: 100, width: 180 });
  b.judgmentNotes = [{ id: 'margin', sourceItemId: 'source', x: 20, y: 300, width: 180, text: 'Margin note' }];
  b.aiNotes = [{
    id: 'ai', sourceItemId: 'pinned', x: 270, y: 300, width: 180,
    breakdown: { sourceKind: 'other', keyTakeaway: 'Idea', tradeoff: 'Time', whenToUse: 'Now' },
  }];
  b.texts = [{ id: 'caption', text: 'Caption', x: 30, y: 510, fontSize: 24, color: '#252323' }];
  b.strokes = [{ id: 'ink', points: [[35, 260], [180, 270], [315, 280]], kind: 'freehand', seed: 222 }];
  b.connections = [
    { id: 'pair', fromId: 'source', toId: 'pinned', label: 'Pair', bend: [15, -35] },
    { id: 'external', fromId: 'pinned', toId: 'outside', style: 'dashed' },
  ];
  return b;
}

let root: Root;
let host: HTMLElement;
let vault: ReturnType<typeof memoryVault>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(760);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  vault = memoryVault(path, board());
  vi.spyOn(vault.host, 'processFile');
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(adapter: WorkspaceAdapter = vault.pane(), singleFileMode = false) {
  await act(async () => root.render(<App adapter={adapter} singleFileMode={singleFileMode} disableHashSync />));
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
}

function disk() {
  const result = parseBoardFromMarkdown(vault.files.get(path)!);
  if (!result.ok) throw Error(result.error);
  return result.board;
}

function one(selector: string) {
  const el = host.querySelector<HTMLElement>(selector);
  if (!el) throw Error('Missing ' + selector);
  return el;
}
const stage = () => one('.sb-canvas-stage');
const frame = () => one(frameSelector);
const card = (id: string) => one(`[data-node-id="${id}"]`);
const wrapper = (id: string) => one(`[data-node-wrapper="${id}"]`);
const click = (el: HTMLElement) => act(async () => el.click());
const dispatch = (target: EventTarget, event: Event) => act(async () => { target.dispatchEvent(event); });
async function key(key: string, init: KeyboardEventInit = {}, target = document.activeElement ?? document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  await dispatch(target, event);
  return event;
}

// Use the visible camera, including the opening zoom, to drive world-space gestures through the DOM.
function client([x, y]: Point): Point {
  const transform = one('.sb-world').style.transform;
  const match = transform.match(/translate3d\(([^,]+)px, ([^,]+)px, 0\) scale\(([^)]+)\)/);
  if (!match) throw Error('Unexpected camera ' + transform);
  const [, tx, ty, scale] = match.map(Number);
  return [tx + x * scale, ty + y * scale];
}
function pointer(el: EventTarget, type: string, point: Point, init: PointerEventInit = {}) {
  const [clientX, clientY] = client(point);
  return dispatch(el, new PointerEvent(type, {
    bubbles: true, cancelable: true, button: 0, pointerId: 11, isPrimary: true, clientX, clientY, ...init,
  }));
}
const down = (el: EventTarget, point: Point) => pointer(el, 'pointerdown', point);
const move = (point: Point) => pointer(window, 'pointermove', point);
const up = (point: Point) => pointer(window, 'pointerup', point);
const position = (el: HTMLElement) => [parseFloat(el.style.left), parseFloat(el.style.top)];
const edge = (id: string) => one(`[data-edge-id="${id}"] .sb-edge-path`).getAttribute('d');
const ink = () => one('[data-stroke-id="ink"]').getAttribute('d');
const start: Point = [300, 60];
const overOutside: Point = [735.24, 174.87];

async function drawGroup() {
  await down(stage(), [0, 0]);
  await move([480, 0]);
  await move([480, 580]);
  await move([0, 580]);
  await up([0, 0]);
  expect(host.querySelector(pathSelector)).toBeNull();
  expect(frame().dataset.lassoSelectedCount).toBe('5');
}

function expectNoEditor() {
  expect(one('.sb-app-shell').dataset.overlay).toBe('none');
  expect(host.querySelector('[data-evidence-drawer], [data-note-inspector], [data-free-text-editor], [data-resize-corner]')).toBeNull();
}

function expectGroup(dx: number, dy: number) {
  const b = board();
  for (const n of [...b.items.slice(0, 2), ...b.aiNotes, ...b.judgmentNotes, ...b.texts!]) {
    const el = n.id === 'caption' ? one(textSelector) : wrapper(n.id);
    expect(position(el), n.id).toEqual([n.x + dx, n.y + dy]);
  }
  expect(position(wrapper('outside'))).toEqual([670, 100]);
  expect(card('pinned').dataset.pinned).toBe('true');
  expect(wrapper('pinned').dataset.pinned).toBe('true');
  expect(card('pinned').dataset.verdict).toBe('keep');
  expect(host.querySelector('.is-drop-target, .sb-drop-badge')).toBeNull();
  expectNoEditor();
}

function expectSaved(dx: number, dy: number) {
  const expected = board();
  for (const n of [...expected.items.slice(0, 2), ...expected.aiNotes, ...expected.judgmentNotes, ...expected.texts!]) {
    n.x += dx;
    n.y += dy;
  }
  const saved = disk();
  expect(saved).toStrictEqual({ ...expected, updatedAt: saved.updatedAt });
}

describe('lasso tool boundaries', () => {
  it('leaves modified S, IME, text fields and sibling panes alone and toggles with S or the toolbar', async () => {
    await mount();
    const sibling = host.appendChild(document.createElement('button'));
    expect((await key('s', {}, sibling)).defaultPrevented).toBe(false);
    expect((await key('s', {}, one('.sb-judgment-input'))).defaultPrevented).toBe(false);
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true },
      { isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
      expect((await key('s', init)).defaultPrevented).toBe(false);
      expect(one(button).getAttribute('aria-pressed')).toBe('false');
    }
    expect((await key('S')).defaultPrevented).toBe(true);
    expect(one(button + '[aria-pressed="true"]').hasAttribute('data-tip')).toBe(false);
    expect(stage().matches('.tool-lasso')).toBe(true);
    expect(host.querySelector('[data-source-peel], [data-note-peel], [data-verdict-plunger]')).toBeNull();
    await key('s');
    expect(stage().matches('.tool-select')).toBe(true);
    await click(one(button));
    expect(stage().matches('.tool-lasso')).toBe(true);
    await click(one(button));
    expect(stage().matches('.tool-select')).toBe(true);
  });

  it('shows the S keycap and keeps bare S and N independent on the same canvas', async () => {
    await mount();
    const keycap = one('.sb-tool-lasso .sb-tool-key');
    expect(keycap.textContent).toBe('S');
    expect(keycap.getAttribute('aria-hidden')).toBe('true');
    expect((await key('s')).defaultPrevented).toBe(true);
    expect(stage().matches('.tool-lasso')).toBe(true);
    expect(disk().judgmentNotes).toHaveLength(1);
    expect((await key('n')).defaultPrevented).toBe(true);
    expect(stage().matches('.tool-select')).toBe(true);
    expect(disk().judgmentNotes.map(note => note.text)).toEqual(['Margin note', '']);
    expect((await key('s')).defaultPrevented).toBe(true);
    expect(stage().matches('.tool-lasso')).toBe(true);
    expect(disk().judgmentNotes).toHaveLength(2);
  });

  it('highlights nodes and text during pointer moves and shows the group frame only on release', async () => {
    await mount();
    await key('s');
    await down(stage(), [0, 0]);
    await move([240, 0]);
    const svg = one('.sb-lasso-svg');
    expect(svg.style.overflow).toBe('visible');
    expect(svg.querySelector(pathSelector)?.getAttribute('d')).toMatch(/^M .* L [^Z]+$/);
    expect(svg.querySelector('.sb-lasso-fill, .sb-lasso-closing')).toBeNull();
    expect(host.querySelector(selectedSelector)).toBeNull();
    expect(host.querySelector(frameSelector)).toBeNull();

    await move([240, 275]);
    const stroke = one('.sb-lasso-svg ' + pathSelector);
    expect(stroke.getAttribute('d')).toContain(' Q ');
    expect(stroke.getAttribute('fill')).toBe('none');
    expect(one('.sb-lasso-fill').getAttribute('d')).toBe(`${stroke.getAttribute('d')} Z`);
    expect(one('.sb-lasso-closing').getAttribute('stroke-dasharray')).toBe('3 5');
    expect(host.querySelectorAll(selectedSelector)).toHaveLength(1);
    expect(wrapper('source').matches(selectedSelector)).toBe(true);
    expect(host.querySelector(frameSelector)).toBeNull();

    // Pull the closing chord back above the card before widening the loop again.
    await move([232, 5]);
    expect(host.querySelector(selectedSelector)).toBeNull();
    await move([240, 580]);
    await move([0, 580]);
    expect(host.querySelectorAll(selectedSelector)).toHaveLength(3);
    expect(wrapper('margin').matches(selectedSelector)).toBe(true);
    expect(one(textSelector).matches(selectedSelector)).toBe(true);
    expect(host.querySelector(frameSelector)).toBeNull();
    await up([0, 0]);
    expect(host.querySelector('.sb-lasso-svg')).toBeNull();
    expect(frame().dataset.lassoSelectedCount).toBe('3');
    expect(vault.host.processFile).not.toHaveBeenCalled();
  });

  it('omits lasso from the public toolbar and leaves S unhandled', async () => {
    await mount({
      ...defaultWebAdapter, loadWorkspace: async () => ({ site, boards: [board()], mode: 'public', inbox: [] }),
    });
    expect(host.querySelector(button)).toBeNull();
    expect((await key('s')).defaultPrevented).toBe(false);
    expect(stage().matches('.tool-select')).toBe(true);
  });

  it.each([
    ['source', '[data-node-id="source"]', 50, 50],
    ['pinned', '[data-node-id="pinned"]', 305, 65],
    ['margin', '.sb-judgment-input', 70, 330],
    ['ai', '[data-node-id="ai"]', 305, 330],
    ['caption', '.sb-free-text-content', 50, 524],
  ] as const)('starts a fresh loop on %s without opening, editing or moving it', async (id, selector, x, y) => {
    await mount();
    await key('s');
    const target = one(selector);
    await down(target, [x, y]);
    await move([x + 20, y]);
    await move([x + 20, y + 15]);
    await up([x, y + 15]);
    await click(target);
    await dispatch(target, new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
    expect(frame().dataset.lassoSelectedCount).toBe('1');
    expect((id === 'caption' ? one(textSelector) : wrapper(id)).dataset.lassoSelected).toBe('true');
    expectGroup(0, 0);
    expect(vault.host.processFile).not.toHaveBeenCalled();
  });

  it('measures actual text width and clears individual text selection before drawing', async () => {
    await mount();
    const caption = one(textSelector);
    Object.defineProperties(caption, { offsetWidth: { value: 240 }, offsetHeight: { value: 43 } });
    await down(caption, [45, 520]);
    await up([45, 520]);
    expect(caption.dataset.selected).toBe('true');
    await key('s');
    await down(stage(), [230, 515]);
    await move([250, 515]);
    await up([245, 530]);
    expect(frame().dataset.lassoSelectedCount).toBe('1');
    expect(position(frame())).toEqual([20, 500]);
    expect(frame().style.width).toBe('260px');
    expect(frame().style.height).toBe('63px');
    expect(caption.hasAttribute('data-selected')).toBe(false);
    expectNoEditor();
  });

  it('moves a text-only selection in a single-file pane without scanning the vault or creating node data', async () => {
    const original = { ...boardWithIds(), texts: board().texts };
    vault.files.set(path, serializeBoardToMarkdown(original));
    const scan = vi.spyOn(vault.host, 'getMarkdownFiles');
    await mount(createObsidianVaultAdapter(vault.host, { singleFilePath: path }), true);
    await click(one(button));
    await down(stage(), [20, 500]);
    await move([160, 500]);
    await move([160, 560]);
    await up([20, 560]);
    expect(frame().dataset.lassoSelectedCount).toBe('1');
    await down(frame(), [55, 525]);
    await move([5, 475]);
    expect(position(one(textSelector))).toEqual([-20, 460]);
    await up([5, 475]);
    expect(disk()).toEqual({
      ...original, updatedAt: expect.any(String), texts: [{ ...original.texts![0], x: -20, y: 460 }],
    });
    expect(vault.host.processFile).toHaveBeenCalledTimes(1);
    expect(scan).not.toHaveBeenCalled();
  });
});

it('previews both Connect paths and all five members, saves once and round-trips undo, redo and reload', async () => {
  await mount();
  const original = { pair: edge('pair'), external: edge('external'), ink: ink() };
  await key('s');
  await drawGroup();
  expect(frame().matches('[aria-label], [title], [data-tip]')).toBe(false);
  expect(frame().parentElement).toBe(one('.sb-world'));
  expect(position(frame())).toEqual([10, 10]);
  expect(host.querySelectorAll(selectedSelector)).toHaveLength(5);
  expect(host.querySelectorAll('.is-lasso-selected')).toHaveLength(5);
  expect(wrapper('outside').hasAttribute('data-lasso-selected')).toBe(false);
  expect(host.querySelector('[data-stroke-id][data-lasso-selected], [data-edge-id][data-lasso-selected]')).toBeNull();
  expectGroup(0, 0);

  await down(frame(), start);
  await move([350, 80]);
  expectGroup(50, 20);
  await move(overOutside);
  expect(frame().dataset.lassoDragging).toBe('true');
  expect(position(frame())).toEqual([445.2, 124.9]);
  expectGroup(435.2, 114.9);
  const preview = { pair: edge('pair'), external: edge('external') };
  expect(preview.pair).toBeTruthy();
  expect(preview.pair).not.toBe(original.pair);
  expect(preview.external).toBeTruthy();
  expect(preview.external).not.toBe(original.external);
  expect(ink()).toBe(original.ink);
  expect(vault.host.processFile).not.toHaveBeenCalled();
  expectSaved(0, 0);

  await up(overOutside);
  await up(overOutside);
  expect(vault.host.processFile).toHaveBeenCalledTimes(1);
  expect(frame().dataset.lassoDragging).toBeUndefined();
  expect(frame().dataset.lassoSelectedCount).toBe('5');
  expect(position(frame())).toEqual([445.2, 124.9]);
  expectGroup(435.2, 114.9);
  expectSaved(435.2, 114.9);
  expect(edge('pair')).toBe(preview.pair);
  expect(edge('external')).toBe(preview.external);
  expect(ink()).toBe(original.ink);

  await key('z', { metaKey: true });
  expectGroup(0, 0);
  expectSaved(0, 0);
  expect(position(frame())).toEqual([10, 10]);
  expect(edge('pair')).toBe(original.pair);
  expect(edge('external')).toBe(original.external);
  await key('Z', { metaKey: true, shiftKey: true });
  expectGroup(435.2, 114.9);
  expectSaved(435.2, 114.9);
  expect(vault.host.processFile).toHaveBeenCalledTimes(3);

  await key('v');
  expect(host.querySelector(frameSelector)).toBeNull();
  await down(card('pinned'), overOutside);
  await move([790, 200]);
  await up([790, 200]);
  one('[data-pinned-hint="pinned"]');
  expectGroup(435.2, 114.9);
  expect(vault.host.processFile).toHaveBeenCalledTimes(3);
  await act(async () => root.unmount());
  root = createRoot(host);
  await mount(vault.pane());
  expectGroup(435.2, 114.9);
  expectSaved(435.2, 114.9);
  expect(edge('pair')).toBe(preview.pair);
  expect(edge('external')).toBe(preview.external);
  expect(ink()).toBe(original.ink);
  expect(host.querySelector(frameSelector)).toBeNull();
});

describe('gesture ownership and cancellation', () => {
  beforeEach(async () => {
    const other = { ...board(), slug: 'other', id: 'other', title: 'Other board' };
    vault.files.set('Storyboard/Other.storyboard.md', serializeBoardToMarkdown(other));
    await mount();
    await key('s');
    await drawGroup();
  });

  it('clears with a blank click or tiny loop and lets only the owning pane use two-stage Escape', async () => {
    const blank: Point = [550, 200];
    await down(stage(), blank);
    await up(blank);
    expect(host.querySelector(frameSelector)).toBeNull();
    expect(stage().matches('.tool-lasso')).toBe(true);
    await drawGroup();
    await down(stage(), blank);
    await move([551, 201]);
    expect(host.querySelector(pathSelector)).toBeNull();
    await move([554, 200]);
    await up([554, 204]);
    expect(host.querySelector(frameSelector)).toBeNull();
    await drawGroup();
    const sibling = host.appendChild(document.createElement('button'));
    sibling.focus();
    expect((await key('Escape')).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(sibling);
    expect(frame().dataset.lassoSelectedCount).toBe('5');
    one('.sb-app-shell').focus();
    for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
      expect((await key('Escape', init)).defaultPrevented).toBe(false);
      expect(frame().dataset.lassoSelectedCount).toBe('5');
    }
    expect((await key('Escape')).defaultPrevented).toBe(true);
    expect(host.querySelector(frameSelector)).toBeNull();
    expect(host.querySelector(selectedSelector)).toBeNull();
    expect(stage().matches('.tool-lasso')).toBe(true);
    expect((await key('Escape')).defaultPrevented).toBe(true);
    expect(stage().matches('.tool-select')).toBe(true);
    expect(vault.host.processFile).not.toHaveBeenCalled();
  });

  it('filters other pointers, requires four screen pixels and allows consecutive drags', async () => {
    await down(frame(), start);
    await pointer(window, 'pointermove', overOutside, { pointerId: 99 });
    await pointer(window, 'pointerup', overOutside, { pointerId: 99 });
    await pointer(window, 'pointercancel', overOutside, { pointerId: 99 });
    expect(frame().dataset.lassoDragging).toBe('true');
    await move([303, 60]);
    expectGroup(0, 0);
    await up([303, 60]);
    expect(vault.host.processFile).not.toHaveBeenCalled();
    await down(frame(), start);
    await move([350, 100]);
    await up([360, 110]);
    expectGroup(60, 50);
    await down(frame(), [360, 110]);
    await move([340, 100]);
    await up([340, 100]);
    expectGroup(40, 40);
    expectSaved(40, 40);
    expect(vault.host.processFile).toHaveBeenCalledTimes(2);
  });

  it.each(['pointercancel', 'blur', 'lostpointercapture', 'abort via redo'])(
    'rolls back the drag and preserves the group on %s', async reason => {
      await down(frame(), start);
      await move(overOutside);
      expectGroup(435.2, 114.9);
      if (reason === 'blur') await dispatch(window, new Event('blur'));
      else if (reason === 'abort via redo') await key('z', { metaKey: true, shiftKey: true });
      else await pointer(reason === 'pointercancel' ? window : frame(), reason, overOutside);
      await move([730, 200]);
      await up(overOutside);
      expect(frame().dataset.lassoDragging).toBeUndefined();
      expect(frame().dataset.lassoSelectedCount).toBe('5');
      expect(position(frame())).toEqual([10, 10]);
      expectGroup(0, 0);
      expect(vault.host.processFile).not.toHaveBeenCalled();
    },
  );

  it.each(['Escape', 'p', 'e', 'a', 'h', 'Space', 'i', 'board switch'])(
    'discards preview and late release on %s even when another board reuses the same IDs', async action => {
      await down(frame(), start);
      await move(overOutside);
      if (action === 'board switch') await click(one('[data-board-tab-slug="other"]'));
      else if (action === 'Space') await key(' ', { code: 'Space' });
      else await key(action);
      expect(host.querySelector(frameSelector)).toBeNull();
      expect(host.querySelector(selectedSelector)).toBeNull();
      if (action === 'i') {
        expect(one('.sb-app-shell').dataset.overlay).toBe('inbox');
        await key('Escape', {}, one('.sb-app-shell'));
      }
      if (action === 'Escape') expect(stage().matches('.tool-lasso')).toBe(true);
      if (action === 'Space') expect(stage().matches('.tool-pan')).toBe(true);
      await up(overOutside);
      expectGroup(0, 0);
      expect(vault.host.processFile).not.toHaveBeenCalled();
    },
  );

  it('selects nothing after cancel or Escape during a replacement loop', async () => {
    for (const reason of ['pointercancel', 'Escape']) {
      await down(stage(), [490, 280]);
      await move([20, 280]);
      await move([20, 20]);
      one(pathSelector);
      if (reason === 'Escape') await key('Escape');
      else await pointer(window, 'pointercancel', [20, 20]);
      await up([490, 20]);
      expect(host.querySelector(pathSelector)).toBeNull();
      expect(host.querySelector(frameSelector)).toBeNull();
      expect(host.querySelector(selectedSelector)).toBeNull();
      expect(stage().matches('.tool-lasso')).toBe(true);
    }
    expect(vault.host.processFile).not.toHaveBeenCalled();
  });
});

it('prunes a selected text on undo and clears an empty selection without reselecting on redo', async () => {
  await mount();
  await key('t');
  await down(stage(), [510, 350]);
  const editor = one('[data-free-text-editor]');
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, 'New');
  await dispatch(editor, new Event('input', { bubbles: true }));
  await key('Enter', { metaKey: true });
  expect(disk().texts).toHaveLength(2);
  await key('s');
  await down(stage(), [5, 5]);
  await move([615, 5]);
  await move([615, 580]);
  await up([5, 580]);
  expect(frame().dataset.lassoSelectedCount).toBe('6');
  await key('z', { metaKey: true });
  expect(frame().dataset.lassoSelectedCount).toBe('5');
  expect(disk().texts).toHaveLength(1);
  await key('Z', { metaKey: true, shiftKey: true });
  expect(frame().dataset.lassoSelectedCount).toBe('5');
  await down(stage(), [500, 315]);
  await move([600, 315]);
  await move([600, 380]);
  await up([500, 380]);
  expect(frame().dataset.lassoSelectedCount).toBe('1');
  await key('z', { metaKey: true });
  expect(host.querySelector(frameSelector)).toBeNull();
  expect(host.querySelector(selectedSelector)).toBeNull();
  expect(stage().matches('.tool-lasso')).toBe(true);
});
