import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { WorkspaceAdapter } from '../api/storageAdapter';
import { computeSmartCenterPlacement } from '../core/inboxDrag';
import { isObsidianLocalLink } from '../core/obsidianLinkParser';
import { addVaultLinkItem } from '../core/store';
import type { BoardDocument, InboxItem, WorkspaceState } from '../core/types';
import type { OverlaySurface, WorkspaceInteractionAction } from '../core/workspaceOverlay';
import type { useBoardPersistence } from './useBoardPersistence';
import { fileToDataUrl, useCanvasPaste } from './useCanvasPaste';

interface InboxCaptureOptions extends Pick<ReturnType<typeof useBoardPersistence>,
  'withSavedBoard' | 'adoptBoard' | 'mutateBoardById'
> {
  adapter: WorkspaceAdapter;
  adapterRef: RefObject<WorkspaceAdapter>;
  workspaceRef: RefObject<WorkspaceState | null>;
  setWorkspace: Dispatch<SetStateAction<WorkspaceState | null>>;
  editable: boolean;
  activeBoard: BoardDocument | null;
  activeBoardIdRef: RefObject<string | null>;
  appShellRef: RefObject<HTMLElement | null>;
  viewportCenterRef: RefObject<{ x: number; y: number }>;
  overlayKind: OverlaySurface['kind'];
  overlayKindRef: RefObject<OverlaySurface['kind']>;
  dispatchInteraction: Dispatch<WorkspaceInteractionAction>;
  popToast: (message: string, anchor?: 'left' | 'right') => void;
  clearNotice: () => void;
  setStatusMsg: (message: string | null) => void;
}

export function useInboxCapture({
  adapter, adapterRef, workspaceRef, setWorkspace, editable, activeBoard, activeBoardIdRef,
  appShellRef, viewportCenterRef, overlayKind, overlayKindRef, dispatchInteraction,
  popToast, clearNotice, setStatusMsg, withSavedBoard, adoptBoard, mutateBoardById,
}: InboxCaptureOptions) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const sessionCapturedIdsRef = useRef(new Set<string>());
  const [freshCapturedId, setFreshCapturedId] = useState<string | null>(null);
  const freshCapturedTimerRef = useRef<number | null>(null);

  const cancelFreshTimer = useCallback(() => {
    if (freshCapturedTimerRef.current !== null) {
      window.clearTimeout(freshCapturedTimerRef.current);
      freshCapturedTimerRef.current = null;
    }
  }, []);

  const markFreshCaptured = (itemId: string) => {
    sessionCapturedIdsRef.current.add(itemId);
    setFreshCapturedId(itemId);
    cancelFreshTimer();
    freshCapturedTimerRef.current = window.setTimeout(() => {
      freshCapturedTimerRef.current = null;
      setFreshCapturedId(null);
    }, 200);
  };

  useEffect(() => cancelFreshTimer, [cancelFreshTimer]);

  useEffect(() => {
    // A pending capture can also finish after the user has closed the Inbox.
    if (overlayKind === 'inbox') return;
    sessionCapturedIdsRef.current.clear();
    cancelFreshTimer();
    setFreshCapturedId(null);
  }, [overlayKind, freshCapturedId, cancelFreshTimer]);

  const beginBusyAction = () => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    setStatusMsg(null);
    return true;
  };

  const endBusyAction = () => {
    busyRef.current = false;
    setBusy(false);
  };

  const runCapture = async (capture: () => Promise<void>, fallback: string) => {
    if (!editable || !beginBusyAction()) return false;
    try {
      await capture();
      return true;
    } catch (err) {
      clearNotice();
      setStatusMsg(err instanceof Error && err.message.trim() ? err.message : fallback);
      return false;
    } finally {
      endBusyAction();
    }
  };

  const prependInboxItem = (created: InboxItem) => {
    setWorkspace(prev => {
      if (!prev) return prev;
      const next = { ...prev, inbox: [created, ...prev.inbox] };
      workspaceRef.current = next;
      return next;
    });
  };

  const handlePasteImageFile = async (file: File, caption?: string, onSuccess?: () => void) => {
    const startedFromOverlay = overlayKindRef.current;
    await runCapture(async () => {
      const input = { dataUrl: await fileToDataUrl(file), caption };
      const created = await adapterRef.current.pasteImage(input);
      prependInboxItem(created);
      markFreshCaptured(created.id);
      onSuccess?.();
      if (startedFromOverlay === 'none' && overlayKindRef.current === 'none') {
        dispatchInteraction({ type: 'OPEN_INBOX', editable: true });
      }
      popToast('Image in Inbox!', 'right');
    }, 'Failed to paste image');
  };

  const handlePasteObsidianLink = (text: string, fromInbox = false) => runCapture(async () => {
    if (!adapter.resolveVaultNoteLink) throw new Error('Open this board in Obsidian to link a vault note.');
    if (!activeBoard) throw new Error('Open a board before linking a vault note.');
    const { id } = activeBoard;
    const result = await adapter.resolveVaultNoteLink(text, id);
    if (!result.ok) throw new Error(result.message);
    const { snapshot } = result;
    if (!appShellRef.current || adapterRef.current !== adapter || activeBoardIdRef.current !== id) {
      throw new Error('The active board changed. Paste the link again.');
    }
    const added = mutateBoardById(id, b => {
      const pos = computeSmartCenterPlacement(viewportCenterRef.current, b.items);
      return addVaultLinkItem(b, snapshot.path, pos, undefined, snapshot).board;
    }, true, 'Linked vault note');
    if (!added) throw new Error('Could not add this vault file to the board.');
    popToast(fromInbox ? 'Vault note linked!' : 'Vault note added to board!', fromInbox ? 'right' : 'left');
  }, 'Could not read the vault note');

  useCanvasPaste(appShellRef, {
    editable, overlayKind, onPasteImageFile: handlePasteImageFile,
    onPasteObsidianLink: handlePasteObsidianLink,
  });

  const handleCaptureUrl = async (url: string): Promise<boolean> => {
    if (isObsidianLocalLink(url)) {
      const fromInbox = overlayKindRef.current === 'inbox';
      const added = await handlePasteObsidianLink(url, fromInbox);
      if (added && overlayKindRef.current === 'inbox') dispatchInteraction({ type: 'CLOSE_OVERLAY' });
      return added;
    }
    return runCapture(async () => {
      const created = await adapter.captureUrl(url);
      prependInboxItem(created);
      markFreshCaptured(created.id);
      popToast('Link in Inbox!', 'right');
    }, 'Failed to fetch URL');
  };

  const handlePromoteInbox = async (inboxItemId: string, exactPos?: { x: number; y: number }) => {
    if (!editable || !activeBoard || !beginBusyAction()) return;
    try {
      const wasCapturedInSession = sessionCapturedIdsRef.current.has(inboxItemId);
      const boardId = activeBoard.id;
      const { x, y } = exactPos ?? computeSmartCenterPlacement(viewportCenterRef.current, activeBoard.items);
      const promoted = await withSavedBoard(boardId, async (before, revBefore) => {
        const res = await adapter.promoteInbox(inboxItemId, boardId, x, y);
        if (adapter !== adapterRef.current) return;
        adoptBoard(before, res.board, revBefore, live => {
          const pin = res.board.items.find(item => item.id === inboxItemId);
          return !pin || live.items.some(item => item.id === inboxItemId) ? live
            : { ...live, items: [...live.items, pin], updatedAt: res.board.updatedAt };
        }, res.inbox);
      });
      if (!promoted) {
        clearNotice();
        return;
      }
      const shell = appShellRef.current;
      const focused = shell?.ownerDocument?.activeElement;
      if (shell && overlayKindRef.current === 'inbox' && activeBoardIdRef.current === boardId &&
          (!focused || focused === shell.ownerDocument.body || shell.contains(focused))) {
        shell.focus?.({ preventScroll: true });
      }
      sessionCapturedIdsRef.current.delete(inboxItemId);
      dispatchInteraction({ type: 'PROMOTE_INBOX_ITEM', focusOnCanvas: true });
      if (!wasCapturedInSession) popToast('Peel corner left to return', 'right');
    } catch (err) {
      clearNotice();
      setStatusMsg(err instanceof Error && err.message.trim() ? err.message : 'Could not pin onto canvas');
    } finally {
      endBusyAction();
    }
  };

  const handleDeleteInbox = async (inboxItemId: string) => {
    if (!editable || !beginBusyAction()) return;
    try {
      await adapterRef.current.deleteInboxItem(inboxItemId);
      sessionCapturedIdsRef.current.delete(inboxItemId);
      setWorkspace(prev => {
        if (!prev) return prev;
        const next = { ...prev, inbox: prev.inbox.filter(i => i.id !== inboxItemId) };
        workspaceRef.current = next;
        return next;
      });
    } catch (err) {
      clearNotice();
      setStatusMsg(err instanceof Error && err.message.trim() ? err.message : 'Delete failed');
    } finally {
      endBusyAction();
    }
  };

  return {
    busy, beginBusyAction, endBusyAction, freshCapturedId,
    handleCaptureUrl, handlePasteImageFile, handlePromoteInbox, handleDeleteInbox,
  };
}
