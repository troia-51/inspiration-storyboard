// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"navigation":{"disableMainFrameNavigation":true}}}
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { buildTooltipProps, TooltipHostProvider } from '../src/api/TooltipHostContext';
import { StoryboardCanvas } from '../src/components/StoryboardCanvas';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { createBoard } from '../src/core/store';
import { serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import type { BoardDocument, InboxItem } from '../src/core/types';
import { createObsidianVaultAdapter, DEFAULT_OBSIDIAN_SETTINGS } from '../src/obsidian/vaultAdapter';

describe('buildTooltipProps', () => {
  const spec = { ariaLabel: 'Pan', dataTip: 'Pan [H]', title: 'Drag the canvas', position: 'top' } as const;

  it('leaves the label and optional position to Obsidian', () => {
    expect(buildTooltipProps('obsidian', spec)).toStrictEqual({
      'aria-label': 'Pan', 'data-tooltip-position': 'top',
    });
    expect(buildTooltipProps('obsidian', { ariaLabel: 'Close', title: 'Close (Esc)' }))
      .toStrictEqual({ 'aria-label': 'Close' });
  });

  it('uses only the web shortcut hint when both hints are supplied', () => {
    expect(buildTooltipProps('web', spec)).toStrictEqual({ 'aria-label': 'Pan', 'data-tip': 'Pan [H]' });
  });

  it.each(['', '   '])('falls back to a non-empty web title and omits blank hints (%j)', blank => {
    expect(buildTooltipProps('web', { ...spec, dataTip: blank }))
      .toStrictEqual({ 'aria-label': 'Pan', title: 'Drag the canvas' });
    expect(buildTooltipProps('web', { ...spec, dataTip: blank, title: blank }))
      .toStrictEqual({ 'aria-label': 'Pan' });
  });
});

const date = '2026-12-20T00:00:00Z';
const inbox: InboxItem[] = [{ id: 'clip', title: 'Fresh link', sourceKind: 'other', tags: [], createdAt: date }];
const emptyBoard = (slug: string) => createBoard({ slug, title: slug, updatedAt: date, published: true });
const box = { x: 0, y: 0, width: 300 };
const board: BoardDocument = {
  ...emptyBoard('alpha'),
  items: [
    {
      ...box, id: 'post', title: 'Field notes', sourceKind: 'x', verdict: 'none', tags: [],
      createdAt: date, url: 'https://x.com/author/status/42',
      xData: {
        tweetId: '42', handle: 'author', authorName: 'Author', verified: true, createdAt: date,
        text: 'A paragraph to clip', mediaAssets: ['photo.png'],
        metrics: { replies: 1, reposts: 2, likes: 3, views: 4 },
      },
    },
    {
      ...box, x: 400, id: 'local', title: 'Reference', sourceKind: 'other', verdict: 'none',
      tags: [], createdAt: date, vaultLink: { path: 'Notes/Reference.md' },
    },
  ],
  judgmentNotes: [{ ...box, y: 450, id: 'pink', sourceItemId: 'post', text: 'Margin note' }],
  aiNotes: [{
    ...box, x: 400, y: 450, id: 'blue', sourceItemId: 'post', commentary: 'Second opinion',
    breakdown: { sourceKind: 'other', keyTakeaway: 'Test it', tradeoff: 'Time', whenToUse: 'Today' },
  }],
  connections: [
    { id: 'named', fromId: 'post', toId: 'local', label: 'Related' },
    { id: 'unnamed', fromId: 'blue', toId: 'pink' },
  ],
};

function vault(singleFileMode: boolean) {
  const path = 'Storyboard/alpha.storyboard.md';
  const files = new Map([
    [path, serializeBoardToMarkdown(board)],
    ['Storyboard/beta.storyboard.md', serializeBoardToMarkdown(emptyBoard('beta'))],
    ['Storyboard/Research/gamma.storyboard.md', serializeBoardToMarkdown(emptyBoard('gamma'))],
    ['Notes/Reference.md', 'Reference material'],
  ]);
  return createObsidianVaultAdapter({
    getMarkdownFiles: () => Array.from(files.keys(), path => ({ path })),
    getFileByPath: path => files.has(path) ? { path } : null,
    exists: async path => files.has(path),
    readFile: async file => files.get(file.path)!,
    getSettings: () => ({ ...DEFAULT_OBSIDIAN_SETTINGS, inbox }),
    getResourcePath: path => 'app://vault/' + path,
    pickVaultFile: async () => 'Notes/Reference.md', openVaultFile: vi.fn(),
    createFile: vi.fn(), createBinary: vi.fn(), trashFile: vi.fn(), ensureFolder: vi.fn(),
    processFile: async (file, update) => {
      const raw = update(files.get(file.path)!);
      files.set(file.path, raw);
      return raw;
    },
    saveSettings: vi.fn(), requestUrl: vi.fn(),
  }, { singleFilePath: singleFileMode ? path : undefined });
}

let root: Root;
let host: HTMLElement;
const violations = new Map<string, Set<string>>();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  violations.clear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function one(selector: string) {
  const nodes = host.querySelectorAll<HTMLElement>(selector);
  expect(nodes.length, selector).toBe(1);
  return nodes[0];
}

function expectNames(selector: string, names: string[]) {
  const actual = Array.from(host.querySelectorAll(selector), el => el.getAttribute('aria-label'));
  expect.soft(actual.sort(), selector).toEqual([...names].sort());
}

function expectPeelNames(kind: 'source' | 'note', names: Record<string, string>) {
  const attr = `data-${kind}-peel`;
  expect(host.querySelectorAll(`[${attr}]`)).toHaveLength(Object.keys(names).length);
  for (const [id, name] of Object.entries(names)) {
    const button = one(`button.sb-peel-corner[${attr}="${id}"]`);
    expect(button.querySelector('span.sb-sr-only')?.textContent, id).toBe(name);
  }
}

// The same controls survive many overlay changes. Count each name once per rule
// and report all failures after visiting every state, without printing the DOM.
function record(rule: string, element: Element) {
  const labels = violations.get(rule) ?? new Set<string>();
  labels.add(element.closest('[aria-label]')?.getAttribute('aria-label') || element.getAttribute('class') || element.localName);
  violations.set(rule, labels);
}

function finishAudit() {
  if (!violations.size) return;
  throw new Error(Array.from(violations, ([rule, labels]) =>
    `${rule} (${labels.size} distinct labels, e.g. "${labels.values().next().value}")`).join('\n'));
}

const topButtons = '.sb-toolbar button, .sb-zoom-pill button, .sb-note-inspector-dock button, .sb-fan-dock button, .sb-image-dock button';
function assertControlLabels(root: ParentNode) {
  for (const el of root.querySelectorAll('button, a[href], input, textarea, .sb-pocket-upload, hose-rating')) {
    if (el.matches('button.sb-peel-corner[data-source-peel], button.sb-peel-corner[data-note-peel]')) {
      const labelId = el.getAttribute('aria-labelledby');
      const label = el.querySelector('span.sb-sr-only');
      if (!labelId || /\s/.test(labelId) || !label?.textContent?.trim() || el.ownerDocument.getElementById(labelId) !== label) {
        record('Invalid peel label', el);
      }
      if (!el.querySelector('svg[aria-hidden="true"] path')) record('Missing peel icon path', el);
      for (const target of [el, ...el.querySelectorAll('*')]) {
        if (target.matches('[aria-label], [title], [data-tip], [data-tooltip-position]')) record('Unexpected peel hint', target);
        if (target.closest('[aria-label]')) record('Unexpected peel tooltip', target);
      }
      continue;
    }
    if (el.matches('[data-note-inspector] textarea')) {
      const labelId = el.getAttribute('aria-labelledby');
      if (!labelId || !el.ownerDocument.getElementById(labelId)?.textContent?.trim()) record('Missing editor label', el);
      if (el.closest('[aria-label]')) record('Unexpected editor tooltip', el);
      continue;
    }
    if (!el.getAttribute('aria-label')?.trim()) record('Missing aria-label', el);
  }
}

function assertSingleObsidianTooltipSource(root: ParentNode) {
  assertControlLabels(root);
  for (const el of root.querySelectorAll('[data-tip]')) record('Unexpected data-tip', el);
  for (const el of root.querySelectorAll('[title]')) {
    if (el.getAttribute('title')?.trim() && el.closest('[aria-label]')) record('title competes with aria-label', el);
  }
  for (const button of root.querySelectorAll(topButtons)) {
    if (button.getAttribute('data-tooltip-position') !== 'top') record('Expected data-tooltip-position="top"', button);
  }
}

const webTools: Record<string, string> = {
  'Select and drag': 'Select & drag [V]', 'Pan canvas': 'Pan canvas [H / Space]',
  'Lasso select': 'Lasso select [S]', 'Redline pen': 'Freehand pen [P]', 'Sketch circle': 'Sketch circle [O]',
  'Sketch box': 'Sketch box [R]', 'Sketch arrow': 'Sketch arrow [L]',
  'Text tool': 'Text [T]', Eraser: 'Eraser [E]', 'Undo sketch': 'Undo sketch [⌘Z]',
  'Fit board or step through cards': 'Fit / Step focus [F]', 'Add margin note': 'Add margin note [N]',
  'Draw curved arrow': 'Connect cards [A]', 'Draw dashed arrow': 'Connect cards (dashed) [⇧A]', 'Inbox (1)': 'Inbox (1) [I]',
};

const shortcutKeys: Record<string, string> = {
  'Select and drag': 'V', 'Pan canvas': 'H', 'Lasso select': 'S', 'Redline pen': 'P', 'Sketch circle': 'O',
  'Sketch box': 'R', 'Sketch arrow': 'L', 'Text tool': 'T', Eraser: 'E',
  'Fit board or step through cards': 'F', 'Add margin note': 'N', 'Draw curved arrow': 'A', 'Draw dashed arrow': '⇧A', 'Inbox (1)': 'I',
};

function assertWebTooltipSources(root: ParentNode) {
  assertControlLabels(root);
  for (const el of root.querySelectorAll('[data-tip][title]')) record('Both data-tip and title', el);
  for (const el of root.querySelectorAll('[data-tooltip-position]')) record('Unexpected web tooltip position', el);
  for (const el of root.querySelectorAll('.sb-toolbar .sb-tool-btn')) {
    const label = el.getAttribute('aria-label') ?? '';
    if (el.getAttribute('data-tip') !== webTools[label]) record('Wrong web data-tip', el);
    if (el.hasAttribute('title')) record('Extra web tool hint', el);
  }
  const titled = [
    '.sb-ink-btn', '.sb-zoom-pill button', '.sb-hose-nav-overlay button', '[data-note-inspector] button',
    '[data-inbox-panel] button', '.sb-pocket-upload', '[data-evidence-drawer] button', '.sb-tear-plate',
    '.sb-card-plunger', '.sb-edge-del', '.sb-tear-orig-link',
  ];
  for (const el of root.querySelectorAll(titled.join(','))) {
    if (!el.getAttribute('title')?.trim()) record('Missing web title', el);
  }
}

const plunger = 'Tap to highlight, hold to cross out';
const zoom = ['Zoom out', 'Reset zoom to 100%', 'Zoom in'];
const inspector = '[data-note-inspector]';

function checkCanvas(embedded: boolean) {
  const tools = Object.keys(webTools);
  if (embedded) tools.push('Link local Vault file');
  expectNames('.sb-toolbar .sb-tool-btn', tools);
  for (const label of tools) {
    const button = one(`.sb-toolbar .sb-tool-btn[aria-label="${label}"]`);
    const key = shortcutKeys[label];
    const caps = button.querySelectorAll('.sb-tool-key');
    expect(button.classList.contains('has-shortcut'), label).toBe(Boolean(key));
    expect(caps, label).toHaveLength(key ? 1 : 0);
    if (!key) continue;
    expect(caps[0].localName, label).toBe('span');
    expect(caps[0].textContent, label).toBe(key);
    expect(caps[0].getAttribute('aria-hidden'), label).toBe('true');
    expect(caps[0].matches('[aria-label], [title], [data-tip]'), label).toBe(false);
  }
  expect(one('.sb-tool-inbox .sb-tool-badge').textContent).toBe('1');
  expectNames('.sb-toolbar .sb-ink-group .sb-ink-btn', [
    'Crimson Red ink', 'Blueprint Navy ink', embedded ? 'Charcoal Ink' : 'Charcoal Ink ink', 'Terracotta ink',
  ]);
  expectNames('.sb-zoom-pill button', ['Zoom out', 'Reset zoom to fit (⌘0)', 'Zoom in']);
  expectNames('.sb-zoom-val', ['Reset zoom to fit (⌘0)']);
  expectNames('.sb-edge-pill .sb-edge-del', ['Delete connection']);
  expectNames('.sb-edge-ghost-actions .sb-edge-del', ['Delete connection']);
  expectNames('.sb-edge-pill span', ['Edit connection label']);
  expectPeelNames('source', {
    post: 'Peel Field notes left to return to Inbox',
    local: 'Peel Reference left to remove from board',
  });
  expectPeelNames('note', { blue: 'Delete collaborator note', pink: 'Delete margin note' });
  expectNames('[data-source-plunger]', [plunger, plunger]);
  expectNames('[data-note-plunger]', [plunger, plunger]);
  if (embedded) expectNames('.vault-note-link-btn', ['Open Notes/Reference.md in Obsidian']);
  expectNames('.x-verified-icon', ['Verified']);
  const metrics = host.querySelectorAll('.x-metrics-bar span');
  if (embedded) expect(metrics).toHaveLength(4);
  else expect(Array.from(metrics, el => el.getAttribute('title'))).toEqual(['Replies', 'Reposts', 'Likes', 'Views']);
}

function checkNavigation(embedded: boolean) {
  const tabs = ['alpha: default opening board (drag to reorder)', 'beta: click to open (drag to reorder)'];
  const actions = ['Rename workspace', 'Board options for alpha', 'Board options for beta', 'New board'];
  if (embedded) {
    tabs.push('Open gamma');
    actions.push('Board options for gamma', 'New board in Research', 'Switch to project Storyboard',
      'Switch to project Research', 'New project folder');
  }
  expectNames('.sb-wavy-tabs button', tabs);
  expectNames('.sb-hose-nav-overlay button', [...tabs, ...actions]);
}

async function exerciseWorkspace(mode: 'Obsidian' | 'Single file' | 'Web') {
  const embedded = mode !== 'Web';
  const singleFileMode = mode === 'Single file';
  if (!embedded) {
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      if (path !== '/__local/workspace') throw new Error('Unexpected request ' + path);
      return Response.json({ mode: 'local', site: DEFAULT_OBSIDIAN_SETTINGS.site, boards: [board, emptyBoard('beta')], inbox });
    }));
  }
  await act(async () => root.render(embedded
    ? createElement(App, { adapter: vault(singleFileMode), disableHashSync: true, singleFileMode })
    : createElement(App)));

  one('.sb-app-shell');
  const audit = embedded ? assertSingleObsidianTooltipSource : assertWebTooltipSources;
  async function click(selector: string) {
    await act(async () => {
      one(selector).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, detail: 1 }));
    });
    audit(host);
  }

  audit(host);
  checkCanvas(embedded);
  if (singleFileMode) {
    one('.sb-app-shell.is-single-file');
    expect(host.querySelector('.sb-hose-nav-overlay')).toBeNull();
  } else checkNavigation(embedded);

  await click('[aria-label="Inbox (1)"]');
  const inboxActions = ['Close inbox', 'Capture URL into Inbox'];
  expectNames('[data-inbox-panel] button', [...inboxActions, 'Pin Fresh link onto current board', 'Delete Fresh link']);
  expectNames('.sb-pocket-upload', ['Upload screenshot or image (or press ⌘V anywhere)']);
  await click('.sb-pocket-rm');
  expectNames('[data-inbox-panel] button', [...inboxActions, 'Confirm delete Fresh link', 'Cancel delete']);
  await click('[data-inbox-cancel-delete]');
  await click('.sb-pocket-close');

  const dock = [...zoom, 'Locate on board'];
  const noteActions = [plunger, 'Open linked card', 'Close note inspector', ...dock];
  await click('[data-node-id="pink"]');
  expectNames(inspector + '[data-note-kind="judgment"] button', noteActions);
  expectNames('.sb-note-inspector-dock button', dock);
  expect(one('.sb-inspector-close').hasAttribute('data-tooltip-position')).toBe(false);
  await click('.sb-inspector-close');
  await click('[data-node-id="blue"]');
  expectNames(inspector + '[data-note-kind="ai"] button', [...noteActions, 'Edit AI commentary']);
  expectNames('.sb-note-inspector-dock button', dock);
  await click('button[aria-label="Edit AI commentary"]');
  expectNames(inspector + ' button', [...noteActions, 'Cancel editing', 'Save AI commentary']);
  await click('[aria-label="Cancel editing"]');
  await click('.sb-inspector-close');

  await click('[data-node-id="post"]');
  one('[data-evidence-drawer] [data-deck-card="source"][data-pos="0"]');
  expectNames('.sb-fan-dock button', zoom);
  expectNames('.sb-fan-deck .sb-modal-plunger, .sb-fan-close-pin', [plunger, 'Close detail deck']);
  expectNames('.card-source .sb-tear-orig-link, .card-source .sb-tear-plate, .card-source .sb-snip-btn, hose-rating',
    ['Open original post in browser', 'Open image 1 for Field notes', 'Clip verbatim quote', 'Star rating for Field notes']);
  await click('.sb-tear-plate img');
  expectNames('.sb-image-dock button', [...zoom, 'Close image lightbox']);
  expectNames('[data-image-lightbox] button', [...zoom, 'Close image lightbox', 'Zoom image to 175%']);
  await click('[data-image-lightbox] img');
  expectNames('[data-image-lightbox] button', [...zoom, 'Close image lightbox', 'Reset image zoom to 100%']);
  await click('[aria-label="Close image lightbox"]');
  await click('[data-deck-card="cuts"]');
  one('[data-deck-card="cuts"][data-pos="0"]');
  expectNames('.card-cuts button, .card-cuts hose-rating', [
    'Remove clipped note from board', '+ Margin Note', 'Return card to Inbox (⌘Z to undo)', 'Conviction rating for Field notes',
  ]);
  expect(one('.card-cuts [aria-label="+ Margin Note"]').getAttribute('title'))
    .toBe(embedded ? null : 'Add margin note on canvas (N)');
  if (embedded) {
    await click('.sb-fan-close-pin');
    await click('[data-node-id="local"]');
    expectNames('.card-source .sb-tear-orig-link', ['Open in Obsidian']);
  }
  finishAudit();
}

describe('Storyboard hover hints and accessible names', () => {
  it('handles N, I and T in a focused Obsidian canvas and leaves ⌘N to Obsidian', async () => {
    await act(async () => root.render(createElement(App, { adapter: vault(false), disableHashSync: true })));
    const shell = one('.sb-app-shell');
    async function press(key: string, metaKey = false) {
      const event = new KeyboardEvent('keydown', { key, metaKey, bubbles: true, cancelable: true });
      await act(async () => {
        shell.focus();
        shell.dispatchEvent(event);
      });
      return event.defaultPrevented;
    }

    const notes = () => shell.querySelectorAll('.sb-judgment-note');
    expect(notes()).toHaveLength(1);
    expect(await press('n')).toBe(true);
    expect(notes()).toHaveLength(2);
    expect(await press('n', true)).toBe(false);
    expect(notes()).toHaveLength(2);

    expect(await press('i')).toBe(true);
    expect(one('.sb-tool-inbox').getAttribute('aria-expanded')).toBe('true');
    one('[data-inbox-panel]');
    expect(await press('i')).toBe(true);
    expect(one('.sb-tool-inbox').getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('[data-inbox-panel]')).toBeNull();

    expect(await press('t')).toBe(true);
    expect(one('[aria-label="Text tool"]').getAttribute('aria-pressed')).toBe('true');
    one('.sb-canvas-stage.tool-text');
  });

  it.each(['Web', 'Obsidian'])('labels board options and the last-board restriction on %s', async mode => {
    const embedded = mode === 'Obsidian';
    await act(async () => root.render(createElement(App, {
      adapter: embedded ? vault(false) : undefined, disableHashSync: true,
      initialLoad: Promise.resolve({ mode: 'local' as const, site: DEFAULT_OBSIDIAN_SETTINGS.site, boards: [board], inbox }),
    })));
    await act(async () => one('[aria-label="Board options for alpha"]').click());
    expectNames('.sb-hose-ctx-menu button', [
      'Rename board', ...(embedded ? ['Open as Markdown', 'Reveal in Vault'] : ['Move to Draft']), 'Keep at least one board',
    ]);
    const lastBoard = one('.sb-hose-ctx-menu button:disabled');
    expect(lastBoard.getAttribute('aria-label')).toBe('Keep at least one board');
    expect(lastBoard.getAttribute('title')).toBe(embedded ? null : 'Keep at least 1 board in the workspace');
    expect(one('.sb-hose-ctx-menu').querySelector('[data-tip], [title]:not(:disabled)')).toBeNull();

    await act(async () => one('[aria-label="Rename board"]').click());
    expectNames('.sb-hose-ctx-rename button', ['Save', 'Cancel']);
    expect(one('.sb-hose-ctx-rename').querySelector('[data-tip], [title]')).toBeNull();
  });

  it.each(['embedded prop', 'context'])('applies Obsidian hints to the canvas and its cards via %s', async source => {
    const canvas = createElement(StoryboardCanvas, {
      board, embedded: source === 'embedded prop', editable: true, selectedItemId: null, inboxCount: 1,
      viewportCenterRef: { current: { x: 0, y: 0 } },
      onSelectItem: vi.fn(), onMoveNode: vi.fn(), onAddConnection: vi.fn(), onUpdateConnectionLabel: vi.fn(),
      onDeleteConnection: vi.fn(), onAddJudgmentNote: vi.fn(), onUpdateJudgmentNote: vi.fn(), onDeleteNode: vi.fn(),
      onCycleVerdict: vi.fn(), onToggleInbox: vi.fn(), onPickVaultFile: vi.fn(), onOpenVaultFile: vi.fn(),
    });
    await act(async () => root.render(source === 'context'
      ? createElement(TooltipHostProvider, { mode: 'obsidian', children: canvas })
      : canvas));
    checkCanvas(true);
    assertSingleObsidianTooltipSource(host);
    finishAudit();
  });

  it('keeps Obsidian hints on the mobile stream and read-only clips', async () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(390);
    await act(async () => root.render(createElement(App, { adapter: vault(false), disableHashSync: true })));
    await act(async () => one('[data-mobile-stream] [data-node-id="post"]').click());
    await act(async () => one('.sb-snip-btn').click());
    expectNames('.sb-cutout-rm', ['Remove clipped note']);
    assertSingleObsidianTooltipSource(host);
    finishAudit();
  });

  it('uses a single Obsidian tooltip source across projects, canvas and overlays', () => exerciseWorkspace('Obsidian'));
  it('keeps single-file Obsidian controls labelled and positioned without navigation', () => exerciseWorkspace('Single file'));
  it('preserves web tool shortcuts and native titles across overlays', () => exerciseWorkspace('Web'));
});
