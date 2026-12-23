import { roundCoordinate } from './canvasCoordinates';
import type { EdgeNodeBox } from './edgeRouting';
import type { BoardDocument, CanvasNode, CanvasTextItem, RedlineStroke, SketchKind, Verdict } from './types';
import type { ToolMode } from './workspaceOverlay';

export const EMPTY_TEXTS: readonly CanvasTextItem[] = [];
export const MIN_SCALE = 0.35;
export const MIN_FIT_SCALE = 0.05;
export const MAX_SCALE = 1.8;
export const MAX_STROKE_POINTS = 1990;
export const BOARD_PAD_TOP = 80;
export const BOARD_PAD_BOTTOM = 96;

export interface Viewport {
  x: number;
  y: number;
  scale: number;
}

export type ShapeTool = Exclude<SketchKind, 'freehand'>;
export type CardNode = CanvasNode & { verdict?: Verdict };

export function boardContentHeight(height: number) {
  return Math.max(80, height - BOARD_PAD_TOP - BOARD_PAD_BOTTOM);
}

export function isShapeTool(tool: ToolMode): tool is ShapeTool {
  return tool === 'ellipse' || tool === 'rect' || tool === 'arrow';
}

export function isCanvasSketchTool(tool: ToolMode): boolean {
  return tool === 'pen' || isShapeTool(tool) || tool === 'erase';
}

export function sameStrokeContent(a: RedlineStroke, b: RedlineStroke): boolean {
  if (
    a.id !== b.id ||
    (a.kind ?? 'freehand') !== (b.kind ?? 'freehand') ||
    a.seed !== b.seed ||
    a.color !== b.color ||
    a.width !== b.width ||
    a.points.length !== b.points.length
  ) {
    return false;
  }
  for (let i = 0; i < a.points.length; i++) {
    if (a.points[i][0] !== b.points[i][0] || a.points[i][1] !== b.points[i][1]) return false;
  }
  return true;
}

export function getMeasuredHeight(map: Record<string, number>, id: string, fallback: number): number {
  return Object.prototype.hasOwnProperty.call(map, id) ? map[id] : fallback;
}

export function buildBaseNodeBoxes(
  board: Pick<BoardDocument, 'items' | 'aiNotes' | 'judgmentNotes'>,
  measuredHeights: Record<string, number>,
) {
  const nodeBoxes: Record<string, EdgeNodeBox> = Object.create(null);
  const paintOrder: string[] = [];

  function addNodes(nodes: readonly CanvasNode[], kind: EdgeNodeBox['kind'], fallbackHeight: number) {
    for (const { id, x, y, width } of nodes) {
      nodeBoxes[id] = { id, kind, x, y, width, height: getMeasuredHeight(measuredHeights, id, fallbackHeight) };
      paintOrder.push(id);
    }
  }

  addNodes(board.items, 'item', 240);
  addNodes(board.aiNotes, 'ai', 180);
  addNodes(board.judgmentNotes, 'judgment', 140);
  return { nodeBoxes, paintOrder };
}

export function applyBatchDeltaToNodeBoxes(
  baseNodeBoxes: Record<string, EdgeNodeBox>,
  liveBatchDelta: { nodeIds: ReadonlySet<string>; dx: number; dy: number } | null,
) {
  if (!liveBatchDelta || !liveBatchDelta.nodeIds.size) return baseNodeBoxes;
  const boxes: Record<string, EdgeNodeBox> = Object.assign(Object.create(null), baseNodeBoxes);
  for (const id of liveBatchDelta.nodeIds) {
    const box = baseNodeBoxes[id];
    if (!box) continue;
    boxes[id] = {
      ...box,
      x: roundCoordinate(box.x + liveBatchDelta.dx),
      y: roundCoordinate(box.y + liveBatchDelta.dy),
    };
  }
  return boxes;
}

export interface NodeDragPreview {
  boardId: string;
  nodeId: string;
  x: number;
  y: number;
}

export function applyDragPreviewToNodeBoxes(
  baseNodeBoxes: Record<string, EdgeNodeBox>,
  boardId: string,
  preview: NodeDragPreview | null,
) {
  if (!preview || preview.boardId !== boardId) return baseNodeBoxes;
  const { nodeId, x, y } = preview;
  if (!Object.hasOwn(baseNodeBoxes, nodeId) || !Number.isFinite(x) || !Number.isFinite(y)) return baseNodeBoxes;
  const box = baseNodeBoxes[nodeId];
  if (box.x === x && box.y === y) return baseNodeBoxes;
  const boxes: Record<string, EdgeNodeBox> = Object.assign(Object.create(null), baseNodeBoxes);
  boxes[nodeId] = { ...box, x, y };
  return boxes;
}

export function downsampleStrokePoints(points: Array<[number, number]>): Array<[number, number]> {
  if (points.length <= MAX_STROKE_POINTS) return points;
  const out: Array<[number, number]> = [points[0]];
  const innerCount = MAX_STROKE_POINTS - 2;
  const step = (points.length - 2) / innerCount;
  for (let i = 1; i <= innerCount; i++) {
    out.push(points[Math.min(points.length - 2, Math.round(i * step))]);
  }
  out.push(points[points.length - 1]);
  return out;
}

export function isInteractiveSpaceTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = (el.tagName || '').toUpperCase();
  if (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    tag === 'BUTTON' ||
    tag === 'A' ||
    tag === 'SUMMARY' ||
    tag.startsWith('HOSE-') ||
    Boolean(el.isContentEditable)
  ) {
    return true;
  }
  if (typeof el.getAttribute === 'function') {
    const role = el.getAttribute('role');
    if (role === 'button' || role === 'switch' || role === 'tab' || role === 'link') return true;
  }
  if (typeof el.closest === 'function') {
    return Boolean(el.closest('button, a, input, textarea, select, [role="button"], .sb-toolbar'));
  }
  return false;
}

export function computeNodeSignatures(board: Pick<BoardDocument, 'items' | 'aiNotes' | 'judgmentNotes'>) {
  const map = new Map<string, string>();
  for (const item of board.items) {
    const vault = item.vaultLink ? [item.vaultLink.path, ...item.tags.slice(0, 3)].join('\0') : '';
    map.set(
      item.id,
      `i:${item.width}\0${item.title}\0${item.description ?? ''}\0${item.notes ?? ''}\0${item.thumbnailAsset ?? ''}\0${item.verdict ?? ''}\0${vault}`,
    );
  }
  for (const note of board.aiNotes) {
    const b = note.breakdown;
    const bSig =
      b.sourceKind === 'x'
        ? `x\0${b.problem}\0${b.tradeoff}\0${b.agentPattern}\0${b.boundary}\0${b.openQuestion ?? ''}`
        : b.sourceKind === 'pinterest'
          ? `p\0${b.layout}\0${b.palette}\0${b.typography}\0${b.whyItWorks}`
          : b.sourceKind === 'github'
            ? `g\0${b.purpose}\0${b.replaces}\0${b.whenToUse}\0${b.friction}`
            : `o\0${b.keyTakeaway}\0${b.tradeoff}\0${b.whenToUse}`;
    map.set(
      note.id,
      `a:${note.width}\0${note.title ?? ''}\0${note.commentary ?? ''}\0${bSig}\0${note.verdict ?? ''}`,
    );
  }
  for (const note of board.judgmentNotes) {
    map.set(note.id, `j:${note.width}\0${note.text}\0${note.verdict ?? ''}`);
  }
  return map;
}
