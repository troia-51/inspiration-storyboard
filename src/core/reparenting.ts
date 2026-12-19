import type { EdgeNodeBox } from './edgeRouting.ts';
import { addConnection, moveNode } from './store.ts';
import type { BoardDocument } from './types.ts';

type Boxes = Readonly<Record<string, EdgeNodeBox>>;

const layer = { item: 0, ai: 1, judgment: 2 };
const GAP_Y = 84;
const GAP_X = 44;
const OBSTACLE_GAP = 28;

function validBox({ x, y, width, height }: EdgeNodeBox) {
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(width) && Number.isFinite(height) &&
    width > 0 && height > 0;
}

function boxFor(boxes: Boxes, id: string) {
  const box = Object.hasOwn(boxes, id) ? boxes[id] : undefined;
  return box && validBox(box) ? box : undefined;
}

export function wouldCreateCycle(board: BoardDocument, parentId: string, childId: string): boolean {
  if (parentId === childId) return true;
  const outgoing = new Map<string, Set<string>>();
  for (const { fromId, toId } of board.connections) {
    if (!outgoing.has(fromId)) outgoing.set(fromId, new Set());
    outgoing.get(fromId)!.add(toId);
  }
  const visited = new Set([childId]);
  for (const id of visited) {
    if (id === parentId) return true;
    for (const next of outgoing.get(id) ?? []) visited.add(next);
  }
  return false;
}

export function findDropParentTarget(
  draggedId: string,
  pointerWorld: readonly [number, number],
  draggedBox: EdgeNodeBox,
  boxes: Boxes,
  paintOrder?: readonly string[],
): string | null {
  const [px, py] = pointerWorld;
  if (!Number.isFinite(px) || !Number.isFinite(py) || !validBox(draggedBox)) return null;

  const { x, y, width, height } = draggedBox;
  const area = width * height;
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
    if (!box || box.id === draggedId) continue;
    if (px >= box.x && px <= box.x + box.width && py >= box.y && py <= box.y + box.height) {
      // Within a layer, the later box in paint order is painted on top.
      if (hit === null || layer[box.kind] >= layer[boxes[hit].kind]) hit = id;
      continue;
    }
    if (hit !== null) continue;

    const dx = Math.min(x + width, box.x + box.width) - Math.max(x, box.x);
    const dy = Math.min(y + height, box.y + box.height) - Math.max(y, box.y);
    if (dx <= 0 || dy <= 0) continue;
    const ratio = dx * dy / area;
    const distance = Math.hypot(box.x - x + (box.width - width) / 2, box.y - y + (box.height - height) / 2);
    if (!overlap || ratio > overlap.ratio || (ratio === overlap.ratio &&
      (distance < overlap.distance || (distance === overlap.distance && id < overlap.id)))) {
      overlap = { id, ratio, distance };
    }
  }
  return hit ?? overlap?.id ?? null;
}

function findRowStartX(parentId: string, children: readonly string[], boxes: Boxes, rowY: number) {
  const parent = boxes[parentId];
  let rowWidth = GAP_X * (children.length - 1);
  let rowHeight = 0;
  for (const id of children) {
    rowWidth += boxes[id].width;
    rowHeight = Math.max(rowHeight, boxes[id].height);
  }
  let startX = Math.round(parent.x + (parent.width - rowWidth) / 2);
  const excluded = new Set([parentId, ...children]);
  const obstacles: EdgeNodeBox[] = [];
  for (const id in boxes) {
    if (excluded.has(id)) continue;
    const box = boxFor(boxes, id);
    if (box && box.y < rowY + rowHeight && box.y + box.height > rowY) obstacles.push(box);
  }
  // Moving only to the right means each obstacle needs checking at most once.
  obstacles.sort((a, b) => a.x - b.x);
  for (const box of obstacles) {
    if (box.x >= startX + rowWidth) break;
    if (box.x + box.width > startX) startX = box.x + box.width + OBSTACLE_GAP;
  }
  return startX;
}

export function attachChildToParent(board: BoardDocument, parentId: string, childId: string,
  boxes: Boxes): BoardDocument {
  const parent = boxFor(boxes, parentId);
  const child = boxFor(boxes, childId);
  if (parentId === childId || !parent || !child) return board;
  const nodes = new Map([...board.items, ...board.aiNotes, ...board.judgmentNotes].map(node => [node.id, node]));
  const source = nodes.get(parentId);
  const target = nodes.get(childId);
  if (!source || !target) return board;

  const outgoing = new Map<string, Set<string>>();
  for (const { fromId, toId } of board.connections) {
    if (!outgoing.has(fromId)) outgoing.set(fromId, new Set());
    outgoing.get(fromId)!.add(toId);
  }
  // Set iteration visits new entries in insertion order, so it also serves as the BFS queue.
  const visited = new Set([childId]);
  for (const id of visited) {
    if (id === parentId) return board;
    for (const next of outgoing.get(id) ?? []) visited.add(next);
  }

  const direct = outgoing.get(parentId) ?? new Set<string>();
  let result = direct.has(childId) ? board : addConnection(board, parentId, childId, undefined, 'curved');
  if ('sourceKind' in source && !('sourceKind' in target) && target.sourceItemId !== parentId) {
    const key = 'breakdown' in target ? 'aiNotes' : 'judgmentNotes';
    const notes = result[key].map(note => note.id === childId ? { ...note, sourceItemId: parentId } : note);
    result = { ...result, [key]: notes };
  }

  const rowY = Math.round(parent.y + parent.height + GAP_Y);
  const children = [...direct].filter(id => {
    if (id === childId) return child.y === rowY;
    return id !== parentId && nodes.has(id) && boxFor(boxes, id);
  });
  children.sort((a, b) => boxes[a].x - boxes[b].x || (a < b ? -1 : a > b ? 1 : 0));
  if (!children.includes(childId)) children.push(childId);

  let x = findRowStartX(parentId, children, boxes, rowY);
  for (const id of children) {
    const node = nodes.get(id)!;
    if (node.x !== x || node.y !== rowY) result = moveNode(result, id, x, rowY);
    x += boxes[id].width + GAP_X;
  }
  return result;
}
