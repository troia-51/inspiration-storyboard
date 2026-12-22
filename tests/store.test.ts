import { describe, expect, it } from 'vitest';
import {
  addAINote, addConnection, addJudgmentNote, addStroke, clearStrokes, createBoard, deleteConnection, deleteNode, deleteStroke,
  filterItemsForStream, moveNode, promoteInboxItemToBoard, renameBoard, setBoardPublished,
  setItemRating, setItemVerdict, undoLastStroke, updateAINote, updateConnectionLabel, updateItem, updateJudgmentNote,
} from '../src/core/store';
import type { AIBreakdown, BoardDocument, CanvasItem, InboxItem, RedlineStroke, StarRating } from '../src/core/types';
import { isCanvasItem, isStarRating, isValidBoardSlug, normalizeAssetPath, validateBoardDocument } from '../src/core/types';

const date = '2026-12-13T00:00:00.000Z';
const source: InboxItem = {
  id: 'post', sourceKind: 'x', title: 'Early Feedback', url: 'https://x.com/lauren/status/42',
  thumbnailAsset: '/content/assets/demo.webp', createdAt: date, tags: ['Iteration'], notes: 'Try this Friday',
  xData: {
    tweetId: '42', authorName: 'Lauren', handle: 'poteto', text: 'I want something tangible',
    createdAt: date, avatarAsset: '/content/assets/avatar.png', mediaAssets: ['/content/assets/demo.webp'],
    metrics: { replies: 4, reposts: 2, likes: 19, views: 400 },
    article: { title: 'Prototyping', previewText: 'Core flows' },
  },
};
const analysis: AIBreakdown = {
  sourceKind: 'x', problem: 'Unclear goals', tradeoff: 'Rework', agentPattern: 'Single thread',
  boundary: 'Cheap to discard', openQuestion: 'How much time?',
};
const card: CanvasItem = { ...source, x: 10, y: 20, width: 380, verdict: 'keep' };

function example(): BoardDocument {
  return {
    id: 'one', slug: 'first-board', title: 'Team', description: '', updatedAt: date, published: true,
    items: [structuredClone(card), {
      id: 'pin', sourceKind: 'pinterest', x: 0, y: 50, width: 230, title: 'Typesetting',
      tags: ['Style'], verdict: 'reject', createdAt: date,
    }],
    aiNotes: [{ id: 'ai', x: 0, y: 0, width: 320, sourceItemId: 'post', breakdown: { ...analysis } }],
    judgmentNotes: [{ id: 'note', x: 11, y: 12, width: 200, text: 'Try the checkout first' }],
    connections: [
      { id: 'c1', fromId: 'post', toId: 'ai', label: 'why' },
      { id: 'c2', fromId: 'note', toId: 'post' },
      { id: 'c3', fromId: 'pin', toId: 'note' },
    ],
  };
}

describe('document guards', () => {
  it('accepts readable slugs and a well connected board', () => {
    expect(isValidBoardSlug('spec-debate-2026')).toBe(true);
    expect(validateBoardDocument(example())).toBe(true);
    for (const bad of ['A', 'a--b', '', '../x', '-a', 'a-', 'a/b', 'a%2fb', null]) {
      expect(isValidBoardSlug(bad)).toBe(false);
    }
  });

  it('canonicalizes only local image filenames', () => {
    for (const path of ['cat-2.jpg', 'content/assets/cat-2.jpg', '/content/assets/cat-2.jpg']) {
      expect(normalizeAssetPath(path)).toBe('/content/assets/cat-2.jpg');
    }
    for (const bad of ['../a.png', 'C:\\a.png', '/a.png', '/Users/me/a.png', 'a/b.jpg', '/content/assets//a.png',
      '/content/assets/%2e%2e%2Fcat.png', 'a..jpg', '.hidden.jpg', 'a.png?a', 'a.png#b', 'a.png\0.jpg',
      'file:///cat.png', 'https://x.com/i.png', '//cat.png', 'a.html', 'a.svg', {}, null]) {
      expect(normalizeAssetPath(bad)).toBeNull();
    }
  });

  it('rejects bad nested payloads and broken graph invariants without throwing', () => {
    const board = example();
    const note = board.aiNotes[0];
    const edge = board.connections[0];
    for (const patch of [
      { slug: '../secret' }, { published: 'true' }, { items: [null] }, { items: {} },
      ...[{ width: 0 }, { x: Infinity }, { verdict: 'maybe' }, { url: 'javascript:alert(1)' },
        { thumbnailAsset: '../hidden.gif' }, { tags: [4] }, { xData: { ...source.xData, metrics: {} } }]
        .map(fields => ({ items: [{ ...card, ...fields }, board.items[1]] })),
      { aiNotes: [{ ...note, breakdown: { sourceKind: 'x', problem: 'partial' } }] },
      { aiNotes: [{ ...note, commentary: 123 }] },
      { aiNotes: [{ ...note, commentary: null }] },
      { aiNotes: [{ ...note, commentary: 'My read', breakdown: undefined }] },
      { aiNotes: [{ ...note, sourceItemId: 'missing' }] },
      { judgmentNotes: [{ ...board.judgmentNotes[0], id: 'post' }] },
      { connections: [{ ...edge, fromId: 'missing' }] },
      { connections: [{ ...edge, toId: 'post' }] },
      { connections: [edge, { ...edge, id: 'duplicate' }] },
    ]) expect(validateBoardDocument({ ...board, ...patch })).toBe(false);
    expect(validateBoardDocument(null)).toBe(false);
  });
});

describe('card star ratings', () => {
  it.each([0, 1, 2, 3, 4, 5] as const)('persists %i stars independently of the verdict', rating => {
    const board = example();
    const next = setItemRating(board, 'post', rating);
    expect(isStarRating(rating)).toBe(true);
    expect(isCanvasItem(next.items[0])).toBe(true);
    expect(next.items[0]).toEqual({ ...card, rating });
    expect(next.items[1]).toBe(board.items[1]);
    expect(board).toEqual(example());
    expect(setItemRating(next, 'post', rating)).toBe(next);

    const edited = setItemVerdict(next, 'post', 'reject');
    const restored = JSON.parse(JSON.stringify(edited));
    expect(validateBoardDocument(restored)).toBe(true);
    expect(restored.items[0]).toMatchObject({ rating, verdict: 'reject' });
  });

  it('allows unrated cards and keeps the board unchanged for missing cards or undefined edits', () => {
    const board = example();
    expect(isCanvasItem(card)).toBe(true);
    expect(isCanvasItem({ ...card, rating: undefined })).toBe(true);
    expect(isStarRating(undefined)).toBe(false);
    expect(setItemRating(board, 'missing', 4)).toBe(board);
    const rated = setItemRating(board, 'pin', 5);
    expect(setItemRating(rated, 'pin', undefined as unknown as StarRating)).toBe(rated);
    expect(setItemRating(rated, 'pin', 0).items[1].rating).toBe(0);
    expect(rated.items[1].rating).toBe(5);
  });

  it.each([-1, 6, 3.5, NaN, Infinity, -Infinity, '4', null, true, {}])('rejects invalid rating %o', rating => {
    const board = example();
    const invalid = { ...card, rating };
    expect(isStarRating(rating)).toBe(false);
    expect(isCanvasItem(invalid)).toBe(false);
    expect(validateBoardDocument({ ...board, items: [invalid, board.items[1]] })).toBe(false);
    expect(setItemRating(board, 'post', rating as StarRating)).toBe(board);
    expect(updateItem(board, 'post', { rating: rating as StarRating, title: 'Invalid edit' })).toBe(board);
    expect(board).toEqual(example());
  });
});

describe('freehand redlines', () => {
  const stroke: RedlineStroke = { id: 'circle', points: [[-1.5, 0], [9, 2.5]], color: '#d43529', width: 3 };

  it('accepts legacy boards, empty lists and the point and width limits', () => {
    const board = example();
    expect(validateBoardDocument(board)).toBe(true);
    expect(validateBoardDocument({ ...board, strokes: [] })).toBe(true);
    const points: RedlineStroke['points'] = Array.from({ length: 2000 }, (_, i) => [i, -i]);
    const next = addStroke(board, { points, width: 40 });
    expect(next.strokes).toEqual([{ id: expect.stringMatching(/^stroke-[\w-]+$/), points, width: 40 }]);
    expect(validateBoardDocument(next)).toBe(true);
    for (const strokes of [null, {}, 'red', [null], [stroke, stroke]]) {
      expect(validateBoardDocument({ ...board, strokes })).toBe(false);
    }
  });

  it('validates the same IDs, tuples, widths and colors on read and on edit', () => {
    const board = example();
    const invalidEdits: Partial<RedlineStroke>[] = [
      { id: '' }, { id: '../bad' }, { id: 'x'.repeat(129) }, { id: 'post' }, { id: 'ai' }, { id: 'c1' },
      { points: [] }, { points: [[1, 2]] }, { points: [[1, 2], [0, NaN]] },
      { points: [[Infinity, 1], [0, 2]] }, { points: new Array(2) }, { points: Array(2001).fill([0, 0]) },
      { width: NaN }, { width: 0 }, { width: -1 }, { width: 40.1 }, { width: Infinity },
      ...['', '  ', 'notacolor', '#abcd0', '#ffe1223', '#ghj', 'red;', 'url(#local)', 'rgb(12, x, 0)',
        'rgb(1, 2)', 'hsl(bad)', 'rgb(0 0 0 / 1 / 2)', 'rgb(0, 1, 10%)', 'hwb(1, 2%, 3%)',
        'red; background:url(remote)'].map(color => ({ color })),
    ];
    for (const patch of invalidEdits) {
      const invalid = { ...stroke, ...patch };
      expect(validateBoardDocument({ ...board, strokes: [invalid] })).toBe(false);
      expect(addStroke(board, invalid)).toBe(board);
    }
    for (const patch of [
      { id: null }, { id: undefined }, { width: '4' }, { color: 1 }, { points: null }, { points: {} },
      ...[null, [], [1], [1, 2, 3], ['1', 2], { x: 1, y: 2 }].map(point => ({ points: [[0, 0], point] })),
    ]) {
      expect(validateBoardDocument({ ...board, strokes: [{ ...stroke, ...patch }] })).toBe(false);
    }
  });

  it.each(['#AbC', '#D42a', '#ffee0099', 'crimson', 'Rebeccapurple', 'rgb(230, 0, 2)',
    'rgba(0, 0, 0, 0.25)', 'rgb(245 20 18 / 80%)', 'hsl(12deg, 90%, 45%)', 'hwb(10 5% 15%)',
    'oklch(60% 0.2 24 / 0.8)', 'lab(50% 40 30)'])('accepts %s', color => {
    const next = addStroke(example(), { ...stroke, color, width: 0.5 });
    expect(next.strokes?.[0].color).toBe(color);
    expect(validateBoardDocument(next)).toBe(true);
  });

  it('keeps IDs unique when adding nodes and edges after a stroke', () => {
    const board = addStroke(example(), { ...stroke, id: 'edge-1' });
    const source = { ...card, id: 'edge-1' };
    expect(promoteInboxItemToBoard([source], board, source.id, source).board).toBe(board);
    expect(addAINote(board, { ...board.aiNotes[0], id: source.id })).toBe(board);
    expect(addJudgmentNote(board, { ...board.judgmentNotes[0], id: source.id })).toBe(board);
    expect(deleteNode(board, source.id)).toBe(board);
    const linked = addConnection(board, 'ai', 'pin');
    expect(linked.connections.at(-1)?.id).toMatch(/^edge-[\w-]+$/);
    expect(linked.connections.at(-1)?.id).not.toBe(source.id);
    const withNode = addJudgmentNote(linked, { id: 'stroke-1', x: 4, y: 5, text: 'Reserved' });
    const next = addStroke(withNode, { points: stroke.points });
    expect(next.strokes?.at(-1)?.id).toMatch(/^stroke-[\w-]+$/);
    expect(next.strokes?.at(-1)?.id).not.toBe('stroke-1');
    expect(validateBoardDocument(next)).toBe(true);
  });

  it('copies live drawing points, allocates distinct IDs and keeps strokes out of the graph', () => {
    const board = example();
    const drawing = structuredClone(stroke);
    const first = addStroke(board, drawing);
    drawing.points[0][0] = 777;
    drawing.points.push([1, 2]);
    expect(first.strokes).toEqual([stroke]);
    expect(first.items).toBe(board.items);
    expect(addStroke(first, stroke)).toBe(first);
    expect(addConnection(first, 'post', stroke.id)).toBe(first);
    const second = addStroke(first, { points: stroke.points });
    const third = addStroke(second, { points: stroke.points });
    const secondId = second.strokes![1].id;
    expect(secondId).toMatch(/^stroke-[\w-]+$/);
    expect(third.strokes?.map(s => s.id)).toEqual(['circle', secondId, expect.stringMatching(/^stroke-[\w-]+$/)]);
    expect(third.strokes![2].id).not.toBe(secondId);
    expect(first.strokes).toEqual([stroke]);
    expect(validateBoardDocument(third)).toBe(true);
    expect(board).toEqual(example());
  });

  it('deletes only the requested stroke and preserves identity on every no-op', () => {
    const board = example();
    const first = addStroke(board, stroke);
    const second = addStroke(first, { points: stroke.points });
    expect(deleteStroke(second, second.strokes![1].id)).toEqual(first);
    expect(deleteStroke(first, 'circle').strokes).toEqual([]);
    const cleared = clearStrokes(second);
    expect(cleared).toEqual({ ...board, strokes: [] });
    expect(second.strokes).toHaveLength(2);
    for (const unchanged of [board, cleared]) expect(clearStrokes(unchanged)).toBe(unchanged);
    for (const unchanged of [board, cleared, second]) expect(deleteStroke(unchanged, 'missing')).toBe(unchanged);
  });

  it('undoes strokes in reverse drawing order without changing earlier boards or the graph', () => {
    const board = example();
    const first = addStroke(board, stroke);
    const second = addStroke(first, { id: 'arrow', points: [[1, 2], [3, 4]] });
    const third = addStroke(second, { id: 'box', points: [[4, 5], [6, 7]] });
    const undone = undoLastStroke(third);
    expect(undone).toEqual(second);
    expect(undone.strokes).not.toBe(third.strokes);
    expect(undone.strokes?.[1]).toBe(third.strokes?.[1]);
    expect(undone.items).toBe(board.items);
    expect(undone.connections).toBe(board.connections);
    expect(undoLastStroke(undone)).toEqual(first);
    expect(undoLastStroke(first)).toEqual({ ...board, strokes: [] });
    expect(third.strokes?.map(s => s.id)).toEqual(['circle', 'arrow', 'box']);
    expect(validateBoardDocument(undone)).toBe(true);
  });

  it('preserves board identity when undo has no stroke to remove', () => {
    const legacy = example();
    const empty = { ...legacy, strokes: [] };
    expect(undoLastStroke(legacy)).toBe(legacy);
    expect(legacy).not.toHaveProperty('strokes');
    expect(undoLastStroke(empty)).toBe(empty);
  });
});

describe('immutable board editing', () => {
  it('rejects blank titles on creation and leaves the board intact on a blank rename', () => {
    const board = example();
    for (const title of ['', ' \t\n ']) {
      expect(() => createBoard({ slug: 'blank', title, updatedAt: date })).toThrow(/title/i);
      expect(renameBoard(board, title)).toBe(board);
    }
  });

  it('clears an empty URL without dropping a URL on unrelated edits', () => {
    const board = example();
    const patch = Object.freeze({ url: '' });
    const next = updateItem(board, 'post', patch);
    expect(next.items[0].url).toBeUndefined();
    expect(validateBoardDocument(next)).toBe(true);
    expect(updateItem(board, 'post', { x: 0, y: -1, width: 1 }).items[0].url).toBe(source.url);
    expect(board).toEqual(example());
  });

  it.each([
    { x: NaN }, { y: -Infinity }, { width: 0 }, { width: -1 }, { width: Infinity },
    { verdict: 'maybe' as CanvasItem['verdict'] }, { verdict: undefined },
  ])('rejects the entire invalid item edit %o', patch => {
    const board = example();
    expect(updateItem(board, 'post', { notes: 'do not save', ...patch })).toBe(board);
  });

  it('preserves the board reference when a node or connection is already absent', () => {
    const board = example();
    expect(deleteNode(board, 'missing')).toBe(board);
    expect(deleteConnection(board, 'missing')).toBe(board);
  });

  it('starts private and changes title and visibility independently', () => {
    const empty = createBoard({ slug: 'ideas', title: 'Ideas', updatedAt: date });
    const next = setBoardPublished(renameBoard(empty, 'Design'), true);
    expect(empty).toMatchObject({ title: 'Ideas', published: false, items: [] });
    expect(next).toMatchObject({ title: 'Design', published: true, slug: 'ideas' });
    expect(validateBoardDocument(next)).toBe(true);
  });

  it.each([['items', 'post'], ['aiNotes', 'ai'], ['judgmentNotes', 'note']] as const)(
    'moves just the requested node in %s', (key, id) => {
      const board = example();
      const next = moveNode(board, id, -17.5, 23);
      expect(next[key][0]).toEqual({ ...board[key][0], x: -17.5, y: 23 });
      expect(next.connections).toBe(board.connections);
      expect(next.items[1]).toBe(board.items[1]);
      expect(moveNode(board, 'absent', 0, 0)).toBe(board);
      expect(moveNode(board, id, NaN, 0)).toBe(board);
      expect(board).toEqual(example());
    });

  it('patches evidence, verdicts, AI cards and judgments without mutating the input', () => {
    const board = example();
    let next = updateItem(setItemVerdict(board, 'post', 'reject'), 'post', { title: 'Try tonight' });
    next = addJudgmentNote(next, { x: 9, y: 4, text: 'Maybe' });
    next = updateJudgmentNote(next, next.judgmentNotes[1].id, 'Keep this');
    next = addAINote(next, { id: 'new', x: 30, y: 1, title: 'Takeaway', breakdown: analysis });
    next = updateAINote(next, 'new', { title: 'New insight', breakdown: { ...analysis, problem: 'Scope' } });
    expect(next.items[0]).toEqual({ ...card, verdict: 'reject', title: 'Try tonight' });
    expect(next.judgmentNotes[1]).toMatchObject({ text: 'Keep this', x: 9, y: 4 });
    expect(next.aiNotes[1]).toMatchObject({ title: 'New insight', breakdown: { ...analysis, problem: 'Scope' } });
    expect(addJudgmentNote(next, { id: 'ai', x: 1, y: 2, text: 'duplicate' })).toBe(next);
    expect(validateBoardDocument(next)).toBe(true);
    expect(board).toEqual(example());
  });

  it('allows reverse edges, edits labels and rejects loops, duplicates and missing endpoints', () => {
    const board = example();
    for (const [from, to] of [['ai', 'ai'], ['post', 'ai'], ['missing', 'note'], ['note', 'bad']]) {
      expect(addConnection(board, from, to, 'new label')).toBe(board);
    }
    const next = addConnection(board, 'ai', 'post', 'cf.', 'dashed');
    const edge = next.connections[3];
    expect(edge).toMatchObject({ fromId: 'ai', toId: 'post', label: 'cf.', style: 'dashed' });
    const edited = updateConnectionLabel(next, edge.id, 'where');
    expect(edited.connections[3].label).toBe('where');
    expect(deleteConnection(edited, edge.id)).toEqual(board);
    expect(edge.label).toBe('cf.');
    expect(board).toEqual(example());
  });

  it.each([['post', ['c3']], ['ai', ['c2', 'c3']], ['note', ['c1']]] as const)(
    'removes %s and all inbound and outbound references', (id, remaining) => {
      const board = example();
      const next = deleteNode(board, id);
      expect([...next.items, ...next.aiNotes, ...next.judgmentNotes].map(node => node.id)).not.toContain(id);
      expect(next.connections.map(edge => edge.id)).toEqual(remaining);
      expect(validateBoardDocument(next)).toBe(true);
      expect(board).toEqual(example());
    });

  it('promotes one inbox entry exactly once, preserving every evidence field', () => {
    const inbox = [source, { ...source, id: 'later' }];
    const board = createBoard({ slug: 'debate', title: 'Debate', updatedAt: date });
    const pos = { x: 19, y: -2 };
    const result = promoteInboxItemToBoard(inbox, board, 'post', pos);
    expect(result.inbox).toEqual([inbox[1]]);
    expect(result.board.items).toEqual([{ ...source, ...pos, width: 380, verdict: 'none' }]);
    expect(promoteInboxItemToBoard(inbox, result.board, 'post', pos)).toEqual({ inbox, board: result.board });
    expect(promoteInboxItemToBoard(inbox, board, 'missing', pos)).toEqual({ inbox, board });
    expect(inbox).toHaveLength(2);
    expect(board.items).toHaveLength(0);
  });
});

describe('mobile stream', () => {
  const boards = [example(), { ...example(), id: 'two', slug: 'second' }];
  it('matches commentary on a source and on directly connected items while retaining breakdown search', () => {
    const board = example();
    const commentary = 'My read: Try a dry run.\n\nQuestions:\n1. Who owns the rollback?';
    const next = updateAINote(board, 'ai', { commentary });
    expect(next.aiNotes[0]).toEqual({ ...board.aiNotes[0], commentary });
    expect(validateBoardDocument(next)).toBe(true);
    const linked = addConnection(next, 'ai', 'pin');
    expect(filterItemsForStream([linked], { query: ' ROLLBACK ' }).map(r => r.item.id)).toEqual(['post', 'pin']);
    expect(filterItemsForStream([linked], { query: 'dry run', verdict: 'reject' }).map(r => r.item.id)).toEqual(['pin']);
    const unlinked = { ...next, connections: [] };
    for (const query of ['rollback', 'rework']) {
      expect(filterItemsForStream([unlinked], { query }).map(r => r.item.id)).toEqual(['post']);
    }
    expect(filterItemsForStream([board], { query: 'rollback' })).toEqual([]);
  });

  it('does not match AI source discriminators as note text', () => {
    const cases: [string, AIBreakdown][] = [
      ['her', { sourceKind: 'other', keyTakeaway: 'a', tradeoff: 'b', whenToUse: 'c' }],
      ['x', analysis],
      ['pin', { sourceKind: 'pinterest', layout: 'a', palette: 'b', typography: 'c', whyItWorks: 'd' }],
    ];
    const board = example();
    // The normal fixture legitimately matches "pin" in "Prototyping".
    expect(filterItemsForStream([board], { query: 'pin' }).map(row => row.item.id)).toEqual(['post']);
    board.items[0].xData = undefined;
    for (const [query, breakdown] of cases) {
      board.aiNotes[0].breakdown = breakdown;
      expect(filterItemsForStream([board], { query }).map(row => row.item.id), query).toEqual([]);
    }
  });

  it.each(['AcME', 'engine', 'RUST', 'compiler'])('matches GitHub metadata for %s even without tags', query => {
    const board = example();
    board.items[1] = {
      ...board.items[1], sourceKind: 'github', title: 'Library', tags: [],
      githubData: { owner: 'acme', repo: 'engine', language: 'Rust', topics: ['wasm', 'compiler'], description: '', stars: 1 },
    };
    expect(filterItemsForStream([board], { query }).map(row => row.item.title)).toEqual(['Library']);
  });

  it('intersects board, kind and verdict while keeping board context and order', () => {
    const rows = filterItemsForStream(boards, { boardId: 'two', sourceKind: 'pinterest', verdict: 'reject' });
    expect(rows).toEqual([{ board: boards[1], item: boards[1].items[1] }]);
    expect(filterItemsForStream(boards, { sourceKind: 'x', verdict: 'reject' })).toEqual([]);
    expect(filterItemsForStream(boards, { verdict: 'all', query: '   ' })).toHaveLength(4);
  });
  it.each(['EARLY', ' Tangible ', '@PoTeTo', 'ITERATION', 'Friday', 'flows', 'ReWork', 'THREAD', 'much time'])(
    'matches %s in evidence or linked notes', query => {
      expect(filterItemsForStream(boards, { query, boardId: 'one' }).map(row => row.item.id)).toEqual(['post']);
    });
  it('matches a directly connected judgment in either direction, without following unrelated chains', () => {
    expect(filterItemsForStream([boards[0]], { query: 'CHECKOUT' }).map(row => row.item.id)).toEqual(['post', 'pin']);
    const withoutArrows = { ...boards[0], connections: [] };
    expect(filterItemsForStream([withoutArrows], { query: 'checkout' })).toEqual([]);
    expect(filterItemsForStream([withoutArrows], { query: 'discard' })[0].item.id).toBe('post');
  });
});
