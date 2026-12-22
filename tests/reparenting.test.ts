import { describe, expect, it } from 'vitest';
import { computeRoutedEdges, type EdgeNodeBox } from '../src/core/edgeRouting';
import { attachChildToParent, findDropParentTarget, isNodePinned, resolveNodeDragPolicy } from '../src/core/reparenting';
import { createBoard, setNodeVerdict } from '../src/core/store';
import { validateBoardDocument, type BoardDocument } from '../src/core/types';

function box(id: string, x: number, y: number, kind: EdgeNodeBox['kind'] = 'item',
  width = 100, height = 60): EdgeNodeBox {
  return { id, x, y, kind, width, height };
}

function boxes(...nodes: EdgeNodeBox[]) {
  return Object.fromEntries(nodes.map(node => [node.id, node]));
}

function boardWith(...nodes: EdgeNodeBox[]) {
  const updatedAt = '2026-12-18T00:00:00Z';
  const board = createBoard({ slug: 'drops', title: 'Drops', updatedAt });
  for (const { kind, id, x, y, width } of nodes) {
    const node = { id, x, y, width };
    if (kind === 'item') {
      board.items.push({ ...node, sourceKind: 'other', title: id, tags: [], createdAt: updatedAt, verdict: 'none' });
    } else if (kind === 'ai') {
      board.aiNotes.push({ ...node, breakdown: { sourceKind: 'other', keyTakeaway: 'Test', tradeoff: '', whenToUse: '' } });
    } else {
      board.judgmentNotes.push({ ...node, text: 'Keep this text' });
    }
  }
  return board;
}

function measured(board: BoardDocument, original: Record<string, EdgeNodeBox>) {
  return boxes(...[...board.items, ...board.aiNotes, ...board.judgmentNotes].map(({ id, x, y }) =>
    ({ ...original[id], x, y })));
}

function edge(fromId: string, toId: string) {
  return { id: fromId + '-' + toId, fromId, toId };
}

describe('highlight pinning', () => {
  it.each([undefined, 'none', 'reject', 'keep'] as const)('resolves all drag modes for verdict %s', verdict => {
    const node = { verdict };
    expect(isNodePinned(node)).toBe(verdict === 'keep');
    for (const altKey of [false, true]) {
      expect(resolveNodeDragPolicy(node, { editable: false, altKey })).toEqual({ mode: 'locked', reason: 'readonly' });
    }
    expect(resolveNodeDragPolicy(node, { editable: true, altKey: false })).toEqual(
      verdict === 'keep' ? { mode: 'locked', reason: 'pinned' } : { mode: 'drag', allowReparent: true },
    );
    expect(resolveNodeDragPolicy(node, { editable: true, altKey: true })).toEqual({
      mode: 'drag', allowReparent: verdict !== 'keep',
    });
  });
});

describe('findDropParentTarget', () => {
  const drag = box('drag', 0, 0, 'judgment', 100, 100);
  const outside = [500, 500] as const;

  it('prefers a pointer hit, including corners, to a larger overlap on a higher layer', () => {
    const covered = box('covered', 0, 0, 'judgment', 90, 100);
    const tip = box('tip', 95, 95, 'item', 5, 5);
    expect(findDropParentTarget('drag', [95, 95], drag, boxes(drag, covered, tip))).toBe('tip');
    expect(findDropParentTarget('drag', [100, 100], drag, boxes(tip, covered, drag))).toBe('tip');
  });

  it('uses judgment above AI above items, then the last painted box on that layer', () => {
    const front = box('front', 0, 0, 'judgment');
    const ai = box('ai', 0, 0, 'ai');
    const item = box('item', 0, 0);
    const last = box('z', 49, 29, 'ai');
    const hit = (...nodes: EdgeNodeBox[]) => findDropParentTarget('drag', [50, 30], drag, boxes(...nodes));
    expect(hit(front, ai, item)).toBe('front');
    expect(hit(ai, item)).toBe('ai');
    expect(hit(ai, last, item)).toBe('z');
    expect(hit(last, ai, item)).toBe('ai');
  });

  it('ranks positive intersections by the fraction of the dragged area covered', () => {
    const large = box('large', 20, 10, 'item', 200, 200);
    const small = box('small', 20, 20, 'judgment', 60, 60);
    expect(findDropParentTarget('drag', outside, drag, boxes(large, small))).toBe('large');
    const sliver = box('sliver', 99.99, 99.99);
    expect(findDropParentTarget('drag', outside, drag, boxes(sliver))).toBe('sliver');
  });

  it.each([1e200, 1e-200])('ranks overlaps even when the area at scale %s is out of range', size => {
    const moving = box('drag', 0, 0, 'item', size, size);
    const small = { ...moving, id: 'small', width: size / 4 };
    const large = { ...moving, id: 'large', width: size / 2 };
    expect(findDropParentTarget('drag', [-1, -1], moving, boxes(small, large))).toBe('large');
  });

  it('breaks equal overlaps by distance between centers, then ID, regardless of layer or order', () => {
    const far = box('a', 0, 0, 'judgment', 20, 20);
    const near = box('z', 40, 40, 'item', 20, 20);
    expect(findDropParentTarget('drag', outside, drag, boxes(near, far))).toBe('z');
    const opposite = box('b', 80, 80, 'item', 20, 20);
    expect(findDropParentTarget('drag', outside, drag, boxes(opposite, far))).toBe('a');
    expect(findDropParentTarget('drag', outside, drag, boxes(far, opposite))).toBe('a');
  });

  it('excludes the dragged node, mere edge contact and disjoint boxes', () => {
    const candidates = boxes(drag, box('right', 100, 0), box('top', 0, -60), box('away', -300, -300));
    expect(findDropParentTarget('drag', [50, 50], drag, candidates)).toBeNull();
    expect(findDropParentTarget('drag', outside, drag, {})).toBeNull();
  });

  it.each([
    { width: 0 }, { height: 0 }, { width: -1 }, { height: -1 },
    { x: NaN }, { y: -Infinity }, { width: Infinity }, { height: NaN },
  ])('discards invalid geometry %o for either box', patch => {
    const other = box('other', 0, 0);
    expect(findDropParentTarget('drag', [0, 0], drag, boxes({ ...other, ...patch }))).toBeNull();
    expect(findDropParentTarget('drag', [0, 0], { ...drag, ...patch }, boxes(other))).toBeNull();
  });

  it('rejects non-finite pointers even when the boxes overlap', () => {
    const targets = boxes(box('other', 0, 0));
    expect(findDropParentTarget('drag', [NaN, 10], drag, targets)).toBeNull();
    expect(findDropParentTarget('drag', [10, Infinity], drag, targets)).toBeNull();
  });

  it('ignores inherited boxes and accepts an own __proto__ key', () => {
    const proto = box('__proto__', 0, 0);
    const inherited = Object.create(boxes(box('ghost', 0, 0, 'judgment')));
    expect(findDropParentTarget('drag', [10, 10], drag, inherited)).toBeNull();
    expect(findDropParentTarget('drag', [10, 10], drag, boxes(proto))).toBe('__proto__');
    expect(findDropParentTarget('__proto__', [10, 10], proto, boxes(proto))).toBeNull();
  });
});

describe('attachChildToParent', () => {
  const parent = box('parent', 100, 20, 'item', 200, 100);
  const ai = box('ai', -200, 0, 'ai', 120, 70);
  const note = box('note', -400, 0, 'judgment', 80, 100);

  it.each(['item', 'ai', 'judgment'] as const)('places a new child clear of a pinned %s sibling', kind => {
    const sibling = box('fixed', 127.5, 195.25, kind);
    const child = box('new', 450, 0);
    const bounds = boxes(parent, sibling, child);
    const board = setNodeVerdict(boardWith(parent, sibling, child), sibling.id, 'keep');
    board.connections = [edge(parent.id, sibling.id)];

    const result = attachChildToParent(board, parent.id, child.id, bounds);
    const placed = measured(result, bounds);
    expect(placed.fixed).toEqual(sibling);
    expect(placed.new.y).toBe(204);
    expect(placed.new.x - (sibling.x + sibling.width)).toBeGreaterThanOrEqual(28);
  });

  it('lays out only movable children past a pinned child, a peer of the parent and an unrelated pin', () => {
    const fixed = box('fixed', 120, 204, 'item', 80);
    const peer = box('peer', 340, 200, 'judgment', 70);
    const other = box('other', 610, 290, 'ai', 90);
    const root = box('root', 0, -300);
    const nodes = [root, parent, fixed, ai, note, peer, other];
    const bounds = boxes(...nodes);
    let board = boardWith(...nodes);
    for (const node of [parent, fixed, peer, other]) board = setNodeVerdict(board, node.id, 'keep');
    board.connections = [edge('root', 'parent'), edge('root', 'peer'), edge('parent', 'fixed'), edge('parent', 'ai')];

    const placed = measured(attachChildToParent(board, 'parent', 'note', bounds), bounds);
    for (const node of [parent, fixed, peer, other]) expect(placed[node.id]).toEqual(node);
    expect(placed.ai).toMatchObject({ x: 728, y: 204 });
    expect(placed.note).toMatchObject({ x: 892, y: 204 });
    expect(placed.note.x).toBeGreaterThanOrEqual(placed.ai.x + placed.ai.width);
  });

  it.each([13, 14, 250, 277, 278])('respects the 28px buffer even near a pinned obstacle at x=%i', x => {
    // The centered child spans [150, 250]. Touching and near misses still need clearance.
    const obstacle = box('fixed', x, 204, 'item', 109);
    const child = box('new', 800, 0);
    const bounds = boxes(parent, obstacle, child);
    const board = setNodeVerdict(boardWith(parent, obstacle, child), obstacle.id, 'keep');
    const placed = measured(attachChildToParent(board, parent.id, child.id, bounds), bounds);
    expect(placed.fixed).toEqual(obstacle);
    expect(placed.new.x).toBe(x === 13 || x === 278 ? 150 : x + obstacle.width + 28);
  });

  it('clears nested ordinary and pinned obstacles whichever one is wider', () => {
    const wide = box('wide', 100, 204, 'item', 300);
    const narrow = box('narrow', 170, 204, 'item', 70);
    const child = box('new', 800, 0);
    const bounds = boxes(parent, wide, narrow, child);
    for (const [ordinary, pinned] of [[wide, narrow], [narrow, wide]]) {
      const board = setNodeVerdict(boardWith(parent, wide, narrow, child), pinned.id, 'keep');
      const placed = measured(attachChildToParent(board, parent.id, child.id, bounds), bounds);
      expect(placed.wide).toEqual(wide);
      expect(placed.narrow).toEqual(narrow);
      expect(placed.new.y).toBe(204);
      expect(placed.new.x).toBeGreaterThanOrEqual(ordinary.x + ordinary.width);
      expect(placed.new.x - (pinned.x + pinned.width)).toBeGreaterThanOrEqual(28);
    }
  });

  it.each(['item', 'ai', 'judgment'] as const)('connects a pinned %s child without moving any pin', kind => {
    const child = box('new', -123.75, 37.5, kind);
    const bounds = boxes(parent, ai, child);
    let board = boardWith(parent, ai, child);
    for (const id of [parent.id, ai.id, child.id]) board = setNodeVerdict(board, id, 'keep');
    board.connections = [edge(parent.id, ai.id)];

    const result = attachChildToParent(board, parent.id, child.id, bounds);
    expect(result.connections).toEqual([
      edge(parent.id, ai.id), { id: expect.stringMatching(/^edge-[\w-]+$/), fromId: parent.id, toId: child.id, style: 'curved' },
    ]);
    expect(measured(result, bounds)).toEqual(bounds);
    if (kind !== 'item') {
      expect([...result.aiNotes, ...result.judgmentNotes].find(n => n.id === child.id))
        .toMatchObject({ verdict: 'keep', sourceItemId: parent.id });
    }
    expect(attachChildToParent(result, parent.id, child.id, bounds)).toBe(result);
    expect(attachChildToParent(result, child.id, parent.id, bounds)).toBe(result);
  });

  it('keeps a newly linked pin in place while arranging the other children around it', () => {
    const fixed = { ...note, x: 150, y: 204 };
    const board = setNodeVerdict(boardWith(parent, ai, fixed), fixed.id, 'keep');
    board.connections = [edge(parent.id, ai.id)];
    const result = attachChildToParent(board, parent.id, fixed.id, boxes(parent, ai, fixed));
    expect(result.judgmentNotes[0]).toEqual({ ...board.judgmentNotes[0], sourceItemId: parent.id });
    expect(result.aiNotes[0]).toMatchObject({ x: 258, y: 204 });
  });

  it('requires distinct nodes on the board and valid own boxes at both ends', () => {
    const board = boardWith(parent, ai);
    const all = boxes(parent, ai, note);
    expect(attachChildToParent(board, 'ai', 'ai', all)).toBe(board);
    expect(attachChildToParent(board, 'note', 'ai', all)).toBe(board);
    expect(attachChildToParent(board, 'parent', 'note', all)).toBe(board);
    expect(attachChildToParent(board, 'parent', 'ai', boxes(ai))).toBe(board);
    expect(attachChildToParent(board, 'parent', 'ai', boxes(parent))).toBe(board);
    expect(attachChildToParent(board, 'parent', 'ai', boxes(parent, { ...ai, height: 0 }))).toBe(board);
    expect(attachChildToParent(board, 'parent', 'ai', boxes({ ...parent, x: NaN }, ai))).toBe(board);
  });

  it('ignores stale measurements belonging to a different node during preview and drop', () => {
    const board = boardWith(parent, ai);
    const stale = { parent: note, ai };
    expect(findDropParentTarget('ai', [note.x, note.y], ai, stale)).toBeNull();
    expect(findDropParentTarget('ai', [parent.x, parent.y], note, boxes(parent))).toBeNull();
    expect(attachChildToParent(board, 'parent', 'ai', stale)).toBe(board);
  });

  it('never makes a note a source item because of extra fields in the saved data', () => {
    const board = boardWith(parent, ai, note);
    Object.assign(board.aiNotes[0], { sourceKind: 'other' });
    board.judgmentNotes[0].sourceItemId = parent.id;
    expect(validateBoardDocument(board)).toBe(true);
    const next = attachChildToParent(board, ai.id, note.id, boxes(parent, ai, note));
    expect(next.connections).toMatchObject([{ fromId: ai.id, toId: note.id }]);
    expect(next.judgmentNotes[0].sourceItemId).toBe(parent.id);
    expect(validateBoardDocument(next)).toBe(true);
  });

  it('does not commit a partial attachment if the child row cannot be positioned', () => {
    const tall = { ...parent, y: Number.MAX_VALUE, height: Number.MAX_VALUE };
    const board = boardWith(tall, ai);
    expect(attachChildToParent(board, parent.id, ai.id, boxes(tall, ai))).toBe(board);
  });

  it('rejects a direct reverse edge without changing the note or its source', () => {
    const board = boardWith(parent, ai);
    board.connections = [edge('ai', 'parent')];
    const before = structuredClone(board);
    expect(attachChildToParent(board, 'parent', 'ai', boxes(parent, ai))).toBe(board);
    expect(board).toEqual(before);
  });

  it('checks every branch for a path back to the parent, even through unmeasured nodes', () => {
    const board = boardWith(parent, ai, note, box('other', 600, 400));
    board.connections = [
      edge('ai', 'other'), edge('other', 'ai'), edge('ai', 'note'), edge('note', 'parent'),
    ];
    expect(attachChildToParent(board, 'parent', 'ai', boxes(parent, ai))).toBe(board);
    board.connections.pop();
    const result = attachChildToParent(board, 'parent', 'ai', boxes(parent, ai));
    expect(result.connections.at(-1)).toMatchObject({ fromId: 'parent', toId: 'ai', style: 'curved' });
  });

  it('distinguishes prototype names on the board from inherited properties in the boxes', () => {
    const proto = { ...parent, id: '__proto__' };
    const child = { ...ai, id: 'constructor' };
    const board = boardWith(proto, child);
    expect(attachChildToParent(board, proto.id, child.id, boxes(child))).toBe(board);
    expect(attachChildToParent(board, proto.id, child.id, boxes(proto))).toBe(board);
    const bounds = boxes(proto, child);
    const result = attachChildToParent(board, proto.id, child.id, bounds);
    expect(result.aiNotes[0]).toMatchObject({ sourceItemId: '__proto__', x: 140, y: 204 });
    expect(attachChildToParent(result, child.id, proto.id, measured(result, bounds))).toBe(result);
    expect(validateBoardDocument(result)).toBe(true);
  });

  it('centers a single child 84px below the measured parent and rounds the row origin', () => {
    const fractional = { ...parent, x: 100.4, y: 20.5, width: 201 };
    const item = box('item', 200, -20);
    const board = boardWith(fractional, item);
    const result = attachChildToParent(board, 'parent', 'item', boxes(fractional, item));
    expect(result.items[0]).toBe(board.items[0]);
    expect(result.items[1]).toEqual({ ...board.items[1], x: 151, y: 205 });
    expect(result.connections).toEqual([
      { id: expect.stringMatching(/^edge-[\w-]+$/), fromId: 'parent', toId: 'item', style: 'curved' },
    ]);
    expect(validateBoardDocument(result)).toBe(true);
  });

  it('links both note kinds to an item and retains existing edges, text and input geometry', () => {
    const original = box('original', 800, 0);
    const board = boardWith(parent, ai, note, original);
    board.judgmentNotes[0].sourceItemId = 'original';
    board.connections = [edge('original', 'note')];
    const bounds = boxes(parent, ai, note, original);
    const before = structuredClone({ board, bounds });
    const first = attachChildToParent(board, 'parent', 'ai', bounds);
    expect(first.aiNotes[0]).toEqual({ ...board.aiNotes[0], x: 140, y: 204, sourceItemId: 'parent' });
    expect(first.judgmentNotes).toBe(board.judgmentNotes);
    const second = attachChildToParent(first, 'parent', 'note', measured(first, bounds));
    // The 244px row (120 + 44 + 80) is centered at x=200.
    expect(second.aiNotes[0]).toEqual({ ...first.aiNotes[0], x: 78 });
    expect(second.judgmentNotes[0]).toEqual({ ...board.judgmentNotes[0], x: 242, y: 204, sourceItemId: 'parent' });
    expect(second.connections).toMatchObject([
      edge('original', 'note'),
      { fromId: 'parent', toId: 'ai', style: 'curved' },
      { fromId: 'parent', toId: 'note', style: 'curved' },
    ]);
    expect(validateBoardDocument(second)).toBe(true);
    expect({ board, bounds }).toEqual(before);
  });

  it('keeps an existing source item when the new parent is a note', () => {
    const board = boardWith(parent, ai, note);
    board.aiNotes[0].sourceItemId = 'parent';
    const result = attachChildToParent(board, 'note', 'ai', boxes(parent, ai, note));
    expect(result.aiNotes[0]).toMatchObject({ sourceItemId: 'parent', x: -420, y: 184 });
    expect(validateBoardDocument(result)).toBe(true);
  });

  it('retains a labeled edge and keeps a previously positioned child in its slot', () => {
    const board = boardWith(parent, ai, note);
    board.connections = [{ ...edge('parent', 'ai'), id: 'original', label: 'why', style: 'dashed' }];
    const bounds = boxes(parent, ai, note);
    const first = attachChildToParent(board, 'parent', 'ai', bounds);
    expect(first.connections).toBe(board.connections);
    expect(first.aiNotes[0]).toMatchObject({ sourceItemId: 'parent', x: 140, y: 204 });
    const second = attachChildToParent(first, 'parent', 'note', measured(first, bounds));
    const repeated = attachChildToParent(second, 'parent', 'ai', measured(second, bounds));
    expect(repeated.connections).toHaveLength(2);
    expect(repeated.connections[0]).toEqual({ id: 'original', fromId: 'parent', toId: 'ai', label: 'why', style: 'dashed' });
    expect(repeated.aiNotes[0].x).toBe(78);
    expect(repeated).toBe(second);
  });

  it('places a linked child dropped outside the row at the right end without duplicating the edge', () => {
    const board = boardWith(parent, ai, note);
    board.connections = [edge('parent', 'note'), edge('parent', 'ai')];
    const result = attachChildToParent(board, 'parent', 'note', boxes(parent, ai, note));
    expect(result.connections).toBe(board.connections);
    expect(result.aiNotes[0]).toMatchObject({ x: 78, y: 204 });
    expect(result.judgmentNotes[0]).toMatchObject({ x: 242, y: 204 });
  });

  it('sorts measured siblings by x then ID, skips missing boxes and appends a new child on the right', () => {
    const left = box('left', -100, 50);
    const a = box('a', 0, 0, 'item', 80);
    const b = box('b', 0, 40, 'item', 60);
    const board = boardWith(parent, b, a, left, ai, note);
    board.connections = ['b', 'note', 'left', 'a'].map(id => edge('parent', id));
    const result = attachChildToParent(board, 'parent', 'ai', boxes(parent, b, a, left, ai));
    expect(result.items).toMatchObject([
      { id: 'parent', x: 100, y: 20 },
      { id: 'b', x: 222, y: 204 },
      { id: 'a', x: 98, y: 204 },
      { id: 'left', x: -46, y: 204 },
    ]);
    expect(result.aiNotes[0]).toMatchObject({ x: 326, y: 204 });
    expect(result.judgmentNotes[0]).toBe(board.judgmentNotes[0]);
  });

  it('shifts the whole row 28px past successive obstacles, using its tallest child and ignoring edge contact', () => {
    const near = box('near', 250, 299, 'item', 50, 10);
    const next = box('next', 560, 204, 'item', 40);
    const right = box('right', 872, 204);
    const below = box('below', 630, 304);
    const nodes = [parent, ai, note, below, right, next, near];
    const board = boardWith(...nodes);
    board.connections = [edge('parent', 'ai')];
    const result = attachChildToParent(board, 'parent', 'note', boxes(...nodes));
    // [78, 322] hits near, [328, 572] hits next, [628, 872] only touches right and below.
    expect(result.aiNotes[0]).toMatchObject({ x: 628, y: 204 });
    expect(result.judgmentNotes[0]).toMatchObject({ x: 792, y: 204 });
    expect(result.items).toBe(board.items);
  });

  it('counts a sibling only once and treats the gap between children as part of the row', () => {
    const board = boardWith(parent, ai, note);
    board.connections = [edge('parent', 'ai'), { ...edge('parent', 'ai'), id: 'duplicate' }];
    const gap = box('gap', 210, 204, 'item', 12);
    const result = attachChildToParent(board, 'parent', 'note', boxes(parent, ai, note, gap));
    expect(result.aiNotes[0]).toMatchObject({ x: 250, y: 204 });
    expect(result.judgmentNotes[0]).toMatchObject({ x: 414, y: 204 });
  });

  it('routes a single curve first and a shared trunk for two or more attached children', () => {
    const extra = box('extra', 900, -80);
    let board = boardWith(parent, ai, note, extra);
    let bounds = boxes(parent, ai, note, extra);
    for (const [index, child] of [ai, note, extra].entries()) {
      board = attachChildToParent(board, parent.id, child.id, bounds);
      bounds = measured(board, bounds);
      const routes = computeRoutedEdges(board.connections, bounds);
      expect(routes).toHaveLength(index + 1);
      for (const route of routes) expect(route.isSharedTrunk).toBe(index > 0);
    }
  });
});
