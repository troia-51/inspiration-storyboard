// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { EvidenceDrawer } from '../src/components/EvidenceDrawer';
import { createBoard, deleteNode, demoteBoardItemToInbox } from '../src/core/store';
import { parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import type { BoardDocument, InboxItem, WorkspaceState } from '../src/core/types';
import { createObsidianVaultAdapter, DEFAULT_OBSIDIAN_SETTINGS } from '../src/obsidian/vaultAdapter';

const date = '2026-12-20T00:00:00.000Z';
const clip: InboxItem = { id: 'pin', title: 'Fresh link', sourceKind: 'other', tags: [], createdAt: date };
function board(slug = 'alpha'): BoardDocument {
  const card = { ...clip, verdict: 'none', x: 20, y: 60, width: 320 } as const;
  return {
    ...createBoard({ slug, title: slug, published: true, updatedAt: date }),
    items: [
      { ...card, id: 'b', title: 'Before' },
      {
        ...card, id: 'a', x: 420, y: 125, title: 'The original', verdict: 'keep', rating: 4,
        tags: ['tag'], notes: 'My notes', url: 'https://example.org/source',
        description: 'Lead paragraph\n\nAnother paragraph', thumbnailAsset: 'photo.png',
      },
      { ...card, id: 'c', x: 820, title: 'After' },
    ],
    aiNotes: [{
      id: 'ai', x: 130, y: 500, width: 280, sourceItemId: 'a', commentary: 'A second opinion',
      breakdown: { sourceKind: 'other', keyTakeaway: 'Takeaway', tradeoff: 'Cost', whenToUse: 'Today' },
    }],
    judgmentNotes: [{ id: 'pink', x: 620, y: 500, width: 260, sourceItemId: 'a', text: 'Margin note' }],
    connections: [
      { id: 'in', fromId: 'b', toId: 'a', style: 'dashed', label: 'Incoming' },
      { id: 'other', fromId: 'b', toId: 'c', style: 'solid', label: 'Other' },
      { id: 'out', fromId: 'a', toId: 'pink', style: 'curved' },
      { id: 'back', fromId: 'ai', toId: 'a', label: 'Explanation' },
    ],
    strokes: [{ id: 'line', points: [[0, 0], [100, 100]] }],
  };
}

const site = DEFAULT_OBSIDIAN_SETTINGS.site;
// Use the real vault adapter and Markdown codec. Only the host's file system is in memory.
function vault(initial = board()) {
  const path = 'Storyboard/' + initial.slug + '.storyboard.md';
  let raw = serializeBoardToMarkdown(initial, { userNotes: 'Keep this Markdown.' });
  let settings = { ...DEFAULT_OBSIDIAN_SETTINGS, inbox: [clip] };
  const processFile = vi.fn(async (_file: { path: string }, update: (current: string) => string) => {
    raw = update(raw);
    return raw;
  });
  const adapter = createObsidianVaultAdapter({
    getMarkdownFiles: () => [{ path }],
    getFileByPath: name => name === path ? { path } : null,
    readFile: async () => raw, processFile, getResourcePath: name => 'app://vault/' + name,
    getSettings: () => settings, saveSettings: async next => { settings = next; },
    createFile: vi.fn(), createBinary: vi.fn(), trashFile: vi.fn(), ensureFolder: vi.fn(),
    exists: async name => name === path, requestUrl: vi.fn(), onOpenAsMarkdown: vi.fn(),
  });
  function saved() {
    const parsed = parseBoardFromMarkdown(raw);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.userNotes).toBe('Keep this Markdown.');
    return parsed.board;
  }
  return { adapter, saved, processFile };
}

// Exercise client.ts through the same JSON boundary as the local web server.
function web(initial = board(), mode: WorkspaceState['mode'] = 'local', firstSave?: Promise<void>) {
  let stored = structuredClone(initial);
  let storedInbox: InboxItem[] = mode === 'local' ? [clip] : [];
  const writes: BoardDocument[] = [];
  const fetch = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/__local/workspace' && mode === 'public') return new Response(null, { status: 404 });
    if (path === '/__local/workspace' || path === '/public-data.json') {
      return Response.json({ mode, site, boards: [stored, board('beta')], inbox: storedInbox });
    }
    if (path === '/__local/boards/' + initial.id && options?.method === 'PUT') {
      stored = JSON.parse(String(options.body));
      writes.push(stored);
      if (writes.length === 1) await firstSave;
      return Response.json(stored);
    }
    if (path === '/__local/boards/' + initial.id + '/demote' && options?.method === 'POST') {
      const { itemId } = JSON.parse(String(options.body));
      const res = demoteBoardItemToInbox(storedInbox, stored, itemId);
      stored = { ...res.board, updatedAt: new Date().toISOString() };
      storedInbox = res.inbox;
      writes.push(stored);
      if (writes.length === 1) await firstSave;
      return Response.json({ board: stored, inbox: storedInbox });
    }
    throw new Error('Unexpected request ' + path);
  });
  vi.stubGlobal('fetch', fetch);
  return { saved: () => stored, savedInbox: () => storedInbox, writes, fetch };
}

let root: Root;
let host: HTMLElement;
beforeAll(() => {
  // Run the shipped elements (including their shadow controls), without painting frames.
  for (const name of ['button', 'rating', 'tabs', 'toggle', 'tooltip', 'toast', 'checkbox', 'progress', 'slider']) {
    const script = readFileSync('public/rubber-hose-ui/' + name + '.js', 'utf8');
    new Function('requestAnimationFrame', script)(() => 1);
  }
});
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const render = (ui: ReactElement) => act(async () => root.render(ui));
const all = (selector: string, scope: ParentNode = host) => Array.from(scope.querySelectorAll<HTMLElement>(selector));
function one(selector: string, scope: ParentNode = host) {
  const matches = all(selector, scope);
  expect(matches.length, selector).toBe(1);
  return matches[0];
}
const click = (el: Element) => act(async () => {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, detail: 1 }));
});
async function key(key: string, modifiers: KeyboardEventInit = {}, type = 'keydown') {
  const ev = new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...modifiers });
  await act(async () => { (document.activeElement ?? document.body).dispatchEvent(ev); });
  return ev;
}
const undo = () => key('z', { metaKey: true });
const source = '[data-node-id="a"]';
const quick = '[data-source-peel="a"]';
const page3 = '[data-deck-card="cuts"] [data-source-remove]';
const triggerPeelKey = (el: HTMLElement) => act(async () => { el.click(); });
function obsidianTooltipFor(el: Element) {
  return el.closest('[aria-label]')?.getAttribute('aria-label') ?? null;
}

describe('Round 15 · removal and undo', () => {
  it('queues immediate ⌘Z behind a pending web save without reopening the drawer or flashing stale data', async () => {
    let release!: () => void;
    const initial = board();
    const { writes, saved } = web(initial, 'local', new Promise<void>(resolve => { release = resolve; }));
    await render(createElement(App));
    await click(one(source));
    expect(all('[data-deck-card="source"] header [data-source-remove]')).toHaveLength(0);
    await click(one('[data-deck-card="cuts"]'));
    await click(one(page3));
    expect(writes).toHaveLength(1);
    await undo();
    expect(all('.sb-source-card').map(el => el.dataset.nodeId)).toEqual(['b', 'a', 'c']);
    expect(writes).toHaveLength(1);
    await act(async () => release());
    expect(writes).toHaveLength(2);
    expect(saved()).toEqual({ ...initial, updatedAt: expect.any(String) });
    expect(all('[data-evidence-drawer], .sb-toast-error')).toHaveLength(0);
  });

  it('undoes successive removals separately, restoring shared connections only with both endpoints', async () => {
    const { saved } = web();
    await render(createElement(App));
    await triggerPeelKey(one(quick));
    const first = saved();
    await click(one('[data-node-id="b"]'));
    await click(one('[data-deck-card="cuts"]'));
    await click(one(page3));
    expect(saved().connections).toHaveLength(0);
    await undo();
    expect(saved()).toEqual({ ...first, updatedAt: expect.any(String) });
    await undo();
    expect(saved()).toEqual({ ...board(), updatedAt: expect.any(String) });
  });

  it.each([
    ['.sb-ai-del', 'note'], ['.sb-judgment-del', 'note'], ['[data-edge-id="in"] .sb-edge-del', 'connection'],
  ])('keeps %s independent of card deletion and restores its own edges in place', async (selector, kind) => {
    const { saved } = web();
    await render(createElement(App));
    if (kind === 'note') {
      await click(one(selector));
      expect(saved()).toEqual(board());
      expect(all('[data-note-inspector]')).toHaveLength(0);
      await triggerPeelKey(one(selector));
    } else await click(one(selector));
    expect(saved().items).toEqual(board().items);
    expect(saved().connections).toHaveLength(3);
    expect(all('[data-evidence-drawer]')).toHaveLength(0);
    expect(hover(one('.sb-toolbar [aria-label^="Undo"]'))).toBe('Undo ' + kind + ' removal');
    await undo();
    expect(saved()).toEqual({ ...board(), updatedAt: expect.any(String) });
  });

  for (const mode of ['web', 'Obsidian']) {
    it.each([['Cuts', page3], ['canvas', quick]])(mode + ' · %s peels card to Inbox and one ⌘Z restores it in place', async (_, selector) => {
      const initial = board();
      const obsidian = mode === 'Obsidian' ? vault(initial) : null;
      const store = obsidian ?? web(initial);
      await render(createElement(App, { adapter: obsidian?.adapter, disableHashSync: !!obsidian }));
      if (selector !== quick) {
        await click(one(source));
        expect(one('[data-evidence-drawer] .sb-tear-title').textContent).toBe('The original');
        expect(all('[data-deck-card="source"] header [data-source-remove]')).toHaveLength(0);
        await click(one('[data-deck-card="cuts"]'));
        expect(one(selector).closest('[data-pos="0"]')).toBeTruthy();
        expect(obsidianTooltipFor(one(selector))).toBe('Return card to Inbox (⌘Z to undo)');
      }
      const button = one(selector);
      button.focus();
      if (selector === quick) await triggerPeelKey(button);
      else await click(button);
      expect(all('[data-evidence-drawer], [data-overlay-backdrop], .sb-toast-error, ' + source)).toHaveLength(0);
      expect(one('.sb-app-shell').dataset.overlay).toBe('none');
      expect(one('.sb-canvas-stage').hasAttribute('inert')).toBe(false);
      const removed = store.saved();
      expect(removed.items).toEqual([initial.items[0], initial.items[2]]);
      expect(removed.connections).toEqual([initial.connections[1]]);
      expect(removed.aiNotes[0].sourceItemId).toBeUndefined();
      expect(removed.judgmentNotes[0].sourceItemId).toBeUndefined();
      expect(all('[data-edge-id]').map(el => el.dataset.edgeId)).toEqual(['other']);
      expect((await undo()).defaultPrevented).toBe(true);
      expect(store.saved()).toEqual({ ...initial, updatedAt: expect.any(String) });
      expect(all('.sb-source-card').map(el => el.dataset.nodeId)).toEqual(['b', 'a', 'c']);
      expect(all('[data-edge-id]').map(el => el.dataset.edgeId)).toEqual(['in', 'other', 'out', 'back']);
      expect(all('[data-evidence-drawer], .sb-toast-error')).toHaveLength(0);
      expect('writes' in store ? store.writes.length : store.processFile.mock.calls.length).toBe(2);
    });
  }
});

describe('Round 15 · pointer, keyboard and tool boundaries', () => {
  it('blocks accidental single click or rightward drag on peel corner, and peels to Inbox on right-to-left drag', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { writes, savedInbox } = web();
    await render(createElement(App));
    const button = one(quick);
    const unit = one('[data-node-wrapper="a"] .sb-source-unit');
    const capture = vi.fn();
    unit.setPointerCapture = capture;
    const bubbled = vi.fn();
    document.addEventListener('pointerdown', bubbled);
    document.addEventListener('click', bubbled);
    const opened = vi.fn();
    const observer = new MutationObserver(records => {
      if (records.some(r => [...r.addedNodes].some(n => n instanceof Element && n.matches('[data-evidence-drawer]')))) opened();
    });
    observer.observe(host, { childList: true, subtree: true });
    try {
      expectSilentPeel(button, 'Peel The original left to return to Inbox');
      const pointer = (target: EventTarget, type: string, x: number) => act(async () => {
        target.dispatchEvent(new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 3, pointerType: 'mouse',
          isPrimary: true, clientX: x, clientY: 120, button: 0, buttons: type === 'pointerup' ? 0 : 1,
        }));
      });
      // Dragging rightward (wrong direction) or clicking must NOT delete!
      await pointer(button, 'pointerdown', 300);
      await pointer(window, 'pointermove', 340);
      expect(all('.is-dragging, .is-drop-target, [data-evidence-drawer]')).toHaveLength(0);
      await pointer(window, 'pointerup', 340);
      await click(button);
      expect(capture).not.toHaveBeenCalled();
      expect(writes).toHaveLength(0);
      expect(all(source)).toHaveLength(1);
      // Now peel right-to-left past threshold -> returns card cleanly to Inbox!
      await pointer(button, 'pointerdown', 320);
      await pointer(window, 'pointermove', 80);
      expect(all('.sb-peel-flap-svg')).toHaveLength(1);
      await pointer(window, 'pointerup', 80);
      await act(async () => { vi.advanceTimersByTime(220); });
      expect(bubbled).not.toHaveBeenCalled();
      expect(opened).not.toHaveBeenCalled();
      expect(writes).toHaveLength(1);
      expect(all(source)).toHaveLength(0);
      expect(savedInbox().map(i => i.id)).toContain('a');
    } finally {
      vi.useRealTimers();
      observer.disconnect();
      document.removeEventListener('pointerdown', bubbled);
      document.removeEventListener('click', bubbled);
    }
  });

  it('keeps verdict edits on the card without a toolbar stamp', async () => {
    const { saved } = web();
    await render(createElement(App));
    expect(all('button[aria-label="Keep or reject stamp"]')).toHaveLength(0);
    await click(one('[data-source-plunger="b"]'));
    expect(saved().items.find(item => item.id === 'b')?.verdict).toBe('keep');
  });

  it.each([
    ['pen', 'Redline pen'], ['ellipse', 'Sketch circle'], ['rect', 'Sketch box'],
    ['arrow', 'Sketch arrow'], ['erase', 'Eraser'], ['pan', 'Pan canvas'],
    ['connect', 'Draw curved arrow'],
  ])('unmounts all quick peels and plungers while using %s', async (tool, name) => {
    const { writes } = web();
    await render(createElement(App));
    expect(all('[data-source-peel]')).toHaveLength(3);
    await click(one('button[aria-label="' + name + '"]'));
    expect(one('.sb-canvas-stage').classList.contains('tool-' + tool)).toBe(true);
    expect(all('[data-source-peel], [data-source-plunger], .sb-ai-del, .sb-judgment-del, .sb-edge-del')).toHaveLength(0);
    await click(one('[aria-label="Select and drag"]'));
    expect(all('[data-source-peel]')).toHaveLength(3);
    expect(writes).toHaveLength(0);
  });

  it('uses effective pan while Space is held, and keeps focused peel corner available for keyboard activation', async () => {
    web();
    await render(createElement(App));
    await key(' ', { code: 'Space' });
    expect(all('[data-source-peel]')).toHaveLength(0);
    await key(' ', { code: 'Space' }, 'keyup');
    const button = one(quick);
    button.focus();
    expect((await key(' ', { code: 'Space' })).defaultPrevented).toBe(false);
    expect(document.activeElement === one(quick)).toBe(true);
    await triggerPeelKey(button);
    expect(all(source + ', [data-evidence-drawer]')).toHaveLength(0);
  });

  it.each([page3, quick])('keeps ⌘Z in the deleting pane when %s disappears', async selector => {
    const first = vault();
    const second = vault(board('second'));
    await render(createElement('main', null, ...[first, second].map(({ adapter }) =>
      createElement(App, { adapter, disableHashSync: true }))));
    const [a, b] = all('.sb-app-shell');
    await triggerPeelKey(one(quick, a));
    if (selector !== quick) await click(one(source, b));
    if (selector === page3) await click(one('[data-deck-card="cuts"]', b));
    const button = one(selector, b);
    button.focus();
    if (selector === quick) await triggerPeelKey(button);
    else await click(button);
    expect(second.saved().items).toHaveLength(2);
    await undo();
    expect(second.saved().items).toEqual(board('second').items);
    expect(first.saved().items).toHaveLength(2);
  });

  it.each(['b', 'c'])('undo respects independent vault removal of neighbour %s and later typing', async neighbour => {
    const v = vault();
    await render(createElement(App, { adapter: v.adapter }));
    const original = v.saved();
    const otherEdit = deleteNode(original, neighbour);
    await v.processFile({ path: 'Storyboard/alpha.storyboard.md' }, () =>
      serializeBoardToMarkdown(otherEdit, { userNotes: 'Keep this Markdown.' }));
    await triggerPeelKey(one(quick));
    expect(v.saved().items.map(i => i.id)).toEqual([neighbour === 'b' ? 'c' : 'b']);
    const input = one('.sb-judgment-input');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'New take');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await undo();
    const restored = v.saved();
    expect(restored.items).toEqual(otherEdit.items);
    expect(restored.connections).toEqual(otherEdit.connections);
    expect(restored.judgmentNotes).toEqual([{ ...original.judgmentNotes[0], text: 'New take' }]);
  });
});

// Obsidian listens outside the shadow tree. Happy DOM exposes the original
// target, so take the first element in the composed path visible to document.
function hover(target: Element) {
  let tooltip: string | null | undefined;
  document.addEventListener('mouseover', event => {
    const visible = event.composedPath().find((node): node is Element =>
      node instanceof Element && node.getRootNode() === document);
    if (visible) tooltip = obsidianTooltipFor(visible);
  }, { once: true });
  target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, composed: true }));
  return tooltip;
}

const peelButtons = 'button.sb-peel-corner[data-source-peel], button.sb-peel-corner[data-note-peel]';
function expectSilentPeel(button: Element, name?: string) {
  expect(button.matches(peelButtons)).toBe(true);
  const id = button.getAttribute('aria-labelledby') ?? '';
  expect(id).toMatch(/^\S+$/);
  const label = one('span.sb-sr-only', button);
  expect(button.ownerDocument.getElementById(id)).toBe(label);
  expect(label.textContent).toEqual(name ?? expect.stringMatching(/\S/));
  expect(button.querySelector('svg[aria-hidden="true"] path')).not.toBeNull();
  for (const target of [button, ...button.querySelectorAll('*')]) {
    expect(target.matches('[aria-label], [title], [data-tip], [data-tooltip-position]')).toBe(false);
    expect(hover(target)).toBeNull();
  }
}

const controls = [
  'button', 'a[href]', 'input', 'textarea', 'select', 'label.sb-pocket-upload', '[role="button"]',
  'hose-button', 'hose-rating', 'hose-tabs', 'hose-toggle', 'hose-tooltip', 'hose-toast',
].join(',');
function auditControls() {
  const elements = all(controls);
  expect(elements.length).toBeGreaterThan(0);
  for (const el of elements) {
    if (el.matches(peelButtons)) {
      expectSilentPeel(el);
      continue;
    }
    const hint = el.getAttribute('aria-label');
    const context = el.outerHTML.slice(0, 160);
    expect(hint?.trim(), context).toBeTruthy();
    expect(obsidianTooltipFor(el), context).toBe(hint);
    for (const child of el.querySelectorAll('*')) {
      if (child.closest(controls) === el) expect(obsidianTooltipFor(child), context).toBe(hint);
    }
    if (el.localName.startsWith('hose-')) {
      const buttons = all('button', el.shadowRoot!);
      expect(buttons.length, context).toBeGreaterThan(0);
      for (const button of buttons) expect(hover(button), context).toBe(hint);
    }
  }
}
function expectSilentGroups(selectors: string[]) {
  for (const selector of selectors) {
    const group = one(selector);
    expect(hover(group), selector).toBeNull();
    const id = group.getAttribute('aria-labelledby');
    expect(id && document.getElementById(id)?.textContent?.trim(), selector).toBeTruthy();
  }
}
function expectReadOnly() {
  expect(all([
    '[data-source-remove]', '[data-source-peel]', '[data-source-plunger]', '.sb-paper-action.is-danger', '.sb-edge-del',
    '.sb-judgment-del', '.sb-ai-del', '.sb-fan-verdict-group', '.sb-judgment-input',
    '.sb-cutout-input', '.sb-tool-inbox', '.sb-pub-toggle', '.sb-board-del-btn',
  ].join(','))).toHaveLength(0);
  for (const el of all('[aria-label], [title], [data-tip]')) {
    for (const attr of ['aria-label', 'title', 'data-tip']) {
      expect(el.getAttribute(attr) ?? '').not.toMatch(
        /delete|remove .*board|drag|reorder|edit |undo|publish board|new board|inbox|redline|add margin|mark card|cross out|connect cards/i,
      );
    }
  }
  auditControls();
}

describe('Round 15 · Obsidian hover targets', () => {
  it('keeps the verification badge local to its icon, including on a rejected X card', async () => {
    const initial = board();
    initial.items[1] = {
      ...initial.items[1], sourceKind: 'x', verdict: 'reject',
      xData: {
        tweetId: '42', text: 'Read @name https://example.org', verified: true,
        handle: 'name', authorName: 'Name', createdAt: date, mediaAssets: ['photo.png', 'second.png'],
        metrics: { replies: 1, reposts: 2, likes: 3, views: 4 },
      },
    };
    const v = vault(initial);
    await render(createElement(App, { adapter: v.adapter }));
    expect(hover(one('.x-verified-icon path'))).toBe('Verified');
    expect(hover(one('.x-mention-text'))).toBeNull();
    expect(hover(one('.x-link-text'))).toBeNull();
    expectSilentPeel(one(quick), 'Peel The original left to return to Inbox');
    await click(one('.x-card-text'));
    expect(all('.sb-tear-plate img').map(hover)).toEqual([
      'Open image 1 for The original', 'Open image 2 for The original',
    ]);
    auditControls();
    await click(one('[data-deck-card="cuts"]'));
    await click(one(page3));
    await undo();
    expect(v.saved().items).toEqual(initial.items);
  });

  it('leaves deck wrappers silent and labels plunger, zoom, link and nested icons without clutter', async () => {
    const v = vault();
    await render(createElement(App, { adapter: v.adapter }));
    await click(one(source));
    expectSilentGroups(['.sb-drawer', '.sb-fan-dock']);
    expect(all('.sb-fan-deck-tabs')).toHaveLength(0);
    expect(all('.sb-cat-picker')).toHaveLength(0);
    expect(all('.sb-fan-verdict-group')).toHaveLength(0);
    expect(all('hose-button')).toHaveLength(0);
    expect(hover(one('.sb-modal-plunger'))).toBe('Tap to highlight, hold to cross out');
    expect(hover(one('.sb-fan-close-pin path'))).toBe('Close detail deck');
    expect(all('[data-deck-card="source"] header [data-source-remove]')).toHaveLength(0);
    expect(hover(one('.sb-tear-orig-link'))).toBe('Open original post in browser');
    expect(hover(one('.sb-tear-plate img'))).toBe('Open image 1 for The original');
    expect(hover(one('.sb-tear-title'))).toBeNull();
    expect(all('[data-clip-para]').map(hover)).toEqual(Array(2).fill('Clip verbatim quote'));
    auditControls();
    await click(one('[data-deck-card="ai"]'));
    expect(hover(one('.card-ai .sb-ai-prose p'))).toBeNull();
    expect(all('.card-ai .sb-ai-del')).toHaveLength(0);
    await click(one('[data-deck-card="cuts"]'));
    expect(hover(one('.sb-cutout-rm'))).toBe('Remove clipped note from board');
    expect(hover(one('.sb-cutout-input'))).toBe('Edit margin note');
    expect(hover(one('.sb-paper-action:not(.is-danger)'))).toBe('+ Margin Note');
    auditControls();
  });

  it('uses the current rating host across pages and actual shadow button clicks', async () => {
    const v = vault();
    await render(createElement(App, { adapter: v.adapter }));
    await click(one(source));
    const rating = one('hose-rating');
    expect(hover(rating)).toBe('Star rating for The original');
    const stars = all('button', rating.shadowRoot!);
    expect(stars).toHaveLength(5);
    expect(hover(stars[1])).toBe('Star rating for The original');
    await click(stars[1]);
    expect(v.saved().items[1].rating).toBe(2);
    await click(one('[data-clip-para="0"]'));
    expect(v.saved().judgmentNotes.at(-1)?.text).toBe('[PRINCIPLE] “Lead paragraph”');
    await click(one('[data-deck-card="cuts"]'));
    expect(one('[data-pos="0"]').dataset.deckCard).toBe('cuts');
    expect(hover(one('hose-rating'))).toBe('Conviction rating for The original');
    expect(rating.isConnected).toBe(false);
    await click(one('.sb-fan-close-pin'));
    await click(one('[data-node-id="b"]'));
    expect(hover(one('hose-rating'))).toBe('Star rating for Before');
    expect(all('hose-button')).toHaveLength(0);
  });

  it('resolves canvas SVG paths, ink dots, edge controls and both note kinds to their own actions', async () => {
    const v = vault();
    await render(createElement(App, { adapter: v.adapter }));
    expectSilentGroups(['.sb-toolbar', '.sb-ink-group', '.sb-edges-svg', '.sb-strokes-svg', '.sb-board-tabs']);
    for (const selector of ['.sb-ai-note', '.sb-ai-prose p', '.sb-judgment-note', '.sb-source-card[data-node-id="a"]',
      '.sb-edge-path.is-dashed', '[data-stroke-id="line"]']) {
      expect(hover(one(selector)), selector).toBeNull();
    }
    expectSilentPeel(one('.sb-ai-del[data-note-peel="ai"]'), 'Delete collaborator note');
    expectSilentPeel(one('.sb-judgment-del[data-note-peel="pink"]'), 'Delete margin note');
    expect(hover(one('.sb-judgment-input'))).toBe('Edit margin note');
    expect(hover(one('.sb-tool-inbox .sb-tool-badge'))).toBe('Inbox (1)');
    expect(hover(one('.sb-tool-btn.pen-nib svg'))).toBe('Redline pen');
    expect(hover(one('[data-ink="navy"] .sb-ink-dot'))).toBe('Blueprint Navy ink');
    expect(hover(one('[data-ink="charcoal"] .sb-ink-dot'))).toBe('Charcoal Ink');
    expect(hover(one('.sb-station-more'))).toBe('Board options for alpha');
    expect(hover(one('.sb-edge-ghost-actions .sb-edge-del'))).toBe('Delete connection');
    expect(hover(one('[data-edge-label="in"] .sb-edge-del'))).toBe('Delete connection');
    expect(hover(one('[data-edge-label="in"] span'))).toBe('Edit connection label');
    auditControls();
    await click(one('[data-edge-label="in"] span'));
    expect(hover(one('.sb-edge-input'))).toBe('Edit connection label');
    await key('Escape');
    await triggerPeelKey(one(quick));
    expect(hover(one('[aria-label="Undo card removal"] svg'))).toBe('Undo card removal');
    await click(one('[aria-label="Undo card removal"]'));
    expect(v.saved().items).toEqual(board().items);
    expect(hover(one('[aria-label="Undo sketch"]'))).toBe('Undo sketch');
  });

  it('covers conditional top bar controls, drag grips, confirmation and draft form fields', async () => {
    web();
    await render(createElement(App));
    const grip = all('[data-board-tab-slug="alpha"] circle')[0];
    expect(hover(grip)).toBe('alpha: default opening board (drag to reorder)');
    expect(hover(one('[data-board-tab-slug="beta"] span'))).toBe('beta: click to open (drag to reorder)');
    expect(hover(one('.sb-station-more.is-active'))).toBe('Board options for alpha');
    await click(one('.sb-station-more.is-active'));
    expect(one('.sb-hose-ctx-btn.is-danger').textContent).toBe('Move board to Trash');
    await click(one('.sb-hose-ctx-btn.is-danger'));
    expect(one('.sb-hose-ctx-btn.is-armed').textContent).toBe('Click again to confirm Trash');
    auditControls();
    await key('Escape');
    await click(one('[aria-label="Rename workspace"]'));
    expect(hover(one('[aria-label="Workspace title"]'))).toBe('Workspace title');
    await key('Escape');
    await click(one('.add-tab'));
    expect(hover(one('.sb-new-board-pop input'))).toBe('New board title');
    expect(hover(one('.sb-new-board-pop button'))).toBe('Create draft board');
    auditControls();
  });

  it('keeps Inbox controls independent of the folder and delivers the complete pin hint', async () => {
    const v = vault();
    await render(createElement(App, { adapter: v.adapter }));
    await click(one('[aria-label="Pan canvas"]'));
    await click(one('.sb-tool-inbox'));
    expectSilentGroups(['[data-inbox-panel]']);
    expect(hover(one('.sb-pocket-item-title'))).toBeNull();
    expect(hover(one('.sb-pocket-close svg path'))).toBe('Close inbox');
    expect(hover(one('.sb-pocket-pin'))).toBe('Pin Fresh link onto current board');
    expect(hover(one('.sb-pocket-rm'))).toBe('Delete Fresh link');
    expect(hover(one('.sb-pocket-upload path'))).toMatch(/^Upload screenshot/);
    await click(one('.sb-pocket-upload'));
    expect(hover(one('.sb-pocket-caption-input'))).toBe('Optional image caption');
    auditControls();
    await click(one('.sb-pocket-pin'));
    expect(one('.sb-action-status').textContent).toMatch(/peel.*left.*return/i);
    expect(all('[data-inbox-panel]')).toHaveLength(0);
    const pinned = one('.tool-select [data-source-peel="pin"]');
    expectSilentPeel(pinned, 'Peel Fresh link left to return to Inbox');
    const before = v.saved();
    await triggerPeelKey(pinned);
    expect(v.saved().items).toEqual(board().items);
    await undo();
    expect(v.saved().items).toEqual(before.items);
  });
});

describe('Round 15 · read-only and inactive surfaces', () => {
  it.each(['web', 'Obsidian'])('never offers board mutation on any public %s page, even after clipping', async mode => {
    const v = vault();
    const backend = web(board(), 'public');
    if (mode === 'Obsidian') {
      const load = v.adapter.loadWorkspace;
      v.adapter.loadWorkspace = async () => ({ ...await load(), mode: 'public', inbox: [] });
    }
    await render(createElement(App, mode === 'Obsidian' ? { adapter: v.adapter } : {}));
    expect(hover(one('.sb-tool-btn[aria-pressed="true"]'))).toBe('Select card');
    expect(hover(one('[aria-current="page"] span'))).toBe('Open alpha');
    expect(hover(one('[data-edge-label="in"] span'))).toBeNull();
    expectReadOnly();
    await click(one('[aria-label="Pan canvas"]'));
    expectReadOnly();
    await click(one('[aria-label="Select card"]'));
    await click(one(source));
    for (const page of ['source', 'ai', 'cuts']) {
      await click(one('[data-deck-card="' + page + '"]'));
      expect(one('[data-pos="0"]').dataset.deckCard).toBe(page);
      expectReadOnly();
      if (page !== 'ai') {
        const rating = one('hose-rating');
        expect(rating.hasAttribute('disabled')).toBe(true);
        expect(all('button:disabled', rating.shadowRoot!)).toHaveLength(5);
        expect(hover(rating)).toBe((page === 'source' ? 'Star' : 'Conviction') + ' rating for The original (read-only)');
        await act(async () => { rating.dispatchEvent(new Event('change', { bubbles: true })); });
      }
    }
    await click(one('[data-deck-card="source"]'));
    await click(one('[data-clip-para="0"]'));
    await click(one('[data-deck-card="cuts"]'));
    expect(one('.sb-cutout-rm').getAttribute('aria-label')).toBe('Remove clipped note');
    expectReadOnly();
    await click(one('.sb-cutout-rm'));
    await click(one('.sb-fan-close-pin'));
    expect((await undo()).defaultPrevented).toBe(false);
    expectReadOnly();
    expect(backend.writes).toHaveLength(0);
    expect(v.processFile).not.toHaveBeenCalled();
    if (mode === 'Obsidian') expect(backend.fetch).not.toHaveBeenCalled();
  });

  it('removes both actions and replaces live ratings when edit permission is revoked in an open deck', async () => {
    const initial = board();
    const remove = vi.fn();
    const rate = vi.fn();
    const drawer = (editable: boolean, onDeleteItem?: () => void) => render(createElement(EvidenceDrawer, {
      board: initial, item: initial.items[1], editable, onClose: vi.fn(), onDeleteItem,
      onSetRating: rate, onSetVerdict: vi.fn(), onUpdateNote: vi.fn(), onDeleteNote: vi.fn(),
    }));
    await drawer(true);
    expect(all(page3)).toHaveLength(0);
    await drawer(true, remove);
    expect(all(page3)).toHaveLength(1);
    const oldRating = one('hose-rating');
    await drawer(false, remove);
    expectReadOnly();
    expect(oldRating.isConnected).toBe(false);
    oldRating.dispatchEvent(new Event('change'));
    expect(rate).not.toHaveBeenCalled();
    await click(one('[data-deck-card="cuts"]'));
    expectReadOnly();
    expect(remove).not.toHaveBeenCalled();
  });

  it('prevents clicks on a removal button in a back card from firing a deletion', async () => {
    const { writes } = web();
    await render(createElement(App));
    await click(one(source));
    expect(one(page3).closest('[inert]') !== null).toBe(true);
    await click(one(page3));
    expect(one('[data-pos="0"]').dataset.deckCard).toBe('cuts');
    expect(writes).toHaveLength(0);
  });

  it.each(['local', 'public'] as const)('keeps mobile %s read-only with independently named filters', async mode => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(400);
    web(board(), mode);
    await render(createElement(App));
    expect(all('[data-mobile-stream]')).toHaveLength(1);
    expectSilentGroups(['.sb-mobile-chips[role="group"]']);
    expect(all('.sb-chip').map(hover)).toContain('Show cards from alpha');
    expectReadOnly();
    await click(all(source)[0]);
    expect(hover(one('hose-rating'))).toMatch(/read-only/);
    expectReadOnly();
  });
});

describe('Round 15 · delete hit targets', () => {
  it.each([
    [quick, '.sb-source-card'],
    ['.sb-ai-del', '.sb-ai-note'],
    ['.sb-judgment-del', '.sb-judgment-note'],
    ['[data-edge-id="in"] .sb-edge-del', '.sb-edge-pill'],
    ['[data-edge-id="out"] .sb-edge-del', '.sb-edge-ghost-actions'],
  ])('keeps invisible %s out of hit testing until hover or keyboard focus', async (selector, wrapper) => {
    web();
    await render(createElement(App));
    // Happy DOM has no hit testing or :focus-within. Feed these two states to
    // the actual stylesheet, leaving selector scope and the cascade intact.
    const stylesheet = document.createElement('style');
    stylesheet.textContent = readFileSync('src/styles/app.css', 'utf8')
      .replaceAll(':hover', '[data-test-hover]')
      .replaceAll(':focus-within', '[data-test-focus]');
    document.head.appendChild(stylesheet);
    try {
      const button = one(selector);
      const parent = button.closest(wrapper)!;
      expect(getComputedStyle(button).opacity).toBe('0');
      expect(getComputedStyle(button).pointerEvents).toBe('none');
      for (const state of ['data-test-hover', 'data-test-focus']) {
        if (state === 'data-test-focus') {
          button.focus();
          expect(document.activeElement === button).toBe(true);
        }
        parent.setAttribute(state, '');
        // Invalidate Happy DOM's cached selector match.
        button.setAttribute('data-test-state', state);
        expect(Number(getComputedStyle(button).opacity)).toBeGreaterThan(0);
        expect(getComputedStyle(parent).opacity).not.toBe('0');
        expect(getComputedStyle(button).pointerEvents).toBe('auto');
        parent.removeAttribute(state);
      }
    } finally {
      stylesheet.remove();
    }
  });
});
