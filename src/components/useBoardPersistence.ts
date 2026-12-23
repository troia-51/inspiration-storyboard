import { useCallback, useEffect, useLayoutEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { WorkspaceAdapter } from '../api/storageAdapter';
import type { BoardDocument, InboxItem, WorkspaceState } from '../core/types';
import {
  applyBoardDelta, clearRedoForBoard, computeBoardDelta, pushUndoEntry,
  type BoardRedoEntry, type DeletedTarget, type WorkspaceUndoEntry,
} from '../core/undoHistory';
import type { OverlaySurface } from '../core/workspaceOverlay';

interface BoardPersistenceOptions {
  adapter: WorkspaceAdapter;
  adapterRef: RefObject<WorkspaceAdapter>;
  activeBoardId: string | null;
  workspaceRef: RefObject<WorkspaceState | null>;
  setWorkspace: Dispatch<SetStateAction<WorkspaceState | null>>;
  setStatusMsg: (message: string | null) => void;
  overlayKindRef: RefObject<OverlaySurface['kind']>;
  undoStackRef: RefObject<WorkspaceUndoEntry[]>;
  redoStackRef: RefObject<BoardRedoEntry[]>;
  setUndoVersion: Dispatch<SetStateAction<number>>;
  onRegisterFlush?: (flush: () => Promise<void>) => void;
}

export function useBoardPersistence({
  adapter, adapterRef, activeBoardId, workspaceRef, setWorkspace, setStatusMsg, overlayKindRef,
  undoStackRef, redoStackRef, setUndoVersion, onRegisterFlush,
}: BoardPersistenceOptions) {
  const saveTimersRef = useRef<Map<string, number>>(new Map());
  const pendingBoardRef = useRef(new Map<string, {
    board: BoardDocument; rev: number; error?: string; buffered?: boolean;
  }>());
  const inFlightSaveRef = useRef(new Map<string, Promise<boolean>>());
  const deletedBoardRef = useRef(new Map<string, number>());
  const boardRevisionRef = useRef<Map<string, number>>(new Map());
  const boardQueueRef = useRef(new Map<string, Promise<unknown>>());

  const enqueueBoardOp = useCallback(<T>(boardId: string, op: () => Promise<T>): Promise<T> => {
    const queue = boardQueueRef.current;
    const prev = queue.get(boardId) ?? Promise.resolve();
    // Only in-flight work belongs in the queue. A rejected promotion must not poison the next flush.
    const next = prev.then(op, op).finally(() => {
      if (queue.get(boardId) === next) queue.delete(boardId);
    });
    queue.set(boardId, next);
    return next;
  }, []);

  const flushBoardSave = useCallback(
    (boardId: string): Promise<boolean> => {
      const timer = saveTimersRef.current.get(boardId);
      if (timer !== undefined) {
        window.clearTimeout(timer);
        saveTimersRef.current.delete(boardId);
      }
      const drafts = pendingBoardRef.current;
      const saves = inFlightSaveRef.current;
      const deleted = deletedBoardRef.current;
      const pending = drafts.get(boardId);
      if (deleted.has(boardId)) return Promise.resolve(false);
      if (!pending) return saves.get(boardId) ?? Promise.resolve(true);
      if (pending.error) {
        setStatusMsg(pending.error);
        return Promise.resolve(false);
      }
      drafts.delete(boardId);
      const { board: snapshot, rev } = pending;
      const revisions = boardRevisionRef.current;
      const currentPane = () => adapter === adapterRef.current && revisions === boardRevisionRef.current;

      const save = enqueueBoardOp(boardId, async () => {
        // A transfer or restore ahead of this write may have rebased the edit.
        if (deleted.has(boardId) || revisions.get(boardId) !== rev) return false;
        try {
          const saved = await adapter.saveBoard(snapshot);
          if (revisions.get(boardId) === rev) {
            if (!currentPane()) return true;
            const applySaved = (prev: WorkspaceState | null) => prev && ({
              ...prev,
              boards: prev.boards.map(b => (b.id === saved.id ? saved : b)),
            });
            workspaceRef.current = applySaved(workspaceRef.current);
            setWorkspace(applySaved);
          } else {
            // The next revision may already be queued. Keep its merge base in
            // sync with what this pane actually saw before releasing the queue.
            adapter.onSaveSuperseded?.(snapshot);
          }
          // A background board save must not dismiss a newer Inbox error.
          if (currentPane() && overlayKindRef.current !== 'inbox') setStatusMsg(null);
          return true;
        } catch (err) {
          if (deleted.has(boardId) || revisions.get(boardId) !== rev) return false;
          const error = (err instanceof Error && err.message) || 'Failed to save board';
          drafts.set(boardId, { board: snapshot, rev, error });
          if (currentPane()) setStatusMsg(error);
          return false;
        }
      }).finally(() => {
        if (saves.get(boardId) === save) saves.delete(boardId);
      });
      saves.set(boardId, save);
      return save;
    },
    [adapter, adapterRef, enqueueBoardOp, overlayKindRef, setStatusMsg, setWorkspace, workspaceRef],
  );

  const flushAll = useCallback(async () => {
    const drafts = pendingBoardRef.current;
    const queue = boardQueueRef.current;
    const saves = inFlightSaveRef.current;
    // A transfer or an edit during a slow write can enqueue another revision.
    do {
      for (const [id, draft] of drafts) {
        if (!draft.error) void flushBoardSave(id);
      }
      await Promise.allSettled([...queue.values(), ...saves.values()]);
    } while (drafts === pendingBoardRef.current &&
      (queue.size || saves.size || [...drafts.values()].some(draft => !draft.error)));
    for (const draft of drafts.values()) {
      if (draft.error && !draft.buffered) {
        adapter.keepPendingDraft?.(draft.board);
        draft.buffered = true;
      }
    }
  }, [adapter, flushBoardSave]);

  useLayoutEffect(() => { onRegisterFlush?.(flushAll); }, [onRegisterFlush, flushAll]);

  // The outgoing callback owns these edits, even when the next adapter has the same board ID.
  useEffect(() => {
    return () => {
      void flushAll();
      if (adapterRef.current !== adapter) {
        boardRevisionRef.current = new Map();
        pendingBoardRef.current = new Map();
        inFlightSaveRef.current = new Map();
        deletedBoardRef.current = new Map();
        boardQueueRef.current = new Map();
        undoStackRef.current = [];
      }
    };
  }, [adapter, flushAll]);

  // A newer edit can arrive while waiting for the previous save. Drain it
  // outside the queue, then check again when the operation reaches the front.
  const withSavedBoard = useCallback(async (
    boardId: string, operation: (board: BoardDocument, revision: number) => Promise<void>,
  ) => {
    while (true) {
      const flushed = await flushBoardSave(boardId);
      if (adapter !== adapterRef.current || deletedBoardRef.current.has(boardId)) return false;
      if (!flushed) {
        // A newer revision can supersede this flush before it reaches the queue head.
        const pending = pendingBoardRef.current.get(boardId);
        if ((pending && !pending.error) || inFlightSaveRef.current.has(boardId)) continue;
        return false;
      }
      const done = await enqueueBoardOp(boardId, async () => {
        const board = workspaceRef.current?.boards.find(b => b.id === boardId);
        if (!board || adapter !== adapterRef.current) return false;
        if (pendingBoardRef.current.has(boardId) || inFlightSaveRef.current.has(boardId)) return;
        await operation(board, boardRevisionRef.current.get(boardId) ?? 0);
        return true;
      });
      if (done !== undefined) return done;
    }
  }, [adapter, adapterRef, enqueueBoardOp, flushBoardSave, workspaceRef]);

  const scheduleBoardSave = useCallback(
    (nextBoard: BoardDocument, immediate = false) => {
      const boardId = nextBoard.id;
      if (deletedBoardRef.current.has(boardId)) return;
      const rev = (boardRevisionRef.current.get(boardId) ?? 0) + 1;
      boardRevisionRef.current.set(boardId, rev);
      pendingBoardRef.current.set(boardId, { board: nextBoard, rev });

      const existingTimer = saveTimersRef.current.get(boardId);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        saveTimersRef.current.delete(boardId);
      }

      if (immediate) {
        void flushBoardSave(boardId);
      } else {
        const timer = window.setTimeout(() => {
          saveTimersRef.current.delete(boardId);
          void flushBoardSave(boardId);
        }, 380);
        saveTimersRef.current.set(boardId, timer);
      }
    },
    [flushBoardSave],
  );

  const discardBoardSaves = useCallback((boardId: string) => {
    const revision = (boardRevisionRef.current.get(boardId) ?? 0) + 1;
    boardRevisionRef.current.set(boardId, revision);
    deletedBoardRef.current.set(boardId, revision);
    const timer = saveTimersRef.current.get(boardId);
    if (timer !== undefined) window.clearTimeout(timer);
    saveTimersRef.current.delete(boardId);
    pendingBoardRef.current.delete(boardId);
  }, []);

  const adoptBoard = useCallback((
    before: BoardDocument, saved: BoardDocument, startedAt: number,
    onConflict: (live: BoardDocument) => BoardDocument = live => live, inbox?: InboxItem[],
  ) => {
    const live = workspaceRef.current?.boards.find(board => board.id === saved.id);
    if (!live || deletedBoardRef.current.has(saved.id)) return;
    const revision = boardRevisionRef.current.get(saved.id) ?? 0;
    const changed = revision !== startedAt;
    let board = saved;
    if (changed) {
      // The transaction may have picked up peer edits. Replay only our intervening changes.
      const result = applyBoardDelta(saved, computeBoardDelta(before, live), 'redo');
      board = result.applied ? result.board : onConflict(live);
    }
    const apply = (prev: WorkspaceState | null) => prev && ({
      ...prev, inbox: inbox ?? prev.inbox,
      boards: prev.boards.map(b => b.id === saved.id ? board : b),
    });
    workspaceRef.current = apply(workspaceRef.current);
    setWorkspace(apply);
    if (changed) scheduleBoardSave(board, true);
    else boardRevisionRef.current.set(saved.id, revision + 1);
  }, [scheduleBoardSave, setWorkspace, workspaceRef]);

  const mutateBoardById = useCallback(
    (
      boardId: string,
      updater: (board: BoardDocument) => BoardDocument,
      immediate = false,
      undo?: string | DeletedTarget,
      preserveRedo = false,
    ) => {
      const current = workspaceRef.current;
      if (!current || current.mode !== 'local') return;
      const target = current.boards.find(b => b.id === boardId);
      if (!target) return;
      const nextBoard = updater(target);
      if (nextBoard === target) return;

      if (undo) {
        let entry: WorkspaceUndoEntry;
        if (typeof undo === 'string') {
          const delta = computeBoardDelta(target, nextBoard);
          if (!delta.scalars.length && !delta.collections.length) return;
          entry = { kind: 'board-delta', boardId, label: undo, delta };
        } else {
          entry = {
            kind: 'board-snapshot', boardId, label: `Deleted ${undo.kind}`,
            deleted: undo, before: structuredClone(target),
          };
        }
        undoStackRef.current = pushUndoEntry(undoStackRef.current, entry);
        setUndoVersion(v => v + 1);
      }
      if (!preserveRedo) redoStackRef.current = clearRedoForBoard(redoStackRef.current, boardId);

      const nextWorkspace: WorkspaceState = {
        ...current,
        boards: current.boards.map(b => (b.id === nextBoard.id ? nextBoard : b)),
      };
      workspaceRef.current = nextWorkspace;
      setWorkspace(prev =>
        prev
          ? {
              ...prev,
              boards: prev.boards.map(b => (b.id === nextBoard.id ? nextBoard : b)),
            }
          : prev,
      );
      scheduleBoardSave(nextBoard, immediate);
      return true;
    },
    [redoStackRef, scheduleBoardSave, setUndoVersion, setWorkspace, undoStackRef, workspaceRef],
  );

  const mutateActiveBoard = useCallback(
    (updater: (board: BoardDocument) => BoardDocument, immediate = false, undoLabel?: string) => {
      const current = workspaceRef.current;
      if (!current || current.mode !== 'local') return;
      const target = current.boards.find(b => b.id === activeBoardId) ?? current.boards[0];
      if (!target) return;
      mutateBoardById(target.id, updater, immediate, undoLabel);
    },
    [activeBoardId, mutateBoardById, workspaceRef],
  );

  return {
    saveTimersRef, pendingBoardRef, inFlightSaveRef, deletedBoardRef, boardRevisionRef, boardQueueRef,
    enqueueBoardOp, flushBoardSave, flushAll, withSavedBoard, scheduleBoardSave,
    discardBoardSaves, adoptBoard, mutateBoardById, mutateActiveBoard,
  };
}
