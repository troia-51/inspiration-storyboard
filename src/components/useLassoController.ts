import { useCallback, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { roundCoordinate } from '../core/canvasCoordinates';
import type { EdgeNodeBox } from '../core/edgeRouting';
import {
  collectLassoCandidates, computeSelectionBounds, hitTestLassoPolygon, isEmptySelection, pruneSelectionToBoard,
  type LassoInteraction, type LassoRect, type LassoSelectionTarget,
} from '../core/lassoSelection';
import type { BoardDocument } from '../core/types';
import type { ToolMode } from '../core/workspaceOverlay';

export interface LassoControllerHandle {
  beginDraw: (e: PointerEvent) => void;
  beginDragSelection: (e: PointerEvent) => void;
  clearSelection: () => boolean;
  abortGesture: () => void;
  isActive: () => boolean;
  isSelected: (kind: 'node' | 'text', id: string) => boolean;
}

interface LassoControllerOptions {
  board: BoardDocument;
  nodeBoxes: Record<string, EdgeNodeBox>;
  worldRef: RefObject<HTMLElement | null>;
  editable: boolean;
  effectiveTool: ToolMode;
  overlayOpen: boolean;
  clientToWorldExact: (clientX: number, clientY: number) => [number, number];
  onTranslateSelection?: (target: LassoSelectionTarget, dx: number, dy: number, boardId: string) => void;
}

type Gesture = Extract<LassoInteraction, { mode: 'drawing' | 'dragging' }>;
const idle: LassoInteraction = { mode: 'idle' };

export function useLassoController({
  board, nodeBoxes, worldRef, editable, effectiveTool, overlayOpen, clientToWorldExact, onTranslateSelection,
}: LassoControllerOptions) {
  const enabled = editable && !overlayOpen && effectiveTool === 'lasso';
  const [interaction, renderInteraction] = useState<LassoInteraction>(idle);
  const interactionRef = useRef<LassoInteraction>(idle);
  const cleanupRef = useRef<(() => void) | null>(null);
  const [textRects, setTextRects] = useState<ReadonlyMap<string, LassoRect>>();

  // Read unscaled dimensions only when text or the tool changes, never on a drag frame.
  useLayoutEffect(() => {
    if (!enabled || !board.texts?.length) {
      setTextRects(undefined);
      return;
    }
    const texts = new Map(board.texts.map(item => [item.id, item]));
    const rects = new Map<string, LassoRect>();
    worldRef.current?.querySelectorAll<HTMLElement>('[data-free-text-id]').forEach(el => {
      const item = texts.get(el.dataset.freeTextId ?? '');
      const width = el.offsetWidth, height = el.offsetHeight;
      if (item && width && height) rects.set(item.id, { x: item.x, y: item.y, width, height });
    });
    setTextRects(rects);
  }, [enabled, board.id, board.texts, worldRef]);

  const candidates = useMemo(() => enabled ? collectLassoCandidates(board, nodeBoxes, textRects) : null,
    [enabled, board, nodeBoxes, textRects]);
  const latest = useRef({ candidates, onTranslateSelection });
  useLayoutEffect(() => {
    latest.current = { candidates, onTranslateSelection };
  }, [candidates, onTranslateSelection]);

  // Window events may arrive in the same React batch, including the final move and release.
  const setInteraction = useCallback((next: LassoInteraction) => {
    interactionRef.current = next;
    renderInteraction(next);
  }, []);

  const clearSelection = useCallback(() => {
    if (interactionRef.current.mode === 'idle') return false;
    cleanupRef.current?.();
    setInteraction(idle);
    return true;
  }, [setInteraction]);

  const abortGesture = useCallback(() => {
    const current = interactionRef.current;
    cleanupRef.current?.();
    if (current.mode === 'drawing') setInteraction(idle);
    if (current.mode === 'dragging') setInteraction({ mode: 'selected', target: current.target });
  }, [setInteraction]);

  useLayoutEffect(() => {
    clearSelection();
    return () => cleanupRef.current?.();
  }, [board.id, enabled, clearSelection]);

  useLayoutEffect(() => {
    const current = interactionRef.current;
    if (current.mode !== 'selected' && current.mode !== 'dragging') return;
    const target = pruneSelectionToBoard(board, current.target);
    if (isEmptySelection(target)) clearSelection();
    else if (target !== current.target) setInteraction({ ...current, target });
  }, [board, clearSelection, setInteraction]);

  function startGesture(e: PointerEvent, initial: Gesture) {
    const { pointerId, currentTarget, clientX, clientY } = e;
    const view = currentTarget.ownerDocument.defaultView ?? window;
    const boardId = board.id;
    e.stopPropagation();
    e.preventDefault();
    currentTarget.closest<HTMLElement>('.sb-app-shell')?.focus({ preventScroll: true });
    setInteraction(initial);

    function sample(event: globalThis.PointerEvent, current: Gesture): Gesture {
      const point = clientToWorldExact(event.clientX, event.clientY);
      if (current.mode === 'drawing') {
        const last = current.points[current.points.length - 1];
        if (Math.hypot(point[0] - last[0], point[1] - last[1]) < 2) return current;
        return { ...current, points: [...current.points, point] };
      }
      const moved = current.moved || Math.hypot(event.clientX - clientX, event.clientY - clientY) >= 4;
      const dx = roundCoordinate(point[0] - current.startWorld[0]);
      const dy = roundCoordinate(point[1] - current.startWorld[1]);
      return { ...current, delta: [dx, dy], moved };
    }
    const onMove = (event: globalThis.PointerEvent) => {
      const current = interactionRef.current;
      if (event.pointerId !== pointerId || (current.mode !== 'drawing' && current.mode !== 'dragging')) return;
      const next = sample(event, current);
      if (next !== current) setInteraction(next);
    };
    const onUp = (event: globalThis.PointerEvent) => {
      const current = interactionRef.current;
      if (event.pointerId !== pointerId || (current.mode !== 'drawing' && current.mode !== 'dragging')) return;
      const end = sample(event, current);
      cleanup();
      const { candidates, onTranslateSelection } = latest.current;
      if (!candidates) return setInteraction(idle);
      if (end.mode === 'drawing') {
        const target = hitTestLassoPolygon(end.points, candidates);
        setInteraction(isEmptySelection(target) ? idle : { mode: 'selected', target });
      } else {
        setInteraction({ mode: 'selected', target: end.target });
        if (end.moved) onTranslateSelection?.(end.target, end.delta[0], end.delta[1], boardId);
      }
    };
    const onCancel = (event: Event) => {
      if ('pointerId' in event && event.pointerId !== pointerId) return;
      abortGesture();
    };
    function cleanup() {
      cleanupRef.current = null;
      view.removeEventListener('pointermove', onMove);
      view.removeEventListener('pointerup', onUp);
      view.removeEventListener('pointercancel', onCancel);
      view.removeEventListener('blur', onCancel);
      currentTarget.removeEventListener('lostpointercapture', onCancel);
      try {
        if (currentTarget.hasPointerCapture?.(pointerId)) currentTarget.releasePointerCapture(pointerId);
      } catch {
        // The pointer or its view can disappear during a board switch.
      }
    }
    cleanupRef.current = cleanup;
    view.addEventListener('pointermove', onMove);
    view.addEventListener('pointerup', onUp);
    view.addEventListener('pointercancel', onCancel);
    view.addEventListener('blur', onCancel);
    currentTarget.addEventListener('lostpointercapture', onCancel);
    try {
      currentTarget.setPointerCapture?.(pointerId);
    } catch {
      // The window listeners also work when the host does not support capture.
    }
  }

  function canBegin(e: PointerEvent) {
    return enabled && e.button === 0 && e.isPrimary !== false && !cleanupRef.current;
  }

  function beginDraw(e: PointerEvent) {
    if (!canBegin(e)) return;
    startGesture(e, {
      mode: 'drawing', pointerId: e.pointerId, points: [clientToWorldExact(e.clientX, e.clientY)],
    });
  }

  function beginDragSelection(e: PointerEvent) {
    const current = interactionRef.current;
    if (!canBegin(e) || current.mode !== 'selected') return;
    startGesture(e, {
      mode: 'dragging', pointerId: e.pointerId, target: current.target,
      startWorld: clientToWorldExact(e.clientX, e.clientY), delta: [0, 0], moved: false,
    });
  }

  const target = 'target' in interaction ? interaction.target : null;
  const previewTarget = useMemo(() => {
    if (interaction.mode !== 'drawing' || !candidates || interaction.points.length < 3) return null;
    return hitTestLassoPolygon(interaction.points, candidates);
  }, [interaction, candidates]);
  const highlighted = target ?? previewTarget;
  const selectedNodeIds = useMemo<ReadonlySet<string>>(() => new Set(highlighted?.nodeIds), [highlighted]);
  const selectedTextIds = useMemo<ReadonlySet<string>>(() => new Set(highlighted?.textIds), [highlighted]);
  const delta = interaction.mode === 'dragging' && interaction.moved ? interaction.delta : undefined;
  const liveBatchDelta = delta
    ? { nodeIds: selectedNodeIds, textIds: selectedTextIds, dx: delta[0], dy: delta[1] } : null;
  const selectionBounds = target && candidates ? computeSelectionBounds(target, candidates, delta) : null;
  const handle: LassoControllerHandle = {
    beginDraw, beginDragSelection, clearSelection, abortGesture,
    isActive: () => interactionRef.current.mode !== 'idle',
    isSelected: (kind, id) => (kind === 'node' ? selectedNodeIds : selectedTextIds).has(id),
  };
  return { ...handle, interaction, liveBatchDelta, selectionBounds, selectedNodeIds, selectedTextIds };
}
