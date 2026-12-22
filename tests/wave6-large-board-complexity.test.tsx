// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CanvasTextLayer, type CanvasTextLayerProps } from '../src/components/CanvasTextLayer';
import type { EdgeNodeBox } from '../src/core/edgeRouting';
import { addFreeText } from '../src/core/freeText';
import { findLinkedSourceItem } from '../src/core/noteInspector';
import { attachChildToParent } from '../src/core/reparenting';
import { addConnection, moveNode, reservedCanvasIds, restoreStrokesAt } from '../src/core/store';
import { isRedlineStroke, type BoardDocument, type CanvasItem, type RedlineStroke } from '../src/core/types';
import { restoreDeletion, type RemovedStrokeSlot } from '../src/core/undoHistory';
import { boardBoxes, boardWithIds, generatedBoard, property, Random } from './propertyFixtures';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function edge(fromId: string, toId: string) {
  return { id: `edge-${fromId}-${toId}`, fromId, toId };
}

// Reference for a card with a star of measured children and unrelated obstacles.
function attachOneAtATime(board: BoardDocument, childId: string, boxes: Record<string, EdgeNodeBox>) {
  const parent = board.items[0];
  const rowY = Math.round(parent.y + boxes[parent.id].height + 84);
  const nodes = [...board.items, ...board.aiNotes, ...board.judgmentNotes];
  const pinned = (id: string) => nodes.find(node => node.id === id)?.verdict === 'keep';
  let result = addConnection(board, parent.id, childId, undefined, 'curved');
  for (const key of ['aiNotes', 'judgmentNotes'] as const) {
    if (board[key].some(note => note.id === childId && note.sourceItemId !== parent.id)) {
      result = { ...result, [key]: board[key].map(note =>
        note.id === childId ? { ...note, sourceItemId: parent.id } : note) };
    }
  }
  const row = board.connections.map(e => e.toId).filter(id => id !== childId || boxes[id].y === rowY);
  row.sort((a, b) => boxes[a].x - boxes[b].x || (a < b ? -1 : 1));
  if (!row.includes(childId)) row.push(childId);
  const moving = row.filter(id => !pinned(id));
  if (!moving.length) return result;

  const width = moving.reduce((w, id) => w + boxes[id].width, 44 * (moving.length - 1));
  const height = Math.max(...moving.map(id => boxes[id].height));
  let x = Math.round(parent.x + (parent.width - width) / 2);
  const obstacles = Object.values(boxes)
    .filter(b => b.id !== parent.id && !moving.includes(b.id) && b.y < rowY + height && b.y + b.height > rowY)
    .map(b => ({ box: b, gap: pinned(b.id) ? 28 : 0 }))
    .sort((a, b) => (a.box.x - a.gap) - (b.box.x - b.gap));
  for (const { box, gap } of obstacles) {
    if (box.x - gap < x + width && box.x + box.width + gap > x) x = box.x + box.width + 28;
  }
  for (const id of moving) {
    if (!Number.isFinite(x) || !Number.isFinite(rowY)) return board;
    const node = nodes.find(n => n.id === id)!;
    if (node.x !== x || node.y !== rowY) result = moveNode(result, id, x, rowY);
    x += boxes[id].width + 44;
  }
  return result;
}

describe('P2-01 • attachChildToParent', () => {
  property('matches per-child moves with pins, obstacles and all three node kinds', 601, (r, i) => {
    vi.stubGlobal('crypto', { randomUUID: () => 'new-link' });
    const board = generatedBoard(r);
    const parent = board.items[0];
    const others = [...board.items.slice(1), ...board.aiNotes, ...board.judgmentNotes];
    const child = r.pick(others);
    board.connections = r.shuffle(others).filter(() => r.int(3) !== 0).map(n => edge(parent.id, n.id));
    const rowY = parent.y + 144;
    for (const node of others) {
      node.verdict = r.pick(['none', 'reject', 'keep'] as const);
      node.y = r.int(2) ? Math.round(rowY) : r.pos();
    }
    const boxes = boardBoxes(board, r);
    boxes[parent.id].height = 60;
    if (child.verdict !== 'keep') {
      boxes[child.id].x = r.pos();
      boxes[child.id].y = i % 2 ? Math.round(rowY) : r.pos();
    }
    const expected = attachOneAtATime(board, child.id, boxes);
    const actual = attachChildToParent(board, parent.id, child.id, boxes);
    expect(actual).toStrictEqual(expected);
    for (const key of ['items', 'aiNotes', 'judgmentNotes'] as const) {
      if (expected[key] === board[key]) expect(actual[key]).toBe(board[key]);
      expected[key].forEach((node, j) => {
        if (node === board[key][j]) expect(actual[key][j]).toBe(node);
      });
    }
    if (expected === board) expect(actual).toBe(board);
  });

  it.each(['row', 'second child'])('rolls back the entire link on overflow at the %s', where => {
    const board = boardWithIds('parent', 'first');
    const [parent, first] = board.items;
    board.judgmentNotes = [{ id: 'child', x: 0, y: 0, width: 100, text: 'keep' }];
    board.connections = [edge('parent', 'first')];
    if (where === 'row') parent.y = Number.MAX_VALUE;
    else {
      parent.x = Number.MAX_VALUE;
      parent.width = first.width = 1e308;
    }
    const boxes = boardBoxes(board, new Random(1));
    if (where === 'row') boxes.parent.height = Number.MAX_VALUE;
    const before = structuredClone(board);
    expect(attachOneAtATime(board, 'child', boxes)).toBe(board);
    expect(attachChildToParent(board, 'parent', 'child', boxes)).toBe(board);
    expect(board).toStrictEqual(before);
  });

  it('copies the item array at most twice across 999 moves and reuses the settled board', () => {
    let copies = 0;
    // Array species keeps counting on each new slice, including copies of copies.
    class CountedItems extends Array<CanvasItem> {
      override slice(start?: number, end?: number) {
        copies++;
        return super.slice(start, end);
      }
    }
    const board = boardWithIds(...Array.from({ length: 1000 }, (_, i) => 'n' + i));
    board.connections = board.items.slice(1).map(n => edge('n0', n.id));
    board.items = CountedItems.from(board.items);
    const boxes = boardBoxes(board, new Random(1));
    const next = attachChildToParent(board, 'n0', 'n999', boxes);
    expect(next.items[0]).toBe(board.items[0]);
    expect(next.items.every((n, i) => !i || n.y === boxes.n0.height + 84)).toBe(true);
    expect(copies).toBeLessThanOrEqual(2);
    expect(attachChildToParent(next, 'n0', 'n999', boardBoxes(next, new Random(1)))).toBe(next);
  });
});

describe('P2-02 • findLinkedSourceItem', () => {
  it.each(['ai', 'judgment'] as const)('prefers a direct source, then the first connected item for %s', kind => {
    const board = boardWithIds('first', 'first', 'other');
    const note = { id: 'note', x: 0, y: 0, width: 100, sourceItemId: 'other' };
    board.aiNotes = [{ ...note, breakdown: { sourceKind: 'other', keyTakeaway: 'a', tradeoff: '', whenToUse: '' } }];
    board.judgmentNotes = [{ ...note, text: 'j' }];
    const target = kind === 'ai' ? board.aiNotes[0] : board.judgmentNotes[0];
    const linked = () => findLinkedSourceItem(board, kind, 'note');
    board.connections = [edge('other', 'first'), edge('missing', 'note'), edge('first', 'note'), edge('note', 'other')];
    expect(linked()).toBe(board.items[2]);
    target.sourceItemId = 'missing';
    expect(linked()).toBe(board.items[0]);
    delete target.sourceItemId;
    board.connections.reverse();
    expect(linked()).toBe(board.items[2]);
    board.connections = [];
    expect(linked()).toBeNull();
    expect(findLinkedSourceItem(board, kind, 'absent')).toBeNull();
  });

  it('scans 1,000 items at most once for a direct hit, and linearly for 1,000 adjacent edges', () => {
    const board = boardWithIds(...Array.from({ length: 1000 }, (_, i) => 'i' + i));
    board.judgmentNotes = [{ id: 'j', x: 0, y: 0, width: 100, text: 'j', sourceItemId: 'i0' }];
    board.connections = Array.from({ length: 1000 }, (_, i) => edge('j', i === 999 ? 'i999' : 'missing' + i));
    let reads = 0;
    board.items = board.items.map(item => ({ ...item, get id() { reads++; return item.id; } }));
    const find = vi.spyOn(board.items, 'find');
    expect(findLinkedSourceItem(board, 'judgment', 'j')).toBe(board.items[0]);
    expect(reads).toBe(1);
    find.mockClear();
    delete board.judgmentNotes[0].sourceItemId;
    expect(findLinkedSourceItem(board, 'judgment', 'j')).toBe(board.items[999]);
    expect(find.mock.calls.length).toBeLessThanOrEqual(1);
    expect(reads).toBeLessThanOrEqual(3 * board.items.length);
  });
});

describe('P2-03 • addFreeText', () => {
  const input = { x: 1.25, y: -4, text: ' 第一行\r\n第二行 ' };

  it('checks every collection against the current contents, including same-length in-place edits', () => {
    const board = generatedBoard(new Random(603));
    board.texts = [{ id: 'caption', ...input, fontSize: 24 }];
    for (const rows of [board.items, board.aiNotes, board.judgmentNotes, board.connections, board.strokes!, board.texts]) {
      const id = rows[0].id;
      expect(addFreeText(board, { ...input, id }).board).toBe(board);
      rows[0].id = 'changed';
      expect(addFreeText(board, { ...input, id: 'changed' }).item).toBeNull();
      expect(addFreeText(board, { ...input, id }).item?.id).toBe(id);
      rows[0].id = id;
    }
  });

  it('retries only occupied generated IDs and preserves validation, normalization and defaults', () => {
    const randomUUID = vi.fn().mockReturnValueOnce('taken').mockReturnValueOnce('fresh')
      .mockReturnValueOnce('fresh').mockReturnValueOnce('second');
    vi.stubGlobal('crypto', { randomUUID });
    const board = boardWithIds('text-taken');
    for (const patch of [{ id: '' }, { id: 'a/b' }, { text: ' \t' }, { text: 'x'.repeat(4001) },
      { x: NaN }, { y: Infinity }, { color: 'url(red)' }, { fontSize: -Infinity }]) {
      const rejected = addFreeText(board, { ...input, id: 'valid', ...patch });
      expect(rejected.board).toBe(board);
      expect(rejected.item).toBeNull();
    }
    expect(randomUUID).not.toHaveBeenCalled();
    const first = addFreeText(board, input);
    const second = addFreeText(first.board, { ...input, fontSize: 500 });
    expect(first.item).toStrictEqual({
      id: 'text-fresh', x: 1.25, y: -4, text: ' 第一行\n第二行 ', fontSize: 24, color: '#252323',
    });
    expect(second.item).toStrictEqual({ ...first.item, id: 'text-second', fontSize: 320 });
    expect(second.board.texts).toEqual([first.item, second.item]);
    expect(first.board.texts).toEqual([first.item]);
    expect(board.texts).toBeUndefined();
    expect(randomUUID).toHaveBeenCalledTimes(4);
  });

  it('does not hash all existing IDs for either explicit or generated IDs', () => {
    const board = boardWithIds(...Array.from({ length: 1000 }, (_, i) => 'card' + i));
    vi.stubGlobal('crypto', { randomUUID: () => 'generated' });
    const add = vi.spyOn(Set.prototype, 'add');
    const explicit = addFreeText(board, { ...input, id: 'explicit' });
    const generated = addFreeText(explicit.board, input);
    const hashed = add.mock.calls.filter(([id]) => typeof id === 'string' && id.startsWith('card')).length;
    add.mockRestore();
    expect(generated.board.texts?.map(t => t.id)).toEqual(['explicit', 'text-generated']);
    expect(hashed).toBe(0);
  });
});

describe('P2-03 • CanvasTextLayer', () => {
  let host: HTMLElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.body.appendChild(document.createElement('section'));
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  function mount(count: number) {
    // A content read observes render work even when React reuses the same DOM node.
    const reads = new Set<number>();
    const texts = Array.from({ length: count }, (_, i) => ({
      id: 't' + i, x: i === 1 ? 10.234 : 10, y: 20, fontSize: 20, color: 'navy',
      get text() { reads.add(i); return 'line ' + i; },
    }));
    const props: CanvasTextLayerProps = {
      texts, boardId: 'desk', editable: true, effectiveTool: 'select', overlayOpen: false,
      getShellElement: () => host, clientToWorldExact: (x, y) => [x, y],
      onMoveText: vi.fn(), onResizeText: vi.fn(), onUpdateText: vi.fn(), onAddText: () => null, onDeleteText: vi.fn(),
    };
    function render(next: Partial<CanvasTextLayerProps> = {}) {
      act(() => root.render(<CanvasTextLayer {...props} {...next} />));
    }
    render();
    expect(reads.size).toBe(count);
    reads.clear();
    const layer = host.querySelector<HTMLElement>('.sb-free-text-layer[data-free-text-layer="true"]')!;
    const item = (i: number) => layer.querySelector<HTMLElement>('[data-free-text-id="t' + i + '"]')!;
    const order = () => Array.from(layer.querySelectorAll<HTMLElement>('[data-free-text-id]'), el => el.dataset.freeTextId);
    const ids = texts.map(t => t.id);
    expect(order()).toEqual(ids);
    return { props, render, reads, layer, item, ids, order };
  }

  function dispatch(target: EventTarget, event: Event) {
    act(() => { target.dispatchEvent(event); });
  }

  function pointer(target: EventTarget, type: string, clientX: number, clientY: number) {
    dispatch(target, new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, isPrimary: true,
      button: 0, clientX, clientY }));
  }

  it('renders only the active text during drag, resize and editing among 1,000 items', () => {
    const { props, render, reads, layer, item, ids, order } = mount(1000);
    const sibling = item(499);
    const original = sibling.outerHTML;
    const target = item(500);
    expect(target.className).toBe('sb-free-text-item');
    expect(target.innerHTML).toBe('<div class="sb-free-text-content">line 500</div>');
    expect(target.dataset.selected).toBeUndefined();
    expect(target.dataset.lassoSelected).toBeUndefined();
    expect(target.style.color).toBe('navy');
    const onMoveText = vi.fn();
    render({ onMoveText });
    pointer(target, 'pointerdown', 12, 23);
    pointer(window, 'pointermove', 24, 40);
    pointer(window, 'pointermove', 37, 68);
    expect(target.className).toBe('sb-free-text-item is-selected is-dragging');
    expect(target.dataset.selected).toBe('true');
    expect([target.style.left, target.style.top, target.style.fontSize]).toEqual(['35px', '65px', '20px']);
    expect(order()).toEqual(ids);
    pointer(window, 'pointerup', 37, 68);
    expect(onMoveText).toHaveBeenCalledWith('t500', 35, 65);
    expect(props.onMoveText).not.toHaveBeenCalled();
    expect(target.className).toBe('sb-free-text-item is-selected');
    const handles = Array.from(target.querySelectorAll<HTMLElement>('[data-resize-corner]'));
    expect(handles.map(el => [el.dataset.resizeCorner, el.className])).toEqual(
      ['nw', 'ne', 'sw', 'se'].map(c => [c, 'sb-free-text-handle corner-' + c]));
    Object.defineProperties(target, { offsetWidth: { value: 100 }, offsetHeight: { value: 50 } });
    pointer(handles[3], 'pointerdown', 110, 70);
    pointer(window, 'pointermove', 150, 90);
    pointer(window, 'pointermove', 210, 120);
    expect(target.className).toBe('sb-free-text-item is-selected is-resizing');
    expect(target.dataset.fontSize).toBe('40');
    expect(target.style.fontSize).toBe('40px');
    pointer(window, 'pointerup', 210, 120);
    expect(props.onResizeText).toHaveBeenCalledWith('t500', { x: 10, y: 20, fontSize: 40 });

    dispatch(target, new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
    expect(order()).toEqual(ids.filter(id => id !== 't500'));
    const wrap = layer.lastElementChild as HTMLElement;
    expect(wrap.className).toBe('sb-free-text-editor-wrap');
    expect([wrap.style.left, wrap.style.top, wrap.style.fontSize, wrap.style.color]).toEqual(['10px', '20px', '20px', 'navy']);
    const editor = wrap.querySelector<HTMLTextAreaElement>('.sb-free-text-editor[data-free-text-editor="true"]')!;
    expect(editor.getAttribute('aria-labelledby')).toBe(layer.firstElementChild!.id);
    expect(document.activeElement).toBe(editor);
    expect(editor.value).toBe('line 500');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, 'edited');
    dispatch(editor, new Event('input', { bubbles: true }));
    expect(wrap.querySelector('.sb-free-text-sizer')?.textContent).toBe('edited\n');
    dispatch(editor, new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    expect(props.onUpdateText).toHaveBeenCalledWith('t500', { text: 'edited' }, 'Edited canvas text');
    expect(order()).toEqual(ids);
    expect(item(499)).toBe(sibling);
    expect(sibling.outerHTML).toBe(original);
    expect([...reads]).toEqual([500]);
  });

  it('updates only changed lasso and batch members, including zero offsets during a drag', () => {
    const { render, reads, item, ids, order } = mount(6);
    const batch = (dx: number, dy: number) => render({
      batchOffset: { ids: new Set(['t1', 't2']), dx, dy }, lassoSelectedIds: new Set(['t1', 't3']),
    });
    batch(2.34, -4);
    expect(item(1).className).toBe('sb-free-text-item is-lasso-selected');
    expect(item(1).dataset.lassoSelected).toBe('true');
    expect([item(1).style.left, item(1).style.top]).toEqual(['12.6px', '16px']);
    expect(item(2).dataset.lassoSelected).toBeUndefined();
    expect(item(2).style.left).toBe('12.3px');
    expect(item(3).style.left).toBe('10px');
    expect([...reads]).toEqual([1, 2, 3]);
    reads.clear();
    batch(0, 0);
    expect(item(1).style.left).toBe('10.2px');
    expect([...reads]).toEqual([1, 2]);
    reads.clear();
    pointer(item(1), 'pointerdown', 10, 20);
    pointer(window, 'pointermove', 40, 50);
    expect(item(1).className).toBe('sb-free-text-item is-selected is-lasso-selected is-dragging');
    expect([item(1).style.left, item(1).style.top]).toEqual(['10.2px', '20px']);
    expect(order()).toEqual(ids);
    pointer(window, 'pointercancel', 40, 50);
    expect([...reads]).toEqual([1]);
    render();
    expect(item(1).style.left).toBe('10.234px');
    expect(item(1).dataset.lassoSelected).toBeUndefined();
  });
});

function stroke(id: string, x = 0): RedlineStroke {
  return { id, points: [[x, 1], [x + 1, 2]], kind: 'freehand', seed: 123 };
}

function spliceReference(board: BoardDocument, entries: RemovedStrokeSlot[]) {
  const ids = reservedCanvasIds(board);
  const valid: RemovedStrokeSlot[] = [];
  for (const { index, stroke } of entries) {
    if (!isRedlineStroke(stroke) || ids.has(stroke.id)) continue;
    ids.add(stroke.id);
    valid.push({ index: Math.max(0, Math.floor(index)), stroke: structuredClone(stroke) });
  }
  if (!valid.length) return board;
  valid.sort((a, b) => a.index - b.index);
  const strokes = [...(board.strokes ?? [])];
  for (const { index, stroke } of valid) strokes.splice(Math.min(index, strokes.length), 0, stroke);
  return { ...board, strokes };
}

describe('P2-05 • restoreStrokesAt', () => {
  it('appends up to the requested index, then inserts repeated indices before earlier strokes', () => {
    const board = { ...boardWithIds(), strokes: [stroke('live')] };
    const entries = [3, 3, 3, 3, 3, 4].map((index, i) => ({ index, stroke: stroke('s' + i) }));
    const result = restoreStrokesAt(board, entries);
    expect(result.strokes?.map(s => s.id)).toEqual(['live', 's0', 's1', 's4', 's5', 's3', 's2']);
    expect(result.strokes![0]).toBe(board.strokes[0]);
    expect(result.strokes![1]).not.toBe(entries[0].stroke);
    expect(result.strokes![1].points[0]).not.toBe(entries[0].stroke.points[0]);
  });

  it('matches sorted splice for 320 seeded batches, including invalid strokes and colliding IDs', () => {
    const r = new Random(605);
    for (let trial = 0; trial < 320; trial++) {
      const board = boardWithIds('card');
      const n = trial % 11;
      if (n || trial % 2) board.strokes = Array.from({ length: n }, (_, i) => stroke('old' + i));
      const entries = Array.from({ length: trial % 37 }, (_, i) => {
        const id = r.pick(['card', 'old0', 'bad/id', 'same', 's' + i, 'a' + i, 'b' + i, 'c' + i]);
        const s = stroke(id, i);
        if (r.int(9) === 0) s.points = [];
        const index = r.pick([0, 1, 1, n, n + 4, n + 100, -r.int(5), r.int(15) + 0.75, r.int(25)]);
        return { index, stroke: s };
      });
      const expected = spliceReference(board, entries);
      const actual = restoreStrokesAt(board, entries);
      if (expected === board) expect(actual).toBe(board);
      else expect(actual, 'batch ' + trial).toStrictEqual(expected);
    }
  });

  it('retains native sort and splice coercion for non-finite indices', () => {
    const board = { ...boardWithIds(), strokes: [stroke('a'), stroke('b')] };
    const r = new Random(6051);
    for (let i = 0; i < 64; i++) {
      const entries = r.shuffle([NaN, 3, 5, 2, NaN, -Infinity, 0, 2, Infinity, 9, 99, NaN])
        .map((index, j) => ({ index, stroke: stroke('s' + j) }));
      expect(restoreStrokesAt(board, entries)).toStrictEqual(spliceReference(board, entries));
    }
  });

  it('restores 5,000 strokes in front of 5,000 live strokes without repeated shifts', () => {
    const board = { ...boardWithIds(), strokes: Array.from({ length: 5000 }, (_, i) => stroke('old' + i)) };
    const entries = board.strokes.map((_, index) => ({ index, stroke: stroke('new' + index) }));
    const splice = vi.spyOn(Array.prototype, 'splice');
    const result = restoreStrokesAt(board, entries).strokes!;
    const insertions = splice.mock.calls.filter(args => args[1] === 0 && args.length > 2).length;
    splice.mockRestore();
    expect(result).toHaveLength(10000);
    expect(result.every((s, i) => i < 5000 ? s.id === entries[i].stroke.id : s === board.strokes[i - 5000])).toBe(true);
    expect(insertions).toBeLessThanOrEqual(1);
  });
});

describe('P2-06 • restoreDeletion', () => {
  it('restores 140,000 consecutive edges between surviving edges in exact original order', () => {
    const before = boardWithIds('gone', 'a', 'b');
    const first = edge('a', 'b');
    const last = edge('b', 'a');
    before.connections.push(first);
    for (let i = 0; i < 70000; i++) {
      const id = 'j' + i;
      before.judgmentNotes.push({ id, x: i, y: 0, width: 100, text: id });
      before.connections.push(edge('gone', id), edge(id, 'gone'));
    }
    before.connections.push(last);
    const live = { ...before, items: before.items.slice(1), connections: [first, last] };
    const restored = restoreDeletion(live, before, { kind: 'card', id: 'gone' });
    expect(restored.items).toEqual(before.items);
    expect(restored.connections).toHaveLength(140002);
    expect(restored.connections.every((e, i) => e.id === before.connections[i].id)).toBe(true);
    expect(restored.connections[0]).toBe(first);
    expect(restored.connections.at(-1)).toBe(last);
    expect(live.connections).toEqual([first, last]);
  });
});
