import { getEventListeners } from 'node:events';
import { readFileSync } from 'node:fs';
import { parse } from 'postcss';
import { act, createElement, StrictMode } from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import * as client from '../src/api/client';
import { computeRoutedEdges, type EdgeNodeBox } from '../src/core/edgeRouting';
import { buildPublicSnapshot } from '../src/core/publishFilter';
import { createBoard } from '../src/core/store';
import { isBoardOrder, type BoardDocument, type SiteConfig, type SitePatch, type WorkspaceState } from '../src/core/types';

// As in Round 11, React DOM owns reconciliation, refs, delegated events and effects.
// Provide just the browser surfaces App and the real StoryboardCanvas need in Node.
class Host extends EventTarget {
  children: Host[] = [];
  parentNode: Host | null = null;
  attrs = new Map<string, string>();
  style = { setProperty(name: string, value: string) { Object.assign(this, { [name]: value }); } };
  textContent = '';
  nodeValue = '';
  value = '';
  clientWidth = 1280;
  clientHeight = 800;
  offsetHeight = 240;
  scrollLeft = 0;
  constructor(readonly tag: string, readonly nodeType = 1) { super(); }
  get nodeName() { return this.tag.toUpperCase(); }
  get tagName() { return this.nodeName; }
  get ownerDocument() { return window.document; }
  get text(): string { return this.nodeValue || this.textContent || this.children.map(c => c.text).join(''); }
  get dataset() { return { nodeWrapper: this.getAttribute('data-node-wrapper'), boardTabSlug: this.getAttribute('data-board-tab-slug') }; }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  hasAttribute(name: string) { return this.attrs.has(name); }
  setAttribute(name: string, value: string) { this.attrs.set(name, String(value)); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  contains(child: Host | null): boolean {
    return child === this || (!!child?.parentNode && this.contains(child.parentNode));
  }
  focus() { doc.activeElement = this; }
  blur() {
    if (doc.activeElement !== this) return;
    doc.activeElement = null;
    dispatch(this, 'focusout');
  }
  appendChild(child: Host) { this.insertBefore(child, null); }
  insertBefore(child: Host, before: Host | null) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child);
  }
  removeChild(child: Host) {
    if (child.contains(doc.activeElement)) doc.activeElement = null;
    this.children.splice(this.children.indexOf(child), 1);
    child.parentNode = null;
  }
  matches(selector: string): boolean {
    if (selector.startsWith('.')) return !!this.getAttribute('class')?.split(/\s+/).includes(selector.slice(1));
    if (selector.startsWith('[')) return this.hasAttribute(selector.slice(1, -1));
    return selector === '*' || selector === this.tag;
  }
  closest(selector: string): Host | null {
    return selector.split(/\s*,\s*/).some(s => this.matches(s)) ? this : this.parentNode?.closest(selector) ?? null;
  }
  querySelectorAll(selector: string): Host[] {
    return this.children.flatMap(child => child.matches(selector)
      ? [child, ...child.querySelectorAll(selector)] : child.querySelectorAll(selector));
  }
  one(selector: string) {
    const found = this.querySelectorAll(selector);
    expect(found, selector).toHaveLength(1);
    return found[0];
  }
  // Layout follows actual DOM order, including React's keyed moves. Leave 2px gaps.
  getBoundingClientRect() {
    if (this.dataset.boardTabSlug && this.parentNode) {
      const left = 100 + 100 * this.parentNode.children.indexOf(this) - this.parentNode.scrollLeft;
      return { left, right: left + 98, width: 98, top: 18, bottom: 42, height: 24 };
    }
    return { left: 0, right: this.clientWidth, width: this.clientWidth, top: 0, bottom: this.clientHeight, height: this.clientHeight };
  }
}

function makeDocument() {
  return Object.assign(new EventTarget(), {
    title: '', oninput: null, activeElement: null as Host | null, documentElement: container,
    createElement: (tag: string) => new Host(tag),
    createElementNS: (_: string, tag: string) => new Host(tag),
    createTextNode: (nodeValue: string) => Object.assign(new Host('#text', 3), { nodeValue }),
  });
}
let container: Host;
let doc: ReturnType<typeof makeDocument>;
let root: Root;
let url: URL;
const replaceState = vi.fn((_state: unknown, _title: string, path: string) => { url.href = new URL(path, url).href; });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('customElements', { get: () => Host });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 16));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  container = new Host('#fragment', 11);
  doc = makeDocument();
  url = new URL('https://studio.test/');
  replaceState.mockClear();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    document: doc, HTMLIFrameElement: class {}, innerWidth: 1280, innerHeight: 800,
    location: url, history: { replaceState }, setTimeout, clearTimeout, getSelection: () => null,
    requestAnimationFrame, cancelAnimationFrame,
  }));
  // React checks for input event support once, at module initialization.
  const { createRoot } = await import('react-dom/client');
  root = createRoot(container as unknown as DocumentFragment);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const render = () => act(async () => root.render(createElement(StrictMode, null, createElement(App))));
const detach = () => act(async () => root.render(null));
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const all = (selector: string) => container.querySelectorAll(selector);
const tabs = () => all('[data-board-tab-slug]');
const order = () => tabs().map(t => t.dataset.boardTabSlug);
function tab(slug: string) {
  const found = tabs().filter(t => t.dataset.boardTabSlug === slug);
  expect(found, slug).toHaveLength(1);
  return found[0];
}
function active() {
  const marked = tabs().filter(t => t.matches('.is-active'));
  expect(marked).toHaveLength(1);
  expect(tabs().filter(t => t.getAttribute('aria-current') === 'page')).toEqual(marked);
  return marked[0].dataset.boardTabSlug;
}
const dragging = () => all('.is-dragging-tab').map(t => t.dataset.boardTabSlug);
const markers = () => all('[data-drop-side]').map(t => [t.dataset.boardTabSlug, t.getAttribute('data-drop-side')]);
const errors = () => all('.sb-toast-error').map(e => e.text);
function dispatch(target: Host | Window, type: string, init = {}) {
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), init);
  Object.defineProperty(event, 'target', { value: target });
  if (target instanceof Host) container.dispatchEvent(event);
  if (!event.cancelBubble) window.dispatchEvent(event);
  return event;
}
async function fire(target: Host | Window, type: string, init = {}) {
  let event!: Event;
  await act(async () => { event = dispatch(target, type, init); });
  return event;
}
function pointer(type: string, x: number, target: Host | Window = window, init: Partial<PointerEvent> = {}) {
  return fire(target, type, {
    clientX: x, clientY: 30, button: 0, buttons: type === 'pointerdown' || type === 'pointermove' ? 1 : 0,
    pointerType: 'mouse', pointerId: 1, isPrimary: true, ...init,
  });
}
const center = (slug: string) => tab(slug).getBoundingClientRect().left + 49;
const down = (slug: string, init?: Partial<PointerEvent>) => pointer('pointerdown', center(slug), tab(slug), init);
const move = (x: number, init?: Partial<PointerEvent>) => pointer('pointermove', x, window, init);
const up = (x: number, target: Host | Window = window) => pointer('pointerup', x, target);
const click = (slug: string) => pointer('click', center(slug), tab(slug), { detail: 1 });
async function tap(slug: string) {
  await down(slug);
  await up(center(slug), tab(slug));
  await click(slug);
}
async function drag(slug: string, x: number) {
  await down(slug);
  await move(x);
  await up(x);
}
function key(slug: string, key: string, modifiers: Partial<KeyboardEvent> = { altKey: true }) {
  tab(slug).focus();
  return fire(tab(slug), 'keydown', { key, ...modifiers });
}
async function navigate(hash: string) {
  url.hash = hash;
  await fire(window, 'hashchange');
}
async function resize(width: number) {
  window.innerWidth = width;
  await fire(window, 'resize');
}

const initial = ['alpha', 'beta', 'charlie', 'delta'];
const swapped = ['beta', 'alpha', 'charlie', 'delta'];
const updatedAt = '2026-12-19T00:00:00Z';
function board(slug: string) {
  return createBoard({ id: 'id-' + slug, slug, title: slug, published: slug !== 'draft', updatedAt });
}

// Delay individual HTTP responses, keeping both the client's JSON validation and
// the server's patch semantics. Only successful PUTs change the next response.
async function openApp(options: {
  path?: string; boards?: BoardDocument[]; boardOrder?: readonly string[]; mode?: WorkspaceState['mode'];
  holdSite?: boolean; holdCreate?: boolean;
} = {}) {
  url.href = new URL(options.path ?? '/', url).href;
  const boards = options.boards?.slice() ?? initial.map(board);
  let site: SiteConfig = { title: 'Studio', subtitle: '', author: '', handle: '', bio: '',
    ...(options.boardOrder !== undefined ? { boardOrder: [...options.boardOrder] } : {}) };
  vi.spyOn(client, 'loadWorkspace').mockImplementation(async () => options.mode === 'public'
    ? buildPublicSnapshot(site, boards).snapshot
    : { mode: 'local', site, boards: [...boards], inbox: [] });
  const requests: { patch: SitePatch; respond: (ok: boolean) => void }[] = [];
  const creates: { board: BoardDocument; finish: () => void }[] = [];
  const fetch = vi.fn(async (endpoint: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (endpoint === '/__local/site' && init.method === 'PUT') {
      return new Promise<Response>(resolve => {
        const respond = (ok: boolean) => {
          if (!ok) return resolve(Response.json({ error: 'Write rejected' }, { status: 503 }));
          site = { ...site, ...body };
          resolve(Response.json(site));
        };
        requests.push({ patch: body, respond });
        if (!options.holdSite) respond(true);
      });
    }
    if (endpoint === '/__local/boards' && init.method === 'POST') {
      const created = createBoard({ ...body, updatedAt });
      return new Promise<Response>(resolve => {
        const finish = () => { boards.push(created); resolve(Response.json(created, { status: 201 })); };
        creates.push({ board: created, finish });
        if (!options.holdCreate) finish();
      });
    }
    if (endpoint.startsWith('/__local/boards/') && init.method === 'PUT') return Response.json(body);
    throw new Error('Unexpected request ' + endpoint);
  });
  vi.stubGlobal('fetch', fetch);
  const save = vi.spyOn(client, 'saveSiteRemote');
  const saveBoard = vi.spyOn(client, 'saveBoardRemote');
  await render();
  return {
    save, saveBoard, fetch, creates, site: () => site,
    writes: () => requests.map(r => r.patch),
    reply: (index: number, ok: boolean) => act(async () => requests[index].respond(ok)),
    finishCreate: () => act(async () => creates[0].finish()),
  };
}

async function rename() {
  await fire(container.one('.sb-title-trigger'), 'click');
  const input = container.one('.sb-title-input');
  input.value = 'Revised';
  await fire(input, 'input');
  await fire(input, 'keydown', { key: 'Enter' });
}
async function createDraft() {
  await fire(container.one('.add-tab'), 'click');
  const form = container.one('.sb-new-board-pop');
  const input = form.one('input');
  input.value = 'Echo';
  await fire(input, 'input');
  expect(form.one('button').hasAttribute('disabled')).toBe(false);
  await fire(form, 'submit');
}

describe('Round 12 · pointer threshold', () => {
  it('switches on a sub-threshold click, including a diagonal movement', async () => {
    const app = await openApp();
    await down('beta');
    await move(253, { clientY: 34 });
    expect(dragging()).toEqual([]);
    await pointer('pointerup', 253, tab('beta'), { clientY: 34 });
    await click('beta');
    expect(active()).toBe('beta');
    expect(app.save).not.toHaveBeenCalled();
  });

  it.each([[6, 0], [0, 6], [5, 4]])('engages at displacement (%i, %i) and consumes only the release click', async (dx, dy) => {
    const app = await openApp();
    await down('beta');
    await move(249 + dx, { clientY: 30 + dy });
    expect(dragging()).toEqual(['beta']);
    expect(markers()).toEqual([]);
    await pointer('pointerup', 249 + dx, tab('beta'), { clientY: 30 + dy });
    await pointer('click', 249 + dx, tab('beta'), { clientY: 30 + dy, detail: 1 });
    expect(active()).toBe('alpha');
    expect(dragging()).toEqual([]);
    await tap('beta');
    expect(active()).toBe('beta');
    expect(app.save).not.toHaveBeenCalled();
  });

  it('can press on a nested grip dot and release below the tab strip', async () => {
    const app = await openApp();
    const grip = tab('beta').one('.sb-tab-grip');
    await pointer('pointerdown', 210, grip.querySelectorAll('circle')[0]);
    await move(120, { clientY: 70 });
    expect(markers()).toEqual([['alpha', 'before']]);
    await pointer('pointerup', 120, window, { clientY: 70 });
    expect(app.writes()).toEqual([{ boardOrder: swapped }]);
    expect(active()).toBe('alpha');
  });
});

describe('Round 12 · drop position and click ownership', () => {
  // x=99,199,... are gaps. Each internal source has two adjacent no-op gaps.
  it.each([
    ['delta', 99, 'alpha', 'before', 'delta alpha beta charlie'],
    ['charlie', 199, 'beta', 'before', 'alpha charlie beta delta'],
    ['alpha', 299, 'charlie', 'before', 'beta alpha charlie delta'],
    ['beta', 399, 'delta', 'before', 'alpha charlie beta delta'],
    ['alpha', 499, 'delta', 'after', 'beta charlie delta alpha'],
    ['alpha', 99, null, null, initial.join(' ')],
    ['beta', 199, null, null, initial.join(' ')],
    ['beta', 299, null, null, initial.join(' ')],
    ['delta', 499, null, null, initial.join(' ')],
  ] as const)('drops %s at x=%i', async (slug, x, over, side, result) => {
    const app = await openApp();
    await down(slug);
    await move(x);
    expect(dragging()).toEqual([slug]);
    expect(markers()).toEqual(over ? [[over, side]] : []);
    expect(order()).toEqual(initial);
    expect(app.writes()).toEqual([]);
    await up(x);
    const expected = result.split(' ');
    expect(order()).toEqual(expected);
    expect(app.writes()).toEqual(over ? [{ boardOrder: expected }] : []);
    expect(markers()).toEqual([]);
    expect(dragging()).toEqual([]);
    expect(active()).toBe('alpha');
    expect(tab(expected[0]).getAttribute('title')).toContain('Default opening board');
  });

  it('uses live midpoints for unequal tab widths', async () => {
    const app = await openApp();
    const widths = [70, 210, 50, 130];
    let left = 100;
    tabs().forEach((node, i) => {
      const width = widths[i];
      vi.spyOn(node, 'getBoundingClientRect').mockReturnValue({ left, width, right: left + width, height: 24, top: 18, bottom: 42 });
      left += width + 2;
    });
    await down('delta');
    await move(276);
    expect(markers()).toEqual([['beta', 'before']]);
    await move(278);
    expect(markers()).toEqual([['charlie', 'before']]);
    await up(278);
    expect(app.writes()).toEqual([{ boardOrder: ['alpha', 'beta', 'delta', 'charlie'] }]);
  });

  it('recomputes slots from current client rects if the tab strip scrolls during a drag', async () => {
    const app = await openApp();
    const nav = container.one('.sb-board-tabs');
    nav.clientWidth = 200;
    await down('alpha');
    await move(285);
    expect(markers()).toEqual([['charlie', 'before']]);
    nav.scrollLeft = 180;
    await move(285);
    expect(markers()).toEqual([['delta', 'after']]);
    await up(285);
    expect(app.writes()).toEqual([{ boardOrder: ['beta', 'charlie', 'delta', 'alpha'] }]);
  });

  it('uses a different valid final pointerup slot even without a last move', async () => {
    const app = await openApp();
    await down('beta');
    await move(499);
    await up(99);
    expect(order()).toEqual(swapped);
    expect(app.writes()).toEqual([{ boardOrder: swapped }]);
  });

  it('honors a return to the original slot on pointerup, discarding the last preview', async () => {
    const app = await openApp();
    await down('beta');
    await move(499);
    expect(markers()).toEqual([['delta', 'after']]);
    await up(249, tab('beta'));
    await pointer('click', 249, tab('beta'), { detail: 1 });
    expect({ order: order(), writes: app.writes(), active: active() }).toEqual({
      order: initial, writes: [], active: 'alpha',
    });
  });

  it('checks displacement on release when no pointermove was delivered', async () => {
    const app = await openApp();
    await down('beta');
    await up(99);
    expect(app.writes()).toEqual([{ boardOrder: swapped }]);
  });

  it('switches on a fresh click after an outside drop with no source click', async () => {
    const app = await openApp();
    await drag('beta', 99);
    await advance(50);
    await tap('charlie');
    expect(active()).toBe('charlie');
    expect(app.writes()).toEqual([{ boardOrder: swapped }]);
  });

  it('accepts a complete new press and release before timers run after an outside drop', async () => {
    await openApp();
    await drag('beta', 99);
    expect(order()).toEqual(swapped);
    await tap('charlie');
    expect(active()).toBe('charlie');
  });

  it('never suppresses a keyboard activation on another tab after an outside drop', async () => {
    await openApp();
    await drag('beta', 99);
    await key('delta', 'Enter', {});
    await fire(tab('delta'), 'click', { detail: 0, pointerId: -1 });
    expect(active()).toBe('delta');
  });

  it('still suppresses the source click when a timer runs between release inside and click', async () => {
    await openApp();
    await down('beta');
    await move(260);
    await up(260, tab('beta'));
    await advance(1);
    await pointer('click', 260, tab('beta'), { detail: 1 });
    expect(active()).toBe('alpha');
  });

  it('suppresses a captured touch release click on the moved source, then accepts a new tap', async () => {
    const app = await openApp();
    const source = tab('beta');
    const touch = { pointerType: 'touch', pointerId: 8 };
    await down('beta', touch);
    await move(99, touch);
    await pointer('pointerup', 99, source, touch);
    await pointer('click', 99, source, { ...touch, detail: 1 });
    expect(active()).toBe('alpha');
    await tap('beta');
    expect(active()).toBe('beta');
    expect(app.writes()).toEqual([{ boardOrder: swapped }]);
  });
});

function listeners() {
  return ['pointermove', 'pointerup', 'pointercancel', 'keydown', 'hashchange'].map(type =>
    getEventListeners(window, type).length);
}

describe('Round 12 · pointer cancellation and cleanup', () => {
  it.each(['Escape', 'pointercancel'])('clears feedback and ignores a late release after %s', async cancel => {
    const app = await openApp();
    const before = listeners();
    await down('beta');
    await move(99);
    expect(markers()).toEqual([['alpha', 'before']]);
    if (cancel === 'Escape') await key('beta', 'Escape', {});
    else await pointer('pointercancel', 99);
    expect(listeners()).toEqual(before);
    expect(markers()).toEqual([]);
    expect(dragging()).toEqual([]);
    await move(499);
    await up(499);
    await tap('delta');
    expect(active()).toBe('delta');
    expect(order()).toEqual(initial);
    expect(app.save).not.toHaveBeenCalled();
  });

  it('does not activate a cancelled drag on release back inside after Escape', async () => {
    const app = await openApp();
    await down('beta');
    await move(99);
    await key('beta', 'Escape', {});
    await up(249, tab('beta'));
    await click('beta');
    expect(app.save).not.toHaveBeenCalled();
    expect(active()).toBe('alpha');
  });

  it('one Escape cancels the tab drag without also exiting the selected canvas tool', async () => {
    await openApp();
    await key('beta', 'h', {});
    expect(container.one('.sb-canvas-stage').matches('.tool-pan')).toBe(true);
    await down('beta');
    await move(99);
    await key('beta', 'Escape', {});
    expect(dragging()).toEqual([]);
    expect(container.one('.sb-canvas-stage').matches('.tool-pan')).toBe(true);
  });

  it.each([1, 2])('ignores mouse button %i without attaching a drag', async button => {
    const app = await openApp();
    const before = listeners();
    await down('beta', { button, buttons: button === 2 ? 2 : 4 });
    expect(listeners()).toEqual(before);
    await move(99);
    await pointer('pointerup', 99, window, { button });
    expect(dragging()).toEqual([]);
    expect(app.save).not.toHaveBeenCalled();
  });

  it('ignores unrelated move, cancel and up events and keeps the owner alive', async () => {
    const app = await openApp();
    await down('beta');
    await move(499, { pointerId: 7 });
    expect(markers()).toEqual([]);
    await move(99);
    for (const type of ['pointermove', 'pointercancel', 'pointerup']) {
      await pointer(type, 499, window, { pointerId: 7 });
      expect(markers()).toEqual([['alpha', 'before']]);
      expect(app.writes()).toEqual([]);
    }
    await up(99);
    expect(app.writes()).toEqual([{ boardOrder: swapped }]);
  });

  it('a second finger cannot start a reorder while the primary touch is elsewhere', async () => {
    const app = await openApp();
    const second = { pointerType: 'touch', pointerId: 12, isPrimary: false };
    await down('beta', second);
    await move(99, second);
    await pointer('pointerup', 99, window, second);
    expect(app.writes()).toEqual([]);
  });

  it.each(['touch', 'pen'])('a second %s pointerdown cannot steal an ongoing touch reorder', async pointerType => {
    const app = await openApp();
    const first = { pointerType: 'touch', pointerId: 11 };
    const second = { pointerType, pointerId: 12, isPrimary: pointerType === 'pen' };
    await down('beta', first);
    await move(99, first);
    await down('delta', second);
    await move(199, second);
    await pointer('pointerup', 199, window, second);
    await pointer('pointerup', 99, window, first);
    expect(app.writes()).toEqual([{ boardOrder: swapped }]);
  });

  it('aborts a lost release on window blur instead of continuing with a hovering mouse', async () => {
    const app = await openApp();
    const before = listeners();
    await down('beta');
    await move(99);
    await fire(window, 'blur');
    await move(499, { buttons: 0 });
    expect({ dragging: dragging(), listeners: listeners() }).toEqual({ dragging: [], listeners: before });
    expect(app.writes()).toEqual([]);
  });

  it('cancels on switching to the mobile stream before release', async () => {
    const app = await openApp();
    await down('beta');
    await move(99);
    await resize(600);
    expect(tabs()).toHaveLength(0);
    await up(99);
    await resize(1280);
    expect({ order: order(), writes: app.writes() }).toEqual({ order: initial, writes: [] });
  });

  it.each(['armed', 'moving', 'released'])('unmount cleans listeners and timers while %s', async phase => {
    const before = listeners();
    const app = await openApp();
    await down('beta');
    if (phase !== 'armed') await move(99);
    if (phase === 'released') await up(99);
    await detach();
    expect(listeners()).toEqual(before);
    expect(vi.getTimerCount()).toBe(0);
    await up(499);
    await advance(100);
    expect(app.save).toHaveBeenCalledTimes(phase === 'released' ? 1 : 0);
  });
});

describe('Round 12 · keyboard reorder and read-only tabs', () => {
  it('moves one position per Alt+Arrow, retaining the same focused button and current board', async () => {
    const app = await openApp();
    const focused = tab('beta');
    const right = ['alpha', 'charlie', 'beta', 'delta'];
    focused.focus();
    for (const [direction, expected] of [
      ['ArrowRight', right], ['ArrowLeft', initial], ['ArrowLeft', swapped],
    ] as const) {
      const event = await fire(focused, 'keydown', { key: direction, altKey: true });
      expect(event.defaultPrevented).toBe(true);
      expect(order()).toEqual(expected);
      expect(tab('beta') === focused && doc.activeElement === focused).toBe(true);
      expect(active()).toBe('alpha');
    }
    expect(app.writes()).toEqual([right, initial, swapped].map(boardOrder => ({ boardOrder })));
    expect(url.hash).toBe('');
  });

  it('keeps keyboard focus when the moved tab is rolled back', async () => {
    const app = await openApp({ holdSite: true });
    const target = tab('alpha');
    await key('alpha', 'ArrowRight');
    expect(order()).toEqual(swapped);
    await app.reply(0, false);
    expect(order()).toEqual(initial);
    expect(doc.activeElement === target && tab('alpha') === target).toBe(true);
  });

  it('does not wrap or save past either end', async () => {
    const app = await openApp();
    await key('alpha', 'ArrowLeft');
    await key('delta', 'ArrowRight');
    expect(order()).toEqual(initial);
    expect(app.save).not.toHaveBeenCalled();
  });

  it('prevents Alt+Left/Right browser history navigation at the two reorder bounds', async () => {
    await openApp();
    const first = await key('alpha', 'ArrowLeft');
    const last = await key('delta', 'ArrowRight');
    expect([first.defaultPrevented, last.defaultPrevented]).toEqual([true, true]);
  });

  it('leaves unmodified arrows, mixed modifiers and other Alt keys alone', async () => {
    const app = await openApp();
    for (const k of ['ArrowLeft', 'ArrowRight']) {
      for (const mods of [{}, { altKey: true, shiftKey: true }, { altKey: true, metaKey: true }, { altKey: true, ctrlKey: true }]) {
        expect((await key('beta', k, mods)).defaultPrevented).toBe(false);
      }
    }
    expect((await key('beta', 'ArrowDown')).defaultPrevented).toBe(false);
    expect(order()).toEqual(initial);
    expect(app.save).not.toHaveBeenCalled();
  });

  it('exposes the reorder affordance only on movable boards and hides grip dots from AT', async () => {
    await openApp();
    const nav = container.one('.sb-board-tabs');
    expect(nav.getAttribute('aria-label')).toBe('Switch board');
    expect(tabs()).toHaveLength(4);
    for (const node of tabs()) {
      expect(node.tag).toBe('button');
      expect(node.matches('.is-draggable')).toBe(true);
      expect(node.getAttribute('title')).toMatch(/Alt.+←.+→/);
      const grip = node.one('.sb-tab-grip');
      expect(grip.tag).toBe('svg');
      expect(grip.getAttribute('aria-hidden')).toBe('true');
      expect(grip.querySelectorAll('circle')).toHaveLength(6);
    }
    expect(container.one('.add-tab').querySelectorAll('.sb-tab-grip')).toEqual([]);
  });

  it.each(['public', 'single'] as const)('keeps %s tabs inert for drag and keyboard reorder', async kind => {
    const app = await openApp(kind === 'public' ? { mode: 'public' } : { boards: [board('alpha')] });
    expect(tabs()).toHaveLength(kind === 'public' ? 4 : 1);
    expect(all('.sb-tab-grip')).toHaveLength(0);
    const before = listeners();
    for (const node of tabs()) {
      const slug = node.dataset.boardTabSlug!;
      expect(node.matches('.is-draggable')).toBe(false);
      expect(node.querySelectorAll('svg')).toHaveLength(0);
      await down(slug);
      expect(listeners()).toEqual(before);
      await move(499);
      expect(dragging()).toEqual([]);
      expect(markers()).toEqual([]);
      await up(499);
      for (const k of ['ArrowLeft', 'ArrowRight']) {
        expect((await key(slug, k)).defaultPrevented).toBe(false);
      }
      await tap(slug);
      expect(active()).toBe(slug);
    }
    expect(app.save).not.toHaveBeenCalled();
    expect(app.fetch).not.toHaveBeenCalled();
    if (kind === 'public') {
      expect(order()).toEqual(initial);
      expect(all('.add-tab')).toHaveLength(0);
      expect(all('.sb-title-trigger')).toHaveLength(0);
    }
  });

  it('enables reorder when creating a second board in a single-board workspace', async () => {
    const app = await openApp({ boards: [board('alpha')] });
    await createDraft();
    expect(all('.sb-tab-grip')).toHaveLength(2);
    await key('echo', 'ArrowLeft');
    expect(app.writes()).toEqual([{ boardOrder: ['echo', 'alpha'] }]);
    expect(active()).toBe('echo');
  });
});

const reorder = () => key('beta', 'ArrowLeft');
const title = () => container.one('.sb-title-text').text;
const orderPatch = { boardOrder: swapped };
const titlePatch = { title: 'Revised' };

function accessibleMessages() {
  const messages: string[] = [];
  for (const host of all('*')) {
    let ancestor: Host | null = host;
    while (ancestor && ancestor.getAttribute('aria-hidden') !== 'true') ancestor = ancestor.parentNode;
    if (ancestor) continue;
    if (['alert', 'status'].includes(host.getAttribute('role') ?? '') ||
        ['assertive', 'polite'].includes(host.getAttribute('aria-live') ?? '')) messages.push(host.text);
  }
  return messages;
}

describe('Round 12 · confirmed order and the site write queue', () => {
  it('sends only the title on rename and keeps the existing ranking', async () => {
    const app = await openApp({ boardOrder: swapped });
    await rename();
    expect(app.writes()).toEqual([titlePatch]);
    expect(doc.title).toBe('Revised');
    expect(order()).toEqual(swapped);
    expect(app.site().boardOrder).toEqual(swapped);
  });

  it.each([
    ['absent', undefined], ['full', initial], ['explicit reset', []], ['partial with stale slug', ['deleted', 'alpha']],
  ] as const)('restores the entire visible order after rejection with %s boardOrder', async (_, ranking) => {
    const app = await openApp({ boardOrder: ranking, holdSite: true });
    expect(order()).toEqual(initial);
    await drag('delta', 299);
    expect(order()).toEqual(['alpha', 'beta', 'delta', 'charlie']);
    expect(app.writes()).toEqual([{ boardOrder: order() }]);
    await app.reply(0, false);
    expect(errors()).toEqual(['Write rejected']);
    expect(active()).toBe('alpha');
    expect(order()).toEqual(initial);
  });

  it('exposes the keyboard reorder confirmation to assistive technology', async () => {
    await openApp();
    // The bundled hose-toast has role=status inside its shadow tree. Model the
    // message after its animation while retaining the actual React ancestors.
    const toast = container.one('hose-toast');
    const status = new Host('span');
    status.setAttribute('role', 'status');
    toast.appendChild(status);
    Object.assign(toast, { show: (message: string) => { status.textContent = message; } });
    await reorder();
    expect(order()).toEqual(swapped);
    expect(status.text).toBe('Board order saved!');
    expect(accessibleMessages().join(' ')).toMatch(/board order|beta/i);
  });

  it('announces a failed reorder to screen readers without moving keyboard focus', async () => {
    const app = await openApp({ holdSite: true });
    await reorder();
    await app.reply(0, false);
    expect(errors()).toEqual(['Write rejected']);
    expect(doc.activeElement === tab('beta')).toBe(true);
    expect(accessibleMessages().join(' ')).toContain('Write rejected');
  });

  it('keeps a site failure visible if the inbox opens before the response', async () => {
    const app = await openApp({ holdSite: true });
    await reorder();
    await key('beta', 'i', {});
    expect(all('.sb-inbox-panel')).toHaveLength(1);
    await app.reply(0, false);
    expect(order()).toEqual(initial);
    expect(container.text).toContain('Write rejected');
  });

  it('clears the error on a successful retry and reopens the confirmed default', async () => {
    const app = await openApp({ holdSite: true });
    await reorder();
    await app.reply(0, false);
    expect(order()).toEqual(initial);
    expect(errors()).toEqual(['Write rejected']);
    await reorder();
    await app.reply(1, true);
    expect(errors()).toEqual([]);
    expect(app.writes()).toEqual([orderPatch, orderPatch]);
    expect(active()).toBe('alpha');
    await detach();
    await render();
    expect(order()).toEqual(swapped);
    expect(active()).toBe('beta');
  });

  it('keeps the second move optimistic, then rolls back to the first acknowledgement', async () => {
    const app = await openApp({ holdSite: true });
    await reorder();
    await key('delta', 'ArrowLeft');
    const latest = ['beta', 'alpha', 'delta', 'charlie'];
    expect(order()).toEqual(latest);
    expect(app.save).toHaveBeenCalledTimes(1);
    await app.reply(0, true);
    expect(order()).toEqual(latest);
    expect(app.writes()).toEqual([orderPatch, { boardOrder: latest }]);
    await app.reply(1, false);
    expect(order()).toEqual(swapped);
    expect(errors()).toEqual(['Write rejected']);
  });

  it('does not let a rejected earlier reorder undo a newer complete ranking', async () => {
    const app = await openApp({ holdSite: true });
    await reorder();
    await key('delta', 'ArrowLeft');
    const latest = ['beta', 'alpha', 'delta', 'charlie'];
    await app.reply(0, false);
    expect(order()).toEqual(latest);
    await app.reply(1, true);
    expect(app.site().boardOrder).toEqual(latest);
    expect(order()).toEqual(latest);
    expect(errors()).toEqual([]);
  });

  for (const first of ['reorder', 'rename'] as const) {
    const orderFirst = first === 'reorder';
    const patches = orderFirst ? [orderPatch, titlePatch] : [titlePatch, orderPatch];
    async function queueBoth() {
      const app = await openApp({ holdSite: true });
      if (orderFirst) { await reorder(); await rename(); }
      else { await rename(); await reorder(); }
      expect(app.writes()).toEqual([patches[0]]);
      expect(app.save).toHaveBeenCalledTimes(1);
      expect(order()).toEqual(swapped);
      expect([title(), doc.title]).toEqual(['Revised', 'Revised']);
      return app;
    }

    it.each([[true, true], [true, false], [false, true], [false, false]])(
      'serializes ' + first + ' first and reconciles both fields (first OK=%s, second OK=%s)', async (ok1, ok2) => {
        const app = await queueBoth();
        await app.reply(0, ok1);
        expect(app.writes()).toEqual(patches);
        expect(app.save.mock.calls.map(([patch]) => patch)).toEqual(patches);
        if (ok1) {
          expect(order()).toEqual(swapped);
          expect(title()).toBe('Revised');
        }
        await app.reply(1, ok2);
        const persistedTitle = (orderFirst ? ok2 : ok1) ? 'Revised' : 'Studio';
        const persistedOrder = (orderFirst ? ok1 : ok2) ? swapped : initial;
        expect(app.site().title).toBe(persistedTitle);
        expect(app.site().boardOrder ?? initial).toEqual(persistedOrder);
        expect([title(), doc.title]).toEqual([persistedTitle, persistedTitle]);
        expect(order()).toEqual(persistedOrder);
        expect(active()).toBe('alpha');
        if (!ok2) expect(errors()).toEqual(['Write rejected']);
      },
    );

    it('rolls back a failed ' + first + ' while the unrelated PUT is still pending', async () => {
      const app = await queueBoth();
      await app.reply(0, false);
      expect(app.writes()).toEqual(patches);
      expect({ order: order(), title: title() }).toEqual({
        order: orderFirst ? initial : swapped, title: orderFirst ? 'Revised' : 'Studio',
      });
    });

    it('reports the failed ' + first + ' even if the unrelated PUT succeeds', async () => {
      const app = await queueBoth();
      await app.reply(0, false);
      const during = errors();
      await app.reply(1, true);
      expect([...during, ...errors()]).toContain('Write rejected');
    });
  }

  it('does not reapply a failed unranked move through a successful title response', async () => {
    const app = await openApp({ holdSite: true, boardOrder: ['alpha'] });
    await key('delta', 'ArrowLeft');
    await rename();
    await app.reply(0, false);
    await app.reply(1, true);
    expect(title()).toBe('Revised');
    expect(app.site().boardOrder).toEqual(['alpha']);
    expect(order()).toEqual(initial);
  });

  it('does not persist a rejected move again when a different tab moves during a pending rename', async () => {
    const app = await openApp({ holdSite: true });
    await reorder();
    await rename();
    await app.reply(0, false);
    expect(app.writes()).toEqual([orderPatch, titlePatch]);
    await key('delta', 'ArrowLeft');
    await app.reply(1, true);
    await app.reply(2, true);
    expect(app.site().title).toBe('Revised');
    expect(app.site().boardOrder).toEqual(['alpha', 'beta', 'delta', 'charlie']);
  });

  it('does not send a ranking beyond the site API limit for a valid 201-board workspace', async () => {
    const boards = Array.from({ length: 201 }, (_, i) => board('board-' + i));
    const app = await openApp({ boards, holdSite: true });
    await key('board-1', 'ArrowLeft');
    const invalid = app.writes().filter(patch => !isBoardOrder(patch.boardOrder));
    expect(invalid.map(patch => patch.boardOrder?.length)).toEqual([]);
  });
});

describe('Round 12 · draft creation during persistence', () => {
  it('posts a private draft without changing the site order', async () => {
    const app = await openApp();
    await createDraft();
    expect(app.creates[0].board).toMatchObject({ slug: 'echo', published: false });
    expect(active()).toBe('echo');
    expect(app.save).not.toHaveBeenCalled();
  });

  it.each([true, false])('retains the new active draft when pending reorder succeeds=%s', async ok => {
    const app = await openApp({ holdSite: true });
    await reorder();
    await createDraft();
    expect(order()).toEqual([...swapped, 'echo']);
    expect(active()).toBe('echo');
    expect(tab('echo').one('.sb-draft-tag').text).toBe('draft');
    await app.reply(0, ok);
    const expected = [...(ok ? swapped : initial), 'echo'];
    expect(order()).toEqual(expected);
    expect(active()).toBe('echo');
    await key('echo', 'ArrowLeft');
    expect(app.writes()[1].boardOrder).toEqual([...expected.slice(0, 3), 'echo', 'delta']);
    await app.reply(1, false);
    expect(order()).toEqual(expected);
    expect(active()).toBe('echo');
  });

  it.each(['click', 'hashchange'])('a late create response respects a more recent %s', async intent => {
    const app = await openApp({ holdSite: true, holdCreate: true });
    await reorder();
    await createDraft();
    expect(app.creates).toHaveLength(1);
    if (intent === 'click') await tap('charlie');
    else await navigate('#board=charlie');
    await app.reply(0, true);
    await app.finishCreate();
    expect(active()).toBe('charlie');
    expect(order()).toEqual([...swapped, 'echo']);
    expect(app.writes()).toEqual([orderPatch]);
  });

  it('keeps the existing deep link in sync when a new draft becomes active', async () => {
    const app = await openApp({ path: '/?view=1#board=charlie', holdSite: true });
    await reorder();
    await createDraft();
    await app.reply(0, true);
    expect(active()).toBe('echo');
    expect(url.hash).toBe('#board=echo');
  });
});

function withSource(slug: string): BoardDocument {
  return {
    ...board(slug), items: [{ id: 'source-' + slug, title: 'Source on ' + slug, tags: [], sourceKind: 'other',
      verdict: 'none', x: 0, y: 0, width: 320, createdAt: updatedAt }],
  };
}
function expectBoard(slug: string) {
  expect(active()).toBe(slug);
  expect(container.one('.sb-source-card').getAttribute('data-node-id')).toBe('source-' + slug);
}

describe('Round 12 · board URLs and active canvas', () => {
  const ranked = ['charlie', 'beta', 'alpha'];
  const sourceBoards = ['alpha', 'beta', 'charlie', 'draft'].map(withSource);
  const published = { mode: 'public', boards: sourceBoards, boardOrder: ['draft', ...ranked] } as const;

  it.each([
    ['/', 'charlie'], ['/#board=alpha', 'alpha'], ['/#board=BETA', 'beta'],
    ['/#board=gone', 'charlie'], ['/#board=draft', 'charlie'], ['/#board=', 'charlie'],
    ['/#board=alpha%2Fbeta', 'charlie'], ['/#board=alpha&junk', 'charlie'],
  ])('opens %s on the ranked public data', async (path, expected) => {
    const app = await openApp({ ...published, path });
    expect(order()).toEqual(ranked);
    expectBoard(expected);
    expect(replaceState).not.toHaveBeenCalled();
    expect(app.save).not.toHaveBeenCalled();
  });

  it('resolves a local draft by slug, even when its id differs', async () => {
    await openApp({ boards: sourceBoards, path: '/#board=draft' });
    expectBoard('draft');
    expect(tab('draft').one('.sb-draft-tag').text).toBe('draft');
  });

  it('applies ordering before opening bare /, even for unsorted input', async () => {
    await openApp({ boards: initial.map(withSource), boardOrder: ['removed', 'delta', 'beta'] });
    expect(order()).toEqual(['delta', 'beta', 'alpha', 'charlie']);
    expectBoard('delta');
  });

  it('handles hashchange without writing history or saving and tears down on unmount', async () => {
    const app = await openApp(published);
    expect(getEventListeners(window, 'hashchange')).toHaveLength(1);
    await navigate('#board=beta');
    expectBoard('beta');
    await navigate('#board=alpha');
    expectBoard('alpha');
    await navigate('#unrelated');
    expectBoard('alpha');
    expect(replaceState).not.toHaveBeenCalled();
    expect(app.fetch).not.toHaveBeenCalled();
    await detach();
    expect(getEventListeners(window, 'hashchange')).toHaveLength(0);
  });

  it.each(['', '#board=gone', '#board=draft', '#board=bad%20slug'])(
    'hashchange to "%s" shows the same public fallback as reopening the URL', async hash => {
      await openApp({ ...published, path: '/#board=beta' });
      expectBoard('beta');
      await navigate(hash);
      const beforeReload = active();
      await detach();
      await render();
      expectBoard('charlie');
      expect(beforeReload).toBe(active());
    },
  );

  it.each(['/', '/library/?page=2#unrelated'])('leaves %s unchanged on ordinary tab switches', async path => {
    const app = await openApp({ path, boards: sourceBoards });
    const original = url.href;
    await tap('beta');
    expectBoard('beta');
    expect(url.href).toBe(original);
    expect(replaceState).not.toHaveBeenCalled();
    expect(app.save).not.toHaveBeenCalled();
  });

  it('replaces an existing hash, preserving path/query, and removes it on the default tab', async () => {
    const app = await openApp({ ...published, path: '/library/?page=2#board=alpha' });
    await tap('beta');
    expectBoard('beta');
    expect(url.href).toBe('https://studio.test/library/?page=2#board=beta');
    await tap('charlie');
    expectBoard('charlie');
    expect(url.href).toBe('https://studio.test/library/?page=2');
    expect(replaceState).toHaveBeenCalledTimes(2);
    expect(app.fetch).not.toHaveBeenCalled();
  });

  it('updates a mixed-case board prefix accepted by hydration when switching tabs', async () => {
    await openApp({ ...published, path: '/#BOARD=ALPHA' });
    expectBoard('alpha');
    await tap('beta');
    expectBoard('beta');
    await detach();
    await render();
    expectBoard('beta');
  });

  it.each([true, false])('keeps the hash target through a reorder (success=%s) and uses live indices on click', async ok => {
    const app = await openApp({ boards: initial.map(withSource), path: '/#board=beta', holdSite: true });
    await drag('beta', 99);
    expectBoard('beta');
    expect(url.hash).toBe('#board=beta');
    await app.reply(0, ok);
    expectBoard('beta');
    expect(url.hash).toBe('#board=beta');
    await advance(10);
    await tap('charlie');
    expectBoard('charlie');
    expect(url.hash).toBe('#board=charlie');
    const first = ok ? 'beta' : 'alpha';
    await tap(first);
    expectBoard(first);
    expect(url.hash).toBe('');
    expect(app.writes()).toEqual([orderPatch]);
  });

  it('does not lose a deep link when the clicked optimistic default rolls back', async () => {
    const app = await openApp({ boards: initial.map(withSource), path: '/#board=charlie', holdSite: true });
    await reorder();
    expect(order()).toEqual(swapped);
    await tap('beta');
    expectBoard('beta');
    await app.reply(0, false);
    expect(order()).toEqual(initial);
    expectBoard('beta');
    await detach();
    await render();
    expectBoard('beta');
  });

  it('honors the latest hashchange during a failed save without reverting selection', async () => {
    const app = await openApp({ boards: initial.map(withSource), path: '/#board=beta', holdSite: true });
    await reorder();
    await navigate('#board=delta');
    await app.reply(0, false);
    expect(order()).toEqual(initial);
    expectBoard('delta');
    expect(url.hash).toBe('#board=delta');
  });

  it('shows the linked public board in the mobile stream', async () => {
    window.innerWidth = 600;
    await openApp({ ...published, path: '/#board=beta' });
    expect(all('.sb-mobile-entry-board').map(node => node.text)).toEqual(['beta']);
  });

  it('applies a new mobile hash to the visible stream after a manual board filter', async () => {
    window.innerWidth = 600;
    await openApp(published);
    await fire(all('.sb-chip').find(chip => chip.text === 'alpha')!, 'click');
    expect(all('.sb-mobile-entry-board').map(node => node.text)).toEqual(['alpha']);
    await navigate('#board=beta');
    expect(all('.sb-mobile-entry-board').map(node => node.text)).toEqual(['beta']);
  });
});

// Resolve the desktop class rules used below on the hosts React actually emitted.
// Rank compound selectors above single classes, then use stylesheet order.
const sheet = parse(readFileSync(new URL('../src/styles/app.css', import.meta.url), 'utf8'));
function styles(node: Host, pseudo = '') {
  const matches: { weight: number; prop: string; value: string }[] = [];
  sheet.walkRules(rule => {
    if (rule.parent !== sheet) return;
    for (const selector of rule.selectors) {
      const match = selector.match(/^((?:\.[\w-]+)*)(?:\[data-drop-side=['"]?(before|after)['"]?\])?(:focus-visible|::after|::before)?$/);
      if (!match) continue;
      const [, base, side, state] = match;
      if (side && node.getAttribute('data-drop-side') !== side) continue;
      if (state?.startsWith('::') || pseudo.startsWith('::')) {
        if (state !== pseudo) continue;
      } else if (state && state !== pseudo) continue;
      const classes = base.match(/\.[\w-]+/g) ?? [];
      if (!classes.every(c => node.matches(c))) continue;
      rule.walkDecls(d => {
        const weight = classes.length + Number(!!side) + Number(!!state) + (d.important ? 100 : 0);
        matches.push({ weight, prop: d.prop, value: d.value });
      });
    }
  });
  const result: Record<string, string> = {};
  for (const { prop, value } of matches.sort((a, b) => a.weight - b.weight)) result[prop] = value;
  return result;
}

describe('Round 12 · tab CSS and scrollable navigation', () => {
  it('shows grabbing feedback and a pointer-transparent insertion line on both sides', async () => {
    await openApp();
    const beta = tab('beta');
    expect(styles(beta)).toMatchObject({ cursor: 'grab', 'user-select': 'none' });
    await down('beta');
    for (const [x, slug, side] of [[99, 'alpha', 'before'], [499, 'delta', 'after']] as const) {
      await move(x);
      expect(styles(beta).cursor).toBe('grabbing');
      expect(Number(styles(beta).opacity)).toBeLessThan(1);
      expect(markers()).toEqual([[slug, side]]);
      const line = styles(tab(slug), '::' + side);
      expect(line).toMatchObject({ position: 'absolute', 'pointer-events': 'none' });
      expect(parseFloat(line.width)).toBeGreaterThan(0);
      expect(line.background).toBeTruthy();
    }
    await pointer('pointercancel', 499);
    expect(styles(beta).cursor).toBe('grab');
    expect(markers()).toEqual([]);
  });

  it('allows horizontal touch panning across non-draggable public tabs', async () => {
    await openApp({ mode: 'public', boards: Array.from({ length: 32 }, (_, i) => board('collection-' + i)) });
    const nav = container.one('.sb-board-tabs');
    expect(styles(nav)['overflow-x']).toBe('auto');
    expect(tab('collection-0').matches('.is-draggable')).toBe(false);
    const actions = new Set(tabs().map(node => styles(node)['touch-action'] ?? 'auto'));
    for (const action of actions) expect(action).toMatch(/\b(auto|manipulation|pan-x)\b/);
  });

  it('keeps the keyboard outline within the vertical clip of the scrolling strip', async () => {
    await openApp();
    const nav = styles(container.one('.sb-board-tabs'));
    const button = styles(tab('beta'), ':focus-visible');
    // overflow-x:auto computes an otherwise visible y axis to auto. The flex
    // strip's auto height is the tab border box plus any vertical padding.
    const tabHeight = parseFloat(button.height);
    const padding = parseFloat(nav['padding-block'] ?? nav.padding ?? '0');
    const stripHeight = parseFloat(nav.height) || tabHeight + 2 * padding;
    const room = (stripHeight - tabHeight) / 2;
    const outline = parseFloat(button['outline-width'] ?? button.outline);
    const outside = outline + parseFloat(button['outline-offset'] ?? '0');
    if (nav['overflow-x'] === 'auto') expect(outside).toBeLessThanOrEqual(room);
  });

  it.each([[99, 'alpha', 'before', 'left'], [499, 'delta', 'after', 'right']] as const)(
    'fits the full drop line at x=%i inside the scrollport', async (x, slug, side, edge) => {
      await openApp();
      await down('beta');
      await move(x);
      const nav = styles(container.one('.sb-board-tabs'));
      expect(markers()).toEqual([[slug, side]]);
      const line = styles(tab(slug), '::' + side);
      // The positioning origin is the inside of the button border. At either
      // end the scroll container has no inter-tab gap beyond that border.
      const border = parseFloat(styles(tab(slug)).border);
      const padding = parseFloat(nav['padding-' + edge] ?? nav['padding-inline'] ?? nav.padding ?? '0');
      if (nav['overflow-x'] === 'auto') expect(border + padding + parseFloat(line[edge])).toBeGreaterThanOrEqual(0);
    },
  );
});

function graph(): BoardDocument {
  const data = withSource('graph');
  data.aiNotes = [{
    id: 'ai', x: -120, y: 360, width: 240,
    breakdown: { sourceKind: 'other', keyTakeaway: 'A', whenToUse: 'B', tradeoff: 'C' },
  }];
  data.judgmentNotes = [{ id: 'pink', x: 430, y: 380, width: 220, text: 'A note' }];
  data.connections = [
    { id: 'left', fromId: 'source-graph', toId: 'ai', style: 'dashed', label: 'Evidence' },
    { id: 'right', fromId: 'source-graph', toId: 'pink', style: 'solid' },
    { id: 'cross', fromId: 'ai', toId: 'pink', style: 'curved' },
  ];
  return data;
}
function wrapper(id: string) {
  return all('[data-node-wrapper]').find(el => el.dataset.nodeWrapper === id)!;
}
function routes(data: BoardDocument) {
  const boxes: Record<string, EdgeNodeBox> = {};
  for (const [kind, nodes] of [['item', data.items], ['ai', data.aiNotes], ['judgment', data.judgmentNotes]] as const) {
    for (const { id, width } of nodes) {
      const host = wrapper(id);
      const style = host.style as unknown as CSSStyleDeclaration;
      boxes[id] = { id, kind, x: parseFloat(style.left), y: parseFloat(style.top), width, height: host.offsetHeight };
    }
  }
  return computeRoutedEdges(data.connections, boxes);
}
const groups = () => container.one('.sb-edges-svg').querySelectorAll('.sb-edge-group');
const group = (id: string) => groups().find(node => node.getAttribute('data-edge-id') === id)!;
const headD = (id: string) => group(id).one('.sb-edge-arrowhead').getAttribute('d');
const point = String.raw`-?\d+(?:\.\d+)? -?\d+(?:\.\d+)?`;
const wing = 'M ' + point + ' Q ' + point + ' ' + point;
function checkRoutes(data: BoardDocument) {
  const expected = routes(data);
  expect(expected.length).toBeGreaterThan(0);
  expect(groups().map(g => g.getAttribute('data-edge-id'))).toEqual(expected.map(r => r.id));
  expect(all('.sb-edge-arrowhead')).toHaveLength(expected.length);
  for (const route of expected) {
    const g = group(route.id);
    expect(g.one('.sb-edge-path').getAttribute('d')).toBe(route.d);
    const head = g.one('.sb-edge-arrowhead');
    expect(head.tag).toBe('path');
    expect(head.getAttribute('data-edge-arrowhead')).toBe(route.id);
    expect(head.getAttribute('aria-hidden')).toBe('true');
    expect(headD(route.id)).toMatch(new RegExp('^' + wing + ' ' + wing + '$'));
    expect(headD(route.id)).toBe(route.arrowHeadD);
  }
}

async function grabPinkNote(data: BoardDocument) {
  const note = wrapper('pink').one('.sb-judgment-note');
  // Project a point inside the target through the live camera transform.
  const world = container.one('.sb-world').style as unknown as CSSStyleDeclaration;
  const [, tx, ty, scale] = world.transform.match(/translate3d\(([-.\d]+)px, ([-.\d]+)px, 0\) scale\(([-.\d]+)\)/)!.map(Number);
  const x = tx + (data.judgmentNotes[0].x + 30) * scale;
  const y = ty + (data.judgmentNotes[0].y + 30) * scale;
  await pointer('pointerdown', x, note, { clientY: y });
  return { x, y };
}

describe('Round 12 · hand-drawn arrowheads on the real canvas', () => {
  it.each(['local', 'public'] as const)('renders one routed pair of open wings per %s edge and no markers', async mode => {
    const data = graph();
    await openApp({ boards: [data], mode });
    await advance(20);
    expect(groups()).toHaveLength(3);
    expect(groups().filter(g => g.getAttribute('data-shared-trunk') === 'true')).toHaveLength(2);
    expect(all('marker')).toHaveLength(0);
    for (const svg of all('svg')) {
      for (const el of [svg, ...svg.querySelectorAll('*')]) {
        expect([...el.attrs.keys()].some(k => /^marker-?end$/i.test(k))).toBe(false);
        expect(Object.keys(el.style).some(k => /^marker-?end$/i.test(k))).toBe(false);
        expect(el.getAttribute('id')).not.toBe('sb-arrow-head');
      }
    }
    checkRoutes(data);
  });

  it.each(['left', 'right', 'cross'])('keeps %s wings solid, open, rounded and pointer-transparent', async id => {
    const data = graph();
    await openApp({ boards: [data] });
    const g = group(id);
    const shaft = g.one('.sb-edge-path');
    const head = g.one('.sb-edge-arrowhead');
    const dashed = data.connections.find(edge => edge.id === id)?.style === 'dashed';
    expect(shaft.matches('.is-dashed')).toBe(dashed);
    expect(styles(shaft)['stroke-dasharray'] ?? 'none').toBe(dashed ? '5 5' : 'none');
    expect(styles(head)).toMatchObject({
      fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'pointer-events': 'none',
      stroke: styles(shaft).stroke,
    });
    expect(parseFloat(styles(head)['stroke-width'])).toBeGreaterThan(0);
    for (const el of [container.one('.sb-edges-svg'), g, head]) {
      expect(styles(el)['stroke-dasharray'] ?? el.getAttribute('stroke-dasharray') ?? 'none').toBe('none');
      expect(styles(el)['marker-end'] ?? 'none').toBe('none');
    }
  });

  it('updates paths on a measured height change and removes old heads on board switch', async () => {
    const data = graph();
    await openApp({ boards: [data, board('empty')] });
    await advance(20);
    const before = headD('cross');
    wrapper('pink').offsetHeight = 180;
    await advance(250);
    checkRoutes(data);
    expect(headD('cross')).not.toBe(before);
    await tap('empty');
    expect(all('.sb-edge-arrowhead')).toHaveLength(0);
    expect(groups()).toHaveLength(0);
    await tap('graph');
    await advance(20);
    checkRoutes(data);
    expect(headD('cross')).toBe(before);
  });

  it.each(['hashchange', 'keyboard activation'])('keeps wings consistent when %s targets the same board mid-gesture', async intent => {
    const data = graph();
    const app = await openApp({ boards: [data, board('other')] });
    await advance(100);
    tab('graph').focus();
    const original = headD('right');
    const { x, y } = await grabPinkNote(data);
    await move(x + 65, { clientY: y });
    const preview = headD('right');
    expect(preview).not.toBe(original);
    if (intent === 'hashchange') await navigate('#board=graph');
    else {
      expect(doc.activeElement === tab('graph')).toBe(true);
      await key('graph', 'Enter', {});
      await fire(tab('graph'), 'click', { detail: 0, pointerId: -1 });
    }
    const stillDragging = wrapper('pink').matches('.is-dragging');
    const visible = headD('right');
    await pointer('pointerup', x + 65, window, { clientY: y });
    // If navigation terminates the gesture, the late release must not commit it.
    expect(app.saveBoard).toHaveBeenCalledTimes(stillDragging ? 1 : 0);
    expect(headD('right')).toBe(stillDragging ? preview : original);
    expect(visible).toBe(headD('right'));
  });

  it('drops the old preview and ignores its late release on a real hash board switch', async () => {
    const data = graph();
    const app = await openApp({ boards: [data, board('other')] });
    await advance(100);
    const original = headD('right');
    const { x, y } = await grabPinkNote(data);
    await move(x + 65, { clientY: y });
    expect(headD('right')).not.toBe(original);
    await navigate('#board=other');
    expect(groups()).toHaveLength(0);
    await pointer('pointerup', x + 65, window, { clientY: y });
    await navigate('#board=graph');
    await advance(20);
    checkRoutes(data);
    expect(headD('right')).toBe(original);
    expect(app.saveBoard).not.toHaveBeenCalled();
  });

  it.each(['pointerup', 'pointercancel'])('reroutes every dragPreview before %s without a premature write', async end => {
    const data = graph();
    const app = await openApp({ boards: [data] });
    await advance(100);
    checkRoutes(data);
    const heads = () => ['left', 'right', 'cross'].map(headD);
    const original = heads();
    const { x, y } = await grabPinkNote(data);
    await move(x + 40, { clientY: y + 20 });
    expect(wrapper('pink').matches('.is-dragging')).toBe(true);
    checkRoutes(data);
    const first = heads();
    expect(first[0]).toBe(original[0]);
    expect(first[1]).not.toBe(original[1]);
    expect(first[2]).not.toBe(original[2]);
    await move(x + 80, { clientY: y + 40 });
    checkRoutes(data);
    const second = heads();
    expect(second[1]).not.toBe(first[1]);
    expect(second[2]).not.toBe(first[2]);
    expect(app.saveBoard).not.toHaveBeenCalled();
    await pointer(end, x + 80, window, { clientY: y + 40 });
    expect(wrapper('pink').matches('.is-dragging')).toBe(false);
    checkRoutes(data);
    expect(heads()).toEqual(end === 'pointerup' ? second : original);
    expect(app.saveBoard).toHaveBeenCalledTimes(end === 'pointerup' ? 1 : 0);
    expect(app.save).not.toHaveBeenCalled();
  });
});
