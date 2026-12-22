// @vitest-environment happy-dom
import { FileView, TFile, TFolder, WorkspaceLeaf, type App as ObsidianApp, type PluginManifest } from 'obsidian';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { moveNode, updateJudgmentNote } from '../src/core/store';
import { parseBoardFromMarkdown, serializeAndValidateBoardToMarkdown as markdown } from '../src/core/storyboardMarkdown';
import type { BoardDocument } from '../src/core/types';
import InspirationStoryboardPlugin from '../src/obsidian/main';
import { StoryboardView, VIEW_TYPE_STORYBOARD } from '../src/obsidian/StoryboardView';
import * as adapters from '../src/obsidian/vaultAdapter';
import { boardWithIds } from './propertyFixtures';

vi.mock('obsidian', async () => ({
  ...await import('./obsidianMock'),
  Plugin: class {
    constructor(readonly app: ObsidianApp, readonly manifest: PluginManifest) {}
    async loadData() { return null; }
    registerView() {}
    registerEvent() {}
    addRibbonIcon() {}
    addCommand() {}
    addSettingTab() {}
  },
  FileView: class {
    file: TFile | null = null;
    readonly app: ObsidianApp;
    readonly contentEl: HTMLElement;
    constructor(readonly leaf: { app: ObsidianApp; contentEl: HTMLElement }) {
      this.app = leaf.app;
      this.contentEl = leaf.contentEl;
    }
    async onRename(_file: TFile) {}
  },
  TFile: class {},
  TFolder: class {},
  WorkspaceLeaf: class {},
  MarkdownView: class {},
  PluginSettingTab: class {},
  FuzzySuggestModal: class {},
  Setting: class {},
  Notice: class {},
  requestUrl: vi.fn(),
}));

const path = 'Storyboard/B.storyboard.md';
const other = 'Storyboard/Other.storyboard.md';
const renamed = 'Storyboard/Renamed.storyboard.md';
const synced = 'SYNCED_FROM_PEER';
const bytes = (raw: string) => new TextEncoder().encode(raw).byteLength;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const cleanup: (() => void | Promise<void>)[] = [];

function board(text = 'original'): BoardDocument {
  return {
    ...boardWithIds('c'), id: 'b', slug: 'b', title: 'B',
    judgmentNotes: [{ id: 'n', x: 0, y: 300, width: 260, text }],
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(760);
});

afterEach(async () => {
  for (const release of cleanup.splice(0).reverse()) await release();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function pluginVault(initial = markdown(board())) {
  const files = new Map<string, TFile>();
  const contents = new Map<TFile, string>();
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const leaves: WorkspaceLeaf[] = [];
  let time = 1000;
  function put(name: string, raw: string) {
    const file = Object.assign(new TFile(), {
      path: name, extension: name.split('.').at(-1)!, stat: { ctime: ++time, mtime: time, size: bytes(raw) },
    });
    files.set(name, file);
    contents.set(file, raw);
    return file;
  }
  function write(file: TFile, raw: string, keepTime = false) {
    contents.set(file, raw);
    file.stat.size = bytes(raw);
    if (!keepTime) file.stat.mtime = ++time;
  }
  const original = put(path, initial);
  const raw = (name = path) => contents.get(files.get(name)!);
  const disk = (name = path) => {
    const parsed = parseBoardFromMarkdown(raw(name)!);
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.board;
  };
  const vault = {
    configDir: '.obsidian',
    adapter: { exists: async (name: string) => files.has(name), getResourcePath: (name: string) => name },
    getMarkdownFiles: () => [...files.values()].filter(file => file.extension === 'md'),
    getAbstractFileByPath: (name: string) => files.get(name) ?? null,
    getResourcePath: (file: TFile) => file.path,
    createFolder: async () => {},
    read: vi.fn(async (file: TFile) => contents.get(file)!),
    async process(file: TFile, update: (current: string) => string) {
      const next = update(contents.get(file)!);
      // A sync notification may arrive before Obsidian delivers the local write echo.
      write(file, next);
      return next;
    },
    on(name: string, callback: (...args: unknown[]) => void) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(callback);
    },
    trigger(name: string, ...args: unknown[]) {
      for (const listener of listeners.get(name) ?? []) listener(...args);
    },
  };
  const fileManager = {
    trashFile: vi.fn(async (file: TFile) => { files.delete(file.path); }),
    async renameFile(file: TFile, to: string) {
      const from = file.path;
      files.delete(from);
      file.path = to;
      files.set(to, file);
      vault.trigger('rename', file, from);
    },
  };
  const workspace = {
    on: vi.fn(), getLeavesOfType: (type: string) => type === VIEW_TYPE_STORYBOARD ? leaves : [],
    iterateAllLeaves: (visit: (leaf: WorkspaceLeaf) => void) => leaves.forEach(visit),
  };
  const app = { vault, fileManager, workspace } as unknown as ObsidianApp;
  const plugin = new InspirationStoryboardPlugin(app, { id: 'storyboard' } as PluginManifest);
  const registration = vi.spyOn(plugin, 'registerView');
  const createAdapter = vi.spyOn(adapters, 'createObsidianVaultAdapter');
  await plugin.onload();
  cleanup.push(() => plugin.onunload());
  const createView = registration.mock.calls.find(([type]) => type === VIEW_TYPE_STORYBOARD)![1];

  async function open() {
    const el = document.body.appendChild(document.createElement('section'));
    const contentEl = Object.assign(el, {
      empty() { el.replaceChildren(); },
      createDiv({ cls }: { cls: string }) {
        return el.appendChild(Object.assign(document.createElement('div'), { className: cls }));
      },
    });
    const leaf = Object.assign(new WorkspaceLeaf(), { app, contentEl });
    const view = createView(leaf);
    if (!(view instanceof StoryboardView)) throw new Error('Expected StoryboardView');
    leaf.view = view;
    leaves.push(leaf);
    cleanup.push(async () => {
      await act(async () => view.onClose());
      el.remove();
    });
    await act(async () => {
      await view.onOpen();
      await view.onLoadFile(files.get(path)!);
    });
    await advance(100);
    // Use the real adapter and cache supplied to this leaf, without replacing any view methods.
    const created = createAdapter.mock.results.at(-1);
    if (created?.type !== 'return') throw new Error('Missing vault adapter');
    const adapter = created.value;
    const cache = createAdapter.mock.calls.at(-1)![0].boardCache!;
    const note = () => el.querySelector<HTMLTextAreaElement>('.sb-judgment-input')?.value;
    async function edit(text: string) {
      await act(async () => el.querySelector<HTMLTextAreaElement>('.sb-judgment-input')!.click());
      const input = el.querySelector<HTMLTextAreaElement>('.sb-note-inspector-input')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(note()).toBe(text);
    }
    return { view, el, adapter, cache, note, edit };
  }

  async function replaceDuringRead(operation: () => Promise<unknown>, replacement: string) {
    const entered = deferred();
    const resume = deferred();
    vault.read.mockImplementationOnce(async file => {
      const snapshot = contents.get(file)!;
      entered.resolve();
      await resume.promise;
      return snapshot;
    });
    const result = Promise.allSettled([operation()]);
    await entered.promise;
    put(path, replacement);
    const [outcome] = await act(async () => {
      resume.resolve();
      return result;
    });
    return outcome.status;
  }
  return { open, original, vault, fileManager, files, put, write, raw, disk, replaceDuringRead };
}

describe('Wave 5 · Obsidian file identity', () => {
  it('P0-16 · rejects deletion when a personal note takes the path during the read', async () => {
    const f = await pluginVault();
    const { adapter } = await f.open();
    const note = '# My Personal Note';
    const status = await f.replaceDuringRead(() => adapter.deleteBoard('b'), note);
    expect({ status, remaining: f.raw(), trashed: f.fileManager.trashFile.mock.calls.length })
      .toEqual({ status: 'rejected', remaining: note, trashed: 0 });
  });

  it('P0-17 · refuses a stale pane save after delete and recreate with the same board ID', async () => {
    const f = await pluginVault();
    const { adapter } = await f.open();
    const [loaded] = (await adapter.loadWorkspace()).boards;
    f.files.delete(path);
    f.vault.trigger('delete', f.original);
    const copy = markdown({ ...board(), title: 'Independent copy' }, { userNotes: 'COPY_NOTES' });
    const replacement = f.put(path, copy);
    f.vault.trigger('create', replacement);
    const [save] = await Promise.allSettled([adapter.saveBoard(updateJudgmentNote(loaded, 'n', 'stale-pane-edit'))]);
    expect.soft(save.status).toBe('rejected');
    expect(f.raw()).toBe(copy);
  });

  it('P0-17 · refuses to move a replacement note into ProjectX after reading the original', async () => {
    const f = await pluginVault();
    const { adapter } = await f.open();
    const note = '# Ordinary user note';
    const status = await f.replaceDuringRead(() => adapter.moveBoardToProject('b', './ProjectX'), note);
    expect({ status, source: f.raw(), destination: f.raw('Storyboard/ProjectX/B.storyboard.md') })
      .toEqual({ status: 'rejected', source: note, destination: undefined });
  });

  it('P0-18 · a late native rename cannot redirect edits after the leaf opens a same-ID copy', async () => {
    const f = await pluginVault();
    const second = f.put(other, markdown({ ...board(), title: 'Other' }));
    const pane = await f.open();
    const before = f.raw();
    await act(async () => f.fileManager.renameFile(f.original, renamed));
    const resume = deferred();
    vi.spyOn(FileView.prototype, 'onRename').mockImplementationOnce(() => resume.promise);
    const pending = pane.view.onRename(f.original);
    await act(async () => {
      await pane.view.onUnloadFile(f.original);
      await pane.view.onLoadFile(second);
    });
    expect(pane.view.getCurrentFilePath()).toBe(other);
    resume.resolve();
    await act(async () => pending);
    expect.soft(pane.view.getCurrentFilePath()).toBe(other);
    await pane.edit('Only in Other');
    await advance(500);
    expect.soft(f.disk(other).judgmentNotes[0].text).toBe('Only in Other');
    expect(f.raw(renamed)).toBe(before);
  });
});

describe('Wave 5 · Obsidian sync and rename events', () => {
  it.each(['advanced', 'unchanged'])('P1-04 · invalidates a same-size peer edit with %s mtime', async stamp => {
    const f = await pluginVault();
    const { adapter, cache } = await f.open();
    const [loaded] = (await adapter.loadWorkspace()).boards;
    await adapter.saveBoard(updateJudgmentNote(loaded, 'n', 'self'));
    const savedStamp = { ...f.original.stat };
    expect(adapter.peekCachedWorkspace()?.boards[0].judgmentNotes[0].text).toBe('self');
    const peer = f.raw()!.replaceAll('self', 'peer');
    expect(bytes(peer)).toBe(savedStamp.size);
    f.write(f.original, peer, stamp === 'unchanged');
    await act(async () => f.vault.trigger('modify', f.original));
    // Check the saved stamp first. Looking up a newer mtime can itself evict the stale entry.
    expect.soft(cache.get(path, savedStamp)?.board.judgmentNotes[0].text).not.toBe('self');
    expect.soft(adapter.peekCachedWorkspace()?.boards[0].judgmentNotes[0].text).not.toBe('self');
    expect((await adapter.loadWorkspace()).boards[0].judgmentNotes[0].text).toBe('peer');
  });

  it('P1-05 · manual refresh re-reads an already mounted clean board even without a watcher event', async () => {
    const f = await pluginVault();
    const pane = await f.open();
    expect(pane.note()).toBe('original');
    f.vault.read.mockClear();
    f.write(f.original, markdown(board(synced)));
    await act(async () => pane.view.refresh());
    await advance(500);
    expect.soft(f.vault.read).toHaveBeenCalledWith(f.original);
    expect(pane.note()).toBe(synced);
  });

  it('P1-05 · modify updates the clean leaf and preserves an unsaved edit in its sibling', async () => {
    const f = await pluginVault();
    const clean = await f.open();
    const dirty = await f.open();
    expect(clean.note()).toBe('original');
    await dirty.edit('LOCAL DRAFT');
    f.write(f.original, markdown(board(synced)));
    await act(async () => f.vault.trigger('modify', f.original));
    await advance(500);
    expect.soft(clean.note()).toBe(synced);
    expect.soft(dirty.note()).toBe('LOCAL DRAFT');
    expect(f.disk().judgmentNotes[0].text).toBe(synced);
  });

  it('P1-05 · modify recovers an open read-only leaf when sync repairs its Markdown', async () => {
    const f = await pluginVault('# broken storyboard');
    const pane = await f.open();
    expect(pane.el.textContent).toContain('Read-only recovery mode');
    f.write(f.original, markdown(board(synced)));
    await act(async () => f.vault.trigger('modify', f.original));
    await advance(500);
    expect.soft(pane.note()).toBe(synced);
    expect(pane.el.textContent).not.toContain('Read-only recovery mode');
  });

  it('P1-07 · moving an image folder invalidates cached paths and reconciles both assets on save', async () => {
    const seed = board();
    seed.items[0] = {
      ...seed.items[0], sourceKind: 'screenshot', thumbnailAsset: 'Docs/A.png',
      screenshotData: { imageAsset: 'Docs/B.png', caption: 'Second image' },
    };
    const f = await pluginVault(markdown(seed));
    f.put('Docs/A.png', 'thumbnail');
    f.put('Docs/B.png', 'screenshot');
    const { adapter, cache } = await f.open();
    const [loaded] = (await adapter.loadWorkspace()).boards;
    expect(cache.get(path, f.original.stat)?.board.items[0].thumbnailAsset).toBe('Docs/A.png');
    for (const name of ['A.png', 'B.png']) {
      const image = f.files.get('Docs/' + name)!;
      f.files.delete(image.path);
      image.path = 'Docs2/' + name;
      f.files.set(image.path, image);
    }
    await act(async () => f.vault.trigger('rename', Object.assign(new TFolder(), { path: 'Docs2' }), 'Docs'));
    const moved = { thumbnailAsset: 'Docs2/A.png', screenshotData: { imageAsset: 'Docs2/B.png' } };
    const cached = cache.get(path, f.original.stat);
    if (cached) expect.soft(cached.board.items[0]).toMatchObject(moved);
    await adapter.saveBoard(moveNode(loaded, 'c', 5, 1));
    expect(f.disk().items[0]).toMatchObject({ x: 5, ...moved });
  });
});

it('P1-04 · keeps both caches through an async write echo, then invalidates an immediate same-size peer edit', async () => {
  const f = await pluginVault();
  const { adapter, cache } = await f.open();
  const [loaded] = (await adapter.loadWorkspace()).boards;
  const evict = vi.spyOn(adapter.getLayoutCache()!, 'evict');
  f.vault.process = async (file, update) => {
    const next = update(f.raw(file.path)!);
    await Promise.resolve();
    f.write(file, next);
    f.vault.trigger('modify', file);
    return next;
  };

  await adapter.saveBoard(updateJudgmentNote(loaded, 'n', 'self'));
  expect(adapter.peekCachedWorkspace()?.boards[0].judgmentNotes[0].text).toBe('self');
  expect(evict).not.toHaveBeenCalled();

  const peer = f.raw()!.replaceAll('self', 'peer');
  expect(bytes(peer)).toBe(f.original.stat.size);
  f.write(f.original, peer, true);
  f.vault.trigger('modify', f.original);
  expect(cache.get(path, f.original.stat)).toBeNull();
  expect(evict).toHaveBeenCalledWith('b');
});
