import { useCallback, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { WorkspaceAdapter } from '../api/storageAdapter';
import { syncBoardHashIfPresent } from '../core/boardUrlHash';
import { deleteNode } from '../core/store';
import type { BoardDocument, WorkspaceState } from '../core/types';
import {
  applyBoardDelta, applyStrokeOp, clearRedoForBoard, computeBoardDelta, popRedoForBoard,
  popUndoForBoard, pushRedoEntry, pushUndoEntry, restoreDeletionDetailed, restoreSnapshotWithPins,
  type BoardRedoEntry, type InboxDemoteEntry, type StrokeUndoPayload, type WorkspaceUndoEntry,
} from '../core/undoHistory';
import type { WorkspaceInteractionAction } from '../core/workspaceOverlay';
import type { CanvasActions } from './StoryboardCanvas';
import type { useBoardPersistence } from './useBoardPersistence';

export interface BoardDeleteFlight {
  cancelledByUndo: boolean;
  succeeded: boolean | null;
}

interface BoardUndoRedoOptions extends Pick<ReturnType<typeof useBoardPersistence>,
  'boardRevisionRef' | 'deletedBoardRef' | 'enqueueBoardOp' | 'withSavedBoard' |
  'adoptBoard' | 'discardBoardSaves' | 'mutateBoardById'
> {
  adapter: WorkspaceAdapter;
  adapterRef: RefObject<WorkspaceAdapter>;
  activeBoardId: string | null;
  activeBoardIdRef: RefObject<string | null>;
  workspaceRef: RefObject<WorkspaceState | null>;
  setWorkspace: Dispatch<SetStateAction<WorkspaceState | null>>;
  setActiveBoardId: (id: string) => void;
  setStatusMsg: (message: string | null) => void;
  dispatchInteraction: Dispatch<WorkspaceInteractionAction>;
  popToast: (message: string) => void;
  disableHashSync: boolean;
  canvasActionsRef: RefObject<CanvasActions | null>;
  undoStackRef: RefObject<WorkspaceUndoEntry[]>;
  redoStackRef: RefObject<BoardRedoEntry[]>;
  bumpUndoVersion: () => void;
  inFlightDeleteRef: RefObject<Map<string, BoardDeleteFlight>>;
  confirmedBoardOrderRef: RefObject<string[]>;
  persistSiteBoardOrder: (nextOrder: string[]) => void;
}

export function useBoardUndoRedo({
  adapter, adapterRef, activeBoardId, activeBoardIdRef, workspaceRef, setWorkspace, setActiveBoardId,
  setStatusMsg, dispatchInteraction, popToast, disableHashSync, canvasActionsRef,
  undoStackRef, redoStackRef, bumpUndoVersion, inFlightDeleteRef, confirmedBoardOrderRef,
  boardRevisionRef, deletedBoardRef, enqueueBoardOp, withSavedBoard, adoptBoard,
  discardBoardSaves, mutateBoardById, persistSiteBoardOrder,
}: BoardUndoRedoOptions) {
  const recordStroke = useCallback((boardId: string, op: StrokeUndoPayload) => {
    undoStackRef.current = pushUndoEntry(undoStackRef.current, { kind: 'stroke-op', boardId, op: structuredClone(op) });
    bumpUndoVersion();
  }, [bumpUndoVersion, undoStackRef]);

  const replayBoard = useCallback(
    (board: BoardDocument) => mutateBoardById(board.id, () => board, true, undefined, true),
    [mutateBoardById],
  );

  const demotingRef = useRef(new Map<string, { undoRequested: boolean }>());

  const undoDemote = useCallback(async (entry: InboxDemoteEntry) => {
    const { boardId, itemId, inboxItemId, before } = entry;
    try {
      await withSavedBoard(boardId, async (live, rev) => {
        const current = workspaceRef.current;
        const item = before.items.find(i => i.id === itemId);
        if (!current || !item || !undoStackRef.current.includes(entry)) return;
        const restored = restoreDeletionDetailed(live, before, { kind: 'card', id: itemId });
        if (!restored.applied) throw new Error('Undo blocked · board changed');
        const res = await adapter.promoteInbox(inboxItemId, boardId, item.x, item.y, {
          before, itemId, restored: restored.board, inbox: current.inbox,
        });
        if (adapter !== adapterRef.current || deletedBoardRef.current.has(boardId)) return;
        adoptBoard(live, res.board, rev, latest =>
          restoreDeletionDetailed(latest, before, { kind: 'card', id: itemId }).board, res.inbox);
        undoStackRef.current = undoStackRef.current.filter(e => e !== entry);
        redoStackRef.current = pushRedoEntry(redoStackRef.current, entry);
        bumpUndoVersion();
        popToast(res.inboxRetained ? 'Card restored · could not remove the Inbox copy' : 'Restored card');
      });
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not restore card from Inbox');
    }
  }, [
    adapter, adapterRef, adoptBoard, bumpUndoVersion, deletedBoardRef, popToast, redoStackRef,
    setStatusMsg, undoStackRef, withSavedBoard, workspaceRef,
  ]);

  const demoteCard = useCallback(async (boardId: string, itemId: string, redo?: InboxDemoteEntry) => {
    if (!adapter.demoteToInbox || demotingRef.current.has(boardId)) return;
    const transfer = { undoRequested: false };
    demotingRef.current.set(boardId, transfer);
    try {
      await withSavedBoard(boardId, async (live, rev) => {
        if (!live.items.some(item => item.id === itemId)) return;
        const res = await adapter.demoteToInbox!(itemId, boardId);
        if (adapter !== adapterRef.current || deletedBoardRef.current.has(boardId)) return;
        // Commit both collections and history only after the storage transaction succeeds.
        const entry: InboxDemoteEntry = {
          kind: 'inbox-demote', boardId, itemId, label: 'Returned card to Inbox',
          before: res.before ?? live, inboxItemId: res.inboxItemId ?? res.inbox[0].id,
        };
        adoptBoard(live, res.board, rev, latest => deleteNode(latest, itemId), res.inbox);
        redoStackRef.current = redo ? redoStackRef.current.filter(e => e !== redo)
          : clearRedoForBoard(redoStackRef.current, boardId);
        undoStackRef.current = pushUndoEntry(undoStackRef.current, entry);
        bumpUndoVersion();
        if (transfer.undoRequested) void undoDemote(entry);
        else popToast('Peeled back to Inbox · ⌘Z to undo');
      });
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not return card to Inbox');
    } finally {
      demotingRef.current.delete(boardId);
    }
  }, [
    adapter, adapterRef, adoptBoard, bumpUndoVersion, deletedBoardRef, popToast, redoStackRef,
    setStatusMsg, undoDemote, undoStackRef, withSavedBoard,
  ]);

  const handleUndoStroke = useCallback(() => {
    const current = workspaceRef.current;
    if (!current || current.mode !== 'local') return;
    const target = current.boards.find(b => b.id === activeBoardId) ?? current.boards[0] ?? null;

    canvasActionsRef.current?.abortActiveGestures();

    const transfer = target && demotingRef.current.get(target.id);
    if (transfer) {
      transfer.undoRequested = true;
      return;
    }
    const { entry, nextStack } = popUndoForBoard(undoStackRef.current, target?.id ?? null);
    if (entry) {
      if (entry.kind === 'inbox-demote') {
        void undoDemote(entry);
        return;
      }
      if (entry.kind !== 'board-delete') {
        if (!target) return;
        let board: BoardDocument;
        let redo: BoardRedoEntry;
        let message: string;
        if (entry.kind === 'stroke-op') {
          const { op } = entry;
          if (!op) return popToast('Undo skipped · sketch history unavailable');
          board = applyStrokeOp(target, op, 'undo');
          if (board === target) return popToast('Undo blocked · sketch changed');
          redo = { kind: 'stroke-op', boardId: target.id, label: 'Sketch', op };
          message = op.kind === 'add' ? 'Undid last sketch'
            : op.entries.length === 1 ? 'Restored erased sketch' : `Restored ${op.entries.length} sketches`;
        } else {
          const result = entry.kind === 'board-delta'
            ? applyBoardDelta(target, entry.delta, 'undo')
            : entry.deleted
              ? restoreDeletionDetailed(target, entry.before, entry.deleted)
              : { board: restoreSnapshotWithPins(target, entry.before), applied: true, conflicts: [] };
          if (!result.applied || result.board === target) return popToast('Undo blocked · board changed');
          board = result.board;
          redo = entry.kind === 'board-delta' ? entry : {
            kind: 'board-delta', boardId: target.id, label: entry.label,
            delta: computeBoardDelta(board, target),
          };
          const skipped = result.conflicts.length;
          message = skipped
            ? `Partial restore · ${skipped} link${skipped === 1 ? '' : 's'} skipped`
            : `Undid: ${entry.label}`;
        }
        redoStackRef.current = pushRedoEntry(redoStackRef.current, redo);
        replayBoard(board);
        popToast(message);
      }
      undoStackRef.current = nextStack;
      bumpUndoVersion();

      if (entry.kind === 'board-delete') {
        const restoredBoard = structuredClone(entry.board);
        const alreadyExists = current.boards.some(
          b => b.id === restoredBoard.id || b.slug === restoredBoard.slug,
        );
        if (!alreadyExists) {
          deletedBoardRef.current.delete(restoredBoard.id);
          const restoreRevision = boardRevisionRef.current.get(restoredBoard.id) ?? 0;
          const flight = inFlightDeleteRef.current.get(restoredBoard.id);
          if (flight) {
            flight.cancelledByUndo = true;
          }
          const insertIdx = Math.max(0, Math.min(entry.prevIndex, current.boards.length));
          const mergedBoards = [
            ...current.boards.slice(0, insertIdx),
            restoredBoard,
            ...current.boards.slice(insertIdx),
          ];
          const restoredOrder = mergedBoards.map(b => b.slug);
          confirmedBoardOrderRef.current = restoredOrder;
          const nextWorkspace: WorkspaceState = {
            ...current,
            boards: mergedBoards,
          };
          workspaceRef.current = nextWorkspace;
          setWorkspace(prev => {
            if (!prev) return prev;
            if (prev.boards.some(b => b.id === restoredBoard.id)) return prev;
            const at = Math.max(0, Math.min(entry.prevIndex, prev.boards.length));
            return {
              ...prev,
              boards: [...prev.boards.slice(0, at), restoredBoard, ...prev.boards.slice(at)],
            };
          });
          activeBoardIdRef.current = restoredBoard.id;
          setActiveBoardId(restoredBoard.id);
          dispatchInteraction({ type: 'SWITCH_BOARD', boardId: restoredBoard.id });
          if (!disableHashSync) {
            syncBoardHashIfPresent(
              restoredBoard.slug,
              confirmedBoardOrderRef.current[0] === restoredBoard.slug,
            );
          }
          void enqueueBoardOp(restoredBoard.id, async () => {
            try {
              const delFlight = inFlightDeleteRef.current.get(restoredBoard.id);
              if (delFlight) {
                inFlightDeleteRef.current.delete(restoredBoard.id);
                if (delFlight.succeeded === false) {
                  // Original delete failed, so the file never left disk!
                  setStatusMsg(null);
                  popToast(`Restored "${restoredBoard.title}"!`);
                  return;
                }
              }
              const restored = await adapter.restoreBoard(entry.board);
              if (adapter !== adapterRef.current) return;
              adoptBoard(restoredBoard, restored, restoreRevision);
              persistSiteBoardOrder(restoredOrder);
              setStatusMsg(null);
              popToast(`Restored "${restored.title}"!`);
            } catch (err) {
              // Put the undo entry back so the user can retry Cmd+Z after transient failure!
              const live = workspaceRef.current?.boards.find(b => b.id === restoredBoard.id);
              if (live && boardRevisionRef.current.get(live.id) !== restoreRevision) entry.board = live;
              discardBoardSaves(restoredBoard.id);
              undoStackRef.current = pushUndoEntry(undoStackRef.current, entry);
              bumpUndoVersion();
              setWorkspace(prev => {
                if (!prev) return prev;
                const revertedBoards = prev.boards.filter(b => b.id !== restoredBoard.id);
                confirmedBoardOrderRef.current = revertedBoards.map(b => b.slug);
                const reverted = {
                  ...prev,
                  boards: revertedBoards,
                };
                workspaceRef.current = reverted;
                return reverted;
              });
              setStatusMsg(err instanceof Error ? err.message : 'Could not restore board');
            }
          });
          return;
        }
      }
    }
  }, [
    activeBoardId, activeBoardIdRef, adapter, adapterRef, adoptBoard, boardRevisionRef,
    bumpUndoVersion, canvasActionsRef, confirmedBoardOrderRef, deletedBoardRef, disableHashSync,
    discardBoardSaves, dispatchInteraction, enqueueBoardOp, inFlightDeleteRef, persistSiteBoardOrder,
    popToast, redoStackRef, replayBoard, setActiveBoardId, setStatusMsg, setWorkspace, undoDemote,
    undoStackRef, workspaceRef,
  ]);

  const handleRedoBoard = useCallback(() => {
    const current = workspaceRef.current;
    if (!current || current.mode !== 'local') return;
    const target = current.boards.find(b => b.id === activeBoardId) ?? current.boards[0];
    if (!target) return;
    canvasActionsRef.current?.abortActiveGestures();
    const { entry, nextStack } = popRedoForBoard(redoStackRef.current, target.id);
    if (!entry) return;
    if (entry.kind === 'inbox-demote') {
      void demoteCard(target.id, entry.itemId, entry);
      return;
    }
    let board: BoardDocument;
    if (entry.kind === 'board-delta') {
      const result = applyBoardDelta(target, entry.delta, 'redo');
      if (!result.applied) return popToast('Redo blocked · board changed');
      board = result.board;
    } else if (entry.kind === 'stroke-op') {
      board = applyStrokeOp(target, entry.op, 'redo');
    } else {
      board = restoreSnapshotWithPins(target, entry.after, entry.deleted);
    }
    if (board === target) return popToast('Redo blocked · board changed');
    redoStackRef.current = nextStack;
    undoStackRef.current = pushUndoEntry(undoStackRef.current, entry.kind === 'board-snapshot'
      ? { kind: 'board-delta', boardId: target.id, label: entry.label, delta: computeBoardDelta(target, board) }
      : entry);
    bumpUndoVersion();
    replayBoard(board);
    popToast(`Redid: ${entry.label}`);
  }, [
    activeBoardId, bumpUndoVersion, canvasActionsRef, demoteCard, popToast, redoStackRef,
    replayBoard, undoStackRef, workspaceRef,
  ]);

  return { recordStroke, demoteCard, handleUndoStroke, handleRedoBoard };
}
