import { roundCoordinate } from './canvasCoordinates.ts';
import type { EdgeNodeBox } from './edgeRouting.ts';
import { estimateFreeTextBounds } from './freeText.ts';
import { INBOX_CARD_WIDTH } from './inboxDrag.ts';
import { nodeIds } from './store.ts';
import type { BoardDocument, CanvasNode } from './types.ts';

export type LassoSelectionTarget = {
  nodeIds: readonly string[];
  textIds: readonly string[];
};
export type LassoRect = { x: number; y: number; width: number; height: number };
export type LassoCandidates = {
  nodes: ReadonlyMap<string, LassoRect>;
  texts: ReadonlyMap<string, LassoRect>;
};
type Point = [number, number];
export type LassoInteraction =
  | { mode: 'idle' }
  | { mode: 'drawing'; pointerId: number; points: readonly Point[] }
  | { mode: 'selected'; target: LassoSelectionTarget }
  | {
      mode: 'dragging';
      pointerId: number;
      target: LassoSelectionTarget;
      startWorld: readonly [number, number];
      delta: readonly [number, number];
      moved: boolean;
    };

export function buildSmoothLassoPath(points: readonly [number, number][]): {
  strokeD: string; fillD: string; closingD: string;
} {
  if (points.length < 2) return { strokeD: '', fillD: '', closingD: '' };
  const [startX, startY] = points[0];
  const [lastX, lastY] = points[points.length - 1];
  let strokeD = `M ${startX} ${startY}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const [nextX, nextY] = points[i + 1];
    strokeD += ` Q ${x} ${y} ${(x + nextX) / 2} ${(y + nextY) / 2}`;
  }
  strokeD += ` L ${lastX} ${lastY}`;
  if (points.length === 2) return { strokeD, fillD: '', closingD: '' };
  return {
    strokeD,
    fillD: `${strokeD} Z`,
    closingD: `M ${lastX} ${lastY} L ${startX} ${startY}`,
  };
}

export function isEmptySelection(target: LassoSelectionTarget): boolean {
  return !target.nodeIds.length && !target.textIds.length;
}

export function pruneSelectionToBoard(board: BoardDocument, target: LassoSelectionTarget): LassoSelectionTarget {
  const nodes = nodeIds(board);
  const texts = new Set(board.texts?.map(item => item.id));
  const keptNodes = target.nodeIds.filter(id => nodes.has(id));
  const keptTexts = target.textIds.filter(id => texts.has(id));
  return keptNodes.length === target.nodeIds.length && keptTexts.length === target.textIds.length
    ? target : { nodeIds: keptNodes, textIds: keptTexts };
}

function validRect(rect: LassoRect): boolean {
  return rect.width > 0 && rect.height > 0 && Number.isFinite(rect.x + rect.width) && Number.isFinite(rect.y + rect.height);
}

export function collectLassoCandidates(
  board: BoardDocument, nodeBoxes: Record<string, EdgeNodeBox>, textRects?: ReadonlyMap<string, LassoRect>,
): LassoCandidates {
  const nodes = new Map<string, LassoRect>();
  const texts = new Map<string, LassoRect>();
  function addNode(node: CanvasNode, fallbackWidth: number, fallbackHeight: number) {
    const box = nodeBoxes[node.id];
    const { x, y, width, height } = box && validRect(box) ? box : {
      x: node.x, y: node.y,
      width: Number.isFinite(node.width) && node.width > 0 ? node.width : fallbackWidth,
      height: fallbackHeight,
    };
    nodes.set(node.id, { x, y, width, height });
  }
  // Match the canvas paint order, independent of measurement or pointer order.
  for (const item of board.items) addNode(item, INBOX_CARD_WIDTH, 240);
  for (const note of board.aiNotes) addNode(note, 320, 180);
  for (const note of board.judgmentNotes) addNode(note, 260, 140);
  for (const item of board.texts ?? []) {
    const rect = textRects?.get(item.id);
    texts.set(item.id, rect && validRect(rect) ? rect : estimateFreeTextBounds(item));
  }
  return { nodes, texts };
}

function insidePolygon(x: number, y: number, polygon: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [ax, ay] = polygon[j], [bx, by] = polygon[i];
    if ((ay > y) !== (by > y) && x < ax + (y - ay) * (bx - ax) / (by - ay)) inside = !inside;
  }
  return inside;
}

function intersectsRect(polygon: readonly Point[], { x, y, width, height }: LassoRect): boolean {
  const right = x + width, bottom = y + height;
  if (insidePolygon(x + width / 2, y + height / 2, polygon) ||
      insidePolygon(x, y, polygon) || insidePolygon(right, y, polygon) ||
      insidePolygon(x, bottom, polygon) || insidePolygon(right, bottom, polygon)) return true;

  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [ax, ay] = polygon[j], [bx, by] = polygon[i];
    if (ax >= x && ax <= right && ay >= y && ay <= bottom) return true;
    // Clip the segment to the rectangle's x interval. Its remaining y range
    // must touch the rectangle, including tangencies and the closing edge.
    if (Math.max(ax, bx) < x || Math.min(ax, bx) > right ||
        Math.max(ay, by) < y || Math.min(ay, by) > bottom) continue;
    if (ax === bx || ay === by) return true;
    const t1 = (x - ax) / (bx - ax), t2 = (right - ax) / (bx - ax);
    const y1 = ay + Math.max(0, Math.min(t1, t2)) * (by - ay);
    const y2 = ay + Math.min(1, Math.max(t1, t2)) * (by - ay);
    if (Math.max(y1, y2) >= y && Math.min(y1, y2) <= bottom) return true;
  }
  return false;
}

export function hitTestLassoPolygon(polygon: readonly Point[], candidates: LassoCandidates): LassoSelectionTarget {
  const empty = { nodeIds: [], textIds: [] };
  if (polygon.length < 3) return empty;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of polygon) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return empty;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (Math.hypot(maxX - minX, maxY - minY) < 6) return empty;
  function hits(rects: ReadonlyMap<string, LassoRect>) {
    const ids: string[] = [];
    for (const [id, rect] of rects) {
      if (!validRect(rect) || rect.x > maxX || rect.x + rect.width < minX ||
          rect.y > maxY || rect.y + rect.height < minY) continue;
      if (intersectsRect(polygon, rect)) ids.push(id);
    }
    return ids;
  }
  return { nodeIds: hits(candidates.nodes), textIds: hits(candidates.texts) };
}

export function computeSelectionBounds(
  target: LassoSelectionTarget, candidates: LassoCandidates, delta: readonly [number, number] = [0, 0], padding = 10,
): LassoRect | null {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  function include(rect?: LassoRect) {
    if (!rect || !validRect(rect)) return;
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    right = Math.max(right, rect.x + rect.width);
    bottom = Math.max(bottom, rect.y + rect.height);
  }
  for (const id of target.nodeIds) include(candidates.nodes.get(id));
  for (const id of target.textIds) include(candidates.texts.get(id));
  if (left === Infinity) return null;
  return {
    x: left + delta[0] - padding, y: top + delta[1] - padding,
    width: right - left + 2 * padding, height: bottom - top + 2 * padding,
  };
}

export function translateLassoSelection(
  board: BoardDocument, target: LassoSelectionTarget, dx: number, dy: number,
): BoardDocument {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || isEmptySelection(target)) return board;
  const rdx = roundCoordinate(dx), rdy = roundCoordinate(dy);
  if (rdx === 0 && rdy === 0) return board;
  const nodes = new Set(target.nodeIds);
  const texts = new Set(target.textIds);
  let overflow = false;
  function translate<T extends { id: string; x: number; y: number }>(list: T[], ids: Set<string>) {
    if (!ids.size || !list.some(item => ids.has(item.id))) return list;
    return list.map(item => {
      if (!ids.has(item.id)) return item;
      const x = roundCoordinate(item.x + rdx), y = roundCoordinate(item.y + rdy);
      if (!Number.isFinite(x) || !Number.isFinite(y)) overflow = true;
      return { ...item, x, y };
    });
  }
  const items = translate(board.items, nodes);
  const aiNotes = translate(board.aiNotes, nodes);
  const judgmentNotes = translate(board.judgmentNotes, nodes);
  const movedTexts = board.texts && translate(board.texts, texts);
  if (overflow || (items === board.items && aiNotes === board.aiNotes &&
      judgmentNotes === board.judgmentNotes && movedTexts === board.texts)) return board;
  return { ...board, items, aiNotes, judgmentNotes, ...(movedTexts && { texts: movedTexts }) };
}
