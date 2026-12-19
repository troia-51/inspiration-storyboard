import { describe, expect, it } from 'vitest';
import { computeRoutedEdges, getConnectionStraightMidpoint } from '../src/core/edgeRouting.ts';
import {
  buildSketchPath,
  getArrowMidpoint,
  strokeIntersectsEraserSegment,
} from '../src/core/sketchGeometry.ts';
import { updateConnectionBend, updateStroke } from '../src/core/store.ts';
import { parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown.ts';
import { isRedlineStroke, validateBoardDocument, type BoardDocument } from '../src/core/types.ts';

function sampleBoard(): BoardDocument {
  return {
    id: 'board-arrows',
    slug: 'arrows',
    title: 'Arrows',
    description: '',
    published: true,
    updatedAt: '2026-12-20T00:00:00.000Z',
    items: [
      {
        id: 'n1',
        sourceKind: 'other',
        title: 'Start card',
        tags: [],
        createdAt: '2026-12-20T00:00:00.000Z',
        x: 0,
        y: 0,
        width: 240,
        verdict: 'none',
      },
      {
        id: 'n2',
        sourceKind: 'other',
        title: 'End card',
        tags: [],
        createdAt: '2026-12-20T00:00:00.000Z',
        x: 420,
        y: 0,
        width: 240,
        verdict: 'none',
      },
    ],
    aiNotes: [],
    judgmentNotes: [],
    connections: [{ id: 'e1', fromId: 'n1', toId: 'n2', style: 'curved' }],
    strokes: [
      {
        id: 's1',
        kind: 'arrow',
        points: [[100, 300], [400, 300]],
        color: '#26246e',
        width: 2.6,
        seed: 42,
      },
    ],
  };
}

describe('Round 21 · Excalidraw bendable & labeled arrows', () => {
  it('routes a bent connection literally through its dragged midpoint and moves labelX/labelY with it', () => {
    const boxes = {
      n1: { id: 'n1', kind: 'item' as const, x: 0, y: 0, width: 240, height: 140 },
      n2: { id: 'n2', kind: 'item' as const, x: 420, y: 0, width: 240, height: 140 },
    };
    const [smx, smy] = getConnectionStraightMidpoint(boxes.n1, boxes.n2);
    const [routed] = computeRoutedEdges(
      [{ id: 'e1', fromId: 'n1', toId: 'n2', bend: [30, -90], label: 'inspires' }],
      boxes,
    );
    expect(routed.labelX).toBeCloseTo(smx + 30, 1);
    expect(routed.labelY).toBeCloseTo(smy - 90, 1);
    expect(routed.d).toContain('C ');
    expect(routed.arrowHeadD.length).toBeGreaterThan(0);
  });

  it('persists connection bend and arrow stroke midpoint + label through BoardDocument & Markdown round-trip', () => {
    let board = sampleBoard();
    board = updateConnectionBend(board, 'e1', [45, -80]);
    board = updateStroke(board, 's1', {
      points: [[100, 300], [250, 210], [400, 300]],
      label: 'key insight',
    });

    expect(validateBoardDocument(board)).toBe(true);
    expect(board.connections[0].bend).toEqual([45, -80]);
    expect(board.strokes?.[0].label).toBe('key insight');
    expect(getArrowMidpoint(board.strokes![0])).toEqual([250, 210]);

    const md = serializeBoardToMarkdown(board);
    const parsed = parseBoardFromMarkdown(md);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.board.connections[0].bend).toEqual([45, -80]);
    expect(parsed.board.strokes?.[0].points).toEqual([[100, 300], [250, 210], [400, 300]]);
    expect(parsed.board.strokes?.[0].label).toBe('key insight');

    // Resetting bend clears the property cleanly
    const reset = updateConnectionBend(parsed.board, 'e1', undefined);
    expect(reset.connections[0].bend).toBeUndefined();
    expect(validateBoardDocument(reset)).toBe(true);
  });

  it('rejects non-finite bend coordinates and oversized stroke labels during validation', () => {
    const badBend = sampleBoard();
    (badBend.connections[0] as { bend?: unknown }).bend = [NaN, 10];
    expect(validateBoardDocument(badBend)).toBe(false);

    expect(
      isRedlineStroke({
        id: 's-long',
        kind: 'arrow',
        points: [[0, 0], [100, 100]],
        label: 'x'.repeat(241),
      }),
    ).toBe(false);
  });

  it('builds curved SVG paths and accurate eraser hit-testing for 3-point bent drawn arrows', () => {
    const curvedArrow = {
      id: 's1',
      kind: 'arrow' as const,
      points: [[0, 0], [150, -120], [300, 0]] as Array<[number, number]>,
      seed: 123,
    };
    const path = buildSketchPath(curvedArrow);
    expect(path).toContain('C ');
    expect(path).toContain('L 300 0');
    // Eraser crossing the bent apex hits the curved arrow, while crossing the empty chord does not
    expect(strokeIntersectsEraserSegment(curvedArrow, [150, -135], [150, -105], 1)).toBe(true);
    expect(strokeIntersectsEraserSegment(curvedArrow, [150, -10], [150, 10], 1)).toBe(false);
  });
});
