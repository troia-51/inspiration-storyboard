import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { sameStrokeContent, type Viewport } from '../core/canvasSketchHelpers';
import { buildEraserTrailPath, strokeIntersectsEraserSegment, type EraserTrailSample } from '../core/sketchGeometry';
import type { BoardDocument, RedlineStroke } from '../core/types';
import type { ToolMode } from '../core/workspaceOverlay';

const TRAIL_OPTIONS = { decayTimeMs: 220, decayLength: 14, baseRadius: 5.5 };
const MAX_TRAIL_SAMPLES = 24;

interface EraserControllerOptions {
  board: BoardDocument;
  effectiveTool: ToolMode;
  cameraRef: RefObject<Viewport>;
  clientToWorldExact: (clientX: number, clientY: number) => [number, number];
  clientToLocal: (clientX: number, clientY: number) => [number, number];
  releaseStageCapture: (pointerId: number) => void;
  onDeleteStrokes?: (strokeIds: string[]) => void;
}

export function useEraserController({
  board, effectiveTool, cameraRef, clientToWorldExact, clientToLocal, releaseStageCapture, onDeleteStrokes,
}: EraserControllerOptions) {
  const [pendingEraseIds, setPendingEraseIds] = useState<ReadonlySet<string>>(() => new Set());
  const pendingEraseIdsRef = useRef<Set<string>>(new Set());
  const pendingEraseSnapshotsRef = useRef<Map<string, RedlineStroke>>(new Map());
  const [eraserTrailPath, setEraserTrailPath] = useState('');
  const eraserTrailRef = useRef<EraserTrailSample[]>([]);
  const eraserRafRef = useRef<number | null>(null);
  const eraserState = useRef<{
    pointerId: number;
    boardId: string;
    lastWorld: [number, number];
  } | null>(null);

  const strokesRef = useRef(board.strokes ?? []);
  strokesRef.current = board.strokes ?? [];

  const stopEraserTrailLoop = useCallback(() => {
    if (eraserRafRef.current !== null) {
      window.cancelAnimationFrame(eraserRafRef.current);
      eraserRafRef.current = null;
    }
  }, []);

  const clearPendingErase = useCallback(() => {
    pendingEraseSnapshotsRef.current.clear();
    if (pendingEraseIdsRef.current.size > 0) {
      pendingEraseIdsRef.current = new Set();
      setPendingEraseIds(new Set());
    }
  }, []);

  // Reconcile pending erase marks if board.strokes changes externally (e.g. Undo or another tab)
  useEffect(() => {
    if (pendingEraseIdsRef.current.size === 0) return;
    const liveById = new Map<string, RedlineStroke>();
    for (const st of board.strokes ?? []) liveById.set(st.id, st);
    let changed = false;
    const next = new Set(pendingEraseIdsRef.current);
    for (const id of pendingEraseIdsRef.current) {
      const live = liveById.get(id);
      const snap = pendingEraseSnapshotsRef.current.get(id);
      if (!live || !snap || !sameStrokeContent(live, snap)) {
        next.delete(id);
        pendingEraseSnapshotsRef.current.delete(id);
        changed = true;
      }
    }
    if (changed) {
      pendingEraseIdsRef.current = next;
      setPendingEraseIds(next);
    }
  }, [board.strokes]);

  const scheduleEraserTrailDecay = useCallback(() => {
    if (typeof window === 'undefined' || eraserRafRef.current !== null) return;
    const tick = () => {
      const now = performance.now();
      const nextPath = buildEraserTrailPath(eraserTrailRef.current, now, TRAIL_OPTIONS);
      setEraserTrailPath(nextPath);
      eraserTrailRef.current = eraserTrailRef.current.filter(s => now - s.time < TRAIL_OPTIONS.decayTimeMs);
      if (eraserTrailRef.current.length > 0) {
        eraserRafRef.current = window.requestAnimationFrame(tick);
      } else {
        eraserRafRef.current = null;
      }
    };
    eraserRafRef.current = window.requestAnimationFrame(tick);
  }, []);

  useEffect(() => stopEraserTrailLoop, [stopEraserTrailLoop]);

  const clearEraserPreview = useCallback(() => {
    clearPendingErase();
    eraserTrailRef.current = [];
    setEraserTrailPath('');
    stopEraserTrailLoop();
  }, [clearPendingErase, stopEraserTrailLoop]);

  const cancelEraserDrag = useCallback((): boolean => {
    if (!eraserState.current) return false;
    const pid = eraserState.current.pointerId;
    eraserState.current = null;
    releaseStageCapture(pid);
    clearEraserPreview();
    return true;
  }, [clearEraserPreview, releaseStageCapture]);

  const abortEraser = useCallback(() => {
    if (eraserState.current) {
      releaseStageCapture(eraserState.current.pointerId);
      eraserState.current = null;
    }
    clearEraserPreview();
  }, [clearEraserPreview, releaseStageCapture]);

  function cancelEraserPointer(pointerId: number | undefined) {
    if (eraserState.current && (pointerId === undefined || pointerId === eraserState.current.pointerId)) {
      eraserState.current = null;
      clearEraserPreview();
    }
  }

  const applyEraserSegment = (
    segStart: readonly [number, number],
    segEnd: readonly [number, number],
    restoreMode: boolean,
  ) => {
    const strokes = strokesRef.current;
    if (strokes.length === 0) return;
    let changed = false;
    const next = new Set(pendingEraseIdsRef.current);
    const scale = cameraRef.current.scale;
    for (const st of strokes) {
      if (!strokeIntersectsEraserSegment(st, segStart, segEnd, scale)) continue;
      if (restoreMode) {
        if (next.delete(st.id)) {
          pendingEraseSnapshotsRef.current.delete(st.id);
          changed = true;
        }
      } else {
        if (!next.has(st.id)) {
          next.add(st.id);
          pendingEraseSnapshotsRef.current.set(st.id, st);
          changed = true;
        }
      }
    }
    if (changed) {
      pendingEraseIdsRef.current = next;
      setPendingEraseIds(next);
    }
  };

  function beginEraserDrag(e: PointerEvent<HTMLDivElement>) {
    if (eraserState.current) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const worldPt = clientToWorldExact(e.clientX, e.clientY);
    const [lx, ly] = clientToLocal(e.clientX, e.clientY);
    eraserState.current = { pointerId: e.pointerId, boardId: board.id, lastWorld: worldPt };
    eraserTrailRef.current = [{ x: lx, y: ly, time: performance.now() }];
    applyEraserSegment(worldPt, worldPt, Boolean(e.altKey));
    scheduleEraserTrailDecay();
  }

  function moveEraserDrag(e: PointerEvent<HTMLDivElement>, abortStageGestures: () => void): boolean {
    const drag = eraserState.current;
    if (!drag) return false;
    if (e.pointerId !== drag.pointerId) return true;
    if (effectiveTool !== 'erase' || drag.boardId !== board.id) {
      abortStageGestures();
      return true;
    }
    const worldPt = clientToWorldExact(e.clientX, e.clientY);
    const [lx, ly] = clientToLocal(e.clientX, e.clientY);
    applyEraserSegment(drag.lastWorld, worldPt, Boolean(e.altKey));
    drag.lastWorld = worldPt;
    const now = performance.now();
    eraserTrailRef.current.push({ x: lx, y: ly, time: now });
    if (eraserTrailRef.current.length > MAX_TRAIL_SAMPLES) {
      eraserTrailRef.current = eraserTrailRef.current.slice(-MAX_TRAIL_SAMPLES);
    }
    setEraserTrailPath(buildEraserTrailPath(eraserTrailRef.current, now, TRAIL_OPTIONS));
    scheduleEraserTrailDecay();
    return true;
  }

  function finishEraserDrag(e: PointerEvent<HTMLDivElement>): boolean {
    const drag = eraserState.current;
    if (!drag) return false;
    if (e.pointerId !== drag.pointerId) return true;
    const { boardId, lastWorld } = drag;
    const endWorld = clientToWorldExact(e.clientX, e.clientY);
    applyEraserSegment(lastWorld, endWorld, Boolean(e.altKey));
    const toDelete = [...pendingEraseIdsRef.current];
    eraserState.current = null;
    clearPendingErase();
    if (effectiveTool === 'erase' && boardId === board.id && toDelete.length > 0) {
      onDeleteStrokes?.(toDelete);
    }
    scheduleEraserTrailDecay();
    return true;
  }

  return {
    pendingEraseIds, eraserTrailPath, beginEraserDrag, moveEraserDrag, finishEraserDrag,
    cancelEraserPointer, cancelEraserDrag, abortEraser,
  };
}
