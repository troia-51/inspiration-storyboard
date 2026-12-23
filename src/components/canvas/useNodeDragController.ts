import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { isCanvasSketchTool, type CardNode, type NodeDragPreview } from '../../core/canvasSketchHelpers';
import type { EdgeNodeBox } from '../../core/edgeRouting';
import { findDropParentTarget, isNodePinned, resolveNodeDragPolicy, type NodeDragPolicy } from '../../core/reparenting';
import type { Connection } from '../../core/types';
import { isConnectTool, type ToolMode } from '../../core/workspaceOverlay';
import { hasOpenHoseContextMenu, isComposingEvent, isEditingTarget, isEventOwnedByShell } from '../workspaceEvents';
import { usePointerDragSession } from './usePointerDragSession';

interface NodeDragOptions {
  boardId: string;
  activeBoardIdRef: RefObject<string>;
  allNodes: readonly CardNode[];
  allNodesRef: RefObject<readonly CardNode[]>;
  nodeBoxes: Record<string, EdgeNodeBox>;
  paintOrder: readonly string[];
  containerRef: RefObject<HTMLDivElement | null>;
  editable: boolean;
  canQuickEdit: boolean;
  overlayOpen: boolean;
  effectiveTool: ToolMode;
  connectFrom: string | null;
  setConnectFrom: (nodeId: string | null) => void;
  setTool: (tool: ToolMode) => void;
  canOpenNote: boolean;
  clearEdgeAndStrokeSelection: () => void;
  userTouchedCameraRef: RefObject<boolean>;
  focusIndexRef: RefObject<number>;
  cancelFocus: () => void;
  cancelBoardFitTimer: () => void;
  clientToWorldExact: (clientX: number, clientY: number) => [number, number];
  onMoveNode: (nodeId: string, x: number, y: number, commit: boolean, boardId?: string) => void;
  onClearDragPreview?: (nodeId: string, boardId: string) => void;
  onReparentNode?: (
    parentId: string,
    childId: string,
    boxes: Readonly<Record<string, EdgeNodeBox>>,
    boardId?: string,
  ) => boolean | void;
  onAddConnection: (fromId: string, toId: string, label?: string, style?: Connection['style']) => void;
  onCompleteConnection?: () => void;
}

export function useNodeDragController({
  boardId, activeBoardIdRef, allNodes, allNodesRef, nodeBoxes, paintOrder, containerRef,
  editable, canQuickEdit, overlayOpen, effectiveTool, connectFrom, setConnectFrom, setTool,
  canOpenNote, clearEdgeAndStrokeSelection, userTouchedCameraRef, focusIndexRef, cancelFocus,
  cancelBoardFitTimer, clientToWorldExact, onMoveNode, onClearDragPreview, onReparentNode,
  onAddConnection, onCompleteConnection,
}: NodeDragOptions) {
  const [dragPreview, setDragPreview] = useState<NodeDragPreview | null>(null);
  const [pinnedHintNodeId, setPinnedHintNodeId] = useState<string | null>(null);
  const pinnedHintTimerRef = useRef<number | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const dropTargetIdRef = useRef<string | null>(null);
  const canDragNodeRef = useRef(false);
  canDragNodeRef.current = canQuickEdit && !overlayOpen;
  const nodeBoxesRef = useRef(nodeBoxes);
  nodeBoxesRef.current = nodeBoxes;
  const paintOrderRef = useRef(paintOrder);
  paintOrderRef.current = paintOrder;
  const dragNodeRef = useRef<NodeDragPolicy & {
    id: string;
    boardId: string;
    sx: number;
    sy: number;
    clearPreview: () => void;
    grabOffsetX: number;
    grabOffsetY: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const { start, abort } = usePointerDragSession({
    releaseCapture: false, allowMissingCancelId: true,
  });

  useLayoutEffect(() => {
    const drag = dragNodeRef.current;
    if (drag && (drag.boardId !== boardId || !allNodes.some(node => node.id === drag.id))) abort();
  }, [boardId, allNodes, abort]);

  const clearPinnedHint = useCallback(() => {
    if (pinnedHintTimerRef.current !== null) window.clearTimeout(pinnedHintTimerRef.current);
    pinnedHintTimerRef.current = null;
    setPinnedHintNodeId(null);
  }, []);

  const showPinnedHint = (id: string) => {
    clearPinnedHint();
    setPinnedHintNodeId(id);
    pinnedHintTimerRef.current = window.setTimeout(clearPinnedHint, 1800);
  };

  useLayoutEffect(() => clearPinnedHint, [boardId, clearPinnedHint]);
  useLayoutEffect(() => {
    if (pinnedHintNodeId === null) return;
    if (!canQuickEdit || overlayOpen || !allNodes.some(node => node.id === pinnedHintNodeId && isNodePinned(node))) {
      clearPinnedHint();
    }
  }, [allNodes, pinnedHintNodeId, canQuickEdit, overlayOpen, clearPinnedHint]);

  const clearDropFeedback = useCallback(() => {
    dropTargetIdRef.current = null;
    setDropTargetId(null);
    setDragPreview(null);
  }, []);

  const cancelActiveNodeDrag = useCallback(() => {
    if (dragNodeRef.current) abort();
    else clearDropFeedback();
  }, [abort, clearDropFeedback]);

  const buildLiveNodeBoxes = (overrideDragged?: { id: string; x: number; y: number }): Record<string, EdgeNodeBox> => {
    const base = nodeBoxesRef.current;
    const boxes: Record<string, EdgeNodeBox> = Object.create(null);
    for (const key in base) {
      if (Object.prototype.hasOwnProperty.call(base, key)) {
        boxes[key] = base[key];
      }
    }
    const root = containerRef.current;
    if (root && typeof root.querySelectorAll === 'function') {
      root.querySelectorAll<HTMLElement>('[data-node-wrapper]').forEach(el => {
        const id = el.dataset?.nodeWrapper;
        if (id && Object.prototype.hasOwnProperty.call(boxes, id) && el.offsetHeight > 0) {
          boxes[id] = { ...boxes[id], height: el.offsetHeight };
        }
      });
    }
    if (overrideDragged && Object.prototype.hasOwnProperty.call(boxes, overrideDragged.id)) {
      boxes[overrideDragged.id] = {
        ...boxes[overrideDragged.id],
        x: overrideDragged.x,
        y: overrideDragged.y,
      };
    }
    return boxes;
  };

  const startNodeDrag = (node: CardNode, e: React.PointerEvent, onTap?: () => void) => {
    suppressClickRef.current = false;
    if (e.button !== 0 || e.ctrlKey || e.isPrimary === false || overlayOpen) return;
    if (effectiveTool === 'pan' || effectiveTool === 'text' || effectiveTool === 'lasso' || isCanvasSketchTool(effectiveTool)) return;
    if (isConnectTool(effectiveTool)) {
      e.stopPropagation();
      suppressClickRef.current = true;
      if (!connectFrom) {
        setConnectFrom(node.id);
      } else if (connectFrom === node.id) {
        setConnectFrom(null);
      } else {
        onAddConnection(connectFrom, node.id, '', effectiveTool === 'connect-dashed' ? 'dashed' : 'curved');
        if (onCompleteConnection) onCompleteConnection();
        else {
          setConnectFrom(null);
          setTool('select');
        }
      }
      return;
    }
    const dragPolicy = resolveNodeDragPolicy(node, { editable, altKey: e.altKey });
    // Read-only notes still need the same tap threshold, without any move commits.
    if (dragPolicy.mode === 'locked' && dragPolicy.reason === 'readonly') {
      if (!canOpenNote || 'sourceKind' in node) return;
    }
    const rawTarget = e.target as HTMLElement | null;
    if (rawTarget?.closest?.('a, button, input, textarea, select, [contenteditable="true"]') &&
        !rawTarget.classList?.contains('sb-judgment-input')) {
      return;
    }
    // Blur any other active text input/textarea before preventDefault blocks native blur
    if (typeof document !== 'undefined') {
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable) &&
        activeEl !== rawTarget
      ) {
        activeEl.blur?.();
      }
    }
    e.stopPropagation();
    e.preventDefault?.();
    clearEdgeAndStrokeSelection();
    if (typeof window !== 'undefined') {
      window.getSelection?.()?.removeAllRanges?.();
    }
    // Ignore secondary pointer grabs while a drag is already active
    if (dragNodeRef.current) return;
    if (dragPolicy.mode === 'drag') clearPinnedHint();

    userTouchedCameraRef.current = true;
    cancelFocus();
    cancelBoardFitTimer();
    focusIndexRef.current = -1;

    const target = e.currentTarget;
    const [downWorldX, downWorldY] = clientToWorldExact(e.clientX, e.clientY);
    let standalonePreview: [number, number] | undefined;
    dragNodeRef.current = {
      ...dragPolicy,
      id: node.id,
      boardId: activeBoardIdRef.current,
      sx: e.clientX,
      sy: e.clientY,
      clearPreview: () => {
        if (onClearDragPreview) return onClearDragPreview(node.id, boardId);
        // Standalone hosts may feed the preview back as the board. Only clear that exact preview.
        if (!standalonePreview || boardId !== activeBoardIdRef.current) return;
        const live = allNodesRef.current.find(n => n.id === node.id);
        if (live && live.x === standalonePreview[0] && live.y === standalonePreview[1] && live.verdict === node.verdict) {
          onMoveNode(node.id, node.x, node.y, false, boardId);
        }
      },
      grabOffsetX: downWorldX - node.x,
      grabOffsetY: downWorldY - node.y,
      moved: false,
    };

    const resolveDropTarget = (
      nodeId: string,
      nextX: number,
      nextY: number,
      clientX: number,
      clientY: number,
      boxes: Readonly<Record<string, EdgeNodeBox>>,
    ) => {
      if (!onReparentNode) return null;
      const base = Object.prototype.hasOwnProperty.call(boxes, nodeId) ? boxes[nodeId] : null;
      if (!base) return null;
      const pointerWorld = clientToWorldExact(clientX, clientY);
      const draggedBox: EdgeNodeBox = { ...base, x: nextX, y: nextY };
      return findDropParentTarget(nodeId, pointerWorld, draggedBox, boxes, paintOrderRef.current);
    };

    const onMove = (ev: PointerEvent) => {
      const d = dragNodeRef.current;
      if (!d) return;
      if (d.boardId !== activeBoardIdRef.current) {
        cancelActiveNodeDrag();
        return;
      }
      if (!d.moved && Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy) > 4) {
        d.moved = true;
        if (d.mode === 'locked') {
          if (d.reason === 'pinned') showPinnedHint(d.id);
          else cancelActiveNodeDrag();
          return;
        }
        if (typeof window !== 'undefined') {
          window.getSelection?.()?.removeAllRanges?.();
        }
      }
      if (d.moved && d.mode === 'drag') {
        const [wx, wy] = clientToWorldExact(ev.clientX, ev.clientY);
        const nextX = Math.round(wx - d.grabOffsetX);
        const nextY = Math.round(wy - d.grabOffsetY);
        setDragPreview({ boardId: d.boardId, nodeId: d.id, x: nextX, y: nextY });
        if (!onClearDragPreview) standalonePreview = [nextX, nextY];
        onMoveNode(d.id, nextX, nextY, false, d.boardId);
        if (!d.allowReparent) return;
        const hoveredParent = resolveDropTarget(d.id, nextX, nextY, ev.clientX, ev.clientY, nodeBoxesRef.current);
        if (hoveredParent !== dropTargetIdRef.current) {
          dropTargetIdRef.current = hoveredParent;
          setDropTargetId(hoveredParent);
        }
      }
    };

    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isComposingEvent(event) || isEditingTarget(event.target)) return;
      const shell = containerRef.current?.closest<HTMLElement>('.sb-app-shell') ?? containerRef.current;
      if (!isEventOwnedByShell(shell, event) || hasOpenHoseContextMenu(shell)) return;
      event.preventDefault();
      event.stopPropagation();
      abort();
    };

    const onEnd = (ev: PointerEvent | null) => {
      window.removeEventListener('keydown', onEscape, true);
      const d = dragNodeRef.current;
      if (!d) return;
      dragNodeRef.current = null;
      if (d.mode === 'drag') clearDropFeedback();
      if (!ev || d.boardId !== activeBoardIdRef.current) {
        suppressClickRef.current = true;
        if (d.mode === 'drag' && d.moved) d.clearPreview();
        return;
      }
      const didMove = d.moved || Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy) > 4;
      if (!didMove) {
        if (onTap) suppressClickRef.current = true;
        onTap?.();
        return;
      }
      if (d.mode === 'locked') {
        if (d.reason === 'pinned' && !d.moved) showPinnedHint(d.id);
        // An uncaptured release outside the card won't send it a trailing click.
        suppressClickRef.current = d.reason === 'readonly' || ev.composedPath().includes(target);
        return;
      }

      suppressClickRef.current = true;
      const liveNode = allNodesRef.current.find(n => n.id === d.id);
      // Only a gesture that started as an Alt adjustment may move a pin.
      const policy = liveNode && resolveNodeDragPolicy(liveNode, {
        editable: canDragNodeRef.current, altKey: !d.allowReparent,
      });
      if (!policy || policy.mode === 'locked') {
        d.clearPreview();
        return;
      }
      const [wx, wy] = clientToWorldExact(ev.clientX, ev.clientY);
      const nextX = Math.round(wx - d.grabOffsetX);
      const nextY = Math.round(wy - d.grabOffsetY);
      if (d.allowReparent && policy.allowReparent && onReparentNode) {
        const liveBoxes = buildLiveNodeBoxes({ id: d.id, x: nextX, y: nextY });
        const targetParentId = resolveDropTarget(d.id, nextX, nextY, ev.clientX, ev.clientY, liveBoxes);
        if (targetParentId) {
          const accepted = onReparentNode(targetParentId, d.id, liveBoxes, d.boardId);
          if (accepted === false) d.clearPreview();
          return;
        }
      }
      onMoveNode(d.id, nextX, nextY, true, d.boardId);
    };

    window.addEventListener('keydown', onEscape, true);
    start(e, { onMove, onEnd });
  };

  return {
    startNodeDrag, cancelActiveNodeDrag, dragNodeRef, suppressClickRef,
    dragPreview, dropTargetId, pinnedHintNodeId,
  };
}
