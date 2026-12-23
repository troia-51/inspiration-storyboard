import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { WorkspaceAdapter } from '../api/storageAdapter';
import { orderBoards } from '../core/boardOrder';
import { syncBoardHashIfPresent, uniqueBoardSlug } from '../core/boardUrlHash';
import { computeSmartCenterPlacement } from '../core/inboxDrag';
import { groupBoardsByProject, type ProjectKey } from '../core/projects';
import { addVaultLinkItem, renameBoard, rewriteVaultLinkPath } from '../core/store';
import { normalizeSiteTitle, type BoardDocument, type SiteConfig, type WorkspaceState } from '../core/types';
import { clearRedoForBoard, pushUndoEntry, type BoardRedoEntry, type WorkspaceUndoEntry } from '../core/undoHistory';
import type { WorkspaceInteractionAction } from '../core/workspaceOverlay';
import type { CanvasActions } from './StoryboardCanvas';
import type { useBoardPersistence } from './useBoardPersistence';
import type { BoardDeleteFlight } from './useBoardUndoRedo';

interface WorkspaceBoardsOptions extends Pick<ReturnType<typeof useBoardPersistence>,
  'pendingBoardRef' | 'inFlightSaveRef' | 'deletedBoardRef' | 'enqueueBoardOp' | 'withSavedBoard' |
  'scheduleBoardSave' | 'discardBoardSaves' | 'adoptBoard' | 'mutateBoardById'
> {
  adapter: WorkspaceAdapter;
  adapterRef: RefObject<WorkspaceAdapter>;
  workspace: WorkspaceState | null;
  workspaceRef: RefObject<WorkspaceState | null>;
  setWorkspace: Dispatch<SetStateAction<WorkspaceState | null>>;
  editable: boolean;
  showPublishState: boolean;
  activeBoard: BoardDocument | null;
  displayedActiveBoard: BoardDocument | null;
  activeBoardIdRef: RefObject<string | null>;
  setActiveBoardId: (boardId: string) => void;
  onActiveBoardChangeRef: RefObject<((boardId: string) => void) | undefined>;
  boardIntentSeqRef: RefObject<number>;
  disableHashSync: boolean;
  dispatchInteraction: Dispatch<WorkspaceInteractionAction>;
  canvasActionsRef: RefObject<CanvasActions | null>;
  viewportCenterRef: RefObject<{ x: number; y: number }>;
  clearBoardDragPreview: (boardId?: string) => void;
  undoStackRef: RefObject<WorkspaceUndoEntry[]>;
  redoStackRef: RefObject<BoardRedoEntry[]>;
  bumpUndoVersion: () => void;
  siteQueueRef: RefObject<Promise<void>>;
  confirmedBoardOrderRef: RefObject<string[]>;
  persistSiteBoardOrder: (nextOrder: string[]) => void;
  beginBusyAction: () => boolean;
  endBusyAction: () => void;
  popToast: (message: string) => void;
  setStatusMsg: (message: string | null) => void;
}

export function useWorkspaceBoards({
  adapter, adapterRef, workspace, workspaceRef, setWorkspace, editable, showPublishState,
  activeBoard, displayedActiveBoard, activeBoardIdRef, setActiveBoardId, onActiveBoardChangeRef,
  boardIntentSeqRef, disableHashSync, dispatchInteraction, canvasActionsRef, viewportCenterRef, clearBoardDragPreview,
  undoStackRef, redoStackRef, bumpUndoVersion, siteQueueRef, confirmedBoardOrderRef, persistSiteBoardOrder,
  pendingBoardRef, inFlightSaveRef, deletedBoardRef, enqueueBoardOp, withSavedBoard, scheduleBoardSave,
  discardBoardSaves, adoptBoard, mutateBoardById, beginBusyAction, endBusyAction, popToast, setStatusMsg,
}: WorkspaceBoardsOptions) {
  const [siteTitleError, setSiteTitleError] = useState<string | null>(null);
  const titleRevisionRef = useRef(0);
  const confirmedTitleRef = useRef<string | null>(null);
  const [newBoardTitle, setNewBoardTitle] = useState('');
  const [activeProjectKey, setActiveProjectKey] = useState<ProjectKey>('.');
  const [newBoardTargetProject, setNewBoardTargetProject] = useState<ProjectKey>('.');
  const [projectRevision, setProjectRevision] = useState(0);
  const inFlightDeleteRef = useRef(new Map<string, BoardDeleteFlight>());

  const commitSiteTitle = useCallback(
    (raw: string) => {
      const current = workspaceRef.current;
      if (!current || current.mode !== 'local') return;
      const nextTitle = normalizeSiteTitle(raw);
      if (!nextTitle || nextTitle === current.site.title) return;

      const rev = titleRevisionRef.current + 1;
      titleRevisionRef.current = rev;
      const optimisticSite: SiteConfig = { ...current.site, title: nextTitle };
      workspaceRef.current = { ...current, site: optimisticSite };
      setWorkspace(prev => (prev ? { ...prev, site: { ...prev.site, title: nextTitle } } : prev));

      const op = async () => {
        try {
          const saved = await adapterRef.current.saveSite({ title: nextTitle });
          confirmedTitleRef.current = saved.title;
          if (titleRevisionRef.current === rev) {
            if (workspaceRef.current) {
              workspaceRef.current = {
                ...workspaceRef.current,
                site: { ...workspaceRef.current.site, title: saved.title },
              };
            }
            setWorkspace(prev => {
              if (!prev) return prev;
              const updated = {
                ...prev,
                site: { ...prev.site, title: saved.title },
              };
              workspaceRef.current = updated;
              return updated;
            });
            setSiteTitleError(null);
            popToast('Workspace renamed!');
          }
        } catch (err) {
          if (titleRevisionRef.current === rev) {
            const rollbackTitle = confirmedTitleRef.current;
            if (rollbackTitle !== null) {
              if (workspaceRef.current) {
                workspaceRef.current = {
                  ...workspaceRef.current,
                  site: { ...workspaceRef.current.site, title: rollbackTitle },
                };
              }
              setWorkspace(prev => {
                if (!prev) return prev;
                const reverted = {
                  ...prev,
                  site: { ...prev.site, title: rollbackTitle },
                };
                workspaceRef.current = reverted;
                return reverted;
              });
            }
            setSiteTitleError(err instanceof Error ? err.message : 'Failed to rename workspace');
          }
        }
      };
      siteQueueRef.current = siteQueueRef.current.then(op, op);
    },
    [workspaceRef, setWorkspace, adapterRef, siteQueueRef, popToast],
  );

  const handleCreateBoard = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newBoardTitle.trim();
    if (!title || !editable || !beginBusyAction()) return;
    const startedIntentSeq = boardIntentSeqRef.current;
    try {
      const existing = new Set<string>();
      for (const b of workspaceRef.current?.boards ?? []) {
        existing.add(b.slug);
        existing.add(b.id);
      }
      const createPayload = {
        slug: uniqueBoardSlug(title, existing),
        title,
        published: false,
        ...(newBoardTargetProject !== '.' ? { projectKey: newBoardTargetProject } : {}),
      };
      const created = await adapterRef.current.createBoard(createPayload);
      deletedBoardRef.current.delete(created.id);
      if (!confirmedBoardOrderRef.current.includes(created.slug)) {
        confirmedBoardOrderRef.current = [...confirmedBoardOrderRef.current, created.slug];
      }
      // Purge any stale undo entries left over from a previously deleted board with the same id/slug
      undoStackRef.current = undoStackRef.current.filter(entry => {
        if (entry.kind === 'board-delete') {
          return entry.board.id !== created.id && entry.board.slug !== created.slug;
        }
        return entry.boardId !== created.id;
      });
      redoStackRef.current = clearRedoForBoard(redoStackRef.current, created.id);
      canvasActionsRef.current?.evictBoardCache(created.id);
      bumpUndoVersion();
      setWorkspace(prev => {
        if (!prev) return prev;
        const next = { ...prev, boards: [...prev.boards, created] };
        workspaceRef.current = next;
        return next;
      });
      setNewBoardTitle('');
      if (boardIntentSeqRef.current === startedIntentSeq) {
        activeBoardIdRef.current = created.id;
        setActiveBoardId(created.id);
        if (!disableHashSync) {
          syncBoardHashIfPresent(created.slug, confirmedBoardOrderRef.current[0] === created.slug);
        }
        dispatchInteraction({ type: 'SWITCH_BOARD', boardId: created.id });
      }
      popToast(showPublishState ? 'New draft board created!' : 'New board created!');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not create board');
    } finally {
      endBusyAction();
    }
  };

  const handleDeleteBoard = useCallback(
    async (boardId: string) => {
      const current = workspaceRef.current;
      if (!current || current.mode !== 'local' || current.boards.length <= 1) return;
      const idx = current.boards.findIndex(b => b.id === boardId);
      if (idx < 0) return;
      const target = current.boards[idx];
      const deletedSnapshot = structuredClone(target);
      const prevOrder = current.boards.map(b => b.slug);

      const hadPendingEdit = pendingBoardRef.current.has(boardId);
      const saving = inFlightSaveRef.current.get(boardId);
      discardBoardSaves(boardId);

      const deletingActive = activeBoardIdRef.current === boardId;
      const remaining = current.boards.filter(b => b.id !== boardId);
      const nextActive = deletingActive ? (remaining[Math.min(idx, remaining.length - 1)] ?? null) : null;
      const nextOrder = remaining.map(b => b.slug);

      canvasActionsRef.current?.evictBoardCache(boardId);
      confirmedBoardOrderRef.current = nextOrder;
      const nextWorkspace: WorkspaceState = { ...current, boards: remaining };
      workspaceRef.current = nextWorkspace;
      setWorkspace(prev => (prev ? { ...prev, boards: prev.boards.filter(b => b.id !== boardId) } : prev));
      clearBoardDragPreview(boardId);

      let deleteIntentSeq = boardIntentSeqRef.current;
      if (deletingActive && nextActive) {
        boardIntentSeqRef.current += 1;
        deleteIntentSeq = boardIntentSeqRef.current;
        activeBoardIdRef.current = nextActive.id;
        setActiveBoardId(nextActive.id);
        if (!disableHashSync) {
          syncBoardHashIfPresent(nextActive.slug, confirmedBoardOrderRef.current[0] === nextActive.slug);
        }
        dispatchInteraction({ type: 'SWITCH_BOARD', boardId: nextActive.id });
      }

      // Purge board-scoped snapshot/stroke entries for this deleted board so a later same-ID board never inherits them
      undoStackRef.current = undoStackRef.current.filter(
        e => e.kind === 'board-delete' || e.boardId !== boardId,
      );
      redoStackRef.current = clearRedoForBoard(redoStackRef.current, boardId);

      const undoEntry: WorkspaceUndoEntry = {
        kind: 'board-delete',
        board: deletedSnapshot,
        prevOrder,
        prevIndex: idx,
        label: `Deleted "${deletedSnapshot.title}"`,
      };
      undoStackRef.current = pushUndoEntry(undoStackRef.current, undoEntry);
      bumpUndoVersion();

      const flight: BoardDeleteFlight = { cancelledByUndo: false, succeeded: null };
      inFlightDeleteRef.current.set(boardId, flight);

      await enqueueBoardOp(boardId, async () => {
        try {
          await adapter.deleteBoard(boardId);
          // Otherwise restoreBoard must merge the unsaved snapshot with the trashed file.
          if (!hadPendingEdit && (!saving || await saving)) {
            undoEntry.board = adapter.getLastDeletedBoard?.(boardId) ?? deletedSnapshot;
          }
          flight.succeeded = true;
          if (!flight.cancelledByUndo) {
            inFlightDeleteRef.current.delete(boardId);
            persistSiteBoardOrder(nextOrder);
            setStatusMsg(null);
            popToast(`Deleted "${deletedSnapshot.title}" · ⌘Z to undo`);
          }
        } catch (err) {
          flight.succeeded = false;
          deletedBoardRef.current.delete(boardId);
          if (flight.cancelledByUndo) {
            // Undo already optimistically restored the board while delete failed (file still on disk!)
            const live = workspaceRef.current?.boards.find(b => b.id === boardId);
            if (live && (hadPendingEdit || saving)) scheduleBoardSave(live, false);
            return;
          }
          inFlightDeleteRef.current.delete(boardId);
          undoStackRef.current = undoStackRef.current.filter(e => e !== undoEntry);
          bumpUndoVersion();
          confirmedBoardOrderRef.current = prevOrder;
          setWorkspace(prev => {
            if (!prev) return prev;
            if (prev.boards.some(b => b.id === deletedSnapshot.id)) return prev;
            const restored = {
              ...prev,
              boards: orderBoards([...prev.boards, deletedSnapshot], prevOrder),
            };
            workspaceRef.current = restored;
            return restored;
          });
          if (hadPendingEdit || saving) {
            scheduleBoardSave(deletedSnapshot, false);
          }
          if (deletingActive && boardIntentSeqRef.current === deleteIntentSeq) {
            activeBoardIdRef.current = deletedSnapshot.id;
            setActiveBoardId(deletedSnapshot.id);
          }
          setStatusMsg(err instanceof Error ? err.message : 'Could not delete board');
        }
      });
    },
    [
      adapter, workspaceRef, activeBoardIdRef, boardIntentSeqRef, canvasActionsRef, clearBoardDragPreview,
      confirmedBoardOrderRef, undoStackRef, redoStackRef, bumpUndoVersion, setWorkspace, setActiveBoardId,
      dispatchInteraction, disableHashSync, pendingBoardRef, inFlightSaveRef, deletedBoardRef,
      discardBoardSaves, enqueueBoardOp, scheduleBoardSave, persistSiteBoardOrder, setStatusMsg, popToast,
    ],
  );

  const projectGroups = useMemo(() => {
    void projectRevision;
    const boards = workspace?.boards ?? [];
    const defaultTitle = workspace?.site.title || 'Workspace';
    const extraProjects = adapter.listProjects?.() ?? [];
    return groupBoardsByProject(
      boards,
      board => adapter.getBoardProjectKey?.(board.id) ?? '.',
      defaultTitle,
      'Storyboard',
      extraProjects,
    );
  }, [workspace?.boards, workspace?.site.title, adapter, projectRevision]);

  const activeBoardProjectKey: ProjectKey | null = useMemo(() => {
    void projectRevision;
    if (!activeBoard) return null;
    return adapter.getBoardProjectKey?.(activeBoard.id) ?? '.';
  }, [activeBoard?.id, adapter, projectRevision]);

  // Keep activeProjectKey aligned only when the active board or its own project changes
  // (never snap away from an empty project the user just created or swiped to).
  useEffect(() => {
    if (!activeBoardProjectKey) return;
    setActiveProjectKey(prev => (prev === activeBoardProjectKey ? prev : activeBoardProjectKey));
  }, [activeBoard?.id, activeBoardProjectKey]);

  // Live Obsidian Vault rename sync: keep linked local .md cards updated when renamed in Obsidian
  useEffect(() => {
    if (!adapter.subscribeVaultRename) return;
    return adapter.subscribeVaultRename((oldPath, newPath) => {
      const current = workspaceRef.current;
      if (!current) return;
      for (const b of current.boards) {
        const next = rewriteVaultLinkPath(b, oldPath, newPath);
        if (next !== b) {
          mutateBoardById(b.id, live => rewriteVaultLinkPath(live, oldPath, newPath), true);
        }
      }
      setProjectRevision(v => v + 1);
    });
  }, [adapter, workspaceRef, mutateBoardById]);

  const handleSelectProject = useCallback(
    (nextKey: ProjectKey) => {
      setActiveProjectKey(nextKey);
      const group = projectGroups.find(p => p.key === nextKey);
      if (!group || group.boards.length === 0) return;
      if (activeBoard && group.boards.some(b => b.id === activeBoard.id)) return;
      const target = group.boards[0];
      boardIntentSeqRef.current += 1;
      if (!disableHashSync) {
        syncBoardHashIfPresent(target.slug, confirmedBoardOrderRef.current[0] === target.slug);
      }
      activeBoardIdRef.current = target.id;
      clearBoardDragPreview();
      setActiveBoardId(target.id);
      dispatchInteraction({ type: 'SWITCH_BOARD', boardId: target.id });
    },
    [
      projectGroups, activeBoard, boardIntentSeqRef, disableHashSync, confirmedBoardOrderRef,
      activeBoardIdRef, clearBoardDragPreview, setActiveBoardId, dispatchInteraction,
    ],
  );

  const handleCreateProject = useCallback(
    async (name: string) => {
      if (!adapter.createProject) return;
      try {
        const createdKey = await adapter.createProject(name);
        setProjectRevision(v => v + 1);
        setActiveProjectKey(createdKey);
        setNewBoardTargetProject(createdKey);
        popToast(`Created project folder ${name}`);
      } catch (err) {
        setStatusMsg(err instanceof Error ? err.message : 'Could not create project folder');
      }
    },
    [adapter, popToast, setStatusMsg],
  );

  const handleRenameBoard = useCallback(
    async (boardId: string, nextTitle: string) => {
      const clean = nextTitle.trim();
      if (!clean || !editable) return;
      try {
        const renamed = await withSavedBoard(boardId, async (before, rev) => {
          if (adapter.renameBoardFile) {
            const updated = await adapter.renameBoardFile(boardId, clean);
            if (adapter !== adapterRef.current) return;
            redoStackRef.current = clearRedoForBoard(redoStackRef.current, boardId);
            adoptBoard(before, updated, rev, live => ({ ...live, title: updated.title, updatedAt: updated.updatedAt }));
          } else {
            mutateBoardById(boardId, b => renameBoard(b, clean), true, 'Renamed board');
          }
        });
        if (!renamed) return;
        if (adapter.renameBoardFile) {
          setProjectRevision(v => v + 1);
          if (activeBoardIdRef.current === boardId) {
            onActiveBoardChangeRef.current?.(boardId);
          }
        }
        popToast(`Renamed to ${clean}`);
      } catch (err) {
        setStatusMsg(err instanceof Error ? err.message : 'Could not rename board');
      }
    },
    [
      adapter, adapterRef, adoptBoard, editable, mutateBoardById, popToast, withSavedBoard,
      redoStackRef, activeBoardIdRef, onActiveBoardChangeRef, setStatusMsg,
    ],
  );

  const handleMoveBoardToProject = useCallback(
    async (boardId: string, targetProject: ProjectKey) => {
      if (!adapter.moveBoardToProject) return;
      try {
        const moved = await withSavedBoard(boardId, async () => { await adapter.moveBoardToProject!(boardId, targetProject); });
        if (!moved) return;
        setProjectRevision(v => v + 1);
        setActiveProjectKey(targetProject);
        if (activeBoardIdRef.current === boardId) {
          onActiveBoardChangeRef.current?.(boardId);
        }
        const destName = targetProject === '.' ? (workspaceRef.current?.site.title || 'Workspace') : targetProject.slice(2);
        popToast(`Moved board to ${destName}`);
      } catch (err) {
        setStatusMsg(err instanceof Error ? err.message : 'Could not move board');
      }
    },
    [adapter, activeBoardIdRef, onActiveBoardChangeRef, workspaceRef, popToast, withSavedBoard, setStatusMsg],
  );

  const handleRevealBoard = useCallback(
    async (boardId: string) => {
      if (!adapter.revealBoardInVault) return;
      const ok = await adapter.revealBoardInVault(boardId);
      if (ok) popToast('Revealed .storyboard.md in Vault');
    },
    [adapter, popToast],
  );

  const linkVaultPathsToActiveBoard = useCallback(
    (paths: readonly string[], anchorWorld?: { x: number; y: number }) => {
      if (!editable || !displayedActiveBoard || paths.length === 0) return;
      const targetBoardId = displayedActiveBoard.id;
      const basePos =
        anchorWorld ??
        computeSmartCenterPlacement(viewportCenterRef.current, displayedActiveBoard.items);
      let addedCount = 0;
      mutateBoardById(
        targetBoardId,
        b => {
          let next = b;
          paths.forEach((p, idx) => {
            const res = addVaultLinkItem(next, p, {
              x: Math.round(basePos.x + idx * 28),
              y: Math.round(basePos.y + idx * 24),
            });
            if (res.item) {
              next = res.board;
              addedCount += 1;
            }
          });
          return next;
        },
        true,
        paths.length === 1 ? 'Linked local file' : `Linked ${paths.length} local files`,
      );
      if (addedCount > 0) {
        popToast(addedCount === 1 ? 'Linked local Vault file!' : `Linked ${addedCount} Vault files!`);
      }
    },
    [editable, displayedActiveBoard, viewportCenterRef, mutateBoardById, popToast],
  );

  const handlePickVaultFile = useCallback(async () => {
    if (!adapter.pickVaultFile || !editable || !displayedActiveBoard) return;
    const chosen = await adapter.pickVaultFile();
    if (chosen) {
      linkVaultPathsToActiveBoard([chosen]);
    }
  }, [adapter, editable, displayedActiveBoard, linkVaultPathsToActiveBoard]);

  const handleDropVaultFiles = useCallback(
    (dataTransfer: DataTransfer | null, worldPos: { x: number; y: number }) => {
      if (!adapter.resolveDroppedVaultFiles || !editable || !displayedActiveBoard) return;
      const paths = adapter.resolveDroppedVaultFiles(dataTransfer, displayedActiveBoard.id);
      if (paths.length > 0) {
        linkVaultPathsToActiveBoard(paths, worldPos);
      }
    },
    [adapter, editable, displayedActiveBoard, linkVaultPathsToActiveBoard],
  );

  const handleOpenVaultFile = useMemo(() => adapter.openVaultFile?.bind(adapter), [adapter]);

  return {
    siteTitleError, confirmedTitleRef, commitSiteTitle, inFlightDeleteRef,
    newBoardTitle, setNewBoardTitle, setNewBoardTargetProject, handleCreateBoard, handleDeleteBoard,
    projectGroups, activeProjectKey, handleSelectProject, handleCreateProject,
    handleRenameBoard, handleMoveBoardToProject, handleRevealBoard,
    handlePickVaultFile, handleDropVaultFiles, handleOpenVaultFile,
  };
}
