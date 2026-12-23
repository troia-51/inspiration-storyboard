// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AssetResolverProvider } from '../src/api/AssetResolverContext';
import { EvidenceDrawer } from '../src/components/EvidenceDrawer';
import { formatShortDate, SourceCard } from '../src/components/SourceCard';
import { StoryboardCanvas } from '../src/components/StoryboardCanvas';
import { computeRoutedEdges, updateRoutedEdgesForMovedNodes, type EdgeNodeBox } from '../src/core/edgeRouting';
import { buildCardPaperGeometry } from '../src/core/risoPaper';
import { segmentToSegmentDistance, strokeIntersectsEraserSegment } from '../src/core/sketchGeometry';
import { createBoard, moveNode } from '../src/core/store';
import * as markdown from '../src/core/storyboardMarkdown';
import type { BoardDocument, CanvasItem, Connection, RedlineStroke } from '../src/core/types';
import { createObsidianVaultAdapter, deepEqual, DEFAULT_OBSIDIAN_SETTINGS } from '../src/obsidian/vaultAdapter';

function randomInt(seed: number) {
  return (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed * limit / 2 ** 32);
  };
}

type Boxes = Record<string, EdgeNodeBox>;
function box(id: string, x: number, y: number): EdgeNodeBox {
  return { id, x, y, width: 200, height: 100, kind: 'item' };
}
function links(...pairs: [string, string][]): Connection[] {
  return pairs.map(([fromId, toId], i) => ({ id: 'edge-' + i, fromId, toId }));
}

function drag(connections: Connection[], initial: Boxes) {
  let boxes = initial;
  let previous = computeRoutedEdges(connections, boxes);
  return (changes: Record<string, Partial<EdgeNodeBox>>, untouched: number[] = []) => {
    boxes = { ...boxes };
    for (const [id, patch] of Object.entries(changes)) boxes[id] = { ...boxes[id], ...patch };
    const before = JSON.stringify(previous);
    const next = updateRoutedEdgesForMovedNodes(previous, connections, boxes, Object.keys(changes));
    const full = computeRoutedEdges(connections, boxes);
    expect(next).toStrictEqual(full);
    expect(JSON.stringify(next)).toBe(JSON.stringify(full));
    expect(JSON.stringify(previous)).toBe(before);
    for (const i of untouched) expect(next[i]).toBe(previous[i]);
    previous = next;
    return next;
  };
}

describe('incremental routing versus the complete frame', () => {
  const boxes = {
    a: box('a', 0, 0), b: box('b', -200, 80), c: box('c', 210, 180),
    d: box('d', 30, 400), e: box('e', 90, -240), f: box('f', 0, 700),
  };

  it('reuses the rest of a chain across reversals and coincident anchors', () => {
    const move = drag(links(['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'f']), boxes);
    move({ b: { x: 204, y: 0 } }, [2, 3]);
    move({ b: { x: 210, y: 540 } }, [2, 3]);
    move({ e: { y: 0 } }, [0, 1, 2, 3]);
  });

  it('updates fan-out siblings on both sides of the 20px cutoff, leaving upward edges alone', () => {
    const move = drag(links(['a', 'c'], ['d', 'f'], ['a', 'e'], ['a', 'b']), boxes);
    expect(move({ b: { y: 79.99 } }, [1, 2])[0].isSharedTrunk).toBe(false);
    expect(move({ b: { y: 80 } }, [1, 2])[0].isSharedTrunk).toBe(true);
    move({ b: { y: 165.25 } }, [1, 2]);
    move({ e: { x: -456 } }, [0, 1, 3]);
    move({ a: { height: 230 } }, [1]);
  });

  it('updates both parents of a fan-in, including interleaved branches and simultaneous moves', () => {
    const move = drag(links(['a', 'd'], ['b', 'c'], ['d', 'f'], ['a', 'c'], ['b', 'd'], ['e', 'b']), boxes);
    move({ c: { x: 300, y: 79 } }, [2, 5]);
    move({ b: { y: -110 }, c: { y: 106 }, d: { width: 375, height: 310 } });
    move({ a: { y: 500 }, f: { x: -220, y: -430 } }, [1, 4, 5]);
  });

  it('handles missing endpoints, changed topology and IDs inherited from Object.prototype', () => {
    const graph = links(['constructor', 'a'], ['a', 'b'], ['a', 'c']);
    const before = computeRoutedEdges(graph, boxes);
    const all = { ...boxes, constructor: box('constructor', 0, 0) };
    const next = updateRoutedEdgesForMovedNodes(before, graph, all, ['constructor']);
    expect(next).toStrictEqual(computeRoutedEdges(graph, all));
    const replacement = links(['b', 'a'], ['c', 'a'], ['d', 'a']);
    expect(updateRoutedEdgesForMovedNodes(next, replacement, all, [])).toStrictEqual(computeRoutedEdges(replacement, all));
    expect(updateRoutedEdgesForMovedNodes(next, graph, boxes, ['a', 'constructor'])).toStrictEqual(before);
  });

  it('matches every serialized field through seeded random graphs and successive drag frames', () => {
    const rand = randomInt(34293);
    for (let graph = 0; graph < 8; graph++) {
      const nodes: Boxes = {};
      const pick = () => 'n' + rand(32);
      const pos = () => (rand(40000) - 20000) / 10;
      for (let i = 0; i < 32; i++) {
        const node = box('n' + i, pos(), pos());
        node.kind = (['item', 'ai', 'judgment'] as const)[rand(3)];
        nodes[node.id] = node;
      }
      const edges = Array.from({ length: 80 }, (_, i) => ({ id: 'e' + i, fromId: pick(), toId: pick() }));
      const move = drag(edges, nodes);
      for (let frame = 0; frame < 20; frame++) {
        const edits: Partial<EdgeNodeBox>[] = Array.from({ length: 1 + rand(5) }, () =>
          ({ x: pos(), y: pos(), height: rand(501) + 20, width: rand(420) + 40 }));
        move(Object.fromEntries(edits.map(edit => [pick(), edit])));
      }
    }
  });
});

type Point = [number, number];
type Segment = [Point, Point];

// Enumerate the original hit primitives without any bounding-box rejection.
// In particular the rendered double-pass ink is not the eraser's collision path.
function hitSegments({ points, kind = 'freehand' }: RedlineStroke): Segment[] {
  if (points.length === 0) return [];
  const a = points[0], b = points[points.length - 1];
  if (points.length === 1) return [[a, a]];
  if (kind === 'freehand') return points.slice(1).map((p, i) => [points[i], p]);
  const dx = a[0] - b[0], dy = a[1] - b[1];
  if (kind === 'arrow') {
    const length = Math.hypot(dx, dy);
    const wing = Math.min(22, length * 0.45);
    const spread = (30 - 10 * Math.min(1, length / 200)) * Math.PI / 180;
    const tip = (angle: number): Point => [b[0] + wing * Math.cos(angle), b[1] + wing * Math.sin(angle)];
    const back = Math.atan2(dy, dx);
    return [[a, b], [b, tip(back - spread)], [b, tip(back + spread)]];
  }
  let ring: Point[];
  if (kind === 'rect') {
    const r = Math.min(32, Math.abs(dx) / 4, Math.abs(dy) / 4);
    if (!r) return [[a, b]];
    const left = Math.min(a[0], b[0]) + r, right = Math.max(a[0], b[0]) - r;
    const top = Math.min(a[1], b[1]) + r, bottom = Math.max(a[1], b[1]) - r;
    // Rotate one four-chord arc around the box. Joining adjacent arcs gives the straight edges.
    const quarter: Point[] = [[r, 0]];
    for (let i = 1; i < 4; i++) {
      const angle = i * Math.PI / 8;
      quarter.push([r * Math.cos(angle), r * Math.sin(angle)]);
    }
    quarter.push([0, r]);
    ring = [
      ...quarter.map(([x, y]): Point => [right + y, top - x]),
      ...quarter.map(([x, y]): Point => [right + x, bottom + y]),
      ...quarter.map(([x, y]): Point => [left - y, bottom + x]),
      ...quarter.map(([x, y]): Point => [left - x, top - y]),
    ];
  } else {
    ring = Array.from({ length: 28 }, (_, i) => {
      const angle = 2 * Math.PI * i / 28;
      return [(a[0] + b[0]) / 2 + Math.abs(dx) / 2 * Math.cos(angle),
        (a[1] + b[1]) / 2 + Math.abs(dy) / 2 * Math.sin(angle)];
    });
  }
  return ring.map((p, i) => [p, ring[(i + 1) % ring.length]]);
}

describe('cached eraser versus exhaustive segment distances', () => {
  it.each(['freehand', 'ellipse', 'rect', 'arrow'] as const)('preserves %s hits across repeated zoom changes', kind => {
    const rand = randomInt(1298);
    const point = (): Point => [rand(600) - 300, rand(600) - 300];
    const sweeps: Segment[] = Array.from({ length: 180 }, (_, i) => {
      const p = point();
      return [p, i % 2 ? p : point()];
    });
    const paths: Point[][] = [[], [[8, 4]], [[0, 0], [0, 0]], [[200, 0], [0, 0]],
      [[0, 0], [0, 200]], [[170, -105], [-32, 101]], [[0, 0], [120, 230], [-150, -270], [14, 0]]];
    if (kind === 'rect') paths.push([[0, 0], [180, 100]], [[210, 178], [10, 18]]);
    for (const [i, points] of paths.entries()) {
      const stroke: RedlineStroke = { id: 'reused-id', points, kind, width: i === 5 ? 40 : undefined };
      const segments = hitSegments(stroke);
      for (const zoom of [1.8, 0.35, 1, 1.8]) {
        const radius = Math.max((stroke.width ?? 2.6) / 2 + 5, 10 / zoom);
        const probes = [...sweeps];
        for (const [, [x, y]] of segments) {
          for (const distance of [0, radius, -radius, radius + 0.001]) {
            const p: Point = [x, y + distance];
            probes.push([p, p]);
          }
        }
        const expected = probes.map(([s, t]) => segments.some(([p, q]) =>
          segmentToSegmentDistance(s, t, p, q) <= radius));
        expect(probes.map(([s, t]) => strokeIntersectsEraserSegment(stroke, s, t, zoom))).toStrictEqual(expected);
      }
    }
  });

  it('does not cache zoom, width or an obsolete legacy freehand point array', () => {
    const stroke: RedlineStroke = { id: 'ink', points: [[0, 0], [100, 0]] };
    const hit = (y: number) => strokeIntersectsEraserSegment(stroke, [50, y], [50, y], 1);
    expect(hit(21)).toBe(false);
    stroke.width = 40;
    expect(hit(21)).toBe(true);
    stroke.points = [[0, 500], [100, 500]];
    expect(hit(500)).toBe(true);
    stroke.points.push([50, 700]);
    expect(hit(700)).toBe(true);
  });

  it('preserves the original inclusive box limit even when ellipse sampling rounds outward', () => {
    const stroke: RedlineStroke = { id: 'oval', kind: 'ellipse', points: [[-200, -16], [-39.7, 16]] };
    const limit: Point = [-39.7 + 10, 0];
    const outside: Point = [limit[0] + 2 ** -47, 0];
    expect(strokeIntersectsEraserSegment(stroke, limit, limit, 1)).toBe(true);
    expect(strokeIntersectsEraserSegment(stroke, outside, outside, 1)).toBe(false);
  });
});

const createdAt = '2026-12-19T12:00:00Z';
function fixture(): BoardDocument {
  const item: CanvasItem = {
    id: 'a', x: 0, y: 0, width: 200, verdict: 'keep', title: 'First', tags: [], sourceKind: 'other', createdAt,
    description: 'Same\n\nShort\n\nSame\n\nShort but longer\n\nTwo\nlines\n\n  spaced  \n\nPlain\n\nCase',
  };
  return {
    ...createBoard({ slug: 'demo', title: 'Demo', updatedAt: createdAt }),
    items: [item, { ...item, id: 'b', y: 420, title: 'Second' }],
  };
}

describe('direct Markdown validation', () => {
  it('preserves vault links, pasted conflict text and variable-length fences byte for byte', () => {
    const board = fixture();
    board.items[0].thumbnailAsset = 'Vault images/Source 1.png';
    board.items[1].notes = 'Example\n<<<<<<< HEAD\n````\n=======\n>>>>>>> sync';
    const options = { userNotes: 'Keep <<<<<<< inline', customFrontmatterLines: ['review: pending'] };
    const raw = markdown.serializeAndValidateBoardToMarkdown(board, options);
    expect(raw).toBe(markdown.serializeBoardToMarkdown(board, options));
    expect(markdown.parseBoardFromMarkdown(raw)).toMatchObject({ ok: true, board, userNotes: options.userNotes });
  });

  it('rejects the same invalid board, unsafe links and unresolved markers as the reader', () => {
    const board = fixture();
    function rejected(input: BoardDocument, options = {}) {
      const parsed = markdown.parseBoardFromMarkdown(markdown.serializeBoardToMarkdown(input, options));
      if (parsed.ok) throw new Error('Reader accepted invalid Markdown');
      expect(() => markdown.serializeAndValidateBoardToMarkdown(input, options)).toThrow(parsed.error);
    }
    rejected({ ...board, items: [board.items[0], board.items[0]] });
    rejected({ ...board, slug: '../invalid' });
    rejected({ ...board, items: [{ ...board.items[0], tags: new Array<string>(1) }] });
    for (const path of ['../escape.png', '/absolute.png', 'files/a[b.png', 'a].png', 'a|b.png']) {
      rejected({ ...board, items: [{ ...board.items[0], thumbnailAsset: path }] });
    }
    for (const marker of ['<<<<<<< HEAD', '=======', '>>>>>>> sync']) {
      rejected(board, { userNotes: 'Review\r\n\r\n' + marker });
      rejected(board, { userNotes: '  \n' + marker });
      rejected(board, { customFrontmatterLines: ['review: pending', marker] });
    }
  });
});

it('compares board data like JSON.stringify, including omitted fields and array positions', () => {
  const values = [
    undefined, null, false, true, 0, -0, 1, '1', '', NaN, Infinity, -Infinity,
    {}, { a: undefined }, [], [undefined], [null], Array(1), [0], [0, 1], [1, 0],
    { a: 1, b: 2 }, { b: 2, a: 1 }, { a: 1, optional: undefined, b: 2 },
    { a: [{ b: null }] }, { a: [{ b: NaN, c: undefined }] }, { a: [{ b: 0 }] },
    fixture(), structuredClone(fixture()),
  ];
  for (const a of values) for (const b of values) {
    expect(deepEqual(a, b)).toBe(JSON.stringify(a) === JSON.stringify(b));
  }
});

describe('Vault Markdown reuse', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  function vault() {
    const file = { path: 'Storyboard/Demo.storyboard.md' };
    let raw = markdown.serializeBoardToMarkdown(fixture());
    const host = {
      getMarkdownFiles: () => raw ? [file] : [], getFileByPath: () => raw ? file : null,
      readFile: async () => raw, exists: async () => !!raw, ensureFolder: vi.fn(),
      createFile: async (_: string, data: string) => { raw = data; return file; },
      trashFile: async () => { raw = ''; },
      processFile: async (_: typeof file, update: (text: string) => string) => (raw = update(raw)),
      getSettings: () => DEFAULT_OBSIDIAN_SETTINGS, saveSettings: vi.fn(),
      createBinary: vi.fn(), getResourcePath: vi.fn(), requestUrl: vi.fn(),
    };
    return { pane: () => createObsidianVaultAdapter(host), read: () => raw, write: (text: string) => { raw = text; } };
  }

  it('parses only changed disk text, merges another pane and keeps manual notes', async () => {
    const { pane, read, write } = vault();
    const first = pane(), second = pane();
    const [board] = (await first.loadWorkspace()).boards;
    await second.loadWorkspace();
    const parse = vi.spyOn(markdown, 'parseBoardFromMarkdown');
    const local = await first.saveBoard({ ...board, title: 'Local' });
    await first.saveBoard(local);
    expect(parse).not.toHaveBeenCalled();

    const changed = read();
    const merged = await second.saveBoard({ ...board, description: 'Remote' });
    expect(parse.mock.calls).toEqual([[changed]]);
    expect(merged).toMatchObject({ title: 'Local', description: 'Remote' });
    const manual = markdown.serializeBoardToMarkdown(merged, { userNotes: 'Handwritten', customFrontmatterLines: ['flag: yes'] });
    write(manual);
    parse.mockClear();
    const updated = await first.saveBoard({ ...local, title: 'Next' });
    await first.saveBoard(updated);
    expect(parse.mock.calls).toEqual([[manual]]);
    expect(markdown.parseBoardFromMarkdown(read())).toMatchObject({
      ok: true, board: { title: 'Next', description: 'Remote' }, userNotes: 'Handwritten', customFrontmatter: ['flag: yes'],
    });
  });

  it('refuses overlapping edits and conflict markers, then accepts a byte-identical repair', async () => {
    const { pane, read, write } = vault();
    const adapter = pane();
    const [board] = (await adapter.loadWorkspace()).boards;
    const original = read();
    const other = markdown.serializeBoardToMarkdown({ ...board, title: 'Other' });
    write(other);
    await expect(adapter.saveBoard({ ...board, title: 'Mine' })).rejects.toThrow(/Conflicting.*title/);
    expect(read()).toBe(other);
    write('<<<<<<< sync\n' + original);
    await expect(adapter.saveBoard(board)).rejects.toThrow(/conflicted/);
    expect(read()).toBe('<<<<<<< sync\n' + original);
    expect(adapter.getCorruptBoards()).toMatchObject([{ conflictDetected: true }]);
    write(original);
    await adapter.saveBoard(board);
    expect(adapter.getCorruptBoards()).toEqual([]);
  });

  it('re-reads a superseded merge and starts a fresh cache after undoing a deletion', async () => {
    const { pane, read, write } = vault();
    const adapter = pane();
    const [board] = (await adapter.loadWorkspace()).boards;
    write(markdown.serializeBoardToMarkdown({ ...board, description: 'From sync' }));
    const submitted = { ...board, title: 'Submitted' };
    await adapter.saveBoard(submitted);
    adapter.onSaveSuperseded(submitted);
    const next = await adapter.saveBoard({ ...submitted, title: 'Still typing' });
    expect(next.description).toBe('From sync');
    write(markdown.serializeBoardToMarkdown(next, { userNotes: 'Before delete' }));
    await adapter.deleteBoard(board.id);
    const restored = await adapter.restoreBoard(next);
    const parse = vi.spyOn(markdown, 'parseBoardFromMarkdown');
    await adapter.saveBoard(restored);
    expect(parse).not.toHaveBeenCalled();
    expect(markdown.parseBoardFromMarkdown(read())).toMatchObject({ ok: true, userNotes: 'Before delete' });
  });
});

describe('memoized reader and canvas behavior', () => {
  let root: Root;
  let host: HTMLElement;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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
  const render = (ui: ReactElement) => act(async () => root.render(ui));
  const one = (selector: string) => host.querySelector<HTMLElement>(selector)!;
  const click = (selector: string) => act(async () => one(selector).click());
  const highlights = () => Array.from(host.querySelectorAll('.sb-clip-para'), el => el.getAttribute('data-clipped'));
  const open = (board: BoardDocument, index = 0) =>
    render(createElement(EvidenceDrawer, { item: board.items[index], board, editable: false, onClose: vi.fn() }));

  it('matches exact stamped text from either link direction and direct notes, then updates after edits', async () => {
    const board = fixture();
    const note = (id: string, text: string, sourceItemId?: string) => ({ id, text, sourceItemId, x: 0, y: 0, width: 200 });
    board.judgmentNotes = [
      note('direct', '[PRINCIPLE] “Same”', 'a'),
      note('incoming', '[TEST-NEXT] “Two\nlines”'),
      note('outgoing', '[ANTI-PATTERN] “Short but longer”'),
      note('trim', '  [PRINCIPLE]   “  spaced  ”  ', 'a'),
      note('other', '[PRINCIPLE] “Short”', 'b'),
      note('noStamp', '“Plain”', 'a'),
      note('straight', '[TEST-NEXT] "Plain"', 'a'),
      note('case', '[PRINCIPLE] “case”', 'a'),
    ];
    board.aiNotes = [{ id: 'ai', x: 0, y: 0, width: 200,
      breakdown: { sourceKind: 'other', keyTakeaway: 'Read', tradeoff: 'Cost', whenToUse: 'Now' } }];
    board.connections = links(['a', 'direct'], ['incoming', 'a'], ['a', 'outgoing'], ['ai', 'a']);
    await open(board);
    expect(highlights()).toEqual(['true', null, 'true', 'true', 'true', 'true', null, null]);
    expect(host.querySelector('[data-deck-card="cuts"] .sb-fan-meta')?.textContent).toContain('7');
    expect(host.querySelectorAll('.sb-ai-note')).toHaveLength(1);
    const source = buildCardPaperGeometry('a', 'source');
    expect(one('.sb-riso-paper-fill').getAttribute('d')).toBe(source.tornPath);
    expect(one('.sb-tear-verdict').style.getPropertyValue('--st-rot')).toBe(source.stickerTiltDeg + 'deg');
    expect(one('.sb-cutout-stamp').style.getPropertyValue('--st-rot')).toBe(buildCardPaperGeometry('a', 'cuts').tabTiltDeg + 'deg');

    await open({ ...board, connections: [], judgmentNotes: [note('direct', '[PRINCIPLE] “Plain”', 'a')] });
    expect(highlights()).toEqual([null, null, null, null, null, null, 'true', null]);
    expect(host.querySelector('.sb-ai-note')).toBeNull();
    await open(board, 1);
    expect(highlights()).toEqual([null, 'true', null, null, null, null, null, null]);
  });

  it('keeps duplicate session clips separate, highlights repeated paragraphs and clears them on item switch', async () => {
    const board = fixture();
    await open(board);
    await click('[data-clip-para="0"]');
    await click('[data-clip-para="2"]');
    expect(host.querySelector('[data-deck-card="cuts"] .sb-fan-meta')?.textContent).toContain('2');
    expect(one('.sb-cutout-stamp').style.getPropertyValue('--st-rot')).toBe(buildCardPaperGeometry('a', 'cuts').stickerTiltDeg + 'deg');
    await click('[data-deck-card="cuts"]');
    await click('.sb-cutout-rm');
    expect(highlights()).toEqual(['true', null, 'true', null, null, null, null, null]);
    await click('.sb-cutout-rm');
    expect(highlights()).toEqual(Array(8).fill(null));
    await click('[data-deck-card="source"]');
    await click('[data-clip-para="1"]');
    expect(highlights()[1]).toBe('true');
    await open(board, 1);
    expect(highlights()).toEqual(Array(8).fill(null));
  });

  it('keeps the latest handlers, selection, assets, caption and date when card content is reused', async () => {
    const item: CanvasItem = { ...fixture().items[0], sourceKind: 'x', xData: {
      tweetId: '1', handle: 'studio', authorName: 'Studio', createdAt, text: 'A post', mediaAssets: ['one.png'],
      metrics: { likes: 1, replies: 2, reposts: 3, views: 4 },
    } };
    const date = new Date(createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    expect(formatShortDate('')).toBe('');
    expect(formatShortDate('invalid date fallback')).toBe('invalid date');
    const old = vi.fn(), onClick = vi.fn(), onPointerDown = vi.fn(), onDelete = vi.fn();
    const resolver = (path: string) => '/first/' + path;
    const card = (props: React.ComponentProps<typeof SourceCard>, resolve = resolver) =>
      render(createElement(AssetResolverProvider, { resolver: resolve, children: createElement(SourceCard, props) }));
    await card({ item, onClick: old, onPointerDown: old, onDelete: old });
    expect(one('.x-handle-row').textContent).toContain(date);
    expect(one('.x-media-img').getAttribute('src')).toBe('/first/one.png');
    await card({ item, onClick, onPointerDown, onDelete, selected: true, connectingFrom: true, showCaption: true });
    expect(one('.sb-source-card.is-selected.is-connect-source')).toBeTruthy();
    expect(one('.sb-outer-caption').textContent).toContain('@studio · ' + date);
    await act(async () => {
      one('.x-card-text').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      one('.x-card-text').click();
      one('[data-source-peel]').click();
    });
    expect(old).not.toHaveBeenCalled();
    for (const handler of [onClick, onPointerDown, onDelete]) expect(handler).toHaveBeenCalledOnce();
    await card({ item }, path => '/next/' + path);
    expect(one('.x-media-img').getAttribute('src')).toBe('/next/one.png');
    await card({ item, compact: true });
    expect(one('.x-media-img').getAttribute('src')).toBe('/first/one.png');
    expect(one('.sb-source-card.is-compact')).toBeTruthy();
    expect(host.querySelector('.is-selected, .is-connect-source, [data-source-peel], [data-source-plunger], .sb-outer-caption')).toBeNull();
  });

  it('keeps wrappers observed while moving and reroutes a resized card without measuring its neighbors', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    type Notify = (entries: Pick<ResizeObserverEntry, 'target'>[]) => void;
    const observers = new Map<Element, Notify>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private notify: Notify) {}
      observe(el: Element) { observers.set(el, this.notify); }
      disconnect() {
        for (const [el, notify] of observers) if (notify === this.notify) observers.delete(el);
      }
    });
    const heights: Record<string, number> = { a: 140, b: 210 };
    const reads: string[] = [];
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      const id = this.dataset.nodeWrapper;
      if (!id) return 0;
      reads.push(id);
      return heights[id];
    });
    const board = fixture();
    board.items[1].verdict = 'none';
    board.connections = links(['a', 'b']);
    const props = {
      editable: true, selectedItemId: null, inboxCount: 0, viewportCenterRef: { current: { x: 0, y: 0 } },
      onMoveNode(id: string, x: number, y: number) {
        root.render(canvas(moveNode(board, id, x, y)));
      },
      onSelectItem: vi.fn(), onAddConnection: vi.fn(), onUpdateConnectionLabel: vi.fn(),
      onDeleteConnection: vi.fn(), onAddJudgmentNote: vi.fn(), onUpdateJudgmentNote: vi.fn(),
      onDeleteNode: vi.fn(), onToggleInbox: vi.fn(),
    };
    const canvas = (data: BoardDocument) => createElement(StoryboardCanvas, { ...props, board: data });
    const path = () => one('.sb-edge-path').getAttribute('d');
    const expected = (x: number) => computeRoutedEdges(board.connections, {
      a: { ...box('a', 0, 0), height: heights.a }, b: { ...box('b', x, 420), height: heights.b },
    })[0].d;
    await render(canvas(board));
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(path()).toBe(expected(0));
    const target = one('[data-node-wrapper="a"]');
    const notify = observers.get(target)!;
    const resizeFrame = (el: Element) => act(async () => {
      notify([{ target: el }]);
      vi.advanceTimersToNextFrame();
    });
    reads.length = 0;
    const initial = path();
    heights.a = 141;
    await resizeFrame(target);
    expect(path()).toBe(initial);
    heights.b = 250;
    await resizeFrame(one('[data-node-wrapper="b"]'));
    expect(reads).toEqual(['a', 'b']);
    expect(path()).toBe(expected(0));
    reads.length = 0;
    heights.a = 170;
    await resizeFrame(target);
    expect(reads).toEqual(['a']);
    expect(path()).toBe(expected(0));
    await act(async () => {
      one('[data-node-id="b"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, pointerId: 1 }));
    });
    reads.length = 0;
    let x = 0;
    for (const clientX of [10, 30, 65]) {
      await act(async () => { window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX })); });
      const nextX = parseFloat(one('[data-node-wrapper="b"].is-dragging').style.left);
      expect(nextX).toBeGreaterThan(x);
      x = nextX;
      expect(path()).toBe(expected(x));
      expect(observers.get(target)).toBe(notify);
    }
    expect(reads).toEqual([]);
    heights.a = 300;
    await resizeFrame(target);
    expect(reads).toEqual(['a']);
    expect(path()).toBe(expected(x));
    await act(async () => { window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 })); });
    expect(path()).toBe(expected(0));
    await render(canvas({ ...board, items: board.items.slice(1), connections: [] }));
    expect(observers.has(target)).toBe(false);
    expect(observers.has(one('[data-node-wrapper="b"]'))).toBe(true);
    expect(host.querySelector('.sb-edge-path')).toBeNull();
  });
});
