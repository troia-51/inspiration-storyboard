import { readFileSync } from 'node:fs';
import { getEventListeners } from 'node:events';
import { runInNewContext } from 'node:vm';
import { act, createElement, StrictMode, type ComponentProps, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parse } from 'postcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import * as client from '../src/api/client';
import * as canvas from '../src/components/StoryboardCanvas';
import { EvidenceDrawer } from '../src/components/EvidenceDrawer';
import { buildCardPaperGeometry } from '../src/core/risoPaper';
import * as store from '../src/core/store';
import type { BoardDocument, WorkspaceState } from '../src/core/types';

const date = '2026-12-19T00:00:00Z';
function board(slug = 'alpha', description = 'First paragraph\n\nSecond paragraph'): BoardDocument {
  const item = {
    id: 'first', title: 'One', sourceKind: 'other', description, verdict: 'none',
    x: 0, y: 0, width: 380, createdAt: date,
  } as const;
  return {
    ...store.createBoard({ slug, title: slug, updatedAt: date, published: true }),
    items: [
      { ...item, tags: [], rating: 2 },
      { ...item, tags: [], id: 'second', title: 'Two', x: 420, rating: 4 },
    ],
  };
}

// Vitest runs in Node. Supply React DOM with a small host tree so React itself
// reconciles refs, runs effects and dispatches delegated clicks (including bubbling).
class Host extends EventTarget {
  children: Host[] = [];
  parentNode: Host | null = null;
  attrs = new Map<string, string>();
  style = { setProperty(name: string, value: string) { Object.assign(this, { [name]: value }); } };
  textContent = '';
  nodeValue = '';
  declare connectedCallback?: () => void;
  declare disconnectedCallback?: () => void;
  constructor(readonly tag: string, readonly nodeType = 1) { super(); }
  get nodeName() { return this.tag.toUpperCase(); }
  get tagName() { return this.nodeName; }
  get ownerDocument() { return window.document; }
  get text(): string { return this.nodeValue || this.textContent || this.children.map(c => c.text).join(''); }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  hasAttribute(name: string) { return this.attrs.has(name); }
  setAttribute(name: string, value: string) { this.attrs.set(name, String(value)); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  get isConnected(): boolean { return this.nodeType === 11 || !!this.parentNode?.isConnected; }
  private connect(attached: boolean) {
    if (attached) this.connectedCallback?.();
    else this.disconnectedCallback?.();
    for (const child of this.children) child.connect(attached);
  }
  appendChild(child: Host) { this.insertBefore(child, null); }
  insertBefore(child: Host, before: Host | null) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child);
    if (this.isConnected) child.connect(true);
  }
  removeChild(child: Host) {
    this.children.splice(this.children.indexOf(child), 1);
    child.parentNode = null;
    if (this.isConnected) child.connect(false);
  }
  closest(selector: string): Host | null {
    return selector.split(/\s*,\s*/).includes(this.tag) ? this : this.parentNode?.closest(selector) ?? null;
  }
  all(selector: string): Host[] {
    return this.children.flatMap(child => {
      const match = selector.startsWith('.')
        ? child.getAttribute('class')?.split(/\s+/).includes(selector.slice(1))
        : child.tag === selector;
      return match || selector === '*' ? [child, ...child.all(selector)] : child.all(selector);
    });
  }
  one(selector: string) {
    const found = this.all(selector);
    expect(found, selector).toHaveLength(1);
    return found[0];
  }
}

// Run the shipped custom element, including its value accessor, set(), button
// handlers and change event. Only the canvas, observers and HTML parser are stubs.
const script = readFileSync(new URL('../public/rubber-hose-ui/rating.js', import.meta.url), 'utf8');
class RatingHost extends Host {
  declare value: number;
  declare set: (value: number, quiet?: boolean) => boolean;
  declare root: ReturnType<RatingHost['attachShadow']>;
  constructor() {
    super('hose-rating');
    // An upgrade runs the vendor constructor on the existing element.
    if (upgrading) return Object.setPrototypeOf(upgrading, new.target.prototype);
  }
  attachShadow() {
    const buttons: Host[] = [];
    return {
      innerHTML: '',
      querySelector: () => ({ style: {}, getContext: () => ({}) }),
      querySelectorAll(selector: string) {
        expect(selector).toBe('button');
        for (const [tag] of this.innerHTML.matchAll(/<button\b[^>]*>/g)) {
          const button = new Host('button');
          if (/\bdisabled\b/.test(tag)) button.setAttribute('disabled', '');
          buttons.push(button);
        }
        return buttons;
      },
      buttons,
    };
  }
}
class Observer { observe() {} disconnect() {} }
let Rating: typeof RatingHost;
let upgrading: Host | undefined;
runInNewContext(script, {
  HTMLElement: RatingHost, CustomEvent, window: {}, Image: class {},
  ResizeObserver: Observer, IntersectionObserver: Observer, requestAnimationFrame: () => 1,
  document: { createElement: () => ({ getContext: () => ({}) }) },
  customElements: { get: () => undefined, define: (_: string, type: typeof RatingHost) => { Rating = type; } },
});

let container: Host;
let root: Root;
let registered: boolean;
let finishDefinition: () => void;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  registered = true;
  const defined = new Promise<void>(resolve => { finishDefinition = resolve; });
  vi.stubGlobal('customElements', {
    get: (tag: string) => tag === 'hose-rating' && registered ? Rating : undefined,
    whenDefined: () => defined,
  });
  const document = Object.assign(new EventTarget(), {
    createElement: (tag: string) => tag === 'hose-rating' && registered ? new Rating() : new Host(tag),
    createElementNS: (_: string, tag: string) => new Host(tag),
    createTextNode: (nodeValue: string) => Object.assign(new Host('#text', 3), { nodeValue }),
  });
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    document, customElements, HTMLIFrameElement: class {}, innerWidth: 1280, innerHeight: 900,
    setTimeout, clearTimeout, getSelection: () => null,
  }));
  container = new Host('#fragment', 11);
  root = createRoot(container as unknown as DocumentFragment);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const render = (element: ReactElement | null) => act(async () => root.render(element));
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const rating = () => container.one('hose-rating') as RatingHost;
const paragraphs = () => container.all('.sb-clip-para');
const highlights = () => paragraphs().map(p => p.getAttribute('data-clipped'));
const burst = () => container.all('.sb-ink-burst-layer');
const snip = () => container.all('.sb-sfx-pop');
function click(target: Host) {
  return act(async () => {
    const event = new Event('click', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'target', { value: target });
    container.dispatchEvent(Object.assign(event, { clientX: 112, clientY: 87 }));
  });
}
function tab(card: string) {
  return click(container.all('section').find(s => s.getAttribute('data-deck-card') === card)!);
}
function pick(stars: number) {
  return act(async () => {
    const button = rating().root.buttons[stars - 1];
    if (!button.hasAttribute('disabled')) button.dispatchEvent(new Event('click'));
  });
}

async function editor(mode: WorkspaceState['mode'] = 'local', data = board(), inbox: WorkspaceState['inbox'] = []) {
  const workspace: WorkspaceState = {
    mode, site: { title: 'Audit', subtitle: '', author: '', handle: '', bio: '' }, boards: [data], inbox,
  };
  vi.spyOn(client, 'loadWorkspace').mockResolvedValue(workspace);
  const put = vi.fn(async (_url: string, init: RequestInit) => Response.json(JSON.parse(String(init.body))));
  vi.stubGlobal('fetch', put);
  const save = vi.spyOn(client, 'saveBoardRemote');
  const setRating = vi.spyOn(store, 'setItemRating');
  let controls!: ComponentProps<typeof canvas.StoryboardCanvas>;
  vi.spyOn(canvas, 'StoryboardCanvas').mockImplementation(props => { controls = props; return null; });
  await render(createElement(StrictMode, null, createElement(App)));
  const select = (index: number) => act(async () => controls.onSelectItem(controls.board.items[index]));
  await select(0);
  return { select, save, put, setRating, canvas: () => controls };
}

describe('Round 11 · StarChorusRating', () => {
  it('R1 synchronizes a mounted chorus quietly on A → B → A without saving', async () => {
    const app = await editor();
    const el = rating();
    expect(el.value).toBe(2);
    const set = vi.spyOn(el, 'set');
    for (const [index, next] of [[1, 4], [0, 2]]) {
      set.mockClear();
      await app.select(index);
      if (rating() === el) expect(set).toHaveBeenCalledWith(next, true);
      expect(rating().value).toBe(next);
      expect(rating().root.buttons[next - 1].getAttribute('aria-checked')).toBe('true');
      expect(container.one('.sb-star-chorus').getAttribute('data-rating')).toBe(String(next));
    }
    expect(app.save).not.toHaveBeenCalled();
  });

  it('R2 names the active item in the star radiogroup after switching cards', async () => {
    const app = await editor();
    expect(rating().root.innerHTML).toContain('aria-label="Star rating for One"');
    await app.select(1);
    expect(rating().getAttribute('label')).toBe('Star rating for Two');
    const group = rating().root.innerHTML.match(/<div[^>]*role="radiogroup"[^>]*>/)?.[0];
    expect(group).toContain('aria-label="Star rating for Two"');
  });

  it('R3 routes the live change to the new item exactly once and carries it through Cuts', async () => {
    const app = await editor();
    await app.select(1);
    await pick(5);
    expect(app.setRating).toHaveBeenCalledTimes(1);
    expect(app.setRating).toHaveBeenCalledWith(expect.objectContaining({ id: 'alpha' }), 'second', 5);
    expect(app.save).toHaveBeenCalledTimes(1);
    expect(app.save.mock.calls[0][0].items.map(i => i.rating)).toEqual([2, 5]);
    await tab('cuts');
    expect(rating().value).toBe(5);
    await pick(1);
    await tab('source');
    expect(rating().value).toBe(1);
    await advance(1000);
    expect(app.save.mock.calls.map(([b]) => b.items.map(i => i.rating))).toEqual([[2, 5], [2, 1]]);
    expect(app.put.mock.calls.map(([url, init]) => {
      const saved: BoardDocument = JSON.parse(String(init.body));
      return [init.method, url, saved.items.map(i => i.rating)];
    })).toEqual([['PUT', '/__local/boards/alpha', [2, 5]], ['PUT', '/__local/boards/alpha', [2, 1]]]);
  });

  it.each([
    ['overflow', 99, 5], ['negative', -4, 0], ['fractional string', '3.6', 4],
    ['NaN', NaN, 0], ['infinite', Infinity, 0], ['nonnumeric', 'oops', 0], ['missing', undefined, 0],
  ] as const)('R4 clamps %s at the change listener before storing and saving', async (_, raw, expected) => {
    const app = await editor();
    const el = rating();
    // Bypass the vendor setter's own normalization to exercise the React boundary.
    Object.defineProperty(el, 'value', { configurable: true, get: () => raw });
    await act(async () => {
      el.dispatchEvent(new Event('change'));
      Reflect.deleteProperty(el, 'value');
    });
    expect(app.setRating.mock.calls.map(([, id, n]) => [id, n])).toEqual([['first', expected]]);
    expect(app.save.mock.calls.map(([b]) => b.items.map(i => i.rating))).toEqual([[expected, 4]]);
    expect(rating().value).toBe(expected);
  });

  it('R5 disables both public choruses, with no change listener, mutation or save', async () => {
    const app = await editor('public');
    const initial = structuredClone(app.canvas().board);
    for (const card of ['source', 'cuts']) {
      await tab(card);
      const el = rating();
      expect(el.hasAttribute('disabled')).toBe(true);
      expect(el.root.buttons.filter(b => b.hasAttribute('disabled'))).toHaveLength(5);
      expect(getEventListeners(el, 'change')).toHaveLength(0);
      await pick(5);
      expect(el.value).toBe(2);
      await act(async () => {
        el.value = 5;
        el.dispatchEvent(new Event('change'));
      });
      expect(container.one('.sb-star-chorus').getAttribute('data-rating')).toBe('2');
    }
    await advance(1000);
    expect(app.canvas().board).toEqual(initial);
    expect(app.setRating).not.toHaveBeenCalled();
    expect(app.save).not.toHaveBeenCalled();
    expect(app.put).not.toHaveBeenCalled();
  });

  it('R6 omits max for both variants even when React would hit a getter-only property', async () => {
    Object.defineProperty(Rating.prototype, 'max', { configurable: true, get: () => 5 });
    try {
      await editor();
      for (const card of ['source', 'cuts']) {
        await tab(card);
        expect(rating().hasAttribute('max')).toBe(false);
        expect(rating().hasAttribute('disabled')).toBe(false);
        expect(rating().value).toBe(2);
      }
    } finally {
      Reflect.deleteProperty(Rating.prototype, 'max');
    }
  });

  it.each([0, 1])('R7 saves the first change after a late upgrade on item index %i', async index => {
    registered = false;
    const app = await editor();
    expect(rating().getAttribute('value')).toBe('2');
    if (index) await app.select(index);
    const el = rating();
    const initial = index ? 4 : 2;
    expect(el.getAttribute('value')).toBe(String(initial));
    await act(async () => {
      registered = true;
      upgrading = el;
      try {
        expect(new Rating()).toBe(el);
      } finally {
        upgrading = undefined;
      }
      el.connectedCallback!();
      finishDefinition();
    });
    expect(rating().root.buttons[initial - 1].getAttribute('aria-checked')).toBe('true');
    expect(app.save).not.toHaveBeenCalled();
    await pick(5);
    expect(rating().root.buttons[4].getAttribute('aria-checked')).toBe('true');
    expect({
      value: rating().value,
      received: app.setRating.mock.calls.map(([, , n]) => n),
      saved: app.save.mock.calls.map(([b]) => b.items[index].rating),
    }).toEqual({ value: 5, received: [5], saved: [5] });
  });

  it('R8 detaches the old change listener on tab switch and on unmount', async () => {
    const app = await editor();
    const source = rating();
    expect(getEventListeners(source, 'change')).toHaveLength(1);
    await tab('cuts');
    const cuts = rating();
    expect(getEventListeners(source, 'change')).toHaveLength(0);
    expect(getEventListeners(cuts, 'change')).toHaveLength(1);
    await render(null);
    expect(getEventListeners(cuts, 'change')).toHaveLength(0);
    for (const el of [source, cuts]) {
      el.value = 5;
      el.dispatchEvent(new Event('change'));
    }
    expect(app.save).not.toHaveBeenCalled();
  });

  it('R9 disables the inner stars too if an open drawer becomes read-only', async () => {
    const data = board();
    const onSetRating = vi.fn();
    const props = { item: data.items[0], board: data, onSetRating, onClose: vi.fn() };
    await render(createElement(EvidenceDrawer, { ...props, editable: true }));
    expect(getEventListeners(rating(), 'change')).toHaveLength(1);
    await render(createElement(EvidenceDrawer, { ...props, editable: false }));
    expect(rating().hasAttribute('disabled')).toBe(true);
    expect(getEventListeners(rating(), 'change')).toHaveLength(0);
    await pick(5);
    expect(onSetRating).not.toHaveBeenCalled();
    const enabled = rating().root.buttons.filter(b => !b.hasAttribute('disabled')).length;
    expect({ enabled, value: rating().value }).toEqual({ enabled: 0, value: 2 });
  });

  it('R10 keeps both card ratings when the first PUT resolves after the second edit', async () => {
    const app = await editor();
    let acknowledge!: () => void;
    app.put.mockImplementationOnce((_, init) => new Promise(resolve => {
      acknowledge = () => resolve(Response.json(JSON.parse(String(init.body))));
    }));
    await pick(3);
    await app.select(1);
    await pick(5);
    expect(app.put).toHaveBeenCalledTimes(1);
    expect(app.canvas().board.items.map(i => i.rating)).toEqual([3, 5]);
    await act(async () => acknowledge());
    expect(app.save.mock.calls.map(([b]) => b.items.map(i => i.rating))).toEqual([[3, 4], [3, 5]]);
    expect(app.canvas().board.items.map(i => i.rating)).toEqual([3, 5]);
    expect(rating().value).toBe(5);
  });
});

function showDrawer(data: BoardDocument, index = 0) {
  return render(createElement(EvidenceDrawer, {
    item: data.items[index], board: data, editable: false, onClose: vi.fn(),
  }));
}

describe('Round 11 · paragraph clicks and highlights', () => {
  it.each([['words', 'yield item'], ['indentation', '    ']])(
    'P1 leaves a selection of %s alone', async (_, selected) => {
      const app = await editor('local', board('alpha', '    yield item'));
      const selection = vi.spyOn(window, 'getSelection').mockReturnValue({
        toString: () => selected, isCollapsed: false,
      } as Selection);
      await click(paragraphs()[0].one('p'));
      expect(selection).toHaveBeenCalled();
      expect({
        highlights: highlights(), notes: app.canvas().board.judgmentNotes.length,
        saves: app.save.mock.calls.length, bursts: burst().length, flashes: snip().length,
      }).toEqual({ highlights: [null], notes: 0, saves: 0, bursts: 0, flashes: 0 });
    },
  );

  it('P2 clips a plain click once and restores the exact quote on reopen', async () => {
    const app = await editor();
    await click(paragraphs()[1].one('p'));
    expect(app.save).toHaveBeenCalledTimes(1);
    expect(app.save.mock.calls[0][0].judgmentNotes).toMatchObject([
      { text: '[PRINCIPLE] “Second paragraph”', sourceItemId: 'first' },
    ]);
    expect(container.one('.sb-cutout-text').text).toBe('“Second paragraph”');
    expect(highlights()).toEqual([null, 'true']);
    expect(snip()).toHaveLength(0);
    expect(burst()).toHaveLength(0);
    await click(container.one('.sb-fan-close-pin'));
    expect(paragraphs()).toHaveLength(0);
    await app.select(0);
    expect(highlights()).toEqual([null, 'true']);
  });

  it('P3 bubbling CLIP ✂ makes exactly one linked note and one save', async () => {
    const app = await editor();
    const button = paragraphs()[0].one('button');
    expect(button.text).toBe('CLIP ✂');
    await click(button);
    expect(app.canvas().board.judgmentNotes.map(n => n.text)).toEqual(['[PRINCIPLE] “First paragraph”']);
    expect(app.save).toHaveBeenCalledTimes(1);
    expect(highlights()).toEqual(['true', null]);
  });

  it('P4 ignores an anchor and its nested text span inside the paragraph', async () => {
    const app = await editor();
    // Source prose is currently plain text. Insert a link under the React-owned p
    // to exercise the delegated closest("button, a") guard, including descendants.
    const p = paragraphs()[0].one('p');
    const anchor = new Host('a');
    anchor.setAttribute('href', '#source');
    const span = new Host('span');
    p.appendChild(anchor);
    anchor.appendChild(span);
    const selection = vi.spyOn(window, 'getSelection');
    await click(anchor);
    await click(span);
    expect(selection).toHaveBeenCalledTimes(2);
    expect(highlights()).toEqual([null, null]);
    expect(burst()).toHaveLength(0);
    expect(app.save).not.toHaveBeenCalled();
    await click(p);
    expect(app.save).toHaveBeenCalledTimes(1);
  });

  it.each(['Yes', 'a'])('P5 does not highlight "%s" inside unrelated linked prose', async short => {
    const data = board('alpha', short + '\n\nTrue quote');
    data.judgmentNotes = [
      { id: 'take', x: 1, y: 2, width: 200, sourceItemId: 'first', text: 'Yesterday we changed the layout.' },
      { id: 'clip', x: 4, y: 5, width: 200, sourceItemId: 'first', text: '[PRINCIPLE] “True quote”' },
    ];
    await showDrawer(data);
    expect(highlights()).toEqual([null, 'true']);
  });

  it('P6 does not mark a shorter paragraph just because a longer one was clipped', async () => {
    const app = await editor('local', board('alpha', 'Yes\n\nYesterday we shipped.'));
    await click(paragraphs()[1].one('p'));
    expect(app.canvas().board.judgmentNotes.map(n => n.text)).toEqual(['[PRINCIPLE] “Yesterday we shipped.”']);
    expect(highlights()).toEqual([null, 'true']);
  });

  it.each(['item', 'board'])('P7 clears session highlights and cuts on a direct %s change', async kind => {
    const first = board();
    await showDrawer(first);
    await click(paragraphs()[1].one('p'));
    expect(highlights()).toEqual([null, 'true']);
    expect(container.all('.sb-cutout')).toHaveLength(1);
    if (kind === 'item') await showDrawer(first, 1);
    else await showDrawer(board('beta')); // Same item ID, text and paragraph indexes.
    expect(highlights()).toEqual([null, null]);
    expect(container.all('.sb-cutout')).toHaveLength(0);
    expect(burst()).toHaveLength(0);
    expect(snip()).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['local', 'public'] as const)('P8 clears a %s highlight when its last cut is removed', async mode => {
    const app = await editor(mode);
    await click(paragraphs()[0].one('p'));
    expect(highlights()).toEqual(['true', null]);
    await tab('cuts');
    await click(container.one('.sb-cutout-rm'));
    expect(container.all('.sb-cutout')).toHaveLength(0);
    expect(app.canvas().board.judgmentNotes).toEqual([]);
    if (mode === 'local') expect(app.save.mock.calls.map(([b]) => b.judgmentNotes.length)).toEqual([1, 0]);
    else expect(app.save).not.toHaveBeenCalled();
    await tab('source');
    await advance(1000);
    expect(highlights()).toEqual([null, null]);
  });

  it('P9 scopes saved highlights to the source and applies the sweep without hover', async () => {
    const app = await editor();
    await click(paragraphs()[0].one('p'));
    await app.select(1); // Identical paragraphs, different source.
    expect(highlights()).toEqual([null, null]);
    await app.select(0);
    expect(highlights()).toEqual(['true', null]);
    const ink = paragraphs()[0].one('.sb-riso-highlight');
    expect(styles(ink)['background-size']).toBe('0% 100%');
    const sizes: string[] = [];
    stylesheet.walkRules(rule => {
      if (rule.selectors.some(s => /^\.sb-clip-para\[data-clipped=['"]?true['"]?\] \.sb-riso-highlight$/.test(s))) {
        rule.walkDecls('background-size', d => { sizes.push(d.value); });
      }
    });
    expect(sizes.at(-1)).toBe('100% 100%');
    expect(app.put).toHaveBeenCalledTimes(1);
  });
});

describe('Round 11 · clipping without pop-ups or particles', () => {
  function expectNoClipEffects() {
    expect(snip()).toHaveLength(0);
    expect(burst()).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  }

  it('T1 highlights a paragraph and adds a cutout on each click without starting timers', async () => {
    await showDrawer(board());
    await click(paragraphs()[0].one('button'));
    expect(highlights()).toEqual(['true', null]);
    expect(container.one('.sb-cutout-text').text).toBe('“First paragraph”');
    expectNoClipEffects();
    await click(paragraphs()[0].one('p'));
    expect(container.all('.sb-cutout')).toHaveLength(2);
    expectNoClipEffects();
    await render(null);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['article', 'GitHub'])('T2 clips %s quotes and code blocks verbatim', async kind => {
    const data = board();
    const body = '> Check first.\n\n```ts\nconst ready = true;\n```';
    if (kind === 'article') {
      data.items[0].articleData = { content: body, mediaAssets: [] };
    } else {
      data.items[0].sourceKind = 'github';
      data.items[0].githubData = { owner: 'org', repo: 'project', description: '', stars: 0, body };
    }
    await showDrawer(data);
    await click(container.one('.sb-doc-block-quote').one('.sb-riso-highlight'));
    expect(highlights()).toEqual(['true']);
    expect(container.one('.sb-cutout-text').text).toBe('“Check first.”');
    expectNoClipEffects();
    await click(container.one('.sb-doc-code-wrap').one('button'));
    expect(container.one('.sb-doc-code-wrap').getAttribute('data-clipped')).toBe('true');
    expect(container.all('.sb-cutout-text').map(c => c.text)).toEqual(['“const ready = true;”', '“Check first.”']);
    expectNoClipEffects();
  });
});

// Check desktop declarations on classes actually emitted by React. For the
// simple class selectors below, more classes outrank a later shared field rule.
const stylesheet = parse(readFileSync(new URL('../src/styles/app.css', import.meta.url), 'utf8'));
function styles(node: Host, state = '') {
  const classes = node.getAttribute('class')?.split(/\s+/) ?? [];
  const matches: { specificity: number; prop: string; value: string }[] = [];
  stylesheet.walkRules(rule => {
    if (rule.parent !== stylesheet) return;
    for (const selector of rule.selectors) {
      if (!/^([.][\w-]+)+(:(hover|focus))?$/.test(selector)) continue;
      const [base, pseudo] = selector.split(':');
      if (pseudo && pseudo !== state) continue;
      const names = base.slice(1).split('.');
      if (!names.every(name => classes.includes(name))) continue;
      rule.walkDecls(d => {
        const specificity = names.length + Number(!!pseudo) + (d.important ? 100 : 0);
        matches.push({ specificity, prop: d.prop, value: d.value });
      });
    }
  });
  const result: Record<string, string> = {};
  for (const { prop, value } of matches.sort((a, b) => a.specificity - b.specificity)) {
    if (prop === 'border') {
      for (const side of ['top', 'right', 'bottom', 'left']) result['border-' + side] = value;
    }
    result[prop] = value;
  }
  return result;
}
const noBorder = expect.stringMatching(/^(none|0)$/);

describe('Round 11 · Manila folder', () => {
  it.each([0, 12])('I1 keeps one tab, one sheet and a single Inbox heading with %i items', async count => {
    const inbox = Array.from({ length: count }, (_, i) => ({
      id: 'link-' + i, title: 'Link ' + i, sourceKind: 'other' as const, tags: [], createdAt: date,
    }));
    const app = await editor('local', board(), inbox);
    await act(async () => app.canvas().onToggleInbox());
    const folder = container.one('.sb-manila-folder');
    const label = folder.one('.sb-folder-tab');
    const sheet = folder.one('.sb-folder-sheet');
    expect(folder.children).toEqual([label, sheet]);
    expect(label.getAttribute('aria-hidden')).toBe('true');
    expect(label.text).toBe(count ? 'Desk Folder· ' + count : 'Desk Folder');
    expect(sheet.one('.sb-pocket-head').one('h2').text).toBe('Inbox');
    expect(folder.all('h2')).toHaveLength(1);
    expect(sheet.all('.sb-pocket-row')).toHaveLength(count);
    expect(sheet.all('.sb-pocket-empty')).toHaveLength(count ? 0 : 1);
    expect(folder.text).not.toMatch(/PRIVATE INBOX|NEVER PUBLISHED|[A-Z]{3,}\s+[A-Z]{3,}/);
    expect(folder.text).not.toMatch(/agent tip/i);
    expect(folder.all('*').map(node => node.getAttribute('class')).join(' ')).not.toMatch(/kicker/i);
    const header = sheet.one('header');
    for (const node of [folder, label, ...label.all('*'), sheet, header, ...header.all('*')]) {
      expect(styles(node)['text-transform']).not.toBe('uppercase');
    }
  });

  it('I2 caps folder and sheet dimensions, leaving overflow to the list', async () => {
    const app = await editor();
    await act(async () => app.canvas().onToggleInbox());
    const folder = container.one('.sb-inbox-panel');
    const sheet = folder.one('.sb-folder-sheet');
    expect(styles(folder)).toMatchObject({
      width: 'min(444px, calc(100vw - 32px))', 'max-height': 'min(556px, calc(100vh - 156px))',
    });
    expect(styles(sheet)).toMatchObject({ 'max-height': 'min(524px, calc(100vh - 188px))', overflow: 'hidden' });
    for (const node of [folder, sheet]) expect(styles(node).height).toBeUndefined();
    expect(styles(sheet.one('.sb-pocket-list'))['overflow-y']).toBe('auto');
  });

  it('I3 keeps a working borderless SVG close button even on hover', async () => {
    const app = await editor();
    await act(async () => app.canvas().onToggleInbox());
    const close = container.one('.sb-pocket-head').one('button');
    expect(close.getAttribute('aria-label')).toBe('Close inbox');
    expect(close.text).not.toContain('×');
    expect(close.one('svg').one('path').getAttribute('d')).toBeTruthy();
    expect(styles(close)).toMatchObject({ border: noBorder, background: 'transparent' });
    expect(styles(close, 'hover').border).toEqual(noBorder);
    await click(close);
    expect(container.all('.sb-manila-folder')).toHaveLength(0);
    expect(app.canvas().inboxOpen).toBe(false);
  });
});

describe('Round 11 · torn paper and ruled pad', () => {
  it('D1 renders a deterministic torn path through edits, item switches and a remount', async () => {
    const app = await editor();
    const path = () => {
      const svg = container.one('.card-source').one('svg');
      expect(svg.hasAttribute('data-torn-edge-svg')).toBe(true);
      const d = svg.one('.sb-riso-paper-fill').getAttribute('d');
      expect(d).toMatch(/^M .+ Z$/);
      return d;
    };
    const first = path();
    expect(first).toBe(buildCardPaperGeometry('first', 'source').tornPath);
    await pick(5);
    await click(container.one('.sb-modal-plunger'));
    expect(path()).toBe(first);
    expect(container.one('.sb-riso-keep-halo').getAttribute('d')).toBe(first);
    await app.select(1);
    expect(path()).not.toBe(first);
    expect(path()).toBe(buildCardPaperGeometry('second', 'source').tornPath);
    await app.select(0);
    expect(path()).toBe(first);
    await render(null);
    await showDrawer(board());
    expect(path()).toBe(first);
  });

  it('D2 puts both transparent, unboxed controls directly on the ruled butter-yellow pad', async () => {
    await editor();
    await tab('cuts');
    const pad = container.one('.card-cuts');
    expect(pad.getAttribute('data-pos')).toBe('0');
    expect(styles(pad)['background-color']).toBe('#faf4c6');
    expect(styles(pad)['background-image']).toMatch(/repeating-linear-gradient\([\s\S]*30px/);
    const filing = pad.one('.sb-paper-filing');
    expect(styles(filing).background).toBeUndefined();
    for (const [tag, field] of [['input', '.sb-field-input'], ['textarea', '.sb-field-textarea']]) {
      const control = filing.one(field);
      expect(control.tag).toBe(tag);
      for (const state of ['', 'focus']) {
        expect(styles(control, state)).toMatchObject({
          background: 'transparent', 'border-radius': '0',
          'border-top': noBorder, 'border-right': noBorder, 'border-left': noBorder,
        });
      }
    }
  });

  it.each(['input', 'textarea'])('D3 keeps the %s bottom edge borderless too', async tag => {
    await editor();
    await tab('cuts');
    const field = container.one('.card-cuts').one(tag);
    expect(['', 'focus'].map(state => styles(field, state)['border-bottom'])).toEqual([noBorder, noBorder]);
  });
});
