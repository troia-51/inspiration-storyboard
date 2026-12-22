// @vitest-environment happy-dom
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { StoryboardCanvas } from '../src/components/StoryboardCanvas';
import { shouldCommitHeightPatch } from '../src/core/boardSwitchCache';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { addConnection, addJudgmentNote, createBoard, deleteNode, moveNode } from '../src/core/store';
import { serializeAndValidateBoardToMarkdown } from '../src/core/storyboardMarkdown';
import { normalizeAssetPath, validateBoardDocument, type BoardDocument, type CanvasItem } from '../src/core/types';
import {
  createObsidianVaultAdapter, DEFAULT_OBSIDIAN_SETTINGS, type ObsidianVaultHost,
} from '../src/obsidian/vaultAdapter';

const stamp = '2026-12-20T08:00:00Z';
const board = (slug: string) => createBoard({ slug, title: slug, updatedAt: stamp });
const card = (id: string, y = 0): CanvasItem => ({
  id, title: id, sourceKind: 'other', x: 0, y, width: 260, createdAt: stamp, verdict: 'none', tags: [],
});
const longCaption = 'Keep the whole camera move and its edit notes together. '.repeat(22);
const connectedBoard = (slug: string, description: string): BoardDocument => ({
  ...board(slug), items: [{ ...card('post'), description }, card('reply', 1000)],
  connections: [{ id: 'link', fromId: 'post', toId: 'reply' }],
});

// Mock only the Obsidian host. Discovery, allocation, serialization, undo and the App
// use the production adapter. An occupied path is an error, just as in a real vault.
function vault(seed: Record<string, BoardDocument> = {}) {
  const files = new Map(Object.entries(seed).map(([path, doc]) => [path, serializeAndValidateBoardToMarkdown(doc)]));
  const folders = new Set<string>([...files.keys()].map(path => path.slice(0, path.lastIndexOf('/'))));
  let settings = structuredClone(DEFAULT_OBSIDIAN_SETTINGS);
  const renameListeners = new Set<(oldPath: string, newPath: string) => void>();
  function read(path: string) {
    const raw = files.get(path);
    if (raw === undefined) throw new Error('Missing file ' + path);
    return raw;
  }
  function create(path: string, raw: string) {
    if (files.has(path)) throw new Error('Occupied path ' + path);
    files.set(path, raw);
    return { path };
  }
  const host = {
    getSettings: () => settings,
    saveSettings: async next => { settings = structuredClone(next); },
    getMarkdownFiles: () => [...files.keys()].map(path => ({ path })),
    getFileByPath: path => files.has(path) ? { path } : null,
    readFile: async file => read(file.path),
    createFile: async (path, raw) => create(path, raw),
    processFile: async (file, update) => {
      const next = update(read(file.path));
      files.set(file.path, next);
      return next;
    },
    trashFile: async file => { files.delete(file.path); },
    exists: async path => files.has(path) || folders.has(path),
    ensureFolder: async path => { folders.add(path); },
    listProjectFolders: base => [...folders].filter(path => path.startsWith(base + '/'))
      .map(path => path.slice(base.length + 1).split('/')[0]),
    renameFile: async (file, path) => {
      const moved = create(path, read(file.path));
      files.delete(file.path);
      for (const listener of renameListeners) listener(file.path, path);
      return moved;
    },
    subscribeVaultRename: listener => {
      renameListeners.add(listener);
      return () => { renameListeners.delete(listener); };
    },
    getResourcePath: path => path,
    createBinary: vi.fn(),
    requestUrl: vi.fn(),
  } satisfies ObsidianVaultHost;
  return { adapter: createObsidianVaultAdapter(host), host, read };
}

describe('Round 23 · board measurements, camera and project navigation', () => {
  let host: HTMLElement;
  let root: Root;
  const heights = new Map<string, number>();
  type Notify = (entries: { target: Element }[]) => void;
  const observers = new Map<Element, Notify>();
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('sb-hose-carousel') ? 176 : 1000;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(760);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return heights.get(this.dataset.nodeWrapper ?? '') ?? 240;
    });
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly notify: Notify) {}
      observe(el: Element) { observers.set(el, this.notify); }
      disconnect() {
        for (const [el, notify] of observers) if (notify === this.notify) observers.delete(el);
      }
    });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    heights.clear();
    observers.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  function one<T extends Element = HTMLElement>(selector: string): T {
    const el = host.querySelector<T>(selector);
    if (!el) throw new Error('Missing rendered element ' + selector);
    return el;
  }
  const click = (selector: string) => act(async () => one(selector).click());
  const frame = () => act(async () => { vi.advanceTimersToNextFrame(); });
  // Includes the delayed full measurement (250ms) and the scroll fallback timers.
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(320); });
  const camera = () => one('.sb-world').style.transform;
  const active = () => one('[data-board-tab-slug][aria-current="page"]').dataset.boardTabSlug;
  function edgeY() {
    const path = one('.sb-edge-path').getAttribute('d');
    const start = path?.match(/^M\s*[-.\d]+[\s,]+([-.\d]+)/);
    assert(start, 'Expected an SVG move to the source anchor');
    return Number(start[1]);
  }
  const canvasProps = {
    editable: true, selectedItemId: null, inboxCount: 0, viewportCenterRef: { current: { x: 0, y: 0 } },
    onSelectItem: vi.fn(), onMoveNode: vi.fn(), onAddConnection: vi.fn(), onUpdateConnectionLabel: vi.fn(),
    onDeleteConnection: vi.fn(), onAddJudgmentNote: vi.fn(), onUpdateJudgmentNote: vi.fn(),
    onDeleteNode: vi.fn(), onToggleInbox: vi.fn(),
  };
  const show = (data: BoardDocument, key = 'pane') => act(async () => {
    root.render(createElement(StoryboardCanvas, { ...canvasProps, key, board: data }));
  });
  async function resizeCard(id: string, height: number) {
    heights.set(id, height);
    const target = one(`[data-node-wrapper="${id}"]`);
    const notify = observers.get(target);
    if (!notify) throw new Error('Card is not observed: ' + id);
    await act(async () => notify([{ target }]));
    await frame();
  }
  async function openWorkspace(seed: Record<string, BoardDocument> = {
    'Storyboard/alpha.storyboard.md': board('alpha'),
    'Storyboard/Film/beta.storyboard.md': board('beta'),
  }) {
    const { adapter } = vault(seed);
    await act(async () => root.render(createElement(App, { adapter, disableHashSync: true })));
    return adapter;
  }
  async function fill(selector: string, value: string) {
    const input = one<HTMLInputElement>(selector);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  async function scrollPage(index: number) {
    const port = one('.sb-hose-carousel');
    await act(async () => {
      const left = index * port.clientWidth;
      if (left !== port.scrollLeft) {
        port.dispatchEvent(new WheelEvent('wheel', { deltaX: left - port.scrollLeft, bubbles: true }));
      }
      port.scrollLeft = left;
      port.dispatchEvent(new Event('scroll'));
    });
    await frame();
    await act(async () => { port.dispatchEvent(new Event('scrollend')); });
  }

  it('opens an unvisited board with its own edge anchors before the first observer frame', async () => {
    heights.set('post', 640);
    await show(connectedBoard('alpha', longCaption));
    await frame();
    expect(edgeY()).toBe(646);
    heights.set('post', 240);
    await show(connectedBoard('beta', 'One take.'));
    expect(edgeY()).toBe(246); // 6px clearance below beta's card
  });

  it('invalidates a resized card on a visited board before drawing its cached edges', async () => {
    const a = connectedBoard('alpha', longCaption);
    heights.set('post', 640);
    await show(a);
    await frame();
    expect(edgeY()).toBe(646);
    await show({ ...board('beta'), items: [card('elsewhere')] });
    await frame();
    const wider = { ...a, items: a.items.map(n => n.id === 'post' ? { ...n, width: 740 } : n) };
    heights.set('post', 240);
    await show(wider);
    expect(edgeY()).toBe(246);
  });

  it.each<[string, Partial<CanvasItem>]>([
    ['path', { vaultLink: { path: 'Research/Reference material/Note.md' } }],
    ['tags', { tags: ['research', 'reference', 'storyboard'] }],
  ])('updates the edge anchor before paint after changing only the vault card %s', async (_, change) => {
    const a = connectedBoard('alpha', 'Preview');
    const post = { ...a.items[0], vaultLink: { path: 'Note.md' } };
    await show({ ...a, items: [post, a.items[1]] });
    await frame();
    expect(edgeY()).toBe(246);

    heights.set('post', 280);
    await show({ ...a, items: [{ ...post, ...change }, a.items[1]] });
    expect(edgeY()).toBe(286);
  });

  it('drops the last deleted note measurement before its generated ID is reused', async () => {
    const note = { text: longCaption, x: 0, y: 0 };
    const a = addJudgmentNote(board('alpha'), note);
    const id = a.judgmentNotes[0].id;
    heights.set(id, 640);
    await show(a);
    await frame();
    const empty = deleteNode(a, id);
    await show(empty);
    await settle();
    const parent = addJudgmentNote(empty, { ...note, id, text: 'New note' });
    expect(parent.judgmentNotes[0].id).toBe(id);
    const pair = addJudgmentNote(parent, { ...note, y: 1000 });
    heights.set(id, 140);
    await show(addConnection(pair, id, pair.judgmentNotes[1].id));
    expect(edgeY()).toBe(144); // 4px clearance below the new note
  });

  it.each(['card', 'ink'] as const)('refits an untouched board whose %s moved while away', async kind => {
    const a = board('alpha');
    const ink = { id: 'line', points: [[0, 0], [200, 200]] as [number, number][] };
    if (kind === 'card') a.items = [card('post')];
    else a.strokes = [ink];
    await show(a);
    await frame();
    const original = camera();
    await show(board('beta'));
    const moved = kind === 'card' ? moveNode(a, 'post', 3000, 1200) : {
      ...a, strokes: [{ ...ink, points: [[3000, 1200], [3200, 1400]] as [number, number][] }],
    };
    await show(moved);
    await settle();
    const revisited = camera();
    await show(moved, 'fresh pane');
    await settle();
    expect(camera()).not.toBe(original);
    expect(revisited).toBe(camera());
  });

  it.each([false, true])('applies a late resize after A → B → A according to actual camera input (touched=%s)', async touched => {
    const a = { ...board('alpha'), items: [
      card('opening'), { ...card('post', 400), thumbnailAsset: '/content/assets/buildlog-40-r23-slim-perf.jpg' },
    ] };
    await show(a);
    await settle();
    if (touched) await click('[aria-label="Zoom in"]');
    const saved = camera();
    await show(board('beta'));
    await show(a);
    await settle();
    expect(camera()).toBe(saved);
    await resizeCard('post', 420);
    const resized = camera();
    await show(a, 'fresh pane');
    await settle();
    expect(camera()).not.toBe(saved);
    expect(resized).toBe(touched ? saved : camera());
  });

  it('opens a recreated board at its initial camera after Trash and Create reuse its slug', async () => {
    const adapter = await openWorkspace({
      'Storyboard/alpha.storyboard.md': board('alpha'), 'Storyboard/beta.storyboard.md': board('beta'),
    });
    await settle();
    const fresh = camera();
    await click('[aria-label="Zoom in"]');
    expect(camera()).not.toBe(fresh);
    await click('[aria-label="Board options for alpha"]');
    await click('[aria-label="Move board to Trash"]');
    await click('[aria-label="Confirm delete alpha"]');
    expect(adapter.getBoardFilePath('alpha')).toBeNull();
    expect(active()).toBe('beta');
    await click('[aria-label="New board"]');
    await fill('[aria-label="New board title"]', 'alpha');
    await click('[aria-label="Create board"]');
    expect(active()).toBe('alpha');
    expect(adapter.getBoardFilePath('alpha')).toBe('Storyboard/alpha.storyboard.md');
    await settle();
    expect(camera()).toBe(fresh);
  });

  it('accepts a native swipe after a pip selects a different nonempty project', async () => {
    await openWorkspace();
    await click('[aria-label="Switch to project Film"]');
    await settle();
    expect(active()).toBe('beta');
    const port = one('.sb-hose-carousel');
    expect(port.scrollLeft).toBe(port.clientWidth);
    await scrollPage(1); // completion of the programmatic scroll, before the next user gesture
    await scrollPage(0);
    expect(active()).toBe('alpha');
  });

  it('selects the eager page without moving the rail ahead of a held mouse drag', async () => {
    await openWorkspace();
    const port = one('.sb-hose-carousel');
    const mouse = { bubbles: true, pointerType: 'mouse', button: 0, buttons: 1, pointerId: 7 };
    await act(async () => {
      port.dispatchEvent(new PointerEvent('pointerdown', { ...mouse, clientX: 150 }));
      window.dispatchEvent(new PointerEvent('pointermove', { ...mouse, clientX: 35 }));
    });
    try {
      expect(port.scrollLeft).toBe(115);
      await act(async () => { port.dispatchEvent(new Event('scroll')); });
      await frame();
      expect(active()).toBe('beta');
      expect(port.scrollLeft).toBe(115);
    } finally {
      await act(async () => {
        window.dispatchEvent(new PointerEvent('pointerup', { ...mouse, buttons: 0, clientX: 35 }));
      });
    }
  });

  it('honours a pip click back to the active project during an unsettled swipe', async () => {
    await openWorkspace();
    await scrollPage(1);
    expect(active()).toBe('beta');
    const port = one('.sb-hose-carousel');
    // happy-dom jumps to the end of a smooth scroll on a zero-delay timer. Deliver the
    // browser's intermediate frame before scrollend; instant alignment still takes effect.
    let animation: number | undefined;
    vi.spyOn(port, 'scrollTo').mockImplementation((arg: ScrollToOptions | number) => {
      window.clearTimeout(animation);
      const left = typeof arg === 'number' ? arg : arg.left ?? port.scrollLeft;
      if (typeof arg === 'object' && arg.behavior === 'smooth') {
        port.scrollLeft += (left - port.scrollLeft) * 0.05;
        animation = window.setTimeout(() => { port.scrollLeft = left; }, 200);
      } else port.scrollLeft = left;
    });
    await act(async () => {
      port.scrollLeft = 0.2 * port.clientWidth;
      port.dispatchEvent(new Event('scroll'));
    });
    await click('[aria-label="Switch to project Film"]');
    await frame();
    expect(active()).toBe('beta');
    await settle();
    await act(async () => { port.dispatchEvent(new Event('scrollend')); });
    expect(active()).toBe('beta');
  });

  it('keeps a newly created empty project selected for its first board', async () => {
    const adapter = await openWorkspace();
    await click('[aria-label="New project folder"]');
    await fill('[aria-label="New project folder name"]', 'Audio');
    await click('.sb-new-project-form button[type="submit"]');
    expect(adapter.listProjects()).toContain('./Audio');
    await click('[aria-label="New board"]');
    await fill('[aria-label="New board title"]', 'takes');
    await click('[aria-label="Create board"]');
    expect(adapter.getBoardFilePath('takes')).toBe('Storyboard/Audio/takes.storyboard.md');
  });

  it('disarms the old board’s Trash confirmation when a native swipe selects another board', async () => {
    await openWorkspace();
    await act(async () => {
      one('[data-board-tab-slug="alpha"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    });
    await click('[aria-label="Move board to Trash"]');
    one('[aria-label="Confirm delete alpha"]');
    await scrollPage(1);
    expect(active()).toBe('beta');
    expect(host.querySelector('[aria-label="Confirm delete alpha"]')).toBeNull();
  });

  it('lets a sibling editor receive Escape while a board context menu is open', async () => {
    await openWorkspace();
    const sibling = document.body.appendChild(document.createElement('textarea'));
    try {
      await click('[aria-label="Board options for alpha"]');
      one('[role="menu"]');
      sibling.focus();
      let received = false;
      sibling.addEventListener('keydown', () => { received = true; }, { once: true });
      const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      await act(async () => { sibling.dispatchEvent(escape); });
      expect([received, escape.defaultPrevented]).toEqual([true, false]);
    } finally {
      sibling.remove();
    }
  });

  it('keeps the open board selected when another board is trashed from its own context menu', async () => {
    await openWorkspace({
      'Storyboard/alpha.storyboard.md': board('alpha'),
      'Storyboard/beta.storyboard.md': board('beta'),
      'Storyboard/gamma.storyboard.md': board('gamma'),
    });
    expect(active()).toBe('alpha');
    await click('[aria-label="Board options for beta"]');
    await click('[aria-label="Move board to Trash"]');
    await click('[aria-label="Confirm delete beta"]');
    expect(host.querySelector('[data-board-tab-slug="beta"]')).toBeNull();
    expect(active()).toBe('alpha');
  });

  it('moves a board one visible station with Alt+Right when other projects interleave the saved order', async () => {
    const adapter = await openWorkspace({
      'Storyboard/first.storyboard.md': board('first'),
      'Storyboard/Film/other.storyboard.md': board('other'),
      'Storyboard/last.storyboard.md': board('last'),
    });
    await act(async () => {
      one('[data-board-tab-slug="first"]').dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true,
      }));
    });
    const order = (await adapter.loadWorkspace()).boards.map(b => b.slug);
    expect(order.filter(slug => slug !== 'other')).toEqual(['last', 'first']);
  });
});

describe('Round 23 · core and vault integration', () => {
  it('commits a full measurement when a one-pixel node replaces a deleted ID', () => {
    expect(shouldCommitHeightPatch({ old: 90, caption: 24 }, { new: 1, caption: 24 }, false)).toBe(true);
  });

  it('rediscovers a valid storyboard filename containing wikilink punctuation', async () => {
    const a = board('alpha');
    const { adapter } = vault({
      'Storyboard/Film/Cut [v2].storyboard.md': a,
      'Storyboard-copy/Film/Outtake.storyboard.md': board('outside'),
    });
    const percent = await adapter.createBoard({ slug: 'percent', title: 'Cut %25', projectKey: './Film' });
    expect((await adapter.loadWorkspace()).boards.map(b => b.id)).toEqual([a.id, percent.id]);
    expect(adapter.getBoardProjectKey(a.id)).toBe('./Film');
  });

  it('creates the next board in the exact existing folder even when sibling names differ only by spaces', async () => {
    const { adapter } = vault({
      'Storyboard/Cut  List/A.storyboard.md': board('alpha'),
      'Storyboard/Cut List/B.storyboard.md': board('beta'),
    });
    await adapter.loadWorkspace();
    const projectKey = adapter.getBoardProjectKey('alpha')!;
    const created = await adapter.createBoard({ slug: 'take', title: 'Take', projectKey });
    expect(adapter.getBoardFilePath(created.id)).toBe('Storyboard/Cut  List/Take.storyboard.md');
    expect(adapter.getBoardProjectKey('beta')).not.toBe(projectKey);
  });

  it('restores a trashed board beside its occupied original path in the same project', async () => {
    const { adapter, read } = vault();
    const original = await adapter.createBoard({ slug: 'original', title: 'Cut', projectKey: './Film' });
    await adapter.deleteBoard(original.id);
    const occupant = await adapter.createBoard({ slug: 'replacement', title: 'Cut', projectKey: './Film' });
    const path = adapter.getBoardFilePath(occupant.id)!;
    const before = read(path);
    await adapter.restoreBoard(original);
    expect(read(path)).toBe(before);
    expect(adapter.getBoardFilePath(original.id)).toBe('Storyboard/Film/Cut 2.storyboard.md');
  });

  it('saves to the moved file after a File Explorer rename event in an open pane', async () => {
    const oldPath = 'Storyboard/alpha.storyboard.md';
    const nextPath = 'Storyboard/Film/alpha.storyboard.md';
    const { adapter, host } = vault({ [oldPath]: board('alpha') });
    const [a] = (await adapter.loadWorkspace()).boards;
    const renamed = vi.fn();
    const stop = adapter.subscribeVaultRename!(renamed);
    try {
      await host.ensureFolder('Storyboard/Film');
      await host.renameFile({ path: oldPath }, nextPath);
      expect(renamed).toHaveBeenCalledWith(oldPath, nextPath);
      await adapter.saveBoard({ ...a, description: 'After the move' });
      expect(adapter.getBoardFilePath(a.id)).toBe(nextPath);
      expect((await adapter.loadWorkspace()).boards[0].description).toBe('After the move');
    } finally {
      stop();
    }
  });

  it('validates the actual making-of board and resolves every image slot to a nonempty file', () => {
    const data: unknown = JSON.parse(readFileSync(resolve('content/boards/making-of-storyboard.json'), 'utf8'));
    assert(validateBoardDocument(data), 'Invalid making-of board');
    const slots = data.items.flatMap(item => [
      item.thumbnailAsset, item.screenshotData?.imageAsset, item.pinterestData?.imageAsset, item.githubData?.ogAsset,
      item.xData?.avatarAsset, item.xData?.article?.coverAsset, ...(item.xData?.mediaAssets ?? []),
    ]).filter((path): path is string => path !== undefined);
    expect(slots.length).toBeGreaterThan(0);
    for (const path of new Set(slots)) {
      const canonical = normalizeAssetPath(path);
      expect(canonical, path).toBeTruthy();
      const file = statSync(resolve('.' + canonical), { throwIfNoEntry: false });
      expect(file?.isFile() && file.size > 0, path).toBe(true);
    }
  });
});
