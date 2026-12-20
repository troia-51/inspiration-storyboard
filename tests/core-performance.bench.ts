// Bundle this file once per revision with esbuild. See docs/invariants-and-proofs.md.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { computeRoutedEdges, type EdgeNodeBox } from '../src/core/edgeRouting';
import { buildSketchPath, segmentToSegmentDistance, strokeIntersectsEraserSegment } from '../src/core/sketchGeometry';
import { filterItemsForStream, type StreamFilters } from '../src/core/store';
import { extractBoardAssetPaths, hasStoryboardFrontmatter, parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import { validateBoardDocument, type BoardDocument, type RedlineStroke } from '../src/core/types';
import { deepEqual } from '../src/obsidian/vaultAdapter';

type Point = [number, number];
const real: BoardDocument = JSON.parse(readFileSync('content/boards/making-of-storyboard.json', 'utf8'));
function stressBoard(): BoardDocument {
  const items = Array.from({ length: 250 }, (_, i) => ({ ...real.items[i % real.items.length],
    id: `item-${i}`, x: (i % 15) * 340, y: Math.floor(i / 15) * 260 }));
  const connections = items.slice(1).map((item, i) => ({ id: `edge-${i}`, toId: item.id,
    fromId: items[Math.floor(i / 2)].id, ...(i % 4 === 0 ? { bend: [30, -50] as Point } : {}) }));
  const strokes = Array.from({ length: 60 }, (_, i): RedlineStroke => {
    const kind = (['freehand', 'rect', 'ellipse', 'arrow'] as const)[i % 4];
    const { x, y } = items[i];
    const points: Point[] = kind === 'freehand'
      ? Array.from({ length: 96 }, (_, j) => [x + 4 * j, y + Math.round(80 * Math.sin(j / 18))])
      : [[x, y], [x + 220, y + 120]];
    return { id: `ink-${i}`, kind, points, seed: i + 1 };
  });
  return { ...real, id: 'stress', slug: 'stress', items, connections, aiNotes: [], judgmentNotes: [], strokes };
}
function boxes(board: BoardDocument) {
  const entries: [string, EdgeNodeBox][] = [];
  for (const [kind, rows] of [['item', board.items], ['ai', board.aiNotes], ['judgment', board.judgmentNotes]] as const) {
    for (const { id, x, y, width } of rows) entries.push([id, { id, kind, x, y, width, height: 180 }]);
  }
  return Object.fromEntries(entries);
}
function parse(raw: string) {
  const result = parseBoardFromMarkdown(raw);
  if (!result.ok) throw Error(result.error);
  return result.board;
}
function ink(strokes: RedlineStroke[]) {
  let length = 0;
  for (const stroke of strokes) length += buildSketchPath(stroke).length;
  return length;
}
function routes(board: BoardDocument, nodes: Record<string, EdgeNodeBox>) {
  let length = 0;
  for (const edge of computeRoutedEdges(board.connections, nodes)) length += edge.d.length + edge.arrowHeadD.length;
  return length;
}
function measure(fn: () => number) {
  const expected = fn();
  assert.ok(Number.isFinite(expected));
  function batch(n: number) {
    let sum = 0;
    const start = performance.now();
    for (let i = 0; i < n; i++) sum += fn();
    const elapsed = performance.now() - start;
    assert.ok(Math.abs(sum - n * expected) <= Math.max(1e-7, Math.abs(sum) * 1e-9));
    return elapsed;
  }
  let n = 1;
  while (Math.min(batch(n), batch(n)) < 30) n *= 2;
  const ms = batch(3 * n);
  return { us: ms * 1000 / (3 * n), operations: 3 * n, check: expected };
}
for (const board of [real, stressBoard()]) {
  assert.ok(validateBoardDocument(board));
  const raw = serializeBoardToMarkdown(board), copy = structuredClone(board), nodes = boxes(board);
  assert.deepEqual(parse(raw), board);
  const strokes = board.strokes!;
  assert.deepEqual([board.items.length, board.connections.length, strokes.length], board === real ? [43, 66, 4] : [250, 249, 60]);
  assert.ok(deepEqual(board, copy) && !deepEqual(board, { ...copy, title: 'Changed' }));
  const probes = strokes.map(({ points }) => {
    const [x, y] = points[0], end = points.at(-1)!;
    return { a: points[0], b: end, c: [x + 10, y + 7] as Point, d: [end[0] - 10, end[1] + 15] as Point,
      mid: [(x + end[0]) / 2, (y + end[1]) / 2] as Point };
  });
  const boards = [board];
  const queries: StreamFilters[] = [{}, { query: ' STORYBOARD ' }, { sourceKind: 'x', query: 'article' },
    { verdict: 'keep', query: 'board' }, { sourceKind: 'github', verdict: 'reject', query: 'absent' }];
  const tasks = {
    repeatInk: () => ink(strokes),
    segments: () => probes.reduce((sum, p) => sum + segmentToSegmentDistance(p.a, p.b, p.c, p.d), 0),
    eraser: () => probes.reduce((sum, p, i) => sum + Number(strokeIntersectsEraserSegment(strokes[i], p.mid, p.mid)) +
      Number(strokeIntersectsEraserSegment(strokes[i], p.b, p.d)), 0),
    frontmatter: () => Number(hasStoryboardFrontmatter(raw)),
    parse: () => parse(raw).connections.length,
    serialize: () => serializeBoardToMarkdown(board).length,
    assets: () => extractBoardAssetPaths(board).length,
    route: () => routes(board, nodes),
    equal: () => Number(deepEqual(board, copy)),
    stream: () => queries.reduce((sum, query) => sum + filterItemsForStream(boards, query).length, 0),
    openBoardCore: () => {
      const opened = parse(raw);
      return routes(opened, boxes(opened)) + ink(opened.strokes!) + filterItemsForStream([opened]).length;
    },
  };
  for (const [name, task] of Object.entries(tasks)) {
    console.log(JSON.stringify({ board: board.slug, name, ...measure(task) }));
  }
}
