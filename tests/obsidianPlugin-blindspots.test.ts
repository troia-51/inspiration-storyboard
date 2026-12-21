import { getEventListeners } from 'node:events';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileFunction } from 'node:vm';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';
import { act, createElement } from 'react';
import type { MenuItem, TFile, WorkspaceLeaf, ViewState, ViewStateResult } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { createBoard } from '../src/core/store';
import { parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import type { BoardDocument, CanvasItem } from '../src/core/types';
import {
  createObsidianVaultAdapter, DEFAULT_OBSIDIAN_SETTINGS,
  type ObsidianVaultHost, type VaultFileLike,
} from '../src/obsidian/vaultAdapter';

// Like Round 12, use React DOM in Vitest's Node environment. A single document
// contains multiple roots. Only the target's own root gets React delegation,
// while all panes see the same native event bubbling up to window.
class ElementHost extends EventTarget {
  children: ElementHost[] = [];
  parentNode: ElementHost | null = null;
  attrs = new Map<string, string>();
  style = { setProperty(name: string, value: string) { Object.assign(this, { [name]: value }); } };
  nodeValue = '';
  textContent = '';
  value = '';
  private initialValue = '';
  get defaultValue() { return this.initialValue; }
  set defaultValue(text: string) {
    this.initialValue = text;
    // React 19 initializes a textarea by setting defaultValue and then
    // reading its textContent before the component's focus effect runs.
    if (this.tag === 'textarea') this.textContent = text;
  }
  selectionStart = 0;
  selectionEnd = 0;
  clientWidth = 1200;
  clientHeight = 800;
  offsetHeight = 240;
  scrollHeight = 48;
  isContentEditable = false;
  constructor(readonly tag: string, readonly nodeType = 1) { super(); }
  get nodeName() { return this.tag.toUpperCase(); }
  get tagName() { return this.nodeName; }
  get ownerDocument() { return window.document; }
  get text(): string { return this.nodeValue || this.textContent || this.children.map(c => c.text).join(''); }
  set text(value: string) { this.textContent = value; } // hose-tooltip property
  get dataset() {
    return { nodeWrapper: this.getAttribute('data-node-wrapper'), boardTabSlug: this.getAttribute('data-board-tab-slug') };
  }
  getAttribute(key: string) { return this.attrs.get(key) ?? null; }
  hasAttribute(key: string) { return this.attrs.has(key); }
  setAttribute(key: string, value: string) { this.attrs.set(key, String(value)); }
  removeAttribute(key: string) { this.attrs.delete(key); }
  contains(child: ElementHost | null): boolean {
    return child === this || (!!child?.parentNode && this.contains(child.parentNode));
  }
  focus() {
    if (doc.activeElement === this || !doc.body.contains(this)) return;
    doc.activeElement?.blur();
    doc.activeElement = this;
  }
  blur() {
    if (doc.activeElement !== this) return;
    doc.activeElement = null;
    dispatch(this, 'focusout');
  }
  setSelectionRange(start: number, end: number) {
    this.selectionStart = Math.min(start, this.value.length);
    this.selectionEnd = Math.min(end, this.value.length);
  }
  appendChild(child: ElementHost) { this.insertBefore(child, null); return child; }
  insertBefore(child: ElementHost, before: ElementHost | null) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child);
  }
  removeChild(child: ElementHost) {
    if (child.contains(doc.activeElement)) doc.activeElement = null;
    this.children.splice(this.children.indexOf(child), 1);
    child.parentNode = null;
  }
  empty() { for (const c of [...this.children]) this.removeChild(c); }
  createDiv({ cls }: { cls: string }) {
    const el = this.appendChild(new ElementHost('div'));
    el.setAttribute('class', cls);
    return el;
  }
  matches(selector: string): boolean {
    if (selector.startsWith('.')) return !!this.getAttribute('class')?.split(/\s+/).includes(selector.slice(1));
    const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(selector);
    if (attr) return attr[2] === undefined ? this.hasAttribute(attr[1]) : this.getAttribute(attr[1]) === attr[2];
    return selector === this.tag || selector === '*';
  }
  closest(selector: string): ElementHost | null {
    return selector.split(/\s*,\s*/).some(s => this.matches(s)) ? this : this.parentNode?.closest(selector) ?? null;
  }
  querySelectorAll(selector: string): ElementHost[] {
    return this.children.flatMap(child => child.matches(selector)
      ? [child, ...child.querySelectorAll(selector)] : child.querySelectorAll(selector));
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  one(selector: string) {
    const list = this.querySelectorAll(selector);
    expect(list.length, selector + ' in ' + this.text.slice(0, 120)).toBe(1);
    return list[0];
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 1200, bottom: 800, width: this.clientWidth, height: this.clientHeight };
  }
}

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
function makeDocument() {
  const body = new ElementHost('body');
  return Object.assign(new EventTarget(), {
    title: 'Obsidian — private vault', oninput: null, activeElement: null as ElementHost | null,
    body, documentElement: body,
    createElement: (tag: string) => new ElementHost(tag),
    createElementNS: (_: string, tag: string) => new ElementHost(tag),
    createTextNode: (nodeValue: string) => Object.assign(new ElementHost('#text', 3), { nodeValue }),
  });
}
let doc: ReturnType<typeof makeDocument>;
let external: ElementHost;
let url: URL;
const cleanups = new Set<() => void | Promise<void>>();
const replaceState = vi.fn((_: unknown, _title: string, next: string) => { url.href = new URL(next, url).href; });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  doc = makeDocument();
  external = doc.body.createDiv({ cls: 'markdown-preview-view' });
  external.setAttribute('tabindex', '0');
  url = new URL('app://obsidian.md/index.html#board=charlie');
  replaceState.mockClear();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('customElements', { get: () => ElementHost });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 16));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    document: doc, HTMLIFrameElement: class {}, innerWidth: 1280, innerHeight: 800,
    location: url, history: { replaceState }, setTimeout, clearTimeout, getSelection: () => null,
    requestAnimationFrame, cancelAnimationFrame,
  }));
  vi.stubGlobal('FileReader', class {
    result = '';
    onload?: () => void;
    async readAsDataURL(file: File) {
      this.result = 'data:' + file.type + ';base64,' + Buffer.from(await file.arrayBuffer()).toString('base64');
      this.onload?.();
    }
  });
});
afterEach(async () => {
  await act(async () => { for (const close of cleanups) await close(); });
  cleanups.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function dispatch(target: ElementHost | Window, type: string, init = {}) {
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), init);
  Object.defineProperty(event, 'target', { value: target });
  if (target instanceof ElementHost) {
    const root = target.closest('.sb-obsidian-root');
    if (root) root.dispatchEvent(event);
    else target.dispatchEvent(event);
  }
  if (!event.cancelBubble) window.dispatchEvent(event);
  return event;
}
async function fire(target: ElementHost | Window, type: string, init = {}) {
  let event!: Event;
  await act(async () => { event = dispatch(target, type, init); });
  return event;
}
async function click(el: ElementHost, detail = 1) {
  expect(el.hasAttribute('disabled') || !!el.closest('[inert]'), 'clickable ' + el.text).toBe(false);
  await act(async () => {
    if (el.tag === 'button') el.focus();
    dispatch(el, 'click', { button: 0, detail });
  });
}
async function input(el: ElementHost, text: string) {
  await act(async () => {
    el.focus();
    el.value = text;
    el.setSelectionRange(text.length, text.length);
    dispatch(el, 'input');
  });
}
async function key(el: ElementHost, key: string, modifiers: Partial<KeyboardEvent> = {}) {
  await act(async () => { el.focus(); });
  expect(doc.activeElement === el, 'focused key event target').toBe(true);
  return fire(el, 'keydown', { key, ...modifiers });
}
async function paste(el: ElementHost) {
  // Exercise the fetcher's synchronous WebView fallback so fake timers do
  // not have to guess when a background WebCrypto job has finished.
  vi.stubGlobal('crypto', { randomUUID: globalThis.crypto?.randomUUID?.bind(globalThis.crypto) });
  const file = new File([png], 'clipboard.png', { type: 'image/png' });
  await act(async () => { el.focus(); });
  return fire(el, 'paste', { clipboardData: { files: [file] } });
}
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const order = ['alpha', 'beta', 'charlie'];
const stamp = '2026-12-19T12:00:00Z';
const assetDir = 'Attachment transfer🚒/Storyboard/';
const image = (name: string) => assetDir + name + '.png';
const resource = (p: string) => 'app://local/' + p;
function board(slug: string): BoardDocument {
  const item: CanvasItem = {
    id: 'post', sourceKind: 'x', title: 'Original post', createdAt: stamp, tags: [], verdict: 'none',
    x: 10, y: 10, width: 260,
    xData: {
      tweetId: '123', handle: 'studio', authorName: 'Alice', text: 'Clip this line.', createdAt: stamp,
      metrics: { replies: 0, reposts: 1, likes: 2, views: 3 }, avatarAsset: image('avatar'),
      mediaAssets: [image('one'), image('two')],
      article: { title: 'Article', previewText: 'Intro', coverAsset: image('cover') },
    },
  };
  const card = (id: string, x: number): CanvasItem => ({
    id, title: id, sourceKind: 'other', tags: [], verdict: 'none', createdAt: stamp, x, y: 400, width: 240,
  });
  return {
    ...createBoard({ id: 'id-' + slug, slug, title: slug, published: true, updatedAt: stamp }),
    items: [
      item,
      { ...card('repo', 20), sourceKind: 'github',
        githubData: { owner: 'o', repo: 'r', description: 'Repo', stars: 1, ogAsset: image('og') } },
      { ...card('shot', 300), sourceKind: 'screenshot', screenshotData: { imageAsset: image('shot') } },
      { ...card('pin', 600), sourceKind: 'pinterest', pinterestData: { imageAsset: image('pin') } },
      { ...card('other', 900), thumbnailAsset: image('thumb') },
    ],
    judgmentNotes: [{ id: 'take', sourceItemId: 'post', x: 500, y: 10, width: 240, text: 'Original take' }],
    connections: [
      { id: 'out', fromId: 'post', toId: 'take', label: 'because', style: 'curved' },
      { id: 'in', fromId: 'shot', toId: 'post', style: 'dashed' },
      { id: 'other-edge', fromId: 'pin', toId: 'other' },
    ],
  };
}
const pathFor = (slug: string) => 'Storyboard/' + slug + '.storyboard.md';
function parse(raw: string) {
  const result = parseBoardFromMarkdown(raw);
  if (!result.ok) throw new Error(result.error);
  return result;
}

function vault(boards = order.map(board)) {
  let settings = structuredClone(DEFAULT_OBSIDIAN_SETTINGS);
  settings.site.boardOrder = boards.map(b => b.slug);
  const files = new Map(boards.map(b => [pathFor(b.slug), serializeBoardToMarkdown(b, { userNotes: 'Prose ' + b.slug })]));
  const binaries = new Map<string, ArrayBuffer>();
  function read(p: string) {
    const raw = files.get(p);
    if (raw === undefined) throw new Error('Missing ' + p);
    return raw;
  }
  const host = {
    getSettings: () => settings,
    saveSettings: vi.fn(async (next: typeof settings) => { settings = structuredClone(next); }),
    getMarkdownFiles: () => [...files.keys()].map(path => ({ path })),
    getFileByPath: (path: string) => files.has(path) ? { path } : null,
    readFile: vi.fn(async ({ path }: VaultFileLike) => read(path)),
    createFile: vi.fn(async (path: string, raw: string) => {
      if (files.has(path)) throw new Error('Already exists');
      files.set(path, raw);
      return { path };
    }),
    processFile: vi.fn(async ({ path }: VaultFileLike, update: (text: string) => string) => {
      const raw = update(read(path));
      files.set(path, raw);
      return raw;
    }),
    trashFile: vi.fn(async ({ path }: VaultFileLike) => {
      if (!files.delete(path)) throw new Error('Missing file');
    }),
    ensureFolder: async () => {},
    exists: async (p: string) => files.has(p) || binaries.has(p),
    createBinary: vi.fn(async (path: string, bytes: ArrayBuffer) => {
      if (binaries.has(path)) throw new Error('Duplicate binary');
      binaries.set(path, bytes);
      return { path };
    }),
    getResourcePath: vi.fn(resource),
    requestUrl: vi.fn(async () => { throw new Error('Unexpected network request'); }),
    onOpenAsMarkdown: vi.fn(),
  } satisfies ObsidianVaultHost;
  return {
    host, files, binaries, read, saved: (slug: string) => parse(read(pathFor(slug))).board,
    rename(slug: string, dest: string) {
      files.set(dest, read(pathFor(slug)));
      files.delete(pathFor(slug));
    },
  };
}
type Vault = ReturnType<typeof vault>;

async function mount(v: Vault, initialBoardId?: string, readOnly = false) {
  const { createRoot } = await import('react-dom/client');
  const pane = doc.body.createDiv({ cls: 'sb-obsidian-root' });
  const root = createRoot(pane as unknown as HTMLElement);
  const adapter = createObsidianVaultAdapter(v.host);
  if (readOnly) {
    const load = adapter.loadWorkspace;
    adapter.loadWorkspace = async () => ({ ...await load(), mode: 'public' });
  }
  const close = () => { root.unmount(); cleanups.delete(close); };
  cleanups.add(close);
  await act(async () => {
    root.render(createElement(App, { adapter, initialBoardId, disableHashSync: true }));
  });
  pane.one('.sb-app-shell');
  return { pane, adapter, close: () => act(async () => close()) };
}
const tabs = (p: ElementHost) => p.querySelectorAll('[data-board-tab-slug]').map(t => t.dataset.boardTabSlug);
const tab = (p: ElementHost, slug: string) => p.one('[data-board-tab-slug="' + slug + '"]');
const activeTab = (p: ElementHost) => p.one('[aria-current="page"]');
const active = (p: ElementHost) => activeTab(p).dataset.boardTabSlug;
const overlay = (p: ElementHost) => p.one('.sb-app-shell').getAttribute('data-overlay');
const tool = (p: ElementHost) => p.one('.sb-canvas-stage').getAttribute('class')?.match(/tool-(\w+)/)?.[1];
const undo = (p: ElementHost) => key(activeTab(p), 'z', { metaKey: true });
const front = (p: ElementHost) => p.one('[data-pos="0"]').getAttribute('data-deck-card');
async function drawer(p: ElementHost, card = 'post') {
  await click(p.one('[data-node-id="' + card + '"]'));
  expect(overlay(p)).toBe('evidence');
}
async function cuts(p: ElementHost) {
  await drawer(p);
  await click(p.one('[data-deck-card="cuts"]'));
  expect(front(p)).toBe('cuts');
}
async function addTake(p: ElementHost) {
  await cuts(p);
  const add = p.querySelectorAll('.sb-paper-action').find(el => el.text === '+ Margin Note');
  expect(add).toBeDefined();
  await click(add!);
}
async function deleteBoard(p: ElementHost) {
  await click(p.one('[data-active-board-more]'));
  await click(p.one('.is-danger'));
  await click(p.one('.is-armed'));
}
async function openAsMarkdownFromMenu(p: ElementHost) {
  await click(p.one('[data-active-board-more]'));
  await click(p.one('[aria-label="Open as Markdown"]'));
}
async function createDraft(p: ElementHost, title: string) {
  await click(p.one('.add-tab'));
  const form = p.one('.sb-new-board-pop');
  await input(form.one('input'), title);
  await fire(form, 'submit');
}

describe('Round 13 • Card 03', () => {
  it('focuses only the new MY TAKE at the end and saves the controlled value to canvas and Markdown', async () => {
    const v = vault();
    const { pane, adapter } = await mount(v);
    const save = vi.spyOn(adapter, 'saveBoard');
    await addTake(pane);
    const inputs = pane.querySelectorAll('.sb-cutout-input');
    expect(inputs.map(i => i.value)).toEqual(['Original take', 'Worth stealing: ']);
    const editor = inputs[1];
    expect(editor.tag).toBe('textarea');
    expect(editor.closest('.sb-cutout')!.one('.sb-cutout-stamp').text).toBe('MY TAKE');
    expect(doc.activeElement === editor).toBe(true);
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([editor.value.length, editor.value.length]);
    const text = editor.value + '第一行\n最後一行';
    await input(editor, text);
    expect(pane.querySelectorAll('.sb-judgment-input').map(i => i.value)).toEqual(['Original take', text]);
    await advance(400);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ judgmentNotes: v.saved('alpha').judgmentNotes }));
    expect(v.saved('alpha').judgmentNotes[1]).toMatchObject({
      id: editor.getAttribute('data-cutout-note-input'), sourceItemId: 'post', text,
    });
    expect(doc.activeElement === editor).toBe(true);
  });

  it('keeps a real verbatim snip as a stamped paragraph after reopening', async () => {
    const v = vault();
    const { pane } = await mount(v);
    await drawer(pane);
    await click(pane.one('.sb-snip-btn'));
    expect(v.saved('alpha').judgmentNotes.at(-1)?.text).toBe('[PRINCIPLE] “Clip this line.”');
    await click(pane.one('.sb-fan-close-pin'));
    await cuts(pane);
    const quote = pane.one('.sb-cutout-text');
    expect([quote.tag, quote.text]).toEqual(['p', '“Clip this line.”']);
    expect(pane.one('.sb-cutout-input').value).toBe('Original take');
  });

  it.each(['PRINCIPLE', 'ANTI-PATTERN', 'TEST-NEXT'])('keeps focus and the same textarea when typing [%s] in a MY TAKE', async cat => {
    const { pane } = await mount(vault());
    await cuts(pane);
    const editor = pane.one('.sb-cutout-input');
    await input(editor, '[' + cat + ' something');
    expect(doc.activeElement === editor).toBe(true);
    await input(editor, '[' + cat + '] something');
    expect({
      mounted: pane.contains(editor), focused: doc.activeElement === editor,
      editable: pane.querySelectorAll('.sb-cutout-input').length,
    }).toEqual({ mounted: true, focused: true, editable: 1 });
  });

  it('renders MY TAKE as a paragraph with no textareas or editing actions in public mode', async () => {
    const { pane } = await mount(vault(), 'alpha', true);
    await cuts(pane);
    const take = pane.one('.sb-cutout-text');
    expect([take.tag, take.text]).toEqual(['p', 'Original take']);
    for (const selector of ['textarea', '.sb-cutout-rm', '.sb-paper-action', '.sb-board-del-btn']) {
      expect(pane.querySelectorAll(selector).length, selector).toBe(0);
    }
  });

  it('leaves native undo, typing, deck keys and paste alone inside the note editor', async () => {
    const v = vault();
    const { pane } = await mount(v);
    await cuts(pane);
    const editor = pane.one('.sb-cutout-input');
    for (const k of ['z', 'n', '1', '[', 'p', 'h', 'i']) {
      expect((await key(editor, k, { metaKey: k === 'z' })).defaultPrevented, k).toBe(false);
    }
    expect((await paste(editor)).defaultPrevented).toBe(false);
    expect(front(pane)).toBe('cuts');
    expect(v.host.processFile).not.toHaveBeenCalled();
  });
});

describe('Obsidian • URLs and host navigation', () => {
  it('routes every canvas image through the adapter including avatar, article, media, OG, pin, screenshot and thumbnail', async () => {
    const v = vault();
    const { pane } = await mount(v);
    const names = ['avatar', 'cover', 'one', 'two', 'og', 'shot', 'pin', 'thumb'];
    expect(pane.one('.sb-canvas-stage').querySelectorAll('img').map(el => el.getAttribute('src')))
      .toEqual(names.map(name => resource(image(name))));
    for (const name of names) expect(v.host.getResourcePath).toHaveBeenCalledWith(image(name));
  });

  it('resolves drawer, gallery and lightbox images without navigating to vault URLs', async () => {
    const { pane } = await mount(vault());
    for (const [id, names] of Object.entries({
      post: ['cover', 'one', 'two'], repo: ['og'], shot: ['shot'], pin: ['pin'], other: ['thumb'],
    })) {
      await drawer(pane, id);
      const deck = pane.one('[data-evidence-drawer]');
      if (id === 'post') expect(deck.one('.sb-fan-avatar').getAttribute('src')).toBe(resource(image('avatar')));
      const plates = deck.querySelectorAll('.sb-tear-plate');
      expect(plates.map(a => a.one('img').getAttribute('src'))).toEqual(names.map(n => resource(image(n))));
      for (const [i, plate] of plates.entries()) {
        expect(plate.getAttribute('href')).toBeNull();
        await click(plate);
        const lightbox = deck.one('[data-image-lightbox]');
        expect(lightbox.one('img').getAttribute('src')).toBe(resource(image(names[i])));
        await key(lightbox, 'Escape');
        expect(overlay(pane)).toBe('evidence');
        expect(doc.activeElement === plate).toBe(true);
      }
      await click(pane.one('.sb-fan-close-pin'));
    }
  });

  it('resolves Inbox thumbnails from the vault', async () => {
    const v = vault();
    v.host.getSettings().inbox.push({
      id: 'new', title: 'New', tags: [], sourceKind: 'screenshot', createdAt: stamp, thumbnailAsset: image('inbox'),
    });
    const { pane } = await mount(v);
    await key(activeTab(pane), 'i');
    expect(pane.one('.sb-pocket-thumb').getAttribute('src')).toBe(resource(image('inbox')));
  });

  it('ignores host hash and never claims title or history during load, switch, create, delete, restore and hashchange', async () => {
    const hashRead = vi.spyOn(url, 'hash', 'get');
    const titleWrite = vi.fn();
    const title = doc.title;
    Object.defineProperty(doc, 'title', { get: () => title, set: titleWrite });
    const { pane } = await mount(vault());
    function check(slug: string, hash = '#board=charlie') {
      expect(active(pane)).toBe(slug);
      expect(hashRead).not.toHaveBeenCalled();
      expect(new URL(url.href).hash).toBe(hash);
      expect(doc.title).toBe('Obsidian — private vault');
      expect(titleWrite).not.toHaveBeenCalled();
      expect(replaceState).not.toHaveBeenCalled();
      expect(getEventListeners(window, 'hashchange')).toHaveLength(0);
    }
    check('alpha');
    await click(tab(pane, 'beta'));
    check('beta');
    await createDraft(pane, 'Fourth board');
    check('fourth-board');
    await deleteBoard(pane);
    check('charlie');
    await undo(pane);
    check('fourth-board');
    url.hash = '#board=alpha';
    await fire(window, 'hashchange');
    check('fourth-board', '#board=alpha');
  });
});

// The npm Obsidian package only ships declarations. Supply its Electron-facing
// primitives, leaving main.ts, StoryboardView and every application component real.
const notices = vi.fn();
type ShellVault = { getAbstractFileByPath(path: string): VaultFileLike | null };
const obsidian = {
  Plugin: class {
    manifest = { id: 'inspiration-storyboard' };
    async loadData() { return null; }
    async saveData() {}
    addRibbonIcon() {}
    addSettingTab() {}
    addCommand() {}
    registerEvent() {}
    registerView() {}
  },
  ItemView: class {
    contentEl: ElementHost;
    constructor(readonly leaf: { contentEl: ElementHost }) { this.contentEl = leaf.contentEl; }
    async setState() {}
  },
  FileView: class {
    contentEl: ElementHost;
    headerEl: ElementHost;
    file: VaultFileLike | null = null;
    app?: { vault: ShellVault };
    constructor(readonly leaf: { contentEl: ElementHost; headerEl?: ElementHost; app?: { vault: ShellVault } }) {
      this.contentEl = leaf.contentEl;
      this.headerEl = leaf.headerEl ?? new ElementHost('div');
      this.app = leaf.app;
    }
    async setState(state: { file?: string }) {
      const found = state.file ? this.app?.vault.getAbstractFileByPath(state.file) ?? null : null;
      // Obsidian compares TFile identity before dispatching lifecycle callbacks.
      if (this.file === found) return;
      if (this.file) await this.onUnloadFile(this.file);
      this.file = found;
      if (found) await this.onLoadFile(found);
    }
    async onUnloadFile(_file: VaultFileLike) {}
    async onLoadFile(_file: VaultFileLike) {}
    async onRename() {}
    addAction(_icon: string, _title: string, cb: () => void) {
      const btn = this.headerEl.createDiv({ cls: 'view-action' });
      btn.setAttribute('aria-label', _title);
      btn.addEventListener('click', cb);
      return btn;
    }
  },
  MarkdownView: class {},
  WorkspaceLeaf: class {
    async setViewState(_state: ViewState, ..._rest: unknown[]) {}
  },
  TFile: class {},
  TFolder: class {},
  PluginSettingTab: class {},
  Setting: class {},
  Notice: class { constructor(message: string) { notices(message); } },
  normalizePath: (s: string) => s.replace(/^\/+/, ''),
  requestUrl: vi.fn(),
};

// Vite cannot resolve the types-only "obsidian" entry, even for vi.mock.
// Compile the two shell files in memory and supply the same App, React and
// adapter as the rest of this suite. No emitted plugin or patched sources.
const nodeRequire = createRequire(import.meta.url);
function loadShell() {
  const output = buildSync({
    stdin: {
      contents: "export { default as Plugin } from './main'; export * from './StoryboardView';",
      resolveDir: path.resolve('src/obsidian'),
    },
    platform: 'node', format: 'cjs', bundle: true, write: false, jsx: 'automatic',
    external: ['obsidian', '../App', './vaultAdapter', 'react', 'react-dom/client'],
  });
  const module = { exports: {} };
  const load = (id: string) => {
    if (id === 'obsidian') return obsidian;
    if (id === '../App') return { App };
    if (id === './vaultAdapter') return { createObsidianVaultAdapter, DEFAULT_OBSIDIAN_SETTINGS };
    return nodeRequire(id);
  };
  compileFunction(output.outputFiles[0].text, ['module', 'require'])(module, load);
  return module.exports as typeof import('../src/obsidian/StoryboardView') & {
    Plugin: typeof import('../src/obsidian/main').default;
  };
}
let shell: ReturnType<typeof loadShell>;

function shellFile(path: string, mtime = 0) {
  const parent = path.slice(0, Math.max(0, path.lastIndexOf('/'))) || '/';
  return Object.assign(new obsidian.TFile(), {
    path, extension: 'md', stat: { mtime }, parent: Object.assign(new obsidian.TFolder(), { path: parent }),
  });
}

async function openView(v: Vault, state: import('../src/obsidian/StoryboardView').StoryboardViewState | null = {}) {
  const { StoryboardView } = shell ??= loadShell();
  const pane = doc.body.createDiv({ cls: 'workspace-leaf-content' });
  const header = new ElementHost('div');
  header.setAttribute('class', 'view-header');
  const files = new Map<string, ReturnType<typeof shellFile>>();
  const getAbstractFileByPath = (p: string) => {
    if (!v.files.has(p)) return null;
    if (!files.has(p)) files.set(p, shellFile(p));
    return files.get(p)!;
  };
  const leaf = { contentEl: pane, headerEl: header, app: { vault: { getAbstractFileByPath } }, updateHeader: vi.fn() };
  const view = new StoryboardView(leaf as unknown as WorkspaceLeaf, v.host, 'app://local/hose');
  const addAction = vi.spyOn(view, 'addAction');
  function expectNoMarkdownHeaderAction() {
    expect(addAction).not.toHaveBeenCalled();
    expect(header.querySelector('[data-sb-open-markdown]')).toBeNull();
    expect(header.querySelector('[aria-label="Open as Markdown"]')).toBeNull();
  }
  const close = async () => { await view.onClose(); cleanups.delete(close); };
  cleanups.add(close);
  await act(async () => {
    await view.onOpen();
    if (state) await view.setState(state, {} as ViewStateResult);
  });
  if (state) pane.one('.sb-app-shell');
  return { pane, expectNoMarkdownHeaderAction, view, leaf, close: () => act(close) };
}

describe('Obsidian • same-window keyboard and clipboard boundaries', () => {
  it.each([
    ['N', 'n', false], ['⌘Z', 'z', true], ['P', 'p', false], ['H', 'h', false],
    ['I', 'i', false], ['Escape', 'Escape', false], ['Space', ' ', false],
  ] as const)('leaves %s in a focused external Markdown reading pane', async (_, k, metaKey) => {
    const v = vault();
    const { pane } = await openView(v);
    if (k === 'z') await click(pane.one('.sb-judgment-del'), 0);
    if (k === 'Escape') await drawer(pane);
    const state = () => ({
      overlay: overlay(pane), tool: tool(pane), notes: v.saved('alpha').judgmentNotes.map(n => n.text),
      writes: v.host.processFile.mock.calls.length,
    });
    const before = state();
    const event = await key(external, k, { metaKey });
    expect({ prevented: event.defaultPrevented, ...state() }).toEqual({ prevented: false, ...before });
  });

  it('does not blur the other pane’s contenteditable editor on Escape', async () => {
    await openView(vault());
    external.isContentEditable = true;
    const event = await key(external, 'Escape');
    expect({ focused: doc.activeElement === external, prevented: event.defaultPrevented })
      .toEqual({ focused: true, prevented: false });
  });

  it('does not dismiss the storyboard creation form on Escape in an external editor', async () => {
    const { pane } = await openView(vault());
    await click(pane.one('.add-tab'));
    const event = await key(external.appendChild(new ElementHost('textarea')), 'Escape');
    expect([event.defaultPrevented, overlay(pane)]).toEqual([false, 'new-board']);
  });

  it('allows normal typing, native undo and image paste in the external contenteditable editor', async () => {
    const v = vault();
    const { pane } = await openView(v);
    external.isContentEditable = true;
    for (const k of ['n', 'z', 'p', 'h', 'i', ' ']) {
      expect((await key(external, k, { metaKey: k === 'z' })).defaultPrevented, k).toBe(false);
    }
    expect((await paste(external)).defaultPrevented).toBe(false);
    expect(overlay(pane)).toBe('none');
    expect(tool(pane)).toBe('select');
    expect(v.host.processFile).not.toHaveBeenCalled();
    expect(v.host.createBinary).not.toHaveBeenCalled();
  });

  it.each(['1', '2', '3', '[', ']'])('does not riffle an inactive EvidenceDrawer with external %s', async k => {
    const { pane } = await openView(vault());
    await drawer(pane);
    if (k === '1') await click(pane.one('[data-deck-card="cuts"]'));
    const before = front(pane);
    const event = await key(external, k);
    expect([event.defaultPrevented, front(pane)]).toEqual([false, before]);
  });

  it('leaves the clipboard shortcut and non-image pastes in their original pane', async () => {
    const v = vault();
    const { pane } = await openView(v);
    expect((await key(external, 'v', { metaKey: true })).defaultPrevented).toBe(false);
    const event = await fire(external, 'paste', { clipboardData: { files: [], getData: () => 'Plain text' } });
    expect(event.defaultPrevented).toBe(false);
    expect(overlay(pane)).toBe('none');
    expect(v.host.saveSettings).not.toHaveBeenCalled();
  });

  it('does not intercept or store another pane’s pasted image', async () => {
    const v = vault();
    const { pane } = await openView(v);
    const event = await paste(external);
    await advance(1);
    expect({
      prevented: event.defaultPrevented, uploads: v.host.createBinary.mock.calls.length,
      inbox: v.host.getSettings().inbox.length, overlay: overlay(pane),
    }).toEqual({ prevented: false, uploads: 0, inbox: 0, overlay: 'none' });
  });

  it('captures a local image into the real vault Inbox and opens it exactly once', async () => {
    const v = vault();
    const { pane } = await openView(v);
    expect((await paste(activeTab(pane))).defaultPrevented).toBe(true);
    await advance(1);
    expect(overlay(pane)).toBe('inbox');
    expect(v.host.getSettings().inbox).toHaveLength(1);
    expect(v.binaries.size).toBe(1);
    expect(Buffer.from([...v.binaries.values()][0]).equals(png)).toBe(true);
  });

  it('only the focused StoryboardView handles the image paste, even with a shared vault', async () => {
    const v = vault();
    const a = await openView(v, { boardId: 'id-alpha' });
    const b = await openView(v, { boardId: 'id-beta' });
    const event = await paste(activeTab(a.pane));
    await advance(1);
    expect({
      prevented: event.defaultPrevented, uploads: v.host.createBinary.mock.calls.length,
      saves: v.host.saveSettings.mock.calls.length, active: overlay(a.pane), other: overlay(b.pane),
      otherErrors: b.pane.querySelectorAll('.sb-toast-error').map(el => el.text),
    }).toEqual({ prevented: true, uploads: 1, saves: 1, active: 'inbox', other: 'none', otherErrors: [] });
  });

  it('N creates a margin note on just the focused board', async () => {
    const v = vault();
    const a = await openView(v, { boardId: 'id-alpha' });
    await openView(v, { boardId: 'id-beta' });
    const event = await key(activeTab(a.pane), 'n', { metaKey: false });
    expect(event.defaultPrevented).toBe(true);
    expect(order.map(s => v.saved(s).judgmentNotes.length)).toEqual([2, 1, 1]);
  });

  it.each([['⌘N', 'metaKey'], ['Ctrl+N', 'ctrlKey']] as const)(
    'leaves %s to Obsidian in a focused Storyboard pane', async (_, modifier) => {
      const v = vault();
      const { pane } = await openView(v);
      const event = await key(activeTab(pane), 'n', { [modifier]: true });
      expect(event.defaultPrevented).toBe(false);
      expect(pane.querySelectorAll('.sb-judgment-note')).toHaveLength(1);
      expect(v.saved('alpha').judgmentNotes.map(n => n.text)).toEqual(['Original take']);
      expect(v.host.processFile).not.toHaveBeenCalled();
    },
  );

  it('a cached paste never creates a second Inbox entry for a background view', async () => {
    const v = vault();
    const adapter = createObsidianVaultAdapter(v.host);
    const seed = await adapter.pasteImage({ dataUrl: 'data:image/png;base64,' + png.toString('base64') });
    await adapter.deleteInboxItem(seed.id);
    const a = await openView(v);
    const b = await openView(v, { boardId: 'id-beta' });
    await paste(activeTab(a.pane));
    await advance(1);
    expect(v.host.createBinary).toHaveBeenCalledTimes(1);
    expect([overlay(a.pane), overlay(b.pane), v.host.getSettings().inbox.length]).toEqual(['inbox', 'none', 1]);
  });

  it('⌘Z consumes only the focused view’s history', async () => {
    const v = vault();
    const a = await openView(v, { boardId: 'id-alpha' });
    const b = await openView(v, { boardId: 'id-beta' });
    await click(a.pane.one('.sb-judgment-del'), 0);
    await click(b.pane.one('.sb-judgment-del'), 0);
    expect(order.map(s => v.saved(s).judgmentNotes.length)).toEqual([0, 0, 1]);
    await undo(a.pane);
    expect(order.map(s => v.saved(s).judgmentNotes.length)).toEqual([1, 0, 1]);
  });

  it('external ⌘Z cannot remove ink loaded from disk with no local undo history', async () => {
    const b = board('alpha');
    b.strokes = [{ id: 'saved-ink', points: [[50, 50], [75, 100]], width: 3 }];
    const v = vault([b]);
    const { pane } = await openView(v);
    expect(pane.one('[data-stroke-id]').getAttribute('data-stroke-id')).toBe('saved-ink');
    await key(external, 'z', { metaKey: true });
    expect(v.saved('alpha').strokes).toEqual(b.strokes);
  });

  it('respects an already handled N that bubbles past the host pane', async () => {
    const v = vault();
    const { pane } = await openView(v);
    const handled = vi.fn((e: Event) => e.preventDefault());
    pane.one('.sb-obsidian-root').addEventListener('keydown', handled, { once: true });
    const event = await key(activeTab(pane), 'n', { metaKey: false });
    expect(handled).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
    expect(v.saved('alpha').judgmentNotes.map(n => n.text)).toEqual(['Original take']);
  });

  it('only the focused deck changes cards', async () => {
    const v = vault();
    const a = await openView(v);
    const b = await openView(v, { boardId: 'id-beta' });
    await drawer(a.pane);
    await drawer(b.pane);
    await key(b.pane.one('.sb-drawer'), '3');
    expect([front(a.pane), front(b.pane)]).toEqual(['source', 'cuts']);
  });

  it.each(['p', 'Escape'])('%s in one view leaves the other view’s overlay alone', async k => {
    const v = vault();
    const a = await openView(v);
    const b = await openView(v, { boardId: 'id-beta' });
    await drawer(b.pane);
    await key(activeTab(a.pane), k);
    expect([tool(a.pane), tool(b.pane), overlay(b.pane)]).toEqual([k === 'p' ? 'pen' : 'select', 'select', 'evidence']);
  });

  it('removes App, StoryboardCanvas and EvidenceDrawer listeners on close', async () => {
    const v = vault();
    const listeners = () => ['keydown', 'keyup', 'paste', 'resize', 'blur'].map(k => getEventListeners(window, k).length);
    const baseline = listeners();
    const { pane, close } = await openView(v);
    await drawer(pane);
    expect(listeners()[0]).toBeGreaterThan(baseline[0]);
    await close();
    expect(listeners()).toEqual(baseline);
    expect((await key(external, 'n', { metaKey: false })).defaultPrevented).toBe(false);
    expect((await paste(external)).defaultPrevented).toBe(false);
    expect(v.host.processFile).not.toHaveBeenCalled();
  });
});

async function removeCard(p: ElementHost, id = 'post') {
  await drawer(p, id);
  await click(p.one('[data-deck-card="cuts"]'));
  await click(p.one('.is-danger'));
  expect(overlay(p)).toBe('none');
}
const content = ({ updatedAt: _savedAt, ...data }: BoardDocument) => data;
const diskOrder = (v: Vault) => v.host.getSettings().site.boardOrder;

describe('Round 13 • delete, undo and durable ordering', () => {
  it('restores exact JSON, user Markdown, middle tab, site order and selection via adapter.restoreBoard', async () => {
    const v = vault();
    const { pane, adapter } = await mount(v, 'id-beta');
    const restore = vi.spyOn(adapter, 'restoreBoard');
    const before = parse(v.read(pathFor('beta')));
    await deleteBoard(pane);
    expect(tabs(pane)).toEqual(['alpha', 'charlie']);
    expect(active(pane)).toBe('charlie');
    expect(v.files.has(pathFor('beta'))).toBe(false);
    expect((await undo(pane)).defaultPrevented).toBe(true);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledWith(before.board);
    expect(parse(v.read(pathFor('beta')))).toEqual(before);
    expect(tabs(pane)).toEqual(order);
    expect(diskOrder(v)).toEqual(order);
    expect(active(pane)).toBe('beta');
  });

  it('rolls a failed delete back without a ghost undo entry', async () => {
    const v = vault();
    const { pane, adapter } = await mount(v, 'beta');
    const restore = vi.spyOn(adapter, 'restoreBoard');
    const before = [...v.files];
    v.host.trashFile.mockRejectedValueOnce(new Error('Vault locked'));
    await deleteBoard(pane);
    expect(pane.one('.sb-toast-error').text).toContain('Vault locked');
    expect(active(pane)).toBe('beta');
    expect(tabs(pane)).toEqual(order);
    expect(diskOrder(v)).toEqual(order);
    expect(pane.one('[aria-label="Undo sketch"]').hasAttribute('disabled')).toBe(true);
    await undo(pane);
    expect(restore).not.toHaveBeenCalled();
    expect([...v.files]).toEqual(before);
  });

  it('first ⌘Z restores the card on the next board, second ⌘Z restores the deleted board', async () => {
    const v = vault();
    const { pane } = await mount(v);
    const beta = v.saved('beta');
    await deleteBoard(pane);
    expect(active(pane)).toBe('beta');
    await removeCard(pane);
    expect(v.saved('beta').items.map(i => i.id)).not.toContain('post');
    await undo(pane);
    expect(content(v.saved('beta'))).toEqual(content(beta));
    expect(active(pane)).toBe('beta');
    expect(v.files.has(pathFor('alpha'))).toBe(false);
    await undo(pane);
    expect(active(pane)).toBe('alpha');
    expect(tabs(pane)).toEqual(order);
    expect(v.saved('alpha')).toEqual(board('alpha'));
  });

  it('restores both directions of a deleted card’s connections and its detached note ownership', async () => {
    const v = vault();
    const { pane } = await mount(v);
    const before = v.saved('alpha');
    await removeCard(pane);
    const removed = v.saved('alpha');
    expect(removed.connections.map(e => e.id)).toEqual(['other-edge']);
    expect(removed.judgmentNotes[0].sourceItemId).toBeUndefined();
    await undo(pane);
    expect(content(v.saved('alpha'))).toEqual(content(before));
    expect(pane.querySelectorAll('.sb-source-card').length).toBe(before.items.length);
  });

  it('restores a linked note and its edge after deleting in Card 03 and closing the drawer', async () => {
    const v = vault();
    const { pane } = await mount(v);
    const before = v.saved('alpha');
    await cuts(pane);
    await click(pane.one('.sb-cutout-rm'));
    expect(v.saved('alpha').judgmentNotes).toEqual([]);
    expect(v.saved('alpha').connections.map(e => e.id)).not.toContain('out');
    await click(pane.one('.sb-fan-close-pin'));
    await undo(pane);
    expect(content(v.saved('alpha'))).toEqual(content(before));
    await cuts(pane);
    expect(pane.one('.sb-cutout-input').value).toBe('Original take');
  });

  it('disables deletion of the last board and disarms confirmation on cancel, escape and switch', async () => {
    const v = vault(order.slice(0, 2).map(board));
    const { pane } = await mount(v);
    await click(pane.one('[data-active-board-more]'));
    await click(pane.one('.is-danger'));
    expect(pane.one('.is-armed').text).toContain('confirm Trash');
    await key(pane.one('.is-armed'), 'Escape');
    expect(pane.querySelectorAll('.sb-hose-ctx-menu').length).toBe(0);
    await click(tab(pane, 'beta'));
    await click(tab(pane, 'alpha'));
    expect(v.host.trashFile).not.toHaveBeenCalled();
    await deleteBoard(pane);
    await click(pane.one('[data-active-board-more]'));
    expect(pane.one('.is-danger').hasAttribute('disabled')).toBe(true);
    expect(active(pane)).toBe('beta');
  });

  it.each(['pen', 'inbox'])('Escape closes the armed Trash menu first and preserves the underlying %s', async mode => {
    const v = vault();
    const { pane } = await mount(v);
    await key(activeTab(pane), mode === 'pen' ? 'p' : 'i');
    const before = [tool(pane), overlay(pane)];
    expect(before).toEqual(mode === 'pen' ? ['pen', 'none'] : ['select', 'inbox']);
    await click(pane.one('[data-active-board-more]'));
    await click(pane.one('.is-danger'));
    expect(pane.querySelectorAll('.is-armed').length).toBe(1);
    await key(pane.one('.is-armed'), 'Escape');
    expect([pane.querySelectorAll('.is-armed').length, tool(pane), overlay(pane)])
      .toEqual([0, ...before]);
    expect(v.host.trashFile).not.toHaveBeenCalled();
  });

  it('removes the deleted first slug from persisted boardOrder even though a reload hides stale entries', async () => {
    const v = vault();
    const first = await mount(v);
    await deleteBoard(first.pane);
    await first.close();
    const { pane } = await mount(v);
    expect([active(pane), tabs(pane)]).toEqual(['beta', ['beta', 'charlie']]);
    expect(diskOrder(v)).toEqual(['beta', 'charlie']);
  });

  it('does not let a newly created board inherit a deleted default’s rank on restart', async () => {
    const v = vault();
    const first = await mount(v);
    await deleteBoard(first.pane);
    await createDraft(first.pane, 'alpha');
    expect(tabs(first.pane)).toEqual(['beta', 'charlie', 'alpha']);
    await first.close();
    const { pane } = await mount(v);
    expect([active(pane), tabs(pane)]).toEqual(['beta', ['beta', 'charlie', 'alpha']]);
  });

  it('persists the restored first position even when there was no boardOrder before deletion', async () => {
    const v = vault();
    delete v.host.getSettings().site.boardOrder;
    const first = await mount(v);
    await deleteBoard(first.pane);
    await undo(first.pane);
    expect(tabs(first.pane)).toEqual(order);
    await first.close();
    const { pane } = await mount(v);
    expect({ stored: diskOrder(v), tabs: tabs(pane), active: active(pane) })
      .toEqual({ stored: order, tabs: order, active: 'alpha' });
  });

  it('keeps the restored tab order consistent with disk after reordering the surviving tabs', async () => {
    const v = vault();
    const { pane } = await mount(v, 'beta');
    await deleteBoard(pane);
    await key(tab(pane, 'charlie'), 'ArrowLeft', { altKey: true });
    expect(diskOrder(v)).toEqual(['charlie', 'alpha']);
    await undo(pane);
    expect(active(pane)).toBe('beta');
    const reload = await createObsidianVaultAdapter(v.host).loadWorkspace();
    expect({ stored: diskOrder(v), reloaded: reload.boards.map(b => b.slug) })
      .toEqual({ stored: tabs(pane), reloaded: tabs(pane) });
  });

  it('undo restores a manually renamed vault path so existing wikilinks still work', async () => {
    const v = vault();
    const dest = 'Storyboard/企劃 初稿.storyboard.md';
    v.rename('beta', dest);
    const { pane, adapter } = await mount(v, 'id-beta');
    expect(adapter.getBoardFilePath('id-beta')).toBe(dest);
    await deleteBoard(pane);
    await undo(pane);
    expect(adapter.getBoardFilePath('id-beta')).toBe(dest);
    expect(parse(v.read(dest)).userNotes).toBe('Prose beta');
  });
});

describe('Round 13 • lost edits and in-flight failures', () => {
  it('keeps the optimistic board when immediate undo races a failed trash operation', async () => {
    const v = vault();
    const { pane } = await mount(v);
    const trash = deferred();
    v.host.trashFile.mockReturnValueOnce(trash.promise);
    await deleteBoard(pane);
    expect(v.host.trashFile).toHaveBeenCalledTimes(1);
    await undo(pane);
    expect(tabs(pane)).toEqual(order);
    await act(async () => { trash.reject(new Error('Trash unavailable')); });
    expect(v.files.has(pathFor('alpha'))).toBe(true);
    expect([tabs(pane), active(pane)]).toEqual([order, 'alpha']);
  });

  it('queues immediate undo behind successful trash, preserving the board and prose exactly once', async () => {
    const v = vault();
    const { pane } = await mount(v);
    const trash = deferred();
    const before = v.read(pathFor('alpha'));
    v.host.trashFile.mockImplementationOnce(async file => {
      await trash.promise;
      v.files.delete(file.path);
    });
    await deleteBoard(pane);
    await undo(pane);
    expect(v.host.createFile).not.toHaveBeenCalled();
    await act(async () => { trash.resolve(); });
    expect(v.host.createFile).toHaveBeenCalledTimes(1);
    expect(v.read(pathFor('alpha'))).toBe(before);
    expect([tabs(pane), active(pane)]).toEqual([order, 'alpha']);
  });

  it('does not steal a newer board selection on late delete failure', async () => {
    const v = vault();
    const { pane } = await mount(v);
    const trash = deferred();
    v.host.trashFile.mockReturnValueOnce(trash.promise);
    await deleteBoard(pane);
    await click(tab(pane, 'charlie'));
    await act(async () => { trash.reject(new Error('Permission denied')); });
    expect(tabs(pane)).toEqual(order);
    expect(active(pane)).toBe('charlie');
  });

  it('lets the user retry undo after a transient restore error', async () => {
    const v = vault();
    const { pane } = await mount(v);
    await deleteBoard(pane);
    v.host.createFile.mockRejectedValueOnce(new Error('Disk full'));
    await undo(pane);
    expect(pane.one('.sb-toast-error').text).toContain('Disk full');
    expect(tabs(pane)).toEqual(['beta', 'charlie']);
    await undo(pane);
    expect([v.files.has(pathFor('alpha')), tabs(pane), active(pane)]).toEqual([true, order, 'alpha']);
  });

  it('does not drop a pending Card 03 edit when delete fails before debounce and the pane closes', async () => {
    const v = vault();
    const { pane, close } = await mount(v);
    await cuts(pane);
    await input(pane.one('.sb-cutout-input'), 'Keep this unsaved draft');
    await click(pane.one('.sb-fan-close-pin'));
    v.host.trashFile.mockRejectedValueOnce(new Error('Read-only trash'));
    await deleteBoard(pane);
    expect(pane.one('.sb-judgment-input').value).toBe('Keep this unsaved draft');
    await advance(500);
    await close();
    expect(v.saved('alpha').judgmentNotes[0].text).toBe('Keep this unsaved draft');
  });

  it('flushes a final Card 03 edit when the user closes StoryboardView before debounce', async () => {
    const v = vault();
    const { pane, close } = await openView(v);
    await cuts(pane);
    await input(pane.one('.sb-cutout-input'), 'Final character 字');
    await close();
    expect(v.saved('alpha').judgmentNotes[0].text).toBe('Final character 字');
  });

  it('undoing a card removal cannot silently revert a subsequent saved edit to a different note', async () => {
    const v = vault();
    const { pane } = await mount(v);
    await removeCard(pane, 'repo');
    await cuts(pane);
    await input(pane.one('.sb-cutout-input'), 'Independent edit');
    await advance(400);
    expect(v.saved('alpha').judgmentNotes[0].text).toBe('Independent edit');
    await click(pane.one('.sb-fan-close-pin'));
    await undo(pane);
    const saved = v.saved('alpha');
    // If typing gains its own history entry, the first undo may revert just
    // the text. One undo must never undo BOTH independent changes.
    expect({
      restoredCard: saved.items.some(i => i.id === 'repo'),
      erasedText: saved.judgmentNotes[0].text !== 'Independent edit',
    }).not.toEqual({ restoredCard: true, erasedText: true });
  });

  it('never applies a deleted board’s old snapshots to a replacement with the same slug and ID', async () => {
    const old = { ...board('alpha'), id: 'alpha' };
    const v = vault([old, board('beta')]);
    const { pane } = await mount(v);
    await removeCard(pane);
    await deleteBoard(pane);
    await createDraft(pane, 'alpha');
    expect(v.saved('alpha').items).toHaveLength(0);
    await undo(pane);
    await undo(pane);
    expect(v.saved('alpha').items.map(i => i.id)).toEqual([]);
  });
});

describe('Round 25 • StoryboardView FileView lifecycle', () => {
  const a = pathFor('alpha');
  const b = pathFor('beta');
  const conflict = '<<<<<<< HEAD\nlocal\n=======\nremote\n>>>>>>> sync\n';

  it('waits for native file state before mounting or reading anything', async () => {
    const v = vault();
    const scan = vi.spyOn(v.host, 'getMarkdownFiles');
    const { pane, view } = await openView(v, null);
    expect(pane.children).toHaveLength(0);
    expect(v.host.readFile).not.toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();
    await act(() => view.setState({ file: b }, {} as ViewStateResult));
    expect(scan).not.toHaveBeenCalled();
    expect(v.host.readFile.mock.calls.map(([f]) => f.path)).toEqual([b]);
    pane.one('.is-single-file');
    pane.one('.sb-canvas-stage');
    expect(tabs(pane)).toEqual([]);
  });

  it('lets super.setState unload the old TFile before loading the new one exactly once', async () => {
    const { view, leaf } = await openView(vault(), null);
    const transitions: string[] = [];
    const load = view.onLoadFile.bind(view);
    const unload = view.onUnloadFile.bind(view);
    vi.spyOn(view, 'onLoadFile').mockImplementation(async file => {
      expect(view.file).toBe(file);
      transitions.push('load ' + file.path);
      await load(file);
    });
    vi.spyOn(view, 'onUnloadFile').mockImplementation(async file => {
      expect(view.file).toBe(file);
      transitions.push('unload ' + file.path);
      await unload(file);
    });
    for (const file of [a, a, b]) {
      await act(() => view.setState({ file }, {} as ViewStateResult));
      expect(view.file).toBe(leaf.app.vault.getAbstractFileByPath(file));
    }
    expect(transitions).toEqual(['load ' + a, 'unload ' + a, 'load ' + b]);
  });

  it.each([['invalid JSON', 'Could not parse'], [conflict, 'Sync conflict detected']])(
    'keeps the in-pane Markdown recovery button on the renamed file without a header action (%s)', async (raw, reason) => {
      const v = vault();
      v.files.set(a, raw);
      const { view, leaf, pane, expectNoMarkdownHeaderAction } = await openView(v, { file: a });
      expectNoMarkdownHeaderAction();
      expect(pane.one('h1').text).toBe('Read-only recovery mode');
      expect(pane.one('[role="alert"]').text).toContain(a);
      const next = 'Marxism/Act 0/重畫 🚒.storyboard.md';
      v.rename('alpha', next);
      const renamed = Object.assign(view.file!, { path: next });
      await act(() => view.onRename(renamed));
      expect(leaf.updateHeader).toHaveBeenCalled();
      expect(view.getDisplayText()).toBe('重畫 🚒');
      expect(view.getCurrentFilePath()).toBe(next);
      expect(view.getState()).toEqual({ file: next, filePath: next });
      expect(pane.one('h1').text).toBe('Read-only recovery mode');
      expect(pane.one('[role="alert"]').text).toContain(reason);
      expect(pane.one('[role="alert"]').text).toContain(next);
      expect(pane.text).not.toContain(a);
      expect(pane.querySelector('.sb-canvas-stage')).toBeNull();
      expectNoMarkdownHeaderAction();
      await click(pane.one('[aria-label="Open as Markdown"]'));
      expect(v.host.onOpenAsMarkdown.mock.calls).toEqual([[next]]);
      expect(v.host.processFile).not.toHaveBeenCalled();
      expect(v.read(next)).toBe(raw);
    },
  );

  it.each(['onLoadFile', 'setState'])('drops the previous board ID and recovery notice via %s', async method => {
    const v = vault();
    v.files.set(b, conflict);
    const { view, pane, expectNoMarkdownHeaderAction } = await openView(v, { file: a, boardId: 'id-alpha' });
    const switchTo = (file: string) => act(() => method === 'onLoadFile'
      ? view.onLoadFile(shellFile(file) as TFile)
      : view.setState({ file }, {} as ViewStateResult));
    expect(view.getState().boardId).toBe('id-alpha');
    expectNoMarkdownHeaderAction();
    await switchTo(b);
    expectNoMarkdownHeaderAction();
    expect(view.getState()).toEqual({ file: b, filePath: b });
    expect(pane.one('[role="alert"]').text).toContain(b);
    const c = pathFor('charlie');
    await switchTo(c);
    expect(view.getState()).toEqual({ file: c, filePath: c, boardId: 'id-charlie' });
    expect(pane.querySelector('[role="alert"]')).toBeNull();
    expect(pane.text).not.toContain('Read-only recovery mode');
    pane.one('.sb-canvas-stage');
    expect(view.getCurrentFilePath()).toBe(c);
    expectNoMarkdownHeaderAction();
  });

  it('discards the previous board ID when native navigation replaces only state.file with a conflicted file', async () => {
    const v = vault();
    v.files.set(b, conflict);
    const { view, pane } = await openView(v, { file: a });
    expect(view.getState().boardId).toBe('id-alpha');
    await act(() => view.setState({ ...view.getState(), file: b }, {} as ViewStateResult));
    expect(pane.one('[role="alert"]').text).toContain(b);
    expect(view.getState()).toEqual({ file: b, filePath: b });
  });

  it('ignores a late conflict from the previous file after the next canvas has loaded', async () => {
    const v = vault();
    const { view, pane } = await openView(v, { file: a });
    const gate = deferred();
    const process = v.host.processFile.getMockImplementation()!;
    v.host.processFile.mockImplementationOnce(async (file, update) => {
      await gate.promise;
      return process(file, update);
    });
    await cuts(pane);
    await input(pane.one('.sb-cutout-input'), 'Pending edit on A');
    await act(() => view.setState({ file: b, boardId: 'id-beta' }, {} as ViewStateResult));
    expect(v.host.processFile).toHaveBeenCalledWith(expect.objectContaining({ path: a }), expect.any(Function));
    expect(view.getState().boardId).toBe('id-beta');
    v.files.set(a, conflict);
    await act(async () => { gate.resolve(); await settle(); });
    expect(v.read(a)).toBe(conflict);
    expect(v.saved('beta').judgmentNotes[0].text).toBe('Original take');
    pane.one('.sb-canvas-stage');
    expect(pane.querySelector('[role="alert"]')?.text).toBeUndefined();
  });

  it('keeps the newer file when an older native setState resolves last', async () => {
    const v = vault();
    const { view, expectNoMarkdownHeaderAction } = await openView(v, null);
    const gate = deferred();
    const load = view.onLoadFile.bind(view);
    vi.spyOn(view, 'onLoadFile').mockImplementationOnce(async file => {
      await load(file);
      await gate.promise;
    });
    let older!: Promise<void>;
    await act(async () => {
      older = view.setState({ file: a }, {} as ViewStateResult);
      await settle();
    });
    await act(() => view.setState({ file: b }, {} as ViewStateResult));
    expect(view.getCurrentFilePath()).toBe(b);
    await act(async () => { gate.resolve(); await older; });
    expect(view.getState()).toEqual({ file: b, filePath: b, boardId: 'id-beta' });
    expect(view.getCurrentFilePath()).toBe(b);
    expectNoMarkdownHeaderAction();
  });

  it('keeps pending edits and the Markdown target on a live renamed file', async () => {
    const v = vault();
    const { view, expectNoMarkdownHeaderAction, pane } = await openView(v, { file: a });
    await cuts(pane);
    await input(pane.one('.sb-cutout-input'), 'Rename while typing');
    const next = '分鏡 🎞️/改名.storyboard.md';
    v.rename('alpha', next);
    await act(() => view.onRename(Object.assign(view.file!, { path: next })));
    await advance(600);
    expect(parse(v.read(next)).board.judgmentNotes[0].text).toBe('Rename while typing');
    expect(v.files.has(a)).toBe(false);
    expect(overlay(pane)).toBe('evidence');
    expect(view.getState()).toEqual({ file: next, filePath: next, boardId: 'id-alpha' });
    expect(view.getCurrentFilePath()).toBe(next);
    expectNoMarkdownHeaderAction();
  });

  it('keeps a literal .md at the end of a storyboard title after rename', async () => {
    const v = vault();
    const { view } = await openView(v, { file: a });
    const next = 'Cut.md.storyboard.md';
    v.rename('alpha', next);
    await act(() => view.onRename(Object.assign(view.file!, { path: next })));
    expect(view.getDisplayText()).toBe('Cut.md');
  });

  it('addresses the recovery action to its own split when another Markdown leaf is active', async () => {
    const f = await pluginFixture();
    f.v.files.set(b, conflict);
    Object.assign(f.v.host, {
      onOpenAsMarkdown: f.host.onOpenAsMarkdown, onOpenLeafAsMarkdown: f.host.onOpenLeafAsMarkdown,
    });
    const { pane, leaf } = await openView(f.v, { file: b });
    const openFile = vi.fn();
    Object.assign(leaf, { openFile, getViewState: () => ({ pinned: false }) });
    await click(pane.one('[aria-label="Open as Markdown"]'));
    expect(f.first.openFile).not.toHaveBeenCalled();
    expect(openFile).toHaveBeenCalledWith(f.file('beta'), { active: true });
  });

  it('never mounts a sibling or creates a replacement for a missing native file', async () => {
    const v = vault();
    const scan = vi.spyOn(v.host, 'getMarkdownFiles');
    const { pane, view } = await openView(v, { file: 'Missing.storyboard.md' });
    expect(pane.one('h1').text).toBe('Storyboard file unavailable');
    expect(pane.querySelector('.sb-canvas-stage')).toBeNull();
    expect(view.getCurrentFilePath()).toBe('Missing.storyboard.md');
    expect(scan).not.toHaveBeenCalled();
    expect(v.host.createFile).not.toHaveBeenCalled();
  });
});

describe('StoryboardView • file identity and concurrent saves', () => {
  it.each([
    'Storyboard/靈感 收集.storyboard.md',
    'Storyboard/Different Title.storyboard.md',
    'Archive/alpha.storyboard.md',
    'Archive/Plain note.md',
  ])('opens %s in single-file mode without a multi-board rail or Markdown header action', async dest => {
    const v = vault();
    v.rename('beta', dest);
    const { pane, expectNoMarkdownHeaderAction, view } = await openView(v, { filePath: dest });
    // Single-file mode omits the multi-board left rail and binds exclusively to this file
    expect(pane.querySelectorAll('.sb-hose-nav-overlay').length).toBe(0);
    expect(view.getCurrentFilePath()).toBe(dest);
    expectNoMarkdownHeaderAction();
  });

  it('opens a Unicode title with the parsed ID in single-file mode', async () => {
    const v = vault();
    const dest = 'Storyboard/靈感 收集.storyboard.md';
    v.rename('beta', dest);
    const { pane, view } = await openView(v, { filePath: dest, boardId: 'id-beta' });
    expect(pane.querySelectorAll('.sb-hose-nav-overlay').length).toBe(0);
    expect(view.getDisplayText()).toBe('靈感 收集');
    expect(view.getCurrentFilePath()).toBe(dest);
    expect(view.getState().boardId).toBe('id-beta');
  });

  it('an exact board ID outranks an earlier board’s matching slug', async () => {
    const v = vault([board('id-beta'), board('beta')]);
    const { pane } = await openView(v, { boardId: 'id-beta' });
    expect(active(pane)).toBe('beta');
  });

  it('opens the visible board in its own split via the toggle command without a Markdown header action', async () => {
    const f = await pluginFixture();
    const { pane, view, leaf, expectNoMarkdownHeaderAction } = await openView(f.v, { boardId: 'id-alpha' });
    const openFile = vi.fn();
    Object.assign(leaf, { view, openFile, getViewState: () => ({ pinned: false }) });
    Object.assign(f.workspace, { activeLeaf: leaf });
    expectNoMarkdownHeaderAction();
    await click(tab(pane, 'beta'));
    expect(active(pane)).toBe('beta');
    expectNoMarkdownHeaderAction();
    f.command('toggle-storyboard-markdown-view');
    await settle();
    expect(openFile.mock.calls).toEqual([[f.file('beta'), { active: true }]]);
    expect(f.first.openFile).not.toHaveBeenCalled();
    expect(f.first.setViewState).not.toHaveBeenCalled();
  });

  it('keeps the Markdown menu action and serialized leaf state on the visible board after switching tabs', async () => {
    const v = vault();
    const { pane, view } = await openView(v, { boardId: 'id-alpha' });
    await click(tab(pane, 'beta'));
    expect(active(pane)).toBe('beta');
    await openAsMarkdownFromMenu(pane);
    expect(v.host.onOpenAsMarkdown).toHaveBeenCalledWith(pathFor('beta'));
    expect({ togglePath: view.getCurrentFilePath(), state: view.getState() }).toMatchObject({
      togglePath: pathFor('beta'), state: { file: pathFor('beta'), filePath: pathFor('beta'), boardId: 'id-beta' },
    });
  });

  it('never displays an unrelated writable board under the requested conflicted file’s title', async () => {
    const v = vault();
    const filePath = pathFor('beta');
    v.files.set(filePath, '<<<<<<< HEAD\nbroken\n=======\nother\n>>>>>>> sync\n');
    const { pane } = await openView(v, { filePath });
    expect(pane.one('.sb-toast-error').text).toContain(filePath);
    expect(pane.querySelectorAll('.sb-board-del-btn').length).toBe(0);
  });

  it('does not erase another pane’s committed text when a stale pane changes another card verdict', async () => {
    const v = vault();
    const a = await openView(v);
    const b = await openView(v);
    await cuts(a.pane);
    await input(a.pane.one('.sb-cutout-input'), 'Committed in A');
    await advance(500);
    expect(v.saved('alpha').judgmentNotes[0].text).toBe('Committed in A');
    await drawer(b.pane, 'repo');
    await click(b.pane.one('.sb-modal-plunger'));
    expect(v.saved('alpha').judgmentNotes[0].text).toBe('Committed in A');
  });

  it('hides web-only public/draft controls and badges in Obsidian mode', async () => {
    const v = vault([
      { ...board('alpha'), published: true },
      { ...board('beta'), published: false },
    ]);
    const { pane } = await openView(v);
    expect(pane.querySelectorAll('.sb-draft-tag').length).toBe(0);
    await click(pane.one('[data-active-board-more]'));
    expect(pane.querySelectorAll('[aria-label="Move to Draft"]').length).toBe(0);
    expect(pane.querySelectorAll('[aria-label="Mark Public"]').length).toBe(0);
    expect(pane.querySelectorAll('[aria-label="Open as Markdown"]').length).toBe(1);
    await click(pane.one('.add-tab'));
    expect(pane.one('.sb-new-board-pop').one('button').text.trim()).toBe('Create board');
  });

  it('does not revive an older snapshot when another pane saved before delete and undo', async () => {
    const v = vault();
    const a = await openView(v);
    const b = await openView(v);
    await cuts(a.pane);
    await input(a.pane.one('.sb-cutout-input'), 'Latest on disk');
    await advance(500);
    await a.close();
    expect(v.saved('alpha').judgmentNotes[0].text).toBe('Latest on disk');
    await deleteBoard(b.pane);
    if (!v.files.has(pathFor('alpha'))) await undo(b.pane);
    expect(v.saved('alpha').judgmentNotes[0].text).toBe('Latest on disk');
  });

  it('preserves custom YAML metadata authored in Markdown across a normal note save', async () => {
    const v = vault();
    const p = pathFor('alpha');
    v.files.set(p, v.read(p).replace('---\n', '---\nproject: studio\n'));
    const { pane } = await mount(v);
    await cuts(pane);
    await input(pane.one('.sb-cutout-input'), 'Updated');
    await advance(500);
    expect(v.saved('alpha').judgmentNotes[0].text).toBe('Updated');
    expect(v.read(p).split('---')[1]).toContain('project: studio');
  });

  it('does not create duplicate IDs in two panes with independent vault indexes', async () => {
    const v = vault();
    const first = createObsidianVaultAdapter(v.host);
    const second = createObsidianVaultAdapter(v.host);
    await Promise.all([first.loadWorkspace(), second.loadWorkspace()]);
    const draft = { slug: 'shared', title: 'Shared', published: false };
    await first.createBoard(draft);
    await Promise.allSettled([second.createBoard(draft)]);
    const reload = await first.loadWorkspace();
    expect(reload.boards.filter(b => b.slug === 'shared')).toHaveLength(1);
    expect(first.getCorruptBoards()).toEqual([]);
  });
});

// Drive onload's actual workspace subscriptions. file-open returns void, so
// drain the resulting promise jobs before inspecting leaf transitions.
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

async function pluginFixture(v = vault()) {
  const { Plugin } = shell ??= loadShell();
  const plugin = new Plugin({} as never, {} as never);
  const commands = vi.spyOn(plugin, 'addCommand');
  const ribbon = vi.spyOn(plugin, 'addRibbonIcon');
  const files = new Map([...v.files.keys()].map(path => [path, shellFile(path)]));
  const file = (slug: string) => files.get(pathFor(slug))!;
  const events = new Map<string, (...args: unknown[]) => void>();
  const emit = (name: string, ...args: unknown[]) => events.get(name)?.(...args);
  const leaves = new Set<ReturnType<typeof leafFor>>();
  function leafFor(slug: string) {
    const containerEl = new ElementHost('section');
    const view = Object.assign(new obsidian.MarkdownView(), {
      containerEl, file: file(slug),
      addAction: vi.fn((_icon: string, _title: string, callback: () => void) =>
        Object.assign(containerEl.appendChild(new ElementHost('button')), { callback })),
    });
    const leaf = {
      view, pinned: false,
      getViewState() { return { pinned: this.pinned, type: 'markdown', state: { file: view.file?.path } }; },
      setViewState: vi.fn(async (_state: { type: string; active: boolean; state: { file: string; boardId?: string } }) => {}),
      openFile: vi.fn(async (f: typeof view.file): Promise<void> => {
        view.file = f;
        workspace.activeLeaf = leaf;
        emit('file-open', f);
      }),
    };
    Object.assign(view, { leaf });
    leaves.add(leaf);
    return leaf;
  }
  function deferLeaf(leaf: ReturnType<typeof leafFor>, state: ViewState = leaf.getViewState()) {
    return Object.assign(leaf, { isDeferred: true, view: {}, getViewState: () => state });
  }
  const first = leafFor('alpha');
  const newTabs: ReturnType<typeof leafFor>[] = [];
  const storyboards: { view: unknown; getViewState?(): unknown }[] = [];
  const explorer = { view: { revealInFolder: vi.fn() } };
  const workspace = {
    activeLeaf: first,
    on: (name: string, handler: (...args: unknown[]) => void) => events.set(name, handler),
    onLayoutReady: (callback: () => void) => events.set('layout-ready', callback),
    getActiveViewOfType: (type: typeof obsidian.MarkdownView) =>
      workspace.activeLeaf.view instanceof type ? workspace.activeLeaf.view : null,
    getActiveFile: vi.fn((): ReturnType<typeof shellFile> | null => workspace.activeLeaf.view.file ?? null),
    getMostRecentLeaf: () => workspace.activeLeaf,
    iterateAllLeaves: (visit: (leaf: unknown) => void) => [...leaves, ...storyboards].forEach(visit),
    getLeaf: vi.fn((mode: false | 'tab'): typeof first => {
      if (mode === false) return workspace.activeLeaf;
      const tab = leafFor('');
      newTabs.push(tab);
      return tab;
    }),
    getLeavesOfType: vi.fn((type: string) => type === shell.VIEW_TYPE_STORYBOARD ? storyboards :
      type === 'file-explorer' ? [explorer] : type === 'markdown' ? [...leaves] : []),
    revealLeaf: vi.fn(async (_leaf: unknown) => {}),
    setActiveLeaf: vi.fn(),
  };
  const cachedRead = vi.fn(async (f: VaultFileLike) => v.read(f.path));
  const folders = new Set(['/', ...[...files.values()].map(f => f.parent.path)]);
  const create = vi.fn(async (p: string, raw: string) => {
    const created = shellFile(p);
    if (!folders.has(created.parent.path)) throw new Error('Missing parent ' + created.parent.path);
    if (files.has(p)) throw new Error('File already exists');
    await v.host.createFile(p, raw);
    files.set(p, created);
    return created;
  });
  const renames = new Set<(file: VaultFileLike, oldPath: string) => void>();
  function rename(from: string, to: string) {
    const target = files.get(from) ?? Object.assign(new obsidian.TFolder(), { path: to });
    for (const [p, f] of [...files]) {
      if (p !== from && !p.startsWith(from + '/')) continue;
      const next = to + p.slice(from.length);
      files.delete(p);
      files.set(next, Object.assign(f, shellFile(next)));
      v.files.set(next, v.read(p));
      v.files.delete(p);
    }
    for (const listener of renames) listener(target, from);
  }
  const app = {
    workspace,
    metadataCache: { getFileCache: () => null },
    vault: {
      on: (_event: 'rename', handler: (file: VaultFileLike, oldPath: string) => void) => renames.add(handler),
      configDir: '.obsidian', adapter: { getResourcePath: resource, exists: vi.fn(v.host.exists) },
      getAbstractFileByPath: (p: string) => files.get(p) ?? (folders.has(p) ? new obsidian.TFolder() : null),
      getMarkdownFiles: vi.fn(() => [...files.values()]),
      create, cachedRead, read: v.host.readFile, process: v.host.processFile,
      createFolder: vi.fn(async (p: string) => { folders.add(p); }),
      createBinary: v.host.createBinary,
    },
  };
  Object.assign(plugin, { app });
  obsidian.requestUrl.mockReset();
  notices.mockClear();
  await plugin.onload();
  cleanups.add(() => plugin.onunload());
  const host = (plugin as unknown as { createVaultHost(): ObsidianVaultHost }).createVaultHost();
  const clickRibbon = () => ribbon.mock.calls[0][2]({} as MouseEvent);
  const command = (id: string) => commands.mock.calls.find(([cmd]) => cmd.id === id)![0].callback!();
  function menuFor(target: Pick<VaultFileLike, 'path'>) {
    const actions = new Map<string, () => void>();
    emit('file-menu', {
      addItem(build: (item: MenuItem) => void) {
        let title = '';
        const item = {
          setTitle(text: string) { title = text; return this; },
          setIcon() { return this; },
          onClick(callback: () => void) { actions.set(title, callback); return this; },
        };
        build(item as unknown as MenuItem);
      },
    }, target);
    return actions;
  }
  return { plugin, workspace, first, leafFor, deferLeaf, file, host, emit, cachedRead, v, files, newTabs, storyboards,
    explorer, clickRibbon, command, menuFor, rename, vault: app.vault };
}

describe('Round 25 • Ribbon, Explorer and commands', () => {
  const timestamp = 'Storyboard 2026-01-02 03.04.05';
  const name = timestamp + '.storyboard.md';
  const numbered = timestamp + ' 2.storyboard.md';
  beforeEach(() => { vi.setSystemTime(new Date(2026, 0, 2, 3, 4, 5, 123)); });

  it('creates one timestamped draft in boardsFolder, mounts only that file and reveals its TFile', async () => {
    const f = await pluginFixture();
    f.plugin.settings.boardsFolder = '工作室 🎬/草稿';
    const p = f.plugin.settings.boardsFolder + '/' + name;
    const before = [...f.v.files];
    f.clickRibbon();
    await settle();
    expect(notices).not.toHaveBeenCalled();
    expect(f.vault.createFolder.mock.calls).toEqual([['工作室 🎬'], ['工作室 🎬/草稿']]);
    expect(f.vault.create.mock.calls).toEqual([[p, expect.any(String)]]);
    expect([...f.v.files]).toEqual([...before, [p, f.v.read(p)]]);
    const { board } = parse(f.v.read(p));
    expect(board).toMatchObject({ title: timestamp, published: false, items: [], updatedAt: new Date().toISOString() });
    expect(f.newTabs).toHaveLength(1);
    const tab = f.newTabs[0];
    expect(tab.setViewState.mock.calls).toEqual([[{
      type: shell.VIEW_TYPE_STORYBOARD, active: true, state: { file: p, filePath: p, boardId: board.id },
    }]]);
    expect(f.workspace.revealLeaf).toHaveBeenCalledWith(tab);
    expect(f.explorer.view.revealInFolder.mock.calls).toEqual([[f.files.get(p)]]);
    expect(f.vault.getMarkdownFiles).not.toHaveBeenCalled();
    const { pane } = await openView(f.v, tab.setViewState.mock.calls[0][0].state);
    pane.one('.is-single-file');
    pane.one('.sb-canvas-stage');
    expect(f.v.host.readFile.mock.calls.map(([file]) => file.path)).toEqual([p]);
  });

  it.each([0, 2])('serializes same-second Ribbon clicks when the first write takes %i seconds', async seconds => {
    const f = await pluginFixture();
    const gate = deferred();
    const create = f.vault.create.getMockImplementation()!;
    f.vault.create.mockImplementationOnce(async (p, raw) => { await gate.promise; return create(p, raw); });
    f.clickRibbon();
    f.clickRibbon();
    await settle();
    const pending = f.vault.create.mock.calls.length;
    vi.setSystemTime(new Date(Date.now() + seconds * 1000));
    gate.resolve();
    await settle();
    const paths = ['Storyboard/' + name, 'Storyboard/' + numbered];
    expect(pending).toBe(1);
    expect(notices).not.toHaveBeenCalled();
    expect(f.vault.create.mock.calls.map(([p]) => p)).toEqual(paths);
    expect(paths.map(p => parse(f.v.read(p)).board.title)).toEqual([timestamp, timestamp + ' 2']);
    expect(f.newTabs.map(tab => tab.setViewState.mock.calls[0][0].state.file)).toEqual(paths);
    expect(f.explorer.view.revealInFolder.mock.calls).toEqual(paths.map(p => [f.files.get(p)]));
  });

  it.each([0, 0.125])('assigns valid distinct IDs even if the clock and random value %s repeat', async random => {
    const f = await pluginFixture();
    vi.spyOn(Math, 'random').mockReturnValue(random);
    f.clickRibbon();
    f.command('create-new-storyboard');
    await settle();
    expect(notices).not.toHaveBeenCalled();
    const boards = [name, numbered].map(file => parse(f.v.read('Storyboard/' + file)).board);
    expect(boards[0].id).not.toBe(boards[1].id);
    expect(boards[0].slug).not.toBe(boards[1].slug);
  });

  it('protects a file created by sync between the existence check and Vault.create', async () => {
    const f = await pluginFixture();
    const base = 'Storyboard/' + name;
    const next = 'Storyboard/' + numbered;
    f.vault.adapter.exists.mockImplementationOnce(async p => {
      expect(p).toBe(base);
      f.files.set(p, shellFile(p));
      f.v.files.set(p, 'External draft');
      return false;
    });
    f.clickRibbon();
    await settle();
    expect(f.v.read(base)).toBe('External draft');
    expect(notices).not.toHaveBeenCalled();
    expect(f.newTabs).toHaveLength(1);
    expect(f.newTabs[0].setViewState.mock.calls[0][0].state.file).toBe(next);
    expect(parse(f.v.read(next)).board.title).toBe(timestamp + ' 2');
  });

  it('reports a failed write once and allows the next queued click to succeed', async () => {
    const f = await pluginFixture();
    f.vault.create.mockRejectedValueOnce(new Error('No space'));
    f.clickRibbon();
    f.clickRibbon();
    await settle();
    expect(notices.mock.calls).toEqual([['Could not create storyboard: No space']]);
    expect(f.vault.create).toHaveBeenCalledTimes(2);
    expect(f.newTabs).toHaveLength(1);
    expect(f.explorer.view.revealInFolder.mock.calls).toEqual([[f.files.get('Storyboard/' + name)]]);
  });

  it.each(['../Outside', 'C:\\Notes'])('does not silently write elsewhere for invalid boardsFolder %j', async folder => {
    const f = await pluginFixture();
    f.plugin.settings.boardsFolder = folder;
    f.clickRibbon();
    await settle();
    expect(f.vault.createFolder).not.toHaveBeenCalled();
    expect(f.vault.create).not.toHaveBeenCalled();
    expect(f.newTabs).toHaveLength(0);
    expect(notices).toHaveBeenCalledWith(expect.stringMatching(/invalid.*folder/i));
  });

  it('does not reveal a newly created file after the plugin unloads during cachedRead', async () => {
    const f = await pluginFixture();
    const gate = deferred();
    f.cachedRead.mockImplementationOnce(async file => { await gate.promise; return f.v.read(file.path); });
    f.clickRibbon();
    await settle();
    expect(f.cachedRead).toHaveBeenCalledOnce();
    f.plugin.onunload();
    gate.resolve();
    await settle();
    expect(f.newTabs).toHaveLength(0);
    expect(f.explorer.view.revealInFolder).not.toHaveBeenCalled();
    expect(notices).not.toHaveBeenCalled();
  });

  it('does not report a failed creation if only File Explorer reveal failed', async () => {
    const f = await pluginFixture();
    f.explorer.view.revealInFolder.mockImplementationOnce(() => { throw new Error('Explorer detached'); });
    f.clickRibbon();
    await settle();
    expect(f.vault.create).toHaveBeenCalledOnce();
    expect(f.newTabs[0].setViewState.mock.calls[0][0].state.file).toBe('Storyboard/' + name);
    expect(notices).not.toHaveBeenCalledWith(expect.stringContaining('Could not create'));
  });

  it('loads a deferred File Explorer before revealing the created TFile', async () => {
    const f = await pluginFixture();
    const explorer = {
      view: {} as unknown, isDeferred: true,
      loadIfDeferred: vi.fn(async () => { explorer.view = f.explorer.view; explorer.isDeferred = false; }),
    };
    f.workspace.getLeavesOfType.mockImplementation(type => type === 'file-explorer' ? [explorer] : []);
    f.clickRibbon();
    await settle();
    expect(explorer.loadIfDeferred).toHaveBeenCalledOnce();
    expect(f.explorer.view.revealInFolder.mock.calls).toEqual([[f.files.get('Storyboard/' + name)]]);
    expect(f.newTabs).toHaveLength(1);
  });

  it.each(['/', 'Marxism/Act 0'])('creates directly inside the right-clicked folder %s', async folder => {
    const f = await pluginFixture();
    const menu = f.menuFor(Object.assign(new obsidian.TFolder(), { path: folder }));
    expect([...menu.keys()]).toEqual(['New Storyboard']);
    menu.get('New Storyboard')!();
    await settle();
    const p = folder === '/' ? name : folder + '/' + name;
    expect(f.vault.create.mock.calls).toEqual([[p, expect.any(String)]]);
    expect(f.newTabs[0].setViewState.mock.calls[0][0].state.file).toBe(p);
    expect(f.explorer.view.revealInFolder).toHaveBeenCalledWith(f.files.get(p));
    if (folder === '/') expect(f.vault.createFolder).not.toHaveBeenCalled();
  });

  it('offers both explicit views for a storyboard, neither for an ordinary Markdown note', async () => {
    const f = await pluginFixture();
    expect(f.menuFor(shellFile('Daily.md')).size).toBe(0);
    const file = f.file('beta');
    const menu = f.menuFor(file);
    expect([...menu.keys()].sort()).toEqual(['Open as Markdown', 'Open as Storyboard']);
    menu.get('Open as Markdown')!();
    await settle();
    expect(f.first.openFile).toHaveBeenCalledWith(file, { active: true });
    expect(f.first.setViewState).not.toHaveBeenCalled();
    menu.get('Open as Storyboard')!();
    await settle();
    expect(f.newTabs[0].setViewState.mock.calls[0][0].state).toEqual({
      file: file.path, filePath: file.path, boardId: 'id-beta',
    });
  });

  it.each([
    ['At root.md', ''], ['Marxism/Act 0/📝.md', 'Marxism/Act 0/'], [null, 'Storyboard/'],
  ])('uses the active parent or configured fallback for current-folder creation with %j', async (p, prefix) => {
    const f = await pluginFixture();
    f.workspace.getActiveFile.mockReturnValue(p ? shellFile(p) : null);
    f.command('create-new-storyboard-in-current-folder');
    await settle();
    expect(f.vault.create.mock.calls).toEqual([[prefix + name, expect.any(String)]]);
  });

  it('opens the most recently modified storyboard anywhere, ignoring a newer ordinary note', async () => {
    const v = vault();
    const p = '剪接 🎞️/鏡頭 2.STORYBOARD.md';
    v.rename('beta', p);
    v.files.set('Daily.md', 'Today');
    const f = await pluginFixture(v);
    f.files.get(p)!.stat.mtime = 20;
    f.files.get('Daily.md')!.stat.mtime = 30;
    f.command('open-storyboard-workspace');
    await settle();
    expect(f.newTabs[0].setViewState.mock.calls[0][0].state).toEqual({ file: p, filePath: p, boardId: 'id-beta' });
    expect(f.vault.create).not.toHaveBeenCalled();
  });

  it('focuses an existing workspace without scanning the Vault or creating files', async () => {
    const f = await pluginFixture();
    const existing = await openView(f.v, { file: pathFor('beta') });
    f.storyboards.push(existing);
    f.command('open-storyboard-workspace');
    await settle();
    expect(f.workspace.revealLeaf).toHaveBeenCalledWith(existing);
    expect(f.workspace.setActiveLeaf).toHaveBeenCalledWith(existing, { focus: true });
    expect(f.vault.getMarkdownFiles).not.toHaveBeenCalled();
    expect(f.vault.create).not.toHaveBeenCalled();
  });

  it('opens the newest damaged file in recovery without creating a substitute', async () => {
    const f = await pluginFixture();
    const file = f.file('beta');
    file.stat.mtime = 10;
    f.v.files.set(file.path, 'Broken board');
    f.command('open-storyboard-workspace');
    await settle();
    const state = f.newTabs[0].setViewState.mock.calls[0][0].state;
    expect(state).toEqual({ file: file.path, filePath: file.path });
    const { pane } = await openView(f.v, state);
    expect(pane.one('h1').text).toBe('Read-only recovery mode');
    expect(f.vault.create).not.toHaveBeenCalled();
    expect(f.v.read(file.path)).toBe('Broken board');
  });

  it.each([1, 2])('creates only one first board for %i concurrent open-workspace requests', async count => {
    const f = await pluginFixture(vault([]));
    for (let i = 0; i < count; i++) f.command('open-storyboard-workspace');
    await settle();
    expect([...f.v.files.keys()]).toEqual(['Storyboard/' + name]);
    expect(f.newTabs).toHaveLength(1);
  });
});

describe('Round 25 • duplicate tabs, pinned leaves and Markdown overrides', () => {
  it('reveals and focuses the matching StoryboardView among splits without reopening it', async () => {
    const f = await pluginFixture();
    const other = await openView(f.v, { file: pathFor('alpha') });
    const existing = await openView(f.v, { file: pathFor('beta') });
    f.storyboards.push(other, existing);
    f.menuFor(f.file('beta')).get('Open as Storyboard')!();
    await settle();
    expect(f.workspace.revealLeaf.mock.calls).toEqual([[existing]]);
    expect(f.workspace.setActiveLeaf.mock.calls).toEqual([[existing, { focus: true }]]);
    expect(f.workspace.getLeaf).not.toHaveBeenCalled();
    expect(f.cachedRead).not.toHaveBeenCalled();
    expect(other.view.getCurrentFilePath()).toBe(pathFor('alpha'));
  });

  it('reuses a deferred background tab by its serialized native file state', async () => {
    const f = await pluginFixture();
    const file = f.file('beta');
    const deferredLeaf = {
      isDeferred: true, view: {},
      getViewState: () => ({ type: shell.VIEW_TYPE_STORYBOARD, state: { file: file.path } }),
    };
    f.storyboards.push(deferredLeaf);
    await f.plugin.openWorkspaceLeaf(file.path);
    expect(f.workspace.revealLeaf).toHaveBeenCalledWith(deferredLeaf);
    expect(f.workspace.setActiveLeaf).toHaveBeenCalledWith(deferredLeaf, { focus: true });
    expect(f.newTabs).toHaveLength(0);
  });

  it('focuses the already open canvas from the Markdown header without converting the other split', async () => {
    const f = await pluginFixture();
    const existing = await openView(f.v, { file: pathFor('alpha') });
    f.storyboards.push(existing);
    f.host.onOpenAsMarkdown!(pathFor('alpha'));
    await settle();
    f.first.view.addAction.mock.results[0].value.callback();
    await settle();
    expect(f.workspace.setActiveLeaf).toHaveBeenCalledWith(existing, { focus: true });
    f.emit('file-open', f.first.view.file);
    await settle();
    expect(f.first.setViewState).not.toHaveBeenCalled();
  });

  it('coalesces simultaneous opens of one file without suppressing an independent file', async () => {
    const f = await pluginFixture();
    const gate = deferred();
    f.cachedRead.mockImplementationOnce(async file => { await gate.promise; return f.v.read(file.path); });
    const requests = ['alpha', 'alpha', 'beta'].map(slug => f.plugin.openWorkspaceLeaf(pathFor(slug)));
    await settle();
    gate.resolve();
    await Promise.all(requests);
    expect(f.newTabs.map(tab => tab.setViewState.mock.calls[0][0].state.file).sort()).toEqual([
      pathFor('alpha'), pathFor('beta'),
    ]);
  });

  it('finds a matching split opened by Obsidian while an explicit cachedRead is pending', async () => {
    const f = await pluginFixture();
    const gate = deferred();
    f.cachedRead.mockImplementationOnce(async file => { await gate.promise; return f.v.read(file.path); });
    const opening = f.plugin.openWorkspaceLeaf(pathFor('alpha'));
    await settle();
    const existing = await openView(f.v, { file: pathFor('alpha') });
    f.storyboards.push(existing);
    gate.resolve();
    await opening;
    expect(f.newTabs).toHaveLength(0);
    expect(f.workspace.setActiveLeaf).toHaveBeenCalledWith(existing, { focus: true });
  });

  it('does not replace an unrelated open canvas when the requested file no longer exists', async () => {
    const f = await pluginFixture();
    const existing = { ...await openView(f.v, { file: pathFor('alpha') }), setViewState: vi.fn() };
    f.storyboards.push(existing);
    await f.plugin.openWorkspaceLeaf('Removed.storyboard.md');
    expect(existing.setViewState).not.toHaveBeenCalled();
    expect(notices).toHaveBeenCalledWith(expect.stringContaining('Removed.storyboard.md'));
  });

  it.each(['Explorer', 'header', 'another navigable split'])(
    'opens Markdown from %s in a new tab when pinned, overriding only the new leaf', async source => {
      const f = await pluginFixture();
      const target = f.file('alpha');
      f.first.pinned = true;
      const other = f.leafFor('beta');
      if (source === 'another navigable split') {
        // getLeaf(false) can skip the pinned active leaf and return a different split.
        const getLeaf = f.workspace.getLeaf.getMockImplementation()!;
        f.workspace.getLeaf.mockImplementation(mode => mode === false ? other : getLeaf(mode));
      }
      if (source === 'header') f.host.onOpenLeafAsMarkdown!(target.path, f.first);
      else f.menuFor(target).get('Open as Markdown')!();
      await settle();
      expect(f.first.openFile).not.toHaveBeenCalled();
      expect(other.openFile).not.toHaveBeenCalled();
      expect(f.newTabs).toHaveLength(1);
      const tab = f.newTabs[0];
      expect(tab.openFile).toHaveBeenCalledWith(target, { active: true });
      expect(f.workspace.activeLeaf).toBe(tab);
      f.emit('file-open', target);
      await settle();
      expect(tab.setViewState).not.toHaveBeenCalled();
      expect(f.cachedRead).not.toHaveBeenCalled();
      f.workspace.activeLeaf = f.first;
      f.emit('file-open', target);
      await settle();
      expect(f.first.setViewState).toHaveBeenCalledOnce();
    },
  );

  it('targets the requested unpinned split even when another leaf has focus', async () => {
    const f = await pluginFixture();
    const split = f.leafFor('beta');
    f.host.onOpenLeafAsMarkdown!(pathFor('beta'), split);
    await settle();
    expect(split.openFile).toHaveBeenCalledWith(f.file('beta'), { active: true });
    expect(split.setViewState).not.toHaveBeenCalled();
    expect(f.first.openFile).not.toHaveBeenCalled();
    expect(f.newTabs).toHaveLength(0);
  });

  it('respects the most recent pinned editor when the File Explorer owns focus', async () => {
    const f = await pluginFixture();
    f.first.pinned = true;
    const other = f.leafFor('beta');
    Object.assign(f.workspace, { activeLeaf: f.explorer, getMostRecentLeaf: () => f.first });
    const getLeaf = f.workspace.getLeaf.getMockImplementation()!;
    f.workspace.getLeaf.mockImplementation(mode => mode === false ? other : getLeaf(mode));
    f.menuFor(f.file('alpha')).get('Open as Markdown')!();
    await settle();
    expect(other.openFile).not.toHaveBeenCalled();
    expect(f.newTabs).toHaveLength(1);
    expect(f.newTabs[0].setViewState).not.toHaveBeenCalled();
  });

  it('retries a failed explicit open without leaving a duplicate or a stuck pending request', async () => {
    const f = await pluginFixture();
    f.cachedRead.mockRejectedValueOnce(new Error('Offline'));
    const open = f.menuFor(f.file('alpha')).get('Open as Storyboard')!;
    open();
    await settle();
    expect(notices).toHaveBeenCalledWith(expect.stringContaining('Offline'));
    expect(f.newTabs).toHaveLength(0);
    open();
    await settle();
    expect(f.newTabs).toHaveLength(1);
    expect(f.newTabs[0].setViewState.mock.calls[0][0].state.file).toBe(pathFor('alpha'));
  });

  it.each(['file', 'parent folder'])('preserves an inactive Markdown override through a %s rename', async kind => {
    const f = await pluginFixture();
    const file = f.file('alpha');
    f.host.onOpenAsMarkdown!(file.path);
    await settle();
    const other = f.leafFor('alpha');
    f.workspace.activeLeaf = other;
    f.rename('Story', 'Unrelated');
    if (kind === 'file') f.rename(file.path, 'Storyboard/剪片 ✨.storyboard.md');
    else f.rename('Storyboard', '搬遷 🚒/Part 1');
    expect(file.path).toBe(kind === 'file' ? 'Storyboard/剪片 ✨.storyboard.md' : '搬遷 🚒/Part 1/alpha.storyboard.md');
    f.workspace.activeLeaf = f.first;
    f.emit('file-open', file);
    await settle();
    expect(f.first.setViewState).not.toHaveBeenCalled();
    expect(f.cachedRead).not.toHaveBeenCalled();
    f.workspace.activeLeaf = other;
    f.emit('file-open', file);
    await settle();
    expect(other.setViewState.mock.calls[0][0].state.file).toBe(file.path);
  });

  it('does not steal focus back when a background Markdown interception finishes', async () => {
    const f = await pluginFixture();
    const gate = deferred();
    f.cachedRead.mockImplementationOnce(async file => { await gate.promise; return f.v.read(file.path); });
    f.emit('file-open', f.file('alpha'));
    await settle();
    f.workspace.activeLeaf = f.leafFor('beta');
    gate.resolve();
    await settle();
    expect(f.first.setViewState.mock.calls.some(([state]) => state.active)).toBe(false);
  });

  it.each(['header', 'command'])('never converts a different note after a delayed %s toggle', async source => {
    const f = await pluginFixture();
    const gate = deferred();
    f.cachedRead.mockImplementationOnce(async file => { await gate.promise; return f.v.read(file.path); });
    f.emit('active-leaf-change', f.first);
    if (source === 'header') f.first.view.addAction.mock.results[0].value.callback();
    else f.command('toggle-storyboard-markdown-view');
    await settle();
    expect(f.cachedRead).toHaveBeenCalledOnce();
    f.first.view.file = shellFile('Today.md');
    f.v.files.set('Today.md', 'Ordinary note');
    f.emit('file-open', f.first.view.file);
    gate.resolve();
    await settle();
    expect(f.first.setViewState).not.toHaveBeenCalled();
  });

  it('checks the original file again after asynchronous command detection', async () => {
    const f = await pluginFixture();
    f.command('toggle-storyboard-markdown-view');
    f.first.view.file = shellFile('Today.md');
    f.v.files.set('Today.md', 'Ordinary note');
    await settle();
    expect(f.first.setViewState).not.toHaveBeenCalled();
  });

  it('clears a failed Markdown override so the next file-open still auto-detects', async () => {
    const f = await pluginFixture();
    f.first.openFile.mockRejectedValueOnce(new Error('Tab detached'));
    f.menuFor(f.file('alpha')).get('Open as Markdown')!();
    await settle();
    f.emit('file-open', f.file('alpha'));
    await settle();
    expect(f.first.setViewState).toHaveBeenCalledOnce();
    expect(notices).toHaveBeenCalledWith(expect.stringContaining('Tab detached'));
  });

  it('leaves Markdown intact after a failed auto-open read and allows retry', async () => {
    const f = await pluginFixture();
    f.cachedRead.mockRejectedValueOnce(new Error('Sync interrupted'));
    f.emit('file-open', f.file('alpha'));
    await settle();
    expect(f.first.setViewState).not.toHaveBeenCalled();
    f.emit('file-open', f.file('alpha'));
    await settle();
    expect(f.first.setViewState).toHaveBeenCalledOnce();
    expect(notices).toHaveBeenCalledWith(expect.stringContaining('Sync interrupted'));
  });

  it('releases a pending interception after rename so the old path can be reused', async () => {
    const f = await pluginFixture();
    const original = f.file('alpha');
    const oldPath = original.path;
    const gate = deferred();
    f.cachedRead.mockImplementationOnce(async file => { await gate.promise; return f.v.read(file.path); });
    f.emit('file-open', original);
    await settle();
    f.rename(oldPath, 'New.storyboard.md');
    gate.resolve();
    await settle();
    f.first.setViewState.mockClear();
    f.v.files.set(oldPath, serializeBoardToMarkdown(board('replacement')));
    f.first.view.file = shellFile(oldPath);
    f.emit('file-open', f.first.view.file);
    await settle();
    expect(f.first.setViewState.mock.calls.map(([s]) => s.state.boardId)).toEqual(['id-replacement']);
  });
});

describe('Obsidian main • native WorkspaceLeaf navigation', () => {
  const prototype = obsidian.WorkspaceLeaf.prototype;
  const alpha = { type: 'markdown', state: { file: pathFor('alpha') } };

  async function navigation(v = vault()) {
    const original = vi.spyOn(prototype, 'setViewState');
    const f = await pluginFixture(v);
    const leaf = Object.assign(new obsidian.WorkspaceLeaf(), { app: f.plugin.app });
    return { ...f, original, leaf };
  }

  it('routes a background tab synchronously, preserving the receiver, flags, extra arguments and return value', async () => {
    const f = await navigation();
    const file = pathFor('alpha');
    const request = Object.freeze({
      type: 'markdown', active: false, pinned: true, group: f.plugin.app.workspace.activeLeaf!,
      state: Object.freeze({ file: '  /' + file + '  ', mode: 'source', source: true, backlinks: true }),
    });
    const position = { line: 7 };
    const result = f.leaf.setViewState(request, position, 'extra');
    expect(f.original).toHaveBeenCalledOnce();
    expect(f.original.mock.contexts[0]).toBe(f.leaf);
    expect(f.original.mock.calls[0]).toEqual([{
      ...request, type: shell.VIEW_TYPE_STORYBOARD, state: { file, filePath: file },
    }, position, 'extra']);
    expect(f.original.mock.calls[0][0]).not.toBe(request);
    expect(result).toBe(f.original.mock.results[0].value);
    expect(f.cachedRead).not.toHaveBeenCalled();
    expect(f.vault.read).not.toHaveBeenCalled();
    expect(f.vault.getMarkdownFiles).not.toHaveBeenCalled();
  });

  it('uses cached frontmatter for Back/Forward and passes ordinary notes and invalid states through unchanged', async () => {
    const v = vault();
    const file = 'Notes/Storyboard.md';
    v.files.set(file, v.read(pathFor('alpha')));
    v.files.set('Daily.md', '# Today');
    const f = await navigation(v);
    const cache = vi.spyOn(f.plugin.app.metadataCache, 'getFileCache').mockImplementation(note => ({
      frontmatter: { 'storyboard-plugin': note.path === file ? 'parsed' : 'other' },
    }));
    const history = { type: 'markdown', popstate: true, active: true, state: { file, mode: 'preview' } };
    f.leaf.setViewState(history);
    expect(cache.mock.calls[0][0]).toBe(f.files.get(file));
    expect(f.original).toHaveBeenCalledWith({
      type: shell.VIEW_TYPE_STORYBOARD, popstate: true, active: true, state: { file, filePath: file },
    });
    for (const state of [
      { type: 'markdown', state: { file: 'Daily.md' } },
      { type: 'markdown', state: { file: '   ' } },
      { type: 'markdown', state: { file: 123 } },
      { type: 'markdown' },
      { type: 'custom', state: alpha.state },
    ]) {
      f.leaf.setViewState(state);
      expect(f.original.mock.calls.at(-1)![0]).toBe(state);
    }
    expect(f.cachedRead).not.toHaveBeenCalled();
    expect(f.vault.read).not.toHaveBeenCalled();
  });

  it.each(['vault', 'metadataCache'])('passes Markdown through when %s is unavailable', async service => {
    const v = vault();
    v.files.set('ordinary.md', '# Ordinary');
    const f = await navigation(v);
    Object.assign(f.plugin.app, { [service]: null });
    const request = { type: 'markdown', state: { file: 'ordinary.md', mode: 'source' } };
    await f.leaf.setViewState(request);
    expect(f.original).toHaveBeenCalledOnce();
    expect(f.original.mock.calls[0][0]).toBe(request);
    f.deferLeaf(f.first, request);
    f.emit('layout-ready');
    await settle();
    expect(f.first.setViewState).not.toHaveBeenCalled();
    expect(notices).not.toHaveBeenCalled();
  });

  it('delegates the untouched request to Obsidian once if storyboard detection throws', async () => {
    const f = await navigation();
    const detect = vi.fn(() => { throw new Error('Detection failed'); });
    Object.assign(f.plugin, { storyboardViewState: detect });
    const position = { line: 4 };
    const result = f.leaf.setViewState(alpha, position);
    expect(detect).toHaveBeenCalledOnce();
    expect(f.original).toHaveBeenCalledOnce();
    expect(f.original.mock.contexts[0]).toBe(f.leaf);
    expect(f.original.mock.calls[0][0]).toBe(alpha);
    expect(f.original.mock.calls[0][1]).toBe(position);
    expect(result).toBe(f.original.mock.results[0].value);
  });

  it('normalizes relative paths and backslashes for both routing and Markdown overrides', async () => {
    const f = await navigation();
    const request = { type: 'markdown', state: { file: '  ././Storyboard\\alpha.storyboard.md  ' } };
    await f.leaf.setViewState(request);
    expect(f.original).toHaveBeenCalledWith({
      type: shell.VIEW_TYPE_STORYBOARD, state: { file: alpha.state.file, filePath: alpha.state.file },
    });
    f.host.onOpenLeafAsMarkdown!(alpha.state.file, f.first);
    await settle();
    const navigate = prototype.setViewState.bind(f.first);
    await navigate(request);
    expect(f.original.mock.calls[1][0]).toBe(request);
    for (const file of ['.', './', '.\\.']) {
      await navigate({ type: 'markdown', state: { file } });
    }
    await navigate(alpha);
    expect(f.original.mock.calls.at(-1)![0]).toBe(alpha);
  });

  it('keeps Open as Markdown local to one leaf until it navigates to another storyboard', async () => {
    const f = await navigation();
    f.host.onOpenLeafAsMarkdown!(alpha.state.file, f.first);
    await settle();
    const navigate = prototype.setViewState.bind(f.first);
    navigate(alpha);
    expect(f.original.mock.calls[0][0]).toBe(alpha);
    new obsidian.WorkspaceLeaf().setViewState(alpha);
    expect(f.original.mock.calls[1][0].type).toBe(shell.VIEW_TYPE_STORYBOARD);
    navigate({ type: 'markdown', state: { file: pathFor('beta') } });
    navigate(alpha);
    expect(f.original.mock.calls.slice(2).map(([s]) => [s.type, s.state?.file])).toEqual([
      [shell.VIEW_TYPE_STORYBOARD, pathFor('beta')], [shell.VIEW_TYPE_STORYBOARD, pathFor('alpha')],
    ]);
  });

  it.each([
    { type: 'markdown', state: { file: 'ordinary.md' } },
    { type: 'empty' },
    { type: 'pdf', state: { file: 'reference.pdf' } },
    { type: 'canvas', state: { file: 'ideas.canvas' } },
  ])('expires the Markdown override after navigating away to $type and back', async away => {
    const v = vault();
    v.files.set('ordinary.md', '# Ordinary');
    const f = await navigation(v);
    f.host.onOpenLeafAsMarkdown!(alpha.state.file, f.first);
    await settle();
    const navigate = prototype.setViewState.bind(f.first);
    await navigate(alpha);
    await navigate(away);
    await navigate(alpha);
    expect(f.original.mock.calls[0][0]).toBe(alpha);
    expect(f.original.mock.calls[1][0]).toBe(away);
    expect(f.original.mock.calls[2][0].type).toBe(shell.VIEW_TYPE_STORYBOARD);
  });

  it.each([
    { type: 'empty' },
    { type: 'markdown', state: { file: 'ordinary.md' } },
  ])('keeps the override when layout recovery only inspects a deferred $type tab', async saved => {
    const f = await navigation();
    f.host.onOpenLeafAsMarkdown!(alpha.state.file, f.first);
    await settle();
    f.deferLeaf(f.first, saved);
    f.emit('layout-ready');
    await settle();
    expect(f.first.setViewState).not.toHaveBeenCalled();
    await prototype.setViewState.call(f.first, alpha);
    expect(f.original.mock.calls[0][0]).toBe(alpha);
  });

  it('falls back to the view app when the leaf app is undefined', async () => {
    const f = await navigation();
    const local = f.plugin.app;
    const foreign = {};
    for (const props of [
      { app: undefined },
      { app: undefined, view: { app: local } },
      { app: local, view: { app: foreign } },
    ]) {
      await Object.assign(new obsidian.WorkspaceLeaf(), props).setViewState(alpha);
      expect(f.original.mock.calls.at(-1)![0].type).toBe(shell.VIEW_TYPE_STORYBOARD);
    }
    for (const props of [
      { view: { app: foreign } },
      { app: undefined, view: { app: foreign } },
      { app: foreign, view: { app: local } },
    ]) {
      await Object.assign(new obsidian.WorkspaceLeaf(), props).setViewState(alpha);
      expect(f.original.mock.calls.at(-1)![0]).toBe(alpha);
    }
  });

  it('skips foreign apps and disabled auto-open, then restores the native method on unload', async () => {
    const f = await navigation();
    Object.assign(new obsidian.WorkspaceLeaf(), { app: {} }).setViewState(alpha);
    expect(f.original.mock.calls[0][0]).toBe(alpha);
    f.plugin.settings.autoOpenStoryboardMarkdown = false;
    f.leaf.setViewState(alpha);
    expect(f.original.mock.calls[1][0]).toBe(alpha);
    f.plugin.settings.autoOpenStoryboardMarkdown = true;
    f.leaf.setViewState(alpha);
    expect(f.original.mock.calls[2][0].type).toBe(shell.VIEW_TYPE_STORYBOARD);
    f.plugin.onunload();
    expect(prototype.setViewState).toBe(f.original);
  });

  it('restores the original setViewState after two loads and one unload of the same plugin', async () => {
    const f = await navigation();
    await f.plugin.onload();
    await f.leaf.setViewState(alpha);
    expect(f.original).toHaveBeenCalledOnce();
    expect(f.original.mock.calls[0][0].type).toBe(shell.VIEW_TYPE_STORYBOARD);
    f.plugin.onunload();
    expect(prototype.setViewState).toBe(f.original);
  });

  it('leaves a later plugin in place and makes its captured wrapper transparent on unload', async () => {
    const f = await navigation();
    const wrapped = prototype.setViewState;
    const later = vi.fn(function (this: typeof f.leaf, state: ViewState, ...rest: unknown[]) {
      return wrapped.call(this, state, ...rest);
    });
    prototype.setViewState = later;
    try {
      f.plugin.onunload();
      expect(prototype.setViewState).toBe(later);
      const result = f.leaf.setViewState(alpha, 'position');
      expect(later).toHaveBeenCalledOnce();
      expect(f.original.mock.contexts[0]).toBe(f.leaf);
      expect(f.original.mock.calls[0][0]).toBe(alpha);
      expect(f.original.mock.calls[0][1]).toBe('position');
      expect(result).toBe(f.original.mock.results[0].value);
    } finally {
      f.original.mockRestore();
    }
  });
});

describe('Obsidian main • file-open and layout recovery', () => {
  it('skips layout recovery when the workspace cannot enumerate leaves', async () => {
    const f = await pluginFixture();
    Object.assign(f.workspace, { iterateAllLeaves: undefined });
    expect(() => f.emit('layout-ready')).not.toThrow();
    expect(f.first.setViewState).not.toHaveBeenCalled();
  });

  it('checks the most recent editor even when the explorer owns focus and the tab is missing from the list', async () => {
    const f = await pluginFixture();
    Object.assign(f.workspace, { activeLeaf: f.explorer, getMostRecentLeaf: () => f.first });
    f.workspace.getLeavesOfType.mockReturnValueOnce([]);
    f.emit('file-open', f.file('alpha'));
    await settle();
    expect(f.first.view.addAction).toHaveBeenCalledOnce();
    expect(f.first.setViewState).toHaveBeenCalledWith({
      type: shell.VIEW_TYPE_STORYBOARD, active: false,
      state: { file: pathFor('alpha'), filePath: pathFor('alpha'), boardId: 'id-alpha' },
    });
    expect(f.workspace.activeLeaf).toBe(f.explorer);
  });

  it('handles each matching background split once, skipping deferred tabs and explicit Markdown', async () => {
    const f = await pluginFixture();
    const explicit = f.leafFor('beta');
    f.host.onOpenLeafAsMarkdown!(pathFor('beta'), explicit);
    await settle();
    f.workspace.activeLeaf = f.first;
    const background = f.leafFor('beta');
    const recent = f.leafFor('beta');
    const deferred = Object.assign(f.leafFor('beta'), { isDeferred: true });
    f.workspace.getMostRecentLeaf = () => recent;
    f.emit('file-open', f.file('beta'));
    await settle();
    for (const leaf of [recent, background]) {
      expect(leaf.view.addAction).toHaveBeenCalledOnce();
      expect(leaf.setViewState).toHaveBeenCalledOnce();
      expect(leaf.setViewState).toHaveBeenCalledWith(expect.objectContaining({
        type: shell.VIEW_TYPE_STORYBOARD, active: false,
      }));
    }
    expect(recent.view.addAction.mock.invocationCallOrder[0]).toBeLessThan(background.view.addAction.mock.invocationCallOrder[0]);
    expect(f.cachedRead).toHaveBeenCalledTimes(2);
    expect(f.first.setViewState).not.toHaveBeenCalled();
    expect(explicit.setViewState).not.toHaveBeenCalled();
    expect(deferred.setViewState).not.toHaveBeenCalled();
  });

  it('does not scan or convert a sibling when the matching active tab requested Markdown', async () => {
    const f = await pluginFixture();
    const sibling = f.leafFor('alpha');
    f.host.onOpenAsMarkdown!(pathFor('alpha'));
    await settle();
    expect(f.workspace.getLeavesOfType).not.toHaveBeenCalledWith('markdown');
    expect(f.cachedRead).not.toHaveBeenCalled();
    expect(sibling.view.addAction).not.toHaveBeenCalled();
    expect(sibling.setViewState).not.toHaveBeenCalled();
    expect(f.first.setViewState).not.toHaveBeenCalled();
  });

  it('restores loaded and deferred storyboards without reading unrelated notes or changing focus', async () => {
    const f = await pluginFixture();
    f.first.view.file = shellFile('Daily.md');
    const loaded = f.leafFor('alpha');
    const file = pathFor('beta');
    const saved = Object.freeze({
      type: 'markdown', active: true, pinned: true, popstate: true, state: { file, mode: 'source' },
    });
    const deferred = f.deferLeaf(f.leafFor('beta'), saved);
    const ordinary = f.deferLeaf(f.leafFor(''), { type: 'markdown', state: { file: 'Daily.md' } });
    const other = f.deferLeaf(f.leafFor('beta'), { type: 'custom', state: { file } });
    f.emit('layout-ready');
    await settle();
    expect(loaded.view.addAction).toHaveBeenCalledOnce();
    expect(loaded.setViewState).toHaveBeenCalledWith({
      type: shell.VIEW_TYPE_STORYBOARD, active: false,
      state: { file: pathFor('alpha'), filePath: pathFor('alpha'), boardId: 'id-alpha' },
    });
    expect(deferred.setViewState).toHaveBeenCalledWith({
      ...saved, type: shell.VIEW_TYPE_STORYBOARD, active: false, state: { file, filePath: file },
    });
    expect(f.first.setViewState).not.toHaveBeenCalled();
    expect(ordinary.setViewState).not.toHaveBeenCalled();
    expect(other.setViewState).not.toHaveBeenCalled();
    expect(f.cachedRead.mock.calls).toEqual([[f.file('alpha')]]);
    expect(f.vault.getMarkdownFiles).not.toHaveBeenCalled();
    expect(f.workspace.revealLeaf).not.toHaveBeenCalled();
    expect(f.workspace.setActiveLeaf).not.toHaveBeenCalled();
  });

  it.each(['disabled', 'unloaded', 'overridden'])('leaves loaded and deferred Markdown intact when %s', async reason => {
    const f = await pluginFixture();
    const second = f.leafFor('beta');
    if (reason === 'overridden') {
      f.host.onOpenLeafAsMarkdown!(pathFor('alpha'), f.first);
      f.host.onOpenLeafAsMarkdown!(pathFor('beta'), second);
      await settle();
    } else if (reason === 'unloaded') f.plugin.onunload();
    else f.plugin.settings.autoOpenStoryboardMarkdown = false;
    f.deferLeaf(second);
    f.emit('layout-ready');
    await settle();
    expect(f.first.setViewState).not.toHaveBeenCalled();
    expect(second.setViewState).not.toHaveBeenCalled();
    expect(f.cachedRead).not.toHaveBeenCalled();
  });

  it('handles a rejected deferred transition without blocking the other tabs', async () => {
    const f = await pluginFixture();
    const failed = f.deferLeaf(f.leafFor('beta'));
    failed.setViewState.mockRejectedValueOnce(new Error('Tab detached'));
    const next = f.deferLeaf(f.leafFor('charlie'));
    f.emit('layout-ready');
    await settle();
    expect(notices).toHaveBeenCalledWith(expect.stringContaining('Tab detached'));
    expect(next.setViewState).toHaveBeenCalledOnce();
  });
});

describe('Obsidian main • Markdown lifecycle', () => {
  it('auto-opens with the parsed board ID and honors the auto-open setting', async () => {
    const { plugin, first, emit, file } = await pluginFixture();
    plugin.settings.autoOpenStoryboardMarkdown = false;
    emit('file-open', file('alpha'));
    await settle();
    expect(first.setViewState).not.toHaveBeenCalled();
    plugin.settings.autoOpenStoryboardMarkdown = true;
    emit('file-open', file('alpha'));
    await settle();
    expect(first.setViewState).toHaveBeenCalledWith({
      type: shell.VIEW_TYPE_STORYBOARD, active: true, state: { file: pathFor('alpha'), filePath: pathFor('alpha'), boardId: 'id-alpha' },
    });
  });

  it('allows a deliberate Markdown open, then the explicit header toggle clears the override', async () => {
    const { host, first, emit, file } = await pluginFixture();
    host.onOpenAsMarkdown!(pathFor('alpha'));
    await settle();
    expect(first.openFile).toHaveBeenCalledTimes(1);
    expect(first.setViewState).not.toHaveBeenCalled();
    emit('active-leaf-change', first);
    emit('active-leaf-change', first);
    expect(first.view.addAction).toHaveBeenCalledTimes(1);
    first.view.addAction.mock.results[0].value.callback();
    await settle();
    expect(first.setViewState).toHaveBeenCalledTimes(1);
    emit('file-open', file('alpha'));
    await settle();
    expect(first.setViewState).toHaveBeenCalledTimes(2);
  });

  it.each(['closed', 'still open'])('auto-opens in a new tab when the explicit Markdown tab is %s', async status => {
    const { workspace, host, first, leafFor, file, emit } = await pluginFixture();
    host.onOpenAsMarkdown!(pathFor('alpha'));
    await settle();
    expect(first.openFile).toHaveBeenCalledTimes(1);
    expect(first.setViewState).not.toHaveBeenCalled();
    if (status === 'closed') {
      emit('active-leaf-change', null);
      emit('file-open', null);
      emit('layout-change', null);
    }
    const reopened = leafFor('alpha');
    workspace.activeLeaf = reopened;
    emit('active-leaf-change', reopened);
    emit('file-open', file('alpha'));
    await settle();
    expect(reopened.setViewState).toHaveBeenCalledWith(expect.objectContaining({
      type: shell.VIEW_TYPE_STORYBOARD, state: { file: pathFor('alpha'), filePath: pathFor('alpha'), boardId: 'id-alpha' },
    }));
  });

  it('never replaces another active Markdown pane if the user changes focus before detection finishes', async () => {
    const { workspace, emit, leafFor, file } = await pluginFixture();
    emit('file-open', file('alpha'));
    const other = leafFor('beta');
    workspace.activeLeaf = other;
    emit('active-leaf-change', other);
    await settle();
    expect(other.setViewState).not.toHaveBeenCalled();
  });

  it('discards a stale cachedRead result after the same leaf navigates to an ordinary note', async () => {
    const { cachedRead, first, emit, file, v } = await pluginFixture();
    const read = deferred();
    cachedRead.mockImplementationOnce(async f => { await read.promise; return v.read(f.path); });
    emit('file-open', file('alpha'));
    await settle();
    expect(cachedRead).toHaveBeenCalledOnce();
    first.view.file = shellFile('Notes/Daily.md');
    v.files.set(first.view.file.path, '# Daily');
    emit('file-open', first.view.file);
    read.resolve();
    await settle();
    expect(first.setViewState).not.toHaveBeenCalled();
  });

  it('does not launch two interceptions for duplicate same-leaf events in the same turn', async () => {
    const { emit, first, file } = await pluginFixture();
    emit('file-open', file('alpha'));
    emit('file-open', file('alpha'));
    await settle();
    expect(first.setViewState).toHaveBeenCalledTimes(1);
  });

  it('does not suppress a second leaf opening the same file while the first leaf is reading', async () => {
    const { cachedRead, workspace, emit, leafFor, file, v } = await pluginFixture();
    const read = deferred();
    cachedRead.mockImplementationOnce(async f => { await read.promise; return v.read(f.path); });
    emit('file-open', file('alpha'));
    await settle();
    const second = leafFor('alpha');
    workspace.activeLeaf = second;
    emit('file-open', file('alpha'));
    await settle();
    read.resolve();
    await settle();
    expect(second.setViewState).toHaveBeenCalledTimes(1);
  });

  it('does not convert a leaf after plugin unload during a pending read', async () => {
    const { plugin, cachedRead, first, emit, file, v } = await pluginFixture();
    const read = deferred();
    cachedRead.mockImplementationOnce(async f => { await read.promise; return v.read(f.path); });
    emit('file-open', file('alpha'));
    await settle();
    expect(cachedRead).toHaveBeenCalledOnce();
    plugin.onunload();
    read.resolve();
    await settle();
    expect(first.setViewState).not.toHaveBeenCalled();
  });

  it('a reused Markdown header opens the current file, never its previous file', async () => {
    const { emit, first, file } = await pluginFixture();
    emit('active-leaf-change', first);
    first.view.file = file('beta');
    emit('active-leaf-change', first);
    first.view.addAction.mock.results.at(-1)!.value.callback();
    await settle();
    expect(first.setViewState).toHaveBeenCalledWith(expect.objectContaining({
      state: { file: pathFor('beta'), filePath: pathFor('beta'), boardId: 'id-beta' },
    }));
  });
});

describe('Obsidian main • RequestUrlResponse accessors', () => {
  it('passes JSON metadata, headers and request options through the real host bridge', async () => {
    const { host } = await pluginFixture();
    const json = { name: 'Storyboard' };
    const text = JSON.stringify(json);
    const response = { status: 200, headers: { 'content-type': 'application/json' }, text, json,
      arrayBuffer: new TextEncoder().encode(text).buffer };
    obsidian.requestUrl.mockResolvedValueOnce(response);
    const url = 'https://example.org/metadata';
    expect(await host.requestUrl({ url })).toEqual(response);
    expect(obsidian.requestUrl).toHaveBeenCalledWith(expect.objectContaining({ url, method: 'GET', throw: false }));
  });

  it.each(['throws', 'decodes garbage'])('caches real PNG bytes when binary .text %s and .json throws', async mode => {
    const { host, v } = await pluginFixture();
    const html = '<meta property="og:image" content="https://example.org/card.png"><title>Source</title>';
    obsidian.requestUrl.mockResolvedValueOnce({
      status: 200, headers: { 'content-type': 'text/html' }, text: html,
      get json() { throw new SyntaxError('HTML is not JSON'); },
      arrayBuffer: new TextEncoder().encode(html).buffer,
    }).mockResolvedValueOnce({
      status: 200, headers: { 'content-type': 'image/png' },
      get text() {
        if (mode === 'throws') throw new TypeError('Cannot decode binary');
        return '\uFFFDPNG';
      },
      get json() { throw new SyntaxError('PNG is not JSON'); },
      arrayBuffer: Uint8Array.from(png).buffer,
    });
    const adapter = createObsidianVaultAdapter(host);
    const capture = adapter.captureUrl('https://example.org/story');
    await expect(capture).resolves.toHaveProperty('thumbnailAsset');
    const result = await capture;
    expect(obsidian.requestUrl).toHaveBeenCalledTimes(2);
    expect(result.thumbnailAsset).toMatch(/^Attachment transfer🚒\/Storyboard\/[\da-f]+\.png$/);
    expect(Buffer.from(v.binaries.get(result.thumbnailAsset!)!).equals(png)).toBe(true);
  });
});

// Run the installer itself. Only content inputs come from disk. All writes,
// including the plugin bundle copy and recursive cleanup, target memory.
const installerPath = path.resolve('scripts/install-obsidian-vault.mjs');
const fixtureBoards = path.resolve('content/boards');
const fixtureNames = ['agent-spec-debate', 'making-of-storyboard'];
const pluginData = '.obsidian/plugins/inspiration-storyboard/data.json';
const community = '.obsidian/community-plugins.json';
const readBoardJSON = (slug: string) => readFileSync(path.join(fixtureBoards, slug + '.json'), 'utf8');
let installer: ReturnType<typeof compileFunction> | undefined;

function memoryInstall() {
  const root = path.resolve('virtual-vault');
  const files = new Map<string, Buffer>();
  const missing = new Set<string>();
  const sources = new Map<string, string>();
  const log: string[] = [];
  function relative(p: string) {
    const key = path.relative(root, p).split(path.sep).join('/');
    if (key === '..' || key.startsWith('../') || path.isAbsolute(key)) throw new Error('Outside test vault: ' + p);
    return key;
  }
  function read(key: string) {
    const bytes = files.get(key);
    if (!bytes) throw new Error('No installed file: ' + key);
    return bytes.toString();
  }
  const dist = path.resolve('dist-obsidian') + path.sep;
  const fs = {
    existsSync(p: string) {
      if (missing.has(p)) return false;
      if (p.startsWith(dist)) return true;
      if (p.startsWith(root + path.sep)) return relative(p) === '.obsidian' || files.has(relative(p));
      return existsSync(p);
    },
    readdirSync(p: string) {
      return p === fixtureBoards ? [...readdirSync(p), ...sources.keys()] : readdirSync(p);
    },
    readFileSync(p: string) {
      if (p.startsWith(root + path.sep)) return read(relative(p));
      return sources.get(path.basename(p)) ?? readFileSync(p, 'utf8');
    },
    mkdirSync: (p: string) => { relative(p); },
    rmSync: (p: string) => { relative(p); },
    cpSync: (_from: string, to: string) => { relative(to); },
    copyFileSync(from: string, to: string) {
      if (missing.has(from)) throw new Error('Missing source asset ' + from);
      files.set(relative(to), from.startsWith(dist) ? Buffer.from('bundle fixture') : readFileSync(from));
    },
    writeFileSync(p: string, data: string) { files.set(relative(p), Buffer.from(data)); },
  };
  function run() {
    if (!installer) {
      const output = buildSync({
        entryPoints: [installerPath], platform: 'node', format: 'cjs', bundle: true, write: false,
        define: { 'import.meta.url': JSON.stringify(pathToFileURL(installerPath).href) },
      });
      installer = compileFunction(output.outputFiles[0].text, ['require', 'process', 'console'], { filename: installerPath });
    }
    installer((id: string) => {
      if (id === 'node:fs') return fs;
      if (id === 'node:path' || id === 'node:url') return nodeRequire(id);
      throw new Error('Unexpected installer dependency: ' + id);
    }, {
      argv: ['node', installerPath, root],
      exit: (code: number) => { throw new Error('Installer exit ' + code); },
    }, { log: (s: string) => log.push(s), error: (s: string) => log.push(s) });
  }
  const boards = () => [...files.keys()].filter(k => k.endsWith('.storyboard.md'));
  return { files, run, read, missing, log, boards, sources };
}

describe('Vault installer • real JSON → Markdown → parsed board and attachment bytes', () => {
  it.each(fixtureNames)('migrates every occurrence and unique image in %s with zero byte loss', slug => {
    const store = memoryInstall();
    store.run();
    // Independent oracle: do not use extractBoardAssetPaths or the script’s
    // own mapper. Comparing the full JSON catches missing or swapped slots.
    const assets = new Map<string, string>();
    let occurrences = 0;
    const expected = JSON.parse(readBoardJSON(slug), (_, value) => {
      if (typeof value !== 'string' || !/^\/?content\/assets\//.test(value)) return value;
      const src = value.replace(/^\//, '');
      const dest = assetDir + path.basename(src);
      assets.set(dest, src);
      occurrences++;
      return dest;
    });
    expect([occurrences, assets.size]).toEqual(slug === 'agent-spec-debate' ? [11, 8] : [73, 42]);
    const result = parse(store.read('Storyboard/' + expected.title + '.storyboard.md'));
    expect(result.warnings).toEqual([]);
    expect(result.board).toEqual(expected);
    expect(Object.values(result.embeddedFiles).sort()).toEqual([...assets.keys()].sort());
    for (const [vaultPath, original] of assets) {
      expect(vaultPath).toMatch(/^Attachment transfer🚒\/Storyboard\/[^/]+\.(png|jpe?g|webp|gif|avif)$/i);
      expect(store.files.get(vaultPath)?.equals(readFileSync(original)), vaultPath).toBe(true);
    }
  });

  it('keeps existing Markdown edits, plugin settings, Inbox and unrelated enabled plugins on re-install', () => {
    const store = memoryInstall();
    store.files.set(community, Buffer.from('["other-plugin"]'));
    store.run();
    const name = store.boards()[0];
    const text = store.read(name).replace('# Storyboard Data', 'Private edits\n\n# Storyboard Data');
    const settings = JSON.stringify({ boardsFolder: 'Archive', inbox: [{ id: 'private' }] });
    store.files.set(name, Buffer.from(text));
    store.files.set(pluginData, Buffer.from(settings));
    store.run();
    expect(store.read(name)).toBe(text);
    expect(store.read(pluginData)).toBe(settings);
    expect(JSON.parse(store.read(community))).toEqual(['other-plugin', 'inspiration-storyboard']);
    expect(store.boards()).toHaveLength(2);
  });

  it('seeds only real migrated slugs in site.boardOrder', () => {
    const store = memoryInstall();
    store.run();
    const installed = store.boards().map(name => parse(store.read(name)).board.slug);
    expect(JSON.parse(store.read(pluginData)).site.boardOrder).toEqual(installed);
  });

  it('does not report success with a dangling wikilink if a source file is missing', () => {
    const store = memoryInstall();
    const name = 'making-of-iter07-78pct.png';
    expect(existsSync(path.resolve('content/assets', name))).toBe(true);
    store.missing.add(path.resolve('content/assets', name));
    try { store.run(); } catch (e) { expect(String(e)).toContain(name); return; }
    const broken = store.boards().flatMap(md => Object.values(parse(store.read(md)).embeddedFiles))
      .filter(asset => !store.files.has(asset));
    expect(broken.length > 0 && store.log.some(line => line.includes('"INSTALLED"')), broken.join(', ')).toBe(false);
  });

  it('never silently substitutes unrelated existing bytes for a migrated image of the same name', () => {
    const store = memoryInstall();
    const name = 'making-of-iter07-78pct.png';
    const existing = Buffer.from('unrelated user attachment');
    store.files.set(assetDir + name, existing);
    try { store.run(); } catch (e) { expect(String(e)).toContain(name); return; }
    expect(store.files.get(assetDir + name)?.equals(existing)).toBe(true);
    const source = readFileSync(path.resolve('content/assets', name));
    const links = store.boards().flatMap(md => Object.values(parse(store.read(md)).embeddedFiles));
    expect(links.some(p => store.files.get(p)?.equals(source))).toBe(true);
  });

  it('does not silently drop a distinct board when two titles sanitize to the same filename', () => {
    const store = memoryInstall();
    store.sources.set('third.json', JSON.stringify(createBoard({
      slug: 'third', title: 'Build Log & Decisions?', updatedAt: stamp,
    })));
    store.run();
    expect(store.boards().map(name => parse(store.read(name)).board.slug).sort())
      .toEqual([...fixtureNames, 'third'].sort());
  });
});

describe('Obsidian • editing cards with vault attachments', () => {
  async function editFiling(pane: ElementHost) {
    await cuts(pane);
    await input(pane.one('.sb-paper-note-input'), 'My thoughts');
    const tags = pane.one('.sb-paper-line-input');
    await input(tags, 'one, two');
    await key(tags, 'Enter');
    await click(pane.one('.sb-modal-plunger'));
    const rating = pane.one('[data-star-chorus="pad"]').one('hose-rating');
    await act(async () => {
      rating.value = '4';
      rating.dispatchEvent(new Event('change'));
    });
    await advance(400);
  }
  const changes = { notes: 'My thoughts', tags: ['one', 'two'], verdict: 'keep', rating: 4 };

  it('persists all four EvidenceDrawer changes on the same card with web-format image paths', async () => {
    const b = JSON.parse(JSON.stringify(board('alpha')).replaceAll(assetDir, '/content/assets/'));
    const v = vault([b]);
    const { pane } = await mount(v);
    await editFiling(pane);
    expect(v.saved('alpha').items[0]).toMatchObject(changes);
  });

  it.each(['notes', 'tags', 'verdict', 'rating'] as const)('persists %s on a card with real vault-format paths', async field => {
    const v = vault();
    const { pane } = await mount(v);
    await editFiling(pane);
    const post = v.saved('alpha').items[0];
    expect(post.xData?.avatarAsset).toBe(image('avatar'));
    expect(post[field], field).toEqual(changes[field]);
  });
});

describe('Obsidian • Inbox durability across undo and settings writes', () => {
  const clip = { id: 'clipping', title: 'Fresh capture', sourceKind: 'other' as const, createdAt: stamp, tags: [] };

  it('undo after pinning cannot silently remove the only copy from both the board and Inbox', async () => {
    const v = vault();
    v.host.getSettings().inbox = [clip];
    const { pane } = await mount(v);
    await removeCard(pane, 'repo');
    await key(activeTab(pane), 'i');
    expect(v.host.getSettings().inbox.map(i => i.id)).toEqual(['repo', clip.id]);
    await click(pane.one(`[data-inbox-item="${clip.id}"]`).one('.sb-pocket-pin'));
    expect(v.saved('alpha').items.some(i => i.id === clip.id)).toBe(true);
    expect(v.host.getSettings().inbox.map(i => i.id)).toEqual(['repo']);
    await undo(pane);
    const copies = [...v.saved('alpha').items, ...v.host.getSettings().inbox];
    expect(copies.filter(item => item.id === clip.id)).toHaveLength(1);
  });

  it('a failed saveData does not commit a failed promotion in plugin memory', async () => {
    const { plugin, host, v } = await pluginFixture();
    plugin.settings.inbox = [clip];
    const adapter = createObsidianVaultAdapter(host);
    await adapter.loadWorkspace();
    const before = v.read(pathFor('alpha'));
    vi.spyOn(plugin, 'saveData').mockRejectedValueOnce(new Error('No space'));
    await expect(adapter.promoteInbox(clip.id, 'id-alpha', 12, 42)).rejects.toThrow('No space');
    expect(v.read(pathFor('alpha'))).toBe(before);
    expect(host.getSettings().inbox).toEqual([clip]);
  });

  it('pinning in one pane cannot overwrite another pane’s completed Inbox deletion and board order', async () => {
    const v = vault();
    const removed = { ...clip, id: 'removed' };
    v.host.getSettings().inbox = [clip, removed];
    const a = createObsidianVaultAdapter(v.host);
    const b = createObsidianVaultAdapter(v.host);
    await Promise.all([a.loadWorkspace(), b.loadWorkspace()]);
    const gate = deferred();
    const process = v.host.processFile.getMockImplementation()!;
    v.host.processFile.mockImplementationOnce(async (file, update) => {
      await gate.promise;
      return process(file, update);
    });
    const pin = a.promoteInbox(clip.id, 'id-alpha', 12, 42);
    await settle();
    expect(v.host.processFile).toHaveBeenCalledOnce();
    const reversed = [...order].reverse();
    const edits = Promise.all([b.deleteInboxItem(removed.id), b.saveSite({ boardOrder: reversed })]);
    await settle();
    gate.resolve();
    await Promise.all([pin, edits]);
    expect(v.saved('alpha').items.some(i => i.id === clip.id)).toBe(true);
    expect({ inbox: v.host.getSettings().inbox, order: diskOrder(v) }).toEqual({ inbox: [], order: reversed });
  });
});
