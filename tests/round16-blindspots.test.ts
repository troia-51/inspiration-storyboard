// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"navigation":{"disableMainFrameNavigation":true}}}
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { defaultWebAdapter, type WorkspaceAdapter } from '../src/api/storageAdapter';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { createBoard, deleteNode } from '../src/core/store';
import { parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import { validateBoardDocument, type BoardDocument } from '../src/core/types';
import { restoreDeletion } from '../src/core/undoHistory';
import {
  createObsidianVaultAdapter, DEFAULT_OBSIDIAN_SETTINGS, type ObsidianVaultHost,
} from '../src/obsidian/vaultAdapter';

function board(): BoardDocument {
  const date = '2026-12-20T00:00:00Z';
  const box = { x: 0, y: 0, width: 300 };
  return {
    ...createBoard({ slug: 'shared', title: 'Shared', updatedAt: date, published: true }),
    items: [{
      ...box, id: 'shot', title: 'Source photo', sourceKind: 'screenshot', createdAt: date,
      tags: [], verdict: 'none', screenshotData: { imageAsset: 'photo.png' },
    }],
    judgmentNotes: [
      { ...box, x: 400, id: 'pink', sourceItemId: 'shot', text: 'old1' },
      { ...box, x: 800, id: 'second', text: 'old2' },
    ],
    aiNotes: [{
      ...box, y: 400, id: 'blue', sourceItemId: 'shot', commentary: 'First read',
      breakdown: { sourceKind: 'other', keyTakeaway: 'Test it', tradeoff: 'Time', whenToUse: 'Today' },
    }],
    connections: [
      { id: 'incoming', fromId: 'shot', toId: 'pink' },
      { id: 'outgoing', fromId: 'blue', toId: 'shot' },
      { id: 'survivor', fromId: 'pink', toId: 'blue', label: 'Keep' },
      { id: 'other', fromId: 'second', toId: 'pink' },
    ],
  };
}

describe('Undo against the live board', () => {
  it.each(['pink', 'blue'])('restores %s detached, retaining only edges with two live endpoints', id => {
    const before = board();
    const live = deleteNode(deleteNode(before, id), 'shot');
    const restored = restoreDeletion(live, before, { kind: 'note', id });
    expect(validateBoardDocument(restored)).toBe(true);
    expect(restored.items).toEqual([]);
    expect(restored.aiNotes[0].sourceItemId).toBeUndefined();
    expect(restored.judgmentNotes[0].sourceItemId).toBeUndefined();
    expect(restored.connections).toEqual(before.connections.slice(2));
    expect(before).toEqual(board());
  });

  it('restores a source without restoring a missing neighbour or its edge', () => {
    const before = board();
    const live = deleteNode(deleteNode(before, 'shot'), 'blue');
    const restored = restoreDeletion(live, before, { kind: 'card', id: 'shot' });
    expect(validateBoardDocument(restored)).toBe(true);
    expect(restored).toEqual({ ...deleteNode(before, 'blue'), updatedAt: expect.any(String) });
  });
});

// Two independent pane indexes share just the host file. Pause after the process
// callback has committed the merged Markdown, before the write promise resolves.
function vault() {
  const file = { path: 'Storyboard/Shared.storyboard.md' };
  let raw = serializeBoardToMarkdown(board(), { userNotes: 'Outside the board' });
  let hold: Promise<void> | undefined;
  const host: ObsidianVaultHost = {
    getSettings: () => DEFAULT_OBSIDIAN_SETTINGS,
    getMarkdownFiles: () => [file],
    getFileByPath: path => path === file.path ? file : null,
    readFile: async () => raw,
    processFile: async (_, update) => {
      const written = update(raw);
      raw = written;
      const gate = hold;
      hold = undefined;
      await gate;
      return written;
    },
    getResourcePath: path => 'app://vault/' + path,
    exists: async path => path === file.path,
    saveSettings: vi.fn(), ensureFolder: vi.fn(), trashFile: vi.fn(),
    createFile: vi.fn(), createBinary: vi.fn(), requestUrl: vi.fn(),
  };
  function saved() {
    const result = parseBoardFromMarkdown(raw);
    if (!result.ok) throw new Error(result.error);
    expect(result.userNotes).toBe('Outside the board');
    return result.board;
  }
  return {
    saved,
    texts: () => saved().judgmentNotes.map(note => note.text),
    mount: () => mount(createObsidianVaultAdapter(host)),
    holdNextWrite() {
      let release!: () => void;
      hold = new Promise<void>(resolve => { release = resolve; });
      return () => act(async () => release());
    },
  };
}

const panes = new Map<HTMLElement, ReturnType<typeof createRoot>>();
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(async () => {
  for (const [pane, root] of panes) {
    await act(async () => root.unmount());
    pane.remove();
  }
  panes.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(adapter: WorkspaceAdapter) {
  const pane = document.body.appendChild(document.createElement('div'));
  const root = createRoot(pane);
  panes.set(pane, root);
  await act(async () => root.render(createElement(App, { adapter, disableHashSync: true })));
  one(pane, '.sb-app-shell');
  return pane;
}

function one<T extends HTMLElement = HTMLElement>(scope: ParentNode, selector: string) {
  const nodes = scope.querySelectorAll<T>(selector);
  expect(nodes.length, selector).toBe(1);
  return nodes[0];
}
const inspector = '[data-note-inspector]';
const drawer = '[data-evidence-drawer]';
const viewer = '[data-image-lightbox]';
const click = (scope: ParentNode, selector: string) => act(async () => one(scope, selector).click());
const openNote = (pane: HTMLElement, id: string) =>
  click(pane, id === 'blue' ? '[data-note-open="blue"]' : `[data-node-id="${id}"]`);
async function removeNote(pane: HTMLElement, id: string) {
  if (id === 'blue') {
    if (!pane.querySelector(inspector)) await openNote(pane, id);
    await click(pane, '[data-note-remove]');
  } else {
    if (pane.querySelector(inspector)) await click(pane, '[aria-label="Close note inspector"]');
    await click(pane, `[data-note-peel="${id}"]`);
  }
}
const canvasText = (pane: HTMLElement, id: string) =>
  one<HTMLTextAreaElement>(pane, '[data-node-id="' + id + '"] textarea').value;
const debounce = () => act(async () => { await vi.advanceTimersByTimeAsync(400); });
async function key(key: string, mods: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods });
  await act(async () => { document.activeElement!.dispatchEvent(event); });
  return event.defaultPrevented;
}
const type = (pane: HTMLElement, text: string) => act(async () => {
  const input = one(pane, inspector + ' textarea');
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

describe('Two panes saving the same .storyboard.md', () => {
  it.each(['pink', 'blue'])('deletes the source first, then removes and undoes %s in the other pane', async id => {
    const v = vault();
    const a = await v.mount();
    const b = await v.mount();
    await act(async () => { one(a, '[data-source-peel="shot"]').click(); });
    expect(v.saved().items).toEqual([]);
    await removeNote(b, id);
    expect(b.querySelector('.sb-toast-error')).toBeNull();
    expect([...v.saved().aiNotes, ...v.saved().judgmentNotes].map(n => n.id)).not.toContain(id);
    expect(b.querySelector('[data-node-id="shot"]')).toBeNull();
    expect(await key('z', { metaKey: true })).toBe(true);
    expect(v.saved()).toEqual({ ...deleteNode(board(), 'shot'), updatedAt: expect.any(String) });
    await openNote(b, id);
    expect(one(b, inspector).querySelector('.sb-note-link')).toBeNull();
  });

  it('handles a source removed on disk between deleting a note and undoing it in a stale pane', async () => {
    const v = vault();
    const a = await v.mount();
    const b = await v.mount();
    await click(b, '[data-node-id="pink"] .sb-judgment-del');
    expect(v.texts()).toEqual(['old2']);
    await act(async () => { one(a, '[data-source-peel="shot"]').click(); });
    expect(v.saved().items).toEqual([]);
    one(b, '.sb-app-shell').focus();
    await key('z', { metaKey: true });
    expect(b.querySelector('.sb-toast-error')).toBeNull();
    expect(v.saved()).toEqual({ ...deleteNode(board(), 'shot'), updatedAt: expect.any(String) });
    expect(b.querySelector('[data-node-id="shot"]')).toBeNull();
  });

  it('keeps the source deleted when ⌘Z is queued before the note deletion returns', async () => {
    const v = vault();
    const a = await v.mount();
    const b = await v.mount();
    await act(async () => { one(a, '[data-source-peel="shot"]').click(); });
    const release = v.holdNextWrite();
    await removeNote(b, 'pink');
    expect(v.texts()).toEqual(['old2']);
    expect(await key('z', { metaKey: true })).toBe(true);
    await release();
    expect(v.saved()).toEqual({ ...deleteNode(board(), 'shot'), updatedAt: expect.any(String) });
    expect(b.querySelector('.sb-toast-error, [data-node-id="shot"]')).toBeNull();
  });

  it('does not silently discard another pane’s edit to an existing connection during deletion', async () => {
    const v = vault();
    const a = await v.mount();
    const b = await v.mount();
    await click(a, '[data-edge-label="survivor"] span');
    await act(async () => {
      const input = one(a, '.sb-edge-input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Revised');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await key('Enter');
    await debounce();
    expect(v.saved().connections.find(edge => edge.id === 'survivor')?.label).toBe('Revised');
    await click(b, '[data-node-id="pink"] .sb-judgment-del');
    expect(one(b, '.sb-toast-error').textContent).toContain('Conflicting storyboard edits');
    expect(v.saved().connections.find(edge => edge.id === 'survivor')?.label).toBe('Revised');
  });

  async function startRace() {
    const v = vault();
    const a = await v.mount();
    const b = await v.mount();
    await openNote(a, 'pink');
    await type(a, 'A latest');
    await debounce();
    expect(v.texts()).toEqual(['A latest', 'old2']);
    await openNote(b, 'second');
    expect(canvasText(b, 'pink')).toBe('old1');
    const release = v.holdNextWrite();
    await type(b, 'B v1');
    await debounce();
    expect(v.texts()).toEqual(['A latest', 'B v1']);
    await type(b, 'B v2');
    return { v, b, release };
  }

  it.each(['debounced', 'queued'])('preserves both edits when save #2 is %s before #1 returns', async timing => {
    const { v, b, release } = await startRace();
    if (timing === 'queued') await debounce();
    expect(v.texts()).toEqual(['A latest', 'B v1']);
    await release();
    expect(canvasText(b, 'second')).toBe('B v2');
    await debounce();
    expect(v.texts()).toEqual(['A latest', 'B v2']);
    expect(canvasText(b, 'pink')).toBe('A latest');
    expect(b.querySelector('.sb-toast-error')).toBeNull();
    // An intentional change back to the original value after reconciliation must still work.
    await key('Escape');
    await openNote(b, 'pink');
    await type(b, 'old1');
    await debounce();
    expect(v.texts()).toEqual(['old1', 'B v2']);
  });

  it('preserves the other pane across consecutive superseded writes and a local revert', async () => {
    const { v, b, release } = await startRace();
    await debounce();
    const finishSecond = v.holdNextWrite();
    await release();
    expect(v.texts()).toEqual(['A latest', 'B v2']);
    await type(b, 'old2');
    await finishSecond();
    await debounce();
    expect(v.texts()).toEqual(['A latest', 'old2']);
    expect(canvasText(b, 'pink')).toBe('A latest');
  });

  it('flushes the latest input on pane close even while a prior merge is in flight', async () => {
    const { v, b, release } = await startRace();
    await act(async () => panes.get(b)!.unmount());
    panes.delete(b);
    b.remove();
    await release();
    const reopened = await v.mount();
    expect([canvasText(reopened, 'pink'), canvasText(reopened, 'second')]).toEqual(['A latest', 'B v2']);
  });

  it('still rejects genuine simultaneous edits to the same text', async () => {
    const v = vault();
    const a = await v.mount();
    const b = await v.mount();
    for (const [pane, text] of [[a, 'A latest'], [b, 'B conflicting']] as const) {
      await openNote(pane, 'pink');
      await type(pane, text);
      await debounce();
    }
    expect(one(b, '.sb-toast-error').textContent).toContain('Conflicting storyboard edits');
    expect(canvasText(b, 'pink')).toBe('B conflicting');
    expect(v.texts()).toEqual(['A latest', 'old2']);
  });
});

function mountWeb(mode: 'local' | 'public') {
  return mount({
    ...defaultWebAdapter,
    loadWorkspace: async () => ({ mode, boards: [board()], site: DEFAULT_OBSIDIAN_SETTINGS.site, inbox: [] }),
  });
}

const zoomLabels = ['Zoom out', 'Reset zoom to 100%', 'Zoom in'];
const noteLabels = [
  'Open linked card', 'Close note inspector', ...zoomLabels, 'Locate on board',
];
const aiNoteLabels = [...noteLabels, 'Remove from board (⌘Z to undo)'];

function auditButtons(root: HTMLElement, labels: string[]) {
  const buttons = Array.from(root.querySelectorAll('button'));
  expect(buttons.map(button => button.getAttribute('aria-label')).sort()).toEqual([...labels].sort());
  // Obsidian takes the first label above the hovered glyph, even for SVG paths.
  for (const button of buttons) {
    expect(button.title).toBe(button.getAttribute('aria-label'));
    expect(button.parentElement!.closest('[aria-label]')).toBeNull();
    for (const target of [button, ...button.querySelectorAll('*')]) {
      expect(target.closest('[aria-label]') === button, target.outerHTML).toBe(true);
    }
  }
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (!el.closest('button, textarea, input, a, hose-button, hose-rating')) {
      expect(el.closest('[aria-label]') === null, el.tagName + ' ' + el.className).toBe(true);
    }
  }
}

describe('Obsidian tooltip ownership', () => {
  it.each(['pink', 'blue'])('labels every %s inspector action and keeps its containers silent', async id => {
    const pane = await vault().mount();
    await openNote(pane, id);
    const dialog = one(pane, inspector);
    auditButtons(dialog, id === 'pink'
      ? [...noteLabels, 'Tap to highlight, hold to cross out']
      : [...aiNoteLabels, 'Edit AI commentary']);
    if (id === 'blue') {
      await click(dialog, 'button[aria-label="Edit AI commentary"]');
      auditButtons(dialog, [...aiNoteLabels, 'Cancel editing', 'Save AI commentary']);
    }
  });

  it('isolates the deck zoom group and every lightbox control, including the toggled image', async () => {
    const pane = await vault().mount();
    await click(pane, '[data-node-id="shot"]');
    const deck = one(pane, drawer);
    auditButtons(one(deck, '.sb-zoom-dock-group'), zoomLabels);
    for (const group of [deck, ...deck.querySelectorAll('[role="group"], [role="toolbar"]')]) {
      expect(group.closest('[aria-label]')).toBeNull();
      expect(document.getElementById(group.getAttribute('aria-labelledby')!)?.textContent).toBeTruthy();
    }
    await click(deck, '.sb-tear-plate img');
    const lightbox = one(deck, viewer);
    auditButtons(lightbox, [...zoomLabels, 'Close image lightbox', 'Zoom image to 175%']);
    await click(lightbox, 'img');
    auditButtons(lightbox, [...zoomLabels, 'Close image lightbox', 'Reset image zoom to 100%']);
  });
});

function expectZoom(root: HTMLElement, percent: number) {
  const variable = root.matches(inspector) ? '--sb-inspector-zoom'
    : root.matches(viewer) ? '--sb-image-zoom' : '--sb-drawer-zoom';
  expect(one(root, '.sb-zoom-reset').textContent).toBe(percent + '%');
  expect(Number(root.style.getPropertyValue(variable))).toBeCloseTo(percent / 100);
  expect(one<HTMLButtonElement>(root, '[aria-label="Zoom out"]').disabled).toBe(percent === 75);
  expect(one<HTMLButtonElement>(root, '[aria-label="Zoom in"]').disabled).toBe(percent === 180);
}

async function exerciseZoom(root: HTMLElement) {
  expectZoom(root, 100);
  for (const mods of [{ metaKey: true }, { ctrlKey: true }]) {
    for (const [char, percent] of [['+', 115], ['-', 100], ['-', 85], ['0', 100]] as const) {
      expect(await key(char, mods)).toBe(true);
      expectZoom(root, percent);
    }
  }
  for (const percent of [115, 130, 145, 160, 175, 180, 180]) {
    await click(root, '[aria-label="Zoom in"]');
    expectZoom(root, percent);
  }
  await click(root, '.sb-zoom-reset');
  expectZoom(root, 100);
  for (const percent of [85, 75, 75]) {
    await click(root, '[aria-label="Zoom out"]');
    expectZoom(root, percent);
  }
  await click(root, '.sb-zoom-reset');
  expectZoom(root, 100);
}

describe('EvidenceDrawer gallery and lightbox', () => {
  async function imageClick(pane: HTMLElement, init: MouseEventInit = {}) {
    const event = new MouseEvent('click', { button: 0, bubbles: true, cancelable: true, ...init });
    await act(async () => { one(pane, '.sb-tear-plate img').dispatchEvent(event); });
    return event.defaultPrevented;
  }

  it.each(['metaKey', 'ctrlKey', 'shiftKey', 'altKey'])('leaves a %s click to the web image link', async modifier => {
    const pane = await mountWeb('local');
    await click(pane, '[data-node-id="shot"]');
    expect(await imageClick(pane, { [modifier]: true })).toBe(false);
    expect(pane.querySelector(viewer)).toBeNull();
    expect(one(pane, 'a.sb-tear-plate').getAttribute('href')).toBe('/content/assets/photo.png');
    expect(one(pane, '.sb-app-shell').dataset.overlay).toBe('evidence');
  });

  it('does not navigate to vault paths or intercept modified and non-primary clicks', async () => {
    const pane = await vault().mount();
    await click(pane, '[data-node-id="shot"]');
    expect(one(pane, '.sb-tear-plate').hasAttribute('href')).toBe(false);
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      expect(await imageClick(pane, init)).toBe(false);
      expect(pane.querySelector(viewer)).toBeNull();
    }
    await imageClick(pane);
    expect(one(pane, viewer + ' img').getAttribute('src')).toBe('app://vault/photo.png');
  });

  it('handles a plain left click in place, clamps each zoom independently and unwinds Escape in order', async () => {
    const pane = await mountWeb('local');
    const camera = one(pane, '.sb-world').style.transform;
    await click(pane, '[data-node-id="shot"]');
    const deck = one(pane, drawer);
    await exerciseZoom(deck);
    await click(deck, '[aria-label="Zoom in"]');
    const trigger = one(deck, '.sb-tear-plate');
    expect(await imageClick(pane)).toBe(true);
    const lightbox = one(deck, viewer);
    expect(one(lightbox, 'img').getAttribute('src')).toBe('/content/assets/photo.png');
    expectZoom(lightbox, 100);
    await click(lightbox, 'img');
    expectZoom(lightbox, 175);
    await click(lightbox, 'img');
    expectZoom(lightbox, 100);
    await exerciseZoom(lightbox);
    expect(await key('Escape')).toBe(true);
    expect(pane.querySelector(viewer)).toBeNull();
    expect(document.activeElement === trigger).toBe(true);
    expect(one(pane, '.sb-app-shell').dataset.overlay).toBe('evidence');
    expectZoom(deck, 115);
    expect(await key('Escape')).toBe(true);
    expect(pane.querySelector(drawer)).toBeNull();
    expect(one(pane, '.sb-app-shell').dataset.overlay).toBe('none');
    expect(one(pane, '.sb-world').style.transform).toBe(camera);
  });
});

describe('NoteInspector edits and board controls', () => {
  it('discards a cancelled AI draft and persists only an explicit Save with the original breakdown', async () => {
    const v = vault();
    const pane = await v.mount();
    await openNote(pane, 'blue');
    const dialog = one(pane, inspector);
    const original = board().aiNotes[0];
    expect(dialog.querySelector('textarea')).toBeNull();
    await click(dialog, 'button[aria-label="Edit AI commentary"]');
    await type(pane, 'Discard me');
    await debounce();
    expect(one(pane, '.sb-ai-prose').textContent).toBe('First read');
    expect(v.saved().aiNotes).toEqual([original]);
    await click(dialog, '[aria-label="Cancel editing"]');
    expect(dialog.querySelector('textarea')).toBeNull();
    expect(one(dialog, '.sb-note-inspector-prose').textContent).toBe('First read');
    await click(dialog, 'button[aria-label="Edit AI commentary"]');
    expect(one<HTMLTextAreaElement>(dialog, 'textarea').value).toBe('First read');
    await type(pane, 'Keep this');
    await click(dialog, '[aria-label="Save AI commentary"]');
    expect(dialog.querySelector('textarea')).toBeNull();
    expect(one(pane, '.sb-ai-prose').textContent).toBe('Keep this');
    expect(one(dialog, '.sb-note-breakdown').textContent).toContain('Test it');
    expect(v.saved().aiNotes).toEqual([{ ...original, commentary: 'Keep this' }]);
    expect(one(await v.mount(), '.sb-ai-prose').textContent).toBe('Keep this');
  });

  it('updates the pink note live and leaves Escape to the IME until composition ends', async () => {
    const v = vault();
    const pane = await v.mount();
    await openNote(pane, 'pink');
    const input = one(pane, inspector + ' textarea');
    const compose = (event: string) => act(async () => {
      input.dispatchEvent(new CompositionEvent(event, { bubbles: true }));
    });
    await compose('compositionstart');
    await type(pane, 'A new take');
    expect(canvasText(pane, 'pink')).toBe('A new take');
    expect(await key('Escape')).toBe(false);
    await compose('compositionend');
    expect(await key('Escape', { isComposing: true })).toBe(false);
    expect(await key('Escape', { keyCode: 229 })).toBe(false);
    expect(document.activeElement === input).toBe(true);
    await type(pane, 'A new take + 10');
    expect(await key('Escape')).toBe(true);
    expect(pane.querySelector(inspector)).toBeNull();
    await debounce();
    expect(v.texts()).toEqual(['A new take + 10', 'old2']);
    expect(canvasText(await v.mount(), 'pink')).toBe('A new take + 10');
  });

  it.each(['pink', 'blue'])('zooms %s, jumps to the linked card, then locates the note on the board', async id => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(160);
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: false } as MediaQueryList);
    const pane = await vault().mount();
    const world = one(pane, '.sb-world');
    const before = world.style.transform;
    await openNote(pane, id);
    await exerciseZoom(one(pane, inspector));
    expect(world.style.transform).toBe(before);
    await click(pane, '[aria-label="Open linked card"]');
    expect(pane.querySelector(inspector)).toBeNull();
    expect(one(pane, drawer + ' .sb-tear-title').textContent).toBe('Source photo');
    await key('Escape');
    await openNote(pane, id);
    await click(pane, '[aria-label="Locate on board"]');
    expect(pane.querySelector(inspector + ', ' + drawer)).toBeNull();
    const [, x, y, scale] = world.style.transform.match(/translate3d\(([-.\d]+)px, ([-.\d]+)px, 0\) scale\(([.\d]+)\)/)!.map(Number);
    const note = id === 'pink' ? board().judgmentNotes[0] : board().aiNotes[0];
    expect(x + (note.x + note.width / 2) * scale).toBeCloseTo(600);
    expect(y + (note.y + 80) * scale).toBeCloseTo((80 + 800 - 96) / 2);
  });

  it.each(['pink', 'blue'])('restores the latest saved %s text, link and edges on immediate ⌘Z', async id => {
    const v = vault();
    const pane = await v.mount();
    await openNote(pane, id);
    if (id === 'blue') await click(pane, 'button[aria-label="Edit AI commentary"]');
    await type(pane, 'Last edit');
    if (id === 'blue') await click(pane, '[aria-label="Save AI commentary"]');
    await debounce();
    const before = v.saved();
    expect(id === 'pink' ? before.judgmentNotes[0].text : before.aiNotes[0].commentary).toBe('Last edit');
    const release = v.holdNextWrite();
    await removeNote(pane, id);
    expect(document.activeElement === one(pane, '.sb-app-shell')).toBe(true);
    expect(pane.querySelector(inspector + ', [data-node-id="' + id + '"]')).toBeNull();
    expect(v.saved()).toEqual({ ...deleteNode(before, id), updatedAt: expect.any(String) });
    expect(await key('z', { metaKey: true })).toBe(true);
    expect(one(pane, '[data-node-id="' + id + '"]').isConnected).toBe(true);
    await release();
    expect(v.saved()).toEqual({ ...before, updatedAt: expect.any(String) });
    expect(pane.querySelector('.sb-toast-error')).toBeNull();
  });

  it.each([
    ['public', 1440], ['public', 390], ['local', 390],
  ] as const)('keeps both cards and inspectors read-only in %s mode at %ipx', async (mode, width) => {
    function expectReadOnly(root: HTMLElement) {
      expect(root.querySelector('textarea, [contenteditable="true"], [data-note-remove], .sb-mini-x')).toBeNull();
      const controls = root.querySelectorAll('button, [role="button"], hose-button');
      if (root.matches('[data-card-kind="judgment-note"]')) expect(controls).toHaveLength(0);
      else expect(controls.length).toBeGreaterThan(0);
      for (const control of controls) {
        const label = [control.textContent, control.getAttribute('aria-label'), control.getAttribute('title')].join(' ');
        expect(label).not.toMatch(/\b(edit|remove|delete)\b/i);
      }
    }
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(width);
    const pane = await mountWeb(mode);
    expect(Boolean(pane.querySelector('[data-mobile-stream]'))).toBe(width === 390);
    for (const id of ['pink', 'blue']) {
      expectReadOnly(one(pane, '[data-node-id="' + id + '"]'));
      await openNote(pane, id);
      const dialog = one(pane, inspector);
      expect(dialog.textContent).toContain(id === 'pink' ? 'old1' : 'First read');
      expectReadOnly(dialog);
      await click(dialog, '[aria-label="Close note inspector"]');
    }
  });
});
