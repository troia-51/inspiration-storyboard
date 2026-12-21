// @vitest-environment happy-dom
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import postcss from 'postcss';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { App, uniqueBoardSlug } from '../src/App';
import { createBoardRemote } from '../src/api/client';
import type { WorkspaceAdapter } from '../src/api/storageAdapter';
import type { EdgeNodeBox } from '../src/core/edgeRouting';
import { attachChildToParent } from '../src/core/reparenting';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { addConnection, createBoard, deleteNode, moveNode, promoteInboxItemToBoard } from '../src/core/store';
import { parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import { isValidBoardSlug, isValidId, type BoardDocument, type InboxItem } from '../src/core/types';
import { restoreDeletion, type DeletedTarget } from '../src/core/undoHistory';
import {
  INITIAL_INTERACTION_STATE, reconcileInteractionState, workspaceInteractionReducer,
  type WorkspaceInteractionAction, type WorkspaceInteractionState,
} from '../src/core/workspaceOverlay';
import { createObsidianVaultAdapter, DEFAULT_OBSIDIAN_SETTINGS } from '../src/obsidian/vaultAdapter';
import { ContentRepository, createLocalApiHandler } from '../src/server/localApiPlugin';

const stamp = '2026-12-20T00:00:00.000Z';
const traversal = '../../evil';
const xss = '🔥🚀 <img src=x onerror="window.__xss=1">';
const script = '<script>alert(1)</script>';
const longTitle = 'x'.repeat(120);
const reserved = ['CON', 'PRN', 'AUX', 'NUL', 'COM1', 'LPT1'];
const lengths = [1, 46, 47, 48, 49, 50, 120, 250];
const clean = {
  'Spec First': 'spec-first', 'Design Notes': 'design-notes',
  'Agent Patterns': 'agent-patterns', 'Q4 Roadmap': 'q4-roadmap',
};

// Same PRNG as scripts/bombadil-fuzz.mjs. Each trace owns its stream.
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Random = () => number;

function pick<T>(random: Random, values: readonly T[]) {
  return values[Math.floor(random() * values.length)];
}

function shuffle<T>(random: Random, values: readonly T[]) {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function generateTitles(random: Random) {
  const unsafe = [traversal, '..\\..\\con', xss, script, '"\'`', 'a\u0000b\u202Ec', 'a\tb\nc'];
  const unicode = ['設計靈感', '工程筆記', '🔥🔥🔥', '---...---', '///', '   a   ', '', '   '];
  const collisions = ['Evil', 'EVIL!!!', 'evil-2', 'evil-3', 'agent-spec-debate', 'making-of-storyboard'];
  const groups = [unsafe, unicode, collisions, reserved, Object.keys(clean), lengths.map(n => 'x'.repeat(n))];
  const titles = groups.flat();
  for (let i = 0; i < 256; i++) {
    const left = pick(random, groups[i % groups.length]);
    const right = pick(random, pick(random, groups));
    titles.push(left + pick(random, [' ', '/', '\\', '\0', '"', '🔥', '---', '']) + right);
  }
  return shuffle(random, titles);
}

function expectValidSlug(slug: string) {
  expect(isValidBoardSlug(slug), slug).toBe(true);
  expect(slug.length).toBeLessThanOrEqual(48);
  expect(slug).not.toMatch(/-$/);
}

function allocate(title: string, taken: Set<string>) {
  const slug = uniqueBoardSlug(title, taken);
  expectValidSlug(slug);
  expect(taken.has(slug), JSON.stringify({ title, slug })).toBe(false);
  taken.add(slug);
  return slug;
}

// Force titles with no ASCII to collide even when the test spans several milliseconds.
beforeEach(() => { vi.spyOn(Date, 'now').mockReturnValue(Date.parse(stamp)); });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Bombadil · board title allocation', () => {
  it('allocates a fresh, valid slug for every title, including repeated sanitized inputs', () => {
    const titles = generateTitles(mulberry32(0xb0ba));
    expect(new Set(titles).size).toBeGreaterThanOrEqual(200);
    const taken = new Set(['agent-spec-debate', 'making-of-storyboard', 'evil', 'evil-3', 'evil-5']);
    for (const title of titles) allocate(title, taken);
  });

  it('preserves clean titles even among unrelated existing boards and numbered variants', () => {
    const taken = new Set(['agent-spec-debate', 'spec-first-2', 'q4-roadmap-10']);
    for (const [title, slug] of Object.entries(clean)) expect(allocate(title, taken)).toBe(slug);
    const random = mulberry32(19);
    for (let version = 1; version <= 32; version++) {
      const [title, slug] = pick(random, Object.entries(clean));
      expect(allocate(`${title} V${version}`, taken)).toBe(`${slug}-v${version}`);
    }
    expect(allocate('   a   ', taken)).toBe('a');
  });

  it('replays the original traversal, case and HTML collisions', () => {
    const taken = new Set(['agent-spec-debate', 'making-of-storyboard']);
    expect([traversal, traversal, 'EVIL!!!', 'Evil', 'evil-2', 'evil-3'].map(t => allocate(t, taken)))
      .toEqual(['evil', 'evil-2', 'evil-3', 'evil-4', 'evil-2-2', 'evil-3-2']);
    const first = allocate(xss, taken);
    expect(allocate(xss, taken)).toBe(first + '-2');
  });

  it('fills the first available suffix gap even with larger suffixes already taken', () => {
    for (let gap = 2; gap <= 20; gap++) {
      const sparse = new Set(['evil', ...Array.from({ length: 20 }, (_, i) => 'evil-' + (i + 2))]);
      sparse.delete('evil-' + gap);
      expect(allocate(traversal, sparse)).toBe('evil-' + gap);
    }
  });

  it.each(lengths)('keeps %i-character titles within 48 characters through suffix -20', length => {
    const taken = new Set<string>();
    const base = 'x'.repeat(Math.min(length, 48));
    expect(allocate('x'.repeat(length), taken)).toBe(base);
    for (let n = 2; n <= 20; n++) {
      const title = base.padEnd(length, String.fromCharCode(96 + n));
      const slug = allocate(title, taken);
      expect(slug).toBe(base.slice(0, n < 10 ? 46 : 45) + '-' + n);
    }
  });

  it.each([44, 45, 47])('strips a separator at the truncation boundary after %i letters', n => {
    const taken = new Set<string>();
    const title = 'z'.repeat(n) + '-end';
    for (let i = 1; i <= 20; i++) {
      const slug = allocate(title, taken);
      if (i > 1) expect(slug.endsWith('-' + i)).toBe(true);
    }
  });
});

async function obsidianCss(appCss: string) {
  const path = 'dist-obsidian/styles.css';
  if (existsSync(path)) return readFileSync(path, 'utf8');
  const script = pathToFileURL(resolve('scripts/scope-obsidian-css.mjs'));
  const { scopeCssForObsidian }: { scopeCssForObsidian(css: string): string } = await import(script.href);
  return scopeCssForObsidian(appCss);
}

describe('Bombadil · desktop topbar containment', () => {
  it.each(['web', 'obsidian'])('clips long titles and keeps errors below tabs in %s CSS', async mode => {
    const appCss = readFileSync('src/styles/app.css', 'utf8');
    const root = postcss.parse(mode === 'web' ? appCss : await obsidianCss(appCss));
    const scope = mode === 'web' ? '' : '.sb-obsidian-root ';
    function properties(selector: string) {
      const target = scope + selector;
      const values: Record<string, string> = {};
      root.walkRules(rule => {
        if (rule.parent !== root) return;
        const matches = rule.selectors.some(raw => {
          const normalized = raw.replace(/\s*>\s*/g, ' > ');
          // Include leaf-specific overrides after the scoped sheet.
          return normalized === target || (mode === 'obsidian' && normalized.endsWith(' ' + target));
        });
        if (matches) rule.walkDecls(decl => { values[decl.prop] = decl.value; });
      });
      return values;
    }
    function pixels(value: string) {
      expect(value).toMatch(/^\d+(?:\.\d+)?px$/);
      return parseFloat(value);
    }
    const span = properties('.sb-board-tab > span');
    expect(span).toMatchObject({ overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' });
    const width = pixels(span['max-width']);
    expect(width).toBeGreaterThan(0);
    expect(width).toBeLessThanOrEqual(240);
    const error = properties('.sb-toast-error');
    expect(['fixed', 'absolute']).toContain(error.position);
    const toast = pixels(error.top);
    const bar = properties('.sb-topbar');
    expect(toast).toBeGreaterThanOrEqual(56);
    expect(toast).toBeGreaterThan(pixels(bar.top) + pixels(bar.height ?? properties('.sb-workspace-bar').height));
  });
});

const existing = createBoard({ id: 'legacy-only', slug: 'existing', title: 'Opening board', updatedAt: stamp });
const duplicate = { slug: 'existing', title: 'Dup', published: false };
const conflict = 'Board ID or slug already exists';

// Mock only the HTTP transport. The real local handler decides when to return 409.
async function webStore() {
  const dir = await mkdtemp(join(tmpdir(), 'bombadil-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const repo = new ContentRepository(dir);
  await repo.createBoard(existing);
  const handle = createLocalApiHandler(repo);
  const statuses: number[] = [];
  async function request(url: string, init?: RequestInit) {
    const req = Object.assign(Readable.from(init?.body ? [Buffer.from(String(init.body))] : []), {
      url, method: init?.method ?? 'GET', headers: init?.headers ?? {}, socket: { remoteAddress: '127.0.0.1' },
    });
    const headers = new Headers();
    let body = '';
    const res = {
      statusCode: 200,
      setHeader: (name: string, value: string) => headers.set(name, value),
      end: (text: string) => { body = text; },
    };
    await handle(req as IncomingMessage, res as ServerResponse);
    statuses.push(res.statusCode);
    return new Response(body, { status: res.statusCode, headers });
  }
  let pending: Promise<Response>;
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (pending = request(url, init)));
  return {
    statuses, pending: () => pending,
    boards: async () => (await repo.readWorkspace()).boards,
  };
}

function vaultStore(boards = [existing], inbox: InboxItem[] = []) {
  const files = new Map(boards.map(b => [`Storyboard/${b.slug}.storyboard.md`, serializeBoardToMarkdown(b)]));
  // A case-insensitive vault must report "Existing" as taken by "existing".
  const exists = (path: string) => [...files.keys()].some(key => key.toLowerCase() === path.toLowerCase());
  let settings = { ...DEFAULT_OBSIDIAN_SETTINGS, inbox };
  const adapter = createObsidianVaultAdapter({
    getMarkdownFiles: () => [...files.keys()].map(path => ({ path })),
    getFileByPath: path => files.has(path) ? { path } : null,
    readFile: async file => files.get(file.path)!,
    exists: async path => exists(path),
    async createFile(path, raw) {
      if (exists(path)) throw new Error('Vault file already exists: ' + path);
      files.set(path, raw);
      return { path };
    },
    async processFile({ path }, update) {
      const raw = update(files.get(path)!);
      files.set(path, raw);
      return raw;
    },
    getSettings: () => settings,
    saveSettings: async next => { settings = next; },
    ensureFolder: vi.fn(), trashFile: vi.fn(), createBinary: vi.fn(), requestUrl: vi.fn(),
    getResourcePath: path => 'app://vault/' + path,
  });

  function savedBoards() {
    const paths = new Set<string>();
    return Array.from(files, ([path, raw]) => {
      const parsed = parseBoardFromMarkdown(raw);
      if (!parsed.ok) throw new Error(parsed.error);
      expect(adapter.getBoardFilePath(parsed.board.id)).toBe(path);
      expect(path).toMatch(/^Storyboard\/[^/\\]+\.storyboard\.md$/);
      expect(path).not.toMatch(/\/(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i);
      expect(paths.has(path.toLowerCase())).toBe(false);
      paths.add(path.toLowerCase());
      return parsed.board;
    });
  }
  return { adapter, savedBoards };
}

describe('Bombadil · direct storage boundary', () => {
  it('returns HTTP 409 for both slug-only and ID-only conflicts without overwriting a board', async () => {
    const web = await webStore();
    await expect(createBoardRemote(duplicate)).rejects.toThrow(conflict);
    await expect(createBoardRemote({ ...duplicate, slug: existing.id })).rejects.toThrow(conflict);
    expect(web.statuses).toEqual([409, 409]);
    expect(await web.boards()).toMatchObject([{ id: existing.id, title: existing.title }]);
  });

  it('rejects direct vault duplicates even when only the slug or only the ID matches', async () => {
    const { adapter, savedBoards } = vaultStore();
    await expect(adapter.createBoard(duplicate)).rejects.toThrow(conflict);
    await expect(adapter.createBoard({ ...duplicate, slug: existing.id })).rejects.toThrow(conflict);
    expect(savedBoards()).toEqual([existing]);
  });

  it('keeps boards named after reserved OS filenames usable in the vault', async () => {
    const { adapter, savedBoards } = vaultStore();
    for (const title of reserved) await adapter.createBoard({ title, slug: title.toLowerCase(), published: false });
    expect(savedBoards().map(b => b.title)).toEqual([existing.title, ...reserved]);
  });
});

function capture(id: string): InboxItem {
  return { id, sourceKind: 'other', title: id, createdAt: stamp, tags: [] };
}

function graphBoard(slug: string, title = slug): BoardDocument {
  const box = { x: 50, y: 50, width: 300 };
  const source = slug + '-a';
  return {
    ...createBoard({ slug, title, updatedAt: stamp }),
    items: [
      { ...box, ...capture(source), verdict: 'none' },
      { ...box, ...capture(slug + '-b'), x: 450, verdict: 'none' },
    ],
    aiNotes: [{
      ...box, id: slug + '-ai', y: 400, sourceItemId: source,
      breakdown: { sourceKind: 'other', keyTakeaway: 'Idea', tradeoff: 'Cost', whenToUse: 'Now' },
    }],
    judgmentNotes: [{ ...box, id: slug + '-pink', x: 450, y: 400, sourceItemId: source, text: 'Note' }],
    connections: [{ id: 'link', fromId: source, toId: slug + '-ai' }],
  };
}

function nodes(board: BoardDocument) {
  return [...board.items, ...board.aiNotes, ...board.judgmentNotes];
}

function boardTitles(random: Random) {
  // Replay Bombadil first, then shuffle pairs and the two independent ID/slug collisions.
  const groups = shuffle(random, [
    [xss, xss], [longTitle, longTitle], ['設計靈感', '工程筆記'],
    ['CON', 'CON'], ['Design System', 'Sprint Retro'], ['Existing'], ['Legacy Only'],
  ]);
  return [traversal, traversal, traversal, ...groups.flat()];
}

describe('Bombadil · mounted App', () => {
  let host: HTMLElement;
  let root: Root;
  const tabSelector = '.sb-board-tab[data-board-tab-slug]';
  const originalTitle = document.title;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('__xss', undefined);
    vi.spyOn(console, 'error');
    vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    document.title = originalTitle;
    expect(console.error).not.toHaveBeenCalled();
  });

  function one(selector: string) {
    const matches = host.querySelectorAll<HTMLElement>(selector);
    expect(matches.length, selector).toBe(1);
    return matches[0];
  }

  async function mount(adapter?: WorkspaceAdapter, pending?: () => Promise<Response>) {
    if (adapter) host.className = 'sb-obsidian-root';
    act(() => root.render(createElement(App, { adapter, disableHashSync: Boolean(adapter) })));
    await act(async () => { await pending?.(); });
    one('.sb-app-shell');
  }

  const click = (selector: string) => act(async () => one(selector).click());
  const openNewBoard = () => click('.add-tab[aria-label="New board"]');
  const activeSlug = () => one(tabSelector + '[aria-current="page"]').dataset.boardTabSlug!;

  function typeTitle(title: string) {
    const input = one('.sb-newboard-popover input[aria-label="New board title"]');
    return act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, title);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  const submitButton = () => one('.sb-newboard-popover button[type="submit"]') as HTMLButtonElement;

  async function submit(title: string, pending?: () => Promise<Response>) {
    await typeTitle(title);
    await act(async () => {
      const button = submitButton();
      expect(button.disabled, title).toBe(false);
      button.click();
      await pending?.();
    });
    expect(host.querySelector('.sb-toast-error')?.textContent, title).toBeUndefined();
    expect(host.querySelector('.sb-newboard-popover')).toBeNull();
  }

  function expectTabs(boards: BoardDocument[]) {
    const tabs = host.querySelectorAll<HTMLElement>(tabSelector);
    const bySlug = new Map(Array.from(tabs, tab => [tab.dataset.boardTabSlug, tab]));
    expect(tabs).toHaveLength(boards.length);
    expect(new Set(boards.map(b => b.id)).size).toBe(boards.length);
    expect(new Set(boards.map(b => b.slug)).size).toBe(boards.length);
    for (const { id, slug, title } of boards) {
      expectValidSlug(slug);
      expect(isValidId(id)).toBe(true);
      const tab = bySlug.get(slug);
      const label = tab?.querySelector(':scope > span');
      expect(label?.textContent, slug).toBe(title);
      expect(label?.childElementCount, slug).toBe(0);
      expect(tab?.getAttribute('aria-label'), slug).toContain(title);
      if (title === 'Design System') expect(slug).toBe('design-system');
      if (title === 'Sprint Retro') expect(slug).toBe('sprint-retro');
    }
    expect(host.querySelector('script, [onerror]')).toBeNull();
    expect((window as Window & { __xss?: number }).__xss).not.toBe(1);
    expect(console.error).not.toHaveBeenCalled();
  }

  it('blocks empty and whitespace-only drafts but accepts a single trimmed character', async () => {
    const vault = vaultStore();
    await mount(vault.adapter);
    await openNewBoard();
    expect(submitButton().disabled).toBe(true);
    await typeTitle('   ');
    expect(submitButton().disabled).toBe(true);
    await submit('   a   ');
    expect(activeSlug()).toBe('a');
    expect(vault.savedBoards().map(b => b.title)).toEqual([existing.title, 'a']);
  });

  it.each(['web', 'obsidian'])('creates 15 consecutive drafts via + and the real %s form', async mode => {
    const web = mode === 'web' ? await webStore() : undefined;
    const vault = mode === 'obsidian' ? vaultStore() : undefined;
    await mount(vault?.adapter, web?.pending);
    const titles = boardTitles(mulberry32(42));
    expect(titles).toHaveLength(15);
    const created = new Map([[existing.slug, existing.title]]);
    for (const title of titles) {
      await openNewBoard();
      await submit(title, web?.pending);
      let boards!: BoardDocument[];
      await act(async () => {
        boards = web ? await web.boards() : vault!.savedBoards();
      });
      if (web) expect(web.statuses).toEqual([200, ...Array(created.size).fill(201)]);
      const slug = activeSlug();
      expect(created.has(slug), title).toBe(false);
      created.set(slug, title);
      expect(new Map(boards.map(b => [b.slug, b.title]))).toEqual(created);
      expect(boards.find(b => b.slug === slug)?.published).toBe(false);
      expectTabs(boards);
    }
    expect(Object.fromEntries(created)).toMatchObject({
      evil: traversal, 'evil-2': traversal, 'evil-3': traversal,
      'existing-2': 'Existing', 'legacy-only-2': 'Legacy Only',
    });
  });

  function key(key: string, metaKey = false) {
    return act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {
        key, metaKey, bubbles: true, cancelable: true,
      }));
    });
  }

  async function cancelDrag() {
    const init = { pointerId: 7, bubbles: true, button: 0, buttons: 1, isPrimary: true };
    const firstInbox = host.querySelector<HTMLElement>('[data-inbox-item]');
    expect(firstInbox).not.toBeNull();
    await act(async () => {
      firstInbox!.dispatchEvent(new PointerEvent('pointerdown', { ...init, clientX: 10 }));
      window.dispatchEvent(new PointerEvent('pointermove', { ...init, clientX: 300 }));
    });
    one('[data-inbox-drag-ghost]');
    await key('Escape');
  }

  function expectDom(expected: string, boards: BoardDocument[], step: string) {
    const selectors = {
      evidence: '[data-evidence-drawer]', note: '[data-note-inspector]',
      inbox: '[data-inbox-panel]', 'new-board': '.sb-newboard-popover',
    };
    const mounted = Object.entries(selectors).flatMap(([kind, selector]) =>
      Array.from(host.querySelectorAll(selector), () => kind));
    expect(mounted, step).toEqual(expected === 'none' ? [] : [expected]);
    const actual = mounted[0] ?? 'none';
    expect(one('.sb-app-shell').dataset.overlay, step).toBe(actual);
    expect(one('.sb-canvas-stage').hasAttribute('inert'), step).toBe(actual !== 'none');
    expect(host.querySelector('[data-inbox-drag-ghost], .sb-toast-error'), step).toBeNull();
    const slug = activeSlug();
    const board = boards.find(b => b.slug === slug)!;
    const ids = Array.from(host.querySelectorAll<HTMLElement>('[data-node-wrapper]'), el => el.dataset.nodeWrapper);
    expect(new Set(ids).size, step).toBe(ids.length);
    expect(ids.sort(), step).toEqual(nodes(board).map(n => n.id).sort());
    expect(host.querySelectorAll('.sb-edges-svg .sb-edge-path[d]'), step).toHaveLength(board.connections.length);
    const geometry = Array.from(host.querySelectorAll('[style], svg path[d]'), el =>
      [el.getAttribute('style'), el.getAttribute('d')].join(' '));
    expect(geometry.join(' '), step).not.toMatch(/NaN|Infinity/);
    expectTabs(boards);
  }

  it('checks the live DOM after each of 40 seeded UI actions', async () => {
    const random = mulberry32(731);
    const initial = [graphBoard('short'), ...[100, 250, 500].map(n => graphBoard('long-' + n, 'A'.repeat(n)))];
    const vault = vaultStore(initial, [capture('slip')]);
    await mount(vault.adapter);
    const titles = shuffle(random, [traversal, traversal, xss, script]);
    // Shuffle whole gestures so every action has a reachable target, including after creating an empty board.
    const gestures = [
      ['new-board', 'submit', 'switch'], ['new-board', 'submit', 'switch'],
      ['delete', 'undo'], ['inbox', 'cancel-drag', 'escape'], ['new-board', 'escape'],
      ['note', 'linked-card', 'escape'], ['evidence', 'backdrop'], ['note', 'escape'],
    ] as const;
    const actions = [...shuffle(random, gestures), ...shuffle(random, gestures)].flat();
    expect(actions).toHaveLength(40);
    let deleted = '';
    for (const [i, action] of actions.entries()) {
      const slug = activeSlug();
      let expected = 'none';
      switch (action) {
        case 'new-board':
          await openNewBoard();
          expected = 'new-board';
          break;
        case 'submit': {
          const title = titles.pop()!;
          await submit(title);
          expect(activeSlug()).not.toBe(slug);
          expect(one(tabSelector + '[aria-current="page"] > span').textContent).toBe(title);
          break;
        }
        case 'switch': {
          const target = pick(random, initial).slug;
          await click(`[data-board-tab-slug="${target}"]`);
          expect(activeSlug()).toBe(target);
          break;
        }
        case 'delete':
          deleted = slug + pick(random, ['-a', '-b']);
          await act(async () => { one(`[data-source-peel="${deleted}"]`).click(); });
          expect(host.querySelector(`[data-node-wrapper="${deleted}"]`)).toBeNull();
          break;
        case 'undo':
          await key('z', true);
          one(`[data-node-wrapper="${deleted}"]`);
          break;
        case 'inbox':
          await click('.sb-tool-inbox');
          expected = 'inbox';
          break;
        case 'cancel-drag':
          await cancelDrag();
          expected = 'inbox';
          break;
        case 'note':
          await click(pick(random, [`[data-note-open="${slug}-ai"]`, `[data-node-id="${slug}-pink"]`]));
          expected = 'note';
          break;
        case 'linked-card':
          await click('[aria-label="Open linked card"]');
          expected = 'evidence';
          break;
        case 'evidence':
          await click(`[data-node-id="${slug}${pick(random, ['-a', '-b'])}"]`);
          expected = 'evidence';
          break;
        case 'backdrop': await click('[data-overlay-backdrop]'); break;
        case 'escape': await key('Escape'); break;
      }
      expectDom(expected, vault.savedBoards(), `step ${i + 1} · ${action}`);
    }
  });
});

// Keep prerequisites together, but vary the surrounding state, targets and command order.
// External changes deliberately skip DELETE_NODE and SWITCH_BOARD so reconciliation has real work to do.
function machineSteps(random: Random) {
  return Array.from({ length: 4 }, (_, round) => {
    const phases = [
      ['OPEN_EVIDENCE'], ['OPEN_NOTE'], ['OPEN_INBOX'], ['TOGGLE_NEW_BOARD'], ['CLOSE_OVERLAY'],
      ['BACKDROP_CLICK'], ['ESCAPE'], ['SWITCH_BOARD'], ['SET_TOOL'], ['TOGGLE_TOOL'],
      ['OPEN_INBOX', 'PROMOTE_INBOX_ITEM'],
      ['OPEN_EVIDENCE', 'DELETE_NODE', 'undo'], ['OPEN_NOTE', 'DELETE_NODE', 'undo'],
      [round % 2 ? 'OPEN_EVIDENCE' : 'OPEN_NOTE', 'externalDelete', 'undo'],
      [round % 2 ? 'OPEN_NOTE' : 'OPEN_EVIDENCE', 'externalBoardRemoval'],
      ['moveNode'], ['nonfiniteMove'], ['addConnection'], ['selfLoop'], ['missingEndpoint'],
      ['reparent'], ['duplicateId'],
    ] as const;
    return shuffle(random, phases).flat();
  }).flat();
}

function expectGraph(board: BoardDocument, step: string) {
  const all = nodes(board);
  const ids = new Set(all.map(n => n.id));
  expect(ids.size, step).toBe(all.length);
  expect(all.filter(n => !Number.isFinite(n.x) || !Number.isFinite(n.y)), step).toEqual([]);
  expect(board.connections.filter(e => e.fromId === e.toId || !ids.has(e.fromId) || !ids.has(e.toId)), step)
    .toEqual([]);
  const sources = new Set(board.items.map(item => item.id));
  expect([...board.aiNotes, ...board.judgmentNotes].filter(n => n.sourceItemId && !sources.has(n.sourceItemId)), step)
    .toEqual([]);
}

function expectOverlay({ overlay }: WorkspaceInteractionState, board: BoardDocument, step: string) {
  expect(['none', 'evidence', 'note', 'inbox', 'new-board'], step).toContain(overlay.kind);
  if (overlay.kind === 'evidence') {
    expect(overlay.target.boardId, step).toBe(board.id);
    expect(board.items.some(item => item.id === overlay.target.itemId), step).toBe(true);
  } else if (overlay.kind === 'note') {
    expect(overlay.target.boardId, step).toBe(board.id);
    expect(['ai', 'judgment'], step).toContain(overlay.target.noteKind);
    const notes = overlay.target.noteKind === 'ai' ? board.aiNotes : board.judgmentNotes;
    expect(notes.some(note => note.id === overlay.target.noteId), step).toBe(true);
  }
}

function expectReadOnly(state: WorkspaceInteractionState, step: string) {
  expect(['none', 'evidence', 'note'], step).toContain(state.overlay.kind);
  expect(['select', 'pan'], step).toContain(state.tool);
  expect(state.connectFromId, step).toBeNull();
}

describe('Bombadil · workspace state machine', () => {
  it.each([1, 2, 3, 4])('preserves graph and interaction invariants after 120 steps with seed %i', seed => {
    const random = mulberry32(seed);
    const boards = [graphBoard('alpha'), graphBoard('beta')];
    let active = 0;
    let editor = INITIAL_INTERACTION_STATE;
    let reader = INITIAL_INTERACTION_STATE;
    let undo: { before: BoardDocument; deleted: DeletedTarget } | undefined;
    const tools = shuffle(random, ['pan', 'connect', 'stamp', 'pen', 'ellipse', 'rect', 'arrow', 'erase'] as const);
    const steps = machineSteps(random);
    expect(steps).toHaveLength(120);

    for (const [i, command] of steps.entries()) {
      const step = `seed ${seed} · step ${i + 1} · ${command}`;
      const board = boards[active];
      const boardId = board.id;
      const all = nodes(board);
      const item = pick(random, board.items);
      const note = pick(random, [...board.aiNotes, ...board.judgmentNotes]);
      const node = pick(random, all);
      const x = Math.round(random() * 4000) - 2000;
      const y = Math.round(random() * 4000) - 2000;

      function dispatch(action: WorkspaceInteractionAction) {
        editor = workspaceInteractionReducer(editor, action);
        reader = workspaceInteractionReducer(reader, 'editable' in action ? { ...action, editable: false } : action);
        // A later reconciliation must not mask a missing permission check in the reducer.
        expectReadOnly(reader, step);
      }

      switch (command) {
        case 'OPEN_EVIDENCE':
          dispatch({ type: command, boardId, itemId: item.id });
          break;
        case 'OPEN_NOTE':
          dispatch({ type: command, boardId, noteId: note.id, noteKind: 'breakdown' in note ? 'ai' : 'judgment' });
          break;
        case 'OPEN_INBOX':
          dispatch({ type: command, editable: true });
          break;
        case 'TOGGLE_NEW_BOARD': {
          const open = editor.overlay.kind !== 'new-board';
          dispatch({ type: command, editable: true });
          expect(editor.overlay.kind, step).toBe(open ? 'new-board' : 'none');
          break;
        }
        case 'ESCAPE':
        case 'BACKDROP_CLICK':
        case 'CLOSE_OVERLAY':
          dispatch({ type: command });
          expect(editor.overlay.kind, step).toBe('none');
          expect(reader.overlay.kind, step).toBe('none');
          break;
        case 'SWITCH_BOARD':
          active = 1 - active;
          dispatch({ type: command, boardId: boards[active].id, keepDrawer: random() < 0.5 });
          break;
        case 'SET_TOOL':
        case 'TOGGLE_TOOL': {
          const tool = tools.pop()!;
          const expected = command === 'TOGGLE_TOOL' && editor.tool === tool ? 'select' : tool;
          dispatch({ type: command, tool, editable: true });
          expect(editor.tool, step).toBe(expected);
          if (tool === 'pan') expect(reader.tool, step).toBe('pan');
          break;
        }
        case 'PROMOTE_INBOX_ITEM':
        case 'duplicateId': {
          const clip = capture(command === 'duplicateId' ? node.id : 'clip-' + i);
          const result = promoteInboxItemToBoard([clip], board, clip.id, { x, y });
          boards[active] = result.board;
          if (command === 'duplicateId') {
            expect(result.inbox, step).toEqual([clip]);
          } else {
            expect(result.inbox, step).toEqual([]);
            expect(result.board.items.at(-1)?.id, step).toBe(clip.id);
            const focusOnCanvas = random() < 0.5;
            dispatch({ type: command, focusOnCanvas });
            expect(editor.overlay.kind, step).toBe(focusOnCanvas ? 'none' : 'inbox');
          }
          break;
        }
        case 'DELETE_NODE':
        case 'externalDelete': {
          const { overlay } = editor;
          if (overlay.kind !== 'evidence' && overlay.kind !== 'note') throw new Error(step);
          const id = overlay.kind === 'evidence' ? overlay.target.itemId : overlay.target.noteId;
          undo = { before: structuredClone(board), deleted: { id, kind: overlay.kind === 'evidence' ? 'card' : 'note' } };
          if (command === 'DELETE_NODE') {
            dispatch({ type: command, boardId, nodeId: id });
            expect(editor.overlay.kind, step).toBe('none');
          }
          boards[active] = deleteNode(board, id);
          expect(nodes(boards[active]).some(n => n.id === id), step).toBe(false);
          break;
        }
        case 'undo': {
          if (!undo) throw new Error(step);
          const restored = restoreDeletion(board, undo.before, undo.deleted);
          expect({ ...restored, updatedAt: undo.before.updatedAt }, step).toEqual(undo.before);
          boards[active] = restored;
          undo = undefined;
          break;
        }
        case 'externalBoardRemoval':
          boards[active] = graphBoard('replacement-' + i);
          break;
        case 'moveNode':
          boards[active] = moveNode(board, node.id, x, y);
          expect(nodes(boards[active]).find(n => n.id === node.id), step).toMatchObject({ x, y });
          break;
        case 'nonfiniteMove': {
          const invalid = pick(random, [NaN, Infinity, -Infinity]);
          boards[active] = random() < 0.5 ? moveNode(board, node.id, invalid, y) : moveNode(board, node.id, x, invalid);
          break;
        }
        case 'addConnection': {
          const to = pick(random, all.filter(n => n.id !== item.id));
          boards[active] = addConnection(board, item.id, to.id);
          expect(boards[active].connections.some(e => e.fromId === item.id && e.toId === to.id), step).toBe(true);
          break;
        }
        case 'selfLoop':
        case 'missingEndpoint':
          boards[active] = addConnection(board, node.id, command === 'selfLoop' ? node.id : 'missing');
          break;
        case 'reparent': {
          const parent = pick(random, board.items.filter(source => source.id !== note.sourceItemId));
          const boxes = Object.fromEntries(all.map(n => [n.id, {
            ...n, height: 180, kind: 'sourceKind' in n ? 'item' : 'breakdown' in n ? 'ai' : 'judgment',
          } satisfies EdgeNodeBox]));
          const next = attachChildToParent(board, parent.id, note.id, boxes);
          expect(next.connections.some(e => e.fromId === parent.id && e.toId === note.id), step).toBe(true);
          expect(nodes(next).find(n => n.id === note.id), step).toMatchObject({ sourceItemId: parent.id });
          boards[active] = next;
          break;
        }
      }

      editor = reconcileInteractionState(editor, boards, true);
      reader = reconcileInteractionState(reader, boards, false);
      expectOverlay(editor, boards[active], step);
      expectOverlay(reader, boards[active], step);
      expectReadOnly(reader, step);
      expectReadOnly(reconcileInteractionState(editor, boards, false), step);
      if (command === 'OPEN_EVIDENCE' || command === 'OPEN_NOTE') {
        const kind = command === 'OPEN_EVIDENCE' ? 'evidence' : 'note';
        expect(editor.overlay.kind, step).toBe(kind);
        expect(reader.overlay.kind, step).toBe(kind);
      }
      if (command === 'OPEN_INBOX') expect(editor.overlay.kind, step).toBe('inbox');
      for (const current of boards) expectGraph(current, step);
    }
  });
});
