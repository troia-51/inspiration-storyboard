// @vitest-environment happy-dom
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import * as client from '../src/api/client';
import type { WorkspaceAdapter } from '../src/api/storageAdapter';
import {
  computeDropWorldPosition, computeSmartCenterPlacement, INBOX_DRAG_THRESHOLD, isPointInsideRect, shouldStartInboxDrag,
} from '../src/core/inboxDrag';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { createBoard, promoteInboxItemToBoard } from '../src/core/store';
import { parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import type { InboxItem } from '../src/core/types';
import { createObsidianVaultAdapter, DEFAULT_OBSIDIAN_SETTINGS } from '../src/obsidian/vaultAdapter';
import { ContentRepository } from '../src/server/localApiPlugin';

describe('Round 18 · Inbox placement geometry', () => {
  it('uses six CSS pixels of Euclidean movement in any direction', () => {
    expect(INBOX_DRAG_THRESHOLD).toBe(6);
    expect(shouldStartInboxDrag(50, 100, 54, 96)).toBe(false);
    expect(shouldStartInboxDrag(50, 100, 44, 100)).toBe(true);
    expect(shouldStartInboxDrag(50, 100, 55, 104)).toBe(true);
  });

  it('includes rectangle edges, excludes each outside edge and treats a missing rectangle as empty', () => {
    const bounds = { left: -4, top: 70, right: 200, bottom: 230 };
    for (const [x, y] of [[-4, 70], [200, 230], [53, 88]]) expect(isPointInsideRect(x, y, bounds)).toBe(true);
    for (const [x, y] of [[-5, 80], [201, 70], [10, 69], [0, 231]]) expect(isPointInsideRect(x, y, bounds)).toBe(false);
    expect(isPointInsideRect(0, 0, null)).toBe(false);
  });

  it.each(['other', 'x', 'github', 'screenshot', 'pinterest'] as const)(
    'centers a %s slip using the promoted width and rounds only the final origin',
    kind => {
      expect(computeDropWorldPosition({ x: 350.6, y: -41.3 }, kind)).toEqual({ x: 161, y: -151 });
    },
  );

  it('keeps a free viewport origin exact, steps past nearby cards and never changes the input', () => {
    const center = Object.freeze({ x: 42, y: -10 });
    expect(computeSmartCenterPlacement(center, [])).toEqual(center);
    expect(computeSmartCenterPlacement(center, [{ x: 67, y: -10 }])).toEqual(center);
    expect(computeSmartCenterPlacement(center, [{ x: 42, y: 14 }])).toEqual({ x: 70, y: 14 });
    expect(computeSmartCenterPlacement(center, [{ x: 70, y: 14 }, { x: 33, y: -14 }]))
      .toEqual({ x: 98, y: 38 });
  });
});

const stamp = '2026-12-20T00:00:00.000Z';
const clip: InboxItem = {
  id: 'clip', title: 'Paper study', thumbnailAsset: 'paper.png',
  tags: [], createdAt: stamp, sourceKind: 'screenshot', screenshotData: { imageAsset: 'paper.png' },
};
const emptyBoard = () => createBoard({ title: 'Desk', slug: 'desk', updatedAt: stamp });

// Stub HTTP only. Exercise the web client, request payloads and store operation.
function web(entries = [clip]) {
  let board = emptyBoard();
  let inbox = [...entries];
  const captures: string[] = [];
  const promotions: unknown[] = [];
  const fetch = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/__local/workspace') {
      return Response.json({ mode: 'local', site: DEFAULT_OBSIDIAN_SETTINGS.site, boards: [board], inbox });
    }
    const data = JSON.parse(String(options?.body));
    if (path === '/__local/inbox/capture-url') {
      captures.push(data.url);
      const link = { ...clip, id: 'url-' + captures.length, sourceKind: 'other' as const, title: data.url };
      inbox.unshift(link);
      return Response.json(link);
    }
    const match = path.match(/^\/__local\/inbox\/([\w-]+)\/promote$/);
    if (match && options?.method === 'POST') {
      promotions.push({ id: match[1], ...data });
      ({ board, inbox } = promoteInboxItemToBoard(inbox, board, match[1], { x: data.x, y: data.y }));
      return Response.json({ board, inbox });
    }
    throw new Error('Unexpected request ' + path);
  });
  vi.stubGlobal('fetch', fetch);
  return { captures, promotions, fetch, saved: () => ({ board, inbox }) };
}

// Only the Obsidian host is simulated. Re-read the serialized Markdown and plugin settings after each gesture.
function vault() {
  const file = { path: 'Storyboard/Desk.storyboard.md' };
  let raw = serializeBoardToMarkdown(emptyBoard(), { userNotes: 'Keep these notes' });
  let settings = { ...DEFAULT_OBSIDIAN_SETTINGS, inbox: [clip] };
  const saveSettings = vi.fn(async (next: typeof settings) => { settings = next; });
  const adapter = createObsidianVaultAdapter({
    getMarkdownFiles: () => [file], getFileByPath: path => path === file.path ? file : null,
    readFile: async () => raw, processFile: async (_, update) => (raw = update(raw)),
    getSettings: () => settings, saveSettings, getResourcePath: path => 'app://vault/' + path,
    exists: async path => path === file.path, ensureFolder: vi.fn(), trashFile: vi.fn(),
    createFile: vi.fn(), createBinary: vi.fn(), requestUrl: vi.fn(),
  });
  const promote = vi.spyOn(adapter, 'promoteInbox');
  function saved() {
    const result = parseBoardFromMarkdown(raw);
    if (!result.ok) throw new Error(result.error);
    expect(result.userNotes).toBe('Keep these notes');
    return { board: result.board, inbox: settings.inbox };
  }
  return { adapter, promote, saved, saveSettings };
}

let host: HTMLElement;
let root: Root;
function one<T extends HTMLElement = HTMLElement>(selector: string) {
  const matches = host.querySelectorAll<T>(selector);
  expect(matches.length, selector).toBe(1);
  return matches[0];
}
const input = () => one<HTMLInputElement>('#sb-url-input');
const shell = () => one('.sb-app-shell');
const ghost = '[data-inbox-drag-ghost]';
const click = (selector: string) => act(async () => one(selector).click());
const open = () => click('.sb-tool-inbox');

async function mount(adapter?: WorkspaceAdapter) {
  if (adapter) host.className = 'sb-obsidian-root';
  await act(async () => root.render(createElement(App, { adapter, disableHashSync: Boolean(adapter) })));
  vi.spyOn(shell(), 'getBoundingClientRect').mockReturnValue(new DOMRect(210, 75, 1000, 740));
  return vi.spyOn(one('.sb-canvas-stage'), 'getBoundingClientRect').mockReturnValue(new DOMRect(220, 90, 1000, 740));
}
async function openForDrag() {
  await open();
  vi.spyOn(one('[data-inbox-panel]'), 'getBoundingClientRect').mockReturnValue(new DOMRect(226, 143, 444, 300));
}
async function key(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  await act(async () => { document.activeElement!.dispatchEvent(event); });
  return event.defaultPrevented;
}
function typeURL(url: string) {
  return act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), url);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
function pointer(type: string, x: number, y: number, target: EventTarget = window, pointerId = 7) {
  return act(async () => {
    target.dispatchEvent(new PointerEvent(type, {
      clientX: x, clientY: y, bubbles: true, cancelable: true, pointerId, pointerType: 'mouse',
      isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, detail: type === 'click' ? 1 : 0,
    }));
  });
}
const down = (selector = '.sb-pocket-body') => pointer('pointerdown', 420, 312, one(selector));
const move = (x = 822, y = 483) => pointer('pointermove', x, y);
const up = (x = 831, y = 553) => pointer('pointerup', x, y);

describe('Round 18 · Inbox in the editor', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(740);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('focuses immediately on toolbar and shortcut open, and after consecutive successful Drops', async () => {
    const api = web([]);
    await mount();
    await open();
    expect(document.activeElement === input()).toBe(true);
    expect(await key('Escape')).toBe(true);
    expect(host.querySelector('[data-inbox-panel]')).toBeNull();
    shell().focus();
    await key('i');
    expect(document.activeElement === input()).toBe(true);
    for (const url of ['https://example.org/a', 'https://example.org/b']) {
      await typeURL(url);
      one('.sb-pocket-add').focus();
      await click('.sb-pocket-add');
      expect(input().value).toBe('');
      expect(document.activeElement === input()).toBe(true);
    }
    expect(api.captures).toEqual(['https://example.org/a', 'https://example.org/b']);
    expect(host.querySelectorAll('[data-inbox-item]')).toHaveLength(2);
  });

  it('retries a missed focus on the next frame without stealing it from another control', async () => {
    const api = vault();
    await mount(api.adapter);
    const opener = one('.sb-tool-inbox');
    opener.focus();
    const original = HTMLInputElement.prototype.focus;
    const focus = vi.spyOn(HTMLInputElement.prototype, 'focus').mockImplementationOnce(() => {});
    await open();
    await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    expect(document.activeElement === input()).toBe(true);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    await key('Escape');
    focus.mockImplementationOnce(function (this: HTMLInputElement) {
      original.call(this);
      one('.sb-pocket-pin').focus();
    });
    await open();
    await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    expect(document.activeElement === one('.sb-pocket-pin')).toBe(true);
  });

  it('restores focus after a delayed save re-enables the field and retains the next failed URL', async () => {
    const api = web();
    await mount();
    await open();
    let finish!: (response: Response) => void;
    api.fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await typeURL('https://example.org/slow');
    one('.sb-pocket-add').focus();
    await click('.sb-pocket-add');
    expect(input().disabled).toBe(true);
    expect(host.querySelector('.sb-pocket-grip')).toBeNull();
    await act(async () => finish(Response.json({ ...clip, id: 'slow' })));
    expect(input().value).toBe('');
    expect(document.activeElement === input()).toBe(true);
    api.fetch.mockResolvedValueOnce(Response.json({ error: 'Offline' }, { status: 503 }));
    await typeURL('https://example.org/retry');
    await click('.sb-pocket-add');
    expect(input().value).toBe('https://example.org/retry');
    expect(one('.sb-pocket-error').textContent).toBe('Offline');
  });

  it('keeps text paste native and accepts an image-only paste in the auto-focused URL field', async () => {
    const api = vault();
    const paste = vi.spyOn(api.adapter, 'pasteImage').mockResolvedValue({ ...clip, id: 'pasted' });
    await mount(api.adapter);
    await open();
    const file = new File(['sample'], 'sample.png', { type: 'image/png' });
    const dispatchPaste = (text: string) => {
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.assign(event, { clipboardData: { files: [file], getData: () => text } });
      document.activeElement!.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(dispatchPaste('https://example.org')).toBe(false);
    expect(paste).not.toHaveBeenCalled();
    await act(async () => {
      expect(dispatchPaste('')).toBe(true);
      await vi.waitFor(() => expect(paste).toHaveBeenCalledOnce());
    });
    expect(one('[data-inbox-item="pasted"]')).toBeTruthy();
  });

  it.each(['#sb-url-input', '.sb-pocket-caption-input'])(
    'leaves all IME Escape variants to %s and closes on the first ordinary Escape', async selector => {
      await mount(vault().adapter);
      await open();
      if (selector !== '#sb-url-input') await click('.sb-pocket-upload');
      const field = one(selector);
      field.focus();
      await act(async () => { field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); });
      expect(await key('Escape')).toBe(false);
      await act(async () => { field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })); });
      expect(await key('Escape', { isComposing: true })).toBe(false);
      expect(await key('Escape', { keyCode: 229 })).toBe(false);
      expect(document.activeElement === field).toBe(true);
      expect(shell().dataset.overlay).toBe('inbox');
      expect(await key('Escape')).toBe(true);
      expect(document.activeElement === field).toBe(false);
      expect(shell().dataset.overlay).toBe('none');
    },
  );

  it.each([
    ['web', 0.35, '.sb-pocket-item-title', 1333, 801],
    ['web', 1.8, '.sb-pocket-pin', 106, 67],
    ['obsidian', 0.35, '.sb-pocket-pin', 1333, 801],
    ['obsidian', 1.8, '.sb-pocket-thumb', 106, 67],
  ] as const)('drops from %s at scale %s via %s at the live pane-relative coordinates', async (mode, scale, start, x, y) => {
    const api = mode === 'web' ? web() : vault();
    const stageBounds = await mount('adapter' in api ? api.adapter : undefined);
    const stage = one('.sb-canvas-stage');
    // Zoom around the empty board origin (80, 80), then pan the camera to (34, 109).
    await act(async () => {
      for (let i = 0; i < 2; i++) {
        // happy-dom's WheelEvent omits mouse coordinates and modifier keys.
        stage.dispatchEvent(Object.assign(new WheelEvent('wheel', {
          deltaY: scale < 1 ? 120 : -120, cancelable: true,
        }), { clientX: 300, clientY: 170, ctrlKey: true }));
      }
      stage.dispatchEvent(new WheelEvent('wheel', { deltaX: 46, deltaY: -29, cancelable: true }));
    });
    await openForDrag();
    expect(one('.sb-zoom-val').textContent).toBe(scale * 100 + '%');
    await down(start);
    await move(423, 316);
    expect(host.querySelector(ghost)).toBeNull();
    await pointer('pointermove', 820, 470, window, 66);
    expect(shell().hasAttribute('data-inbox-dragging')).toBe(false);
    await move();
    expect(shell().dataset.inboxDragging).toBe('true');
    expect(one('.sb-pocket-row.is-drag-source').dataset.inboxItem).toBe(clip.id);
    expect(one(ghost).parentElement === shell()).toBe(true);
    expect(one(ghost).style.left).toBe('612px');
    expect(one(ghost).style.top).toBe('408px');
    expect(one(ghost).textContent).toContain('Image');
    expect(one(ghost).textContent).toContain(clip.title);
    expect(one(ghost).textContent).toContain('Drop on canvas to place');
    expect(one(ghost + ' img').getAttribute('src')).toBe(
      mode === 'web' ? '/content/assets/paper.png' : 'app://vault/paper.png',
    );
    await pointer('pointerup', 890, 555, window, 66);
    await move(840, 520);
    expect(one(ghost).style.left).toBe('630px');
    expect(one(ghost).style.top).toBe('445px');
    // The pane shifts during the gesture. Release at (831,553), distinct from the last pointermove.
    stageBounds.mockReturnValue(new DOMRect(264, 125, 950, 675));
    await up();
    if ('promote' in api) {
      expect(api.promote.mock.calls).toEqual([['clip', 'desk', x, y]]);
    } else {
      expect(api.promotions).toEqual([{ id: 'clip', boardId: 'desk', x, y }]);
    }
    const { board, inbox } = api.saved();
    expect(board.items).toMatchObject([{ id: 'clip', x, y }]);
    expect(inbox).toEqual([]);
    expect(one('[data-node-wrapper="clip"]').style.left).toBe(x + 'px');
    expect(host.querySelector(ghost + ', [data-inbox-panel], [data-inbox-dragging]')).toBeNull();
    expect(document.activeElement === shell()).toBe(true);
    expect(await key('z', { metaKey: true })).toBe(true);
    expect(api.saved().board.items).toHaveLength(1);
  });

  it.each(['panel', 'outside shell', 'Escape', 'pointercancel', 'blur'])(
    'cancels on %s without promoting, closing the folder or losing the slip', async reason => {
      const api = vault();
      await mount(api.adapter);
      await openForDrag();
      await down('.sb-pocket-pin');
      await move();
      expect(one(ghost)).toBeTruthy();
      if (reason === 'panel') await up(400, 320);
      if (reason === 'outside shell') await up(1211, 380);
      if (reason === 'Escape') expect(await key('Escape')).toBe(true);
      if (reason === 'pointercancel') await pointer('pointercancel', 840, 500);
      if (reason === 'blur') await act(async () => { window.dispatchEvent(new Event('blur')); });
      await up();
      // A browser can dispatch a trailing click even after returning to the same Pin.
      await pointer('click', 420, 312, one('.sb-pocket-pin'));
      expect(host.querySelector(ghost + ', [data-inbox-dragging], .is-drag-source')).toBeNull();
      expect(shell().dataset.overlay).toBe('inbox');
      expect(one('[data-inbox-item]').dataset.inboxItem).toBe('clip');
      expect(api.promote).not.toHaveBeenCalled();
      expect(api.saved().inbox).toEqual([clip]);
      expect(api.saved().board.items).toEqual([]);
      await down('.sb-pocket-pin');
      await up(420, 312);
      await pointer('click', 420, 312, one('.sb-pocket-pin'));
      expect(api.promote).toHaveBeenCalledOnce();
    },
  );

  it('places short Pin clicks exactly once and offsets each subsequent Pin from the same center', async () => {
    const api = web([clip, { ...clip, id: 'two' }, { ...clip, id: 'three' }]);
    await mount();
    for (const [id, dx] of [['clip', 0], ['two', 5], ['three', 6]] as const) {
      await openForDrag();
      const pin = one('[data-inbox-item="' + id + '"] .sb-pocket-pin');
      await pointer('pointerdown', 510, 320, pin);
      await move(510 + dx, 320);
      await up(510 + dx, 320);
      expect(host.querySelector(ghost)).toBeNull();
      expect(pin.isConnected).toBe(true);
      await pointer('click', 510 + dx, 320, pin);
      expect(shell().dataset.overlay).toBe('none');
    }
    expect(api.promotions).toEqual([
      { id: 'clip', boardId: 'desk', x: 314, y: 231 },
      { id: 'two', boardId: 'desk', x: 342, y: 255 },
      { id: 'three', boardId: 'desk', x: 370, y: 279 },
    ]);
  });

  it('reloads the exact drop coordinates from the local web board and an empty Inbox from disk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'inbox-drag-'));
    try {
      const repo = new ContentRepository(dir);
      await repo.createBoard(emptyBoard());
      await repo.addInboxItem(clip);
      vi.spyOn(client, 'loadWorkspace').mockResolvedValue(await repo.readWorkspace());
      const promote = vi.spyOn(client, 'promoteInboxRemote').mockImplementation((...args) => repo.promote(...args));
      await mount();
      await openForDrag();
      await down();
      await move();
      await up(725, 425);
      expect(promote.mock.calls).toEqual([['clip', 'desk', 310, 190]]);
      await act(async () => { await promote.mock.results[0].value; });
      const saved = await new ContentRepository(dir).readWorkspace();
      expect(saved.boards[0].items).toMatchObject([{ id: 'clip', x: 310, y: 190 }]);
      expect(saved.inbox).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('honours a deliberate drop onto a previous Pin without staggering the new card', async () => {
    const api = web([clip, { ...clip, id: 'two' }]);
    await mount();
    await open();
    await click('[data-inbox-item="clip"] .sb-pocket-pin');
    await openForDrag();
    await down();
    await move(426, 312);
    expect(shell().dataset.inboxDragging).toBe('true');
    await up(728, 460);
    expect(api.saved().board.items).toMatchObject([
      { id: 'clip', x: 314, y: 231 }, { id: 'two', x: 314, y: 231 },
    ]);
  });

  it('leaves focus in another Obsidian pane if the user switches during a slow write', async () => {
    const api = vault();
    let finish!: () => void;
    api.saveSettings.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    await mount(api.adapter);
    await openForDrag();
    await down();
    await move();
    await up();
    const sibling = host.appendChild(document.createElement('textarea'));
    sibling.focus();
    await act(async () => finish());
    expect(shell().dataset.overlay).toBe('none');
    expect(document.activeElement === sibling).toBe(true);
  });

  it('undoes the previous edit after a drop without losing the only copy of the new card', async () => {
    const api = vault();
    await mount(api.adapter);
    await click('[aria-label="Add margin note"]');
    await openForDrag();
    await down();
    await move();
    await up();
    expect(api.saved().board.judgmentNotes).toHaveLength(1);
    expect(document.activeElement === shell()).toBe(true);
    expect(await key('z', { metaKey: true })).toBe(true);
    const { board, inbox } = api.saved();
    expect(board.judgmentNotes).toHaveLength(0);
    expect(inbox).toHaveLength(0);
    expect(board.items).toMatchObject([{ id: 'clip' }]);
  });

  it('ignores delete gestures and requires inline confirmation before deleting from Inbox', async () => {
    const api = vault();
    await mount(api.adapter);
    await openForDrag();
    await down('.sb-pocket-rm');
    await move();
    expect(host.querySelector(ghost)).toBeNull();
    await up();
    expect(api.promote).not.toHaveBeenCalled();
    expect(api.saved().inbox).toHaveLength(1);
    await click('.sb-pocket-rm');
    // First click opens inline confirmation without deleting
    expect(api.saved().inbox).toHaveLength(1);
    expect(host.querySelector('[data-inbox-confirm-delete="clip"]')).not.toBeNull();
    // Cancel safely restores the row without deleting
    await click('[data-inbox-cancel-delete="clip"]');
    expect(api.saved().inbox).toHaveLength(1);
    expect(host.querySelector('[data-inbox-confirm-delete="clip"]')).toBeNull();
    // Explicit confirmation permanently deletes the item
    await click('.sb-pocket-rm');
    await click('[data-inbox-confirm-delete="clip"]');
    expect(api.saved().inbox).toEqual([]);
  });

  it('keeps the folder recoverable after a vault write failure, then retries at a new position', async () => {
    const api = vault();
    api.saveSettings.mockRejectedValueOnce(new Error('Disk full'));
    await mount(api.adapter);
    await openForDrag();
    await down('.sb-pocket-grip');
    await move();
    await up();
    expect(one('.sb-pocket-error').textContent).toBe('Disk full');
    expect(host.querySelector(ghost + ', [data-inbox-dragging]')).toBeNull();
    expect(api.saved().inbox).toEqual([clip]);
    expect(api.saved().board.items).toEqual([]);
    await down();
    await move();
    await up(725, 425);
    expect(api.saved().board.items).toMatchObject([{ x: 310, y: 190 }]);
  });

  it('detaches active drag handlers on unmount', async () => {
    const api = vault();
    await mount(api.adapter);
    await openForDrag();
    await down();
    await move();
    await act(async () => root.render(null));
    await move();
    await up();
    expect(await key('Escape')).toBe(false);
    expect(api.promote).not.toHaveBeenCalled();
    expect(api.saved().inbox).toEqual([clip]);
  });

  it('keeps Obsidian hover labels on each control and off rows, grip, preview and folder', async () => {
    await mount(vault().adapter);
    await openForDrag();
    await click('.sb-pocket-upload');
    const panel = one('[data-inbox-panel]');
    expect(document.getElementById(panel.getAttribute('aria-labelledby')!)?.textContent).toBe('Inbox');
    const upload = 'Upload screenshot or image (or press ⌘V anywhere)';
    const controls = 'button, input, label';
    expect([...panel.querySelectorAll(controls)].map(c => c.getAttribute('aria-label'))).toEqual([
      'Close inbox', 'Paste an X, GitHub, Pinterest or Obsidian link', 'Capture URL into Inbox', upload,
      upload, 'Optional image caption', 'Pin Paper study onto current board', 'Delete Paper study',
    ]);
    expect(panel.querySelectorAll('.sb-pocket-grip circle')).toHaveLength(6);
    expect(one('.sb-pocket-foot').textContent).toBe('Drag card onto canvas · ⌘V paste image');
    for (const target of [panel, ...panel.querySelectorAll('*')]) {
      // Obsidian resolves the first aria-label on the hovered element or any ancestor.
      expect(target.closest('[aria-label]') === target.closest(controls), target.outerHTML).toBe(true);
    }
    await down();
    await move();
    for (const target of [one(ghost), ...one(ghost).querySelectorAll('*')]) {
      expect(target.closest('[aria-label]')).toBeNull();
    }
  });
});
