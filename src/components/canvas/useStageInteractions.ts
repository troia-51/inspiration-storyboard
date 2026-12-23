import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { isInteractiveSpaceTarget } from '../../core/canvasSketchHelpers';
import { DEFAULT_FREE_TEXT_COLOR, type BoardDocument, type CanvasItem } from '../../core/types';
import { isConnectTool, type ToolMode } from '../../core/workspaceOverlay';
import type { useCanvasCamera } from '../useCanvasCamera';
import type { useEraserController } from '../useEraserController';
import type { FreeTextControllerHandle } from '../useFreeTextController';
import type { LassoControllerHandle } from '../useLassoController';
import { isComposingEvent, isEditingTarget, isEventOwnedByShell } from '../workspaceEvents';
import type { useEdgeInteractions } from './useEdgeInteractions';
import type { useNodeDragController } from './useNodeDragController';
import type { useStrokeInteractions } from './useStrokeInteractions';

interface StageToolOptions {
  containerRef: RefObject<HTMLDivElement | null>;
  overlayOpen: boolean;
  controlledTool?: ToolMode;
  controlledConnectFrom?: string | null;
  onSetTool?: (tool: ToolMode) => void;
  onToggleTool?: (tool: Exclude<ToolMode, 'select'>) => void;
  onSetConnectFrom?: (nodeId: string | null) => void;
}

// Resolve the temporary Space override before the individual tool controllers run.
export function useStageTools({
  containerRef, overlayOpen, controlledTool, controlledConnectFrom, onSetTool, onToggleTool, onSetConnectFrom,
}: StageToolOptions) {
  const [internalTool, setInternalTool] = useState<ToolMode>('select');
  const [internalConnectFrom, setInternalConnectFrom] = useState<string | null>(null);
  const [spacePanning, setSpacePanning] = useState(false);
  const activeTool = controlledTool ?? internalTool;
  const effectiveTool: ToolMode = spacePanning ? 'pan' : activeTool;
  const connectFrom = controlledConnectFrom !== undefined ? controlledConnectFrom : internalConnectFrom;

  const setTool = useCallback(
    (next: ToolMode) => {
      if (onSetTool) onSetTool(next);
      else {
        setInternalTool(prev => {
          if (!isConnectTool(next) || next !== prev) setInternalConnectFrom(null);
          return next;
        });
      }
    },
    [onSetTool],
  );

  const toggleTool = useCallback(
    (target: Exclude<ToolMode, 'select'>) => {
      if (onToggleTool) onToggleTool(target);
      else {
        setInternalTool(prev => (prev === target ? 'select' : target));
        setInternalConnectFrom(null);
      }
    },
    [onToggleTool],
  );

  const setConnectFrom = useCallback(
    (nodeId: string | null) => {
      if (onSetConnectFrom) onSetConnectFrom(nodeId);
      else setInternalConnectFrom(nodeId);
    },
    [onSetConnectFrom],
  );

  // Space-hold temporary pan (respecting focused buttons, text fields, and external Obsidian panes)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isComposingEvent(e)) return;
      if (e.code !== 'Space' && e.key !== ' ') return;
      if (overlayOpen || isInteractiveSpaceTarget(e.target)) return;
      const stage = containerRef.current;
      const shell = (stage?.closest?.('.sb-app-shell') as HTMLElement | null) ?? stage;
      if (!isEventOwnedByShell(shell, e)) return;
      e.preventDefault();
      if (!e.repeat) setSpacePanning(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') setSpacePanning(false);
    };
    const onBlur = () => setSpacePanning(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [containerRef, overlayOpen]);

  // Pan, pen and eraser gestures all use the stage for pointer capture.
  const releaseStageCapture = useCallback((pointerId: number | null) => {
    if (pointerId === null) return;
    try {
      containerRef.current?.releasePointerCapture?.(pointerId);
    } catch {
      // Ignore if capture was already released or unavailable in synthetic tests
    }
  }, [containerRef]);

  return { activeTool, effectiveTool, connectFrom, setTool, toggleTool, setConnectFrom, releaseStageCapture };
}

interface StageInteractionOptions {
  board: BoardDocument;
  editable: boolean;
  canQuickEdit: boolean;
  effectiveTool: ToolMode;
  overlayOpen: boolean;
  containerRef: RefObject<HTMLDivElement | null>;
  freeTextRef: RefObject<FreeTextControllerHandle | null>;
  userTouchedCameraRef: RefObject<boolean>;
  camera: Pick<ReturnType<typeof useCanvasCamera>,
    'cameraRef' | 'cancelFocus' | 'focusIndexRef' | 'commitCamera' | 'clientToWorldExact'>;
  lasso: Pick<LassoControllerHandle, 'beginDraw' | 'abortGesture'>;
  eraser: Pick<ReturnType<typeof useEraserController>,
    'beginEraserDrag' | 'moveEraserDrag' | 'finishEraserDrag' | 'cancelEraserPointer' | 'abortEraser'>;
  edges: Pick<ReturnType<typeof useEdgeInteractions>,
    'selectedEdgeId' | 'setSelectedEdgeId' | 'beginEdgeEdit' | 'isDraggingEdge' | 'abortEdgeDrag'>;
  strokes: Pick<ReturnType<typeof useStrokeInteractions>,
    'selectedStrokeId' | 'setSelectedStrokeId' | 'beginStrokeLabelEdit' | 'isDraggingStroke' | 'abortStrokeDrag' |
    'beginPenDraw' | 'movePenDraw' | 'finishPenDraw' | 'cancelPenPointer' | 'abortPenDraw'>;
  nodeDrag: Pick<ReturnType<typeof useNodeDragController>, 'suppressClickRef' | 'cancelActiveNodeDrag'>;
  releaseStageCapture: (pointerId: number | null) => void;
  setConnectFrom: (nodeId: string | null) => void;
  onSelectItem: (item: CanvasItem | null) => void;
  onDeleteConnection: (connId: string) => void;
  onDeleteStrokes?: (strokeIds: string[]) => void;
}

export function useStageInteractions({
  board, editable, canQuickEdit, effectiveTool, overlayOpen, containerRef, freeTextRef, userTouchedCameraRef,
  camera, lasso, eraser, edges, strokes, nodeDrag, releaseStageCapture, setConnectFrom,
  onSelectItem, onDeleteConnection, onDeleteStrokes,
}: StageInteractionOptions) {
  const { cameraRef, cancelFocus, focusIndexRef, commitCamera, clientToWorldExact } = camera;
  const { abortGesture: abortLassoGesture } = lasso;
  const { beginEraserDrag, moveEraserDrag, finishEraserDrag, cancelEraserPointer, abortEraser } = eraser;
  const { selectedEdgeId, setSelectedEdgeId, beginEdgeEdit, isDraggingEdge, abortEdgeDrag } = edges;
  const {
    selectedStrokeId, setSelectedStrokeId, beginStrokeLabelEdit, isDraggingStroke, abortStrokeDrag,
    beginPenDraw, movePenDraw, finishPenDraw, cancelPenPointer, abortPenDraw,
  } = strokes;
  const { suppressClickRef, cancelActiveNodeDrag } = nodeDrag;
  const panState = useRef<{
    active: boolean;
    pointerId: number | null;
    sx: number;
    sy: number;
    lastX: number;
    lastY: number;
  }>({
    active: false,
    pointerId: null,
    sx: 0,
    sy: 0,
    lastX: 0,
    lastY: 0,
  });

  const abortStageGestures = useCallback(() => {
    abortLassoGesture();
    freeTextRef.current?.abortGesture();
    abortEdgeDrag();
    abortStrokeDrag();
    abortPenDraw();
    abortEraser();
    if (panState.current.active) {
      releaseStageCapture(panState.current.pointerId);
    }
    panState.current.active = false;
    panState.current.pointerId = null;
    cancelActiveNodeDrag();
  }, [abortEraser, abortLassoGesture, abortEdgeDrag, abortStrokeDrag, abortPenDraw, cancelActiveNodeDrag, releaseStageCapture]);

  useLayoutEffect(() => () => {
    abortEdgeDrag();
    abortStrokeDrag();
  }, [canQuickEdit, board.id, overlayOpen]);

  // Abort unfinished gestures whenever tool, active board, or overlay changes
  useEffect(() => {
    abortStageGestures();
    if (overlayOpen) suppressClickRef.current = false;
  }, [effectiveTool, board.id, overlayOpen, abortStageGestures]);

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    cancelFocus();
    if (e.button !== 0 || e.isPrimary === false) return;

    const isCanvasBg = e.target === e.currentTarget || (e.target as HTMLElement).dataset?.canvasBg === 'true';
    const freeText = freeTextRef.current;
    if (effectiveTool === 'lasso') {
      if (!editable || overlayOpen || freeText?.isComposing()) return;
      userTouchedCameraRef.current = true;
      freeText?.clearSelection();
      onSelectItem(null);
      setSelectedEdgeId(null);
      setSelectedStrokeId(null);
      lasso.beginDraw(e);
      return;
    }
    if (effectiveTool === 'text') {
      if (isCanvasBg && editable && !overlayOpen) {
        if (freeText?.isComposing?.()) return;
        e.stopPropagation();
        e.preventDefault();
        const pt = clientToWorldExact(e.clientX, e.clientY);
        freeText?.beginCreateAt(pt, DEFAULT_FREE_TEXT_COLOR);
      }
      return;
    }
    if (isCanvasBg) {
      if (freeText?.isEditing()) {
        if (freeText.isComposing?.()) return;
        e.stopPropagation();
        e.preventDefault();
        freeText.finishEditing();
        return;
      }
      freeText?.clearSelection();
    }

    if (effectiveTool === 'erase' && editable) {
      beginEraserDrag(e);
      return;
    }

    if (editable && beginPenDraw(e)) return;

    if (effectiveTool !== 'pan') {
      if (!isCanvasBg) return;
      setSelectedEdgeId(null);
      setSelectedStrokeId(null);
    }
    if (panState.current.active) return;

    e.currentTarget.setPointerCapture?.(e.pointerId);
    userTouchedCameraRef.current = true;
    focusIndexRef.current = -1;
    suppressClickRef.current = false;
    panState.current = {
      active: true,
      pointerId: e.pointerId,
      sx: e.clientX,
      sy: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
    };
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (moveEraserDrag(e, abortStageGestures)) return;
    if (movePenDraw(e, abortStageGestures)) return;

    if (!panState.current.active || e.pointerId !== panState.current.pointerId) return;
    const dx = e.clientX - panState.current.lastX;
    const dy = e.clientY - panState.current.lastY;
    panState.current.lastX = e.clientX;
    panState.current.lastY = e.clientY;
    if (dx !== 0 || dy !== 0) {
      commitCamera(
        {
          scale: cameraRef.current.scale,
          x: cameraRef.current.x + dx,
          y: cameraRef.current.y + dy,
        },
        'gesture',
      );
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (finishEraserDrag(e)) return;
    if (finishPenDraw(e)) return;

    if (!panState.current.active || e.pointerId !== panState.current.pointerId) return;
    const finalDx = e.clientX - panState.current.lastX;
    const finalDy = e.clientY - panState.current.lastY;
    const moved = Math.hypot(e.clientX - panState.current.sx, e.clientY - panState.current.sy);
    panState.current.active = false;
    panState.current.pointerId = null;
    if (finalDx !== 0 || finalDy !== 0) {
      commitCamera(
        {
          scale: cameraRef.current.scale,
          x: cameraRef.current.x + finalDx,
          y: cameraRef.current.y + finalDy,
        },
        'gesture',
      );
    }
    if (moved >= 4) {
      suppressClickRef.current = true;
    } else if (effectiveTool !== 'pan') {
      onSelectItem(null);
      setConnectFrom(null);
    }
  };

  const handleStagePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    cancelEraserPointer(e.pointerId);
    cancelPenPointer(e.pointerId);
    if (panState.current.active && (e.pointerId === undefined || e.pointerId === panState.current.pointerId)) {
      panState.current.active = false;
      panState.current.pointerId = null;
    }
  };

  const handleWorldPointerDownCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.isPrimary === false) return;
    if (!(e.target as Element | null)?.closest?.('.sb-node-pos, .sb-edges-svg, .sb-strokes-svg')) return;
    // Note inputs and link controls stop bubbling. Claim their pointer before they can edit or navigate.
    if (effectiveTool === 'lasso') return handleStagePointerDown(e);
    if (freeTextRef.current?.isEditing() || effectiveTool === 'text') {
      suppressClickRef.current = true;
      // A node drag would reset click suppression and could open a note on pointerup.
      e.stopPropagation();
    }
    freeTextRef.current?.clearSelection();
  };

  const consumeSuppressedClick = () => {
    if (!suppressClickRef.current) return false;
    suppressClickRef.current = false;
    return true;
  };

  // Excalidraw keyboard workflow on selected connector / arrow: Enter to type label, Backspace/Delete to remove, Esc to deselect
  useEffect(() => {
    if (overlayOpen || !editable || effectiveTool !== 'select' || (!selectedEdgeId && !selectedStrokeId)) return;
    const ownsKey = (e: KeyboardEvent) => {
      const shell = containerRef.current?.closest<HTMLElement>('.sb-app-shell') ?? containerRef.current;
      return isEventOwnedByShell(shell, e) && !isEditingTarget(e.target) && !isComposingEvent(e);
    };
    const onDragKeyDown = (e: KeyboardEvent) => {
      const cancelDrag = isDraggingStroke() ? abortStrokeDrag : isDraggingEdge() ? abortEdgeDrag : null;
      if (!cancelDrag || !ownsKey(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelDrag();
      } else if (e.key === 'Enter' || e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (isDraggingStroke() || isDraggingEdge() || !ownsKey(e)) return;
      if (e.key === 'Escape') {
        setSelectedEdgeId(null);
        setSelectedStrokeId(null);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        if (selectedEdgeId) {
          const edge = board.connections.find(c => c.id === selectedEdgeId);
          if (edge) beginEdgeEdit(edge);
        } else if (selectedStrokeId) {
          const st = (board.strokes ?? []).find(s => s.id === selectedStrokeId && s.kind === 'arrow');
          if (st) beginStrokeLabelEdit(st, 'keyboard');
        }
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        if (selectedEdgeId) {
          onDeleteConnection(selectedEdgeId);
          setSelectedEdgeId(null);
        } else if (selectedStrokeId) {
          onDeleteStrokes?.([selectedStrokeId]);
          setSelectedStrokeId(null);
        }
      }
    };
    window.addEventListener('keydown', onDragKeyDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onDragKeyDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [
    overlayOpen, editable, effectiveTool, selectedEdgeId, selectedStrokeId,
    board.connections, board.strokes, onDeleteConnection, onDeleteStrokes, beginEdgeEdit,
    beginStrokeLabelEdit, isDraggingStroke, isDraggingEdge, abortStrokeDrag, abortEdgeDrag,
  ]);

  return {
    handleStagePointerDown, handleStagePointerMove, handleStagePointerUp, handleStagePointerCancel,
    handleWorldPointerDownCapture, consumeSuppressedClick, abortStageGestures,
  };
}
