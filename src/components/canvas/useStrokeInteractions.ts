import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { downsampleStrokePoints, isInteractiveSpaceTarget, isShapeTool } from '../../core/canvasSketchHelpers';
import {
  CURATED_SKETCH_INKS,
  buildSketchPath,
  constrainShapeEndpoint,
  deriveStrokeSeed,
  getArrowMidpoint,
  getNormalizedShapeBounds,
  resizeShapePoints,
  translateStrokePoints,
  type ShapeResizeHandle,
} from '../../core/sketchGeometry';
import type { BoardDocument, RedlineStroke, SketchKind } from '../../core/types';
import type { ToolMode } from '../../core/workspaceOverlay';
import { usePointerDragSession } from './usePointerDragSession';

type LiveStroke = Required<Pick<RedlineStroke, 'kind' | 'points' | 'seed' | 'color'>>;
type StagePointer = React.PointerEvent<HTMLDivElement>;

interface StrokeInteractionOptions {
  board: BoardDocument;
  activeBoardIdRef: RefObject<string>;
  activeTool: ToolMode;
  effectiveTool: ToolMode;
  canQuickEdit: boolean;
  overlayOpen: boolean;
  containerRef: RefObject<HTMLDivElement | null>;
  clientToWorld: (clientX: number, clientY: number) => [number, number];
  clientToWorldExact: (clientX: number, clientY: number) => [number, number];
  releaseStageCapture: (pointerId: number) => void;
  setTool: (tool: ToolMode) => void;
  clearEdgeSelection: () => void;
  clearTextSelection: () => void;
  onAddStroke?: (
    points: Array<[number, number]>,
    options?: { kind?: SketchKind; color?: string; width?: number; seed?: number },
  ) => RedlineStroke | null | void;
  onUpdateStroke?: (strokeId: string, patch: { points?: Array<[number, number]>; label?: string }, undoLabel?: string) => void;
}

export function useStrokeInteractions({
  board, activeBoardIdRef, activeTool, effectiveTool, canQuickEdit, overlayOpen, containerRef,
  clientToWorld, clientToWorldExact, releaseStageCapture, setTool, clearEdgeSelection, clearTextSelection,
  onAddStroke, onUpdateStroke,
}: StrokeInteractionOptions) {
  const [activeInk, setActiveInk] = useState<string>(CURATED_SKETCH_INKS[0].hex);
  const [liveStroke, setLiveStroke] = useState<LiveStroke | null>(null);
  const sketchSeedSeqRef = useRef(0);
  const penState = useRef<LiveStroke & { pointerId: number; boardId: string } | null>(null);
  const [selectedStrokeId, setSelectedStrokeId] = useState<string | null>(null);
  const [editingStrokeId, setEditingStrokeId] = useState<string | null>(null);
  const [strokeLabelDraft, setStrokeLabelDraft] = useState('');
  const cancelStrokeEditRef = useRef(false);
  const [draggingStrokeBend, setDraggingStrokeBend] = useState<{ id: string; mid: [number, number] } | null>(null);
  const [draggingStrokeMove, setDraggingStrokeMove] = useState<Pick<RedlineStroke, 'id' | 'points'> | null>(null);
  const [draggingStrokeResize, setDraggingStrokeResize] = useState<{
    id: string;
    handle: ShapeResizeHandle;
    points: [[number, number], [number, number]];
  } | null>(null);
  const { start: startStrokeDrag, abort: abortStrokeDrag, isActive: isDraggingStroke } = usePointerDragSession();

  useEffect(() => {
    setSelectedStrokeId(null);
    setEditingStrokeId(null);
  }, [board.id]);

  useEffect(() => {
    if (activeTool === 'select') return;
    setSelectedStrokeId(null);
    setEditingStrokeId(null);
  }, [activeTool]);

  useEffect(() => {
    if (selectedStrokeId && !board.strokes?.some(s => s.id === selectedStrokeId)) setSelectedStrokeId(null);
    if (editingStrokeId && !board.strokes?.some(s => s.id === editingStrokeId)) setEditingStrokeId(null);
  }, [board.strokes, selectedStrokeId, editingStrokeId]);

  function beginPenDraw(e: StagePointer): boolean {
    if (effectiveTool !== 'pen' && !isShapeTool(effectiveTool)) return false;
    if (penState.current) return true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const pt = clientToWorld(e.clientX, e.clientY);
    const kind: SketchKind = effectiveTool === 'pen' ? 'freehand' : effectiveTool;
    sketchSeedSeqRef.current += 1;
    const seed = deriveStrokeSeed(`${board.id}:${sketchSeedSeqRef.current}:${pt[0]}:${pt[1]}`);
    const pts: Array<[number, number]> = kind === 'freehand' ? [pt] : [pt, pt];
    penState.current = {
      pointerId: e.pointerId,
      boardId: board.id,
      kind,
      seed,
      color: activeInk,
      points: pts,
    };
    setLiveStroke({ kind, points: pts, seed, color: activeInk });
    return true;
  }

  function movePenDraw(e: StagePointer, abortStageGestures: () => void): boolean {
    const pen = penState.current;
    if (!pen) return false;
    if (e.pointerId !== pen.pointerId) return true;
    const expectedTool: ToolMode = pen.kind === 'freehand' ? 'pen' : pen.kind;
    if (effectiveTool !== expectedTool || pen.boardId !== board.id) {
      abortStageGestures();
      return true;
    }
    if (pen.kind === 'freehand') {
      const pt = clientToWorld(e.clientX, e.clientY);
      const pts = pen.points;
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(pt[0] - last[0], pt[1] - last[1]) >= 4) {
        pts.push(pt);
        setLiveStroke({
          kind: 'freehand',
          points: [...pts],
          seed: pen.seed,
          color: pen.color,
        });
      }
    } else {
      const start = pen.points[0];
      const rawEnd = clientToWorldExact(e.clientX, e.clientY);
      const end = constrainShapeEndpoint(pen.kind, start, rawEnd, Boolean(e.shiftKey));
      const roundedEnd: [number, number] = [Math.round(end[0]), Math.round(end[1])];
      pen.points = [start, roundedEnd];
      setLiveStroke({
        kind: pen.kind,
        points: [start, roundedEnd],
        seed: pen.seed,
        color: pen.color,
      });
    }
    return true;
  }

  function finishPenDraw(e: StagePointer): boolean {
    const pen = penState.current;
    if (!pen) return false;
    if (e.pointerId !== pen.pointerId) return true;
    const { points, boardId, kind, seed, color } = pen;
    const expectedTool: ToolMode = kind === 'freehand' ? 'pen' : kind;
    if (kind === 'freehand') {
      const endPt = clientToWorld(e.clientX, e.clientY);
      const last = points[points.length - 1];
      if (!last || Math.hypot(endPt[0] - last[0], endPt[1] - last[1]) >= 4) {
        points.push(endPt);
      }
      penState.current = null;
      setLiveStroke(null);
      if (effectiveTool === expectedTool && boardId === board.id && points.length >= 2) {
        onAddStroke?.(downsampleStrokePoints(points), { color, width: 2.6 });
      }
    } else {
      const start = points[0];
      const rawEnd = clientToWorldExact(e.clientX, e.clientY);
      const end = constrainShapeEndpoint(kind, start, rawEnd, Boolean(e.shiftKey));
      const roundedEnd: [number, number] = [Math.round(end[0]), Math.round(end[1])];
      penState.current = null;
      setLiveStroke(null);
      if (
        effectiveTool === expectedTool &&
        boardId === board.id &&
        Math.hypot(roundedEnd[0] - start[0], roundedEnd[1] - start[1]) >= 6
      ) {
        const created = onAddStroke?.([start, roundedEnd], { kind, seed, color, width: 2.4 });
        if (!onAddStroke || created === null) return true;
        setTool('select');
        clearEdgeSelection();
        clearTextSelection();
        setSelectedStrokeId(created ? created.id : null);
        e.currentTarget.closest<HTMLElement>('.sb-app-shell')?.focus({ preventScroll: true });
      }
    }
    return true;
  }

  function cancelPenPointer(pointerId: number | undefined) {
    if (penState.current && (pointerId === undefined || pointerId === penState.current.pointerId)) {
      penState.current = null;
      setLiveStroke(null);
    }
  }

  const abortPenDraw = useCallback(() => {
    if (penState.current) {
      releaseStageCapture(penState.current.pointerId);
      penState.current = null;
      setLiveStroke(null);
    }
  }, [releaseStageCapture]);

  const beginStrokeLabelEdit = useCallback((stroke: RedlineStroke, source: 'pointer' | 'keyboard') => {
    cancelStrokeEditRef.current = false;
    if (source === 'pointer') setSelectedStrokeId(stroke.id);
    setEditingStrokeId(stroke.id);
    setStrokeLabelDraft(stroke.label ?? '');
  }, []);

  function commitStrokeLabelEdit(strokeId: string, source: 'blur' | 'enter') {
    const cancelled = source === 'blur' && cancelStrokeEditRef.current;
    cancelStrokeEditRef.current = false;
    if (!cancelled) onUpdateStroke?.(strokeId, { label: strokeLabelDraft.trim() });
    setEditingStrokeId(null);
  }

  function cancelStrokeLabelEdit() {
    cancelStrokeEditRef.current = true;
    setEditingStrokeId(null);
  }

  function selectStrokeForDrag(stroke: RedlineStroke, e: React.PointerEvent<SVGElement>) {
    e.stopPropagation();
    e.preventDefault();
    const target = e.currentTarget;
    const shell = containerRef.current?.closest<HTMLElement>('.sb-app-shell') ?? containerRef.current;
    const active = target.ownerDocument.activeElement as HTMLElement | null;
    if (active && active !== shell && typeof active.blur === 'function' &&
        (!shell?.contains(active) || isInteractiveSpaceTarget(active))) {
      active.blur();
    }
    shell?.focus({ preventScroll: true });
    target.ownerDocument.getSelection()?.removeAllRanges();
    setSelectedStrokeId(stroke.id);
    clearEdgeSelection();
  }

  const createStrokeDragHandler = (mode: 'move' | 'bend') => (stroke: RedlineStroke, e: React.PointerEvent<SVGElement>) => {
    if (!canQuickEdit || !onUpdateStroke || overlayOpen || stroke.points.length < 2 || e.button !== 0 || e.isPrimary === false) return;
    if (isDraggingStroke()) return;
    selectStrokeForDrag(stroke, e);

    const { clientX: originX, clientY: originY } = e;
    const dragBoardId = activeBoardIdRef.current;
    const [startWorldX, startWorldY] = clientToWorldExact(originX, originY);
    const originalPoints = stroke.points.slice();
    let moved = false;

    const pointsAt = (ev: PointerEvent): RedlineStroke['points'] => {
      const [wx, wy] = clientToWorldExact(ev.clientX, ev.clientY);
      if (mode === 'bend') return [originalPoints[0], [Math.round(wx), Math.round(wy)], originalPoints[originalPoints.length - 1]];
      return translateStrokePoints(originalPoints, wx - startWorldX, wy - startWorldY);
    };
    startStrokeDrag(e, {
      onMove(ev) {
        if (dragBoardId !== activeBoardIdRef.current) return abortStrokeDrag();
        if (!moved && Math.hypot(ev.clientX - originX, ev.clientY - originY) < 3) return;
        moved = true;
        const points = pointsAt(ev);
        if (mode === 'move') setDraggingStrokeMove({ id: stroke.id, points });
        else setDraggingStrokeBend({ id: stroke.id, mid: points[1] });
      },
      onEnd(ev) {
        setDraggingStrokeMove(null);
        setDraggingStrokeBend(null);
        if (!ev || !moved || dragBoardId !== activeBoardIdRef.current) return;
        const points = pointsAt(ev);
        if (mode === 'bend') {
          onUpdateStroke(stroke.id, { points });
        } else if (points.some(([x, y], i) => x !== originalPoints[i][0] || y !== originalPoints[i][1])) {
          onUpdateStroke(stroke.id, { points }, 'Moved sketch');
        }
      },
    });
  };
  const startStrokeMoveDrag = createStrokeDragHandler('move');
  const startStrokeBendDrag = createStrokeDragHandler('bend');

  const startStrokeResizeDrag = (
    stroke: RedlineStroke,
    handle: ShapeResizeHandle,
    e: React.PointerEvent<SVGElement>,
  ) => {
    if (
      !canQuickEdit ||
      !onUpdateStroke ||
      overlayOpen ||
      (stroke.kind !== 'rect' && stroke.kind !== 'ellipse') ||
      stroke.points.length < 2 ||
      e.button !== 0 ||
      e.isPrimary === false
    ) return;
    if (isDraggingStroke()) return;
    selectStrokeForDrag(stroke, e);

    const { clientX: originX, clientY: originY } = e;
    const dragBoardId = activeBoardIdRef.current;
    const originalPair: [[number, number], [number, number]] = [
      [stroke.points[0][0], stroke.points[0][1]],
      [stroke.points[stroke.points.length - 1][0], stroke.points[stroke.points.length - 1][1]],
    ];
    const originalBounds = getNormalizedShapeBounds(originalPair);
    if (!originalBounds) return;
    const [downWorldX, downWorldY] = clientToWorldExact(originX, originY);
    const grabOffsetX = handle.includes('w')
      ? originalBounds.minX - downWorldX
      : handle.includes('e')
        ? originalBounds.maxX - downWorldX
        : 0;
    const grabOffsetY = handle.includes('n')
      ? originalBounds.minY - downWorldY
      : handle.includes('s')
        ? originalBounds.maxY - downWorldY
        : 0;
    const origNorm: [[number, number], [number, number]] = [
      [Math.round(originalBounds.minX), Math.round(originalBounds.minY)],
      [Math.round(originalBounds.maxX), Math.round(originalBounds.maxY)],
    ];
    let moved = false;

    const resizedAt = (ev: PointerEvent): [[number, number], [number, number]] => {
      const [wx, wy] = clientToWorldExact(ev.clientX, ev.clientY);
      return resizeShapePoints(originalPair, handle, [wx + grabOffsetX, wy + grabOffsetY], {
        shiftKey: Boolean(ev.shiftKey),
      });
    };
    const hasChanged = (next: [[number, number], [number, number]]) =>
      next[0][0] !== origNorm[0][0] ||
      next[0][1] !== origNorm[0][1] ||
      next[1][0] !== origNorm[1][0] ||
      next[1][1] !== origNorm[1][1];

    startStrokeDrag(e, {
      onMove(ev) {
        if (dragBoardId !== activeBoardIdRef.current) return abortStrokeDrag();
        if (!moved && Math.hypot(ev.clientX - originX, ev.clientY - originY) < 2) return;
        moved = true;
        setDraggingStrokeResize({ id: stroke.id, handle, points: resizedAt(ev) });
      },
      onEnd(ev) {
        setDraggingStrokeResize(null);
        if (!ev || dragBoardId !== activeBoardIdRef.current) return;
        const didMove = moved || Math.hypot(ev.clientX - originX, ev.clientY - originY) >= 2;
        if (!didMove) return;
        const nextPoints = resizedAt(ev);
        if (hasChanged(nextPoints)) {
          onUpdateStroke(stroke.id, { points: nextPoints }, 'Resized shape');
        }
      },
    });
  };

  const renderedStrokes = useMemo(
    () =>
      (board.strokes ?? []).flatMap(raw => {
        let st = raw;
        if (draggingStrokeResize?.id === raw.id) {
          st = { ...raw, points: draggingStrokeResize.points };
        } else if (draggingStrokeMove?.id === raw.id) {
          st = { ...raw, points: draggingStrokeMove.points };
        } else if (draggingStrokeBend?.id === raw.id && raw.points.length >= 2) {
          st = { ...raw, points: [raw.points[0], draggingStrokeBend.mid, raw.points[raw.points.length - 1]] };
        }
        const d = buildSketchPath(st);
        const mid = st.kind === 'arrow' ? getArrowMidpoint(st) : null;
        return d ? [{ raw, st, d, mid }] : [];
      }),
    [board.strokes, draggingStrokeResize, draggingStrokeMove, draggingStrokeBend],
  );

  return {
    activeInk, setActiveInk, liveStroke, beginPenDraw, movePenDraw, finishPenDraw, cancelPenPointer, abortPenDraw,
    selectedStrokeId, setSelectedStrokeId, editingStrokeId, strokeLabelDraft, setStrokeLabelDraft,
    beginStrokeLabelEdit, commitStrokeLabelEdit, cancelStrokeLabelEdit,
    draggingStrokeMove, draggingStrokeBend, draggingStrokeResize, renderedStrokes,
    startStrokeMoveDrag, startStrokeBendDrag, startStrokeResizeDrag, abortStrokeDrag, isDraggingStroke,
  };
}
