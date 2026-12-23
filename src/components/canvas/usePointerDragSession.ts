import { useCallback, useEffect, useRef } from 'react';

interface PointerDragOptions {
  cancelOnBlur?: boolean;
  releaseCapture?: boolean;
  allowMissingCancelId?: boolean;
}

interface PointerDragHandlers {
  onMove: (event: PointerEvent) => void;
  // Runs once after cleanup. Only a matching pointerup supplies a release event.
  onEnd: (release: PointerEvent | null) => void;
}

export function usePointerDragSession({
  cancelOnBlur = true, releaseCapture = true, allowMissingCancelId = false,
}: PointerDragOptions = {}) {
  const activeCleanupRef = useRef<(() => void) | null>(null);
  const isActive = useCallback(() => activeCleanupRef.current !== null, []);
  const abort = useCallback(() => { activeCleanupRef.current?.(); }, []);
  useEffect(() => abort, [abort]);

  function start(
    { pointerId, currentTarget: target }: { pointerId: number; currentTarget: Element },
    { onMove, onEnd }: PointerDragHandlers,
  ) {
    if (isActive()) return false;

    function move(event: PointerEvent) {
      if (event.pointerId === pointerId) onMove(event);
    }
    function up(event: PointerEvent) {
      if (event.pointerId === pointerId) cleanup(event);
    }
    function cancel(event: Event) {
      const id = (event as PointerEvent).pointerId;
      if (id === pointerId || (allowMissingCancelId && id === undefined)) cleanup();
    }
    function cleanup(release: PointerEvent | null = null) {
      if (activeCleanupRef.current !== cleanup) return;
      activeCleanupRef.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      if (cancelOnBlur) window.removeEventListener('blur', abort);
      target.removeEventListener?.('lostpointercapture', cancel);
      try {
        if (releaseCapture && target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
      } catch {
        // Capture may already be gone when the target leaves the board.
      }
      onEnd(release);
    }

    activeCleanupRef.current = cleanup;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    if (cancelOnBlur) window.addEventListener('blur', abort);
    target.addEventListener?.('lostpointercapture', cancel);
    try {
      target.setPointerCapture?.(pointerId);
    } catch {
      // Window listeners still handle the drag when capture is unavailable.
    }
    return true;
  }

  return { start, isActive, abort };
}
