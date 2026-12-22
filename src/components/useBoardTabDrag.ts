import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { WorkspaceAdapter } from '../api/storageAdapter';
import { orderBoards, reorderBoards } from '../core/boardOrder';
import { isBoardOrder, type SiteConfig, type WorkspaceState } from '../core/types';

interface BoardTabDragOptions {
  editable: boolean;
  isMobile: boolean;
  adapterRef: RefObject<WorkspaceAdapter>;
  workspaceRef: RefObject<WorkspaceState | null>;
  setWorkspace: Dispatch<SetStateAction<WorkspaceState | null>>;
  popToast: (message: string) => void;
  siteQueueRef: RefObject<Promise<void>>;
  confirmedBoardOrderRef: RefObject<string[]>;
  confirmedServerBoardOrderRef: RefObject<string[] | undefined>;
}

export function useBoardTabDrag({
  editable, isMobile, adapterRef, workspaceRef, setWorkspace, popToast,
  siteQueueRef, confirmedBoardOrderRef, confirmedServerBoardOrderRef,
}: BoardTabDragOptions) {
  const [tabDrag, setTabDrag] = useState<{
    slug: string;
    overSlug: string | null;
    side: 'before' | 'after' | null;
  } | null>(null);
  const [siteOrderError, setSiteOrderError] = useState<string | null>(null);
  const boardTabsRef = useRef<HTMLElement | null>(null);
  const tabDragCleanupRef = useRef<(() => void) | null>(null);
  const cancelActiveTabDragRef = useRef<(() => boolean) | null>(null);
  const suppressedTabClickSlugRef = useRef<string | null>(null);
  const orderRevisionRef = useRef(0);

  useEffect(() => {
    return () => {
      tabDragCleanupRef.current?.();
      tabDragCleanupRef.current = null;
      cancelActiveTabDragRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (isMobile || !editable) {
      cancelActiveTabDragRef.current?.();
    }
  }, [isMobile, editable]);

  const commitBoardOrder = useCallback(
    (fromSlug: string, toIndex: number) => {
      const current = workspaceRef.current;
      if (!current || current.mode !== 'local' || current.boards.length < 2) return;
      const reordered = reorderBoards(current.boards, fromSlug, toIndex);
      const nextOrder = reordered.map(b => b.slug);
      const currentOrder = current.boards.map(b => b.slug);
      if (nextOrder.length === currentOrder.length && nextOrder.every((slug, i) => slug === currentOrder[i])) {
        return;
      }

      const payloadOrder = nextOrder.length > 200 ? nextOrder.slice(0, 200) : nextOrder;
      if (!isBoardOrder(payloadOrder)) return;

      const rev = orderRevisionRef.current + 1;
      orderRevisionRef.current = rev;
      const optimisticSite: SiteConfig = { ...current.site, boardOrder: payloadOrder };
      const optimisticWorkspace: WorkspaceState = {
        ...current,
        site: optimisticSite,
        boards: reordered,
      };
      workspaceRef.current = optimisticWorkspace;
      setWorkspace(prev =>
        prev
          ? {
              ...prev,
              site: { ...prev.site, boardOrder: payloadOrder },
              boards: orderBoards(prev.boards, nextOrder),
            }
          : prev,
      );

      const op = async () => {
        try {
          const saved = await adapterRef.current.saveSite({ boardOrder: payloadOrder });
          confirmedServerBoardOrderRef.current = saved.boardOrder;
          const liveBoards = workspaceRef.current?.boards ?? reordered;
          const baseOrder = nextOrder.slice();
          for (const b of liveBoards) {
            if (!baseOrder.includes(b.slug)) baseOrder.push(b.slug);
          }
          confirmedBoardOrderRef.current = baseOrder;
          if (orderRevisionRef.current === rev) {
            if (workspaceRef.current) {
              const nextSite: SiteConfig = { ...workspaceRef.current.site };
              if (saved.boardOrder !== undefined) nextSite.boardOrder = saved.boardOrder;
              else delete nextSite.boardOrder;
              workspaceRef.current = {
                ...workspaceRef.current,
                site: nextSite,
                boards: orderBoards(workspaceRef.current.boards, confirmedBoardOrderRef.current),
              };
            }
            setWorkspace(prev => {
              if (!prev) return prev;
              const nextSite: SiteConfig = { ...prev.site };
              if (saved.boardOrder !== undefined) nextSite.boardOrder = saved.boardOrder;
              else delete nextSite.boardOrder;
              const updated = {
                ...prev,
                site: nextSite,
                boards: orderBoards(prev.boards, confirmedBoardOrderRef.current),
              };
              workspaceRef.current = updated;
              return updated;
            });
            setSiteOrderError(null);
            popToast('Board order saved!');
          }
        } catch (err) {
          if (orderRevisionRef.current === rev) {
            const rollbackOrder = confirmedBoardOrderRef.current;
            const rollbackServerOrder = confirmedServerBoardOrderRef.current;
            if (workspaceRef.current) {
              const nextSite: SiteConfig = { ...workspaceRef.current.site };
              if (rollbackServerOrder !== undefined) nextSite.boardOrder = rollbackServerOrder;
              else delete nextSite.boardOrder;
              workspaceRef.current = {
                ...workspaceRef.current,
                site: nextSite,
                boards: orderBoards(workspaceRef.current.boards, rollbackOrder),
              };
            }
            setWorkspace(prev => {
              if (!prev) return prev;
              const nextSite: SiteConfig = { ...prev.site };
              if (rollbackServerOrder !== undefined) nextSite.boardOrder = rollbackServerOrder;
              else delete nextSite.boardOrder;
              const reverted = {
                ...prev,
                site: nextSite,
                boards: orderBoards(prev.boards, rollbackOrder),
              };
              workspaceRef.current = reverted;
              return reverted;
            });
            setSiteOrderError(err instanceof Error ? err.message : 'Failed to save board order');
          }
        }
      };
      siteQueueRef.current = siteQueueRef.current.then(op, op);
    },
    [adapterRef, confirmedBoardOrderRef, confirmedServerBoardOrderRef, popToast, setWorkspace, siteQueueRef, workspaceRef],
  );

  const persistSiteBoardOrder = useCallback((nextOrder: string[]) => {
    const payloadOrder = nextOrder.length > 200 ? nextOrder.slice(0, 200) : nextOrder;
    if (!isBoardOrder(payloadOrder)) return;
    const rev = orderRevisionRef.current + 1;
    orderRevisionRef.current = rev;
    if (workspaceRef.current) {
      workspaceRef.current = {
        ...workspaceRef.current,
        site: { ...workspaceRef.current.site, boardOrder: payloadOrder },
      };
    }
    setWorkspace(prev =>
      prev ? { ...prev, site: { ...prev.site, boardOrder: payloadOrder } } : prev,
    );
    const op = async () => {
      try {
        const saved = await adapterRef.current.saveSite({ boardOrder: payloadOrder });
        confirmedServerBoardOrderRef.current = saved.boardOrder;
        confirmedBoardOrderRef.current = nextOrder.slice();
        if (orderRevisionRef.current === rev) {
          setWorkspace(prev => {
            if (!prev) return prev;
            const nextSite: SiteConfig = { ...prev.site };
            if (saved.boardOrder !== undefined) nextSite.boardOrder = saved.boardOrder;
            else delete nextSite.boardOrder;
            const updated = { ...prev, site: nextSite };
            workspaceRef.current = updated;
            return updated;
          });
        }
      } catch {
        // Ignore silent site order sync errors here; primary board op handles its own status.
      }
    };
    siteQueueRef.current = siteQueueRef.current.then(op, op);
  }, [adapterRef, confirmedBoardOrderRef, confirmedServerBoardOrderRef, setWorkspace, siteQueueRef, workspaceRef]);

  const startTabDrag = useCallback(
    (boardSlug: string, fromIndex: number, e: React.PointerEvent<HTMLButtonElement>) => {
      suppressedTabClickSlugRef.current = null;
      if (!editable || e.button !== 0 || e.isPrimary === false) return;
      if (tabDragCleanupRef.current !== null) return;
      const current = workspaceRef.current;
      if (!current || current.boards.length < 2) return;
      if (typeof window === 'undefined') return;

      const target = e.currentTarget;
      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      let moved = false;
      let ended = false;

      try {
        target.setPointerCapture?.(pointerId);
      } catch {
        // Ignore synthetic pointer events without an active browser pointer.
      }

      const computeSlot = (clientX: number, clientY: number) => {
        const nav = boardTabsRef.current;
        const liveBoards = workspaceRef.current?.boards ?? current.boards;
        if (!nav || liveBoards.length < 2) {
          return {
            targetIndex: fromIndex,
            overSlug: null as string | null,
            side: null as 'before' | 'after' | null,
          };
        }
        const liveFromIndex = liveBoards.findIndex(b => b.slug === boardSlug);
        if (liveFromIndex < 0) {
          return {
            targetIndex: fromIndex,
            overSlug: null as string | null,
            side: null as 'before' | 'after' | null,
          };
        }
        const tabEls = Array.from(nav.querySelectorAll<HTMLElement>('[data-board-tab-slug]'));
        if (tabEls.length < 2) {
          return {
            targetIndex: liveFromIndex,
            overSlug: null as string | null,
            side: null as 'before' | 'after' | null,
          };
        }

        const firstRect = tabEls[0].getBoundingClientRect();
        const lastRect = tabEls[tabEls.length - 1].getBoundingClientRect();
        const isVertical =
          Math.abs(lastRect.top - firstRect.top) > Math.abs(lastRect.left - firstRect.left) &&
          Math.abs(lastRect.top - firstRect.top) > 4;

        let rawLocalSlot = tabEls.length;
        for (let i = 0; i < tabEls.length; i += 1) {
          const rect = tabEls[i].getBoundingClientRect();
          const pastMid = isVertical
            ? clientY < rect.top + rect.height / 2
            : clientX < rect.left + rect.width / 2;
          if (pastMid) {
            rawLocalSlot = i;
            break;
          }
        }
        const localSlugs = tabEls.map(el => el.getAttribute('data-board-tab-slug') ?? el.dataset?.boardTabSlug ?? '');
        const localFromIdx = localSlugs.indexOf(boardSlug);
        if (localFromIdx < 0) {
          return {
            targetIndex: liveFromIndex,
            overSlug: null as string | null,
            side: null as 'before' | 'after' | null,
          };
        }
        const targetLocalIndex = rawLocalSlot > localFromIdx ? rawLocalSlot - 1 : rawLocalSlot;
        if (targetLocalIndex === localFromIdx) {
          return {
            targetIndex: liveFromIndex,
            overSlug: null as string | null,
            side: null as 'before' | 'after' | null,
          };
        }
        const anchorSlug = rawLocalSlot < localSlugs.length ? localSlugs[rawLocalSlot] : localSlugs[localSlugs.length - 1];
        const anchorGlobalIdx = liveBoards.findIndex(b => b.slug === anchorSlug);
        if (anchorGlobalIdx < 0) {
          return {
            targetIndex: liveFromIndex,
            overSlug: null as string | null,
            side: null as 'before' | 'after' | null,
          };
        }
        const targetGlobalIndex =
          rawLocalSlot < localSlugs.length
            ? (anchorGlobalIdx > liveFromIndex ? anchorGlobalIdx - 1 : anchorGlobalIdx)
            : (anchorGlobalIdx < liveFromIndex ? anchorGlobalIdx + 1 : anchorGlobalIdx);
        return {
          targetIndex: Math.max(0, Math.min(liveBoards.length - 1, targetGlobalIndex)),
          overSlug: anchorSlug,
          side: (rawLocalSlot < localSlugs.length ? 'before' : 'after') as 'before' | 'after',
        };
      };

      const cleanup = () => {
        ended = true;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('blur', onBlurCancel);
        window.removeEventListener('keydown', onKeyDown);
        target.removeEventListener?.('lostpointercapture', onCancel);
        try {
          target.releasePointerCapture?.(pointerId);
        } catch {
          // Ignore if capture was already released or unsupported.
        }
        if (tabDragCleanupRef.current === cleanup) {
          tabDragCleanupRef.current = null;
        }
        if (cancelActiveTabDragRef.current === cancelCurrentDrag) {
          cancelActiveTabDragRef.current = null;
        }
      };

      const cancelCurrentDrag = () => {
        if (ended) return false;
        if (moved) {
          suppressedTabClickSlugRef.current = boardSlug;
        }
        cleanup();
        setTabDrag(null);
        return true;
      };

      const onMove = (ev: PointerEvent) => {
        if (ended || ev.pointerId !== pointerId) return;
        if (ev.pointerType === 'mouse' && ev.buttons === 0) {
          cancelCurrentDrag();
          return;
        }
        if (!moved) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
          moved = true;
        }
        const slot = computeSlot(ev.clientX, ev.clientY);
        setTabDrag({ slug: boardSlug, overSlug: slot.overSlug, side: slot.side });
      };

      const onCancel = (ev?: Event) => {
        if (ended) return;
        const pe = ev as PointerEvent | undefined;
        if (pe && typeof pe.pointerId === 'number' && pe.pointerId !== pointerId) return;
        cleanup();
        setTabDrag(null);
      };

      const onBlurCancel = () => {
        if (ended) return;
        cleanup();
        setTabDrag(null);
      };

      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          cancelCurrentDrag();
        }
      };

      const onUp = (ev: PointerEvent) => {
        if (ended || ev.pointerId !== pointerId) return;
        if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) >= 6) {
          moved = true;
        }
        cleanup();
        setTabDrag(null);
        if (!moved) return;

        suppressedTabClickSlugRef.current = boardSlug;
        const slot = computeSlot(ev.clientX, ev.clientY);
        commitBoardOrder(boardSlug, slot.targetIndex);
      };

      tabDragCleanupRef.current = cleanup;
      cancelActiveTabDragRef.current = cancelCurrentDrag;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('blur', onBlurCancel);
      window.addEventListener('keydown', onKeyDown);
      target.addEventListener?.('lostpointercapture', onCancel);
    },
    [editable, commitBoardOrder, workspaceRef],
  );

  return {
    tabDrag, siteOrderError, boardTabsRef, cancelActiveTabDragRef, suppressedTabClickSlugRef,
    commitBoardOrder, persistSiteBoardOrder, startTabDrag,
  };
}
