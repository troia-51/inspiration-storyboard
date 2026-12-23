import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {
  computeDropWorldPosition, INBOX_DRAG_THRESHOLD, isPointInsideRect, shouldStartInboxDrag,
} from '../core/inboxDrag';
import type { InboxItem } from '../core/types';
import type { OverlaySurface } from '../core/workspaceOverlay';
import type { CanvasActions } from './StoryboardCanvas';
import { isComposingEvent, isEventOwnedByShell } from './workspaceEvents';

interface InboxDragOptions {
  appShellRef: RefObject<HTMLElement | null>;
  canvasActionsRef: RefObject<Pick<CanvasActions, 'clientToWorld'> | null>;
  activeBoardId: string | null;
  overlayKind: OverlaySurface['kind'];
  editable: boolean;
  isMobile: boolean;
  busy: boolean;
  onPromote: (id: string, position?: { x: number; y: number }) => Promise<void>;
}

export function useInboxDragController({
  appShellRef, canvasActionsRef, activeBoardId, overlayKind, editable, isMobile, busy, onPromote,
}: InboxDragOptions) {
  const [inboxDrag, setInboxDrag] = useState<{
    item: InboxItem;
    attachGhost: React.RefCallback<HTMLDivElement>;
  } | null>(null);
  const cancelInboxDragRef = useRef<(() => void) | null>(null);
  const suppressedInboxPinRef = useRef<string | null>(null);

  const clearSuppressedPin = useCallback(() => {
    suppressedInboxPinRef.current = null;
  }, []);

  useLayoutEffect(() => {
    suppressedInboxPinRef.current = null;
    return () => cancelInboxDragRef.current?.();
  }, [activeBoardId, overlayKind, editable, isMobile, busy]);

  const startInboxDrag = (item: InboxItem, e: React.PointerEvent, panelRect: DOMRect | null) => {
    const shell = appShellRef.current;
    if (!shell || activeBoardId === null || busy || cancelInboxDragRef.current) return;
    if (e.pointerType === 'touch' && !e.isPrimary) return;
    const shellBounds = () => shell.getBoundingClientRect();
    const row = e.currentTarget;
    const fromPin = Boolean((e.target as Element).closest('.sb-pocket-pin'));
    const drag = {
      item, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY,
      clientX: e.clientX, clientY: e.clientY, active: false, panelRect,
    };
    suppressedInboxPinRef.current = null;
    let ghost: HTMLDivElement | null = null;

    // Move only the preview on each pointer sample, leaving the board and its cards untouched.
    function positionGhost() {
      if (!ghost) return;
      const rect = shellBounds();
      ghost.style.left = `${drag.clientX - rect.left}px`;
      ghost.style.top = `${drag.clientY - rect.top}px`;
    }

    function onMove(ev: PointerEvent) {
      if (ev.pointerId !== drag.pointerId) return;
      drag.clientX = ev.clientX;
      drag.clientY = ev.clientY;
      if (!drag.active) {
        // Pin includes the six-pixel boundary in its click tolerance.
        const started = fromPin
          ? Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY) > INBOX_DRAG_THRESHOLD
          : shouldStartInboxDrag(drag.startX, drag.startY, ev.clientX, ev.clientY);
        if (!started) return;
        drag.active = true;
        if (fromPin) suppressedInboxPinRef.current = item.id;
        try {
          row.setPointerCapture?.(drag.pointerId);
        } catch {
          // Window listeners still handle pointers without capture support.
        }
        setInboxDrag({ item, attachGhost: el => { ghost = el; positionGhost(); } });
      }
      ev.preventDefault();
      positionGhost();
    }

    function finish() {
      if (cancelInboxDragRef.current !== finish) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', finish);
      window.removeEventListener('keydown', onEscape, true);
      cancelInboxDragRef.current = null;
      if (row.hasPointerCapture?.(drag.pointerId)) row.releasePointerCapture(drag.pointerId);
      if (drag.active) setInboxDrag(null);
    }

    function onCancel(ev: PointerEvent) {
      if (ev.pointerId === drag.pointerId) finish();
    }

    function onEscape(ev: KeyboardEvent) {
      if (ev.key !== 'Escape' || isComposingEvent(ev)) return;
      if (!isEventOwnedByShell(shell, ev)) return;
      ev.preventDefault();
      ev.stopPropagation();
      finish();
    }

    function onUp(ev: PointerEvent) {
      if (ev.pointerId !== drag.pointerId) return;
      finish();
      const { clientX, clientY } = ev;
      if (!drag.active || isPointInsideRect(clientX, clientY, drag.panelRect) ||
          !isPointInsideRect(clientX, clientY, shellBounds())) return;
      const world = canvasActionsRef.current?.clientToWorld(clientX, clientY);
      if (world) void onPromote(drag.item.id, computeDropWorldPosition(world, drag.item.sourceKind));
    }

    cancelInboxDragRef.current = finish;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', finish);
    window.addEventListener('keydown', onEscape, true);
  };

  const handlePinClick = async (id: string) => {
    // A browser may synthesize a click after pointerup, even on a cancelled drag.
    if (suppressedInboxPinRef.current === id) {
      suppressedInboxPinRef.current = null;
      return;
    }
    await onPromote(id);
  };

  return { inboxDrag, startInboxDrag, handlePinClick, clearSuppressedPin };
}
