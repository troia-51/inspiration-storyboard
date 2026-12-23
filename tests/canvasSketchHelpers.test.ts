// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  MAX_STROKE_POINTS,
  applyBatchDeltaToNodeBoxes,
  applyDragPreviewToNodeBoxes,
  boardContentHeight,
  buildBaseNodeBoxes,
  computeNodeSignatures,
  downsampleStrokePoints,
  getMeasuredHeight,
  isCanvasSketchTool,
  isInteractiveSpaceTarget,
  isShapeTool,
  sameStrokeContent,
} from '../src/core/canvasSketchHelpers';
import type { AINoteCard, CanvasItem, RedlineStroke } from '../src/core/types';
import type { ToolMode } from '../src/core/workspaceOverlay';

describe('canvas sketch helpers', () => {
  it('reserves top and bottom padding but keeps at least 80px of content', () => {
    expect(boardContentHeight(900)).toBe(724);
    expect(boardContentHeight(200)).toBe(80);
  });

  it('includes pen and eraser only in the wider set of sketch tools', () => {
    const tools: ToolMode[] = ['select', 'pan', 'lasso', 'pen', 'ellipse', 'rect', 'arrow', 'erase', 'text', 'connect'];
    expect(tools.filter(isShapeTool)).toEqual(['ellipse', 'rect', 'arrow']);
    expect(tools.filter(isCanvasSketchTool)).toEqual(['pen', 'ellipse', 'rect', 'arrow', 'erase']);
  });

  it('matches legacy freehand strokes by value, ignoring labels but detecting changed ink', () => {
    const stroke: RedlineStroke = { id: 's', points: [[1, 2], [3, 4]], color: 'red', width: 2, seed: 7 };
    expect(sameStrokeContent(stroke, { ...structuredClone(stroke), kind: 'freehand', label: 'new' })).toBe(true);
    const edits: Partial<RedlineStroke>[] = [
      { id: 't' }, { kind: 'arrow' }, { color: 'blue' }, { width: 3 }, { seed: 8 },
      { points: [[1, 2]] }, { points: [[1, 2], [3, 5]] }, { points: [[0, 2], [3, 4]] },
    ];
    for (const edit of edits) expect(sameStrokeContent(stroke, { ...stroke, ...edit })).toBe(false);
  });

  it('uses only own height entries, including zero and IDs shared with Object.prototype', () => {
    for (const id of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(getMeasuredHeight({}, id, 220)).toBe(220);
      expect(getMeasuredHeight({ [id]: 0 }, id, 220)).toBe(0);
    }
  });

  it('builds prototype-free node boxes in paint order with per-kind height defaults', () => {
    const item: CanvasItem = {
      id: '__proto__', x: 1, y: 2, width: 300, sourceKind: 'other', title: 'Desk',
      createdAt: '', tags: [], verdict: 'none',
    };
    const ai: AINoteCard = {
      id: 'constructor', x: 3, y: 4, width: 260,
      breakdown: { sourceKind: 'other', keyTakeaway: 'fast', tradeoff: 'cost', whenToUse: 'now' },
    };
    const note = { id: '2', x: 5, y: 6, width: 220, text: 'keep' };
    const board = { items: [item, { ...item, id: '10' }], aiNotes: [ai], judgmentNotes: [note] };
    const { nodeBoxes, paintOrder } = buildBaseNodeBoxes(board, { '10': 0 });
    expect(Object.getPrototypeOf(nodeBoxes)).toBeNull();
    expect(paintOrder).toEqual(['__proto__', '10', 'constructor', '2']);
    expect(paintOrder.map(id => nodeBoxes[id])).toEqual([
      { id: '__proto__', kind: 'item', x: 1, y: 2, width: 300, height: 240 },
      { id: '10', kind: 'item', x: 1, y: 2, width: 300, height: 0 },
      { id: 'constructor', kind: 'ai', x: 3, y: 4, width: 260, height: 180 },
      { id: '2', kind: 'judgment', x: 5, y: 6, width: 220, height: 140 },
    ]);
    const measured = buildBaseNodeBoxes(board, { ['__proto__']: 321, constructor: 222, '2': 123 });
    expect(paintOrder.map(id => measured.nodeBoxes[id].height)).toEqual([321, 240, 222, 123]);
  });

  it('reuses the base boxes when idle or moving only free text', () => {
    const { nodeBoxes } = buildBaseNodeBoxes({ items: [], aiNotes: [], judgmentNotes: [] }, {});
    expect(applyBatchDeltaToNodeBoxes(nodeBoxes, null)).toBe(nodeBoxes);
    expect(applyBatchDeltaToNodeBoxes(nodeBoxes, { nodeIds: new Set(), dx: 3, dy: 4 })).toBe(nodeBoxes);
  });

  it('projects only the dragged box on its own board and leaves measured geometry untouched', () => {
    const note = { id: '__proto__', x: 12, y: -3, width: 220, text: 'keep' };
    const { nodeBoxes } = buildBaseNodeBoxes({
      items: [], aiNotes: [], judgmentNotes: [note, { ...note, id: 'still' }],
    }, { [note.id]: 155 });
    const preview = { boardId: 'one', nodeId: note.id, x: 90, y: 42 };
    const frame = applyDragPreviewToNodeBoxes(nodeBoxes, 'one', preview);
    expect(Object.getPrototypeOf(frame)).toBeNull();
    expect(frame[note.id]).toEqual({ ...nodeBoxes[note.id], x: 90, y: 42, height: 155 });
    expect(nodeBoxes[note.id]).toMatchObject({ x: 12, y: -3 });
    expect(frame.still).toBe(nodeBoxes.still);
    expect(applyDragPreviewToNodeBoxes(nodeBoxes, 'two', preview)).toBe(nodeBoxes);
    expect(applyDragPreviewToNodeBoxes(nodeBoxes, 'one', null)).toBe(nodeBoxes);
    expect(applyDragPreviewToNodeBoxes(nodeBoxes, 'one', { ...preview, nodeId: 'gone' })).toBe(nodeBoxes);
    expect(applyDragPreviewToNodeBoxes(nodeBoxes, 'one', { ...preview, x: NaN })).toBe(nodeBoxes);
    expect(applyDragPreviewToNodeBoxes(frame, 'one', preview)).toBe(frame);
  });

  it('rounds only the translated boxes, ignoring missing IDs and preserving the original geometry', () => {
    const note = { id: '__proto__', x: 1.12, y: -3.45, width: 220, text: 'keep' };
    const { nodeBoxes } = buildBaseNodeBoxes({
      items: [], aiNotes: [], judgmentNotes: [note, { ...note, id: 'still' }],
    }, {});
    const moved = applyBatchDeltaToNodeBoxes(nodeBoxes, {
      nodeIds: new Set(['__proto__', 'missing']), dx: 2.24, dy: -1.22,
    });
    expect(Object.getPrototypeOf(moved)).toBeNull();
    expect(moved['__proto__']).toEqual({ id: '__proto__', kind: 'judgment', x: 3.4, y: -4.7, width: 220, height: 140 });
    expect(nodeBoxes['__proto__']).toMatchObject({ x: 1.12, y: -3.45 });
    expect(moved.still).toBe(nodeBoxes.still);
    expect(Object.hasOwn(moved, 'missing')).toBe(false);
  });

  it('keeps short strokes intact and preserves ordered endpoints above the cap', () => {
    const points = Array.from({ length: MAX_STROKE_POINTS + 1 }, (_, i): [number, number] => [i, 2 * i]);
    for (const size of [0, 1, 2, MAX_STROKE_POINTS]) {
      const short = points.slice(0, size);
      expect(downsampleStrokePoints(short)).toBe(short);
    }
    const sampled = downsampleStrokePoints(points);
    expect(sampled).toHaveLength(1990);
    expect(sampled[0]).toEqual([0, 0]);
    expect(sampled.at(-1)).toEqual([1990, 3980]);
    expect(sampled.every(([x], i) => i === 0 || x > sampled[i - 1][0])).toBe(true);
  });

  it('leaves Space to controls, editable fields and toolbar descendants', () => {
    const root = document.createElement('div');
    root.innerHTML = '<input><summary></summary><hose-knob></hose-knob><span role="switch"></span>' +
      '<button><i></i></button><div class="sb-toolbar"><span></span></div>';
    for (const el of root.querySelectorAll('*')) expect(isInteractiveSpaceTarget(el)).toBe(true);
    expect(isInteractiveSpaceTarget(root)).toBe(false);
    expect(isInteractiveSpaceTarget(null)).toBe(false);
    root.contentEditable = 'true';
    expect(isInteractiveSpaceTarget(root)).toBe(true);
  });

  it('keys heights by visible content and width, independent of position and hidden tags', () => {
    const box = { x: 0, y: 0, width: 240 };
    const item: CanvasItem = {
      ...box, id: 'i', sourceKind: 'other', title: 'Desk', createdAt: '', verdict: 'none',
      vaultLink: { path: 'a.md' }, tags: ['a', 'b', 'c', 'd'],
    };
    const ai: AINoteCard = {
      ...box, id: 'a', breakdown: { sourceKind: 'other', keyTakeaway: 'fast', tradeoff: 'cost', whenToUse: 'now' },
    };
    const note = { ...box, id: 'j', text: 'keep' };
    const board = { items: [item], aiNotes: [ai], judgmentNotes: [note] };
    const before = computeNodeSignatures(board);
    expect(new Set(before.keys())).toEqual(new Set(['i', 'a', 'j']));
    item.x += 10;
    item.tags[3] = 'hidden';
    expect(computeNodeSignatures(board)).toEqual(before);
    item.tags[2] = 'visible';
    ai.breakdown = { sourceKind: 'other', keyTakeaway: 'slow', tradeoff: 'cost', whenToUse: 'now' };
    note.text = 'drop';
    const after = computeNodeSignatures(board);
    for (const id of before.keys()) expect(after.get(id)).not.toBe(before.get(id));
    ai.width++;
    expect(computeNodeSignatures(board).get('a')).not.toBe(after.get('a'));
  });
});
