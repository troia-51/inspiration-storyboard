// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MarkdownView, TFile, type WorkspaceLeaf } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import {
  BoardLayoutCache, StoryboardBoardCache, fileStampFromStat, stampsEqual, type CachedBoardRecord,
} from '../src/core/storyboardBoardCache';
import * as markdown from '../src/core/storyboardMarkdown';
import * as hose from '../src/core/rubberHoseBridge';
import Plugin from '../src/obsidian/main';
import { StoryboardView } from '../src/obsidian/StoryboardView';
import { createObsidianVaultAdapter, type ObsidianVaultHost } from '../src/obsidian/vaultAdapter';
import { boardWithIds, memoryVault } from './propertyFixtures';

// The host owns the native file transition. The plugin, adapter, React root and
// markdown codec below are the same ones used for a real StoryboardView.
vi.mock('obsidian', async importOriginal => ({
  ...await importOriginal<typeof import('obsidian')>(),
  Plugin: class {
    async loadData() { return null; }
    addRibbonIcon() {}
    addCommand() {}
    registerEvent() {}
    addSettingTab() {}
    registerView() {}
  },
  PluginSettingTab: class {},
  FuzzySuggestModal: class {},
  Setting: class {},
  Notice: class { constructor(message: string) { throw new Error(message); } },
  requestUrl: vi.fn(),
  TFile: class {},
  TFolder: class {},
  WorkspaceLeaf: class {},
  MarkdownView: class {},
  FileView: class {
    file: TFile | null = null;
    contentEl: HTMLElement;
    constructor(readonly leaf: { contentEl: HTMLElement; file: TFile }) { this.contentEl = leaf.contentEl; }
    async setState() {
      this.file = this.leaf.file;
      await this.onLoadFile(this.file);
    }
    async onLoadFile(_file: TFile) {}
  },
}));

const filePath = 'Storyboard/Desk.storyboard.md';
const stamp = { mtime: 5, size: 123 };
const viewport = { x: 30, y: 60, scale: 0.7, stageWidth: 1040, stageHeight: 720, userTouched: true };
const utf8 = (raw: string) => new TextEncoder().encode(raw).byteLength;

function record(id: string, path = id + '.storyboard.md', vaultPath?: string): CachedBoardRecord {
  const board = { ...boardWithIds('post'), id };
  if (vaultPath) board.items[0].vaultLink = { path: vaultPath };
  const customFrontmatter = ['owner: me'];
  return { filePath: path, stamp: { ...stamp }, board, raw: markdown.serializeBoardToMarkdown(board,
    { userNotes: 'test', customFrontmatterLines: customFrontmatter }), userNotes: 'test', customFrontmatter };
}

function seedLayout(layout: BoardLayoutCache, id: string) {
  layout.heights.set(id, { post: 450 });
  layout.heightSignatures.set(id, new Map([['post', 'test']]));
  layout.viewports.set(id, viewport);
}

function expectEvicted(layout: BoardLayoutCache, id: string) {
  expect(layout.heights.get(id, ['post'])).toEqual({});
  expect(layout.viewports.get(id, 1040, 720)).toBeUndefined();
  expect(layout.heightSignatures.has(id)).toBe(false);
}

describe('StoryboardBoardCache', () => {
  it('requires a finite pair, including for zero-length files, and never hits without a stamp', () => {
    for (const stat of [undefined, null, {}, { mtime: 0 }, { size: 1 }, { mtime: NaN, size: 1 },
      { mtime: 0, size: Infinity }]) expect(fileStampFromStat(stat)).toBeNull();
    expect(fileStampFromStat({ mtime: 0, size: 0 })).toEqual({ mtime: 0, size: 0 });
    expect(stampsEqual(null, null)).toBe(false);
    expect(stampsEqual(stamp, { ...stamp })).toBe(true);
    const cache = new StoryboardBoardCache();
    cache.set(record('desk', filePath));
    expect(cache.get(filePath, undefined)).toBeNull();
    expect(cache.get(filePath, null)).toBeNull();
  });

  it.each(['mtime', 'size'] as const)('evicts on a %s mismatch even if the old stamp later reappears', key => {
    const cache = new StoryboardBoardCache();
    cache.set(record('desk', filePath));
    expect(cache.get(filePath, { ...stamp, [key]: 999 })).toBeNull();
    expect(cache.get(filePath, stamp)).toBeNull();
  });

  it('isolates nested data and YAML in both directions and refreshes LRU recency by normalized path', () => {
    const cache = new StoryboardBoardCache(2);
    const first = record('same', filePath);
    cache.set(first);
    first.board.items[0].title = 'mutated on input';
    (first.customFrontmatter as string[]).push('extra: input');
    cache.set(record('same', 'copy.md'));
    const hit = cache.get('./Storyboard//Desk.storyboard.md', stamp)!;
    expect(hit.board.items[0].title).toBe('post');
    expect(hit.customFrontmatter).toEqual(['owner: me']);
    hit.board.items[0].tags.push('mutated on output');
    (hit.customFrontmatter as string[]).splice(0);
    cache.set(record('third'));
    expect(cache.get('copy.md', stamp)).toBeNull();
    expect(cache.get(filePath, stamp)).toEqual(record('same', filePath));
    expect(cache.invalidatePath(filePath)).toBe('same');
    expect(cache.invalidatePath(filePath)).toBeNull();
    cache.clear();
    expect(cache.get('third.storyboard.md', stamp)).toBeNull();
  });

  it('moves exact and nested files, invalidates links, and respects folder boundaries', () => {
    const cache = new StoryboardBoardCache();
    cache.set(record('desk', filePath));
    cache.set(record('second', 'Storyboard/Design/Q.md'));
    cache.set(record('linked', 'elsewhere.md', filePath));
    cache.set(record('other', 'other.md', 'Storyboard/Art/note.md'));
    cache.set(record('nearby', 'sibling.md', 'Storyboards/Desk.md'));
    expect(cache.renamePath(filePath, 'Storyboard/B.md')).toEqual(['linked']);
    expect(cache.get(filePath, stamp)).toBeNull();
    expect(cache.get('elsewhere.md', stamp)).toBeNull();
    expect(cache.renamePath('Storyboard', 'New/Here')).toEqual(['other']);
    expect(cache.get('New/Here/B.md', stamp)?.filePath).toBe('New/Here/B.md');
    expect(cache.get('New/Here/Design/Q.md', stamp)?.board.id).toBe('second');
    expect(cache.get('other.md', stamp)).toBeNull();
    expect(cache.get('sibling.md', stamp)?.board.id).toBe('nearby');
  });

  it('evicts layouts independently for boards sharing node IDs and clears all three collections', () => {
    const layout = new BoardLayoutCache();
    seedLayout(layout, 'desk');
    seedLayout(layout, 'copy');
    layout.evict('desk');
    expectEvicted(layout, 'desk');
    expect(layout.heights.get('copy', ['post'])).toEqual({ post: 450 });
    expect(layout.viewports.get('copy', 1040, 720)).toEqual(viewport);
    expect(layout.heightSignatures.get('copy')?.get('post')).toBe('test');
    layout.clear();
    expectEvicted(layout, 'copy');
  });
});

function stampedVault() {
  const board = boardWithIds('post');
  const { host, files } = memoryVault(filePath, board);
  const boardCache = host.boardCache = new StoryboardBoardCache();
  const layout = host.layoutCache = new BoardLayoutCache();
  const stat = { mtime: 14, size: utf8(files.get(filePath)!) };
  host.getFileByPath = path => files.has(path) ? { path, stat } : null;
  const open = () => createObsidianVaultAdapter(host, { singleFilePath: filePath });
  return { board, boardCache, layout, host, files, stat, open };
}

describe('single-file adapter hot path', () => {
  it('joins only the in-flight scan, then allows an explicit fresh reload', async () => {
    const { host, open, files, board } = stampedVault();
    const read = vi.spyOn(host, 'readFile');
    const adapter = open();
    const pending = adapter.preloadWorkspace();
    expect(adapter.loadWorkspace()).toBe(pending);
    await pending;
    expect(read).toHaveBeenCalledOnce();
    files.set(filePath, markdown.serializeBoardToMarkdown({ ...board, title: 'reloaded' }));
    expect((await adapter.loadWorkspace()).boards[0].title).toBe('reloaded');
    expect(read).toHaveBeenCalledTimes(2);
    expect(open().peekCachedWorkspace()?.boards[0].title).toBe('reloaded');
    expect(createObsidianVaultAdapter(host).peekCachedWorkspace()).toBeNull();
  });

  it.each(['mtime', 'size'] as const)('recovers a missed watcher event from %s', async key => {
    const { open, files, stat, board } = stampedVault();
    await open().loadWorkspace();
    files.set(filePath, markdown.serializeBoardToMarkdown({ ...board, title: 'new' }));
    stat[key]++;
    const next = open();
    expect(next.peekCachedWorkspace()).toBeNull();
    expect((await next.loadWorkspace()).boards[0].title).toBe('new');
    expect(open().peekCachedWorkspace()?.boards[0].title).toBe('new');
  });

  it('drops a scan result overtaken by a same-stamp invalidation', async () => {
    const { open, board, boardCache, files, host } = stampedVault();
    vi.spyOn(host, 'readFile').mockImplementationOnce(async () => {
      const before = files.get(filePath)!;
      files.set(filePath, markdown.serializeBoardToMarkdown({ ...board, title: 'sync' }));
      boardCache.invalidatePath(filePath);
      return before;
    });
    expect((await open().loadWorkspace()).boards[0].title).toBe('sync');
    expect(open().peekCachedWorkspace()?.boards[0].title).toBe('sync');
  });

  it('checks the replacement when Sync overtakes a background read without changing the stamp', async () => {
    const { open, board, boardCache, files, host } = stampedVault();
    await open().loadWorkspace();
    const pane = open();
    expect(pane.peekCachedWorkspace()).not.toBeNull();
    vi.spyOn(host, 'readFile').mockImplementationOnce(async () => {
      const before = files.get(filePath)!;
      files.set(filePath, markdown.serializeBoardToMarkdown({ ...board, title: 'replacement' }));
      boardCache.invalidatePath(filePath);
      return before;
    });
    expect(await pane.revalidateWorkspace()).toMatchObject({
      changed: true, workspace: { boards: [{ title: 'replacement' }] },
    });
    expect(open().peekCachedWorkspace()?.boards[0].title).toBe('replacement');
  });

  it('keeps YAML and prose from disk, merges separate edits and rejects simultaneous edits to one field', async () => {
    const { open, board, files, layout } = stampedVault();
    await open().loadWorkspace();
    const pane = open();
    const local = pane.peekCachedWorkspace()!.boards[0];
    seedLayout(layout, board.id);
    files.set(filePath, markdown.serializeBoardToMarkdown({ ...board, title: 'sync' },
      { userNotes: 'newer notes', customFrontmatterLines: ['owner: disk'] }));
    local.description = 'local';
    await pane.revalidateWorkspace(() => false);
    expectEvicted(layout, board.id);
    expect(open().peekCachedWorkspace()?.boards[0].title).toBe('sync');
    const merged = await pane.saveBoard(local);
    expect(merged).toMatchObject({ title: 'sync', description: 'local' });
    expect(markdown.parseBoardFromMarkdown(files.get(filePath)!)).toMatchObject({
      ok: true, userNotes: 'newer notes', customFrontmatter: ['owner: disk'],
    });
    const newer = markdown.serializeBoardToMarkdown({ ...merged, title: 'newer' });
    files.set(filePath, newer);
    await expect(pane.saveBoard({ ...merged, title: 'ours' })).rejects.toThrow(/Conflicting/);
    expect(files.get(filePath)).toBe(newer);
    expect(open().peekCachedWorkspace()).toBeNull();
  });

  it('does not replace a conflicted file, then clears the notice after repair', async () => {
    const { open, files, board } = stampedVault();
    const adapter = open();
    await adapter.loadWorkspace();
    const original = files.get(filePath)!;
    const conflict = '<<<<<<< HEAD\n' + original;
    files.set(filePath, conflict);
    expect(await adapter.revalidateWorkspace()).toBeNull();
    expect(adapter.getCorruptBoards()[0].conflictDetected).toBe(true);
    expect(open().peekCachedWorkspace()).toBeNull();
    await expect(adapter.saveBoard(board)).rejects.toThrow(/Refusing to overwrite conflicted/);
    expect(files.get(filePath)).toBe(conflict);
    files.set(filePath, original);
    expect((await adapter.revalidateWorkspace())?.changed).toBe(true);
    expect(adapter.getCorruptBoards()).toEqual([]);
  });

  it('drops layout on trash and on restore and seeds the newly created file', async () => {
    const { open, host, layout, stat, board } = stampedVault();
    const create = host.createFile;
    host.createFile = async (path, text) => ({ ...await create(path, text), stat });
    const adapter = open();
    await adapter.loadWorkspace();
    seedLayout(layout, board.id);
    await adapter.deleteBoard(board.id);
    expectEvicted(layout, board.id);
    expect(open().peekCachedWorkspace()).toBeNull();
    seedLayout(layout, board.id);
    await adapter.restoreBoard(board);
    expectEvicted(layout, board.id);
    expect(open().peekCachedWorkspace()?.boards[0]).toEqual(board);
  });
});

function desk(text = 'before') {
  const board = boardWithIds('post');
  board.judgmentNotes.push({ id: 'mine', text, x: 240, y: 40, width: 310 });
  return board;
}

const cleanup: (() => void | Promise<void>)[] = [];
const advance = (ms = 35) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function pluginFixture(seed = desk()) {
  let raw = markdown.serializeBoardToMarkdown(seed);
  const file = Object.assign(new TFile(), {
    path: filePath, extension: 'md', stat: { mtime: 7, size: utf8(raw), ctime: 1 },
  });
  const events = new Map<string, (...args: unknown[]) => void>();
  const on = (name: string, handler: (...args: unknown[]) => void) => events.set(name, handler);
  const emit = (name: string, ...args: unknown[]) => events.get(name)!(...args);
  const read = vi.fn(async () => raw);
  const cachedRead = vi.fn(async () => raw);
  const process = vi.fn(async (target: TFile, update: (current: string) => string) => {
    raw = update(raw);
    target.stat.size = utf8(raw);
    target.stat.mtime += 1;
    emit('modify', target);
    return raw;
  });
  const vault = {
    on, cachedRead, read, process, configDir: '.obsidian', adapter: { getResourcePath: (path: string) => path },
    getMarkdownFiles: vi.fn(() => { throw new Error('Unexpected full vault scan'); }),
    getAbstractFileByPath: (path: string) => path === file.path ? file : null,
  };
  const contentEl = Object.assign(document.body.appendChild(document.createElement('section')), {
    empty() { contentEl.replaceChildren(); },
    createDiv({ cls }: { cls: string }) {
      return contentEl.appendChild(Object.assign(document.createElement('div'), { className: cls }));
    },
  });
  const loaderMounts: string[] = [];
  const collect = (records: MutationRecord[]) => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.textContent?.includes('Loading Storyboard…')) loaderMounts.push(node.textContent);
    }
  };
  const observer = new MutationObserver(collect);
  observer.observe(contentEl, { childList: true, subtree: true });
  let view: StoryboardView | undefined;
  const leaf = {
    contentEl, file, view: {} as object,
    setViewState: vi.fn(async ({ state }: { state: { file: string; boardId?: string } }) => {
      view = registration.mock.calls[0][1](leaf as unknown as WorkspaceLeaf) as StoryboardView;
      leaf.view = view;
      await view.onOpen();
      await view.setState(state, {} as never);
    }),
  };
  const workspace = {
    on, getLeaf: () => leaf, getLeavesOfType: () => [], revealLeaf: vi.fn(),
    getActiveViewOfType: () => leaf.view, iterateAllLeaves: vi.fn(),
  };
  const plugin = new Plugin({} as never, {} as never);
  Object.assign(plugin, { app: { vault, workspace }, manifest: { id: 'storyboard' } });
  const registration = vi.spyOn(plugin, 'registerView');
  await plugin.onload();
  const host = (plugin as unknown as { createVaultHost(): ObsidianVaultHost }).createVaultHost();
  const close = async () => {
    await act(async () => { await view?.onClose(); });
    view = undefined;
  };
  cleanup.push(async () => {
    await close();
    observer.disconnect();
    plugin.onunload();
    contentEl.remove();
    expect(vault.getMarkdownFiles).not.toHaveBeenCalled();
  });
  const open = async (route: 'native' | 'explicit' | 'intercept' = 'native') => {
    await act(async () => {
      if (route === 'explicit') await plugin.openWorkspaceLeaf(file.path);
      else if (route === 'intercept') {
        leaf.view = Object.assign(Object.create(MarkdownView.prototype), {
          file, leaf, containerEl: contentEl, addAction: () => document.createElement('button'),
        });
        emit('file-open', file);
      } else await leaf.setViewState({ state: { file: file.path } });
    });
    collect(observer.takeRecords());
    expect(view).toBeInstanceOf(StoryboardView);
    return view!;
  };
  const note = () => contentEl.querySelector<HTMLTextAreaElement>('.sb-judgment-input')?.value;
  async function edit(text: string) {
    await act(async () => contentEl.querySelector<HTMLButtonElement>('[aria-label="Open and zoom note"]')!.click());
    const input = contentEl.querySelector<HTMLTextAreaElement>('[aria-label="Edit note text"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(note()).toBe(text);
  }
  return {
    plugin, open, close, contentEl, edit, file, read, cachedRead, process, note, emit, loaderMounts,
    host, cache: host.boardCache!, layout: host.layoutCache!, raw: () => raw,
    replace: (value: string) => { raw = value; },
  };
}

describe('opening a single Obsidian file', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'] });
    vi.spyOn(hose, 'loadAllRubberHoseControls').mockResolvedValue([]);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1040);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(720);
  });
  afterEach(async () => {
    for (const fn of cleanup.splice(0)) await fn();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(['explicit', 'intercept'] as const)('reads and parses once via %s, then neither on a warm open', async route => {
    const f = await pluginFixture();
    const parse = vi.spyOn(markdown, 'parseBoardFromMarkdown');
    await f.open(route);
    expect(f.cachedRead).toHaveBeenCalledOnce();
    expect(parse).toHaveBeenCalledOnce();
    expect(f.read).not.toHaveBeenCalled();
    expect(f.note()).toBe('before');
    expect(f.loaderMounts).toEqual([]);
    expect(hose.loadAllRubberHoseControls).not.toHaveBeenCalled();
    await advance();
    expect(hose.loadAllRubberHoseControls).toHaveBeenCalledOnce();
    expect(f.read).toHaveBeenCalledOnce(); // after paint, raw verification only
    expect(parse).toHaveBeenCalledOnce();
    await f.close();
    await f.open(route);
    expect(f.cachedRead).toHaveBeenCalledOnce();
    expect(f.read).toHaveBeenCalledOnce();
    expect(parse).toHaveBeenCalledOnce();
    expect(f.loaderMounts).toEqual([]);
    expect(f.note()).toBe('before');
    expect(f.contentEl.querySelector('.sb-hose-nav-overlay')).toBeNull();
  });

  it('paints visible Build Log cards before measuring the whole board and restores zoom on remount', async () => {
    const board: ReturnType<typeof desk> = JSON.parse(readFileSync('content/boards/making-of-storyboard.json', 'utf8'));
    // The working Build Log is editable. Check every node, including additions.
    const nodes = [...board.items, ...board.aiNotes, ...board.judgmentNotes];
    expect(nodes.length).toBeGreaterThanOrEqual(63);
    const f = await pluginFixture(board);
    const measured = new Set<string>();
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.nodeWrapper) measured.add(this.dataset.nodeWrapper);
      return 310;
    });
    await f.open();
    expect(f.read).toHaveBeenCalledOnce();
    const camera = () => f.contentEl.querySelector<HTMLElement>('.sb-world')!.style.transform;
    const firstScreen = () => {
      const [, y, scale] = camera().match(/, ([-.\d]+)px, 0\) scale\(([.\d]+)\)/)!;
      const mounted = new Set([...f.contentEl.querySelectorAll<HTMLElement>('[data-node-wrapper]')].map(el => el.dataset.nodeWrapper));
      for (const node of nodes) if (node.y * Number(scale) + Number(y) < 720) expect(mounted.has(node.id)).toBe(true);
      expect(mounted.size).toBeGreaterThan(0);
      expect(mounted.size).toBeLessThan(nodes.length);
    };
    firstScreen();
    expect(measured.size).toBe(0);
    await advance();
    expect(f.contentEl.querySelectorAll('[data-node-wrapper]')).toHaveLength(nodes.length);
    expect(f.contentEl.querySelectorAll('[data-edge-id]')).toHaveLength(board.connections.length);
    expect(f.contentEl.querySelectorAll('[data-edge-label]')).toHaveLength(board.connections.filter(edge => edge.label).length);
    expect(measured.size).toBe(0);
    const images = [...f.contentEl.querySelectorAll('.sb-source-card img')];
    expect(images.length).toBeGreaterThanOrEqual(42);
    expect(images.every(img => img.getAttribute('loading') === 'lazy' && img.getAttribute('decoding') === 'async')).toBe(true);
    await advance();
    expect(measured).toEqual(new Set(nodes.map(node => node.id)));
    const initial = camera();
    await act(async () => f.contentEl.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!.click());
    const zoomed = camera();
    expect(zoomed).not.toBe(initial);
    await f.close();
    expect(f.layout.viewports.get(board.id, 1040, 720)?.userTouched).toBe(true);
    f.loaderMounts.length = 0;
    await f.open();
    expect(camera()).toBe(zoomed);
    firstScreen();
    expect(Object.keys(f.layout.heights.get(board.id, measured))).toHaveLength(nodes.length);
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.loaderMounts).toEqual([]);
  });

  it.each(['modify', 'delete', 'create'] as const)('invalidates a %s immediately, even for matching timestamps and sizes', async name => {
    const f = await pluginFixture();
    await f.open('explicit');
    await f.close();
    seedLayout(f.layout, 'desk');
    f.replace(markdown.serializeBoardToMarkdown(desk('newest')));
    expect(utf8(f.raw())).toBe(f.file.stat.size);
    f.emit(name, f.file);
    expect(f.cache.get(filePath, f.file.stat)).toBeNull();
    expectEvicted(f.layout, 'desk');
    await f.open();
    expect(f.note()).toBe('newest');
    expect(f.read).toHaveBeenCalledOnce();
  });

  it('does not restore evicted heights or a viewport from an open pane after a vault change', async () => {
    const f = await pluginFixture();
    await f.open('explicit');
    await advance();
    expect(f.layout.heightSignatures.has('desk')).toBe(true);
    f.emit('modify', f.file);
    expectEvicted(f.layout, 'desk');
    await advance(300);
    await f.close();
    expectEvicted(f.layout, 'desk');
    expect(f.cache.get(filePath, f.file.stat)).toBeNull();
  });

  it('shares the native preload with React even when the host has no file stat', async () => {
    const f = await pluginFixture();
    Reflect.deleteProperty(f.file, 'stat');
    await f.open();
    expect(f.note()).toBe('before');
    await advance();
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.cache.get(filePath, stamp)).toBeNull();
  });

  it('moves a cached file and evicts affected wikilinks and their layouts on rename', async () => {
    const f = await pluginFixture();
    await f.open('explicit');
    await f.close();
    f.cache.set(record('linked', 'Other.md', filePath));
    seedLayout(f.layout, 'linked');
    f.file.path = 'Archive/Desk.storyboard.md';
    f.emit('rename', f.file, filePath);
    expect(f.cache.get(filePath, f.file.stat)).toBeNull();
    expect(f.cache.get('Other.md', stamp)).toBeNull();
    expectEvicted(f.layout, 'linked');
    expect((await f.open()).getCurrentFilePath()).toBe(f.file.path);
    expect(f.loaderMounts).toEqual([]);
    expect(f.read).not.toHaveBeenCalled();
  });

  it('refreshes a clean view after an undetectable same-size, same-mtime edit', async () => {
    const f = await pluginFixture();
    await f.open('explicit');
    await f.close();
    f.replace(markdown.serializeBoardToMarkdown(desk('newest')));
    expect(utf8(f.raw())).toBe(f.file.stat.size);
    await f.open();
    expect(f.note()).toBe('before');
    await advance();
    expect(f.note()).toBe('newest');
    expect(f.cache.get(filePath, f.file.stat)?.raw).toBe(f.raw());
    expect(f.process).not.toHaveBeenCalled();
    expect(f.loaderMounts).toEqual([]);
  });

  it('retains a pending local edit across background refresh and merges a newer disk card inside process', async () => {
    const f = await pluginFixture();
    await f.open('explicit');
    const disk = desk();
    disk.items[0].title = 'sync';
    f.replace(markdown.serializeBoardToMarkdown(disk));
    expect(utf8(f.raw())).toBe(f.file.stat.size);
    await f.edit('my revision');
    await advance();
    expect(f.note()).toBe('my revision');
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.process).not.toHaveBeenCalled();
    f.replace(markdown.serializeBoardToMarkdown(disk, { userNotes: 'newest prose', customFrontmatterLines: ['type: fresh'] }));
    await advance(420);
    expect(f.process).toHaveBeenCalledOnce();
    expect(markdown.parseBoardFromMarkdown(f.raw())).toMatchObject({
      ok: true, board: { items: [{ title: 'sync' }], judgmentNotes: [{ text: 'my revision' }] },
      userNotes: 'newest prose', customFrontmatter: ['type: fresh'],
    });
  });

  it('renders read-only recovery on background conflict and cancels any future stale write', async () => {
    const f = await pluginFixture();
    await f.open('explicit');
    const conflict = '<<<<<<< HEAD\n' + f.raw();
    f.replace(conflict);
    await advance();
    expect(f.contentEl.textContent).toContain('Read-only recovery mode');
    expect(f.contentEl.querySelector('[aria-label="Open as Markdown"]')).not.toBeNull();
    expect(f.contentEl.querySelector('.sb-canvas-stage')).toBeNull();
    expect(f.cache.get(filePath, f.file.stat)).toBeNull();
    expectEvicted(f.layout, 'desk');
    expect(f.raw()).toBe(conflict);
  });

  it('writes UTF-8, consumes exactly one synchronous modify, and reopens without a loading mount', async () => {
    const f = await pluginFixture();
    await f.open('explicit');
    await f.edit('落筆 🚒');
    await f.close(); // unmount flushes the pending debounce
    expect(f.process).toHaveBeenCalledOnce();
    expect(f.cache.get(filePath, f.file.stat)?.raw).toBe(f.raw());
    await f.open();
    expect(f.note()).toBe('落筆 🚒');
    expect(f.read).not.toHaveBeenCalled();
    expect(f.loaderMounts).toEqual([]);
    f.emit('modify', f.file);
    expect(f.cache.get(filePath, f.file.stat)).toBeNull();
  });

  it.each(['expired', 'different size', 'renamed folder'])('rejects a self-write token that is %s', async reason => {
    const f = await pluginFixture();
    await f.open('explicit');
    await f.close();
    f.host.markInternalWrite!(filePath, f.raw());
    if (reason === 'expired') await advance(2001);
    if (reason === 'different size') f.file.stat.size++;
    if (reason === 'renamed folder') {
      f.emit('rename', { path: 'Moved' }, 'Storyboard');
      f.emit('rename', { path: 'Storyboard' }, 'Moved');
    }
    seedLayout(f.layout, 'desk');
    f.emit('modify', f.file);
    expectEvicted(f.layout, 'desk');
    expect(f.cache.get(filePath, f.file.stat)).toBeNull();
  });

  it('keeps caches empty if a pending vault read completes after unload', async () => {
    const f = await pluginFixture();
    const adapter = createObsidianVaultAdapter(f.host, { singleFilePath: filePath });
    f.read.mockImplementationOnce(async () => {
      f.plugin.onunload();
      return f.raw();
    });
    await adapter.loadWorkspace();
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.cache.get(filePath, f.file.stat)).toBeNull();
    expectEvicted(f.layout, 'desk');
  });

  it('handles a live adapter change and ignores the previous pane’s late verification result', async () => {
    const a = stampedVault();
    const b = stampedVault();
    b.files.set(filePath, markdown.serializeBoardToMarkdown({ ...desk('second'), id: 'second' }));
    await a.open().loadWorkspace();
    await b.open().loadWorkspace();
    const view = document.body.appendChild(document.createElement('div'));
    const root = createRoot(view);
    cleanup.push(async () => { await act(async () => root.unmount()); view.remove(); });
    const changed = vi.fn();
    const show = (adapter: ReturnType<typeof a.open>) => act(async () => {
      root.render(createElement(App, { adapter, onActiveBoardChange: changed, disableHashSync: true, singleFileMode: true }));
    });
    let finish!: (raw: string) => void;
    a.host.readFile = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
    await show(a.open());
    await advance();
    await show(b.open());
    expect(changed).toHaveBeenLastCalledWith('second');
    await act(async () => finish(markdown.serializeBoardToMarkdown(desk('stale'))));
    expect(view.querySelector<HTMLTextAreaElement>('.sb-judgment-input')?.value).toBe('second');
    b.stat.mtime++;
    b.files.set(filePath, markdown.serializeBoardToMarkdown(desk('third')));
    await show(b.open());
    expect(view.querySelector<HTMLTextAreaElement>('.sb-judgment-input')?.value).toBe('third');
  });

  it('flushes a pending edit to its original adapter even when the next file shares the board ID', async () => {
    const a = stampedVault(), b = stampedVault();
    for (const vault of [a, b]) {
      vault.files.set(filePath, markdown.serializeBoardToMarkdown(desk()));
      await vault.open().loadWorkspace();
    }
    const view = document.body.appendChild(document.createElement('div'));
    const root = createRoot(view);
    cleanup.push(async () => { await act(async () => root.unmount()); view.remove(); });
    const show = (adapter: ReturnType<typeof a.open>) => act(async () => {
      root.render(createElement(App, { adapter, disableHashSync: true, singleFileMode: true }));
    });
    const secondRaw = b.files.get(filePath);
    await show(a.open());
    await act(async () => view.querySelector<HTMLButtonElement>('[aria-label="Open and zoom note"]')!.click());
    const input = view.querySelector<HTMLTextAreaElement>('[aria-label="Edit note text"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'first only');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await show(b.open());
    await advance(450);
    expect(b.files.get(filePath)).toBe(secondRaw);
    expect(markdown.parseBoardFromMarkdown(a.files.get(filePath)!)).toMatchObject({
      ok: true, board: { judgmentNotes: [{ text: 'first only' }] },
    });
    expect(view.querySelector<HTMLTextAreaElement>('.sb-judgment-input')?.value).toBe('before');
  });
});
