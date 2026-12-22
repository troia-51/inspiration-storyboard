// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { estimateFreeTextBounds, normalizeFreeTextContent } from '../src/core/freeText';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { parseBoardFromMarkdown, serializeAndValidateBoardToMarkdown } from '../src/core/storyboardMarkdown';
import type { BoardDocument } from '../src/core/types';
import { boardWithIds, memoryVault } from './propertyFixtures';

const caption = { id: 'caption', x: 300, y: 200, fontSize: 24, text: 'Frame' };
const captionSelector = '[data-free-text-id="caption"]';
const editorSelector = '[data-free-text-editor]';
const path = (slug: string) => 'Storyboard/' + slug + '.storyboard.md';
const cleanup: (() => void)[] = [];

function board(slug = 'alpha', ...ids: string[]): BoardDocument {
  return { ...boardWithIds(...ids), id: slug, slug, title: slug, texts: [caption] };
}

function connected(slug = 'alpha', label?: string): BoardDocument {
  return {
    ...board(slug, 'c'),
    judgmentNotes: [{ id: 'n', text: 'Note', x: 0, y: 300, width: 260 }],
    connections: [{ id: 'E1', fromId: 'c', toId: 'n', label }],
  };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(760);
});

afterEach(async () => {
  await act(async () => { for (const unmount of cleanup.splice(0)) unmount(); });
  window.history.replaceState(null, '', '/');
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const dispatch = (target: EventTarget, event: Event) => act(async () => { target.dispatchEvent(event); });
const doubleClick = (target: Element) => dispatch(target, new MouseEvent('dblclick', { bubbles: true, detail: 2 }));

async function key(target: EventTarget, key: string, mods: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...mods });
  await dispatch(target, event);
  return event;
}

async function type(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
  const proto = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, text);
  await dispatch(field, new Event('input', { bubbles: true }));
  expect(field.value).toBe(text);
}

async function mount(seed = board(), second?: BoardDocument) {
  const vault = memoryVault(path(seed.slug), seed);
  if (second) vault.files.set(path(second.slug), serializeAndValidateBoardToMarkdown(second));
  const adapter = vault.pane();
  const el = document.body.appendChild(document.createElement('section'));
  const root = createRoot(el);
  cleanup.push(() => {
    root.unmount();
    adapter.dispose();
    el.remove();
  });
  await act(async () => root.render(<App adapter={adapter} initialBoardId={seed.id} disableHashSync={!second} />));
  await advance(100);

  function one<T extends Element = HTMLElement>(selector: string) {
    const element = el.querySelector<T>(selector);
    if (!element) throw new Error('Missing ' + selector);
    return element;
  }
  const shell = one('.sb-app-shell');
  const node = (id: string) => one('[data-node-wrapper="' + id + '"]');
  function disk(slug = seed.slug) {
    const parsed = parseBoardFromMarkdown(vault.files.get(path(slug))!);
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.board;
  }
  function pointerEvent(type: string, x: number, y: number, init: PointerEventInit = {}) {
    const transform = one('.sb-world').style.transform;
    const camera = transform.match(/translate3d\(([^,]+)px, ([^,]+)px, 0\) scale\(([^)]+)\)/);
    if (!camera) throw new Error('Missing canvas transform: ' + transform);
    const [, tx, ty, scale] = camera.map(Number);
    return new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 7, isPrimary: true, button: 0,
      buttons: type === 'pointerdown' || type === 'pointermove' ? 1 : 0,
      clientX: tx + x * scale, clientY: ty + y * scale, ...init,
    });
  }
  const pointer = (target: EventTarget, type: string, x: number, y: number, init?: PointerEventInit) =>
    dispatch(target, pointerEvent(type, x, y, init));
  async function moveCaption() {
    await pointer(one(captionSelector), 'pointerdown', 310, 210);
    await pointer(window, 'pointermove', 410, 210);
    await pointer(window, 'pointerup', 410, 210);
  }
  async function selectCaption() {
    await pointer(one(captionSelector), 'pointerdown', 310, 210);
    await pointer(window, 'pointerup', 310, 210);
    expect(one(captionSelector).dataset.selected).toBe('true');
  }
  async function prepareRedo() {
    await moveCaption();
    expect(disk().texts?.[0].x).toBe(400);
    await key(shell, 'z', { metaKey: true });
    expect(disk().texts?.[0].x).toBe(300);
  }
  const redo = () => key(shell, 'Z', { metaKey: true, shiftKey: true });

  // Hold an unrelated caption save outside the vault queue. A second pane can
  // now save while the gesture is active, and the real adapter merges both.
  async function pauseForPeer() {
    const save = adapter.saveBoard;
    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    let merged!: Promise<BoardDocument>;
    vi.spyOn(adapter, 'saveBoard').mockImplementationOnce(snapshot => {
      merged = gate.then(() => save(snapshot));
      return merged;
    });
    await moveCaption();
    expect(disk().texts?.[0].x).toBe(300);
    return async (edit: (current: BoardDocument) => BoardDocument, beforePaint?: () => void) => {
      const peer = vault.pane();
      const [current] = (await peer.loadWorkspace()).boards;
      await peer.saveBoard(edit(current));
      peer.dispose();
      await act(async () => {
        resume();
        await merged;
        beforePaint?.();
      });
      expect(disk().texts?.[0].x).toBe(400);
    };
  }
  async function switchTo(slug: string) {
    await act(async () => {
      window.location.hash = '#board=' + slug;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(one('[data-board-tab-slug][aria-current="page"]').dataset.boardTabSlug).toBe(slug);
  }
  return {
    el, shell, adapter, one, node, disk, pointerEvent, pointer, selectCaption, moveCaption,
    prepareRedo, redo, pauseForPeer, switchTo,
  };
}

describe('Wave 5 · concurrent canvas edits', () => {
  it.each(['pointercancel', 'pointerup'])('P0-21 · %s clears the preview and respects a new pin', async end => {
    const pane = await mount(board('alpha', 'c'));
    const peerEdit = await pane.pauseForPeer();
    await pane.pointer(pane.one('[data-node-id="c"]'), 'pointerdown', 10, 20);
    await pane.pointer(window, 'pointermove', 50, 20);
    expect(pane.node('c').style.left).toBe('40px');
    await peerEdit(current => ({ ...current, items: [{ ...current.items[0], x: 100, verdict: 'keep' }] }));
    const pinned = { id: 'c', x: 100, y: 0, verdict: 'keep' };
    expect(pane.disk().items[0]).toMatchObject(pinned);
    expect(pane.node('c').dataset.pinned).toBe('true');
    await pane.pointer(window, end, 50, 20);
    expect.soft(pane.disk().items[0]).toMatchObject(pinned);
    expect(pane.node('c').dataset.pinned).toBe('true');
    expect(pane.node('c').classList.contains('is-dragging')).toBe(false);
    expect(pane.node('c').style.left).toBe('100px');
  });

  it.each(['changed', 'deleted'])('P0-22 · confirming a draft after a peer %s its text preserves both sides', async change => {
    const title = { ...caption, id: 'title', x: 600, text: 'Before' };
    const pane = await mount({ ...board(), texts: [caption, title] });
    const peerEdit = await pane.pauseForPeer();
    await doubleClick(pane.one('[data-free-text-id="title"]'));
    const editor = pane.one<HTMLTextAreaElement>(editorSelector);
    expect(editor.value).toBe('Before');
    await type(editor, 'DRAFT_A');
    const peerText = change === 'deleted' ? undefined : 'PEER_NEW_TEXT';
    await peerEdit(current => ({
      ...current, texts: peerText ? [caption, { ...title, text: peerText }] : [caption],
    }));
    const saved = () => pane.disk().texts?.find(item => item.id === 'title')?.text;
    expect(saved()).toBe(peerText);
    const active = pane.el.querySelector(editorSelector);
    if (active) await key(active, 'Enter', { metaKey: true });
    await advance(500);
    const inEditor = Array.from(pane.el.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('textarea, input'))
      .some(field => field.value === 'DRAFT_A');
    const inPrompt = Array.from(pane.el.querySelectorAll('[role="alert"], [role="dialog"], [role="status"]'))
      .some(prompt => prompt.textContent?.includes('DRAFT_A'));
    const separateCopy = pane.disk().texts?.some(item => item.id !== 'title' && item.text === 'DRAFT_A');
    expect.soft(saved(), 'peer content on disk').toBe(peerText);
    expect(inEditor || inPrompt || separateCopy, 'local draft still available').toBe(true);
  });
});

describe('Wave 5 · switching boards via the URL', () => {
  it('P1-01 · blurring an edge label cannot overwrite the same edge ID on beta', async () => {
    const pane = await mount(connected('alpha', 'alpha-old'), connected('beta', 'beta-safe'));
    await doubleClick(pane.one('[data-edge-hit="E1"]'));
    const input = pane.one<HTMLInputElement>('.sb-edge-input');
    expect(input.value).toBe('alpha-old');
    await type(input, 'WRONG_BOARD_LABEL');
    await pane.switchTo('beta');
    await act(async () => pane.el.querySelector<HTMLInputElement>('.sb-edge-input')?.blur());
    await advance(500);
    expect.soft(pane.disk('beta').connections).toMatchObject([{ id: 'E1', label: 'beta-safe' }]);
    expect(pane.el.querySelector('[data-edge-label="E1"] span')?.textContent).toBe('beta-safe');
  });

  it('P1-13 · saves an open free text draft to alpha across a round trip to beta', async () => {
    const pane = await mount(board(), { ...board('beta'), texts: [] });
    await doubleClick(pane.one(captionSelector));
    await type(pane.one<HTMLTextAreaElement>(editorSelector), 'UNCOMMITTED_TEXT');
    await pane.switchTo('beta');
    await pane.switchTo('alpha');
    await advance(500);
    expect(pane.disk('beta').texts ?? []).toEqual([]);
    expect.soft(pane.disk().texts?.[0].text).toBe('UNCOMMITTED_TEXT');
    expect(pane.one(captionSelector).textContent).toBe('UNCOMMITTED_TEXT');
  });
});

describe('Wave 5 · ending canvas gestures', () => {
  it.each(['active', 'unrelated'])('P1-14 · cancellation from the %s pointer cannot commit a bend or erase Redo', async origin => {
    const pane = await mount(connected());
    await pane.prepareRedo();
    const edge = () => pane.one<SVGPathElement>('[data-edge-hit="E1"]');
    const curve = () => edge().getAttribute('d');
    const straight = curve();
    await pane.pointer(edge(), 'pointerdown', 60, 270);
    const handle = pane.one<SVGCircleElement>('[data-edge-bend-handle="E1"]');
    await pane.pointer(handle, 'pointerdown', Number(handle.getAttribute('cx')), Number(handle.getAttribute('cy')));
    await pane.pointer(window, 'pointermove', 350, 180);
    const preview = curve();
    expect(preview).not.toBe(straight);
    if (origin === 'unrelated') {
      await pane.pointer(window, 'pointermove', 480, 240, { pointerId: 8 });
      expect.soft(curve(), 'only the active pointer can bend the curve').toBe(preview);
      await pane.pointer(window, 'pointercancel', 480, 240, { pointerId: 8 });
      expect.soft(pane.disk().connections[0].bend).toBeUndefined();
      const afterCancel = curve();
      await pane.pointer(window, 'pointermove', 400, 190);
      expect.soft(curve(), 'the original pointer is still dragging').not.toBe(afterCancel);
    }
    await pane.pointer(window, 'pointercancel', 400, 190);
    expect.soft(pane.disk().connections[0].bend).toBeUndefined();
    expect.soft(curve()).toBe(straight);
    await pane.redo();
    expect(pane.disk().texts?.[0].x, 'Redo replays the caption move').toBe(400);
  });

  it('P1-15 · releases a text drag at x=400 even when the last move only reached 350', async () => {
    const pane = await mount();
    const text = pane.one(captionSelector);
    await pane.pointer(text, 'pointerdown', 310, 210);
    await pane.pointer(window, 'pointermove', 360, 210);
    expect(text.style.left).toBe('350px');
    await pane.pointer(window, 'pointerup', 410, 210);
    expect.soft(pane.disk().texts?.[0].x).toBe(400);
    expect(pane.one(captionSelector).style.left).toBe('400px');
  });

  it.each([
    { altKey: false, fontSize: 48, x: 300, y: 200 },
    { altKey: true, fontSize: 72, x: 180, y: 160 },
  ])('P1-15 · resizes from the last corner position and Alt state on pointerup (Alt=$altKey)', async expected => {
    const pane = await mount();
    await pane.selectCaption();
    const text = pane.one(captionSelector);
    Object.defineProperties(text, { offsetWidth: { value: 120 }, offsetHeight: { value: 40 } });
    await pane.pointer(pane.one('[data-resize-corner="se"]'), 'pointerdown', 420, 240);
    await pane.pointer(window, 'pointermove', 480, 260);
    expect(text.style.fontSize).toBe('36px');
    // Extending by a full diagonal doubles the size, or triples it around the centre.
    const { altKey, ...size } = expected;
    await pane.pointer(window, 'pointerup', 540, 280, { altKey });
    expect.soft(pane.disk().texts?.[0]).toMatchObject(size);
    expect(pane.one(captionSelector).style.fontSize).toBe(size.fontSize + 'px');
  });
});

describe('Wave 5 · keyboard ownership', () => {
  describe.each(['button', 'link'])('focused %s', control => {
    it.each(['Delete', 'Backspace', 'Enter'])('P1-16 · %s belongs to the control, leaving selected text alone', async name => {
      const pane = await mount();
      await pane.selectCaption();
      const zoom = pane.one<HTMLButtonElement>('button[aria-label="Zoom in"]');
      let target: HTMLElement = zoom;
      if (control === 'link') {
        const link = document.createElement('a');
        link.href = '#help';
        link.textContent = 'Help';
        zoom.after(link);
        target = link;
      }
      await act(async () => target.focus());
      expect(document.activeElement).toBe(target);
      const event = await key(target, name);
      expect.soft(event.defaultPrevented).toBe(false);
      expect.soft(pane.disk().texts).toEqual([caption]);
      expect.soft(pane.el.querySelector(editorSelector)).toBeNull();
      expect(pane.el.querySelector(captionSelector)?.textContent).toBe('Frame');
    });
  });

  it('P1-17 · Cmd+Z on body undoes only the last-interacted pane B', async () => {
    const a = await mount(board('alpha'));
    const b = await mount(board('beta'));
    await a.moveCaption();
    await b.moveCaption();
    expect([a.disk().texts?.[0].x, b.disk().texts?.[0].x]).toEqual([400, 400]);
    const beforeA = a.disk();
    const stage = b.one('.sb-canvas-stage');
    await b.pointer(stage, 'pointerdown', 100, 100);
    await b.pointer(stage, 'pointerup', 100, 100);
    await act(async () => (document.activeElement as HTMLElement)?.blur());
    expect(document.activeElement).toBe(document.body);
    await key(document.body, 'z', { metaKey: true });
    expect.soft(a.disk()).toEqual(beforeA);
    expect.soft(b.disk().texts).toEqual([caption]);
    expect([a, b].map(pane => pane.one(captionSelector).style.left)).toEqual(['400px', '300px']);
  });
});

describe('Wave 5 · free text line endings', () => {
  it('P1-18 · bare CR normalizes to LF and occupies the same two lines', () => {
    expect.soft(normalizeFreeTextContent('a\rb')).toBe('a\nb');
    const bounds = (text: string) => estimateFreeTextBounds({ ...caption, text });
    expect.soft(bounds('a\rb')).toEqual(bounds('a\nb'));
    expect(bounds('a\rb').height).toBe(2 * bounds('a').height);
  });

  it('P1-18 · Escape without typing preserves CRLF and Redo without a save', async () => {
    const original = { ...caption, text: 'A\r\nB' };
    const pane = await mount({ ...board(), texts: [original] });
    await pane.prepareRedo();
    expect(pane.disk().texts).toEqual([original]);
    const save = vi.spyOn(pane.adapter, 'saveBoard');
    await doubleClick(pane.one(captionSelector));
    await key(pane.one(editorSelector), 'Escape');
    await advance(500);
    expect(pane.el.querySelector(editorSelector)).toBeNull();
    expect.soft(save).not.toHaveBeenCalled();
    expect.soft(pane.disk().texts).toEqual([original]);
    await pane.redo();
    expect(pane.disk().texts).toEqual([{ ...original, x: 400 }]);
  });
});

describe('Wave 5 · reparenting during a peer update', () => {
  async function dragOverParent() {
    const seed = board('alpha', 'p', 'c', 'x');
    Object.assign(seed.items[1], { x: -200, y: 184 });
    Object.assign(seed.items[2], { x: 360, y: 184 });
    seed.connections = [{ id: 'E1', fromId: 'p', toId: 'c' }];
    const pane = await mount(seed);
    for (const { id } of seed.items) Object.defineProperty(pane.node(id), 'offsetHeight', { value: 100 });
    const peerEdit = await pane.pauseForPeer();
    await pane.pointer(pane.one('[data-node-id="x"]'), 'pointerdown', 380, 204);
    await pane.pointer(window, 'pointermove', 20, 20);
    expect(pane.node('p').querySelector('.sb-drop-badge')).not.toBeNull();
    return { pane, peerEdit };
  }

  it('P1-23 · a drop before the next paint keeps the new child clear of the live pinned sibling', async () => {
    const { pane, peerEdit } = await dragOverParent();
    // Release after the merge arrives but before the canvas has painted c at (0, 184).
    await peerEdit(current => ({
      ...current,
      items: current.items.map(item => item.id === 'c' ? { ...item, verdict: 'keep', x: 0, y: 184 } : item),
    }), () => window.dispatchEvent(pane.pointerEvent('pointerup', 20, 20)));
    const saved = pane.disk();
    const c = saved.items.find(item => item.id === 'c')!;
    const x = saved.items.find(item => item.id === 'x')!;
    expect(c).toMatchObject({ verdict: 'keep', x: 0, y: 184 });
    expect(saved.connections).toContainEqual(expect.objectContaining({ fromId: 'p', toId: 'x' }));
    const overlapX = Math.max(0, Math.min(x.x + x.width, c.x + c.width) - Math.max(x.x, c.x));
    const overlapY = Math.max(0, 100 - Math.abs(x.y - c.y));
    expect(overlapX * overlapY, 'overlap area of x and pinned c').toBe(0);
  });

  it('P1-23 · the drop cannot link or move x if a peer pinned x during the drag', async () => {
    const { pane, peerEdit } = await dragOverParent();
    const pinned = { id: 'x', x: 460, y: 184, verdict: 'keep' as const };
    await peerEdit(current => ({
      ...current, items: current.items.map(item => item.id === 'x' ? { ...item, ...pinned } : item),
    }));
    expect(pane.node('x').dataset.pinned).toBe('true');
    await pane.pointer(window, 'pointerup', 20, 20);
    const saved = pane.disk();
    expect.soft(saved.connections).toEqual([{ id: 'E1', fromId: 'p', toId: 'c' }]);
    expect.soft(saved.items.find(item => item.id === 'x')).toMatchObject(pinned);
    expect(pane.node('x').style.left).toBe('460px');
    expect(pane.node('x').style.top).toBe('184px');
  });
});
