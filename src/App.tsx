import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { AssetResolverProvider } from './api/AssetResolverContext';
import { TooltipHostProvider } from './api/TooltipHostContext';
import { defaultWebAdapter, type WorkspaceAdapter } from './api/storageAdapter';
import { orderBoards } from './core/boardOrder';
import { afterPaint } from './core/boardSwitchCache';
import {
  findBoardNode, findFreeNotePosition, openingBoard, readBoardSlugFromHash,
  syncBoardHashIfPresent, uniqueBoardSlug,
} from './core/boardUrlHash';
import {
  computeDropWorldPosition,
  computeSmartCenterPlacement,
  INBOX_DRAG_THRESHOLD,
  isPointInsideRect,
  shouldStartInboxDrag,
} from './core/inboxDrag';
import { findLinkedSourceItem } from './core/noteInspector';
import { addFreeText, deleteFreeText, moveFreeText, resizeFreeText, updateFreeText } from './core/freeText';
import { translateLassoSelection } from './core/lassoSelection';
import { isObsidianLocalLink } from './core/obsidianLinkParser';
import {
  clearRedoForBoard,
  latestUndoForBoard,
  pushUndoEntry,
  type BoardRedoEntry,
  type RemovedStrokeSlot,
  type WorkspaceUndoEntry,
} from './core/undoHistory';
import { formatHoseToastMessage, loadAllRubberHoseControls } from './core/rubberHoseBridge';
import { attachChildToParent, isNodePinned, resolveNodeDragPolicy, wouldCreateCycle } from './core/reparenting';
import {
  addAINote,
  addConnection,
  addJudgmentNote,
  addStroke,
  addVaultLinkItem,
  deleteConnection,
  deleteNode,
  deleteStrokes,
  moveNode,
  renameBoard,
  rewriteVaultLinkPath,
  setBoardPublished,
  setItemRating,
  setNodeVerdict,
  updateAINote,
  updateConnectionBend,
  updateConnectionLabel,
  updateConnectionStyle,
  updateStroke,
  updateItem,
  updateJudgmentNote,
} from './core/store';
import {
  groupBoardsByProject,
  type ProjectKey,
} from './core/projects';
import {
  normalizeSiteTitle,
  type BoardDocument,
  type CanvasItem,
  type CanvasTextItem,
  type Connection,
  type InboxItem,
  type RedlineStroke,
  type SiteConfig,
  type StarRating,
  type Verdict,
  type WorkspaceState,
} from './core/types';
import {
  INITIAL_INTERACTION_STATE,
  getBackdropVariant,
  getEvidenceTarget,
  getNoteTarget,
  type NoteTarget,
  reconcileInteractionState,
  resolveCanvasShortcut,
  workspaceInteractionReducer,
} from './core/workspaceOverlay';
import { StoryboardCanvas, type CanvasActions } from './components/StoryboardCanvas';
import { useBoardPersistence } from './components/useBoardPersistence';
import { useBoardTabDrag } from './components/useBoardTabDrag';
import { useBoardUndoRedo, type BoardDeleteFlight } from './components/useBoardUndoRedo';
import { fileToDataUrl, useCanvasPaste } from './components/useCanvasPaste';
import { useSilentCardRefresh } from './components/useSilentCardRefresh';
import { isEditingTarget, isEventOwnedByShell, registerWorkspaceShell } from './components/workspaceEvents';
import { EvidenceDrawer } from './components/EvidenceDrawer';
import type { CopiedAINote } from './components/NoteContextMenu';
import { NoteInspector } from './components/NoteInspector';
import { InboxDragGhost, InboxPanel } from './components/InboxPanel';
import { MobileStream } from './components/MobileStream';
import { WavyHoseNav } from './components/WavyHoseNav';

export { uniqueBoardSlug } from './core/boardUrlHash';

export interface AppProps {
  adapter?: WorkspaceAdapter;
  initialLoad?: Promise<WorkspaceState>;
  openingSize?: { width: number; height: number };
  initialBoardId?: string;
  initialFilePath?: string;
  resolveInitialBoardId?: () => string | undefined;
  onActiveBoardChange?: (boardId: string) => void;
  onRegisterFlush?: (flush: () => Promise<void>) => void;
  subscribeRefresh?: (refresh: () => void) => () => void;
  rubberHoseBasePath?: string;
  resolveRubberHoseUrl?: (name: string) => string;
  disableHashSync?: boolean;
  externalNotice?: string | null;
  singleFileMode?: boolean;
}

export const App: React.FC<AppProps> = ({
  adapter: providedAdapter,
  initialLoad,
  openingSize,
  initialBoardId,
  resolveInitialBoardId,
  onActiveBoardChange,
  onRegisterFlush,
  subscribeRefresh,
  rubberHoseBasePath,
  resolveRubberHoseUrl,
  disableHashSync = false,
  externalNotice = null,
  singleFileMode = false,
}) => {
  const adapter = providedAdapter ?? defaultWebAdapter;
  const adapterRef = useRef(adapter);
  adapterRef.current = adapter;
  const showPublishState = adapter.supportsPublishToggle !== false;
  // Opening hints can arrive after the file. They select a board on load,
  // but changing a hint must never reload a pane with unsaved edits.
  const resolveOpeningId = () => resolveInitialBoardId?.() ?? initialBoardId;
  const resolveInitialBoardIdRef = useRef(resolveOpeningId);
  resolveInitialBoardIdRef.current = resolveOpeningId;
  const onActiveBoardChangeRef = useRef(onActiveBoardChange);
  onActiveBoardChangeRef.current = onActiveBoardChange;
  const tabsLabelId = useId();
  const appShellRef = useRef<HTMLDivElement | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceState | null>(() => adapter.peekCachedWorkspace?.() ?? null);
  // A replacement adapter can render before its workspace replaces the previous selection.
  const [workspaceAdapter, setWorkspaceAdapter] = useState<WorkspaceAdapter | null>(workspace ? adapter : null);
  const initialRef = useRef<{ adapter: WorkspaceAdapter; workspace: WorkspaceState | null; initialLoad?: Promise<WorkspaceState> } | null>(
    { adapter, workspace, initialLoad },
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeBoardId, setActiveBoardId] = useState<string | null>(() =>
    workspace ? openingBoard(workspace.boards, resolveOpeningId(), disableHashSync).id : null,
  );
  const [rawInteraction, dispatchInteraction] = useReducer(
    workspaceInteractionReducer,
    INITIAL_INTERACTION_STATE,
  );
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ message: string; anchor: 'left' | 'right' } | null>(null);
  const sessionCapturedIdsRef = useRef(new Set<string>());
  const [freshCapturedId, setFreshCapturedId] = useState<string | null>(null);
  const freshCapturedTimerRef = useRef<number | null>(null);
  const [siteTitleError, setSiteTitleError] = useState<string | null>(null);
  const [mobileLinkedBoard, setMobileLinkedBoard] = useState<{ boardId: string | null; seq: number }>({
    boardId: null,
    seq: 0,
  });
  const [newBoardTitle, setNewBoardTitle] = useState('');
  const [activeProjectKey, setActiveProjectKey] = useState<ProjectKey>('.');
  const [newBoardTargetProject, setNewBoardTargetProject] = useState<ProjectKey>('.');
  const [projectRevision, setProjectRevision] = useState(0);
  const inFlightDeleteRef = useRef(new Map<string, BoardDeleteFlight>());
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [dragPreview, setDragPreview] = useState<{
    boardId: string;
    nodeId: string;
    x: number;
    y: number;
  } | null>(null);
  const boardIntentSeqRef = useRef(0);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false,
  );

  const viewportCenterRef = useRef({ x: 180, y: 180 });
  const canvasActionsRef = useRef<CanvasActions | null>(null);
  const [inboxDrag, setInboxDrag] = useState<{
    item: InboxItem;
    attachGhost: React.RefCallback<HTMLDivElement>;
  } | null>(null);
  const cancelInboxDragRef = useRef<(() => void) | null>(null);
  const suppressedInboxPinRef = useRef<string | null>(null);
  const workspaceRef = useRef<WorkspaceState | null>(workspace);
  const overlayKindRef = useRef(rawInteraction.overlay.kind);
  const undoStackRef = useRef<WorkspaceUndoEntry[]>([]);
  const redoStackRef = useRef<BoardRedoEntry[]>([]);
  const [, setUndoVersion] = useState(0);
  const bumpUndoVersion = useCallback(() => setUndoVersion(v => v + 1), []);
  const siteQueueRef = useRef<Promise<void>>(Promise.resolve());
  const titleRevisionRef = useRef(0);
  const confirmedTitleRef = useRef<string | null>(null);
  const confirmedBoardOrderRef = useRef<string[]>([]);
  const confirmedServerBoardOrderRef = useRef<string[] | undefined>(undefined);
  const activeBoardIdRef = useRef<string | null>(activeBoardId);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const titleComposingRef = useRef(false);
  const cancelTitleRef = useRef(false);
  const pendingTitleBlurRef = useRef(false);

  workspaceRef.current = workspace;

  const popToast = useCallback((message: string, anchor?: 'left' | 'right') => {
    setNotice({
      message: formatHoseToastMessage(message),
      anchor: anchor ?? (overlayKindRef.current === 'inbox' ? 'right' : 'left'),
    });
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 2400);
    return () => window.clearTimeout(timer);
  }, [notice]);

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

  const editable = workspace?.mode === 'local';
  const {
    tabDrag, siteOrderError, boardTabsRef, cancelActiveTabDragRef, suppressedTabClickSlugRef,
    commitBoardOrder, persistSiteBoardOrder, startTabDrag,
  } = useBoardTabDrag({
    editable, isMobile, adapterRef, workspaceRef, setWorkspace, popToast,
    siteQueueRef, confirmedBoardOrderRef, confirmedServerBoardOrderRef,
  });
  const siteError = siteOrderError ?? siteTitleError;

  const workspaceReady = workspace !== null;
  useEffect(() => {
    if (!workspaceReady) return;
    return afterPaint(() => {
      void loadAllRubberHoseControls(['rating'], { basePath: rubberHoseBasePath, resolveUrl: resolveRubberHoseUrl });
    });
  }, [workspaceReady, rubberHoseBasePath, resolveRubberHoseUrl]);

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // The subscription cleans up before the outgoing adapter flushes. The persistence refs
  // are stable, and scheduleBoardSave changes only when the adapter changes.
  useEffect(() => {
    let alive = true;
    const initial = initialRef.current?.adapter === adapter ? initialRef.current : null;
    initialRef.current = null;
    const cached = initial ? initial.workspace : adapter.peekCachedWorkspace?.();
    let cancel: (() => void) | undefined;
    setLoadError(null);
    const applyWorkspace = (data: WorkspaceState) => {
      if (!alive) return;
      let next = data.boards.length <= 1 ? data : { ...data, boards: orderBoards(data.boards, data.site.boardOrder) };
      const getPendingBoard = adapter.getPendingBoard;
      if (data.mode === 'local' && getPendingBoard) {
        const boards = next.boards.map(board => {
          const pending = getPendingBoard(board);
          if (!pending) return board;
          if (pending.recovered) {
            const error = 'Recovered an unsaved draft. Edit the board to retry saving.';
            const rev = (boardRevisionRef.current.get(board.id) ?? 0) + 1;
            boardRevisionRef.current.set(board.id, rev);
            pendingBoardRef.current.set(board.id, { board: pending.board, rev, error, buffered: true });
            setStatusMsg(error);
          } else {
            // The Vault renamed a link before the live subscription had a workspace.
            scheduleBoardSave(pending.board, true);
          }
          return pending.board;
        });
        if (boards.some((board, index) => board !== next.boards[index])) next = { ...next, boards };
      }
      undoStackRef.current = [];
      redoStackRef.current = [];
      // The local web editor supports undoing the last loaded sketch. Capture
      // its identity once, never infer an operation from a live vault board.
      if (next.mode === 'local' && !adapter.getBoardFilePath) {
        for (const board of next.boards) {
          const stroke = board.strokes?.at(-1);
          if (stroke) undoStackRef.current = pushUndoEntry(undoStackRef.current, {
            kind: 'stroke-op', boardId: board.id, op: { kind: 'add', stroke: structuredClone(stroke) }, loaded: true,
          });
        }
      }
      confirmedTitleRef.current = next.site.title;
      confirmedServerBoardOrderRef.current = next.site.boardOrder;
      confirmedBoardOrderRef.current = next.boards.map(b => b.slug);
      workspaceRef.current = next;
      setWorkspace(next);
      setWorkspaceAdapter(adapter);
      const { id, linkedId } = openingBoard(next.boards, resolveInitialBoardIdRef.current(), disableHashSync);
      activeBoardIdRef.current = id;
      setActiveBoardId(id);
      if (id && !disableHashSync) setMobileLinkedBoard(prev => ({ boardId: linkedId, seq: prev.seq + 1 }));
    };
    let refreshGeneration = 0;
    const refresh = () => {
      const boardId = activeBoardIdRef.current;
      if (!boardId || !adapter.revalidateWorkspace) return;
      const revision = boardRevisionRef.current.get(boardId);
      const generation = ++refreshGeneration;
      // A completed save leaves a revision behind. Only pending work or a
      // change during the read prevents this pane adopting the disk version.
      const clean = () => alive && generation === refreshGeneration && adapterRef.current === adapter &&
        activeBoardIdRef.current === boardId && boardRevisionRef.current.get(boardId) === revision &&
        !pendingBoardRef.current.has(boardId) && !inFlightSaveRef.current.has(boardId) &&
        !saveTimersRef.current.has(boardId) && !boardQueueRef.current.has(boardId) &&
        !deletedBoardRef.current.has(boardId) &&
        !appShellRef.current?.querySelector('[data-free-text-editor], .sb-edge-input');
      if (!clean()) return;
      cancel?.();
      cancel = afterPaint(() => {
        void adapter.revalidateWorkspace?.(clean).then(fresh => {
          if (!fresh?.changed || !clean() || fresh.commit?.() === false) return;
          canvasActionsRef.current?.evictBoardCache(boardId);
          applyWorkspace(fresh.workspace);
        }).catch(error => {
          if (clean()) setStatusMsg(error instanceof Error ? error.message : 'Failed to refresh storyboard');
        });
      });
    };
    if (cached) {
      applyWorkspace(cached);
      // If the native preload finished before React ran, the cache already
      // contains a fresh vault.read from this very open.
      if (!initial?.initialLoad) refresh();
    } else {
      activeBoardIdRef.current = null;
      setWorkspace(null);
      setWorkspaceAdapter(null);
      const loader = initial?.initialLoad ?? adapter.loadWorkspace();
      void loader.then(applyWorkspace).catch(err => {
        if (!alive) return;
        setLoadError(err instanceof Error ? err.message : 'Failed to load workspace');
      });
    }
    const unsubscribe = subscribeRefresh?.(refresh);
    return () => {
      alive = false;
      cancel?.();
      unsubscribe?.();
    };
  }, [adapter, disableHashSync, subscribeRefresh]);

  useEffect(() => {
    if (disableHashSync || typeof window === 'undefined') return;
    const onHashChange = () => {
      const current = workspaceRef.current;
      if (!current || current.boards.length === 0) return;
      const hash = window.location?.hash ?? '';
      if (hash !== '' && !/^#board=/i.test(hash)) return;

      const slug = readBoardSlugFromHash();
      const matched = slug ? current.boards.find(b => b.slug === slug) : null;
      const target = matched ?? current.boards[0];
      setMobileLinkedBoard(prev => ({ boardId: matched ? matched.id : null, seq: prev.seq + 1 }));
      if (!target) return;

      boardIntentSeqRef.current += 1;
      if (target.id === activeBoardIdRef.current) return;
      canvasActionsRef.current?.flushFreeTextDraft();
      activeBoardIdRef.current = target.id;
      setDragPreview(null);
      setActiveBoardId(target.id);
      dispatchInteraction({ type: 'SWITCH_BOARD', boardId: target.id });
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (!disableHashSync && typeof document !== 'undefined' && workspace) {
      document.title = workspace.site.title;
    }
  }, [disableHashSync, workspace, workspace?.site.title]);

  useEffect(() => {
    if (!editingTitle || isMobile || !editable) {
      titleComposingRef.current = false;
      pendingTitleBlurRef.current = false;
      cancelTitleRef.current = false;
      if ((isMobile || !editable) && editingTitle) {
        setEditingTitle(false);
      }
      return;
    }
    const input = titleInputRef.current;
    if (input) {
      input.focus?.();
      input.select?.();
    }
  }, [editingTitle, isMobile, editable]);

  const startEditTitle = useCallback(() => {
    const current = workspaceRef.current;
    if (!current || current.mode !== 'local') return;
    cancelTitleRef.current = false;
    titleComposingRef.current = false;
    pendingTitleBlurRef.current = false;
    setTitleDraft(current.site.title);
    setEditingTitle(true);
  }, []);

  const commitSiteTitle = useCallback(
    (raw: string) => {
      setEditingTitle(false);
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
    [popToast],
  );

  const activeBoard: BoardDocument | null = useMemo(() => {
    if (!workspace || workspace.boards.length === 0) return null;
    return workspace.boards.find(b => b.id === activeBoardId) ?? workspace.boards[0];
  }, [workspace, activeBoardId]);

  activeBoardIdRef.current = activeBoard?.id ?? activeBoardId;

  useEffect(() => {
    if (activeBoard?.id && activeBoard.id === activeBoardIdRef.current) {
      onActiveBoardChangeRef.current?.(activeBoard.id);
    }
  }, [activeBoard?.id, adapter]);

  const displayedActiveBoard: BoardDocument | null = useMemo(() => {
    if (!activeBoard) return null;
    if (dragPreview && dragPreview.boardId === activeBoard.id) {
      return moveNode(activeBoard, dragPreview.nodeId, dragPreview.x, dragPreview.y);
    }
    return activeBoard;
  }, [activeBoard, dragPreview]);

  // Defensively reconcile overlay, edit tools, and dangling connectFromId against live boards
  const interaction = useMemo(() => {
    if (!workspace) return rawInteraction;
    const base = reconcileInteractionState(rawInteraction, workspace.boards, editable);
    if (base.connectFromId !== null && !findBoardNode(activeBoard, base.connectFromId)) {
      return { ...base, connectFromId: null };
    }
    return base;
  }, [rawInteraction, workspace, editable, activeBoard]);

  const overlayKind = interaction.overlay.kind;
  overlayKindRef.current = overlayKind;

  useLayoutEffect(() => {
    if (statusMsg || siteError || externalNotice) setNotice(null);
    else if (overlayKind === 'inbox') setNotice(prev => prev?.anchor === 'left' ? null : prev);
  }, [overlayKind, statusMsg, siteError, externalNotice]);

  useEffect(() => {
    // A pending capture can also finish after the user has closed the Inbox.
    if (overlayKind === 'inbox') return;
    sessionCapturedIdsRef.current.clear();
    cancelFreshTimer();
    setFreshCapturedId(null);
  }, [overlayKind, freshCapturedId, cancelFreshTimer]);

  useLayoutEffect(() => {
    suppressedInboxPinRef.current = null;
    return () => cancelInboxDragRef.current?.();
  }, [activeBoard?.id, interaction.overlay.kind, editable, isMobile, busy]);

  // Keep reducer state synchronized with reconciliation so Escape never consumes a press on stale state
  useEffect(() => {
    if (rawInteraction.overlay.kind !== interaction.overlay.kind && interaction.overlay.kind === 'none') {
      dispatchInteraction({ type: 'CLOSE_OVERLAY' });
    }
    if (rawInteraction.connectFromId !== interaction.connectFromId) {
      dispatchInteraction({ type: 'SET_CONNECT_FROM', nodeId: interaction.connectFromId });
    }
    if (rawInteraction.tool !== interaction.tool) {
      dispatchInteraction({ type: 'SET_TOOL', tool: interaction.tool, editable });
    }
  }, [rawInteraction, interaction, editable]);

  const evidenceTarget = getEvidenceTarget(interaction);
  const noteTarget = getNoteTarget(interaction);
  const previousNote = useRef<NoteTarget | null>(null);
  useEffect(() => {
    const previous = previousNote.current;
    previousNote.current = noteTarget;
    if (previous && interaction.overlay.kind === 'none' && previous.boardId === activeBoard?.id) {
      const shell = appShellRef.current;
      const target = shell?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(previous.noteId)}"]`);
      target?.focus({ preventScroll: true });
    }
  }, [noteTarget, interaction.overlay.kind, activeBoard?.id]);

  const selectedContext = useMemo(() => {
    if (!workspace || !evidenceTarget) return { board: null, item: null };
    const board = workspace.boards.find(b => b.id === evidenceTarget.boardId) ?? null;
    const item = board?.items.find(i => i.id === evidenceTarget.itemId) ?? null;
    return { board, item };
  }, [workspace, evidenceTarget]);

  const {
    saveTimersRef, pendingBoardRef, inFlightSaveRef, deletedBoardRef, boardRevisionRef, boardQueueRef,
    enqueueBoardOp, withSavedBoard, scheduleBoardSave, discardBoardSaves, adoptBoard, mutateBoardById, mutateActiveBoard,
  } = useBoardPersistence({
    adapter, adapterRef, activeBoardId, workspaceRef, setWorkspace, setStatusMsg, overlayKindRef,
    undoStackRef, redoStackRef, setUndoVersion, onRegisterFlush,
  });

  useSilentCardRefresh({
    editable, adapter, adapterRef, targetBoardId: selectedContext.board?.id ?? null,
    targetItem: workspaceAdapter === adapter ? selectedContext.item : null, mutateBoardById,
  });

  const { recordStroke, demoteCard, handleUndoStroke, handleRedoBoard } = useBoardUndoRedo({
    adapter, adapterRef, activeBoardId, activeBoardIdRef, workspaceRef, setWorkspace, setActiveBoardId,
    setStatusMsg, dispatchInteraction, popToast, disableHashSync, canvasActionsRef,
    undoStackRef, redoStackRef, bumpUndoVersion, inFlightDeleteRef, confirmedBoardOrderRef,
    boardRevisionRef, deletedBoardRef, enqueueBoardOp, withSavedBoard, adoptBoard,
    discardBoardSaves, mutateBoardById, persistSiteBoardOrder,
  });

  const addStaggeredPinkNote = useCallback(
    (baseX?: number, baseY?: number, initial?: { text?: string; verdict?: Verdict; width?: number }) => {
      const current = workspaceRef.current;
      if (!current || current.mode !== 'local' || current.boards.length === 0) return;
      const target = current.boards.find(b => b.id === activeBoardId) ?? current.boards[0];
      if (!target) return;

      const { x, y } = findFreeNotePosition(
        target,
        baseX ?? viewportCenterRef.current.x,
        baseY ?? viewportCenterRef.current.y,
        24,
        24,
      );
      dispatchInteraction({ type: 'CLOSE_OVERLAY' });
      dispatchInteraction({ type: 'SET_TOOL', tool: 'select', editable });
      mutateBoardById(
        target.id,
        b => addJudgmentNote(b, {
          x, y, text: initial?.text ?? '',
          width: initial?.width,
          ...(initial?.verdict && initial.verdict !== 'none' ? { verdict: initial.verdict } : {}),
        }),
        true,
        'Added margin note',
      );
    },
    [activeBoardId, editable, mutateBoardById],
  );

  const shellMounted = !!workspace && !loadError;
  useLayoutEffect(() => {
    const shell = appShellRef.current;
    if (shell) return registerWorkspaceShell(shell);
  }, [shellMounted, isMobile]);

  // Global studio keyboard shortcuts (desktop + mobile Escape) driven by pure resolveCanvasShortcut
  useEffect(() => {
    if (!workspace) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (!isEventOwnedByShell(appShellRef.current, e)) return;
      if (e.key === 'Enter' || e.key === ' ') suppressedInboxPinRef.current = null;
      if (e.key === 'Escape' && appShellRef.current?.querySelector?.('.sb-hose-ctx-menu')) return;
      const editing = isEditingTarget(e.target);
      if (interaction.overlay.kind === 'note') return;
      if (interaction.overlay.kind === 'evidence' && (
        appShellRef.current?.querySelector?.('[data-image-lightbox]') ||
        ((e.metaKey || e.ctrlKey) && e.key === '0')
      )) return;

      if (isMobile) {
        if (e.key === 'Escape' && !editing && interaction.overlay.kind !== 'none') {
          e.preventDefault();
          dispatchInteraction({ type: 'CLOSE_OVERLAY' });
        }
        return;
      }

      const cmd = resolveCanvasShortcut(e, {
        editable,
        isEditingText: editing,
        overlayKind: interaction.overlay.kind,
      });
      if (!cmd) return;

      if (e.repeat) {
        if (cmd.kind === 'add-pink-note') return;
        if (
          cmd.kind === 'action' &&
          (cmd.action.type === 'TOGGLE_TOOL' ||
            cmd.action.type === 'TOGGLE_INBOX' ||
            cmd.action.type === 'TOGGLE_NEW_BOARD')
        ) {
          return;
        }
      }

      if (cmd.kind === 'action') {
        if (cmd.action.type === 'ESCAPE' && editing && interaction.overlay.kind !== 'new-board') {
          (e.target as HTMLElement | null)?.blur?.();
          return;
        }
        if (cmd.action.type === 'ESCAPE' && cancelActiveTabDragRef.current?.()) {
          e.preventDefault();
          return;
        }
        if (
          cmd.action.type === 'ESCAPE' &&
          interaction.overlay.kind === 'none' &&
          (canvasActionsRef.current?.cancelLassoSelection?.() || canvasActionsRef.current?.cancelEraserDrag())
        ) {
          e.preventDefault();
          return;
        }
        e.preventDefault();
        dispatchInteraction(cmd.action);
        return;
      }

      e.preventDefault();
      if (cmd.kind === 'add-pink-note') {
        addStaggeredPinkNote();
      } else if (cmd.kind === 'undo-stroke') {
        handleUndoStroke();
      } else if (cmd.kind === 'redo-board') {
        handleRedoBoard();
      } else if (cmd.kind === 'fit-board') {
        canvasActionsRef.current?.fitBoard();
      } else if (cmd.kind === 'focus-frame') {
        canvasActionsRef.current?.focusFrame(cmd.direction);
      } else if (cmd.kind === 'zoom') {
        canvasActionsRef.current?.zoomBy(cmd.delta);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isMobile,
    workspace,
    editable,
    cancelActiveTabDragRef,
    interaction.overlay.kind,
    activeBoard,
    addStaggeredPinkNote,
    handleUndoStroke,
    handleRedoBoard,
    mutateActiveBoard,
    popToast,
  ]);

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
      setNotice(null);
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
    editable, overlayKind: interaction.overlay.kind, onPasteImageFile: handlePasteImageFile,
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
        setNotice(null);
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
      setNotice(null);
      setStatusMsg(err instanceof Error && err.message.trim() ? err.message : 'Could not pin onto canvas');
    } finally {
      endBusyAction();
    }
  };

  const startInboxDrag = (item: InboxItem, e: React.PointerEvent, panelRect: DOMRect | null) => {
    const shell = appShellRef.current;
    if (!shell || !activeBoard || busy || cancelInboxDragRef.current) return;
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
      if (ev.key !== 'Escape' || ev.isComposing || ev.keyCode === 229) return;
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
      if (world) void handlePromoteInbox(drag.item.id, computeDropWorldPosition(world, drag.item.sourceKind));
    }

    cancelInboxDragRef.current = finish;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', finish);
    window.addEventListener('keydown', onEscape, true);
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
      setNotice(null);
      setStatusMsg(err instanceof Error && err.message.trim() ? err.message : 'Delete failed');
    } finally {
      endBusyAction();
    }
  };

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
      setUndoVersion(v => v + 1);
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
      setDragPreview(prev => (prev?.boardId === boardId ? null : prev));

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
      setUndoVersion(v => v + 1);

      const flight = {
        cancelledByUndo: false,
        succeeded: null as boolean | null,
      };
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
          setUndoVersion(v => v + 1);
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
      adapter,
      deletedBoardRef,
      discardBoardSaves,
      disableHashSync,
      enqueueBoardOp,
      inFlightSaveRef,
      pendingBoardRef,
      persistSiteBoardOrder,
      popToast,
      scheduleBoardSave,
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
  }, [adapter, mutateBoardById]);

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
      setDragPreview(null);
      setActiveBoardId(target.id);
      dispatchInteraction({ type: 'SWITCH_BOARD', boardId: target.id });
    },
    [projectGroups, activeBoard, disableHashSync],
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
    [adapter, popToast],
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
    [adapter, adoptBoard, editable, mutateBoardById, popToast, withSavedBoard],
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
    [adapter, popToast, withSavedBoard],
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
    [editable, displayedActiveBoard, mutateBoardById, popToast],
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

  if (loadError) {
    return (
      <div className="sb-boot-screen">
        <h1>Failed to load workspace</h1>
        <p>{loadError}</p>
      </div>
    );
  }

  if (!workspace) {
    return (
      <div className="sb-boot-screen">
        <p>Loading Storyboard…</p>
      </div>
    );
  }

  const clearDragPreview = (nodeId: string, boardId: string) => {
    setDragPreview(prev => prev?.boardId === boardId && prev.nodeId === nodeId ? null : prev);
  };

  const removeNode = (board: BoardDocument, id: string) => {
    if (!editable) return;
    const kind = board.items.some(item => item.id === id) ? 'card' : 'note';
    // The clicked control disappears. Keep the next keyboard event in this pane.
    appShellRef.current?.focus?.({ preventScroll: true });
    dispatchInteraction({ type: 'DELETE_NODE', boardId: board.id, nodeId: id });
    mutateBoardById(board.id, b => deleteNode(b, id), true, { kind, id });
    popToast(`Removed ${kind} · ⌘Z to undo`);
  };

  const returnCardToInbox = (board: BoardDocument, itemId: string) => {
    if (!editable) return;
    if (!adapter.demoteToInbox) return removeNode(board, itemId);
    appShellRef.current?.focus?.({ preventScroll: true });
    dispatchInteraction({ type: 'DELETE_NODE', boardId: board.id, nodeId: itemId });
    void demoteCard(board.id, itemId);
  };

  const openNote = (boardId: string, noteKind: NoteTarget['noteKind'], noteId: string) => {
    boardIntentSeqRef.current += 1;
    dispatchInteraction({ type: 'OPEN_NOTE', boardId, noteKind, noteId });
  };
  const addPastedAINote = (x: number, y: number, initial: Omit<CopiedAINote, 'kind'>) => {
    if (!activeBoard) return;
    const { verdict, ...content } = initial;
    mutateBoardById(activeBoard.id, b => addAINote(b, {
      ...findFreeNotePosition(b, x, y, 24, 24),
      ...content,
      ...(verdict && verdict !== 'none' ? { verdict } : {}),
    }), true, 'Added collaborator note');
  };
  const changeStamp = (boardId: string, nodeId: string, verdict: Verdict) => {
    mutateBoardById(boardId, b => setNodeVerdict(b, nodeId, verdict), true, 'Changed stamp');
    popToast(verdict === 'keep' ? 'Marked KEEP!' : verdict === 'reject' ? 'Crossed out!' : 'Cleared mark');
  };
  const noteBoard = noteTarget && workspace.boards.find(b => b.id === noteTarget.boardId);
  const note = noteBoard && noteTarget && (noteTarget.noteKind === 'ai' ? noteBoard.aiNotes : noteBoard.judgmentNotes)
    .find(n => n.id === noteTarget.noteId);
  const inspector = noteTarget && noteBoard && note && (
    <NoteInspector
      key={`${noteBoard.id}:${noteTarget.noteKind}:${note.id}`}
      note={note}
      editable={editable && !isMobile}
      linkedSource={findLinkedSourceItem(noteBoard, noteTarget.noteKind, note.id)}
      onClose={() => dispatchInteraction({ type: 'CLOSE_OVERLAY' })}
      onJumpToSource={item => dispatchInteraction({ type: 'OPEN_EVIDENCE', boardId: noteBoard.id, itemId: item.id })}
      onChangeText={text => mutateBoardById(noteBoard.id, b => updateJudgmentNote(b, note.id, text), false)}
      onSetVerdict={editable && !isMobile
        ? verdict => changeStamp(noteBoard.id, note.id, verdict) : undefined}
      onUpdateAINoteCommentary={commentary =>
        mutateBoardById(noteBoard.id, b => updateAINote(b, note.id, { commentary }), true, 'Edited AI commentary')
      }
      onLocateOnBoard={isMobile ? undefined : () => {
        dispatchInteraction({ type: 'CLOSE_OVERLAY' });
        canvasActionsRef.current?.focusNode(note.id);
      }}
    />
  );

  // In an embedded workspace Obsidian also treats landmark labels as hover hints.
  const embedded = Boolean(providedAdapter);
  const withProviders = (shell: React.ReactNode) => (
    <TooltipHostProvider mode={embedded ? 'obsidian' : 'web'}>
      <AssetResolverProvider resolver={adapter.resolveAssetUrl}>{shell}</AssetResolverProvider>
    </TooltipHostProvider>
  );

  if (isMobile) {
    const mobileEvidenceOpen = Boolean(selectedContext.item && selectedContext.board);
    return withProviders(
      <div
        ref={appShellRef}
        className="sb-app-shell is-mobile"
        data-overlay={mobileEvidenceOpen ? 'evidence' : inspector ? 'note' : 'none'}
      >
        <MobileStream
          site={workspace.site}
          boards={workspace.boards}
          linkedBoardId={mobileLinkedBoard.boardId}
          linkedBoardSeq={mobileLinkedBoard.seq}
          onOpenNote={(board, kind, id) => {
            setActiveBoardId(board.id);
            openNote(board.id, kind, id);
          }}
          onSelectItem={(board, item) => {
            setActiveBoardId(board.id);
            dispatchInteraction({ type: 'OPEN_EVIDENCE', boardId: board.id, itemId: item.id });
          }}
        />
        {(mobileEvidenceOpen || inspector) && (
          <div
            className="sb-overlay-backdrop is-frosted-paper"
            data-overlay-backdrop="frosted-paper"
            aria-hidden="true"
            onClick={() => dispatchInteraction({ type: 'BACKDROP_CLICK' })}
          />
        )}
        {inspector}
        <EvidenceDrawer
          item={selectedContext.item}
          board={selectedContext.board}
          editable={false}
          onOpenVaultFile={handleOpenVaultFile}
          onClose={() => dispatchInteraction({ type: 'CLOSE_OVERLAY' })}
        />
      </div>
    );
  }

  const backdropVariant = getBackdropVariant(interaction.overlay);
  const latestUndo = latestUndoForBoard(undoStackRef.current, displayedActiveBoard?.id ?? null);
  // The canvas already enables Undo for loaded ink. Only report session edits here.
  const nextUndo = latestUndo?.kind === 'stroke-op' && latestUndo.loaded ? null : latestUndo;
  const undoLabel = nextUndo?.kind === 'inbox-demote' ? 'Undo card removal'
    : nextUndo?.kind === 'board-snapshot' && nextUndo.deleted
    ? `Undo ${nextUndo.deleted.kind} removal`
    : nextUndo && nextUndo.kind !== 'stroke-op' ? 'Undo last action' : 'Undo sketch';

  return withProviders(
    <div
      ref={appShellRef}
      tabIndex={-1}
      className={singleFileMode ? 'sb-app-shell is-single-file' : 'sb-app-shell'}
      data-overlay={overlayKind}
      data-inbox-dragging={inboxDrag ? 'true' : undefined}
    >
      {/* Left-Center 120fps Wavy Rubber Hose Navigation (omitted in Excalidraw single-file Obsidian mode) */}
      {!singleFileMode && (
      <WavyHoseNav
        projects={projectGroups}
        activeProjectKey={activeProjectKey}
        activeBoardId={activeBoard?.id ?? null}
        totalBoardCount={workspace.boards.length}
        editable={editable}
        embedded={embedded}
        tabsLabelId={tabsLabelId}
        showPublishState={showPublishState}
        newBoardOpen={overlayKind === 'new-board'}
        workspaceTitle={workspace.site.title}
        editingTitle={editingTitle}
        titleDraft={titleDraft}
        titleInputRef={titleInputRef}
        titleComposingRef={titleComposingRef}
        pendingTitleBlurRef={pendingTitleBlurRef}
        cancelTitleRef={cancelTitleRef}
        onStartEditTitle={startEditTitle}
        onTitleDraftChange={setTitleDraft}
        onCommitSiteTitle={commitSiteTitle}
        onCancelEditTitle={() => setEditingTitle(false)}
        onSelectProject={handleSelectProject}
        onSelectBoard={(b, e) => {
          const isKeyboardClick = e.detail === 0;
          if (isKeyboardClick) {
            suppressedTabClickSlugRef.current = null;
          } else if (suppressedTabClickSlugRef.current === b.slug) {
            suppressedTabClickSlugRef.current = null;
            return;
          }
          boardIntentSeqRef.current += 1;
          if (!disableHashSync) {
            syncBoardHashIfPresent(b.slug, confirmedBoardOrderRef.current[0] === b.slug);
          }
          if (activeBoardIdRef.current === b.id) return;
          activeBoardIdRef.current = b.id;
          setDragPreview(null);
          setActiveBoardId(b.id);
          dispatchInteraction({ type: 'SWITCH_BOARD', boardId: b.id });
        }}
        onToggleNewBoard={projKey => {
          setNewBoardTargetProject(projKey);
          dispatchInteraction({ type: 'TOGGLE_NEW_BOARD', editable });
        }}
        onReorderBoard={(slug, direction) => {
          const liveBoards = workspaceRef.current?.boards ?? workspace.boards;
          const group = projectGroups.find(p => p.boards.some(b => b.slug === slug));
          if (group && group.boards.length > 1) {
            const localIdx = group.boards.findIndex(b => b.slug === slug);
            const targetLocalIdx = Math.max(0, Math.min(group.boards.length - 1, localIdx + direction));
            if (targetLocalIdx === localIdx) return;
            const neighborSlug = group.boards[targetLocalIdx].slug;
            const neighborGlobalIdx = liveBoards.findIndex(b => b.slug === neighborSlug);
            if (neighborGlobalIdx >= 0) commitBoardOrder(slug, neighborGlobalIdx);
            return;
          }
          const curIdx = liveBoards.findIndex(b => b.slug === slug);
          if (curIdx < 0) return;
          const nextIdx = Math.max(0, Math.min(liveBoards.length - 1, curIdx + direction));
          if (nextIdx !== curIdx) commitBoardOrder(slug, nextIdx);
        }}
        boardTabsRef={boardTabsRef}
        tabDrag={tabDrag}
        onStartTabDrag={startTabDrag}
        onCreateProject={adapter.createProject ? handleCreateProject : undefined}
        onRenameBoard={handleRenameBoard}
        onMoveBoardToProject={adapter.moveBoardToProject ? handleMoveBoardToProject : undefined}
        onRevealBoard={adapter.revealBoardInVault ? handleRevealBoard : undefined}
        onOpenAsMarkdown={adapter.openAsMarkdown ? id => adapter.openAsMarkdown?.(id) : undefined}
        onTogglePublished={
          showPublishState
            ? target => {
                const nextPub = !target.published;
                mutateBoardById(target.id, b => setBoardPublished(b, nextPub), true, 'Changed visibility');
                popToast(nextPub ? 'Published to Public!' : 'Moved to Draft');
              }
            : undefined
        }
        onDeleteBoard={handleDeleteBoard}
        getBoardFilePath={adapter.getBoardFilePath ? id => adapter.getBoardFilePath?.(id) ?? null : undefined}
      />
      )}

      {(externalNotice || siteError || (statusMsg && overlayKind !== 'inbox')) && (
        <div className="sb-toast-error" role="alert" aria-live="assertive">
          {externalNotice ?? siteError ?? statusMsg}
        </div>
      )}

      {displayedActiveBoard ? (
        <StoryboardCanvas
          board={displayedActiveBoard}
          openingSize={openingSize}
          layoutCache={adapter.getLayoutCache?.() ?? null}
          embedded={embedded}
          editable={editable}
          selectedItemId={selectedContext.item?.id ?? null}
          inboxCount={workspace.inbox.length}
          inboxOpen={overlayKind === 'inbox'}
          tool={interaction.tool}
          connectFromId={interaction.connectFromId}
          overlayOpen={overlayKind !== 'none'}
          viewportCenterRef={viewportCenterRef}
          canvasActionsRef={canvasActionsRef}
          onSetTool={tool => dispatchInteraction({ type: 'SET_TOOL', tool, editable })}
          onToggleTool={tool => dispatchInteraction({ type: 'TOGGLE_TOOL', tool, editable })}
          onSetConnectFrom={nodeId => dispatchInteraction({ type: 'SET_CONNECT_FROM', nodeId })}
          onCompleteConnection={() => dispatchInteraction({ type: 'COMPLETE_CONNECTION' })}
          onOpenNote={(kind, id) => openNote(displayedActiveBoard.id, kind, id)}
          onSelectItem={(item: CanvasItem | null) => {
            if (item) {
              boardIntentSeqRef.current += 1;
              dispatchInteraction({ type: 'OPEN_EVIDENCE', boardId: displayedActiveBoard.id, itemId: item.id });
            } else {
              dispatchInteraction({ type: 'CLOSE_OVERLAY' });
            }
          }}
          onClearDragPreview={clearDragPreview}
          onMoveNode={(nodeId, x, y, commit, boardIdOverride) => {
            const targetBoardId = boardIdOverride ?? displayedActiveBoard.id;
            if (!commit) {
              setDragPreview({ boardId: targetBoardId, nodeId, x, y });
              return;
            }
            clearDragPreview(nodeId, targetBoardId);
            const current = workspaceRef.current;
            const live = findBoardNode(current?.boards.find(b => b.id === targetBoardId), nodeId);
            if (!live || (live.x === x && live.y === y) || activeBoardIdRef.current !== targetBoardId) return;
            // The pointerdown callback captures the board that admitted the gesture.
            // A card already pinned then could only be dragged with Alt.
            const start = findBoardNode(displayedActiveBoard, nodeId);
            if (!start || resolveNodeDragPolicy(live, {
              editable: current?.mode === 'local', altKey: isNodePinned(start),
            }).mode === 'locked') return;
            mutateBoardById(targetBoardId, b => moveNode(b, nodeId, x, y), true, 'Moved card');
          }}
          onTranslateSelection={(target, dx, dy, boardIdOverride) => {
            const id = boardIdOverride ?? displayedActiveBoard.id;
            mutateBoardById(id, b => translateLassoSelection(b, target, dx, dy), true, 'Moved selection');
          }}
          onReparentNode={(parentId, childId, boxes, boardIdOverride) => {
            const targetBoardId = boardIdOverride ?? displayedActiveBoard.id;
            const current = workspaceRef.current;
            const liveBoard = current?.boards.find(b => b.id === targetBoardId);
            clearDragPreview(childId, targetBoardId);
            if (!liveBoard || activeBoardIdRef.current !== targetBoardId || !findBoardNode(liveBoard, parentId)) return false;
            const child = findBoardNode(liveBoard, childId);
            const policy = child && resolveNodeDragPolicy(child, { editable: current?.mode === 'local', altKey: false });
            if (!policy || policy.mode === 'locked' || !policy.allowReparent) return false;
            if (wouldCreateCycle(liveBoard, parentId, childId)) {
              popToast('Cannot create a loop!');
              return false;
            }
            mutateBoardById(
              targetBoardId,
              b => attachChildToParent(b, parentId, childId, boxes),
              true,
              'Linked as child',
            );
            popToast('Linked as child!');
            return true;
          }}
          onAddConnection={(fromId, toId, label, style: Connection['style'] = 'curved') => {
            const changed = mutateBoardById(
              displayedActiveBoard.id,
              b => addConnection(b, fromId, toId, label, style),
              true,
              style === 'dashed' ? 'Added dashed connection' : 'Added connection',
            );
            if (changed) popToast(style === 'dashed' ? 'Connected with dashed arrow!' : 'Connected with curve!');
          }}
          onUpdateConnectionLabel={(connId, label, boardId = displayedActiveBoard.id) => {
            if (boardId !== activeBoardIdRef.current) return;
            mutateBoardById(boardId, b => updateConnectionLabel(b, connId, label), true, 'Edited link label');
          }}
          onUpdateConnectionStyle={(connId, style, boardId = displayedActiveBoard.id) => {
            if (boardId !== activeBoardIdRef.current) return;
            const message = style === 'dashed' ? 'Switched to dashed arrow' : 'Switched to solid arrow';
            const changed = mutateBoardById(boardId, b => updateConnectionStyle(b, connId, style), true, message);
            if (changed) popToast(message);
          }}
          onUpdateConnectionBend={(connId, bend, boardId = displayedActiveBoard.id) => {
            if (boardId !== activeBoardIdRef.current) return;
            mutateBoardById(boardId, b => updateConnectionBend(b, connId, bend), true, 'Adjusted arrow curve');
          }}
          onDeleteConnection={connId => {
            appShellRef.current?.focus?.({ preventScroll: true });
            mutateBoardById(displayedActiveBoard.id, b => deleteConnection(b, connId), true,
              { kind: 'connection', id: connId });
            popToast('Deleted connection · ⌘Z to undo');
          }}
          onAddJudgmentNote={(x, y, initial) => addStaggeredPinkNote(x, y, initial)}
          onAddAINote={addPastedAINote}
          onUpdateJudgmentNote={(noteId, text) =>
            mutateActiveBoard(b => updateJudgmentNote(b, noteId, text), false)
          }
          onDeleteNode={nodeId => removeNode(displayedActiveBoard, nodeId)}
          onDemoteItem={itemId => returnCardToInbox(displayedActiveBoard, itemId)}
          getLiveText={(boardId, id) => workspaceRef.current?.boards.find(b => b.id === boardId)?.texts?.find(t => t.id === id)}
          onAddFreeText={(input, boardIdOverride = displayedActiveBoard.id) => {
            let created: CanvasTextItem | null = null;
            mutateBoardById(boardIdOverride, b => {
              const result = addFreeText(b, input);
              created = result.item;
              return result.board;
            }, true, 'Added canvas text');
            return created;
          }}
          onUpdateFreeText={(id, patch, label, boardIdOverride = displayedActiveBoard.id) =>
            mutateBoardById(boardIdOverride, b => updateFreeText(b, id, patch), true, label ?? 'Edited canvas text')
          }
          onMoveFreeText={(id, x, y) =>
            mutateBoardById(displayedActiveBoard.id, b => moveFreeText(b, id, x, y), true, 'Moved canvas text')
          }
          onResizeFreeText={(id, next) =>
            mutateBoardById(displayedActiveBoard.id, b => resizeFreeText(b, id, next), true, 'Resized canvas text')
          }
          onDeleteFreeText={(id, boardIdOverride = displayedActiveBoard.id) => {
            mutateBoardById(boardIdOverride, b => deleteFreeText(b, id), true, { kind: 'text', id });
            popToast('Removed canvas text · ⌘Z to undo');
          }}
          onAddStroke={(points, opts) => {
            const targetBoardId = displayedActiveBoard.id;
            let addedStroke: RedlineStroke | null = null;
            mutateBoardById(
              targetBoardId,
              b => {
                const next = addStroke(b, {
                  points,
                  color: opts?.color ?? '#b8255f',
                  width: opts?.width ?? 2.6,
                  ...(opts?.kind ? { kind: opts.kind } : {}),
                  ...(opts?.seed !== undefined ? { seed: opts.seed } : {}),
                });
                const added = next.strokes?.[next.strokes.length - 1];
                if (next !== b && added) addedStroke = added;
                return next;
              },
              true,
            );
            if (addedStroke) {
              recordStroke(targetBoardId, { kind: 'add', stroke: addedStroke });
              const label =
                opts?.kind === 'ellipse'
                  ? 'Circle sketched!'
                  : opts?.kind === 'rect'
                    ? 'Frame sketched!'
                    : opts?.kind === 'arrow'
                      ? 'Arrow sketched!'
                      : 'Redline marked!';
              popToast(label);
            }
            return addedStroke;
          }}
          onUpdateStroke={(strokeId, patch, undoLabel) =>
            mutateBoardById(displayedActiveBoard.id, b => updateStroke(b, strokeId, patch), true,
              undoLabel ?? (patch.label !== undefined ? 'Edited arrow label' : 'Adjusted arrow curve'))
          }
          onDeleteStrokes={strokeIds => {
            if (strokeIds.length === 0) return;
            const targetBoardId = displayedActiveBoard.id;
            const idSet = new Set(strokeIds);
            let removed: RemovedStrokeSlot[] = [];
            mutateBoardById(
              targetBoardId,
              b => {
                removed = (b.strokes ?? []).flatMap((stroke, index) =>
                  idSet.has(stroke.id) ? [{ index, stroke }] : [],
                );
                return deleteStrokes(b, idSet);
              },
              true,
            );
            if (removed.length > 0) {
              undoStackRef.current = undoStackRef.current.filter(entry =>
                !(entry.kind === 'stroke-op' && entry.boardId === targetBoardId && entry.loaded &&
                  entry.op?.kind === 'add' && idSet.has(entry.op.stroke.id)));
              recordStroke(targetBoardId, { kind: 'erase', entries: removed });
              popToast(removed.length === 1 ? 'Erased 1 sketch' : `Erased ${removed.length} sketches`);
            }
          }}
          onUndoStroke={handleUndoStroke}
          undoLabel={undoLabel}
          canUndoStroke={nextUndo !== null}
          onCycleVerdict={(nodeId, next) => changeStamp(displayedActiveBoard.id, nodeId, next)}
          onToggleInbox={() => dispatchInteraction({ type: 'TOGGLE_INBOX', editable })}
          onPickVaultFile={adapter.pickVaultFile ? () => void handlePickVaultFile() : undefined}
          onDropVaultFiles={adapter.resolveDroppedVaultFiles ? handleDropVaultFiles : undefined}
          onOpenVaultFile={handleOpenVaultFile}
          vaultFileExists={adapter.vaultFileExists}
        />
      ) : (
        <div className="sb-boot-screen">
          <h1>{singleFileMode ? 'Storyboard file unavailable' : editable ? 'No boards yet' : 'No published boards yet'}</h1>
          <p>
            {singleFileMode
              ? 'This storyboard file could not be loaded. Reopen it from File Explorer or create a new storyboard from the ribbon.'
              : editable
                ? 'Click "+" in the top bar to start a new board.'
                : 'No public boards are published yet.'}
          </p>
        </div>
      )}

      {/* Single exclusive backdrop scrim: prevents visual bleed & dismisses active overlay on click */}
      {backdropVariant !== 'none' && (
        <div
          className={`sb-overlay-backdrop is-${backdropVariant}`}
          data-overlay-backdrop={backdropVariant}
          aria-hidden="true"
          onClick={() => dispatchInteraction({ type: 'BACKDROP_CLICK' })}
        />
      )}

      {!singleFileMode && editable && overlayKind === 'new-board' && (
        <form className="sb-new-board-pop sb-newboard-popover" onSubmit={handleCreateBoard}>
          <input
            type="text"
            className="sb-field-input"
            aria-label="New board title"
            placeholder="New board title, e.g. Multi-Agent Workflows"
            value={newBoardTitle}
            autoFocus
            onChange={e => setNewBoardTitle(e.target.value)}
          />
          <button
            type="submit"
            className="sb-btn-primary"
            aria-label={showPublishState ? 'Create draft board' : 'Create board'}
            disabled={busy || !newBoardTitle.trim()}
          >
            {showPublishState ? 'Create draft' : 'Create board'}
          </button>
        </form>
      )}

      {inspector}
      <EvidenceDrawer
        item={selectedContext.item}
        board={selectedContext.board}
        editable={editable}
        onOpenVaultFile={handleOpenVaultFile}
        onClose={() => dispatchInteraction({ type: 'CLOSE_OVERLAY' })}
        onSetVerdict={(verdict: Verdict) => {
          if (!selectedContext.item || !selectedContext.board) return;
          const boardId = selectedContext.board.id;
          const itemId = selectedContext.item.id;
          mutateBoardById(boardId, b => setNodeVerdict(b, itemId, verdict), true, 'Changed stamp');
          popToast(verdict === 'keep' ? 'Highlighted!' : verdict === 'reject' ? 'Crossed out!' : 'Back to board');
        }}
        onSetRating={(rating: StarRating) => {
          if (!selectedContext.item || !selectedContext.board) return;
          const boardId = selectedContext.board.id;
          const itemId = selectedContext.item.id;
          mutateBoardById(boardId, b => setItemRating(b, itemId, rating), true, 'Changed rating');
        }}
        onUpdateNotes={notes => {
          if (!selectedContext.item || !selectedContext.board) return;
          const boardId = selectedContext.board.id;
          const itemId = selectedContext.item.id;
          mutateBoardById(boardId, b => updateItem(b, itemId, { notes }), false);
        }}
        onUpdateTags={tags => {
          if (!selectedContext.item || !selectedContext.board) return;
          const boardId = selectedContext.board.id;
          const itemId = selectedContext.item.id;
          mutateBoardById(boardId, b => updateItem(b, itemId, { tags }), false);
        }}
        onAddLinkedJudgment={() => {
          if (!selectedContext.item || !selectedContext.board) return;
          const boardId = selectedContext.board.id;
          const base = selectedContext.item;
          mutateBoardById(
            boardId,
            b => {
              const { x, y } = findFreeNotePosition(b, base.x + base.width - 110, base.y + 180, 0, 155);
              return addJudgmentNote(b, {
                sourceItemId: base.id,
                x,
                y,
                text: 'Worth stealing: ',
              });
            },
            true,
            'Added margin note',
          );
        }}
        onClipQuote={(quoteText, category) => {
          if (!selectedContext.item || !selectedContext.board) return;
          const boardId = selectedContext.board.id;
          const base = selectedContext.item;
          mutateBoardById(
            boardId,
            b => {
              const { x, y } = findFreeNotePosition(b, base.x + base.width - 90, base.y + 140, 0, 155);
              return addJudgmentNote(b, {
                sourceItemId: base.id,
                x,
                y,
                text: `[${category}] “${quoteText}”`,
              });
            },
            true,
            'Clipped quote',
          );
          popToast(`Snipped [${category}]!`);
        }}
        onUpdateNote={(noteId, text) => {
          if (!selectedContext.board) return;
          mutateBoardById(selectedContext.board.id, b => updateJudgmentNote(b, noteId, text), false);
        }}
        onDeleteNote={noteId => {
          if (!selectedContext.board) return;
          mutateBoardById(selectedContext.board.id, b => deleteNode(b, noteId), true,
            { kind: 'note', id: noteId });
          popToast('Removed note · ⌘Z to undo');
        }}
        onDeleteItem={() => {
          if (!selectedContext.board || !selectedContext.item) return;
          if (selectedContext.item.vaultLink) {
            removeNode(selectedContext.board, selectedContext.item.id);
            dispatchInteraction({ type: 'CLOSE_OVERLAY' });
            return;
          }
          returnCardToInbox(selectedContext.board, selectedContext.item.id);
        }}
      />

      {editable && (
        <InboxPanel
          embedded={embedded}
          open={overlayKind === 'inbox'}
          inbox={workspace.inbox}
          activeBoard={activeBoard}
          busy={busy}
          error={statusMsg}
          onClose={() => dispatchInteraction({ type: 'CLOSE_OVERLAY' })}
          onCaptureUrl={handleCaptureUrl}
          onPasteImageFile={handlePasteImageFile}
          onStartDragItem={startInboxDrag}
          draggingItemId={inboxDrag?.item.id}
          freshCapturedId={freshCapturedId}
          onPromote={async id => {
            // A browser may synthesize a click after pointerup, even on a cancelled drag.
            if (suppressedInboxPinRef.current === id) {
              suppressedInboxPinRef.current = null;
              return;
            }
            await handlePromoteInbox(id);
          }}
          onDelete={handleDeleteInbox}
        />
      )}
      {inboxDrag && <InboxDragGhost item={inboxDrag.item} ref={inboxDrag.attachGhost} />}

      <div role="status" aria-live="polite">
        {notice && <span className="sb-action-status" data-dock-anchor={notice.anchor}>{notice.message}</span>}
      </div>
    </div>
  );
};
