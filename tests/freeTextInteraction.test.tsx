// @vitest-environment happy-dom
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { defaultWebAdapter, type WorkspaceAdapter } from '../src/api/storageAdapter';
import { CanvasTextLayer } from '../src/components/CanvasTextLayer';
import type { FreeTextControllerHandle } from '../src/components/useFreeTextController';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { createBoard, promoteInboxItemToBoard } from '../src/core/store';
import { validateBoardDocument, type BoardDocument, type CanvasItem, type InboxItem, type WorkspaceState } from '../src/core/types';

const stamp = '2026-12-21T01:00:00Z';
const board = (slug = 'alpha') => createBoard({ slug, title: slug, updatedAt: stamp, published: true });
const caption = { id: 'caption', x: 300, y: 200, text: '分鏡 Frame', fontSize: 24 };
const note = { id: 'note', x: 0, y: 300, width: 260, text: 'Original note' };
const card: CanvasItem = {
  id: 'card', x: 0, y: 0, width: 240, sourceKind: 'other', createdAt: stamp, title: 'Shot', verdict: 'none', tags: [],
};
const editorSelector = '[data-free-text-editor]';
const itemSelector = '[data-free-text-id]';
const toolSelector = '[aria-label="Text tool"]';
let root: Root;
let host: HTMLElement;
let writes: BoardDocument[];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(760);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  writes = [];
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(
  boards = [board()], mode: WorkspaceState['mode'] = 'local', inbox: InboxItem[] = [],
  renameBoardFile?: WorkspaceAdapter['renameBoardFile'],
) {
  const saved = new Map(boards.map(b => [b.id, b]));
  const adapter = {
    ...defaultWebAdapter,
    renameBoardFile,
    loadWorkspace: async () => ({
      boards, mode, inbox, site: { title: 'Studio', subtitle: '', author: '', handle: '', bio: '' },
    }),
    saveBoard: async (next: BoardDocument) => {
      writes.push(structuredClone(next));
      saved.set(next.id, next);
      return next;
    },
    promoteInbox: async (id: string, boardId: string, x: number, y: number) => {
      const result = promoteInboxItemToBoard(inbox, saved.get(boardId)!, id, { x, y });
      saved.set(boardId, result.board);
      inbox = result.inbox;
      return result;
    },
  };
  await act(async () => root.render(<App adapter={adapter} disableHashSync />));
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
}

function one<T extends HTMLElement = HTMLElement>(selector: string) {
  const el = host.querySelector<T>(selector);
  if (!el) throw new Error('Missing ' + selector);
  return el;
}
const stage = () => one('.sb-canvas-stage');
const shell = () => one('.sb-app-shell');
const gestureCursor = () => shell().getAttribute('data-free-text-gesture-cursor');
const item = () => one(itemSelector);
const editor = () => one<HTMLTextAreaElement>(editorSelector);
const click = (selector: string) => act(async () => one(selector).click());
const doubleClick = (el: HTMLElement) => act(async () => {
  el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }));
});
async function pointer(target: EventTarget, type: string, x: number, y: number, init: PointerEventInit = {}) {
  const event = new PointerEvent(type, {
    bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 7,
    button: 0, isPrimary: true, pointerType: 'mouse', ...init,
  });
  await act(async () => { target.dispatchEvent(event); });
  return event;
}

async function finishStageDrag(x: number, y: number) {
  await pointer(stage(), 'pointermove', x, y);
  await pointer(stage(), 'pointerup', x, y);
  // Pan transforms reach the DOM on the next animation frame.
  await act(async () => { await vi.advanceTimersByTimeAsync(16); });
}

async function key(key: string, init: KeyboardEventInit = {}, target = document.activeElement ?? document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  await act(async () => { target.dispatchEvent(event); });
  return event;
}
async function editorKey(name: string, init: KeyboardEventInit = {}) {
  const outside = vi.fn();
  window.addEventListener('keydown', outside);
  try {
    const event = await key(name, init);
    expect(outside).not.toHaveBeenCalled();
    return event;
  } finally {
    window.removeEventListener('keydown', outside);
  }
}
const undo = () => key('z', { metaKey: true });
const redo = () => key('Z', { metaKey: true, shiftKey: true });
const compose = (type: 'compositionstart' | 'compositionend') => act(async () => {
  editor().dispatchEvent(new CompositionEvent(type, { bubbles: true }));
});
type TextField = HTMLInputElement | HTMLTextAreaElement;
function setValue(value: string, field: TextField = editor()) {
  const proto = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
}
const type = (value: string, field: TextField = editor()) => act(async () => {
  setValue(value, field);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});

function camera() {
  const { style } = one('.sb-world');
  const transform = style.transform.match(/translate3d\(([^,]+)px, ([^,]+)px, 0\) scale\(([^)]+)\)/);
  if (!transform) throw new Error('Unexpected transform ' + style.transform);
  const [, x, y, scale] = transform.map(Number);
  expect(Number(style.getPropertyValue('--canvas-scale'))).toBe(scale);
  return { x, y, scale };
}
function client(x: number, y: number): [number, number] {
  const cam = camera();
  return [cam.x + x * cam.scale, cam.y + y * cam.scale];
}
function readText() {
  const el = item();
  return {
    id: el.dataset.freeTextId, x: parseFloat(el.style.left), y: parseFloat(el.style.top),
    fontSize: Number(el.dataset.fontSize), text: one('.sb-free-text-content').textContent,
  };
}
function expectSelectedText() {
  expect(host.querySelector(editorSelector)).toBeNull();
  const selected = one('[data-free-text-id][data-selected="true"]');
  const handles = selected.querySelectorAll<HTMLElement>('[data-resize-corner]');
  expect(Array.from(handles, handle => handle.dataset.resizeCorner).sort()).toEqual(['ne', 'nw', 'se', 'sw']);
  return selected;
}
async function openDraft() {
  await key('t');
  await pointer(stage(), 'pointerdown', ...client(300, 200));
}
async function create(text = '分鏡 Frame') {
  await openDraft();
  await type(text);
  await key('Enter', { metaKey: true });
  return readText();
}
async function select() {
  await pointer(item(), 'pointerdown', 160, 150);
  await pointer(window, 'pointerup', 160, 150);
}
async function move() {
  const { scale } = camera();
  await pointer(one('.sb-free-text-content'), 'pointerdown', 310, 280);
  await pointer(window, 'pointermove', 310 + 50 * scale, 280 - 20 * scale);
  await pointer(window, 'pointermove', 310 + 100 * scale, 280 - 50 * scale);
  await pointer(window, 'pointerup', 310 + 100 * scale, 280 - 50 * scale);
}
async function resize(corner: 'nw' | 'ne' | 'sw' | 'se') {
  // Supply unscaled layout dimensions, deliberately different from the fallback estimate.
  Object.defineProperties(item(), { offsetWidth: { value: 120 }, offsetHeight: { value: 40 } });
  const { x, y } = readText();
  const west = corner.endsWith('w');
  const north = corner.startsWith('n');
  const handle = one('[data-resize-corner="' + corner + '"]');
  await pointer(handle, 'pointerdown', ...client(x + (west ? 0 : 120), y + (north ? 0 : 40)));
  const end = client(x + (west ? -60 : 180), y + (north ? -20 : 60));
  await pointer(window, 'pointermove', ...end);
  await pointer(window, 'pointerup', ...end);
}

describe('free text on the canvas', () => {
  it.each(['T', 'toolbar A'])('centers the first line and switches to Select on placement via %s', async via => {
    await mount();
    if (via === 'T') await key('t');
    else await click(toolSelector);
    expect(one(toolSelector).getAttribute('aria-pressed')).toBe('true');
    expect(stage().classList.contains('tool-text')).toBe(true);
    expect(host.querySelector('.sb-connect-banner')).toBeNull();
    expect(one('.sb-ink-group').classList.contains('is-dimmed')).toBe(true);
    const down = await pointer(one('.sb-dot-grid'), 'pointerdown', ...client(300.24, 199.98));
    expect(down.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(editor());
    expect(stage().classList.contains('tool-select')).toBe(true);
    expect(one('[aria-label="Select and drag"]').getAttribute('aria-pressed')).toBe('true');
    expect(one(toolSelector).getAttribute('aria-pressed')).toBe('false');
    expect(one('.sb-ink-group').classList.contains('is-dimmed')).toBe(false);
    const wrap = one('.sb-free-text-editor-wrap');
    expect(parseFloat(wrap.style.left)).toBe(300.2);
    expect(parseFloat(wrap.style.top)).toBe(184.1); // Round after subtracting half of the 24 × 1.32 line.
    await type('香港 Hong Kong');
    await pointer(editor(), 'pointerdown', 123, 123);
    expect(editor().value).toBe('香港 Hong Kong');
    expect((await editorKey('Escape')).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(shell());
    expect(host.querySelector('.sb-judgment-note')).toBeNull();
    expect(host.querySelectorAll(itemSelector)).toHaveLength(1);
    expectSelectedText();
    expect(readText()).toMatchObject({ text: '香港 Hong Kong', x: 300.2, y: 184.1, fontSize: 24 });
    expect(writes).toHaveLength(1);
    expect(writes[0].texts).toEqual([{ ...readText(), color: '#252323' }]);
  });

  it('names the textbox without triggering Obsidian tooltips on it or any resize handle', async () => {
    await mount();
    await openDraft();
    const tooltip = '[aria-label], [title], [data-tip]';
    expect(editor().matches(tooltip)).toBe(false);
    const label = document.getElementById(editor().getAttribute('aria-labelledby')!);
    expect(label?.matches('.sb-free-text-layer .sb-sr-only')).toBe(true);
    expect(label?.textContent).toBe('Canvas free text');
    await type('標題');
    await key('Escape');
    const selected = expectSelectedText();
    for (const handle of selected.querySelectorAll<HTMLElement>('[data-resize-corner]')) {
      expect(handle.tagName).toBe('DIV');
      expect(handle.matches(tooltip)).toBe(false);
      await doubleClick(handle);
      expectSelectedText();
    }
  });

  it('lets the IME own Enter, Escape and tool keys, including WebKit’s trailing Enter', async () => {
    await mount();
    await openDraft();
    await compose('compositionstart');
    await type('廣東');
    for (const name of ['Enter', 'Escape', 'v', 'p', 'e', 't']) {
      expect((await editorKey(name, { isComposing: true })).defaultPrevented).toBe(false);
      expect(stage().classList.contains('tool-select')).toBe(true);
      expect(editor().value).toBe('廣東');
    }
    expect((await editorKey('Enter', { metaKey: true })).defaultPrevented).toBe(false);
    setValue('廣東話');
    await compose('compositionend');
    await act(async () => { await vi.advanceTimersByTimeAsync(39); });
    expect((await editorKey('Enter')).defaultPrevented).toBe(false);
    expect((await editorKey('Enter', { ctrlKey: true })).defaultPrevented).toBe(false);
    expect(editor().value).toBe('廣東話');
    expect(one('.sb-free-text-sizer').textContent).toBe('廣東話\n');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect((await editorKey('Enter', { metaKey: true, keyCode: 229 })).defaultPrevented).toBe(false);
    expect((await editorKey('Enter', { ctrlKey: true, isComposing: true })).defaultPrevented).toBe(false);
    expect(writes).toHaveLength(0);
    setValue('廣東話。');
    await editorKey('Enter', { ctrlKey: true });
    expectSelectedText();
    expect(readText().text).toBe('廣東話。');
    expect(writes).toHaveLength(1);
  });

  it.each(['during composition', '39 ms after compositionend'])('keeps focus on IME Escape %s even when isComposing is false', async when => {
    await mount();
    await openDraft();
    const original = editor();
    await compose('compositionstart');
    await type('廣東話');
    if (when === '39 ms after compositionend') {
      await compose('compositionend');
      await act(async () => { await vi.advanceTimersByTimeAsync(39); });
    }
    const escape = await editorKey('Escape', { isComposing: false, keyCode: 27 });
    expect(escape.defaultPrevented).toBe(false);
    expect(editor()).toBe(original);
    expect(document.activeElement).toBe(original);
    expect(writes).toHaveLength(0);
    if (when === 'during composition') await compose('compositionend');
    await act(async () => { await vi.advanceTimersByTimeAsync(40); });
    await key('Escape');
    expectSelectedText();
    expect(readText().text).toBe('廣東話');
    expect(writes).toHaveLength(1);
  });

  it('waits for compositionend when blur arrives before the final character', async () => {
    await mount();
    await openDraft();
    await compose('compositionstart');
    await type('香');
    await act(async () => editor().blur());
    expect(writes).toHaveLength(0);
    setValue('香港');
    await compose('compositionend');
    expectSelectedText();
    expect(readText().text).toBe('香港');
    expect(writes).toHaveLength(1);
  });

  it('does not grab another text or save a partial IME candidate after switching back to Select', async () => {
    await mount([{ ...board(), texts: [caption] }]);
    await key('t');
    await pointer(stage(), 'pointerdown', ...client(100, 100));
    await compose('compositionstart');
    await type('香');
    const down = await pointer(item(), 'pointerdown', ...client(caption.x, caption.y));
    expect(down.defaultPrevented).toBe(false);
    await act(async () => editor().blur());
    expect(writes).toHaveLength(0);
    setValue('香港');
    await compose('compositionend');
    const selected = expectSelectedText();
    expect(selected.querySelector('.sb-free-text-content')?.textContent).toBe('香港');
    expect(writes).toHaveLength(1);
    expect(writes[0].texts?.map(text => text.text)).toEqual([caption.text, '香港']);
  });

  it.each([{ metaKey: true }, { ctrlKey: true }])('leaves newlines native and commits multiline text with %o + Enter', async modifier => {
    await mount();
    await openDraft();
    const original = editor();
    await type('第一行');
    for (const init of [{}, { shiftKey: true }]) {
      expect((await key('Enter', init)).defaultPrevented).toBe(false);
      expect(editor()).toBe(original);
      expect(document.activeElement).toBe(original);
      expect(writes).toHaveLength(0);
    }
    // happy-dom does not perform the browser's default textarea insertion.
    await type('第一行\nSecond line');
    expect(one('.sb-free-text-sizer').textContent).toBe('第一行\nSecond line\n');
    expect((await editorKey('Enter', modifier)).defaultPrevented).toBe(true);
    expectSelectedText();
    expect(document.activeElement).toBe(shell());
    expect(readText().text).toBe('第一行\nSecond line');
    expect(writes).toHaveLength(1);
  });

  it('discards a blank draft and commits the latest DOM value on blur without stealing focus', async () => {
    await mount();
    await openDraft();
    await type('  \n');
    await key('Escape');
    expect(host.querySelector(editorSelector + ', ' + itemSelector)).toBeNull();
    expect(writes).toHaveLength(0);
    await openDraft();
    setValue('second');
    const sibling = host.appendChild(document.createElement('button'));
    await act(async () => sibling.focus());
    expect(document.activeElement).toBe(sibling);
    expectSelectedText();
    expect(writes[0].texts?.map(t => t.text)).toEqual(['second']);
    expect(writes).toHaveLength(1);
  });

  it.each(['new', 'existing'])('finishes %s text on the first blank click without panning and deselects on the second', async source => {
    await mount([{ ...board(), texts: source === 'new' ? [] : [caption] }]);
    if (source === 'new') await openDraft();
    else await doubleClick(item());
    const before = camera();
    await type('第一段');
    const down = await pointer(one('.sb-world'), 'pointerdown', 500, 400);
    expect(down.defaultPrevented).toBe(true);
    expectSelectedText();
    expect(document.activeElement).toBe(shell());
    await finishStageDrag(580, 450);
    expect(camera()).toEqual(before);
    expect(writes).toHaveLength(1);
    expect(readText().text).toBe('第一段');
    expectSelectedText();
    await pointer(stage(), 'pointerdown', 500, 400);
    expect(item().dataset.selected).toBeUndefined();
    expect(host.querySelector('[data-resize-corner]')).toBeNull();
    await finishStageDrag(580, 450);
    expect(camera()).toEqual({ ...before, x: before.x + 80, y: before.y + 50 });
    expect(writes).toHaveLength(1);
  });

  it('can resize immediately after a blank click without clicking the new text again', async () => {
    await mount();
    await openDraft();
    await type('第一段');
    await pointer(stage(), 'pointerdown', ...client(400, 210));
    await pointer(stage(), 'pointerup', ...client(400, 210));
    await resize('nw');
    expect(readText()).toMatchObject({ text: '第一段', x: 240, y: 164.2, fontSize: 36 });
    expectSelectedText();
    expect(writes).toHaveLength(2);
  });

  it.each(['select', 'text'])('allows IME blur without panning or starting a draft in %s mode', async tool => {
    await mount();
    await openDraft();
    const first = editor();
    if (tool === 'text') await click(toolSelector);
    expect(stage().classList.contains('tool-' + tool)).toBe(true);
    await compose('compositionstart');
    await type('香');
    const before = camera();
    const down = await pointer(stage(), 'pointerdown', ...client(400, 210));
    expect(down.defaultPrevented).toBe(false);
    await finishStageDrag(...client(500, 300));
    expect(camera()).toEqual(before);
    expect(editor()).toBe(first);
    expect(writes).toHaveLength(0);
    await act(async () => first.blur());
    setValue('香港');
    await compose('compositionend');
    if (tool === 'select') expectSelectedText();
    else expect(item().dataset.selected).toBeUndefined();
    expect(host.querySelector(editorSelector)).toBeNull();
    expect(writes).toHaveLength(1);
    expect(writes[0].texts).toMatchObject([{ text: '香港', x: 300, y: 184.2 }]);
  });

  it('saves an IME edit without selecting the text after switching to Pen', async () => {
    await mount([{ ...board(), texts: [caption] }]);
    await doubleClick(item());
    await compose('compositionstart');
    await type('香');
    await click('[aria-label="Redline pen"]');
    expect(stage().classList.contains('tool-pen')).toBe(true);
    await act(async () => editor().blur());
    expect(writes).toHaveLength(0);
    setValue('香港');
    await compose('compositionend');
    expect(host.querySelector(editorSelector)).toBeNull();
    expect(writes).toHaveLength(1);
    expect(writes[0].texts).toEqual([{ ...caption, text: '香港' }]);
    expect(item().dataset.selected).toBeUndefined();
    expect((await key('Backspace')).defaultPrevented).toBe(false);
    expect(readText().text).toBe('香港');
    expect(stage().classList.contains('tool-pen')).toBe(true);
    await key('Escape');
    expect(stage().classList.contains('tool-select')).toBe(true);
    expect(writes).toHaveLength(1);
  });

  it('defers a requested finish until compositionend and ignores it outside the editor', async () => {
    const ref = createRef<FreeTextControllerHandle>();
    const update = vi.fn();
    await act(async () => root.render(
      <CanvasTextLayer
        ref={ref} boardId="alpha" texts={[caption]} editable effectiveTool="select" overlayOpen={false}
        getShellElement={() => host} clientToWorldExact={(x, y) => [x, y]}
        onAddText={() => null} onUpdateText={update} onDeleteText={vi.fn()} onMoveText={vi.fn()} onResizeText={vi.fn()}
      />,
    ));
    expect(ref.current!.finishEditing()).toBe(false);
    await doubleClick(item());
    await compose('compositionstart');
    await type('香');
    expect(ref.current!.finishEditing()).toBe(true);
    expect(update).not.toHaveBeenCalled();
    setValue('香港');
    await compose('compositionend');
    expectSelectedText();
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(caption.id, { text: '香港' }, expect.any(String));
    expect(ref.current!.finishEditing()).toBe(false);
  });

  it('re-edits on double-click or Enter, skips unchanged drafts and deletes cleared text', async () => {
    await mount([{ ...board(), texts: [caption] }]);
    await doubleClick(item());
    expect(host.querySelector(itemSelector)).toBeNull();
    expect(editor().selectionStart).toBe(caption.text.length);
    expect(editor().value).toBe(caption.text);
    await key('Enter', { ctrlKey: true });
    expectSelectedText();
    expect(writes).toHaveLength(0);
    await key('Enter');
    await type('重寫');
    expect((await key('Escape')).defaultPrevented).toBe(true);
    expectSelectedText();
    expect(readText()).toEqual({ ...caption, text: '重寫' });
    await doubleClick(item());
    await type('  ');
    await key('Enter', { metaKey: true });
    expect(host.querySelector(itemSelector)).toBeNull();
    expect(writes.at(-1)?.texts).toEqual([]);
    await undo();
    expect(readText()).toEqual({ ...caption, text: '重寫' });
  });

  it('never starts another draft or pans over an existing item with the text tool', async () => {
    await mount([{ ...board(), texts: [caption] }]);
    await key('t');
    const before = camera();
    await pointer(item(), 'pointerdown', 440, 310);
    await finishStageDrag(520, 400);
    expect(camera()).toEqual(before);
    expect(host.querySelector(editorSelector)).toBeNull();
    await doubleClick(item());
    expect(editor().value).toBe(caption.text);
    await type('Take 2');
    await key('Enter', { metaKey: true });
    expectSelectedText();
    expect(writes[0].texts).toEqual([{ ...caption, text: 'Take 2' }]);
  });
});

describe('world coordinates, pointer ownership and history', () => {
  it('moves just once on release at non-unit zoom and ignores small, secondary and cancelled gestures', async () => {
    await mount([{ ...board(), texts: [caption] }]);
    await click('[aria-label="Zoom out"]');
    await click('[aria-label="Zoom out"]');
    expect(camera().scale).toBeCloseTo(0.66);
    await pointer(item(), 'pointerdown', 50, 50, { button: 2 });
    await pointer(item(), 'pointerdown', 50, 50, { isPrimary: false });
    expect(item().dataset.selected).toBeUndefined();
    await pointer(item(), 'pointerdown', 50, 50);
    await pointer(window, 'pointermove', 54, 50);
    expect(gestureCursor()).toBeNull();
    await pointer(window, 'pointerup', 54, 50);
    expect(readText()).toEqual(caption);
    await pointer(item(), 'pointerdown', 50, 50);
    await pointer(window, 'pointermove', 116, 116);
    await pointer(window, 'pointerup', 116, 116, { pointerId: 17 });
    expect(gestureCursor()).toBe('grabbing');
    expect(readText()).toEqual({ ...caption, x: 400, y: 300 });
    expect(writes).toHaveLength(0);
    await pointer(window, 'pointercancel', 116, 116);
    expect(gestureCursor()).toBeNull();
    await pointer(window, 'pointerup', 116, 116);
    expect(readText()).toEqual(caption);
    await move();
    expect(gestureCursor()).toBeNull();
    expect(readText()).toEqual({ ...caption, x: 400, y: 150 });
    expect(writes).toHaveLength(1);
    expect(writes[0].texts).toEqual([readText()]);
    await pointer(stage(), 'pointerdown', 50, 50);
    await pointer(stage(), 'pointerup', 50, 50);
    expect(item().dataset.selected).toBeUndefined();
  });

  it.each([
    ['nw', 240, 180], ['ne', 300, 180], ['sw', 240, 200], ['se', 300, 200],
  ] as const)('resizes at %s around the opposite corner at non-unit zoom', async (corner, x, y) => {
    await mount([{ ...board(), texts: [caption] }]);
    await click('[aria-label="Zoom in"]');
    expect(camera().scale).toBeCloseTo(0.96);
    await select();
    await resize(corner);
    expect(readText()).toEqual({ ...caption, x, y, fontSize: 36 });
    expect(item().dataset.selected).toBe('true');
    expect(writes).toHaveLength(1);
    expect(writes[0].texts).toEqual([readText()]);
  });

  it.each([
    ['nw', -1, -1, 'nwse-resize'], ['ne', 1, -1, 'nesw-resize'],
    ['sw', -1, 1, 'nesw-resize'], ['se', 1, 1, 'nwse-resize'],
  ] as const)('locks the %s cursor and responds to Alt changes during a corner resize', async (corner, dx, dy, cursor) => {
    await mount([{ ...board(), texts: [caption] }]);
    await select();
    Object.defineProperties(item(), { offsetWidth: { value: 120 }, offsetHeight: { value: 40 } });
    const handle = one('[data-resize-corner="' + corner + '"]');
    const start = client(360 + dx * 60, 220 + dy * 20);
    const end = client(360 + dx * 120, 220 + dy * 40);
    await pointer(handle, 'pointerdown', ...start);
    expect(gestureCursor()).toBe(cursor);
    await pointer(window, 'pointermove', ...end, { altKey: true });
    expect(readText()).toEqual({ ...caption, x: 240, y: 180, fontSize: 48 });
    await pointer(window, 'pointermove', ...end);
    expect(readText().fontSize).toBe(36);
    await pointer(window, 'pointermove', ...end, { altKey: true });
    expect(gestureCursor()).toBe(cursor);
    expect(writes).toHaveLength(0);
    await pointer(window, 'pointerup', ...end, { altKey: true });
    expect(gestureCursor()).toBeNull();
    expect(readText()).toEqual({ ...caption, x: 240, y: 180, fontSize: 48 });
    expect(writes).toHaveLength(1);
    expect(writes[0].texts).toEqual([readText()]);
  });

  it.each(['se', 'nw'])('resizes from an offset %s handle at 35% without a jump or a one-pixel commit', async corner => {
    await mount([{ ...board(), texts: [caption] }]);
    for (let i = 0; i < 6; i++) await click('[aria-label="Zoom out"]');
    expect(camera().scale).toBe(0.35);
    await select();
    Object.defineProperties(item(), { offsetWidth: { value: 120 }, offsetHeight: { value: 40 } });
    const handle = one('[data-resize-corner="' + corner + '"]');
    const sign = corner === 'se' ? 1 : -1;
    const [cx, cy] = corner === 'se' ? client(420, 240) : client(300, 200);
    const x = cx + sign * 5;
    const y = cy + sign * 5;
    await pointer(handle, 'pointerdown', x, y);
    await pointer(window, 'pointermove', x + sign, y);
    expect(readText()).toEqual(caption);
    await pointer(window, 'pointerup', x + sign, y);
    expect(writes).toHaveLength(0);

    await pointer(handle, 'pointerdown', x, y);
    await pointer(window, 'pointermove', x + sign, y);
    expect(readText()).toEqual(caption);
    // Half the original diagonal at 35% zoom is a screen delta of (21, 7).
    await pointer(window, 'pointermove', x + sign * 21, y + sign * 7);
    expect(readText()).toEqual({
      ...caption, fontSize: 36, x: sign === 1 ? 300 : 240, y: sign === 1 ? 200 : 180,
    });
    expect(writes).toHaveLength(0);
    await pointer(window, 'pointerup', x + sign * 21, y + sign * 7);
    expect(writes).toHaveLength(1);
    expect(writes[0].texts).toEqual([readText()]);
  });

  it('keeps the grabbed point under the pointer when zoom changes during a drag', async () => {
    await mount([{ ...board(), texts: [caption] }]);
    await pointer(item(), 'pointerdown', ...client(310, 205));
    await pointer(window, 'pointermove', ...client(330, 205));
    const before = camera().scale;
    await key('-');
    expect(camera().scale).toBeLessThan(before);
    await pointer(window, 'pointermove', ...client(410, 155));
    expect(readText()).toEqual({ ...caption, x: 400, y: 150 });
    await pointer(window, 'pointerup', ...client(410, 155));
    expect(writes).toHaveLength(1);
    expect(writes[0].texts).toEqual([readText()]);
  });

  it('finishes a drag without pointer capture and a resize when capture is already gone on release', async () => {
    await mount([{ ...board(), texts: [caption] }]);
    const missingPointer = () => { throw new DOMException('Pointer unavailable', 'NotFoundError'); };
    item().setPointerCapture = missingPointer;
    await move();
    expect(readText()).toEqual({ ...caption, x: 400, y: 150 });
    expect(writes).toHaveLength(1);
    const handle = one('[data-resize-corner="se"]');
    handle.hasPointerCapture = () => true;
    handle.releasePointerCapture = missingPointer;
    one('[aria-label="Zoom out"]').focus();
    await resize('se');
    expect(document.activeElement).toBe(one('.sb-app-shell'));
    expect(readText().fontSize).toBe(36);
    await pointer(window, 'pointermove', 900, 500);
    await pointer(window, 'pointerup', 900, 500);
    expect(writes).toHaveLength(2);
    expect(writes[1].texts).toEqual([readText()]);
  });

  it.each(['blur', 'lostpointercapture'])('cancels the active gesture on %s and ignores its late pointerup', async reason => {
    await mount([{ ...board(), texts: [caption] }]);
    await select();
    const target = reason === 'blur' ? item() : one('[data-resize-corner="se"]');
    await pointer(target, 'pointerdown', 300, 100);
    await pointer(window, 'pointermove', 400, 150);
    expect(readText()).not.toEqual(caption);
    if (reason === 'blur') await act(async () => { window.dispatchEvent(new Event('blur')); });
    else await pointer(target, 'lostpointercapture', 400, 150);
    expect(gestureCursor()).toBeNull();
    expect(readText()).toEqual(caption);
    await pointer(window, 'pointermove', 500, 200);
    await pointer(window, 'pointerup', 500, 200);
    expect(writes).toHaveLength(0);
    await move();
    expect(writes).toHaveLength(1);
    expect(readText()).toEqual({ ...caption, x: 400, y: 150 });
  });

  it('previews an estimated resize without layout, cancels it and detaches listeners on tool or board changes', async () => {
    await mount([{ ...board(), texts: [caption] }, { ...board('beta'), texts: [caption] }]);
    await select();
    const preview = async () => {
      await pointer(one('[data-resize-corner="se"]'), 'pointerdown', ...client(420, 240));
      await pointer(window, 'pointermove', ...client(650, 340));
      expect(readText().fontSize).toBeGreaterThan(caption.fontSize);
    };
    await preview();
    await pointer(window, 'pointercancel', 600, 300);
    expect(readText()).toEqual(caption);
    await preview();
    await key('h');
    expect(gestureCursor()).toBeNull();
    await pointer(window, 'pointerup', 600, 300);
    expect(readText()).toEqual(caption);
    expect(item().dataset.selected).toBeUndefined();
    await key('v');
    await pointer(item(), 'pointerdown', 300, 100);
    await pointer(window, 'pointermove', 444, 220);
    await click('[data-board-tab-slug="beta"]');
    expect(gestureCursor()).toBeNull();
    await pointer(window, 'pointerup', 444, 220);
    expect(readText()).toEqual(caption);
    expect(item().dataset.selected).toBeUndefined();
    expect(writes).toHaveLength(0);
  });

  it.each(['Backspace', 'Delete'])('limits %s, Enter and Escape to the owning pane and respects IME and overlays', async name => {
    await mount([{ ...board(), texts: [caption] }]);
    await select();
    const sibling = host.appendChild(document.createElement('button'));
    sibling.focus();
    for (const k of [name, 'Enter', 'Escape']) {
      expect((await key(k)).defaultPrevented).toBe(false);
      expect(item().dataset.selected).toBe('true');
    }
    one('.sb-app-shell').focus();
    for (const init of [{ isComposing: true }, { keyCode: 229 }, { altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
      expect((await key(name, init)).defaultPrevented).toBe(false);
    }
    expect((await key('Escape')).defaultPrevented).toBe(true);
    expect(item().dataset.selected).toBeUndefined();
    await select();
    await key('i');
    expect(one('.sb-app-shell').dataset.overlay).toBe('inbox');
    await key(name);
    expect(item().dataset.selected).toBeUndefined();
    await key('Escape');
    await select();
    expect((await key(name)).defaultPrevented).toBe(true);
    expect(host.querySelector(itemSelector)).toBeNull();
    expect(one('[aria-label="Undo text removal"]')).toBeTruthy();
    expect(writes).toHaveLength(1);
  });

  it('lets the board menu close before Escape clears the text selection', async () => {
    await mount([{ ...board(), texts: [caption] }]);
    await select();
    await act(async () => {
      one('[data-board-tab-slug="alpha"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(one('.sb-hose-ctx-menu')).toBeTruthy();
    await key('Escape');
    expect(host.querySelector('.sb-hose-ctx-menu')).toBeNull();
    expect(item().dataset.selected).toBe('true');
    await key('Escape');
    expect(item().dataset.selected).toBeUndefined();
  });

  it('discards an unfinished gesture on unmount, even if pointerup arrives afterwards', async () => {
    await mount([{ ...board(), texts: [caption] }]);
    await pointer(item(), 'pointerdown', 50, 50);
    await pointer(window, 'pointermove', 140, 100);
    expect(readText().x).not.toBe(caption.x);
    const owner = shell();
    expect(gestureCursor()).toBe('grabbing');
    await act(async () => root.render(null));
    expect(owner.hasAttribute('data-free-text-gesture-cursor')).toBe(false);
    await pointer(window, 'pointerup', 140, 100);
    expect(writes).toHaveLength(0);
  });

  it('fits a distant text-only board with Cmd+0', async () => {
    const distant = { ...caption, x: -7000, y: 4200, text: '字'.repeat(70) + '\n第二行' };
    await mount([{ ...board(), texts: [distant] }]);
    await click('[aria-label="Zoom in"]');
    await key('0', { metaKey: true });
    const [left, top] = client(distant.x, distant.y);
    const [right, bottom] = client(distant.x + 70 * distant.fontSize, distant.y + 64);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(1024);
    expect(bottom).toBeLessThanOrEqual(760);
  });

  it('undoes and redoes creation, move, resize, edit and deletion exactly, including saved coordinates and ID', async () => {
    await mount();
    const created = await create();
    await click('[aria-label="Zoom out"]');
    await move();
    const moved = { ...created, x: 400, y: 134.2 };
    expect(readText()).toEqual(moved);
    await resize('nw');
    const resized = { ...moved, x: 340, y: 114.2, fontSize: 36 };
    expect(readText()).toEqual(resized);
    await doubleClick(item());
    await type('改好 Edited');
    await key('Enter', { metaKey: true });
    const edited = { ...resized, text: '改好 Edited' };
    expect(readText()).toEqual(edited);
    await key('Delete');
    expect(host.querySelector(itemSelector)).toBeNull();
    expect(writes).toHaveLength(5);
    const check = (expected?: typeof created) => {
      const saved = writes.at(-1)!;
      expect(validateBoardDocument(saved)).toBe(true);
      if (expected) {
        expect(readText()).toEqual(expected);
        expect(saved.texts).toEqual([{ ...expected, color: '#252323' }]);
      } else {
        expect(host.querySelector(itemSelector)).toBeNull();
        expect(saved.texts ?? []).toEqual([]);
      }
    };
    for (const expected of [edited, resized, moved, created, undefined]) {
      await undo();
      check(expected);
    }
    for (const expected of [created, moved, resized, edited, undefined]) {
      await redo();
      check(expected);
    }
    await redo();
    expect(writes).toHaveLength(15);
    await undo();
    check(edited);
  });

  it('discards a text redo when typing in a Margin Note', async () => {
    await mount([{ ...board(), judgmentNotes: [note] }]);
    await create();
    await undo();
    await click('.sb-judgment-input');
    await type('更新筆記', one<HTMLTextAreaElement>('[data-note-inspector] .sb-note-inspector-input'));
    await click('[aria-label="Close note inspector"]');
    expect((await redo()).defaultPrevented).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(one<HTMLTextAreaElement>('.sb-judgment-input').value).toBe('更新筆記');
    expect(writes.at(-1)?.judgmentNotes[0].text).toBe('更新筆記');
    expect(host.querySelector(itemSelector)).toBeNull();
  });

  it.each([
    ['Margin thoughts', { notes: 'New take' }],
    ['Tags', { tags: ['New take'] }],
  ] as const)('discards a text redo after editing card %s', async (label, expected) => {
    await mount([{ ...board(), items: [card], texts: [caption] }]);
    await move();
    await undo();
    await click('[data-node-id="card"]');
    await click('[data-deck-card="cuts"]');
    const field = one<TextField>('[aria-label="' + label + '"]');
    field.focus();
    expect(document.activeElement).toBe(field);
    await type('New take', field);
    await act(async () => field.blur());
    await click('[aria-label="Close detail deck"]');
    expect((await redo()).defaultPrevented).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(writes.at(-1)?.items[0]).toMatchObject(expected);
    expect(readText()).toEqual(caption);
  });

  it('discards a text redo after a successful Vault board rename', async () => {
    const alpha = board();
    await mount([alpha], 'local', [], async (id, title) => ({ ...alpha, id, title }));
    await create();
    await undo();
    const tab = one('[data-board-tab-slug="alpha"]');
    await key('F10', { shiftKey: true }, tab);
    await click('[aria-label="Rename board"]');
    await type('New board title', one<HTMLInputElement>('[aria-label="Rename board title"]'));
    await click('.sb-hose-ctx-rename [type="submit"]');
    expect(tab.textContent).toContain('New board title');
    expect((await redo()).defaultPrevented).toBe(true);
    expect(tab.textContent).toContain('New board title');
    expect(host.querySelector(itemSelector)).toBeNull();
  });

  it('keeps redo per board, cancels a live drag before undo and discards an abandoned branch on new edits', async () => {
    await mount([board(), board('beta')]);
    const first = await create('A');
    await pointer(item(), 'pointerdown', 50, 50);
    await pointer(window, 'pointermove', 180, 150);
    await undo();
    await pointer(window, 'pointerup', 180, 150);
    expect(host.querySelector(itemSelector)).toBeNull();
    await click('[data-board-tab-slug="beta"]');
    await create('B');
    await undo();
    await click('[data-board-tab-slug="alpha"]');
    await redo();
    expect(readText()).toEqual(first);
    await undo();
    const replacement = await create('replacement');
    await redo();
    expect(readText()).toEqual(replacement);
    await click('[data-board-tab-slug="beta"]');
    await key('y', { ctrlKey: true });
    expect(readText().text).toBe('B');
  });
});

describe('other canvas tools and read-only mode', () => {
  async function draw(tool: string) {
    await key(tool);
    await pointer(stage(), 'pointerdown', 400, 280);
    await pointer(stage(), 'pointermove', 460, 320);
    await pointer(stage(), 'pointerup', 520, 360);
  }

  it.each([
    ['card', 'new'], ['note', 'new'], ['card', 'existing'], ['note', 'existing'],
  ])('uses the first %s click to commit %s text without opening an inspector', async (id, source) => {
    await mount([{ ...board(), items: [card], judgmentNotes: [note], texts: source === 'new' ? [] : [caption] }]);
    if (source === 'new') await openDraft();
    else await doubleClick(item());
    await type('Caption');
    const selector = '[data-node-id="' + id + '"]';
    const tap = async () => {
      await pointer(one(selector), 'pointerdown', 150, 130);
      await pointer(one(selector), 'pointerup', 150, 130);
      await click(selector);
    };
    await tap();
    expect(readText().text).toBe('Caption');
    expect(item().dataset.selected).toBeUndefined();
    expect(host.querySelector('[data-resize-corner]')).toBeNull();
    expect(writes).toHaveLength(1);
    expect(stage().classList.contains('tool-select')).toBe(true);
    expect(host.querySelector(editorSelector + ', [data-evidence-drawer], [data-note-inspector]')).toBeNull();
    expect(document.activeElement).toBe(one('.sb-app-shell'));
    await tap();
    expect(one(id === 'card' ? '[data-evidence-drawer]' : '[data-note-inspector]')).toBeTruthy();
  });

  it('keeps text separate from cards, pen, eraser and Cmd+N Margin Notes', async () => {
    await mount([{ ...board(), items: [card] }]);
    const source = one('[data-node-id="card"]');
    await key('t');
    const originalCamera = camera();
    await pointer(source, 'pointerdown', 150, 130);
    await finishStageDrag(360, 400);
    await click('[data-node-id="card"]');
    expect(camera()).toEqual(originalCamera);
    expect(host.querySelector(editorSelector + ', [data-evidence-drawer]')).toBeNull();
    expect(writes).toHaveLength(0);
    await pointer(stage(), 'pointerdown', 540, 220);
    await type('Overlay');
    await key('Enter', { ctrlKey: true });
    const original = readText();
    await draw('p');
    expect(one('[data-stroke-kind="freehand"]')).toBeTruthy();
    await draw('e');
    expect(host.querySelector('[data-stroke-id]')).toBeNull();
    await undo();
    expect(one('[data-stroke-kind="freehand"]')).toBeTruthy();
    await redo();
    expect(host.querySelector('[data-stroke-id]')).toBeNull();
    await key('v');
    await select();
    await pointer(source, 'pointerdown', 180, 240);
    await pointer(window, 'pointermove', 266, 326);
    await pointer(window, 'pointerup', 266, 326);
    expect(writes.at(-1)?.items[0]).toMatchObject({ x: 100, y: 100 });
    expect(item().dataset.selected).toBeUndefined();
    await key('n', { metaKey: true });
    expect(host.querySelectorAll('.sb-judgment-note')).toHaveLength(1);
    expect(readText()).toEqual(original);
  });

  it('replays sketch and snapshot history in order and invalidates redo on a new sketch', async () => {
    await mount();
    await draw('p');
    const sketch = writes.at(-1)?.strokes;
    expect(sketch).toHaveLength(1);
    const text = await create();
    await undo();
    expect(host.querySelector(itemSelector)).toBeNull();
    await undo();
    expect(host.querySelector('[data-stroke-id]')).toBeNull();
    await redo();
    expect(writes.at(-1)?.strokes).toEqual(sketch);
    await redo();
    expect(readText()).toEqual(text);
    await undo();
    await draw('r');
    await redo();
    expect(host.querySelector(itemSelector)).toBeNull();
    expect(one('[data-stroke-kind="rect"]')).toBeTruthy();
  });

  it('redoes a loaded sketch without a session history and clears history on workspace reload', async () => {
    const strokes = [{ id: 'old', points: [[0, 10], [20, 20]] as [number, number][] }];
    await mount([{ ...board(), strokes }]);
    await undo();
    expect(host.querySelector('[data-stroke-id]')).toBeNull();
    await redo();
    expect(writes.at(-1)?.strokes).toEqual(strokes);
    await undo();
    await mount([{ ...board(), texts: [caption] }]);
    await redo();
    expect(readText()).toEqual(caption);
    expect(host.querySelector('[data-stroke-id]')).toBeNull();
  });

  it('redoes a card deletion without mistaking the deleted card for a new Inbox pin', async () => {
    await mount([{ ...board(), texts: [caption], items: [{ ...card, vaultLink: { path: 'Shots.md' } }] }]);
    await click('[data-source-peel="card"]');
    expect(host.querySelector('[data-node-id="card"]')).toBeNull();
    await undo();
    expect(one('[data-node-id="card"]')).toBeTruthy();
    await redo();
    expect(host.querySelector('[data-node-id="card"]')).toBeNull();
    expect(readText()).toEqual(caption);
  });

  it('keeps a later Inbox pin on the board when redoing and undoing a text edit', async () => {
    const pin: InboxItem = { id: 'pin', title: 'New shot', sourceKind: 'other', tags: [], createdAt: stamp };
    await mount([board()], 'local', [pin]);
    const text = await create();
    await undo();
    await key('i');
    await click('[data-inbox-item="pin"] .sb-pocket-pin');
    expect(one('[data-node-id="pin"]')).toBeTruthy();
    await redo();
    expect(readText()).toEqual(text);
    expect(writes.at(-1)?.items).toMatchObject([{ id: 'pin' }]);
    await undo();
    expect(host.querySelector(itemSelector)).toBeNull();
    expect(one('[data-node-id="pin"]')).toBeTruthy();
    expect(writes.at(-1)?.items).toMatchObject([{ id: 'pin' }]);
  });

  it('shows PUBLIC text without an editor, handles, editing shortcuts or saves', async () => {
    await mount([{ ...board(), texts: [caption] }], 'public');
    expect(readText()).toEqual(caption);
    expect(host.querySelector(toolSelector)).toBeNull();
    expect((await key('t')).defaultPrevented).toBe(false);
    await pointer(stage(), 'pointerdown', 200, 200);
    await pointer(stage(), 'pointerup', 200, 200);
    await move();
    await doubleClick(item());
    await key('Enter');
    await key('Backspace');
    expect(host.querySelector(editorSelector + ', [data-resize-corner]')).toBeNull();
    expect(item().dataset.selected).toBeUndefined();
    expect(readText()).toEqual(caption);
    expect(writes).toHaveLength(0);
  });
});
