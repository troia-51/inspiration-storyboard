import { describe, expect, it } from 'vitest';
import { estimateFreeTextBounds } from '../src/core/freeText';
import {
  buildSmoothLassoPath, collectLassoCandidates, computeSelectionBounds, hitTestLassoPolygon, isEmptySelection,
  pruneSelectionToBoard, translateLassoSelection, type LassoRect, type LassoSelectionTarget,
} from '../src/core/lassoSelection';
import { parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import type { BoardDocument } from '../src/core/types';
import { isEditOnlyTool, resolveCanvasShortcut } from '../src/core/workspaceOverlay';
import { boardBoxes, boardWithIds, generatedBoard, property } from './propertyFixtures';

function fixture(): BoardDocument {
  const board = boardWithIds('a', 'pinned', 'outside');
  board.items[1].verdict = 'keep';
  board.items[2].x = 800;
  board.aiNotes.push({
    id: 'ai', sourceItemId: 'a', x: 0, y: 300, width: 100,
    breakdown: { sourceKind: 'other', keyTakeaway: 'Read', tradeoff: 'Time', whenToUse: 'Now' },
  });
  board.judgmentNotes.push({ id: 'note', x: 120, y: 300, width: 100, text: 'Margin', verdict: 'keep' });
  board.texts = [
    { id: 'text', x: 10, y: 510, text: 'Frame 一\nFrame 二', fontSize: 18, color: '#252323' },
    { id: 'other', x: 620, y: 510, text: 'Other', fontSize: 32 },
  ];
  board.strokes = [{ id: 'ink', points: [[40, 40], [90, 80]], kind: 'freehand' }];
  board.connections = [
    { id: 'inside', fromId: 'a', toId: 'pinned', label: 'Pair', bend: [10, -60] },
    { id: 'external', fromId: 'pinned', toId: 'outside', style: 'dashed' },
  ];
  return board;
}

const group = { nodeIds: ['a', 'pinned', 'ai', 'note'], textIds: ['text'] };
const none = { nodeIds: [], textIds: [] };
function rectangle(x: number, y: number, width: number, height: number): [number, number][] {
  return [[x, y], [x + width, y], [x + width, y + height], [x, y + height]];
}

describe('buildSmoothLassoPath', () => {
  it('draws nothing until the pointer moves', () => {
    const empty = { strokeD: '', fillD: '', closingD: '' };
    expect(buildSmoothLassoPath([])).toEqual(empty);
    expect(buildSmoothLassoPath([[3, 4]])).toEqual(empty);
  });

  it('draws only an open line for two points', () => {
    expect(buildSmoothLassoPath([[3, 4], [-5, 8]])).toEqual({
      strokeD: 'M 3 4 L -5 8', fillD: '', closingD: '',
    });
  });

  it('starts the curve, wash and separate closing chord at three points', () => {
    expect(buildSmoothLassoPath([[0, 0], [10, 0], [10, 9]])).toEqual({
      strokeD: 'M 0 0 Q 10 0 10 4.5 L 10 9',
      fillD: 'M 0 0 Q 10 0 10 4.5 L 10 9 Z',
      closingD: 'M 10 9 L 0 0',
    });
  });

  it('joins quadratic segments at midpoints and ends exactly at the pointer', () => {
    const path = buildSmoothLassoPath([[-2, 1], [4, 8], [10, 12], [15, 3], [8, -2]]);
    expect(path.strokeD).toBe('M -2 1 Q 4 8 7 10 Q 10 12 12.5 7.5 Q 15 3 11.5 0.5 L 8 -2');
    expect(path.fillD).toBe(`${path.strokeD} Z`);
    expect(path.closingD).toBe('M 8 -2 L -2 1');
  });
});

describe('lasso candidates and closed polygon geometry', () => {
  it('uses measured boxes in board order and ignores foreign boxes, strokes and connections', () => {
    const b = fixture();
    const box = { id: 'pinned', x: 121, y: 3, width: 93, height: 59, kind: 'item' as const };
    const rect = { x: 11, y: 507, width: 141, height: 62 };
    const c = collectLassoCandidates(b, {
      pinned: box, ink: { ...box, id: 'ink' }, inside: { ...box, id: 'inside' },
    }, new Map([['other', { ...rect, width: 0 }], ['text', rect], ['ink', rect]]));
    expect([...c.nodes.keys()]).toEqual(['a', 'pinned', 'outside', 'ai', 'note']);
    expect([...c.texts.keys()]).toEqual(['text', 'other']);
    expect(c.nodes.get('pinned')).toEqual({ x: 121, y: 3, width: 93, height: 59 });
    expect(c.nodes.get('a')).toEqual({ x: 0, y: 0, width: 100, height: 240 });
    expect(c.nodes.get('ai')?.height).toBe(180);
    expect(c.nodes.get('note')?.height).toBe(140);
    expect(c.texts.get('text')).toEqual(rect);
    expect(c.texts.get('other')).toEqual(estimateFreeTextBounds(b.texts![1]));
    const loop = rectangle(-15, -25, 280, 650);
    expect(hitTestLassoPolygon(loop, c)).toEqual(group);
    expect(hitTestLassoPolygon(loop.reverse(), c)).toEqual(group);
  });

  const square = { x: 0, y: 0, width: 100, height: 100 };
  const candidates = { nodes: new Map([['a', square]]), texts: new Map([['text', square]]) };
  const both = { nodeIds: ['a'], textIds: ['text'] };

  it('rejects incomplete, non-finite and sub-six-pixel loops even inside a card', () => {
    expect(hitTestLassoPolygon([], candidates)).toEqual(none);
    expect(hitTestLassoPolygon([[-10, 10], [150, 10]], candidates)).toEqual(none);
    expect(hitTestLassoPolygon([[0, 0], [10, 1], [NaN, 4]], candidates)).toEqual(none);
    expect(hitTestLassoPolygon(rectangle(30, 30, 4, 4), candidates)).toEqual(none);
    expect(hitTestLassoPolygon(rectangle(0, 0, 3.6, 4.8), candidates)).toEqual(both);
  });

  it('includes full enclosure, a corner, an interior loop, edge crossings and a closing-edge tangent', () => {
    expect(hitTestLassoPolygon(rectangle(-5, -5, 110, 110), candidates)).toEqual(both);
    expect(hitTestLassoPolygon(rectangle(98, 98, 15, 10), candidates)).toEqual(both);
    expect(hitTestLassoPolygon(rectangle(12, 20, 12, 12), candidates)).toEqual(both);
    expect(hitTestLassoPolygon(rectangle(-20, 10, 140, 2), candidates)).toEqual(both);
    expect(hitTestLassoPolygon([[-50, 50], [-70, -60], [50, -50]], candidates)).toEqual(both);
    expect(hitTestLassoPolygon([[-50, 49], [-70, -60], [49, -50]], candidates)).toEqual(none);
    expect(hitTestLassoPolygon([[-20, -5], [120, 30], [120, 35], [-20, 0]], candidates)).toEqual(both);
  });

  it('leaves objects in a concave cutout unselected even within the polygon envelope', () => {
    expect(hitTestLassoPolygon([
      [-30, -30], [130, -30], [130, 130], [110, 130], [110, -10], [-10, -10], [-10, 130], [-30, 130],
    ], candidates)).toEqual(none);
  });

  it('computes one padded union, shifts it once, and ignores absent and invalid entries', () => {
    const c = collectLassoCandidates(fixture(), {}, new Map([['text', { x: -20, y: 510, width: 150, height: 40 }]]));
    expect(computeSelectionBounds(group, c)).toEqual({ x: -30, y: -10, width: 260, height: 570 });
    expect(computeSelectionBounds(group, c, [10, -15], 0)).toEqual({ x: -10, y: -15, width: 240, height: 550 });
    expect(computeSelectionBounds(none, c)).toBeNull();
    expect(computeSelectionBounds(group, { nodes: new Map([['a', { ...square, x: Infinity }]]), texts: new Map() })).toBeNull();
  });

  it('prunes undo and sync removals by kind, retaining the target reference when unchanged', () => {
    const b = fixture();
    expect(pruneSelectionToBoard(b, group)).toBe(group);
    b.items.shift();
    b.aiNotes = [];
    delete b.texts;
    expect(pruneSelectionToBoard(b, { nodeIds: [...group.nodeIds, 'ink', 'inside'], textIds: ['text', 'note'] }))
      .toEqual({ nodeIds: ['pinned', 'note'], textIds: [] });
    expect(isEmptySelection(pruneSelectionToBoard(boardWithIds(), group))).toBe(true);
    expect(isEmptySelection({ nodeIds: [], textIds: ['text'] })).toBe(false);
    expect(isEmptySelection({ nodeIds: ['a'], textIds: [] })).toBe(false);
  });
});

describe('batch translation', () => {
  it('moves pinned nodes and text with one rounded delta, preserving untouched objects and Markdown', () => {
    const b = fixture();
    const original = structuredClone(b);
    const moved = translateLassoSelection(b, group, -12.34, 20.56);
    expect(b).toStrictEqual(original);
    expect(moved).not.toBe(b);
    expect(moved.items[0]).toEqual({ ...b.items[0], x: -12.3, y: 20.6 });
    expect(moved.items[1]).toEqual({ ...b.items[1], x: 107.7, y: 20.6, verdict: 'keep' });
    expect(moved.aiNotes[0]).toEqual({ ...b.aiNotes[0], x: -12.3, y: 320.6 });
    expect(moved.judgmentNotes[0]).toEqual({ ...b.judgmentNotes[0], x: 107.7, y: 320.6, verdict: 'keep' });
    expect(moved.texts![0]).toEqual({ ...b.texts![0], x: -2.3, y: 530.6 });
    expect(moved.items[2]).toBe(b.items[2]);
    expect(moved.texts![1]).toBe(b.texts![1]);
    expect(moved.connections).toBe(b.connections);
    expect(moved.strokes).toBe(b.strokes);
    const parsed = parseBoardFromMarkdown(serializeBoardToMarkdown(moved));
    if (!parsed.ok) throw Error(parsed.error);
    expect(parsed.board).toStrictEqual(moved);
  });

  it('never creates history for invalid, tiny or stale moves and preserves optional fields', () => {
    const b = fixture();
    for (const [dx, dy] of [[0, 0], [0.049, -0.049], [Infinity, 0], [-Infinity, 2], [5, NaN]]) {
      expect(translateLassoSelection(b, group, dx, dy)).toBe(b);
    }
    expect(translateLassoSelection(b, none, 20, 33)).toBe(b);
    expect(translateLassoSelection(b, { nodeIds: ['ink', 'text', 'inside'], textIds: ['a'] }, 12, 8)).toBe(b);
    const bare = boardWithIds('a');
    const moved = translateLassoSelection(bare, { nodeIds: ['a', 'a'], textIds: [] }, 3, 4);
    expect(moved.items[0]).toMatchObject({ x: 3, y: 4 });
    expect(moved).not.toHaveProperty('texts');
    expect(moved).not.toHaveProperty('strokes');
    expect(moved.aiNotes).toBe(bare.aiNotes);
  });
});

property('rectangular lasso equals inclusive interval overlap in board order', 0x1a550, r => {
  const b = generatedBoard(r);
  b.texts = [{ id: 'txt', text: r.word(), fontSize: 20, x: r.pos(), y: r.pos() }];
  const c = collectLassoCandidates(b, boardBoxes(b, r));
  const x = r.pos(), y = r.pos(), width = 6 + r.int(900), height = 1 + r.int(900);
  const intersected = (rects: ReadonlyMap<string, LassoRect>) => [...rects].filter(([, box]) =>
    box.x <= x + width && box.x + box.width >= x && box.y <= y + height && box.y + box.height >= y,
  ).map(([id]) => id);
  const hit = hitTestLassoPolygon(rectangle(x, y, width, height), c);
  expect(hit).toEqual({ nodeIds: intersected(c.nodes), textIds: intersected(c.texts) });
  const bounds = computeSelectionBounds(hit, c, [0, 0], 0);
  const rects = [...hit.nodeIds.map(id => c.nodes.get(id)!), ...hit.textIds.map(id => c.texts.get(id)!)];
  if (!rects.length) return expect(bounds).toBeNull();
  const left = Math.min(...rects.map(box => box.x)), top = Math.min(...rects.map(box => box.y));
  expect(bounds).toEqual({
    x: left, y: top, width: Math.max(...rects.map(box => box.x + box.width)) - left,
    height: Math.max(...rects.map(box => box.y + box.height)) - top,
  });
});

property('pruning retains only live IDs of the matching kind in selection order', 0x51ec7, r => {
  const b = generatedBoard(r);
  b.texts = ['first', 'last'].map(id => ({ id, x: r.pos(), y: r.pos(), text: r.word(), fontSize: 24 }));
  const nodes = [...b.items, ...b.aiNotes, ...b.judgmentNotes].map(n => n.id);
  const texts = b.texts.map(t => t.id);
  const all = [...nodes, ...texts, b.connections[0].id, b.strokes![0].id, 'removed'];
  const target = { nodeIds: r.shuffle(all), textIds: r.shuffle(all) };
  const removed = new Set(all.filter(() => r.int(2)));
  const keep = ({ id }: { id: string }) => !removed.has(id);
  b.items = b.items.filter(keep);
  b.aiNotes = b.aiNotes.filter(keep);
  b.judgmentNotes = b.judgmentNotes.filter(keep);
  b.texts = b.texts.filter(keep);
  const next = pruneSelectionToBoard(b, target);
  expect(next).toEqual({
    nodeIds: target.nodeIds.filter(id => nodes.includes(id) && !removed.has(id)),
    textIds: target.textIds.filter(id => texts.includes(id) && !removed.has(id)),
  });
  expect(pruneSelectionToBoard(b, next)).toBe(next);
});

function positions(b: BoardDocument, target: LassoSelectionTarget) {
  const nodes = [...b.items, ...b.aiNotes, ...b.judgmentNotes].filter(n => target.nodeIds.includes(n.id));
  const texts = b.texts?.filter(t => target.textIds.includes(t.id)) ?? [];
  // Compare exact integer tenths, the canvas coordinate unit, without a floating point tolerance.
  return [...nodes, ...texts].map(({ x, y }) => [Math.round(x * 10), Math.round(y * 10)]);
}

function pairOffsets(points: number[][]) {
  return points.flatMap(([x, y], i) => points.slice(i + 1).map(([xx, yy]) => [xx - x, yy - y]));
}

property('every pair retains its offset over repeated fractional moves and a Markdown round-trip', 0xf1a55, r => {
  const b = generatedBoard(r);
  b.items[0].verdict = 'keep';
  b.texts = ['first', 'second'].map(id => ({ id, x: r.pos(), y: r.pos(), text: r.word(), fontSize: 20 }));
  const target = {
    nodeIds: [...b.items.slice(0, -1), ...b.aiNotes, ...b.judgmentNotes].map(n => n.id),
    textIds: b.texts.map(t => t.id),
  };
  const initial = positions(b, target);
  const offsets = pairOffsets(initial);
  let moved = b, totalX = 0, totalY = 0;
  for (let i = 0; i < 12; i++) {
    const dx = r.pos() / 7, dy = r.pos() / 11;
    moved = translateLassoSelection(moved, target, dx, dy);
    totalX += Math.round(dx * 10);
    totalY += Math.round(dy * 10);
    const next = positions(moved, target);
    expect(next).toEqual(initial.map(([x, y]) => [x + totalX, y + totalY]));
    expect(pairOffsets(next)).toEqual(offsets);
    expect(moved.items.at(-1)).toBe(b.items.at(-1));
    expect(moved.items[0].verdict).toBe('keep');
    expect(moved.strokes).toBe(b.strokes);
    expect(moved.connections).toBe(b.connections);
  }
  const parsed = parseBoardFromMarkdown(serializeBoardToMarkdown(moved));
  if (!parsed.ok) throw Error(parsed.error);
  expect(parsed.board).toStrictEqual(moved);
});

it('reserves only bare S for editable canvas lasso selection', () => {
  const ctx = { editable: true, isEditingText: false, overlayKind: 'none' as const };
  expect(isEditOnlyTool('lasso')).toBe(true);
  for (const key of ['s', 'S']) {
    expect(resolveCanvasShortcut({ key }, ctx)).toEqual({
      kind: 'action', action: { type: 'TOGGLE_TOOL', tool: 'lasso', editable: true },
    });
    for (const extra of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true },
      { isComposing: true }, { keyCode: 229 }]) {
      expect(resolveCanvasShortcut({ key, ...extra }, ctx)).toBeNull();
    }
    expect(resolveCanvasShortcut({ key }, { ...ctx, editable: false })).toBeNull();
    expect(resolveCanvasShortcut({ key }, { ...ctx, isEditingText: true })).toBeNull();
  }
});
