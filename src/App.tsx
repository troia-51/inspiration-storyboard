import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  captureUrlRemote,
  createBoardRemote,
  deleteBoardRemote,
  deleteInboxItemRemote,
  demoteToInboxRemote,
  loadWorkspace,
  pasteImageRemote,
  promoteInboxRemote,
  restoreBoardRemote,
  saveBoardRemote,
  saveSiteRemote,
} from './api/client';
import { AssetResolverProvider } from './api/AssetResolverContext';
import { TooltipHostProvider } from './api/TooltipHostContext';
import type { WorkspaceAdapter } from './api/storageAdapter';
import { orderBoards, reorderBoards } from './core/boardOrder';
import { afterPaint } from './core/boardSwitchCache';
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
  dropStrokeUndoEntriesForBoard,
  latestUndoForBoard,
  popRedoForBoard,
  popUndoForBoard,
  pushRedoEntry,
  pushUndoEntry,
  restoreDeletion,
  restoreSnapshotWithPins,
  type BoardRedoEntry,
  type DeletedTarget,
  type WorkspaceUndoEntry,
} from './core/undoHistory';
import {
  INITIAL_HOSE_REACTION_DECK,
  INITIAL_REACTION_DECK,
  consumeSessionCaptured,
  drawNextInboxReaction,
  drawNextMarginReaction,
  markSessionCaptured,
  type FeedbackDockAnchor,
  type HoseReactionDeckState,
  type InboxReactionFlavor,
  type ReactionDeckState,
} from './core/characterCast';
import {
  formatHoseToastMessage,
  loadAllRubberHoseControls,
  type HoseToastElement,
} from './core/rubberHoseBridge';
import { attachChildToParent, wouldCreateCycle } from './core/reparenting';
import {
  addAINote,
  addConnection,
  addJudgmentNote,
  addStroke,
  addVaultLinkItem,
  deleteConnection,
  deleteNode,
  deleteStrokes,
  demoteBoardItemToInbox,
  moveNode,
  renameBoard,
  restoreStrokesAt,
  rewriteVaultLinkPath,
  setBoardPublished,
  setItemRating,
  setNodeVerdict,
  undoLastStroke,
  updateAINote,
  updateConnectionBend,
  updateConnectionLabel,
  updateStroke,
  updateItem,
  updateJudgmentNote,
} from './core/store';
import {
  groupBoardsByProject,
  type ProjectKey,
} from './core/projects';
import {
  isBoardOrder,
  normalizeSiteTitle,
  type BoardDocument,
  type CanvasItem,
  type CanvasTextItem,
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
import { fileToDataUrl, useCanvasPaste } from './components/useCanvasPaste';
import { isEditingTarget, isEventOwnedByShell } from './components/workspaceEvents';
import { EvidenceDrawer } from './components/EvidenceDrawer';
import type { CopiedAINote } from './components/NoteContextMenu';
import { NoteInspector } from './components/NoteInspector';
import { InboxDragGhost, InboxPanel } from './components/InboxPanel';
import { MobileStream } from './components/MobileStream';
import { RubberHoseStage, type ActiveMarginReaction } from './components/RubberHoseStage';
import { WavyHoseNav } from './components/WavyHoseNav';

function hasBoardHash(): boolean {
  return typeof window !== 'undefined' && /^#board=/i.test(window.location?.hash ?? '');
}

function readBoardSlugFromHash(): string | null {
  if (typeof window === 'undefined' || !window.location?.hash) return null;
  const match = window.location.hash.match(/^#board=([a-z0-9-]+)$/i);
  return match ? match[1].toLowerCase() : null;
}

function syncBoardHashIfPresent(boardSlug: string, isConfirmedFirstBoard: boolean): void {
  if (typeof window === 'undefined' || !window.history?.replaceState || !window.location) return;
  if (!hasBoardHash()) return;
  try {
    const nextUrl = isConfirmedFirstBoard
      ? `${window.location.pathname}${window.location.search}`
      : `${window.location.pathname}${window.location.search}#board=${boardSlug}`;
    window.history.replaceState(null, '', nextUrl);
  } catch {
    // Ignore history API restrictions in synthetic test/sandbox environments.
  }
}

function slugifyBoard(input: string): string {
  const ascii = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/^-+|-+$/g, '');
  return ascii || `board-${Date.now().toString(36)}`;
}

export function uniqueBoardSlug(input: string, existingIdsOrSlugs: Iterable<string>): string {
  const taken = new Set(existingIdsOrSlugs);
  const base = slugifyBoard(input);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const trimmedBase = base.slice(0, Math.max(1, 48 - suffix.length)).replace(/-+$/, '') || 'board';
    const candidate = `${trimmedBase}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function boardHasNode(board: BoardDocument | null, nodeId: string): boolean {
  if (!board) return false;
  return (
    board.items.some(i => i.id === nodeId) ||
    board.aiNotes.some(n => n.id === nodeId) ||
    board.judgmentNotes.some(n => n.id === nodeId)
  );
}

function findFreeNotePosition(
  board: BoardDocument,
  baseX: number,
  baseY: number,
  stepX: number,
  stepY: number,
): { x: number; y: number } {
  let x = Math.round(baseX);
  let y = Math.round(baseY);
  let tries = 0;
  const occupied = (note: { x: number; y: number }) => note.x === x && note.y === y;
  while (tries < 60 && (board.judgmentNotes.some(occupied) || board.aiNotes.some(occupied))) {
    x += stepX;
    y += stepY;
    tries += 1;
  }
  return { x, y };
}

export interface AppProps {
  adapter?: WorkspaceAdapter;
  initialLoad?: Promise<WorkspaceState>;
  openingSize?: { width: number; height: number };
  initialBoardId?: string;
  initialFilePath?: string;
  resolveInitialBoardId?: () => string | undefined;
  onActiveBoardChange?: (boardId: string) => void;
  rubberHoseBasePath?: string;
  resolveRubberHoseUrl?: (name: string) => string;
  disableHashSync?: boolean;
  externalNotice?: string | null;
  singleFileMode?: boolean;
}

function openingBoard(boards: BoardDocument[], hint: string | undefined, disableHashSync: boolean) {
  const explicit = hint ? boards.find(b => b.id === hint) ?? boards.find(b => b.slug === hint) : undefined;
  const hashSlug = disableHashSync ? null : readBoardSlugFromHash();
  const linked = explicit ?? (hashSlug ? boards.find(b => b.slug === hashSlug) : undefined);
  return { id: (linked ?? boards[0])?.id ?? null, linkedId: linked?.id ?? null };
}

export const App: React.FC<AppProps> = ({
  adapter,
  initialLoad,
  openingSize,
  initialBoardId,
  resolveInitialBoardId,
  onActiveBoardChange,
  rubberHoseBasePath,
  resolveRubberHoseUrl,
  disableHashSync = false,
  externalNotice = null,
  singleFileMode = false,
}) => {
  const adapterRef = useRef<WorkspaceAdapter | undefined>(adapter);
  adapterRef.current = adapter;
  const showPublishState = adapter?.supportsPublishToggle !== false;
  // Opening hints can arrive after the file. They select a board on load,
  // but changing a hint must never reload a pane with unsaved edits.
  const resolveOpeningId = () => resolveInitialBoardId?.() ?? initialBoardId;
  const resolveInitialBoardIdRef = useRef(resolveOpeningId);
  resolveInitialBoardIdRef.current = resolveOpeningId;
  const onActiveBoardChangeRef = useRef(onActiveBoardChange);
  onActiveBoardChangeRef.current = onActiveBoardChange;
  const tabsLabelId = useId();
  const appShellRef = useRef<HTMLDivElement | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceState | null>(() => adapter?.peekCachedWorkspace?.() ?? null);
  const initialRef = useRef<{ adapter?: WorkspaceAdapter; workspace: WorkspaceState | null; initialLoad?: Promise<WorkspaceState> } | null>(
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
  const [feedbackAnchor, setFeedbackAnchorState] = useState<FeedbackDockAnchor>('left');
  const feedbackAnchorRef = useRef<FeedbackDockAnchor | null>(null);
  const setFeedbackAnchor = useCallback((anchor: FeedbackDockAnchor) => {
    feedbackAnchorRef.current = anchor;
    setFeedbackAnchorState(anchor);
  }, []);
  const [marginReaction, setMarginReaction] = useState<ActiveMarginReaction | null>(null);
  const reactionDeckRef = useRef<ReactionDeckState>(INITIAL_REACTION_DECK);
  const inboxReactionDeckRef = useRef<HoseReactionDeckState>(INITIAL_HOSE_REACTION_DECK);
  const reactionSeqRef = useRef(0);
  const reactionTimerRef = useRef<number | null>(null);
  const sessionCapturedIdsRef = useRef<ReadonlySet<string>>(new Set());
  const [freshCapturedId, setFreshCapturedId] = useState<string | null>(null);
  const freshCapturedTimerRef = useRef<number | null>(null);
  const [siteTitleError, setSiteTitleError] = useState<string | null>(null);
  const [siteOrderError, setSiteOrderError] = useState<string | null>(null);
  const siteError = siteOrderError ?? siteTitleError;
  const [mobileLinkedBoard, setMobileLinkedBoard] = useState<{ boardId: string | null; seq: number }>({
    boardId: null,
    seq: 0,
  });
  const [newBoardTitle, setNewBoardTitle] = useState('');
  const [activeProjectKey, setActiveProjectKey] = useState<ProjectKey>('.');
  const [newBoardTargetProject, setNewBoardTargetProject] = useState<ProjectKey>('.');
  const [projectRevision, setProjectRevision] = useState(0);
  const inFlightDeleteRef = useRef<
    Map<string, { cancelledByUndo: boolean; succeeded: boolean | null; latestBoard: BoardDocument | null }>
  >(new Map());
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [tabDrag, setTabDrag] = useState<{
    slug: string;
    overSlug: string | null;
    side: 'before' | 'after' | null;
  } | null>(null);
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
  const toastRef = useRef<HoseToastElement | null>(null);
  const saveTimersRef = useRef<Map<string, number>>(new Map());
  const pendingBoardRef = useRef<Map<string, { board: BoardDocument; rev: number }>>(new Map());
  const boardRevisionRef = useRef<Map<string, number>>(new Map());
  const boardQueueRef = useRef<Map<string, Promise<void>>>(new Map());
  const siteQueueRef = useRef<Promise<void>>(Promise.resolve());
  const titleRevisionRef = useRef(0);
  const orderRevisionRef = useRef(0);
  const confirmedTitleRef = useRef<string | null>(null);
  const confirmedBoardOrderRef = useRef<string[]>([]);
  const confirmedServerBoardOrderRef = useRef<string[] | undefined>(undefined);
  const activeBoardIdRef = useRef<string | null>(activeBoardId);
  const boardTabsRef = useRef<HTMLElement | null>(null);
  const tabDragCleanupRef = useRef<(() => void) | null>(null);
  const cancelActiveTabDragRef = useRef<(() => boolean) | null>(null);
  const suppressedTabClickSlugRef = useRef<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const titleComposingRef = useRef(false);
  const cancelTitleRef = useRef(false);
  const pendingTitleBlurRef = useRef(false);

  workspaceRef.current = workspace;

  const clearMarginReaction = useCallback(() => {
    if (reactionTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(reactionTimerRef.current);
      reactionTimerRef.current = null;
    }
    setMarginReaction(null);
  }, []);

  const popToast = useCallback(
    (message: string, brief?: string, anchor?: FeedbackDockAnchor) => {
      const resolvedAnchor = anchor ?? (overlayKindRef.current === 'inbox' ? 'right' : 'left');
      setFeedbackAnchor(resolvedAnchor);
      clearMarginReaction();
      const el = toastRef.current;
      if (el && typeof el.show === 'function') {
        if (brief) el.show(message, brief);
        else el.show(formatHoseToastMessage(message));
      }
    },
    [clearMarginReaction, setFeedbackAnchor],
  );

  const popMascot = useCallback((cue: ActiveMarginReaction['cue'], anchor: FeedbackDockAnchor) => {
    setFeedbackAnchor(anchor);
    toastRef.current?.hide?.();
    if (reactionTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(reactionTimerRef.current);
      reactionTimerRef.current = null;
    }
    reactionSeqRef.current += 1;
    const seq = reactionSeqRef.current;
    setMarginReaction({ seq, cue });
    if (typeof window !== 'undefined') {
      reactionTimerRef.current = window.setTimeout(() => {
        reactionTimerRef.current = null;
        feedbackAnchorRef.current = null;
        setMarginReaction(cur => (cur?.seq === seq ? null : cur));
      }, 2400);
    }
  }, [setFeedbackAnchor]);

  const popMarginNoteReaction = useCallback(() => {
    const { cue, nextState } = drawNextMarginReaction(reactionDeckRef.current);
    reactionDeckRef.current = nextState;
    if (cue.kind === 'toast') return popToast(cue.caption, undefined, 'left');
    popMascot(cue, 'left');
  }, [popMascot, popToast]);

  const popInboxReaction = (flavor: InboxReactionFlavor) => {
    const { cue, nextState } = drawNextInboxReaction(inboxReactionDeckRef.current, flavor);
    inboxReactionDeckRef.current = nextState;
    if (cue.kind === 'toast') return popToast(cue.caption, cue.brief, cue.anchor);
    popMascot(cue, cue.anchor);
  };

  const clearFeedback = useCallback(() => {
    feedbackAnchorRef.current = null;
    clearMarginReaction();
    toastRef.current?.hide?.();
  }, [clearMarginReaction]);

  const cancelFreshTimer = useCallback(() => {
    if (freshCapturedTimerRef.current !== null) {
      window.clearTimeout(freshCapturedTimerRef.current);
      freshCapturedTimerRef.current = null;
    }
  }, []);

  const markFreshCaptured = (itemId: string) => {
    sessionCapturedIdsRef.current = markSessionCaptured(sessionCapturedIdsRef.current, itemId);
    setFreshCapturedId(itemId);
    cancelFreshTimer();
    freshCapturedTimerRef.current = window.setTimeout(() => {
      freshCapturedTimerRef.current = null;
      setFreshCapturedId(null);
    }, 200);
  };

  useEffect(() => {
    return () => {
      cancelFreshTimer();
      if (reactionTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(reactionTimerRef.current);
        reactionTimerRef.current = null;
      }
      tabDragCleanupRef.current?.();
      tabDragCleanupRef.current = null;
      cancelActiveTabDragRef.current = null;
    };
  }, [cancelFreshTimer]);

  const workspaceReady = workspace !== null;
  useEffect(() => {
    if (!workspaceReady) return;
    return afterPaint(() => {
      void loadAllRubberHoseControls(undefined, { basePath: rubberHoseBasePath, resolveUrl: resolveRubberHoseUrl });
    });
  }, [workspaceReady, rubberHoseBasePath, resolveRubberHoseUrl]);

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    let alive = true;
    const initial = initialRef.current?.adapter === adapter ? initialRef.current : null;
    initialRef.current = null;
    const cached = initial ? initial.workspace : adapter?.peekCachedWorkspace?.();
    let cancel: (() => void) | undefined;
    setLoadError(null);
    const applyWorkspace = (data: WorkspaceState) => {
      if (!alive) return;
      const next = data.boards.length <= 1 ? data : { ...data, boards: orderBoards(data.boards, data.site.boardOrder) };
      undoStackRef.current = [];
      redoStackRef.current = [];
      strokeHistoryRef.current = Object.create(null);
      setStrokeHistoryCounts(prev => (Object.keys(prev).length ? Object.create(null) : prev));
      confirmedTitleRef.current = next.site.title;
      confirmedServerBoardOrderRef.current = next.site.boardOrder;
      confirmedBoardOrderRef.current = next.boards.map(b => b.slug);
      workspaceRef.current = next;
      setWorkspace(next);
      const { id, linkedId } = openingBoard(next.boards, resolveInitialBoardIdRef.current(), disableHashSync);
      activeBoardIdRef.current = id;
      setActiveBoardId(id);
      if (id && !disableHashSync) setMobileLinkedBoard(prev => ({ boardId: linkedId, seq: prev.seq + 1 }));
    };
    if (cached) {
      applyWorkspace(cached);
      const boardId = activeBoardIdRef.current;
      // If the native preload finished before React ran, the cache already
      // contains a fresh vault.read from this very open.
      if (!initial?.initialLoad && adapter?.revalidateWorkspace && boardId) {
        const clean = () => alive && adapterRef.current === adapter && (boardRevisionRef.current.get(boardId) ?? 0) === 0 &&
          !saveTimersRef.current.has(boardId);
        cancel = afterPaint(() => {
          void adapter.revalidateWorkspace?.(clean).then(fresh => {
            if (!fresh?.changed || !clean()) return;
            canvasActionsRef.current?.evictBoardCache(boardId);
            applyWorkspace(fresh.workspace);
          }).catch(error => {
            if (alive) setStatusMsg(error instanceof Error ? error.message : 'Failed to refresh storyboard');
          });
        });
      }
    } else {
      activeBoardIdRef.current = null;
      setWorkspace(null);
      const loader = initial?.initialLoad ?? (adapter ? adapter.loadWorkspace() : loadWorkspace());
      void loader.then(applyWorkspace).catch(err => {
        if (!alive) return;
        setLoadError(err instanceof Error ? err.message : 'Failed to load workspace');
      });
    }
    return () => {
      alive = false;
      cancel?.();
    };
  }, [adapter, disableHashSync]);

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
      activeBoardIdRef.current = target.id;
      setDragPreview(null);
      setActiveBoardId(target.id);
      dispatchInteraction({ type: 'SWITCH_BOARD', boardId: target.id });
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const editable = workspace?.mode === 'local';

  useEffect(() => {
    if (isMobile || !editable) {
      cancelActiveTabDragRef.current?.();
    }
  }, [isMobile, editable]);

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
          const saved = adapterRef.current
            ? await adapterRef.current.saveSite({ title: nextTitle })
            : await saveSiteRemote({ title: nextTitle });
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
          const saved = adapterRef.current
            ? await adapterRef.current.saveSite({ boardOrder: payloadOrder })
            : await saveSiteRemote({ boardOrder: payloadOrder });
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
    [popToast],
  );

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
    [editable, commitBoardOrder],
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
    if (base.connectFromId !== null && !boardHasNode(activeBoard, base.connectFromId)) {
      return { ...base, connectFromId: null };
    }
    return base;
  }, [rawInteraction, workspace, editable, activeBoard]);

  const overlayKind = interaction.overlay.kind;
  overlayKindRef.current = overlayKind;

  useLayoutEffect(() => {
    if (overlayKind === 'inbox' && feedbackAnchorRef.current === 'left') clearFeedback();
  }, [overlayKind, clearFeedback]);

  useEffect(() => {
    // A pending capture can also finish after the user has closed the Inbox.
    if (overlayKind === 'inbox') return;
    sessionCapturedIdsRef.current = new Set();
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

  const enqueueBoardOp = useCallback((boardId: string, op: () => Promise<void>): Promise<void> => {
    const prev = boardQueueRef.current.get(boardId) ?? Promise.resolve();
    // Only in-flight work belongs in the queue. A rejected promotion must not poison the next flush.
    const next = prev.then(op, op).finally(() => {
      if (boardQueueRef.current.get(boardId) === next) boardQueueRef.current.delete(boardId);
    });
    boardQueueRef.current.set(boardId, next);
    return next;
  }, []);

  const flushBoardSave = useCallback(
    (boardId: string): Promise<boolean> => {
      const timer = saveTimersRef.current.get(boardId);
      if (timer !== undefined) {
        window.clearTimeout(timer);
        saveTimersRef.current.delete(boardId);
      }
      const pending = pendingBoardRef.current.get(boardId);
      if (!pending) {
        return (boardQueueRef.current.get(boardId) ?? Promise.resolve()).then(() => true);
      }
      pendingBoardRef.current.delete(boardId);
      const { board: snapshot, rev } = pending;
      const revisions = boardRevisionRef.current;
      const currentPane = () => adapter === adapterRef.current && revisions === boardRevisionRef.current;

      let succeeded = true;
      return enqueueBoardOp(boardId, async () => {
        try {
          const saved = adapter ? await adapter.saveBoard(snapshot) : await saveBoardRemote(snapshot);
          if (revisions.get(boardId) === rev) {
            if (!currentPane()) return;
            const applySaved = (prev: WorkspaceState | null) => prev && ({
              ...prev,
              boards: prev.boards.map(b => (b.id === saved.id ? saved : b)),
            });
            workspaceRef.current = applySaved(workspaceRef.current);
            setWorkspace(applySaved);
          } else {
            // The next revision may already be queued. Keep its merge base in
            // sync with what this pane actually saw before releasing the queue.
            adapter?.onSaveSuperseded?.(snapshot);
          }
          // A background board save must not dismiss a newer Inbox error.
          if (currentPane() && overlayKindRef.current !== 'inbox') setStatusMsg(null);
        } catch (err) {
          succeeded = false;
          if (!currentPane()) return;
          // Restore unsaved revision to pending map if no newer edit superseded it
          if (!pendingBoardRef.current.has(boardId) && (boardRevisionRef.current.get(boardId) ?? 0) === rev) {
            pendingBoardRef.current.set(boardId, { board: snapshot, rev });
          }
          setStatusMsg(err instanceof Error ? err.message : 'Failed to save board');
        }
      }).then(() => succeeded);
    },
    [adapter, enqueueBoardOp],
  );

  // The outgoing callback owns these edits, even when the next adapter has the same board ID.
  useEffect(() => {
    return () => {
      for (const timer of saveTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      saveTimersRef.current.clear();
      const pendingIds = [...pendingBoardRef.current.keys()];
      for (const boardId of pendingIds) {
        void flushBoardSave(boardId);
      }
      if (adapterRef.current !== adapter) {
        boardRevisionRef.current = new Map();
        undoStackRef.current = [];
      }
    };
  }, [adapter, flushBoardSave]);

  const scheduleBoardSave = useCallback(
    (nextBoard: BoardDocument, immediate = false) => {
      const boardId = nextBoard.id;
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

      if (!preserveRedo) redoStackRef.current = clearRedoForBoard(redoStackRef.current, boardId);
      if (undo) {
        const snapshot = structuredClone(target);
        const nextStack = pushUndoEntry(undoStackRef.current, {
          kind: 'board-snapshot',
          boardId,
          label: typeof undo === 'string' ? undo : `Deleted ${undo.kind}`,
          deleted: typeof undo === 'string' ? undefined : undo,
          before: snapshot,
        });
        undoStackRef.current = nextStack;
        setUndoVersion(v => v + 1);
      }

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
    [scheduleBoardSave],
  );

  const mutateActiveBoard = useCallback(
    (updater: (board: BoardDocument) => BoardDocument, immediate = false, undoLabel?: string) => {
      const current = workspaceRef.current;
      if (!current || current.mode !== 'local') return;
      const target = current.boards.find(b => b.id === activeBoardId) ?? current.boards[0];
      if (!target) return;
      mutateBoardById(target.id, updater, immediate, undoLabel);
    },
    [activeBoardId, mutateBoardById],
  );

  type RemovedStrokeSlot = { index: number; stroke: RedlineStroke };
  type StrokeUndoEntry =
    | { kind: 'add'; stroke: RedlineStroke }
    | { kind: 'erase'; entries: RemovedStrokeSlot[] };

  const sameStrokeContent = (a: RedlineStroke, b: RedlineStroke): boolean => {
    if (
      a.id !== b.id ||
      (a.kind ?? 'freehand') !== (b.kind ?? 'freehand') ||
      a.seed !== b.seed ||
      a.color !== b.color ||
      a.width !== b.width ||
      a.points.length !== b.points.length
    ) {
      return false;
    }
    for (let i = 0; i < a.points.length; i++) {
      if (a.points[i][0] !== b.points[i][0] || a.points[i][1] !== b.points[i][1]) return false;
    }
    return true;
  };

  const undoStackRef = useRef<WorkspaceUndoEntry[]>([]);
  const redoStackRef = useRef<BoardRedoEntry[]>([]);
  const [, setUndoVersion] = useState(0);
  const strokeHistoryRef = useRef<Record<string, StrokeUndoEntry[]>>(Object.create(null));
  const [strokeHistoryCounts, setStrokeHistoryCounts] = useState<Record<string, number>>(() =>
    Object.create(null),
  );

  const pushStrokeHistory = useCallback((boardId: string, entry: StrokeUndoEntry) => {
    const stack = strokeHistoryRef.current[boardId] ?? [];
    const nextStack = [...stack.slice(-39), entry];
    strokeHistoryRef.current[boardId] = nextStack;
    setStrokeHistoryCounts(prev => ({ ...prev, [boardId]: nextStack.length }));
    undoStackRef.current = pushUndoEntry(undoStackRef.current, { kind: 'stroke-op', boardId });
    setUndoVersion(v => v + 1);
  }, []);

  const rememberRedo = useCallback((board: BoardDocument, label: string, deleted?: DeletedTarget) => {
    redoStackRef.current = pushRedoEntry(redoStackRef.current, {
      kind: 'board-snapshot', boardId: board.id, label, deleted, after: structuredClone(board),
    });
  }, []);

  const replayBoardById = useCallback(
    (boardId: string, updater: (board: BoardDocument) => BoardDocument) =>
      mutateBoardById(boardId, updater, true, undefined, true),
    [mutateBoardById],
  );

  const applyLatestStrokeUndo = useCallback(
    (target: BoardDocument): boolean => {
      const stack = [...(strokeHistoryRef.current[target.id] ?? [])];
      while (stack.length > 0) {
        const entry = stack.pop()!;
        if (entry.kind === 'erase') {
          strokeHistoryRef.current[target.id] = stack;
          setStrokeHistoryCounts(prev => ({ ...prev, [target.id]: stack.length }));
          let restoredCount = 0;
          replayBoardById(
            target.id,
            b => {
              const next = restoreStrokesAt(b, entry.entries);
              restoredCount = (next.strokes?.length ?? 0) - (b.strokes?.length ?? 0);
              if (restoredCount > 0) rememberRedo(b, 'Sketch');
              return next;
            },
          );
          if (restoredCount > 0) {
            popToast(
              restoredCount === 1
                ? 'Restored erased sketch'
                : `Restored ${restoredCount} sketches`,
            );
          }
          return true;
        }
        if ((target.strokes ?? []).some(s => sameStrokeContent(s, entry.stroke))) {
          strokeHistoryRef.current[target.id] = stack;
          setStrokeHistoryCounts(prev => ({ ...prev, [target.id]: stack.length }));
          rememberRedo(target, 'Sketch');
          replayBoardById(target.id, b => deleteStrokes(b, [entry.stroke.id]));
          popToast('Undid last sketch');
          return true;
        }
      }
      if (strokeHistoryRef.current[target.id]?.length) {
        strokeHistoryRef.current[target.id] = [];
        setStrokeHistoryCounts(prev => ({ ...prev, [target.id]: 0 }));
      }
      undoStackRef.current = dropStrokeUndoEntriesForBoard(undoStackRef.current, target.id);
      setUndoVersion(v => v + 1);
      return false;
    },
    [popToast, rememberRedo, replayBoardById],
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
        const saved = adapterRef.current
          ? await adapterRef.current.saveSite({ boardOrder: payloadOrder })
          : await saveSiteRemote({ boardOrder: payloadOrder });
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
  }, []);

  const handleUndoStroke = useCallback(() => {
    const current = workspaceRef.current;
    if (!current || current.mode !== 'local') return;
    const target = current.boards.find(b => b.id === activeBoardId) ?? current.boards[0] ?? null;

    canvasActionsRef.current?.abortActiveGestures();

    const { entry, nextStack } = popUndoForBoard(undoStackRef.current, target?.id ?? null);
    if (entry) {
      undoStackRef.current = nextStack;
      setUndoVersion(v => v + 1);

      if (entry.kind === 'stroke-op') {
        if (target && applyLatestStrokeUndo(target)) return;
      } else if (entry.kind === 'board-snapshot') {
        const liveTarget = current.boards.find(b => b.id === entry.boardId);
        if (liveTarget) {
          rememberRedo(liveTarget, entry.label, entry.deleted);
          replayBoardById(liveTarget.id, b => entry.deleted
            ? restoreDeletion(b, entry.before, entry.deleted)
            : restoreSnapshotWithPins(b, entry.before));
          popToast(`Undid: ${entry.label}`);
          return;
        }
      } else if (entry.kind === 'board-delete') {
        const restoredBoard = structuredClone(entry.board);
        const alreadyExists = current.boards.some(
          b => b.id === restoredBoard.id || b.slug === restoredBoard.slug,
        );
        if (!alreadyExists) {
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
              const adapterWithDeleted = adapterRef.current as
                | (WorkspaceAdapter & { getLastDeletedBoard?: (id: string) => BoardDocument | null })
                | undefined;
              const boardToRestore =
                delFlight?.latestBoard ??
                adapterWithDeleted?.getLastDeletedBoard?.(restoredBoard.id) ??
                restoredBoard;
              if (adapterRef.current) {
                await adapterRef.current.restoreBoard(boardToRestore);
              } else {
                await restoreBoardRemote(boardToRestore);
              }
              if (boardToRestore !== restoredBoard) {
                setWorkspace(prev => {
                  if (!prev) return prev;
                  const updated = {
                    ...prev,
                    boards: prev.boards.map(b => (b.id === boardToRestore.id ? boardToRestore : b)),
                  };
                  workspaceRef.current = updated;
                  return updated;
                });
              }
              persistSiteBoardOrder(restoredOrder);
              setStatusMsg(null);
              popToast(`Restored "${boardToRestore.title}"!`);
            } catch (err) {
              // Put the undo entry back so the user can retry Cmd+Z after transient failure!
              undoStackRef.current = pushUndoEntry(undoStackRef.current, entry);
              setUndoVersion(v => v + 1);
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

    if (target) {
      if (applyLatestStrokeUndo(target)) return;
      if (target.strokes?.length) {
        rememberRedo(target, 'Sketch');
        replayBoardById(target.id, undoLastStroke);
        popToast('Undid last redline');
      }
    }
  }, [
    activeBoardId,
    applyLatestStrokeUndo,
    disableHashSync,
    enqueueBoardOp,
    persistSiteBoardOrder,
    popToast,
    rememberRedo,
    replayBoardById,
  ]);

  const handleRedoBoard = useCallback(() => {
    const current = workspaceRef.current;
    if (!current || current.mode !== 'local') return;
    const target = current.boards.find(b => b.id === activeBoardId) ?? current.boards[0];
    if (!target) return;
    canvasActionsRef.current?.abortActiveGestures();
    const { entry, nextStack } = popRedoForBoard(redoStackRef.current, target.id);
    if (!entry) return;
    redoStackRef.current = nextStack;
    undoStackRef.current = pushUndoEntry(undoStackRef.current, {
      kind: 'board-snapshot', boardId: target.id, label: entry.label,
      deleted: entry.deleted, before: structuredClone(target),
    });
    setUndoVersion(v => v + 1);
    replayBoardById(target.id, b => restoreSnapshotWithPins(b, entry.after, entry.deleted));
    popToast(`Redid: ${entry.label}`);
  }, [activeBoardId, popToast, replayBoardById]);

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
      popMarginNoteReaction();
    },
    [activeBoardId, editable, mutateBoardById, popMarginNoteReaction],
  );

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
      clearFeedback();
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
      const created = adapterRef.current ? await adapterRef.current.pasteImage(input) : await pasteImageRemote(input);
      prependInboxItem(created);
      markFreshCaptured(created.id);
      onSuccess?.();
      if (startedFromOverlay === 'none' && overlayKindRef.current === 'none') {
        dispatchInteraction({ type: 'OPEN_INBOX', editable: true });
      }
      popInboxReaction('capture-image');
    }, 'Failed to paste image');
  };

  const handlePasteObsidianLink = (text: string, fromInbox = false) => runCapture(async () => {
    if (!adapter?.resolveVaultNoteLink) throw new Error('Open this board in Obsidian to link a vault note.');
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
    if (fromInbox) popInboxReaction('obsidian-link');
    else popToast('Vault note added to board!', undefined, 'left');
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
      const created = adapter ? await adapter.captureUrl(url) : await captureUrlRemote(url);
      prependInboxItem(created);
      markFreshCaptured(created.id);
      popInboxReaction('capture-url');
    }, 'Failed to fetch URL');
  };

  const handlePromoteInbox = async (inboxItemId: string, exactPos?: { x: number; y: number }) => {
    if (!editable || !activeBoard || !beginBusyAction()) return;
    try {
      const wasCapturedInSession = sessionCapturedIdsRef.current.has(inboxItemId);
      const boardId = activeBoard.id;
      const { x, y } = exactPos ?? computeSmartCenterPlacement(viewportCenterRef.current, activeBoard.items);
      const flushed = await flushBoardSave(boardId);
      if (!flushed) {
        clearFeedback();
        return;
      }

      let boardToResave: BoardDocument | null = null;
      await enqueueBoardOp(boardId, async () => {
        const revBefore = boardRevisionRef.current.get(boardId) ?? 0;
        const res = adapterRef.current
          ? await adapterRef.current.promoteInbox(inboxItemId, boardId, x, y)
          : await promoteInboxRemote(inboxItemId, boardId, x, y);
        const revAfter = boardRevisionRef.current.get(boardId) ?? 0;

        if (revAfter === revBefore) {
          boardRevisionRef.current.set(boardId, revAfter + 1);
          setWorkspace(prev => {
            if (!prev) return prev;
            const next = {
              ...prev,
              inbox: res.inbox,
              boards: prev.boards.map(b => (b.id === res.board.id ? res.board : b)),
            };
            workspaceRef.current = next;
            return next;
          });
        } else {
          // Preserve concurrent local edits made while promotion was in flight by merging the promoted item
          const current = workspaceRef.current;
          const liveBoard = current?.boards.find(b => b.id === boardId);
          const mergedBoard: BoardDocument = liveBoard
            ? {
                ...liveBoard,
                items: [
                  ...liveBoard.items,
                  ...res.board.items.filter(
                    promoted => !liveBoard.items.some(existing => existing.id === promoted.id),
                  ),
                ],
                updatedAt: res.board.updatedAt,
              }
            : res.board;
          boardToResave = mergedBoard;
          setWorkspace(prev => {
            if (!prev) return prev;
            const next = {
              ...prev,
              inbox: res.inbox,
              boards: prev.boards.map(b => (b.id === mergedBoard.id ? mergedBoard : b)),
            };
            workspaceRef.current = next;
            return next;
          });
        }
      });

      if (boardToResave) {
        scheduleBoardSave(boardToResave, true);
      }
      const shell = appShellRef.current;
      const focused = shell?.ownerDocument?.activeElement;
      if (shell && overlayKindRef.current === 'inbox' && activeBoardIdRef.current === boardId &&
          (!focused || focused === shell.ownerDocument.body || shell.contains(focused))) {
        shell.focus?.({ preventScroll: true });
      }
      sessionCapturedIdsRef.current = consumeSessionCaptured(sessionCapturedIdsRef.current, inboxItemId).next;
      dispatchInteraction({ type: 'PROMOTE_INBOX_ITEM', focusOnCanvas: true });
      if (!wasCapturedInSession) popInboxReaction('promote-card');
    } catch (err) {
      clearFeedback();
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
      if (adapterRef.current) {
        await adapterRef.current.deleteInboxItem(inboxItemId);
      } else {
        await deleteInboxItemRemote(inboxItemId);
      }
      sessionCapturedIdsRef.current = consumeSessionCaptured(sessionCapturedIdsRef.current, inboxItemId).next;
      setWorkspace(prev => {
        if (!prev) return prev;
        const next = { ...prev, inbox: prev.inbox.filter(i => i.id !== inboxItemId) };
        workspaceRef.current = next;
        return next;
      });
    } catch (err) {
      clearFeedback();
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
      const created = adapterRef.current
        ? await adapterRef.current.createBoard(createPayload)
        : await createBoardRemote(createPayload);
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
      delete strokeHistoryRef.current[created.id];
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

      const hadPendingEdit = pendingBoardRef.current.get(boardId) ?? null;
      const pendingTimer = saveTimersRef.current.get(boardId);
      if (pendingTimer !== undefined && typeof window !== 'undefined') {
        window.clearTimeout(pendingTimer);
        saveTimersRef.current.delete(boardId);
      }
      pendingBoardRef.current.delete(boardId);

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
      delete strokeHistoryRef.current[boardId];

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
        latestBoard: null as BoardDocument | null,
      };
      inFlightDeleteRef.current.set(boardId, flight);

      await enqueueBoardOp(boardId, async () => {
        try {
          if (adapterRef.current) {
            await adapterRef.current.deleteBoard(boardId);
            const adapterWithDeleted = adapterRef.current as WorkspaceAdapter & {
              getLastDeletedBoard?: (id: string) => BoardDocument | null;
            };
            const latestDisk = adapterWithDeleted.getLastDeletedBoard?.(boardId) ?? null;
            if (latestDisk) {
              flight.latestBoard = latestDisk;
              undoEntry.board = latestDisk;
            }
          } else {
            await deleteBoardRemote(boardId);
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
          if (flight.cancelledByUndo) {
            // Undo already optimistically restored the board while delete failed (file still on disk!)
            if (hadPendingEdit) {
              scheduleBoardSave(deletedSnapshot, false);
            }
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
          if (hadPendingEdit) {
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
      disableHashSync,
      enqueueBoardOp,
      persistSiteBoardOrder,
      popToast,
      scheduleBoardSave,
    ],
  );

  const projectGroups = useMemo(() => {
    void projectRevision;
    const boards = workspace?.boards ?? [];
    const defaultTitle = workspace?.site.title || 'Workspace';
    const extraProjects = adapter?.listProjects?.() ?? [];
    return groupBoardsByProject(
      boards,
      board => adapter?.getBoardProjectKey?.(board.id) ?? '.',
      defaultTitle,
      'Storyboard',
      extraProjects,
    );
  }, [workspace?.boards, workspace?.site.title, adapter, projectRevision]);

  const activeBoardProjectKey: ProjectKey | null = useMemo(() => {
    void projectRevision;
    if (!activeBoard) return null;
    return adapter?.getBoardProjectKey?.(activeBoard.id) ?? '.';
  }, [activeBoard?.id, adapter, projectRevision]);

  // Keep activeProjectKey aligned only when the active board or its own project changes
  // (never snap away from an empty project the user just created or swiped to).
  useEffect(() => {
    if (!activeBoardProjectKey) return;
    setActiveProjectKey(prev => (prev === activeBoardProjectKey ? prev : activeBoardProjectKey));
  }, [activeBoard?.id, activeBoardProjectKey]);

  // Live Obsidian Vault rename sync: keep linked local .md cards updated when renamed in Obsidian
  useEffect(() => {
    if (!adapter?.subscribeVaultRename) return;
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
      if (!adapter?.createProject) return;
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
        if (adapter?.renameBoardFile) {
          await flushBoardSave(boardId);
          const updated = await adapter.renameBoardFile(boardId, clean);
          redoStackRef.current = clearRedoForBoard(redoStackRef.current, boardId);
          setWorkspace(prev => {
            if (!prev) return prev;
            const next = {
              ...prev,
              boards: prev.boards.map(b => (b.id === boardId ? { ...b, title: updated.title, updatedAt: updated.updatedAt } : b)),
            };
            workspaceRef.current = next;
            return next;
          });
          setProjectRevision(v => v + 1);
          if (activeBoardIdRef.current === boardId) {
            onActiveBoardChangeRef.current?.(boardId);
          }
          popToast(`Renamed to ${clean}`);
        } else {
          mutateBoardById(boardId, b => renameBoard(b, clean), true, 'Renamed board');
          popToast(`Renamed to ${clean}`);
        }
      } catch (err) {
        setStatusMsg(err instanceof Error ? err.message : 'Could not rename board');
      }
    },
    [adapter, editable, flushBoardSave, mutateBoardById, popToast],
  );

  const handleMoveBoardToProject = useCallback(
    async (boardId: string, targetProject: ProjectKey) => {
      if (!adapter?.moveBoardToProject) return;
      try {
        await flushBoardSave(boardId);
        await adapter.moveBoardToProject(boardId, targetProject);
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
    [adapter, flushBoardSave, popToast],
  );

  const handleRevealBoard = useCallback(
    async (boardId: string) => {
      if (!adapter?.revealBoardInVault) return;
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
    if (!adapter?.pickVaultFile || !editable || !displayedActiveBoard) return;
    const chosen = await adapter.pickVaultFile();
    if (chosen) {
      linkVaultPathsToActiveBoard([chosen]);
    }
  }, [adapter, editable, displayedActiveBoard, linkVaultPathsToActiveBoard]);

  const handleDropVaultFiles = useCallback(
    (dataTransfer: DataTransfer | null, worldPos: { x: number; y: number }) => {
      if (!adapter?.resolveDroppedVaultFiles || !editable || !displayedActiveBoard) return;
      const paths = adapter.resolveDroppedVaultFiles(dataTransfer, displayedActiveBoard.id);
      if (paths.length > 0) {
        linkVaultPathsToActiveBoard(paths, worldPos);
      }
    },
    [adapter, editable, displayedActiveBoard, linkVaultPathsToActiveBoard],
  );

  const handleOpenVaultFile = useMemo(() => adapter?.openVaultFile?.bind(adapter), [adapter]);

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
    const current = workspaceRef.current;
    if (!current || current.mode !== 'local') return;
    const liveBoard = current.boards.find(b => b.id === board.id) ?? board;
    if (!liveBoard.items.some(i => i.id === itemId)) return;

    const demoteFn = adapterRef.current
      ? adapterRef.current.demoteToInbox?.bind(adapterRef.current)
      : demoteToInboxRemote;
    if (!demoteFn) {
      removeNode(liveBoard, itemId);
      return;
    }

    appShellRef.current?.focus?.({ preventScroll: true });
    dispatchInteraction({ type: 'DELETE_NODE', boardId: liveBoard.id, nodeId: itemId });
    const demoted = demoteBoardItemToInbox(current.inbox, liveBoard, itemId);
    if (!demoted.returnedItem) return;

    redoStackRef.current = clearRedoForBoard(redoStackRef.current, liveBoard.id);
    undoStackRef.current = pushUndoEntry(undoStackRef.current, {
      kind: 'board-snapshot',
      boardId: liveBoard.id,
      label: 'Returned card to Inbox',
      deleted: { kind: 'card', id: itemId },
      before: structuredClone(liveBoard),
    });
    setUndoVersion(v => v + 1);

    const rev = (boardRevisionRef.current.get(liveBoard.id) ?? 0) + 1;
    boardRevisionRef.current.set(liveBoard.id, rev);
    setWorkspace(prev => {
      if (!prev) return prev;
      const next: WorkspaceState = {
        ...prev,
        inbox: demoted.inbox,
        boards: prev.boards.map(b => (b.id === liveBoard.id ? demoted.board : b)),
      };
      workspaceRef.current = next;
      return next;
    });
    popToast('Peeled back to Inbox · ⌘Z to undo');

    void enqueueBoardOp(liveBoard.id, async () => {
      try {
        const res = await demoteFn(itemId, liveBoard.id);
        if ((boardRevisionRef.current.get(liveBoard.id) ?? 0) === rev) {
          setWorkspace(prev => {
            if (!prev) return prev;
            const next: WorkspaceState = {
              ...prev,
              inbox: res.inbox,
              boards: prev.boards.map(b => (b.id === res.board.id ? res.board : b)),
            };
            workspaceRef.current = next;
            return next;
          });
        }
      } catch (err) {
        setStatusMsg(err instanceof Error ? err.message : 'Could not return card to Inbox');
      }
    });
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
  const embedded = Boolean(adapter);
  const withProviders = (shell: React.ReactNode) => (
    <TooltipHostProvider mode={embedded ? 'obsidian' : 'web'}>
      <AssetResolverProvider resolver={adapter?.resolveAssetUrl}>{shell}</AssetResolverProvider>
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
  const nextUndo = latestUndoForBoard(undoStackRef.current, displayedActiveBoard?.id ?? null);
  const undoLabel = nextUndo?.kind === 'board-snapshot' && nextUndo.deleted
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
        onCreateProject={adapter?.createProject ? handleCreateProject : undefined}
        onRenameBoard={handleRenameBoard}
        onMoveBoardToProject={adapter?.moveBoardToProject ? handleMoveBoardToProject : undefined}
        onRevealBoard={adapter?.revealBoardInVault ? handleRevealBoard : undefined}
        onOpenAsMarkdown={adapter?.openAsMarkdown ? id => adapter.openAsMarkdown?.(id) : undefined}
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
        getBoardFilePath={adapter?.getBoardFilePath ? id => adapter.getBoardFilePath?.(id) ?? null : undefined}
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
          layoutCache={adapter?.getLayoutCache?.() ?? null}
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
          onMoveNode={(nodeId, x, y, commit, boardIdOverride) => {
            const targetBoardId = boardIdOverride ?? displayedActiveBoard.id;
            if (!commit) {
              setDragPreview({ boardId: targetBoardId, nodeId, x, y });
              return;
            }
            setDragPreview(prev => (prev && prev.boardId === targetBoardId && prev.nodeId === nodeId ? null : prev));
            const committedBoard = workspaceRef.current?.boards.find(b => b.id === targetBoardId);
            const committedNode = committedBoard
              ? [...committedBoard.items, ...committedBoard.aiNotes, ...committedBoard.judgmentNotes].find(
                  n => n.id === nodeId,
                )
              : null;
            if (committedNode && committedNode.x === x && committedNode.y === y) {
              return;
            }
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
            setDragPreview(null);
            if (!liveBoard || wouldCreateCycle(liveBoard, parentId, childId)) {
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
          onAddConnection={(fromId, toId, label) => {
            mutateActiveBoard(b => addConnection(b, fromId, toId, label, 'curved'), true, 'Added connection');
            popToast('Connected with curve!');
          }}
          onUpdateConnectionLabel={(connId, label) =>
            mutateActiveBoard(b => updateConnectionLabel(b, connId, label), true, 'Edited link label')
          }
          onUpdateConnectionBend={(connId, bend) =>
            mutateActiveBoard(b => updateConnectionBend(b, connId, bend), true, 'Adjusted arrow curve')
          }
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
          onAddFreeText={input => {
            let created: CanvasTextItem | null = null;
            mutateBoardById(displayedActiveBoard.id, b => {
              const result = addFreeText(b, input);
              created = result.item;
              return result.board;
            }, true, 'Added canvas text');
            return created;
          }}
          onUpdateFreeText={(id, patch, label) =>
            mutateBoardById(displayedActiveBoard.id, b => updateFreeText(b, id, patch), true, label ?? 'Edited canvas text')
          }
          onMoveFreeText={(id, x, y) =>
            mutateBoardById(displayedActiveBoard.id, b => moveFreeText(b, id, x, y), true, 'Moved canvas text')
          }
          onResizeFreeText={(id, next) =>
            mutateBoardById(displayedActiveBoard.id, b => resizeFreeText(b, id, next), true, 'Resized canvas text')
          }
          onDeleteFreeText={id => {
            mutateBoardById(displayedActiveBoard.id, b => deleteFreeText(b, id), true, { kind: 'text', id });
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
              pushStrokeHistory(targetBoardId, { kind: 'add', stroke: addedStroke });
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
              pushStrokeHistory(targetBoardId, { kind: 'erase', entries: removed });
              popToast(removed.length === 1 ? 'Erased 1 sketch' : `Erased ${removed.length} sketches`);
            }
          }}
          onUndoStroke={handleUndoStroke}
          undoLabel={undoLabel}
          canUndoStroke={
            (strokeHistoryCounts[displayedActiveBoard.id] ?? 0) > 0 ||
            nextUndo !== null
          }
          onCycleVerdict={(nodeId, next) => changeStamp(displayedActiveBoard.id, nodeId, next)}
          onToggleInbox={() => dispatchInteraction({ type: 'TOGGLE_INBOX', editable })}
          onPickVaultFile={adapter?.pickVaultFile ? () => void handlePickVaultFile() : undefined}
          onDropVaultFiles={adapter?.resolveDroppedVaultFiles ? handleDropVaultFiles : undefined}
          onOpenVaultFile={handleOpenVaultFile}
          vaultFileExists={adapter?.vaultFileExists}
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
          popMarginNoteReaction();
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

      <RubberHoseStage toastRef={toastRef} reaction={marginReaction} anchor={feedbackAnchor} />
    </div>
  );
};
