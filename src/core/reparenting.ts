import type { EdgeNodeBox } from './edgeRouting.ts';
import { addConnection } from './store.ts';
import type { BoardDocument, CanvasNode, Verdict } from './types.ts';

type Boxes = Readonly<Record<string, EdgeNodeBox>>;

const layer = { item: 0, ai: 1, judgment: 2 };
const GAP_Y = 84;
const GAP_X = 44;
const OBSTACLE_GAP = 28;

export type NodeDragPolicy =
  | { mode: 'drag'; allowReparent: boolean }
  | { mode: 'locked'; reason: 'pinned' | 'readonly' };

export function isNodePinned(node: { verdict?: Verdict }): boolean {
  return node.verdict === 'keep';
}

export function resolveNodeDragPolicy(
  node: { verdict?: Verdict },
  context: { editable: boolean; altKey: boolean },
): NodeDragPolicy {
  if (!context.editable) return { mode: 'locked', reason: 'readonly' };
  if (!isNodePinned(node)) return { mode: 'drag', allowReparent: true };
  return context.altKey ? { mode: 'drag', allowReparent: false } : { mode: 'locked', reason: 'pinned' };
}

function validBox({ x, y, width, height }: EdgeNodeBox) {
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(width) && Number.isFinite(height) &&
    width > 0 && height > 0;
}

function boxFor(boxes: Boxes, id: string) {
  const box = Object.hasOwn(boxes, id) ? boxes[id] : undefined;
  return box?.id === id && validBox(box) ? box : undefined;
}

function outgoingEdges(board: BoardDocument) {
  const outgoing = new Map<string, Set<string>>();
  for (const { fromId, toId } of board.connections) {
    if (!outgoing.has(fromId)) outgoing.set(fromId, new Set());
    outgoing.get(fromId)!.add(toId);
  }
  return outgoing;
}

function reaches(outgoing: ReadonlyMap<string, Set<string>>, childId: string, parentId: string) {
  const visited = new Set([childId]);
  for (const id of visited) {
    if (id === parentId) return true;
    for (const next of outgoing.get(id) ?? []) visited.add(next);
  }
  return false;
}

export function wouldCreateCycle(board: BoardDocument, parentId: string, childId: string): boolean {
  return parentId === childId || reaches(outgoingEdges(board), childId, parentId);
}

export function findDropParentTarget(
  draggedId: string,
  pointerWorld: readonly [number, number],
  draggedBox: EdgeNodeBox,
  boxes: Boxes,
  paintOrder?: readonly string[],
): string | null {
  const [px, py] = pointerWorld;
  if (draggedBox.id !== draggedId || !Number.isFinite(px) || !Number.isFinite(py) || !validBox(draggedBox)) return null;

  const { x, y, width, height } = draggedBox;
  const ids = paintOrder ? [...paintOrder] : Object.keys(boxes);
  if (paintOrder) {
    const seen = new Set(ids);
    for (const key in boxes) {
      if (Object.hasOwn(boxes, key) && !seen.has(key)) ids.push(key);
    }
  }
  let hit: string | null = null;
  let overlap: { id: string; ratio: number; distance: number } | undefined;
  for (const id of ids) {
    if (id === draggedId) continue;
    const box = boxFor(boxes, id);
    if (!box) continue;
    if (px >= box.x && px <= box.x + box.width && py >= box.y && py <= box.y + box.height) {
      // Within a layer, the later box in paint order is painted on top.
      if (hit === null || layer[box.kind] >= layer[boxes[hit].kind]) hit = id;
      continue;
    }
    if (hit !== null) continue;

    const dx = Math.min(x + width, box.x + box.width) - Math.max(x, box.x);
    const dy = Math.min(y + height, box.y + box.height) - Math.max(y, box.y);
    if (dx <= 0 || dy <= 0) continue;
    const ratio = (dx / width) * (dy / height);
    const distance = Math.hypot(box.x - x + (box.width - width) / 2, box.y - y + (box.height - height) / 2);
    if (!overlap || ratio > overlap.ratio || (ratio === overlap.ratio &&
      (distance < overlap.distance || (distance === overlap.distance && id < overlap.id)))) {
      overlap = { id, ratio, distance };
    }
  }
  return hit ?? overlap?.id ?? null;
}

function findRowStartX(parentId: string, children: readonly string[], boxes: Boxes, rowY: number,
  nodes: ReadonlyMap<string, { verdict?: Verdict }>) {
  const parent = boxes[parentId];
  let rowWidth = GAP_X * (children.length - 1);
  let rowHeight = 0;
  for (const id of children) {
    rowWidth += boxes[id].width;
    rowHeight = Math.max(rowHeight, boxes[id].height);
  }
  let startX = Math.round(parent.x + (parent.width - rowWidth) / 2);
  const excluded = new Set([parentId, ...children]);
  const obstacles: { left: number; right: number; nextX: number }[] = [];
  for (const id in boxes) {
    if (excluded.has(id)) continue;
    const box = boxFor(boxes, id);
    if (!box || box.y >= rowY + rowHeight || box.y + box.height <= rowY) continue;
    // Pins reserve space on both sides. Ordinary boxes still allow edge contact.
    const node = nodes.get(id);
    const gap = node && isNodePinned(node) ? OBSTACLE_GAP : 0;
    const end = box.x + box.width;
    obstacles.push({ left: box.x - gap, right: end + gap, nextX: end + OBSTACLE_GAP });
  }
  // Moving only to the right means each obstacle needs checking at most once.
  obstacles.sort((a, b) => a.left - b.left);
  for (const obstacle of obstacles) {
    if (obstacle.left >= startX + rowWidth) break;
    if (obstacle.right > startX) startX = obstacle.nextX;
  }
  return startX;
}

export function attachChildToParent(board: BoardDocument, parentId: string, childId: string,
  measurements: Boxes): BoardDocument {
  // A peer save can update the board before React paints the new coordinates.
  // Keep the measured heights and the dragged child's release point for row ordering.
  const nodes = new Map([...board.items, ...board.aiNotes, ...board.judgmentNotes].map(node => [node.id, node]));
  if (!nodes.has(parentId) || !nodes.has(childId)) return board;
  const boxes: Record<string, EdgeNodeBox> = Object.assign(Object.create(null), measurements);
  for (const [id, node] of nodes) {
    const measured = boxFor(measurements, id);
    if (!measured) continue;
    const { x, y } = id === childId && !isNodePinned(node) ? measured : node;
    boxes[id] = { ...measured, x, y, width: node.width };
  }
  const parent = boxFor(boxes, parentId);
  const child = boxFor(boxes, childId);
  if (parentId === childId || !parent || !child) return board;

  const outgoing = outgoingEdges(board);
  if (reaches(outgoing, childId, parentId)) return board;

  const direct = outgoing.get(parentId) ?? new Set<string>();
  let result = direct.has(childId) ? board : addConnection(board, parentId, childId, undefined, 'curved');
  // Imported notes can retain extra fields. Collection membership determines the node kind.
  if (board.items.some(item => item.id === parentId)) {
    for (const key of ['aiNotes', 'judgmentNotes'] as const) {
      const target = board[key].find(note => note.id === childId);
      if (!target || target.sourceItemId === parentId) continue;
      const notes = board[key].map(note => note === target ? { ...note, sourceItemId: parentId } : note);
      result = { ...result, [key]: notes };
      break;
    }
  }

  const rowY = Math.round(parent.y + parent.height + GAP_Y);
  const children = [...direct].filter(id => {
    if (id === childId) return child.y === rowY;
    return id !== parentId && nodes.has(id) && boxFor(boxes, id);
  });
  children.sort((a, b) => boxes[a].x - boxes[b].x || (a < b ? -1 : a > b ? 1 : 0));
  if (!children.includes(childId)) children.push(childId);

  const movableChildren = children.filter(id => !isNodePinned(nodes.get(id)!));
  if (movableChildren.length === 0) return result;

  let x = findRowStartX(parentId, movableChildren, boxes, rowY, nodes);
  const moves = new Map<string, { x: number; y: number }>();
  for (const id of movableChildren) {
    if (!Number.isFinite(x) || !Number.isFinite(rowY)) return board;
    const node = nodes.get(id)!;
    if (node.x !== x || node.y !== rowY) moves.set(id, { x, y: rowY });
    x += boxes[id].width + GAP_X;
  }
  if (!moves.size) return result;

  function applyMoves<T extends CanvasNode>(rows: T[]): T[] {
    let next = rows;
    for (let i = 0; i < rows.length && moves.size; i++) {
      const node = rows[i];
      const move = moves.get(node.id);
      if (!move) continue;
      // Like moveNode, update only the first match across collections.
      moves.delete(node.id);
      if (node.x === move.x && node.y === move.y) continue;
      if (next === rows) next = rows.slice();
      next[i] = { ...node, ...move };
    }
    return next;
  }
  const items = applyMoves(result.items);
  const aiNotes = applyMoves(result.aiNotes);
  const judgmentNotes = applyMoves(result.judgmentNotes);
  return { ...result, items, aiNotes, judgmentNotes };
}
