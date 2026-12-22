// @vitest-environment happy-dom
import { TFile, WorkspaceLeaf, type App as ObsidianApp, type PluginManifest } from 'obsidian';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import * as rubberHose from '../src/core/rubberHoseBridge';
import {
  addVaultLinkItem, deleteNode, demoteBoardItemToInbox, moveNode, promoteInboxItemToBoard, updateJudgmentNote,
} from '../src/core/store';
import { StoryboardBoardCache } from '../src/core/storyboardBoardCache';
import { parseBoardFromMarkdown, serializeAndValidateBoardToMarkdown } from '../src/core/storyboardMarkdown';
import type { BoardDocument, InboxItem } from '../src/core/types';
import InspirationStoryboardPlugin from '../src/obsidian/main';
import { StoryboardView, VIEW_TYPE_STORYBOARD } from '../src/obsidian/StoryboardView';
import {
  createObsidianVaultAdapter, type ObsidianStoryboardSettings, type ObsidianVaultHost,
} from '../src/obsidian/vaultAdapter';
import { boardWithIds, memoryVault } from './propertyFixtures';

vi.mock('obsidian', async () => ({
  ...await import('./obsidianMock'),
  Plugin: class {
    constructor(readonly app: ObsidianApp, readonly manifest: PluginManifest) {}
    addRibbonIcon() {}
    addCommand() {}
    addSettingTab() {}
    registerView() {}
    registerEvent() {}
  },
  PluginSettingTab: class {},
  FuzzySuggestModal: class {},
  Setting: class {},
  requestUrl: vi.fn(),
  FileView: class {
    readonly contentEl: HTMLElement;
    constructor(readonly leaf: { contentEl: HTMLElement }) { this.contentEl = leaf.contentEl; }
  },
  TFile: class {},
  TFolder: class {},
  WorkspaceLeaf: class {},
  MarkdownView: class {},
  Notice: class { constructor(message: string) { throw new Error(message); } },
}));

type Vault = ReturnType<typeof memoryVault>;
const alphaPath = 'Storyboard/alpha.storyboard.md';
const bPath = 'Storyboard/B.storyboard.md';
const note = { id: 'n', x: 0, y: 300, width: 260, text: 'Original note' };
const caption = { id: 'caption', x: 300, y: 200, fontSize: 24, text: 'Frame' };
const pin = (id = 'pin', notes = 'ONLY COPY'): InboxItem => ({
  id, title: 'Pin', sourceKind: 'other', tags: [], createdAt: '2026-12-22', notes,
});

function alpha(text = note.text): BoardDocument {
  return {
    ...boardWithIds('card'), id: 'alpha', slug: 'alpha', title: 'Alpha',
    texts: [caption], judgmentNotes: [{ ...note, text }],
  };
}

function boardB(): BoardDocument {
  const board = boardWithIds('c');
  board.items[0].notes = 'BOARD_COPY';
  return { ...board, id: 'b', slug: 'b', title: 'B', judgmentNotes: [{ ...note, text: 'zero' }] };
}

function twoBoards() {
  const vault = memoryVault(alphaPath, alpha());
  vault.files.set('Storyboard/beta.storyboard.md', serializeAndValidateBoardToMarkdown({
    ...boardWithIds(), id: 'beta', slug: 'beta', title: 'Beta',
  }));
  return vault;
}

function read(vault: Vault, path = alphaPath) {
  const raw = vault.files.get(path);
  if (raw === undefined) throw new Error('Missing ' + path);
  const parsed = parseBoardFromMarkdown(raw);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed;
}

const ids = (rows: { id: string }[]) => rows.map(row => row.id);
const singlePane = (vault: Vault, singleFilePath = bPath) =>
  createObsidianVaultAdapter(vault.host, { singleFilePath });

function gate() {
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const pending = new Promise<void>(resolve => { release = resolve; });
  return { entered, release, wait() { enter(); return pending; } };
}

function pauseNextWrite(host: ObsidianVaultHost, failure?: Error) {
  const write = gate();
  const processFile = host.processFile;
  vi.spyOn(host, 'processFile').mockImplementationOnce(async (file, update) => {
    await write.wait();
    if (failure) throw failure;
    return processFile(file, update);
  });
  return write;
}

function linkedVault() {
  const board = addVaultLinkItem({ ...alpha('zero'), items: [] }, 'Docs/A.md', { x: 0, y: 0 }).board;
  const vault = memoryVault(alphaPath, board);
  const listeners = new Set<(from: string, to: string) => void>();
  vault.host.subscribeVaultRename = listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const rename = (to: string) => {
    vault.host.boardCache?.renamePath('Docs', to);
    for (const listener of listeners) listener('Docs', to);
  };
  return { ...vault, rename };
}

describe('Wave 2 · board saves and Inbox actions in a pane', () => {
  let container: HTMLElement;
  let root: Root | undefined;
  let view: StoryboardView | undefined;
  let plugin: InspirationStoryboardPlugin | undefined;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(760);
    container = document.body.appendChild(document.createElement('div'));
  });

  async function unmount() {
    await act(async () => { root?.unmount(); });
    root = undefined;
  }

  afterEach(async () => {
    await unmount();
    await act(async () => { await view?.onClose(); });
    view = undefined;
    plugin?.onunload();
    plugin = undefined;
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function mount(adapter: ReturnType<Vault['pane']>, singleFileMode = false) {
    root = createRoot(container);
    await act(async () => root!.render(<App adapter={adapter} disableHashSync singleFileMode={singleFileMode} />));
  }

  function one<T extends HTMLElement = HTMLElement>(selector: string) {
    const el = container.querySelector<T>(selector);
    if (!el) throw new Error('Missing ' + selector);
    return el;
  }

  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const click = (selector: string) => act(async () => one(selector).click());
  const dispatch = (target: EventTarget, event: Event) => act(async () => { target.dispatchEvent(event); });
  const key = (key: string, mods: KeyboardEventInit = {}) => dispatch(one('.sb-app-shell'),
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods }));
  const undo = () => key('z', { metaKey: true });
  const noteText = () => one<HTMLTextAreaElement>('.sb-judgment-input').value;
  const hasCard = () => Boolean(container.querySelector('[data-node-id="card"]'));
  const inboxLabel = () => one('button[aria-label^="Inbox ("]').getAttribute('aria-label');

  async function input(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
    const proto = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, text);
    await dispatch(field, new Event('input', { bubbles: true }));
  }

  async function editNote(text: string) {
    await click('.sb-judgment-input');
    await input(one<HTMLTextAreaElement>('.sb-note-inspector-input'), text);
    await click('[aria-label="Close note inspector"]');
    expect(noteText()).toBe(text);
  }

  async function dragCaption() {
    const scale = Number(one('.sb-world').style.getPropertyValue('--canvas-scale'));
    expect(scale).toBeGreaterThan(0);
    const pointer = (target: EventTarget, type: string, x: number) => dispatch(target, new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', isPrimary: true,
      button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: 210,
    }));
    await pointer(one('[data-free-text-id="caption"]'), 'pointerdown', 310);
    await pointer(window, 'pointermove', 310 + 100 * scale);
    await pointer(window, 'pointerup', 310 + 100 * scale);
  }

  async function trashAlpha() {
    await click('[data-active-board-more]');
    await click('[aria-label="Move board to Trash"]');
    await click('[aria-label="Confirm delete Alpha"]');
  }

  async function promotePin() {
    await key('i');
    await click('[data-inbox-item="pin"] .sb-pocket-pin');
  }

  it('P0-05 · blocks Promote on an in-flight conflict and protects both originals on close', async () => {
    const vault = memoryVault(alphaPath, alpha('zero'), [pin()]);
    await mount(vault.pane());
    vault.files.set(alphaPath, serializeAndValidateBoardToMarkdown(alpha('PEER')));
    const write = pauseNextWrite(vault.host);
    await editNote('MINE');
    await advance(380);
    await write.entered;
    await promotePin();
    await act(async () => write.release());

    const copies = () => {
      const { board } = read(vault);
      return { note: board.judgmentNotes[0].text, board: ids(board.items), inbox: vault.host.getSettings().inbox };
    };
    const safe = { note: 'PEER', board: ['card'], inbox: [pin()] };
    expect.soft(copies(), 'after the conflicting save').toEqual(safe);
    await unmount();
    expect(copies(), 'after closing the pane').toEqual(safe);
  });

  it('P0-06 · keeps a pending note and the demotion past debounce and the next edit', async () => {
    const vault = memoryVault(alphaPath, alpha());
    await mount(vault.pane());
    await editNote('UNRELATED_EDIT');
    await click('[data-source-peel="card"]');
    await advance(440);

    const state = () => {
      const { board } = read(vault);
      return {
        cards: ids(board.items), inbox: ids(vault.host.getSettings().inbox), note: board.judgmentNotes[0].text,
        visibleCard: hasCard(), visibleNote: noteText(),
      };
    };
    const expected = { cards: [], inbox: ['card'], note: 'UNRELATED_EDIT', visibleCard: false, visibleNote: 'UNRELATED_EDIT' };
    expect.soft(state(), 'after debounce').toEqual(expected);
    await dragCaption();
    expect(read(vault).board.texts?.[0].x).toBe(400);
    expect(state(), 'after moving the caption').toEqual(expected);
  });

  it.each(['pending', 'queued'])('P0-06 · Demote retries a superseded flush with a newer %s save', async newer => {
    const vault = memoryVault(alphaPath, alpha());
    const adapter = vault.pane();
    const demote = vi.spyOn(adapter, 'demoteToInbox');
    await mount(adapter);
    const write = pauseNextWrite(vault.host);
    await editNote('FIRST');
    await advance(380);
    await write.entered;
    await editNote('SUPERSEDED');
    await click('[data-source-peel="card"]');
    await editNote('LATEST');
    if (newer === 'queued') await advance(380);
    expect(demote).not.toHaveBeenCalled();
    await act(async () => write.release());

    expect(demote).toHaveBeenCalledTimes(1);
    expect(read(vault).board.judgmentNotes[0].text).toBe('LATEST');
    expect(read(vault).board.items).toEqual([]);
    expect(ids(vault.host.getSettings().inbox)).toEqual(['card']);
    expect(hasCard()).toBe(false);
  });

  it('P0-07 · rolls back a failed demotion including Undo and keeps the card on the next save', async () => {
    const vault = memoryVault(alphaPath, alpha());
    await mount(vault.pane());
    const save = vi.spyOn(vault.host, 'saveSettings').mockRejectedValue(new Error('Inbox quota full'));
    await click('[data-source-peel="card"]');
    expect(save).toHaveBeenCalled();
    expect(ids(read(vault).board.items)).toEqual(['card']);
    expect(vault.host.getSettings().inbox).toEqual([]);
    expect.soft({
      board: hasCard(), inbox: inboxLabel(), undoDisabled: one<HTMLButtonElement>('button[aria-label^="Undo "]').disabled,
    }).toEqual({ board: true, inbox: 'Inbox (0)', undoDisabled: true });

    await dragCaption();
    const { board } = read(vault);
    expect(board.texts?.[0].x).toBe(400);
    expect(ids(board.items)).toEqual(['card']);
    expect(vault.host.getSettings().inbox).toEqual([]);
  });

  it('P0-09 · Cmd+Z and Cmd+Shift+Z move the one copy between the board and Inbox', async () => {
    const vault = memoryVault(alphaPath, alpha());
    await mount(vault.pane());
    const copies = () => ({
      board: ids(read(vault).board.items), inbox: ids(vault.host.getSettings().inbox),
      visibleCard: hasCard(), visibleInbox: inboxLabel(),
    });
    const inInbox = { board: [], inbox: ['card'], visibleCard: false, visibleInbox: 'Inbox (1)' };
    await click('[data-source-peel="card"]');
    expect(copies()).toEqual(inInbox);
    await undo();
    expect.soft(copies(), 'Undo').toEqual({ board: ['card'], inbox: [], visibleCard: true, visibleInbox: 'Inbox (0)' });
    await key('Z', { metaKey: true, shiftKey: true });
    expect(copies(), 'Redo').toEqual(inInbox);
  });

  it('P0-10 · keeps a concurrent deletion when Promote finishes', async () => {
    const seed = alpha();
    // Peeling a Vault link deletes it outright instead of sending it to the Inbox.
    seed.items[0].vaultLink = { path: 'a.md' };
    const vault = memoryVault(alphaPath, seed, [pin()]);
    await mount(vault.pane());
    const write = pauseNextWrite(vault.host);
    await promotePin();
    await write.entered;
    await key('Escape');
    await click('[data-source-peel="card"]');
    expect(hasCard()).toBe(false);
    await act(async () => write.release());
    await advance(440);
    expect(vault.host.getSettings().inbox).toEqual([]);
    expect.soft(read(vault).board.items).toMatchObject([{ id: 'pin', notes: 'ONLY COPY' }]);
    expect(hasCard()).toBe(false);
  });

  it.each([
    { action: 'Promote', cards: ['c', 'pin'], inbox: [] },
    { action: 'Demote', cards: [], inbox: ['c'] },
    { action: 'Undo Demote', cards: ['c'], inbox: [] },
  ])('P0-10 · $action keeps a peer note and a concurrent deletion without texts or strokes', async ({ action, cards, inbox }) => {
    const seed = boardB();
    seed.items.push({ ...boardWithIds('card').items[0], x: 360, vaultLink: { path: 'a.md' } });
    const vault = memoryVault(bPath, seed, action === 'Promote' ? [pin()] : []);
    await mount(vault.pane());
    if (action === 'Undo Demote') await click('[data-source-peel="c"]');
    const peer = updateJudgmentNote(read(vault, bPath).board, 'n', 'PEER_NOTE');
    vault.files.set(bPath, serializeAndValidateBoardToMarkdown(peer));
    expect(noteText()).toBe('zero');
    const write = pauseNextWrite(vault.host);
    if (action === 'Promote') await promotePin();
    else if (action === 'Demote') await click('[data-source-peel="c"]');
    else await undo();
    await write.entered;
    if (action === 'Promote') await key('Escape');
    await click('[data-source-peel="card"]');
    expect(hasCard()).toBe(false);
    await act(async () => write.release());
    await advance(440);

    const { board } = read(vault, bPath);
    expect(ids(board.items)).toEqual(cards);
    expect(ids(vault.host.getSettings().inbox)).toEqual(inbox);
    expect(board.judgmentNotes[0].text).toBe('PEER_NOTE');
    expect(noteText()).toBe('PEER_NOTE');
  });

  // Open the view registered by onload so each new pane gets a real adapter
  // backed by the same plugin-created Vault host.
  async function loadPlugin(vault: Vault, path: string) {
    const files = new Map([...vault.files.keys()].map(name =>
      [name, Object.assign(new TFile(), { path: name, extension: 'md' })]));
    const app = {
      workspace: { on: vi.fn() },
      vault: {
        configDir: '.obsidian', adapter: { getResourcePath: (name: string) => name },
        getAbstractFileByPath: (name: string) => files.get(name) ?? null,
        read: (target: TFile) => vault.host.readFile(target),
        process: (target: TFile, update: (raw: string) => string) => vault.host.processFile(target, update),
      },
    };
    plugin = new InspirationStoryboardPlugin(app as unknown as ObsidianApp, { id: 'storyboard' } as PluginManifest);
    plugin.loadData = async () => structuredClone(vault.host.getSettings());
    plugin.saveData = data => vault.host.saveSettings(structuredClone(data));
    const registration = vi.spyOn(plugin, 'registerView');
    await plugin.onload();
    const createView = registration.mock.calls.find(([type]) => type === VIEW_TYPE_STORYBOARD)![1];
    const open = async () => {
      const contentEl = Object.assign(container, {
        empty() { container.replaceChildren(); },
        createDiv({ cls }: { cls: string }) {
          return container.appendChild(Object.assign(document.createElement('div'), { className: cls }));
        },
      });
      const pane = createView(Object.assign(new WorkspaceLeaf(), { contentEl }));
      if (!(pane instanceof StoryboardView)) throw new Error('Expected a StoryboardView');
      view = pane;
      await act(async () => {
        await pane.onOpen();
        await pane.onLoadFile(files.get(path)!);
      });
      await advance(100);
      return pane;
    };
    return { plugin, open, files };
  }

  it('P0-11 · persists both a demotion and a folder change made during saveData', async () => {
    const vault = memoryVault(bPath, boardB(), [pin('p')]);
    const { plugin, open } = await loadPlugin(vault, bPath);
    await open();
    const first = gate();
    const saveData = plugin.saveData;
    // Obsidian serializes the bytes it receives. A later call can still contain stale settings.
    let writes = Promise.resolve();
    plugin.saveData = (next: ObsidianStoryboardSettings) => {
      const snapshot = structuredClone(next);
      writes = writes.then(async () => {
        await first.wait();
        await saveData(snapshot);
      });
      return writes;
    };
    await click('[data-source-peel="c"]');
    await first.entered;
    await act(async () => {
      const change = plugin.persistSettings({ ...plugin.settings, boardsFolder: 'CustomBoards' });
      first.release();
      await change;
      await writes;
    });
    const data = vault.host.getSettings();
    expect(read(vault, bPath).board.items).toEqual([]);
    expect(data.boardsFolder).toBe('CustomBoards');
    expect(ids(data.inbox).sort()).toEqual(['c', 'p']);
  });

  it('P0-12 · preserves the peer note when a folder rename lands at the hot-open handoff', async () => {
    const vault = linkedVault();
    const file = { path: alphaPath, stat: { mtime: 1, size: new TextEncoder().encode(vault.files.get(alphaPath)).length } };
    vault.host.boardCache = new StoryboardBoardCache();
    vault.host.getFileByPath = path => path === alphaPath ? file : null;
    await singlePane(vault, alphaPath).loadWorkspace();
    // Sync replaced the bytes before Obsidian refreshed the file stamp.
    const peer = updateJudgmentNote(read(vault).board, 'n', 'PEER_NOTE');
    vault.files.set(alphaPath, serializeAndValidateBoardToMarkdown(peer));
    const adapter = singlePane(vault, alphaPath);
    const revalidate = adapter.revalidateWorkspace;
    let candidate: string | undefined;
    adapter.revalidateWorkspace = async canApply => {
      const fresh = await revalidate(canApply);
      candidate = fresh?.workspace.boards[0].judgmentNotes[0].text;
      vault.rename('NewDocs');
      return fresh;
    };
    await mount(adapter, true);
    expect(noteText()).toBe('zero');
    await advance(100);
    expect(candidate).toBe('PEER_NOTE');
    const { board } = read(vault);
    expect(board.items[0].vaultLink?.path).toBe('NewDocs/A.md');
    expect(board.judgmentNotes[0].text).toBe('PEER_NOTE');
  });

  it('P0-13 · onClose waits for a slow write of the pending note', async () => {
    const vault = memoryVault(alphaPath, alpha('zero'));
    const { open } = await loadPlugin(vault, alphaPath);
    const pane = await open();
    await editNote('UNSAVED_DRAFT');
    const write = pauseNextWrite(vault.host);
    let atClose!: Promise<string>;
    await act(async () => {
      atClose = pane.onClose().then(() => read(vault).board.judgmentNotes[0].text);
      view = undefined;
    });
    await write.entered;
    await act(async () => {
      write.release();
      await atClose;
    });
    expect(read(vault).board.judgmentNotes[0].text, 'eventual write').toBe('UNSAVED_DRAFT');
    expect(await atClose, 'disk when onClose resolved').toBe('UNSAVED_DRAFT');
  });

  it.each(['close', 'reopen after EIO'])('P0-13 · switches to B immediately but waits for A on %s', async action => {
    const vault = memoryVault(alphaPath, alpha('A'));
    vault.files.set(bPath, serializeAndValidateBoardToMarkdown(boardB()));
    const { open, files } = await loadPlugin(vault, alphaPath);
    const pane = await open();
    await editNote('UNSAVED_DRAFT');
    const write = pauseNextWrite(vault.host, action === 'close' ? undefined : new Error('EIO'));
    const fileA = files.get(alphaPath)!;
    const fileB = files.get(bPath)!;
    let switching!: Promise<void>;
    await act(async () => {
      switching = pane.onUnloadFile(fileA).then(() => pane.onLoadFile(fileB));
    });
    await write.entered;
    await advance(100);
    const diskNotes = () => [alphaPath, bPath].map(path => read(vault, path).board.judgmentNotes[0].text);
    let finishing!: Promise<void>;
    let diskAtFinish: string[] | undefined;
    try {
      expect(pane.getCurrentFilePath()).toBe(bPath);
      expect(noteText()).toBe('zero');
      expect(diskNotes()).toEqual(['A', 'zero']);
      await switching;

      if (action === 'close') await editNote('B_DRAFT');
      await act(async () => {
        if (action === 'close') {
          finishing = pane.onClose();
          view = undefined;
        } else {
          await pane.onUnloadFile(fileB);
          finishing = pane.onLoadFile(fileA);
        }
        finishing = finishing.then(() => { diskAtFinish = diskNotes(); });
      });
      expect(diskAtFinish, 'A is still writing').toBeUndefined();
    } finally {
      await act(async () => {
        write.release();
        await switching;
        await finishing;
      });
    }

    if (action === 'close') {
      expect(diskAtFinish).toEqual(['UNSAVED_DRAFT', 'B_DRAFT']);
    } else {
      expect(diskAtFinish).toEqual(['A', 'zero']);
      await advance(100);
      expect(pane.getCurrentFilePath()).toBe(alphaPath);
      expect(noteText()).toBe('UNSAVED_DRAFT');
    }
  });

  it('P0-13 · a new StoryboardView can recover the draft after a close-time write failure', async () => {
    const vault = memoryVault(alphaPath, alpha('zero'));
    const { open } = await loadPlugin(vault, alphaPath);
    const pane = await open();
    await editNote('UNSAVED_DRAFT');
    const failed = vi.spyOn(vault.host, 'processFile').mockRejectedValue(new Error('EIO'));
    await act(async () => {
      // Whether close reports the error or handles it, the next pane needs the draft.
      await Promise.allSettled([pane.onClose()]);
      view = undefined;
    });
    expect(failed).toHaveBeenCalled();
    failed.mockRestore();
    await open();
    const drafts = Array.from(container.querySelectorAll('textarea, pre'), el =>
      el instanceof HTMLTextAreaElement ? el.value : el.textContent);
    expect(drafts).toContain('UNSAVED_DRAFT');
  });

  it('P0-14 · Trash followed by Undo restores the edit still inside the debounce', async () => {
    const vault = twoBoards();
    await mount(vault.pane());
    await editNote('PENDING_NOTE');
    await trashAlpha();
    expect(vault.files.has(alphaPath)).toBe(false);
    await undo();
    await advance(440);
    expect({ disk: read(vault).board.judgmentNotes[0].text, visible: noteText() })
      .toEqual({ disk: 'PENDING_NOTE', visible: 'PENDING_NOTE' });
  });

  it('P0-14 · a note typed during restore survives completion and a caption move', async () => {
    const vault = twoBoards();
    await mount(vault.pane());
    await trashAlpha();
    expect(vault.files.has(alphaPath)).toBe(false);
    const restore = gate();
    const create = vault.host.createFile;
    vi.spyOn(vault.host, 'createFile').mockImplementationOnce(async (path, raw) => {
      await restore.wait();
      return create(path, raw);
    });
    await undo();
    await restore.entered;
    await editNote('EDITED_DURING_RESTORE');
    await act(async () => restore.release());
    expect.soft(noteText(), 'after restore').toBe('EDITED_DURING_RESTORE');
    await dragCaption();
    await advance(440);
    const { board } = read(vault);
    expect(board.texts?.[0].x).toBe(400);
    expect(board.judgmentNotes[0].text).toBe('EDITED_DURING_RESTORE');
  });

  it('P0-15 · renaming Alpha and moving a caption preserves the peer note in the renamed file', async () => {
    const vault = memoryVault(alphaPath, alpha('zero'));
    await mount(vault.pane());
    const peer = vault.pane();
    const [board] = (await peer.loadWorkspace()).boards;
    await peer.saveBoard(updateJudgmentNote(board, 'n', 'THEIRS'));
    await click('[data-active-board-more]');
    await click('[aria-label="Rename board"]');
    await input(one<HTMLInputElement>('[aria-label="Rename board title"]'), 'RenamedAlpha');
    await click('.sb-hose-ctx-rename button[type="submit"]');
    const renamed = 'Storyboard/RenamedAlpha.storyboard.md';
    expect(read(vault, renamed).board.judgmentNotes[0].text).toBe('THEIRS');
    await dragCaption();
    const saved = read(vault, renamed).board;
    expect(saved.title).toBe('RenamedAlpha');
    expect(saved.texts?.[0].x).toBe(400);
    expect(saved.judgmentNotes[0].text).toBe('THEIRS');
  });

  it('P1-02 · never retries a failed save for trashed Alpha during unmount', async () => {
    const vault = twoBoards();
    const adapter = vault.pane();
    const save = vi.spyOn(adapter, 'saveBoard');
    await mount(adapter);
    const write = pauseNextWrite(vault.host, new Error('transient'));
    await dragCaption();
    await write.entered;
    await trashAlpha();
    await act(async () => write.release());
    expect(vault.files.has(alphaPath)).toBe(false);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: 'alpha' }));
    save.mockClear();
    await unmount();
    expect([...vault.files.keys()].filter(path => /\/alpha\.storyboard\.md$/i.test(path))).toEqual([]);
    expect(save.mock.calls.map(([board]) => board.id)).not.toContain('alpha');
  });

  it('P1-06 · persists a folder rename during the first read even without another edit', async () => {
    const vault = linkedVault();
    const loading = gate();
    const readFile = vault.host.readFile;
    vi.spyOn(vault.host, 'readFile').mockImplementationOnce(async file => {
      const raw = await readFile(file);
      await loading.wait();
      return raw;
    });
    await mount(singlePane(vault, alphaPath), true);
    await loading.entered;
    await act(async () => {
      vault.rename('Docs2');
      loading.release();
    });
    expect(one('.vault-note-path').textContent).toBe('Docs2/A.md');
    await unmount();
    expect(read(vault).board.items[0].vaultLink?.path).toBe('Docs2/A.md');
  });
});

describe('Wave 2 · durable Inbox transfers', () => {
  it('P0-08 · keeps c on the board through external sync and a failed Inbox write', async () => {
    const vault = memoryVault(bPath, boardB());
    const adapter = singlePane(vault);
    await adapter.loadWorkspace();
    const saving = gate();
    vault.host.saveSettings = async () => {
      await saving.wait();
      throw new Error('disk full');
    };
    const demotion = adapter.demoteToInbox('c', 'b');
    await saving.entered;
    const { board } = read(vault, bPath);
    vault.files.set(bPath, serializeAndValidateBoardToMarkdown(board, { userNotes: 'from sync' }));
    saving.release();
    await expect(demotion).rejects.toBeInstanceOf(Error);
    expect.soft(board.items, 'while Inbox write was pending').toMatchObject([{ id: 'c', notes: 'BOARD_COPY' }]);
    const synced = read(vault, bPath);
    expect(synced.userNotes).toBe('from sync');
    expect(vault.host.getSettings().inbox).toEqual([]);
    expect(synced.board.items, 'after the failure').toMatchObject([{ id: 'c', notes: 'BOARD_COPY' }]);
  });

  it('P0-08 · has a durable Inbox copy before attempting a board removal that fails', async () => {
    const vault = memoryVault(bPath, boardB());
    const adapter = singlePane(vault);
    await adapter.loadWorkspace();
    const persist = vault.host.saveSettings;
    let persisted: InboxItem[] = [];
    vault.host.saveSettings = async next => {
      await persist(next);
      persisted = structuredClone(next.inbox);
    };
    const processFile = vault.host.processFile;
    let inboxAtRemoval: InboxItem[] | undefined;
    vault.host.processFile = (file, update) => processFile(file, raw => {
      const next = update(raw);
      const parsed = parseBoardFromMarkdown(next);
      if (parsed.ok && !parsed.board.items.some(item => item.id === 'c')) {
        inboxAtRemoval = persisted;
        throw new Error('Board write failed');
      }
      return next;
    });
    await expect(adapter.demoteToInbox('c', 'b')).rejects.toBeInstanceOf(Error);
    const durable = [...read(vault, bPath).board.items, ...persisted];
    expect(durable).toContainEqual(expect.objectContaining({ id: 'c', notes: 'BOARD_COPY' }));
    expect(inboxAtRemoval).toMatchObject([{ id: 'c', notes: 'BOARD_COPY' }]);
  });

  describe.each(['store', 'adapter'])('P0-09 · %s with duplicate Inbox IDs', layer => {
    async function transfer(action: 'promote' | 'demote', inbox: InboxItem[]) {
      const board = boardB();
      if (layer === 'store') {
        return action === 'promote'
          ? promoteInboxItemToBoard(inbox, board, 'p', { x: 10, y: 10 })
          : demoteBoardItemToInbox(inbox, board, 'c');
      }
      const vault = memoryVault(bPath, board, inbox);
      const adapter = singlePane(vault);
      await adapter.loadWorkspace();
      if (action === 'promote') await adapter.promoteInbox('p', 'b', 10, 10);
      else await adapter.demoteToInbox('c', 'b');
      return { board: read(vault, bPath).board, inbox: vault.host.getSettings().inbox };
    }

    it('promotes only the first p and keeps the second note in the Inbox', async () => {
      const result = await transfer('promote', [pin('p', 'FIRST_COPY'), pin('p', 'SECOND_UNIQUE_NOTE')]);
      expect(result.board.items.map(item => item.notes).sort()).toEqual(['BOARD_COPY', 'FIRST_COPY']);
      expect(result.inbox).toMatchObject([{ notes: 'SECOND_UNIQUE_NOTE' }]);
    });

    it('demotes c without replacing an existing Inbox note with the same ID', async () => {
      const result = await transfer('demote', [pin('c', 'EXISTING_INBOX_USER_NOTE')]);
      expect(result.board.items).toEqual([]);
      expect(result.inbox.map(item => item.notes).sort()).toEqual(['BOARD_COPY', 'EXISTING_INBOX_USER_NOTE']);
    });
  });
});

describe('Wave 2 · pane baselines and file paths', () => {
  it('P0-23 · deleteNode retains each untouched collection for subsequent edits', () => {
    const board = boardB();
    const withoutCard = deleteNode(board, 'c');
    expect(withoutCard.items).toEqual([]);
    expect(withoutCard.aiNotes).toBe(board.aiNotes);
    expect(withoutCard.judgmentNotes).toBe(board.judgmentNotes);
    expect(withoutCard.connections).toBe(board.connections);
    const withoutNote = deleteNode(board, 'n');
    expect(withoutNote.items).toBe(board.items);
    expect(withoutNote.judgmentNotes).toEqual([]);
  });

  it('P0-23 · a deletion that changes all four collections keeps its original baseline across reload', async () => {
    const seed = boardB();
    seed.aiNotes.push({
      id: 'ai', sourceItemId: 'c', x: 100, y: 400, width: 300,
      breakdown: { sourceKind: 'other', keyTakeaway: 'Idea', tradeoff: '', whenToUse: '' },
    });
    seed.judgmentNotes.push({ ...note, id: 'linked', sourceItemId: 'c' });
    seed.connections.push({ id: 'edge', fromId: 'c', toId: 'ai' });
    const vault = memoryVault(bPath, seed);
    const adapter = singlePane(vault);
    const [initial] = (await adapter.loadWorkspace()).boards;
    const draft = deleteNode(initial, 'c');
    expect(draft.judgmentNotes[0]).toBe(initial.judgmentNotes[0]);
    const remote = updateJudgmentNote(read(vault, bPath).board, 'n', 'REMOTE_EDIT');
    vault.files.set(bPath, serializeAndValidateBoardToMarkdown(remote));
    await adapter.loadWorkspace();
    await adapter.saveBoard(draft);
    const { board } = read(vault, bPath);
    expect(board.items).toEqual([]);
    expect(board.connections).toEqual([]);
    expect(board.aiNotes[0].sourceItemId).toBeUndefined();
    expect(board.judgmentNotes[1].sourceItemId).toBeUndefined();
    expect(board.judgmentNotes[0].text).toBe('REMOTE_EDIT');
  });

  it('P0-23 · reloading cannot make a stale move overwrite a remote note', async () => {
    const vault = memoryVault(bPath, boardB());
    const adapter = singlePane(vault);
    const initial = await adapter.loadWorkspace();
    const draft = moveNode(initial.boards[0], 'c', 20, 1);
    const remote = updateJudgmentNote(read(vault, bPath).board, 'n', 'REMOTE_EDIT');
    vault.files.set(bPath, serializeAndValidateBoardToMarkdown(remote));
    const reload = await adapter.loadWorkspace();
    expect(reload.boards[0].judgmentNotes[0].text).toBe('REMOTE_EDIT');
    const [save] = await Promise.allSettled([adapter.saveBoard(draft)]);
    const { board } = read(vault, bPath);
    expect(board.judgmentNotes[0].text).toBe('REMOTE_EDIT');
    if (save.status === 'fulfilled') {
      expect(board.items).toMatchObject([{ id: 'c', x: 20 }]);
    } else {
      expect(save.reason).toBeInstanceOf(Error);
      expect(board).toEqual(remote);
    }
  });

  it('P0-23 · two queued moves and onSaveSuperseded retain the peer note', async () => {
    const vault = memoryVault(bPath, boardB());
    const paneA = singlePane(vault);
    const paneB = singlePane(vault);
    const [local] = (await paneA.loadWorkspace()).boards;
    const [peer] = (await paneB.loadWorkspace()).boards;
    await paneB.saveBoard(updateJudgmentNote(peer, 'n', 'PEER_NOTE'));
    expect(read(vault, bPath).board.judgmentNotes[0].text).toBe('PEER_NOTE');
    const s1 = moveNode(local, 'c', 10, 0);
    const s2 = moveNode(local, 'c', 20, 0);
    const p1 = paneA.saveBoard(s1).then(saved => {
      paneA.onSaveSuperseded(s1);
      return saved;
    });
    const p2 = paneA.saveBoard(s2);
    await Promise.all([p1, p2]);
    const { board } = read(vault, bPath);
    expect(board.items).toMatchObject([{ id: 'c', x: 20 }]);
    expect(board.judgmentNotes[0].text).toBe('PEER_NOTE');
  });

  it('P1-22 · after a rename mid-scan the next save writes to the moved B file', async () => {
    const vault = memoryVault(bPath, boardB());
    const otherPath = 'Storyboard/O.storyboard.md';
    const movedPath = 'Storyboard/Folder/B.storyboard.md';
    vault.files.set(otherPath, serializeAndValidateBoardToMarkdown({
      ...boardWithIds(), id: 'o', slug: 'o', title: 'O',
    }));
    const adapter = vault.pane();
    await adapter.loadWorkspace();
    const unsubscribe = adapter.subscribeVaultRename!(() => {});
    const readingO = gate();
    const readFile = vault.host.readFile;
    const paths: string[] = [];
    vault.host.readFile = async file => {
      const raw = await readFile(file);
      paths.push(file.path);
      if (file.path === otherPath) await readingO.wait();
      return raw;
    };
    const scan = adapter.loadWorkspace();
    await readingO.entered;
    expect(paths).toContain(bPath);
    await vault.host.renameFile!({ path: bPath }, movedPath);
    expect(adapter.getBoardFilePath('b')).toBe(movedPath);
    readingO.release();
    const workspace = await scan;
    unsubscribe();
    expect.soft(adapter.getBoardFilePath('b'), 'after the scan').toBe(movedPath);
    const board = workspace.boards.find(row => row.id === 'b')!;
    await expect(adapter.saveBoard(moveNode(board, 'c', 33, 2))).resolves.toMatchObject({ id: 'b' });
    expect(read(vault, movedPath).board.items).toMatchObject([{ id: 'c', x: 33, y: 2 }]);
    expect(vault.files.has(bPath)).toBe(false);
  });

  it('P1-22 · the fresh listing keeps D at the path vacated by B in the first pass', async () => {
    const vault = memoryVault(bPath, boardB());
    const cPath = 'Storyboard/C.storyboard.md';
    const dPath = 'Storyboard/D.storyboard.md';
    vault.files.set(dPath, serializeAndValidateBoardToMarkdown({
      ...boardWithIds('card'), id: 'd', slug: 'd', title: 'D',
    }));
    const adapter = vault.pane();
    const readFile = vault.host.readFile;
    vault.host.readFile = async file => {
      const raw = await readFile(file);
      if (file.path === dPath) {
        await vault.host.renameFile!({ path: bPath }, cPath);
        await vault.host.renameFile!({ path: dPath }, bPath);
      }
      return raw;
    };
    const { boards } = await adapter.loadWorkspace();
    expect(adapter.getBoardFilePath('b')).toBe(cPath);
    expect(adapter.getBoardFilePath('d')).toBe(bPath);
    await adapter.saveBoard(moveNode(boards.find(board => board.id === 'd')!, 'card', 42, 3));
    expect(read(vault, bPath).board.items).toMatchObject([{ id: 'card', x: 42, y: 3 }]);
    expect(read(vault, cPath).board).toEqual(boardB());
  });
});
