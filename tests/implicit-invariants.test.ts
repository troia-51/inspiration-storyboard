// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App, uniqueBoardSlug } from '../src/App';
import { StoryboardCanvas } from '../src/components/StoryboardCanvas';
import { orderBoards } from '../src/core/boardOrder';
import { HeightCache, ViewportCache, shouldCommitHeightPatch, resolveEagerProjectIndex, createFrameCoalescer } from '../src/core/boardSwitchCache';
import { drawNextMarginReaction, INITIAL_REACTION_DECK, MARGIN_NOTE_CAST } from '../src/core/characterCast';
import { bringDeckCardToFront, INITIAL_DECK_ORDER, stepDeckCard, resolveDeckShortcut } from '../src/core/indexDeck';
import { clampInspectorZoom, findLinkedSourceItem } from '../src/core/noteInspector';
import { attachChildToParent, wouldCreateCycle } from '../src/core/reparenting';
import { computeSmartCenterPlacement } from '../src/core/inboxDrag';
import { projectFolderPath } from '../src/core/projects';
import { buildSketchPath, segmentToSegmentDistance, strokeIntersectsEraserSegment } from '../src/core/sketchGeometry';
import { computeRoutedEdges, getConnectionStraightMidpoint, updateRoutedEdgesForMovedNodes } from '../src/core/edgeRouting';
import { buildPublicSnapshot } from '../src/core/publishFilter';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { parseGitHubUrl, parseXUrl } from '../src/core/sourceUrlParsers';
import { addVaultLinkItem, filterItemsForStream, rewriteVaultLinkPath, updateConnectionBend } from '../src/core/store';
import { parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import { buildTornEdgePath, buildWobblyFramePath, createInkBurst } from '../src/core/tactileEngine';
import { isBoardOrder, isValidBoardSlug, validateBoardDocument, type BoardDocument, type RedlineStroke } from '../src/core/types';
import { reconcileDeletedPositions, restoreDeletion } from '../src/core/undoHistory';
import { INITIAL_INTERACTION_STATE, resolveCanvasShortcut, workspaceInteractionReducer } from '../src/core/workspaceOverlay';
import { captureUrlInObsidian } from '../src/obsidian/obsidianFetchers';
import { deepEqual } from '../src/obsidian/vaultAdapter';
import { fetchUrlToInboxItem } from '../src/server/fetchers';
import { boardBoxes, boardWithIds, generatedBoard, memoryVault, property, Random, site } from './propertyFixtures';

it('P1 publishes an explicitly empty stroke label', () => {
  const board = boardWithIds();
  board.strokes = [{ id: 's', points: [[0, 0], [1, 1]], label: '' }];
  expect(buildPublicSnapshot(site, [board]).snapshot.boards[0].strokes).toStrictEqual(board.strokes);
});

it('P2 rejects a single missing board-order slot and canonicalizes duplicate published preferences', () => {
  expect.soft(isBoardOrder(Array(1))).toBe(false);
  const board = boardWithIds();
  expect(buildPublicSnapshot({ ...site, boardOrder: [board.slug, board.slug] }, [board]).snapshot.site.boardOrder)
    .toEqual([board.slug]);
});

it('P3 drops a private edge and source-owned note while retaining an independent note', () => {
  const { board, item } = addVaultLinkItem(boardWithIds(), 'Private/A.md', { x: 0, y: 0 }, 'today');
  const standalone = { id: 'j', x: 0, y: 0, width: 100, text: 'independent' };
  board.judgmentNotes.push(standalone, { ...standalone, id: 'attached', sourceItemId: item!.id, text: 'private' });
  board.connections.push({ id: 'e', fromId: 'j', toId: item!.id });
  const [published] = buildPublicSnapshot(site, [board]).snapshot.boards;
  expect(published.judgmentNotes).toEqual([standalone]);
  expect(published.connections).toEqual([]);
});

it('M1 emits canonical user-note line endings on the first save', () => {
  const raw = serializeBoardToMarkdown(boardWithIds(), { userNotes: 'a\r\nb' });
  const parsed = parseBoardFromMarkdown(raw);
  if (!parsed.ok) throw Error(parsed.error);
  expect(serializeBoardToMarkdown(parsed.board, { userNotes: parsed.userNotes })).toBe(raw);
});

it('U1 restores a deleted row before its surviving successor after a second deletion', () => {
  const base = boardWithIds('a', 'b', 'c');
  const [a, b, c] = base.items;
  const dropB = reconcileDeletedPositions(base, { ...base, items: [a, c] });
  const dropA = reconcileDeletedPositions(dropB.board, { ...base, items: [c] }, dropB.positions);
  expect(reconcileDeletedPositions(dropA.board, { ...base, items: [c, b] }, dropA.positions).board.items).toEqual([b, c]);
});

it('U2 retains a new edge for an already restored pair and respects occupied drawable IDs', () => {
  const before = boardWithIds('a', 'b');
  const edge = { id: 'old', fromId: 'a', toId: 'b' };
  before.connections = [edge];
  const live = { ...before, connections: [{ ...edge, id: 'new' }] };
  expect.soft(restoreDeletion(live, before, { kind: 'connection', id: 'old' }).connections).toEqual(live.connections);
  const withInk = { ...before, items: before.items.slice(1), connections: [], strokes: [{ id: 'a', points: [[0, 0], [1, 1]] as [number, number][] }] };
  expect(validateBoardDocument(restoreDeletion(withInk, before, { kind: 'card', id: 'a' }))).toBe(true);
});

it('G1 serializes finite geometry even at the floating-point limit', () => {
  const bend: [number, number] = [Number.MAX_VALUE, 0];
  const b = boardWithIds('a', 'b');
  b.connections = [{ id: 'e', fromId: 'a', toId: 'b' }];
  expect.soft(validateBoardDocument(updateConnectionBend(b, 'e', bend))).toBe(true);
  const box = { id: 'a', x: 0, y: 0, width: 1, height: 1, kind: 'item' as const };
  const [edge] = computeRoutedEdges([{ ...b.connections[0], bend }], { a: box, b: { ...box, id: 'b' } });
  expect(edge.d + edge.arrowHeadD).not.toMatch(/NaN|Infinity/);
  expect(Number.isFinite(edge.labelX) && Number.isFinite(edge.labelY)).toBe(true);
});

it('G1 draws a representable bend even when adding its endpoint coordinates would overflow', () => {
  const box = { id: 'a', x: Number.MAX_VALUE, y: 0, width: 1, height: 1, kind: 'item' as const };
  const [edge] = computeRoutedEdges([{ id: 'e', fromId: 'a', toId: 'b', bend: [0, 2] }],
    { a: box, b: { ...box, id: 'b', y: 100 } });
  expect(edge.d).toMatch(/^M .* C /);
  expect(edge.labelX).toBe(Number.MAX_VALUE);
});

it('W1 ignores a late connection selection after opening a drawer', () => {
  const open = workspaceInteractionReducer(INITIAL_INTERACTION_STATE, { type: 'OPEN_INBOX' });
  expect(workspaceInteractionReducer(open, { type: 'SET_CONNECT_FROM', nodeId: 'a' })).toBe(open);
});

it('W2 gives IME Escape and tool keys to the composing editor', () => {
  for (const event of [{ key: 'Escape', isComposing: true }, { key: 'p', keyCode: 229 }]) {
    expect(resolveCanvasShortcut(event, { editable: true, isEditingText: false, overlayKind: 'none' })).toBeNull();
  }
});

it('F1 rejects an invalid configured folder before joining a filename', () => {
  expect(() => projectFolderPath('.', '../')).toThrow(/folder/i);
});

it('F1 refuses an explicitly invalid project at the Vault creation entry point', async () => {
  const { pane, files } = memoryVault('Storyboard/Desk.storyboard.md', boardWithIds());
  const adapter = pane();
  await expect(adapter.createBoard({ title: 'Other', slug: 'other', projectKey: './..' })).rejects.toThrow(/project|folder/i);
  expect(files.size).toBe(1);
});

it('F2 validates the entire rewritten wikilink after appending a folder suffix', () => {
  const { board } = addVaultLinkItem(boardWithIds(), 'a/b', { x: 0, y: 0 }, 'today');
  expect(rewriteVaultLinkPath(board, 'a', 'n'.repeat(512))).toBe(board);
});

it('V1 restores into the folder at trash time when a move and retitle are queued', async () => {
  const board = boardWithIds('a'), { pane } = memoryVault('Storyboard/Desk.storyboard.md', board);
  const adapter = pane(); await adapter.loadWorkspace();
  const edited = { ...board, title: 'Next' };
  await Promise.all([adapter.moveBoardToProject(board.id, './Film'), adapter.saveBoard(edited),
    adapter.deleteBoard(board.id), adapter.restoreBoard(edited)]);
  expect(adapter.getBoardFilePath(board.id)).toBe('Storyboard/Film/Next.storyboard.md');
});

it('V2 exposes renamed linked targets to a subscriber saving an otherwise stale board', async () => {
  const { board } = addVaultLinkItem(boardWithIds(), 'Notes/A.md', { x: 0, y: 0 }, 'today');
  const { pane, host, files } = memoryVault('Storyboard/Desk.storyboard.md', board);
  files.set('Notes/A.md', 'linked note');
  const adapter = pane(); await adapter.loadWorkspace();
  let save: Promise<unknown> | undefined;
  const stop = adapter.subscribeVaultRename!(() => { save = adapter.saveBoard({ ...board, title: 'Edited' }); });
  try {
    await host.renameFile!({ path: 'Notes/A.md' }, 'Notes/B.md'); await save;
    expect((await adapter.loadWorkspace()).boards[0].items[0]).toMatchObject({ title: 'B', vaultLink: { path: 'Notes/B.md' } });
  } finally { stop(); }
});

it('G2 returns representable distances when their square overflows or underflows', () => {
  for (const dx of [1e200, 1e-200]) expect(segmentToSegmentDistance([0,0], [0,0], [dx,0], [dx,0])).toBe(dx);
  expect(segmentToSegmentDistance([0,0], [1e200,0], [2e199,20], [3e199,20])).toBe(20);
  expect(segmentToSegmentDistance([1,0], [1,0], [1,1e-200], [1,1e-200])).toBe(1e-200);
});

it('G2 preserves a one-subnormal gap across a segment wider than MAX_VALUE', () => {
  const x = Number.MAX_VALUE, gap = Number.MIN_VALUE;
  expect(segmentToSegmentDistance([-x, 0], [x, 0], [0, gap], [1, gap])).toBe(gap);
});

it('G3 emits finite freehand points and a representable midpoint for large finite coordinates', () => {
  const x = Number.MAX_VALUE;
  const stroke = { id: 's', points: [[x,0],[x,1],[x,2]] as [number,number][] };
  expect(buildSketchPath(stroke)).not.toMatch(/Infinity|NaN/);
  const box = { id: 'a', x, y: 0, width: 1, height: 1, kind: 'item' as const };
  expect(getConnectionStraightMidpoint(box, { ...box, id: 'b', y: 10 })[0]).toBe(x);
});

it('I1 leaves an occupied center when both ordinary offsets round back to the origin', () => {
  const point = { x: 2 ** 59, y: 2 ** 59 };
  let visits = 0;
  const occupied = { get x() { if (++visits > 3) throw Error('Repeated center'); return point.x; }, y: point.y };
  const placed = computeSmartCenterPlacement(point, [occupied]);
  expect(Math.hypot(placed.x - point.x, placed.y - point.y)).toBeGreaterThan(24);
});

it('UI1 allocates a valid unused slug after exhausting the first 9,999 candidates', () => {
  const time = vi.spyOn(Date, 'now').mockReturnValue(1);
  const random = vi.spyOn(Math, 'random').mockReturnValue(0);
  try {
    const taken = ['x', ...Array.from({ length: 9998 }, (_, i) => `x-${i + 2}`)];
    expect.soft(isValidBoardSlug(uniqueBoardSlug('x', taken))).toBe(true);
    random.mockReturnValue(0.5);
    taken.push('board-1-i');
    expect(taken).not.toContain(uniqueBoardSlug('x', taken));
  } finally { time.mockRestore(); random.mockRestore(); }
});

const noop = () => {};
const canvasProps = {
  editable: true, selectedItemId: null, inboxCount: 0, viewportCenterRef: { current: { x: 0, y: 0 } },
  onSelectItem: noop, onMoveNode: noop, onAddConnection: noop, onUpdateConnectionLabel: noop,
  onDeleteConnection: noop, onAddJudgmentNote: noop, onUpdateJudgmentNote: noop, onDeleteNode: noop, onToggleInbox: noop,
};

describe('UI2 inline canvas label editing during IME composition', () => {
  const outcomes: { label: string; key: string; open: boolean; commits: number }[] = [];
  beforeAll(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const board = boardWithIds('a', 'b');
    board.connections = [{ id: 'edge', fromId: 'a', toId: 'b', label: 'E' }];
    board.strokes = [{ id: 'arrow', kind: 'arrow', points: [[0, 0], [20, 20]], label: 'S' }];
    const commit = vi.fn();
    try {
      await act(async () => root.render(createElement(StoryboardCanvas, {
        ...canvasProps, board, tool: 'select', onUpdateConnectionLabel: commit, onUpdateStroke: commit,
      })));
      for (const label of ['edge', 'stroke']) for (const key of ['Enter', 'Escape']) {
        const pill = host.querySelector(`[data-${label}-label]`);
        if (!pill) throw Error(`Missing ${label} label`);
        await act(async () => { pill.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        const input = host.querySelector<HTMLInputElement>('.sb-edge-input');
        if (!input) throw Error(`Could not open ${label} input`);
        commit.mockClear();
        const event = new KeyboardEvent('keydown', { key, bubbles: true, isComposing: false });
        Object.defineProperty(event, 'keyCode', { value: 229 });
        await act(async () => { input.dispatchEvent(event); });
        outcomes.push({ label, key, open: input.isConnected, commits: commit.mock.calls.length });
        if (input.isConnected) await act(async () => {
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        });
      }
    } finally { await act(async () => root.unmount()); host.remove(); }
  });
  afterAll(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  it('keeps both editors open for legacy IME Enter and Escape', () => {
    expect(outcomes).toEqual(outcomes.map(result => ({ ...result, open: true, commits: 0 })));
  });
});

describe('UI3 AI breakdown edits and edge anchors', () => {
  const wrapped = 'wide word '.repeat(32);
  const compact = 'word'.padEnd(wrapped.length);
  let host: HTMLElement;
  let root: ReturnType<typeof createRoot>;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
    // Supply the browser's layout measurement at the DOM boundary.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.querySelector('.sb-ai-row dd')?.textContent === wrapped ? 420 : 140;
    });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  function noteBoard(keyTakeaway: string, tradeoff: string) {
    const board = boardWithIds('leaf');
    board.items[0].y = 1000;
    board.aiNotes = [{ id: 'note', x: 0, y: 0, width: 160, breakdown: { sourceKind: 'other', keyTakeaway, tradeoff, whenToUse: 'Today' } }];
    board.connections = [{ id: 'edge', fromId: 'note', toId: 'leaf' }];
    return board;
  }
  const show = (board: BoardDocument) => act(async () => root.render(createElement(StoryboardCanvas, { ...canvasProps, board })));
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(320); });
  function edgePath() {
    const path = host.querySelector('.sb-edge-path')?.getAttribute('d');
    if (!path) throw Error('Missing rendered edge');
    return path;
  }

  it('drops an old measured anchor on the first frame of a same-length reflow', async () => {
    await show(noteBoard(wrapped, 'Size'));
    await settle();
    const tallPath = edgePath();
    await show({ ...boardWithIds(), id: 'away', slug: 'away' });
    await show(noteBoard(compact, 'Size'));
    const openingPath = edgePath();
    await settle();
    expect(edgePath()).not.toBe(tallPath);
    expect(openingPath).not.toBe(tallPath);
  });

  it('keeps the measured anchor after an edit which redistributes text without resizing the note', async () => {
    await show(noteBoard('A', 'BC'));
    await settle();
    const measuredPath = edgePath();
    await show(noteBoard('AB', 'C'));
    await settle();
    expect(edgePath()).toBe(measuredPath);
  });
});

describe('UI4 styles on live workspace controls', () => {
  let sheet: HTMLStyleElement;
  let host: HTMLElement;
  let root: ReturnType<typeof createRoot>;
  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
    sheet = document.head.appendChild(document.createElement('style'));
    sheet.textContent = readFileSync('src/styles/app.css', 'utf8');
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    const board = boardWithIds('leaf');
    board.aiNotes.push({ id: 'read', x: 0, y: 0, width: 200,
      breakdown: { sourceKind: 'other', keyTakeaway: 'Cut', tradeoff: 'Time', whenToUse: 'Today' } });
    const adapter = memoryVault('Storyboard/Desk.storyboard.md', board).pane();
    await act(async () => root.render(createElement(App, { adapter, disableHashSync: true })));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    sheet.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  function control(selector: string) {
    const element = host.querySelector<HTMLElement>(selector);
    if (!element) throw Error('Missing workspace control: ' + selector);
    return element;
  }
  it('dims and blurs the canvas when the Inbox opens', async () => {
    await act(async () => control('[aria-label="Inbox (0)"]').click());
    expect(host.querySelector('[data-inbox-panel]')).not.toBeNull();
    const style = getComputedStyle(control('[data-overlay-backdrop="soft-scrim"]'));
    expect(style.position).toBe('fixed');
    expect.soft(style.backgroundColor).toBe('rgba(237, 234, 231, 0.28)');
    expect(style.getPropertyValue('backdrop-filter')).toBe('blur(2px)');
  });
  it('styles Edit and Cancel alike and highlights Save in the AI note inspector', async () => {
    await act(async () => control('[data-note-open="read"]').click());
    const edit = control('[aria-label="Edit AI commentary"]');
    const neutral = getComputedStyle(edit).backgroundColor;
    expect(neutral).toBe('#f5f3ee');
    await act(async () => edit.click());
    expect(getComputedStyle(control('[aria-label="Cancel editing"]')).backgroundColor).toBe(neutral);
    expect(getComputedStyle(control('[aria-label="Save AI commentary"]')).backgroundColor).toBe('#24227a');
  });
});

it('G3 omits an unrepresentable curved sketch instead of emitting invalid SVG', () => {
  const points: [number, number][] = [[0,0], [0,Number.MAX_VALUE], [1,0]];
  expect(buildSketchPath({ id: 's', kind: 'arrow', points })).not.toMatch(/NaN|Infinity/);
});

function jsonTree(r: Random, depth: number): unknown {
  const shape = depth ? r.int(4) : 0;
  if (!shape) return r.pick([undefined, null, NaN, Infinity, -Infinity, 0, -0, r.pos(), r.word(), true, false]);
  if (shape === 1) {
    const array = new Array<unknown>(r.int(6));
    for (let i = 0; i < array.length; i++) if (r.int(3)) array[i] = jsonTree(r, depth - 1);
    return array;
  }
  const keys = r.shuffle(['2','0','constructor','__proto__',r.word()]).slice(r.int(6));
  return Object.fromEntries(keys.map(key => [key, jsonTree(r, depth - 1)]));
}
property('E1 ordered JSON equality is reflexive, symmetric and transitive', 0xe90a1, r => {
  const a = jsonTree(r, 4), b = structuredClone(a), spelling = JSON.stringify(b);
  const c: unknown = spelling === undefined ? undefined : JSON.parse(spelling);
  const permuted = a && typeof a === 'object' ? Object.fromEntries(Object.entries(a).reverse()) : 'different';
  const values = [a, b, c, permuted, jsonTree(r, 3), Object.assign(Object.create({ ignored: 1 }), { x: undefined })];
  for (const x of values) {
    expect(deepEqual(x, x)).toBe(true);
    for (const y of values) {
      expect(deepEqual(x, y)).toBe(JSON.stringify(x) === JSON.stringify(y));
      expect(deepEqual(x, y)).toBe(deepEqual(y, x));
    }
  }
  expect(deepEqual(a, b) && deepEqual(b, c) && deepEqual(a, c)).toBe(true);
  expect(deepEqual({ a: 1, ignored: undefined, b: 2 }, { b: 2, a: 1 })).toBe(false);
});

property('S1 cached paths equal fresh renders after every supported invalidation', 0x1a5e, r => {
  const stroke: RedlineStroke = { id: r.word(), kind: 'ellipse', points: [[r.pos(), r.pos()], [r.pos(), r.pos()]] };
  const check = () => expect(buildSketchPath(stroke)).toBe(buildSketchPath(structuredClone(stroke)));
  check(); check(); stroke.id = r.word(); check(); stroke.seed = r.int(20000) + 1; check();
  stroke.kind = 'arrow'; check(); stroke.points.push([r.pos(), r.pos()]); check();
  stroke.points = stroke.points.map(([x, y]) => [x + 11, y - 23]); check();
  stroke.kind = undefined; check(); stroke.points.pop(); check();
});

property('S2 eraser membership agrees with an independent Euclidean segment oracle', 0xe2a5e, r => {
  type P = [number, number];
  function orientation(p: P, q: P, a: P) { return (q[0] - p[0]) * (a[1] - p[1]) - (q[1] - p[1]) * (a[0] - p[0]); }
  function endpoint(p: P, a: P, b: P) {
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    if (!len) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    const along = Math.max(0, Math.min(len, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len));
    return Math.hypot(p[0] - a[0] - along * dx / len, p[1] - a[1] - along * dy / len);
  }
  const point = (): P => [r.int(180) - 90, r.int(180) - 90];
  const stroke: RedlineStroke = { id: 'ink', points: Array.from({ length: 2 + r.int(20) }, point), width: 1 + r.int(40) };
  const c = point(), d = r.int(3) ? point() : c, zoom = (1 + r.int(12)) / 4;
  const radius = Math.max(stroke.width! / 2 + 5, 10 / zoom);
  let closest = Infinity;
  for (let i = 1; i < stroke.points.length; i++) {
    const a = stroke.points[i - 1], b = stroke.points[i];
    const crosses = orientation(a,b,c) * orientation(a,b,d) < 0 && orientation(c,d,a) * orientation(c,d,b) < 0;
    const dist = crosses ? 0 : Math.min(endpoint(a,c,d), endpoint(b,c,d), endpoint(c,a,b), endpoint(d,a,b));
    expect(segmentToSegmentDistance(a,b,c,d)).toBeCloseTo(dist, 9);
    closest = Math.min(closest, dist);
  }
  expect(strokeIntersectsEraserSegment(stroke, c, d, zoom)).toBe(closest <= radius);
});

property('R1 routes form independent outgoing fan-outs even as bent children cross the cutoff', 0xfab, r => {
  const board = boardWithIds('p','a','b','c','other','leaf'), boxes = boardBoxes(board, r);
  const edges = ['a','b','c','leaf'].map((toId, i) => ({ id: String(i), fromId: i === 3 ? 'other' : 'p', toId,
    ...(i === 2 ? { bend: [r.pos(), r.pos()] as [number, number] } : {}) }));
  const old = computeRoutedEdges(edges, boxes);
  for (const mask of [0, 1, 2, 3, 4, 5, 6, 7]) {
    const nextBoxes = { ...boxes }, moved = [];
    for (const [i, id] of ['a','b','c'].entries()) if (mask & (1 << i)) {
      nextBoxes[id] = { ...boxes[id], y: boxes.p.y + boxes.p.height - r.pick([19,20,21]) }; moved.push(id);
    }
    const next = updateRoutedEdgesForMovedNodes(old, edges, nextBoxes, moved);
    expect(next).toStrictEqual(computeRoutedEdges(edges, nextBoxes));
    expect(next[3]).toBe(old[3]); expect(next[2].isSharedTrunk).toBe(false);
  }
});

it.each([
  ['a', 'b'], ['p', 'b'], ['a', 'toString'], ['p', 'toString'],
] as const)('R1 moving %s when the unreported child %s disappears reroutes only surviving edges', (moved, missing) => {
  const edges = [{ id: 'e1', fromId: 'p', toId: 'a' }, { id: 'e2', fromId: 'p', toId: missing }];
  const p = { id: 'p', kind: 'item' as const, x: 0, y: 0, width: 100, height: 80 };
  const a = { ...p, id: 'a', y: 200 };
  const child = { ...a, id: missing, x: 160 };
  const previous = computeRoutedEdges(edges, { p, a, [missing]: child });
  expect(previous.map(edge => edge.isSharedTrunk)).toEqual([true, true]);

  const boxes = { p, a };
  boxes[moved] = { ...boxes[moved], y: boxes[moved].y + 20 };
  const next = updateRoutedEdgesForMovedNodes(previous, edges, boxes, [moved]);
  expect(next).toStrictEqual(computeRoutedEdges(edges, boxes));
  expect(next.map(edge => [edge.id, edge.isSharedTrunk])).toEqual([['e1', false]]);

  const restored = { ...boxes, [missing]: child };
  expect(updateRoutedEdgesForMovedNodes(next, edges, restored, [missing])).toStrictEqual(computeRoutedEdges(edges, restored));
});

it('R1 removes a missing endpoint even outside the moved node’s component', () => {
  const edges = [{ id: 'e1', fromId: 'p', toId: 'a' }, { id: 'e2', fromId: 'q', toId: 'b' }];
  const boxes = boardBoxes(boardWithIds('p', 'a', 'q', 'b'), new Random(42));
  const previous = computeRoutedEdges(edges, boxes);
  const partial: typeof boxes = { ...boxes, p: { ...boxes.p, y: 20 } };
  delete partial.b;
  expect(updateRoutedEdgesForMovedNodes(previous, edges, partial, ['p'])).toStrictEqual(computeRoutedEdges(edges, partial));
});

it('R2 never introduces a cycle in any ordered DAG on four vertices', () => {
  const board = boardWithIds('a','b','c','d'), boxes = boardBoxes(board, new Random(42));
  const pairs = board.items.flatMap((a, i) => board.items.slice(i + 1).map(b => ({ id: a.id + b.id, fromId: a.id, toId: b.id })));
  for (let mask = 0; mask < 64; mask++) {
    const dag = { ...board, connections: pairs.filter((_, i) => mask & (1 << i)) };
    for (const p of board.items) for (const c of board.items) {
      const candidate = attachChildToParent(dag, p.id, c.id, boxes);
      const nodes = new Set(board.items.map(item => item.id));
      while (nodes.size) {
        const root = [...nodes].find(id => !candidate.connections.some(e => e.toId === id && nodes.has(e.fromId)));
        expect(root).toBeDefined(); nodes.delete(root!);
      }
      if (wouldCreateCycle(dag, p.id, c.id)) expect(candidate).toBe(dag);
      else expect(candidate.connections.some(e => e.fromId === p.id && e.toId === c.id)).toBe(true);
    }
  }
});

property('H1 measurement snapshots are isolated, immutable, bounded and stage-sensitive', 0x1a2, r => {
  const heights = new HeightCache(), view = new ViewportCache(), id = '__proto__';
  const actual = 100 + r.int(200), supplied = { [id]: actual };
  heights.set('A', supplied); heights.set('B', { [id]: actual + 10 }); supplied[id]++;
  const h = heights.get('A', [id]); expect(Object.isFrozen(h) && h[id] === actual).toBe(true);
  expect(heights.get('B', [id])[id]).toBe(actual + 10); expect(heights.get('A', [])).toEqual({});
  const w = 500 + r.int(1000), camera = { x: r.pos(), y: r.pos(), scale: 1, stageWidth: w, stageHeight: 700, userTouched: true };
  view.set('B', camera); expect(view.get('B', w + 24, 676)).toEqual(camera); expect(view.get('B', w + 25, 700)).toBeUndefined();
  expect(view.get('A', w, 700)).toBeUndefined(); view.delete('B'); expect(view.get('B', w, 700)).toBeUndefined();
  for (let i = 0; i < 32; i++) heights.set(String(i), { [id]: i });
  expect(heights.get('B', [id])).toEqual({});
});

property('H2 partial height jitter and page jitter cannot change an established measurement or page', 0xcd4, r => {
  const w = 100 + r.int(500), index = 1 + r.int(8), height = 1 + r.int(200);
  expect(shouldCommitHeightPatch({ n: height }, { n: height + 1 }, true)).toBe(false);
  expect(shouldCommitHeightPatch({ n: height }, { new: 1 }, false)).toBe(true);
  for (const from of [index, index + 1]) {
    expect(resolveEagerProjectIndex(w * (index + 0.5 + (r.int(15) - 7) / 100), w, 12, from)).toBe(from);
  }
});

property('Q1 board stream filters use card fields and directly connected or source-linked notes', 0x57ea, r => {
  const board = generatedBoard(r), [a,b,c] = r.shuffle(board.items), needle = 'uniquetoken' + r.int(400);
  const note = { id: 'j-special', x: 0, y: 0, width: 100, sourceItemId: a.id, text: needle };
  board.judgmentNotes.push(note); board.connections.push({ id: 'found', fromId: note.id, toId: b.id });
  c.tags.push(needle);
  const other = generatedBoard(r, 'elsewhere');
  const ordered = board.items.filter(i => [a.id, b.id, c.id].includes(i.id));
  for (const kind of ['all', a.sourceKind, b.sourceKind] as const) for (const verdict of ['all', a.verdict] as const) {
    const matches = filterItemsForStream([other, board], { boardId: board.id, sourceKind: kind, verdict, query: ' ' + needle.toUpperCase() + ' ' });
    expect(matches.map(m => m.item)).toEqual(ordered.filter(i => (kind === 'all' || kind === i.sourceKind) && (verdict === 'all' || i.verdict === verdict)));
    expect(matches.every(m => m.board === board)).toBe(true);
  }
  const guarded = { ...board, items: [{ ...a, sourceKind: 'other' as const }], get aiNotes(): typeof board.aiNotes { throw Error('unnecessary search'); } };
  expect(filterItemsForStream([guarded], { sourceKind: 'github', query: needle })).toEqual([]);
  expect(findLinkedSourceItem(board, 'judgment', note.id)).toBe(a);
});

property('B1 stable preferences only consume ranks for first occurrences', 0xb04, r => {
  const rows = r.shuffle(['a','b','c','d','e']).map(slug => ({ slug }));
  const order = [rows[2].slug, 'missing', rows[2].slug, rows[0].slug];
  expect(orderBoards(rows, order)).toEqual([rows[2], rows[0], rows[1], rows[3], rows[4]]);
  expect(orderBoards(orderBoards(rows, order), order)).toEqual(orderBoards(rows, order));
});

property('V3 concurrent field merges commute and a failed file operation leaves the queue reusable', 0xcafe, async r => {
  const initial = boardWithIds('a','b'), v = memoryVault('Storyboard/Desk.storyboard.md', initial);
  const a = v.pane(), b = v.pane(); await Promise.all([a.loadWorkspace(), b.loadWorkspace()]);
  const x = r.pos(), title = r.word();
  await Promise.all([a.saveBoard({ ...initial, title }), b.saveBoard({ ...initial, items: [{ ...initial.items[0], x }, initial.items[1]] })]);
  const [merged] = (await a.loadWorkspace()).boards;
  expect(merged.title).toBe(title); expect(merged.items[0].x).toBe(x);
  await expect(a.saveBoard({ ...merged, items: [merged.items[0], merged.items[0]] })).rejects.toThrow(/validation/);
  expect((await a.saveBoard({ ...merged, description: title })).description).toBe(title);
});

property('V4 archived links follow chained renames while a new item can reuse the old path', 0x5a4e, async r => {
  const oldPath = 'Notes/Original.md';
  const { board, item } = addVaultLinkItem(boardWithIds(), oldPath, { x: 0, y: 0 }, 'today');
  const customTitle = r.int(2) ? r.word() : undefined;
  if (customTitle) item!.title = customTitle;
  const vault = memoryVault('Storyboard/Desk.storyboard.md', board), adapter = vault.pane();
  vault.files.set(oldPath, 'original');
  await adapter.loadWorkspace();
  const stop = adapter.subscribeVaultRename!(() => {});
  try {
    await adapter.deleteBoard(board.id);
    const last = `Notes/Final-${r.int(10000)}.md`;
    await vault.host.renameFile!({ path: oldPath }, 'Notes/Intermediate.md');
    await vault.host.renameFile!({ path: 'Notes/Intermediate.md' }, last);
    expect(adapter.getLastDeletedBoard(board.id)?.items[0].vaultLink?.path).toBe(last);
    vault.files.set(oldPath, 'new file');
    const withNew = addVaultLinkItem(board, oldPath, { x: 10, y: 10 }, 'today');
    const restored = await adapter.restoreBoard!(withNew.board);
    expect(restored.items.map(row => row.vaultLink?.path)).toEqual([last, oldPath]);
    expect(restored.items[0].title).toBe(customTitle ?? last.slice(6, -3));
  } finally { stop(); }
});

property('X1 source grammars enforce host, handle, ID and repository boundaries', 0x0b0a, r => {
  const handle = 'a'.repeat(1 + r.int(15)), id = String(r.int(10)).repeat(1 + r.int(20));
  expect(parseXUrl(`https://x.com/${handle}/status/${id}`)).toEqual({ handle, tweetId: id });
  expect(parseXUrl(`https://x.com/${handle.padEnd(16, 'x')}/status/${id}`)).toBeNull();
  expect(parseXUrl(`https://x.com/${handle}/status/${id.padEnd(21, '0')}`)).toBeNull();
  const owner = 'a' + r.int(40000), repo = 'repo_' + r.int(40000);
  expect(parseGitHubUrl(`https://github.com/${owner}/${repo}.git`)).toEqual({ owner, repo });
  expect(parseGitHubUrl(`https://github.com.example/${owner}/${repo}`)).toBeNull();
  expect(parseGitHubUrl(`https://github.com/${owner}/.git`)).toBeNull();
});

property('C1 server page captures retain ordered JSON fields when only the preview fails', 0xfe7c4, async r => {
  const pin = !!r.int(2), description = r.word();
  const url = (pin ? 'https://pin.it/' : 'https://example.org/') + r.int(1000);
  const card = await fetchUrlToInboxItem(url, '', {
    async fetchImpl(input) {
      if (input !== url) return new Response('missing', { status: 404 });
      const html = `<title>Film</title><meta name="description" content="${description}"><meta property="og:image" content="https://example.org/photo.gif">`;
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    },
  });
  expect(card.description).toBe(description);
  expect(card.notes).toMatch(/images failed/);
  const keys = Object.keys(card);
  expect(keys.slice(keys.indexOf('createdAt') + 1)).toEqual(['description', 'notes', 'thumbnailAsset', ...(pin ? ['pinterestData'] : [])]);
});

it('C2 server and Vault retain the X post when its numeric timestamp is outside the Date range', async () => {
  const url = 'https://x.com/paper/status/42';
  for (const [timestamp, createdAt, expected] of [
    [17_000_000_000_000, undefined, ''],
    [8_640_000_000_001, undefined, ''],
    [8_640_000_000_000, undefined, '+275760-09-13T00:00:00.000Z'],
    [1_700_000_000, undefined, '2023-11-14T22:13:20.000Z'],
    [0, undefined, ''],
    [17_000_000_000_000, 'date supplied by X', 'date supplied by X'],
  ] as const) {
    const body = JSON.stringify({ tweet: { id: '42', text: 'Post', created_timestamp: timestamp, created_at: createdAt } });
    const server = await fetchUrlToInboxItem(url, '', { fetchImpl: async () => new Response(body) });
    const vault = await captureUrlInObsidian(url, {
      requestUrl: async () => ({ status: 200, headers: {}, text: body, arrayBuffer: new TextEncoder().encode(body).buffer }),
      saveBinaryAsset: vi.fn(),
    });
    for (const item of [server, vault]) {
      expect(item).toMatchObject({ title: 'Post', xData: { tweetId: '42', text: 'Post', createdAt: expected } });
    }
  }
});

property('D1 reader cards rotate as a permutation, reaction bags cover the cast, and ink is deterministic', 0xd3c, r => {
  let order = INITIAL_DECK_ORDER, deck = INITIAL_REACTION_DECK;
  const random = () => r.int(0x100000000) / 0x100000000;
  for (let bag = 0; bag < 3; bag++) {
    const kinds = new Set<string>();
    for (let i = 0; i < MARGIN_NOTE_CAST.length; i++) {
      const draw = drawNextMarginReaction(deck, random);
      expect(draw.cue.kind).not.toBe(deck.lastKind); kinds.add(draw.cue.kind); deck = draw.nextState;
      order = bringDeckCardToFront(order, r.pick(INITIAL_DECK_ORDER));
      expect(stepDeckCard(stepDeckCard(order, 1), -1)).toEqual(order);
    }
    expect(kinds.size).toBe(MARGIN_NOTE_CAST.length);
  }
  expect(resolveDeckShortcut({ key: r.pick(['1','2','3',']']), keyCode: 229 }, false)).toBeNull();
  expect(clampInspectorZoom(r.pos())).toBeGreaterThanOrEqual(0.75);
  const w = 75 + r.int(500), h = 60 + r.int(200), seed = 1 + r.int(2147483646);
  const render = () => [buildWobblyFramePath(w,h,10,seed), buildTornEdgePath(w,h,seed), createInkBurst(w,h,seed)];
  expect(render()).toStrictEqual(render());
  expect(JSON.stringify(render())).not.toMatch(/NaN|Infinity|null/);
});

property('H3 a stale animation frame cannot flush or cancel the next frame', 0xc701, r => {
  const queue: (() => void)[] = [], fired: number[] = [];
  const c = createFrameCoalescer(fn => queue.push(fn), () => {});
  for (let i = 0; i < 5 + r.int(8); i++) c.schedule(() => fired.push(i));
  const stale = queue[0]; expect(queue).toHaveLength(1); c.cancel();
  const n = r.int(1000); c.schedule(() => fired.push(n)); stale(); c.flush(); queue[1]();
  expect(fired).toEqual([n]);
});
