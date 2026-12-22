import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { buildTooltipProps, TooltipHostProvider, useTooltipHostMode, type TooltipHostMode } from '../api/TooltipHostContext';
import { DEFAULT_FREE_TEXT_COLOR } from '../core/types';
import { estimateFreeTextBounds } from '../core/freeText';
import { roundCoordinate } from '../core/canvasCoordinates';
import type { LassoSelectionTarget } from '../core/lassoSelection';
import type {
  BoardDocument,
  CanvasItem,
  CanvasNode,
  CanvasTextItem,
  Connection,
  RedlineStroke,
  SiteConfig,
  SketchKind,
  Verdict,
} from '../core/types';
import { BoardLayoutCache } from '../core/storyboardBoardCache';
import {
  afterPaint,
  createFrameCoalescer,
  shouldCommitHeightPatch,
  type NodeHeights,
} from '../core/boardSwitchCache';
import {
  computeRoutedEdges,
  getConnectionStraightMidpoint,
  updateRoutedEdgesForMovedNodes,
  type EdgeNodeBox,
  type RoutedEdge,
} from '../core/edgeRouting';
import { findDropParentTarget, isNodePinned, resolveNodeDragPolicy, type NodeDragPolicy } from '../core/reparenting';
import {
  CURATED_SKETCH_INKS,
  buildEraserTrailPath,
  buildSketchPath,
  constrainShapeEndpoint,
  deriveStrokeSeed,
  getArrowMidpoint,
  strokeIntersectsEraserSegment,
  translateStrokePoints,
  type EraserTrailSample,
} from '../core/sketchGeometry';
import type { NoteTarget, ToolMode } from '../core/workspaceOverlay';
import { CanvasTextLayer, type CanvasTextLayerProps } from './CanvasTextLayer';
import type { FreeTextControllerHandle } from './useFreeTextController';
import { useLassoController } from './useLassoController';
import { LassoOverlayLayer } from './LassoOverlayLayer';
import { SourceCard } from './SourceCard';
import { AINoteView, JudgmentNoteView } from './NoteCard';
import { NoteContextMenu, type CopiedAINote, type CopiedJudgmentNote, type CopiedNote } from './NoteContextMenu';
import { isEditingTarget, isEventOwnedByShell } from './workspaceEvents';

interface Viewport {
  x: number;
  y: number;
  scale: number;
}

export interface CanvasActions {
  clientToWorld: (clientX: number, clientY: number) => { x: number; y: number } | null;
  getScale: () => number;
  fitBoard: () => void;
  zoomBy: (delta: number) => void;
  focusFrame: (direction: 1 | -1) => void;
  focusNode: (nodeId: string) => void;
  cancelEraserDrag: () => boolean;
  cancelLassoSelection: () => boolean;
  abortActiveGestures: () => void;
  flushFreeTextDraft: () => void;
  evictBoardCache: (boardId: string) => void;
}

interface StoryboardCanvasProps {
  layoutCache?: BoardLayoutCache | null;
  openingSize?: { width: number; height: number };
  site?: SiteConfig;
  embedded?: boolean;
  board: BoardDocument;
  editable: boolean;
  selectedItemId: string | null;
  inboxCount: number;
  inboxOpen?: boolean;
  tool?: ToolMode;
  connectFromId?: string | null;
  overlayOpen?: boolean;
  onSetTool?: (tool: ToolMode) => void;
  onToggleTool?: (tool: Exclude<ToolMode, 'select'>) => void;
  onSetConnectFrom?: (nodeId: string | null) => void;
  onCompleteConnection?: () => void;
  onSelectItem: (item: CanvasItem | null) => void;
  onOpenNote?: (noteKind: NoteTarget['noteKind'], noteId: string) => void;
  onMoveNode: (nodeId: string, x: number, y: number, commit: boolean, boardId?: string) => void;
  onClearDragPreview?: (nodeId: string, boardId: string) => void;
  onTranslateSelection?: (target: LassoSelectionTarget, dx: number, dy: number, boardId?: string) => void;
  onReparentNode?: (
    parentId: string,
    childId: string,
    boxes: Readonly<Record<string, EdgeNodeBox>>,
    boardId?: string,
  ) => boolean | void;
  onAddConnection: (fromId: string, toId: string, label?: string) => void;
  onUpdateConnectionLabel: (connId: string, label: string, boardId?: string) => void;
  onUpdateConnectionBend?: (connId: string, bend?: [number, number], boardId?: string) => void;
  onDeleteConnection: (connId: string) => void;
  onAddJudgmentNote: (x: number, y: number, initial?: Partial<Omit<CopiedJudgmentNote, 'kind'>>) => void;
  onAddAINote?: (x: number, y: number, initial: Omit<CopiedAINote, 'kind'>) => void;
  onUpdateJudgmentNote: (noteId: string, text: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onDemoteItem?: (itemId: string) => void;
  getLiveText?: CanvasTextLayerProps['getLiveText'];
  onAddFreeText?: CanvasTextLayerProps['onAddText'];
  onUpdateFreeText?: CanvasTextLayerProps['onUpdateText'];
  onMoveFreeText?: CanvasTextLayerProps['onMoveText'];
  onResizeFreeText?: CanvasTextLayerProps['onResizeText'];
  onDeleteFreeText?: CanvasTextLayerProps['onDeleteText'];
  onAddStroke?: (
    points: Array<[number, number]>,
    options?: { kind?: SketchKind; color?: string; width?: number; seed?: number },
  ) => RedlineStroke | null | void;
  onUpdateStroke?: (strokeId: string, patch: { points?: Array<[number, number]>; label?: string }, undoLabel?: string) => void;
  onDeleteStrokes?: (strokeIds: string[]) => void;
  onUndoStroke?: () => void;
  undoLabel?: string;
  canUndoStroke?: boolean;
  onCycleVerdict?: (nodeId: string, next: Verdict) => void;
  onToggleInbox: () => void;
  onPickVaultFile?: () => void;
  onDropVaultFiles?: (dataTransfer: DataTransfer | null, worldPos: { x: number; y: number }) => void;
  onOpenVaultFile?: (vaultPath: string) => void;
  vaultFileExists?: (vaultPath: string) => boolean;
  viewportCenterRef: React.MutableRefObject<{ x: number; y: number }>;
  canvasActionsRef?: React.MutableRefObject<CanvasActions | null>;
}

const EMPTY_TEXTS: readonly CanvasTextItem[] = [];
const MIN_SCALE = 0.35;
const MIN_FIT_SCALE = 0.05;
const MAX_SCALE = 1.8;
const MAX_STROKE_POINTS = 1990;
const BOARD_PAD_TOP = 80;
const BOARD_PAD_BOTTOM = 96;

function boardContentHeight(height: number) {
  return Math.max(80, height - BOARD_PAD_TOP - BOARD_PAD_BOTTOM);
}

type ShapeTool = Exclude<SketchKind, 'freehand'>;
type CardNode = CanvasNode & { verdict?: Verdict };

function isShapeTool(tool: ToolMode): tool is ShapeTool {
  return tool === 'ellipse' || tool === 'rect' || tool === 'arrow';
}

function isCanvasSketchTool(tool: ToolMode): boolean {
  return tool === 'pen' || isShapeTool(tool) || tool === 'erase';
}

function sameStrokeContent(a: RedlineStroke, b: RedlineStroke): boolean {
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
}

function getMeasuredHeight(map: Record<string, number>, id: string, fallback: number): number {
  return Object.prototype.hasOwnProperty.call(map, id) ? map[id] : fallback;
}

function downsampleStrokePoints(points: Array<[number, number]>): Array<[number, number]> {
  if (points.length <= MAX_STROKE_POINTS) return points;
  const out: Array<[number, number]> = [points[0]];
  const innerCount = MAX_STROKE_POINTS - 2;
  const step = (points.length - 2) / innerCount;
  for (let i = 1; i <= innerCount; i++) {
    out.push(points[Math.min(points.length - 2, Math.round(i * step))]);
  }
  out.push(points[points.length - 1]);
  return out;
}

function isInteractiveSpaceTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = (el.tagName || '').toUpperCase();
  if (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    tag === 'BUTTON' ||
    tag === 'A' ||
    tag === 'SUMMARY' ||
    tag.startsWith('HOSE-') ||
    Boolean(el.isContentEditable)
  ) {
    return true;
  }
  if (typeof el.getAttribute === 'function') {
    const role = el.getAttribute('role');
    if (role === 'button' || role === 'switch' || role === 'tab' || role === 'link') return true;
  }
  if (typeof el.closest === 'function') {
    return Boolean(el.closest('button, a, input, textarea, select, [role="button"], .sb-toolbar'));
  }
  return false;
}

export const StoryboardCanvas: React.FC<StoryboardCanvasProps> = ({
  board,
  layoutCache,
  openingSize,
  embedded = false,
  editable,
  selectedItemId,
  inboxCount,
  inboxOpen = false,
  tool: controlledTool,
  connectFromId: controlledConnectFrom,
  overlayOpen = false,
  onSetTool,
  onToggleTool,
  onSetConnectFrom,
  onCompleteConnection,
  onSelectItem,
  onOpenNote,
  onMoveNode,
  onClearDragPreview,
  onTranslateSelection,
  onReparentNode,
  onAddConnection,
  onUpdateConnectionLabel,
  onUpdateConnectionBend,
  onDeleteConnection,
  onAddJudgmentNote,
  onAddAINote,
  onUpdateJudgmentNote,
  onDeleteNode,
  onDemoteItem,
  getLiveText,
  onAddFreeText = () => null,
  onUpdateFreeText = () => {},
  onMoveFreeText = () => {},
  onResizeFreeText = () => {},
  onDeleteFreeText = () => {},
  onAddStroke,
  onUpdateStroke,
  onDeleteStrokes,
  onUndoStroke,
  undoLabel = 'Undo sketch',
  canUndoStroke = false,
  onCycleVerdict,
  onToggleInbox,
  onPickVaultFile,
  onDropVaultFiles,
  onOpenVaultFile,
  vaultFileExists,
  viewportCenterRef,
  canvasActionsRef,
}) => {
  const contextTooltipMode = useTooltipHostMode();
  const tooltipMode: TooltipHostMode = embedded ? 'obsidian' : contextTooltipMode;
  const edgesLabelId = useId();
  const strokesLabelId = useId();
  const toolbarLabelId = useId();
  const inkGroupLabelId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [noteCtxMenu, setNoteCtxMenu] = useState<NoteTarget & { x: number; y: number } | null>(null);
  const closeNoteCtxMenu = useCallback(() => setNoteCtxMenu(null), []);
  const copiedNoteRef = useRef<CopiedNote | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const freeTextRef = useRef<FreeTextControllerHandle | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const zoomTextRef = useRef<HTMLButtonElement | null>(null);
  const [internalTool, setInternalTool] = useState<ToolMode>('select');
  const [internalConnectFrom, setInternalConnectFrom] = useState<string | null>(null);
  const [spacePanning, setSpacePanning] = useState(false);
  const [edgeEdit, setEdgeEdit] = useState<{ boardId: string; edgeId: string; draft: string } | null>(null);
  const cancelEdgeEditRef = useRef(false);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [draggingEdgeBend, setDraggingEdgeBend] = useState<{ id: string; bend: [number, number] } | null>(null);
  const activeEdgeDragCleanupRef = useRef<(() => void) | null>(null);
  const [selectedStrokeId, setSelectedStrokeId] = useState<string | null>(null);
  const [editingStrokeId, setEditingStrokeId] = useState<string | null>(null);
  const [strokeLabelDraft, setStrokeLabelDraft] = useState('');
  const cancelStrokeEditRef = useRef(false);
  const [draggingStrokeBend, setDraggingStrokeBend] = useState<{ id: string; mid: [number, number] } | null>(null);
  const [draggingStrokeMove, setDraggingStrokeMove] = useState<Pick<RedlineStroke, 'id' | 'points'> | null>(null);
  const activeStrokeDragCleanupRef = useRef<(() => void) | null>(null);
  const [viewport, setViewport] = useState<Viewport>({ x: 40, y: 40, scale: 0.78 });
  const cameraRef = useRef<Viewport>({ x: 40, y: 40, scale: 0.78 });
  const cameraRafRef = useRef<number | null>(null);
  const focusRafRef = useRef<number | null>(null);
  const cameraSyncTimerRef = useRef<number | null>(null);
  const boardFitTimerRef = useRef<number | null>(null);
  const userTouchedCameraRef = useRef(false);
  const [stageSize, setStageSize] = useState(openingSize ?? { width: 1280, height: 800 });
  const stageSizeRef = useRef(stageSize);
  stageSizeRef.current = stageSize;
  const activeBoardIdRef = useRef(board.id);
  activeBoardIdRef.current = board.id;
  const lastBoardIdRef = useRef<string | null>(null);
  const [localLayoutCache] = useState(() => new BoardLayoutCache());
  const cache = layoutCache ?? localLayoutCache;
  const { heights: heightCache, heightSignatures, viewports: viewportCache } = cache;
  const [measurementRevision, resetMeasurements] = React.useReducer((n: number) => n + 1, 0);
  const [activeInk, setActiveInk] = useState<string>(CURATED_SKETCH_INKS[0].hex);
  const [liveStroke, setLiveStroke] = useState<{
    kind: SketchKind;
    points: Array<[number, number]>;
    seed: number;
    color: string;
  } | null>(null);
  const [pendingEraseIds, setPendingEraseIds] = useState<ReadonlySet<string>>(() => new Set());
  const pendingEraseIdsRef = useRef<Set<string>>(new Set());
  const pendingEraseSnapshotsRef = useRef<Map<string, RedlineStroke>>(new Map());
  const [eraserTrailPath, setEraserTrailPath] = useState('');
  const eraserTrailRef = useRef<EraserTrailSample[]>([]);
  const eraserRafRef = useRef<number | null>(null);
  const sketchSeedSeqRef = useRef(0);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [pinnedHintNodeId, setPinnedHintNodeId] = useState<string | null>(null);
  const pinnedHintTimerRef = useRef<number | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const dropTargetIdRef = useRef<string | null>(null);
  const focusIndexRef = useRef(-1);

  const cancelBoardFitTimer = useCallback(() => {
    if (boardFitTimerRef.current !== null) {
      window.clearTimeout(boardFitTimerRef.current);
      boardFitTimerRef.current = null;
    }
  }, []);

  const syncViewportCenter = useCallback(
    (cam: Viewport) => {
      const sz = stageSizeRef.current;
      viewportCenterRef.current = {
        x: Math.round((sz.width / 2 - cam.x) / cam.scale - 180),
        y: Math.round((sz.height / 2 - cam.y) / cam.scale - 110),
      };
    },
    [viewportCenterRef],
  );

  const flushCameraDOM = useCallback(() => {
    const cam = cameraRef.current;
    const world = worldRef.current;
    if (world) {
      world.style.setProperty?.('--canvas-scale', String(cam.scale));
      world.style.transform = `translate3d(${cam.x}px, ${cam.y}px, 0) scale(${cam.scale})`;
    }
    const grid = gridRef.current;
    if (grid) {
      const p = 18 * cam.scale;
      const gx = (((cam.x % p) + p) % p) - p;
      const gy = (((cam.y % p) + p) % p) - p;
      grid.style.transform = `translate3d(${gx}px, ${gy}px, 0) scale(${cam.scale})`;
    }
    const zoomBtn = zoomTextRef.current;
    if (zoomBtn) {
      zoomBtn.textContent = `${Math.round(cam.scale * 100)}%`;
    }
    syncViewportCenter(cam);
  }, [syncViewportCenter]);

  const cancelFocus = useCallback(() => {
    if (focusRafRef.current !== null) cancelAnimationFrame(focusRafRef.current);
    focusRafRef.current = null;
  }, []);

  const commitCamera = useCallback(
    (next: Viewport, mode: 'immediate' | 'gesture' | 'focus' | 'opening') => {
      cancelFocus();
      cancelBoardFitTimer();
      if (mode !== 'gesture') {
        if (cameraRafRef.current !== null) {
          cancelAnimationFrame(cameraRafRef.current);
          cameraRafRef.current = null;
        }
        if (cameraSyncTimerRef.current !== null) {
          window.clearTimeout(cameraSyncTimerRef.current);
          cameraSyncTimerRef.current = null;
        }
        if (mode === 'focus' && worldRef.current && window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) {
          const start = cameraRef.current;
          const startedAt = performance.now();
          const animate = (now: number) => {
            const t = Math.min(1, Math.max(0, (now - startedAt) / 300));
            const eased = 1 - (1 - t) ** 3;
            cameraRef.current = {
              x: start.x + (next.x - start.x) * eased,
              y: start.y + (next.y - start.y) * eased,
              scale: start.scale + (next.scale - start.scale) * eased,
            };
            flushCameraDOM();
            if (t < 1) focusRafRef.current = requestAnimationFrame(animate);
            else {
              focusRafRef.current = null;
              setViewport(next);
            }
          };
          focusRafRef.current = requestAnimationFrame(animate);
          return;
        }
      }
      cameraRef.current = next;
      syncViewportCenter(next);
      if (mode !== 'gesture' || !worldRef.current) {
        flushCameraDOM();
        if (mode !== 'opening' || !worldRef.current || next.scale < MIN_SCALE) setViewport(next);
        return;
      }

      // 120fps GPU-composited gesture path: zero React re-renders during wheel/pan
      if (cameraRafRef.current === null) {
        cameraRafRef.current = requestAnimationFrame(() => {
          cameraRafRef.current = null;
          flushCameraDOM();
        });
      }
      if (cameraSyncTimerRef.current !== null) {
        window.clearTimeout(cameraSyncTimerRef.current);
      }
      cameraSyncTimerRef.current = window.setTimeout(() => {
        cameraSyncTimerRef.current = null;
        setViewport(cameraRef.current);
      }, 120);
    },
    [cancelFocus, cancelBoardFitTimer, flushCameraDOM, syncViewportCenter],
  );

  useEffect(() => {
    return () => {
      cancelFocus();
      cancelBoardFitTimer();
      if (cameraRafRef.current !== null) {
        cancelAnimationFrame(cameraRafRef.current);
        cameraRafRef.current = null;
      }
      if (cameraSyncTimerRef.current !== null) {
        window.clearTimeout(cameraSyncTimerRef.current);
        cameraSyncTimerRef.current = null;
      }
    };
  }, [cancelBoardFitTimer, cancelFocus]);

  const activeTool = controlledTool ?? internalTool;
  const effectiveTool: ToolMode = spacePanning ? 'pan' : activeTool;
  const canQuickEdit = editable && effectiveTool === 'select';
  const canDragNodeRef = useRef(false);
  canDragNodeRef.current = canQuickEdit && !overlayOpen;
  const menuNote = noteCtxMenu?.boardId === board.id && canQuickEdit && !overlayOpen
    ? (noteCtxMenu.noteKind === 'ai' ? board.aiNotes : board.judgmentNotes)
      .find(note => note.id === noteCtxMenu.noteId)
    : null;
  useLayoutEffect(() => {
    if (noteCtxMenu && !menuNote) closeNoteCtxMenu();
  }, [noteCtxMenu, menuNote, closeNoteCtxMenu]);
  const connectFrom = controlledConnectFrom !== undefined ? controlledConnectFrom : internalConnectFrom;

  const setTool = useCallback(
    (next: ToolMode) => {
      if (onSetTool) onSetTool(next);
      else {
        setInternalTool(next);
        if (next !== 'connect') setInternalConnectFrom(null);
      }
    },
    [onSetTool],
  );

  const toggleTool = useCallback(
    (target: Exclude<ToolMode, 'select'>) => {
      if (onToggleTool) onToggleTool(target);
      else {
        setInternalTool(prev => (prev === target ? 'select' : target));
        setInternalConnectFrom(null);
      }
    },
    [onToggleTool],
  );

  const setConnectFrom = useCallback(
    (nodeId: string | null) => {
      if (onSetConnectFrom) onSetConnectFrom(nodeId);
      else setInternalConnectFrom(nodeId);
    },
    [onSetConnectFrom],
  );

  // Space-hold temporary pan (respecting focused buttons, text fields, and external Obsidian panes)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.code !== 'Space' && e.key !== ' ') return;
      if (overlayOpen || isInteractiveSpaceTarget(e.target)) return;
      const stage = containerRef.current;
      const shell = (stage?.closest?.('.sb-app-shell') as HTMLElement | null) ?? stage;
      if (!isEventOwnedByShell(shell, e)) return;
      e.preventDefault();
      if (!e.repeat) setSpacePanning(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') setSpacePanning(false);
    };
    const onBlur = () => setSpacePanning(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [overlayOpen]);

  const allNodes: CardNode[] = useMemo(
    () => [...board.items, ...board.aiNotes, ...board.judgmentNotes],
    [board.items, board.aiNotes, board.judgmentNotes],
  );
  const allNodesRef = useRef(allNodes);
  allNodesRef.current = allNodes;

  const clearPinnedHint = useCallback(() => {
    if (pinnedHintTimerRef.current !== null) window.clearTimeout(pinnedHintTimerRef.current);
    pinnedHintTimerRef.current = null;
    setPinnedHintNodeId(null);
  }, []);

  const showPinnedHint = (id: string) => {
    clearPinnedHint();
    setPinnedHintNodeId(id);
    pinnedHintTimerRef.current = window.setTimeout(clearPinnedHint, 1800);
  };

  useLayoutEffect(() => clearPinnedHint, [board.id, clearPinnedHint]);
  useLayoutEffect(() => {
    if (pinnedHintNodeId === null) return;
    if (!canQuickEdit || overlayOpen || !allNodes.some(node => node.id === pinnedHintNodeId && isNodePinned(node))) {
      clearPinnedHint();
    }
  }, [allNodes, pinnedHintNodeId, canQuickEdit, overlayOpen, clearPinnedHint]);

  const nodeSignatures = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of board.items) {
      const vault = item.vaultLink ? [item.vaultLink.path, ...item.tags.slice(0, 3)].join('\0') : '';
      map.set(
        item.id,
        `i:${item.width}\0${item.title}\0${item.description ?? ''}\0${item.notes ?? ''}\0${item.thumbnailAsset ?? ''}\0${item.verdict ?? ''}\0${vault}`,
      );
    }
    for (const note of board.aiNotes) {
      const b = note.breakdown;
      const bSig =
        b.sourceKind === 'x'
          ? `x\0${b.problem}\0${b.tradeoff}\0${b.agentPattern}\0${b.boundary}\0${b.openQuestion ?? ''}`
          : b.sourceKind === 'pinterest'
            ? `p\0${b.layout}\0${b.palette}\0${b.typography}\0${b.whyItWorks}`
            : b.sourceKind === 'github'
              ? `g\0${b.purpose}\0${b.replaces}\0${b.whenToUse}\0${b.friction}`
              : `o\0${b.keyTakeaway}\0${b.tradeoff}\0${b.whenToUse}`;
      map.set(
        note.id,
        `a:${note.width}\0${note.title ?? ''}\0${note.commentary ?? ''}\0${bSig}\0${note.verdict ?? ''}`,
      );
    }
    for (const note of board.judgmentNotes) {
      map.set(note.id, `j:${note.width}\0${note.text}\0${note.verdict ?? ''}`);
    }
    return map;
  }, [board.items, board.aiNotes, board.judgmentNotes]);
  const nodeSignaturesRef = useRef(nodeSignatures);
  nodeSignaturesRef.current = nodeSignatures;

  const getValidCachedHeights = useCallback(
    (boardId: string, nodes: readonly CanvasNode[], signatures: ReadonlyMap<string, string>): NodeHeights => {
      const liveIds = nodes.map(n => n.id);
      const cached = heightCache.get(boardId, liveIds);
      const sigMap = heightSignatures.get(boardId);
      if (!sigMap) return cached;
      let changed = false;
      const filtered: Record<string, number> = Object.create(null);
      for (const node of nodes) {
        if (!Object.hasOwn(cached, node.id)) continue;
        if (sigMap.get(node.id) === signatures.get(node.id)) {
          filtered[node.id] = cached[node.id];
        } else {
          changed = true;
          sigMap.delete(node.id);
        }
      }
      if (!changed) return cached;
      viewportCache.delete(boardId);
      heightCache.set(boardId, filtered);
      return heightCache.get(boardId, liveIds);
    },
    [heightCache, heightSignatures, viewportCache],
  );

  const [measuredState, setMeasuredState] = useState<{ boardId: string; heights: NodeHeights }>(() => ({
    boardId: board.id,
    heights: getValidCachedHeights(board.id, allNodes, nodeSignatures),
  }));

  // On a tall single-file board, leave cards strictly below the first frame
  // for the next commit. Never cull from above: an unmeasured card can be tall.
  // The opening fit starts at or above the topmost node and cannot zoom out
  // beyond MIN_SCALE. A saved user camera has its own exact bounds.
  const [opening, setOpening] = useState(() => {
    if (!openingSize || allNodes.length < 32) return null;
    const { width, height } = openingSize;
    const saved = viewportCache.get(board.id, width, height);
    const top = allNodes.reduce((y, node) => Math.min(y, node.y), Infinity);
    const bottom = saved?.userTouched
      ? (height + BOARD_PAD_TOP - saved.y) / saved.scale
      : top + height / MIN_SCALE;
    return allNodes.some(node => node.y > bottom) ? { id: board.id, bottom } : null;
  });
  const openingBottom = opening?.id === board.id && !userTouchedCameraRef.current ? opening.bottom : Infinity;
  useEffect(() => {
    if (opening) return afterPaint(() => setOpening(null));
  }, [opening]);

  const measuredHeights: NodeHeights = useMemo(() => {
    if (measuredState.boardId !== board.id) {
      return getValidCachedHeights(board.id, allNodes, nodeSignatures);
    }
    const sigMap = heightSignatures.get(board.id);
    if (!sigMap) return measuredState.heights;
    const liveSet = new Set(allNodes.map(n => n.id));
    let pruned: Record<string, number> | null = null;
    for (const id of Object.keys(measuredState.heights)) {
      if (!liveSet.has(id)) {
        pruned ??= Object.assign(Object.create(null), measuredState.heights);
        delete pruned![id];
      }
    }
    for (const node of allNodes) {
      const prevSig = sigMap.get(node.id);
      if (overlayOpen && prevSig?.startsWith(`j:${node.width}\0`)) continue;
      if (Object.hasOwn(measuredState.heights, node.id) && prevSig !== nodeSignatures.get(node.id)) {
        pruned ??= Object.assign(Object.create(null), measuredState.heights);
        delete pruned![node.id];
      }
    }
    return pruned ?? measuredState.heights;
  }, [measuredState, board.id, allNodes, nodeSignatures, getValidCachedHeights, overlayOpen]);

  // React keys the wrappers within three separate layers. Coordinates and
  // content can change without replacing any of those DOM elements.
  const nodeIdKey = useMemo(
    () => [board.items, board.aiNotes, board.judgmentNotes]
      .map(layer => layer.map(node => node.id).join(',')).join('|'),
    [board.items, board.aiNotes, board.judgmentNotes],
  );

  // Re-measure any node whose content/width signature changed before paint so
  // equal-height edits never flash back to default estimates and same-length reflows drop stale anchors.
  useLayoutEffect(() => {
    const root = containerRef.current;
    if (!root || typeof root.querySelector !== 'function') return;
    const sigMap = heightSignatures.get(board.id);
    if (!sigMap) return;
    const changedIds: string[] = [];
    for (const node of allNodesRef.current) {
      const prevSig = sigMap.get(node.id);
      if (overlayOpen && prevSig?.startsWith(`j:${node.width}\0`)) continue;
      const liveSig = nodeSignatures.get(node.id);
      if (prevSig !== undefined && prevSig !== liveSig) {
        changedIds.push(node.id);
      }
    }
    if (changedIds.length === 0) return;
    const patch: Record<string, number> = Object.create(null);
    const liveIds = allNodesRef.current.map(n => n.id);
    for (const id of changedIds) {
      const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(id)
        : id.replace(/["\\]/g, '\\$&');
      const el = root.querySelector<HTMLElement>(`[data-node-wrapper="${escaped}"]`);
      if (el) {
        patch[id] = el.offsetHeight || 220;
        const liveSig = nodeSignatures.get(id);
        if (liveSig !== undefined) sigMap.set(id, liveSig);
      } else {
        sigMap.delete(id);
      }
    }
    const snapshot = heightCache.merge(board.id, patch, liveIds);
    setMeasuredState({ boardId: board.id, heights: snapshot });
  }, [board.id, nodeSignatures, heightCache, heightSignatures, overlayOpen]);

  useEffect(() => {
    const root = containerRef.current;
    // A partial snapshot must never replace the full cached geometry.
    if (!root || openingBottom !== Infinity) return;
    const liveIds = [
      ...board.items.map(n => n.id),
      ...board.aiNotes.map(n => n.id),
      ...board.judgmentNotes.map(n => n.id),
    ];
    // Retain even 1px changes locally; coalesce bursty ResizeObserver callbacks per frame.
    let latest: NodeHeights | undefined = getValidCachedHeights(board.id, allNodesRef.current, nodeSignaturesRef.current);
    if (Object.keys(latest).length === 0) latest = undefined;
    const dirtyEls = new Set<HTMLElement>();
    let pendingFull = false;

    const runMeasure = (full: boolean) => {
      if (!liveIds.length || activeBoardIdRef.current !== board.id) return;
      // After an external invalidation the current pane may still have edits.
      // Keep its connections measured without publishing stale geometry.
      const shared = lastBoardIdRef.current === board.id;
      const heights: Record<string, number> = Object.create(null);
      const read = (el: HTMLElement) => {
        const id = el.dataset.nodeWrapper;
        if (id) heights[id] = el.offsetHeight || 220;
      };
      const partial = shared && !full && latest !== undefined && dirtyEls.size > 0;
      if (partial) {
        dirtyEls.forEach(read);
      } else {
        root.querySelectorAll<HTMLElement>('[data-node-wrapper]').forEach(read);
      }
      dirtyEls.clear();
      pendingFull = false;
      const keys = Object.keys(heights);
      if (!shared) {
        setMeasuredState(prev => shouldCommitHeightPatch(prev.heights, heights, false, 2)
          ? { boardId: board.id, heights } : prev);
        return;
      }
      if (keys.length === 0) {
        if (!partial) {
          heightCache.set(board.id, heights);
          heightSignatures.delete(board.id);
          latest = undefined;
          setMeasuredState(prev =>
            prev.boardId !== board.id || shouldCommitHeightPatch(prev.heights, heights, false, 2)
              ? { boardId: board.id, heights: Object.create(null) }
              : prev,
          );
        }
        return;
      }
      if (partial && keys.every(id => heights[id] === latest?.[id])) return;
      let sigMap = heightSignatures.get(board.id);
      if (!partial || !sigMap) {
        sigMap = new Map<string, string>();
        heightSignatures.set(board.id, sigMap);
      }
      const liveSigs = nodeSignaturesRef.current;
      for (const id of keys) {
        const sig = liveSigs.get(id);
        if (sig !== undefined) sigMap.set(id, sig);
      }
      const snapshot = partial
        ? heightCache.merge(board.id, heights, liveIds)
        : (() => {
            heightCache.set(board.id, heights);
            return heightCache.get(board.id, liveIds);
          })();
      latest = snapshot;
      setMeasuredState(prev =>
        prev.boardId !== board.id || shouldCommitHeightPatch(prev.heights, heights, partial, 2)
          ? { boardId: board.id, heights: snapshot }
          : prev,
      );
    };

    const scheduleRaf = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : (cb: () => void) => window.setTimeout(cb, 0);
    const cancelRaf = typeof cancelAnimationFrame === 'function'
      ? cancelAnimationFrame
      : (id: number) => window.clearTimeout(id);
    const coalescer = createFrameCoalescer(scheduleRaf, cancelRaf);

    const scheduleFull = () => {
      pendingFull = true;
      coalescer.schedule(() => runMeasure(true));
    };

    const timer = window.setTimeout(scheduleFull, 250);
    const ro = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(entries => {
          for (const entry of entries) dirtyEls.add(entry.target as HTMLElement);
          coalescer.schedule(() => runMeasure(pendingFull));
        })
      : null;
    // Defer wrapper measurement and observation until after the opening paint.
    const observe = () => {
      if (ro) root.querySelectorAll<HTMLElement>('[data-node-wrapper]').forEach(el => ro.observe(el));
    };
    const cancelInitial = openingSize ? afterPaint(() => {
      runMeasure(true);
      observe();
    }) : undefined;
    if (!openingSize) {
      scheduleFull();
      observe();
    }
    return () => {
      cancelInitial?.();
      coalescer.cancel();
      window.clearTimeout(timer);
      ro?.disconnect();
    };
  }, [board.id, nodeIdKey, getValidCachedHeights, heightCache, heightSignatures, measurementRevision, openingBottom, openingSize]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const sync = () => {
      const width = el.clientWidth, height = el.clientHeight;
      setStageSize(prev => prev.width === width && prev.height === height ? prev : { width, height });
    };
    if (!openingSize || typeof ResizeObserver === 'undefined') sync();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [openingSize]);

  // Frame the full board cleanly (including ink-only boards with redline strokes)
  const readLiveHeights = useCallback((): Record<string, number> => {
    const heights: Record<string, number> = Object.create(null);
    for (const k in measuredHeights) {
      if (Object.prototype.hasOwnProperty.call(measuredHeights, k)) {
        heights[k] = measuredHeights[k];
      }
    }
    const root = containerRef.current;
    if (root && typeof root.querySelectorAll === 'function') {
      root.querySelectorAll<HTMLElement>('[data-node-wrapper]').forEach(el => {
        const id = el.dataset?.nodeWrapper;
        if (id && el.offsetHeight > 0) {
          heights[id] = el.offsetHeight;
        }
      });
    }
    return heights;
  }, [measuredHeights]);

  const computeBoardViewport = useCallback(
    (preferEditorialWidth: boolean, heights?: Record<string, number>): Viewport => {
      const el = containerRef.current;
      const strokes = board.strokes ?? [];
      const texts = board.texts ?? [];
      const emptyBoard = !allNodes.length && !strokes.length && !texts.length;
      if (!el || emptyBoard) {
        return { x: 80, y: BOARD_PAD_TOP, scale: 0.85 };
      }
      const liveHeights = heights ?? readLiveHeights();
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const n of allNodes) {
        const h = getMeasuredHeight(liveHeights, n.id, 260);
        minX = Math.min(minX, n.x);
        minY = Math.min(minY, n.y);
        maxX = Math.max(maxX, n.x + n.width);
        maxY = Math.max(maxY, n.y + h);
      }
      for (const st of strokes) {
        for (const [px, py] of st.points) {
          minX = Math.min(minX, px - 12);
          minY = Math.min(minY, py - 12);
          maxX = Math.max(maxX, px + 12);
          maxY = Math.max(maxY, py + 12);
        }
      }
      for (const text of texts) {
        const box = estimateFreeTextBounds(text);
        minX = Math.min(minX, box.x);
        minY = Math.min(minY, box.y);
        maxX = Math.max(maxX, box.x + box.width);
        maxY = Math.max(maxY, box.y + box.height);
      }
      const padX = 72;
      const size = preferEditorialWidth && openingSize ? stageSizeRef.current : null;
      const availW = Math.max(80, (size?.width ?? el.clientWidth) - padX * 2);
      const availH = boardContentHeight(size?.height ?? el.clientHeight);
      const bw = Math.max(200, maxX - minX);
      const bh = Math.max(200, maxY - minY);
      const fitBoth = Math.min(availW / bw, availH / bh);
      const minScale = preferEditorialWidth ? MIN_SCALE : MIN_FIT_SCALE;
      const rawScale = preferEditorialWidth
        ? Math.min(0.86, Math.max(fitBoth, Math.min(0.78, availW / bw)))
        : Math.min(0.92, fitBoth);
      const scale = Math.max(minScale, rawScale);
      const x = padX + (availW - bw * scale) / 2 - minX * scale;
      const y = BOARD_PAD_TOP - minY * scale;
      return { x, y, scale };
    },
    [allNodes, board.strokes, board.texts, readLiveHeights, openingSize],
  );

  const computeFitViewport = useCallback((): Viewport => computeBoardViewport(false), [computeBoardViewport]);

  const fitBoard = useCallback(() => {
    userTouchedCameraRef.current = true;
    const next = computeFitViewport();
    focusIndexRef.current = -1;
    commitCamera(next, 'immediate');
  }, [commitCamera, computeFitViewport]);

  const fitBoardOpening = useCallback((heights?: Record<string, number>) => {
    const next = computeBoardViewport(true, heights);
    focusIndexRef.current = -1;
    commitCamera(next, 'opening');
  }, [commitCamera, computeBoardViewport]);
  const fitBoardOpeningRef = useRef(fitBoardOpening);
  fitBoardOpeningRef.current = fitBoardOpening;

  const zoomBy = useCallback(
    (delta: number) => {
      userTouchedCameraRef.current = true;
      focusIndexRef.current = -1;
      const prev = cameraRef.current;
      const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Number((prev.scale + delta).toFixed(2))));
      const cx = stageSizeRef.current.width / 2;
      const cy = stageSizeRef.current.height / 2;
      const ratio = nextScale / prev.scale;
      commitCamera(
        {
          scale: nextScale,
          x: cx - (cx - prev.x) * ratio,
          y: cy - (cy - prev.y) * ratio,
        },
        'immediate',
      );
    },
    [commitCamera],
  );

  const centerOnNode = useCallback(
    (target: CanvasNode, locate = false) => {
      const liveHeights = readLiveHeights();
      const h = getMeasuredHeight(liveHeights, target.id, 320);
      const availW = Math.max(280, stageSizeRef.current.width - 120);
      const availH = boardContentHeight(stageSizeRef.current.height);
      const scale = Math.max(
        MIN_FIT_SCALE,
        Math.min(locate ? MAX_SCALE : 0.92, availW / Math.max(1, target.width), availH / Math.max(1, h)),
      );
      commitCamera(
        {
          scale,
          x: stageSizeRef.current.width / 2 - (target.x + target.width / 2) * scale,
          y: BOARD_PAD_TOP + (availH - h * scale) / 2 - target.y * scale,
        },
        locate ? 'focus' : 'immediate',
      );
    },
    [commitCamera, readLiveHeights],
  );

  const focusNode = useCallback(
    (nodeId: string) => {
      const target = allNodes.find(n => n.id === nodeId);
      if (!target) return;
      userTouchedCameraRef.current = true;
      focusIndexRef.current = -1;
      centerOnNode(target, true);
    },
    [allNodes, centerOnNode],
  );

  // Icon #5 / F key: Fit board first; if already fitted within 5%, step smoothly through cards chapter-by-chapter
  const focusFrame = useCallback(
    (direction: 1 | -1 = 1) => {
      userTouchedCameraRef.current = true;
      if (board.items.length === 0) {
        fitBoard();
        return;
      }
      const fitted = computeFitViewport();
      const cur = cameraRef.current;
      const closeToFit =
        Math.abs(cur.scale - fitted.scale) <= 0.05 &&
        Math.hypot(cur.x - fitted.x, cur.y - fitted.y) <= 48;

      if (!closeToFit && focusIndexRef.current === -1) {
        fitBoard();
        return;
      }

      const len = board.items.length;
      const nextIdx =
        focusIndexRef.current === -1
          ? direction > 0
            ? 0
            : len - 1
          : (focusIndexRef.current + direction + len) % len;
      focusIndexRef.current = nextIdx;
      centerOnNode(board.items[nextIdx]);
    },
    [board.items, centerOnNode, computeFitViewport, fitBoard],
  );

  const cancelEraserDragRef = useRef<() => boolean>(() => false);
  const abortActiveGesturesRef = useRef<() => void>(() => {});

  const clientToWorldExact = useCallback((clientX: number, clientY: number): [number, number] => {
    const rect = containerRef.current?.getBoundingClientRect();
    const lx = clientX - (rect?.left ?? 0);
    const ly = clientY - (rect?.top ?? 0);
    const vp = cameraRef.current;
    return [(lx - vp.x) / vp.scale, (ly - vp.y) / vp.scale];
  }, []);

  // Unified node bounding boxes and explicit paint order for shared-trunk routing and drop-onto-parent detection
  const { nodeBoxes: baseNodeBoxes, paintOrder } = useMemo(() => {
    const boxes: Record<string, EdgeNodeBox> = Object.create(null);
    const order: string[] = [];
    for (const item of board.items) {
      boxes[item.id] = {
        id: item.id,
        kind: 'item',
        x: item.x,
        y: item.y,
        width: item.width,
        height: getMeasuredHeight(measuredHeights, item.id, 240),
      };
      order.push(item.id);
    }
    for (const note of board.aiNotes) {
      boxes[note.id] = {
        id: note.id,
        kind: 'ai',
        x: note.x,
        y: note.y,
        width: note.width,
        height: getMeasuredHeight(measuredHeights, note.id, 180),
      };
      order.push(note.id);
    }
    for (const note of board.judgmentNotes) {
      boxes[note.id] = {
        id: note.id,
        kind: 'judgment',
        x: note.x,
        y: note.y,
        width: note.width,
        height: getMeasuredHeight(measuredHeights, note.id, 140),
      };
      order.push(note.id);
    }
    return { nodeBoxes: boxes, paintOrder: order };
  }, [board.items, board.aiNotes, board.judgmentNotes, measuredHeights]);

  const lasso = useLassoController({
    board, nodeBoxes: baseNodeBoxes, worldRef, editable, effectiveTool, overlayOpen, clientToWorldExact, onTranslateSelection,
  });
  const { clearSelection: cancelLassoSelection, abortGesture: abortLassoGesture, liveBatchDelta } = lasso;

  const evictBoardCache = useCallback((targetBoardId: string) => {
    cache.evict(targetBoardId);
    if (activeBoardIdRef.current === targetBoardId) resetMeasurements();
    setMeasuredState(prev =>
      prev.boardId === targetBoardId ? { boardId: targetBoardId, heights: Object.create(null) } : prev,
    );
  }, [cache]);

  useEffect(() => {
    if (!canvasActionsRef) return;
    canvasActionsRef.current = {
      clientToWorld(clientX, clientY) {
        if (!containerRef.current) return null;
        const [x, y] = clientToWorldExact(clientX, clientY);
        return { x, y };
      },
      getScale: () => cameraRef.current.scale,
      fitBoard,
      zoomBy,
      focusFrame,
      focusNode,
      cancelEraserDrag: () => cancelEraserDragRef.current(),
      cancelLassoSelection,
      abortActiveGestures: () => abortActiveGesturesRef.current(),
      flushFreeTextDraft: () => freeTextRef.current?.clearSelection(),
      evictBoardCache,
    };
    return () => {
      canvasActionsRef.current = null;
    };
  }, [canvasActionsRef, clientToWorldExact, fitBoard, zoomBy, focusFrame, focusNode, evictBoardCache, cancelLassoSelection]);

  const emptyBoard = !allNodes.length && !board.strokes?.length;
  useLayoutEffect(() => {
    if (emptyBoard) {
      cache.evict(board.id);
      setMeasuredState(prev => Object.keys(prev.heights).length
        ? { boardId: board.id, heights: Object.create(null) } : prev);
    }
    lastBoardIdRef.current = emptyBoard ? null : board.id;
    return cache.onEvict(id => {
      if (id === undefined || id === board.id) lastBoardIdRef.current = null;
    });
  }, [board.id, cache, emptyBoard, measurementRevision]);

  // Apply the opening frame (or instant cached viewport) before first paint when switching boards.
  useLayoutEffect(() => {
    const el = containerRef.current;
    const cachedHeights = getValidCachedHeights(board.id, allNodesRef.current, nodeSignaturesRef.current);
    setMeasuredState(prev => prev.boardId === board.id && prev.heights === cachedHeights
      ? prev : { boardId: board.id, heights: cachedHeights });

    const width = openingSize ? stageSizeRef.current.width : el?.clientWidth ?? 0;
    const height = openingSize ? stageSizeRef.current.height : el?.clientHeight ?? 0;
    const cachedViewport = width > 0 && height > 0 ? viewportCache.get(board.id, width, height) : undefined;

    cancelBoardFitTimer();
    if (cachedViewport && cachedViewport.userTouched) {
      userTouchedCameraRef.current = true;
      focusIndexRef.current = -1;
      commitCamera(
        { x: cachedViewport.x, y: cachedViewport.y, scale: cachedViewport.scale },
        'opening',
      );
    } else {
      userTouchedCameraRef.current = false;
      fitBoardOpeningRef.current(cachedHeights);
      if (!cachedViewport) {
        boardFitTimerRef.current = window.setTimeout(() => {
          boardFitTimerRef.current = null;
          if (!userTouchedCameraRef.current) {
            fitBoardOpeningRef.current(getValidCachedHeights(board.id, allNodesRef.current, nodeSignaturesRef.current));
          }
        }, 70);
      }
    }
    return () => {
      cancelBoardFitTimer();
      if (lastBoardIdRef.current !== board.id || !el || el.clientWidth <= 0 || el.clientHeight <= 0) return;
      viewportCache.set(board.id, {
        ...cameraRef.current, userTouched: userTouchedCameraRef.current,
        stageWidth: el.clientWidth, stageHeight: el.clientHeight,
      });
    };
  }, [board.id, viewportCache, getValidCachedHeights, cancelBoardFitTimer, commitCamera, measurementRevision, openingSize]);

  // Keep the chosen viewport still when a newly placed card or its image first gets measured.
  useLayoutEffect(() => {
    if (!inboxOpen) return;
    cancelFocus();
    userTouchedCameraRef.current = true;
    focusIndexRef.current = -1;
  }, [board.id, inboxOpen, cancelFocus]);

  // Refine the opening estimates as actual card, image and font sizes arrive.
  useEffect(() => {
    if (measuredState.boardId === board.id && !userTouchedCameraRef.current && Object.keys(measuredState.heights).length) {
      fitBoardOpeningRef.current(measuredState.heights);
    }
  }, [board.id, measuredState]);

  useEffect(() => {
    if (focusIndexRef.current >= 0 && focusIndexRef.current < board.items.length) {
      centerOnNode(board.items[focusIndexRef.current]);
    } else {
      flushCameraDOM();
    }
  }, [stageSize, board.items, centerOnNode, flushCameraDOM]);

  // Attach native non-passive wheel listener for silky 120fps trackpad pan & pinch-zoom
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof el.addEventListener !== 'function') return;
    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      userTouchedCameraRef.current = true;
      focusIndexRef.current = -1;
      const lineHeight = 16;
      const dx =
        e.deltaMode === 1
          ? e.deltaX * lineHeight
          : e.deltaMode === 2
            ? e.deltaX * (el.clientWidth || stageSizeRef.current.width)
            : e.deltaX;
      const dy =
        e.deltaMode === 1
          ? e.deltaY * lineHeight
          : e.deltaMode === 2
            ? e.deltaY * (el.clientHeight || stageSizeRef.current.height)
            : e.deltaY;
      const prev = cameraRef.current;
      if (e.ctrlKey || e.metaKey) {
        const rect = el.getBoundingClientRect();
        const cx = e.clientX - rect.left;
        const cy = e.clientY - rect.top;
        const clampedDelta = Math.max(-120, Math.min(120, dy));
        const factor = Math.exp(-clampedDelta * 0.0065);
        const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, prev.scale * factor));
        const ratio = nextScale / prev.scale;
        commitCamera(
          {
            scale: nextScale,
            x: cx - (cx - prev.x) * ratio,
            y: cy - (cy - prev.y) * ratio,
          },
          'gesture',
        );
      } else {
        commitCamera(
          {
            scale: prev.scale,
            x: prev.x - dx,
            y: prev.y - dy,
          },
          'gesture',
        );
      }
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, [commitCamera]);

  const panState = useRef<{
    active: boolean;
    pointerId: number | null;
    sx: number;
    sy: number;
    lastX: number;
    lastY: number;
  }>({
    active: false,
    pointerId: null,
    sx: 0,
    sy: 0,
    lastX: 0,
    lastY: 0,
  });

  const penState = useRef<{
    pointerId: number;
    boardId: string;
    kind: SketchKind;
    seed: number;
    color: string;
    points: Array<[number, number]>;
  } | null>(null);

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
      const nextPath = buildEraserTrailPath(eraserTrailRef.current, now, {
        decayTimeMs: 220,
        decayLength: 14,
        baseRadius: 5.5,
      });
      setEraserTrailPath(nextPath);
      eraserTrailRef.current = eraserTrailRef.current.filter(s => now - s.time < 220);
      if (eraserTrailRef.current.length > 0) {
        eraserRafRef.current = window.requestAnimationFrame(tick);
      } else {
        eraserRafRef.current = null;
      }
    };
    eraserRafRef.current = window.requestAnimationFrame(tick);
  }, []);

  useEffect(() => {
    return () => {
      stopEraserTrailLoop();
    };
  }, [stopEraserTrailLoop]);

  // Drag individual node in local edit mode
  const dragNodeRef = useRef<NodeDragPolicy & {
    id: string;
    boardId: string;
    pointerId: number;
    sx: number;
    sy: number;
    clearPreview: () => void;
    grabOffsetX: number;
    grabOffsetY: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);

  const clearDropFeedback = useCallback(() => {
    dropTargetIdRef.current = null;
    setDropTargetId(null);
    setDraggingNodeId(null);
  }, []);

  const cancelActiveNodeDrag = useCallback(() => {
    const d = dragNodeRef.current;
    if (!d) {
      clearDropFeedback();
      return;
    }
    const didMove = d.mode === 'drag' && d.moved;
    suppressClickRef.current = true;
    activeDragCleanupRef.current?.();
    if (didMove) d.clearPreview();
  }, [clearDropFeedback]);

  useEffect(() => {
    return () => {
      cancelActiveNodeDrag();
    };
  }, [cancelActiveNodeDrag]);

  const releaseStageCapture = useCallback((pointerId: number | null) => {
    if (pointerId === null) return;
    try {
      containerRef.current?.releasePointerCapture?.(pointerId);
    } catch {
      // Ignore if capture was already released or unavailable in synthetic tests
    }
  }, []);

  const cancelEraserDrag = useCallback((): boolean => {
    if (!eraserState.current) return false;
    const pid = eraserState.current.pointerId;
    eraserState.current = null;
    releaseStageCapture(pid);
    clearPendingErase();
    eraserTrailRef.current = [];
    setEraserTrailPath('');
    stopEraserTrailLoop();
    return true;
  }, [clearPendingErase, releaseStageCapture, stopEraserTrailLoop]);

  const abortStageGestures = useCallback(() => {
    abortLassoGesture();
    freeTextRef.current?.abortGesture();
    activeEdgeDragCleanupRef.current?.();
    activeStrokeDragCleanupRef.current?.();
    if (penState.current) {
      releaseStageCapture(penState.current.pointerId);
      penState.current = null;
      setLiveStroke(null);
    }
    if (eraserState.current) {
      releaseStageCapture(eraserState.current.pointerId);
      eraserState.current = null;
    }
    clearPendingErase();
    eraserTrailRef.current = [];
    setEraserTrailPath('');
    stopEraserTrailLoop();
    if (panState.current.active) {
      releaseStageCapture(panState.current.pointerId);
    }
    panState.current.active = false;
    panState.current.pointerId = null;
    cancelActiveNodeDrag();
  }, [abortLassoGesture, cancelActiveNodeDrag, clearPendingErase, releaseStageCapture, stopEraserTrailLoop]);

  cancelEraserDragRef.current = cancelEraserDrag;
  abortActiveGesturesRef.current = abortStageGestures;

  useLayoutEffect(() => () => {
    activeEdgeDragCleanupRef.current?.();
    activeStrokeDragCleanupRef.current?.();
  }, [canQuickEdit, board.id, overlayOpen]);

  // Abort unfinished gestures whenever tool, active board, or overlay changes
  useEffect(() => {
    abortStageGestures();
    if (overlayOpen) suppressClickRef.current = false;
  }, [effectiveTool, board.id, overlayOpen, abortStageGestures]);

  const clientToWorld = (clientX: number, clientY: number): [number, number] => {
    const [wx, wy] = clientToWorldExact(clientX, clientY);
    return [Math.round(wx), Math.round(wy)];
  };

  const clientToLocal = (clientX: number, clientY: number): [number, number] => {
    const rect = containerRef.current?.getBoundingClientRect();
    return [clientX - (rect?.left ?? 0), clientY - (rect?.top ?? 0)];
  };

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

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    cancelFocus();
    if (e.button !== 0 || e.isPrimary === false) return;

    const isCanvasBg = e.target === e.currentTarget || (e.target as HTMLElement).dataset?.canvasBg === 'true';
    const freeText = freeTextRef.current;
    if (effectiveTool === 'lasso') {
      if (!editable || overlayOpen || freeText?.isComposing()) return;
      userTouchedCameraRef.current = true;
      freeText?.clearSelection();
      onSelectItem(null);
      setSelectedEdgeId(null);
      setSelectedStrokeId(null);
      lasso.beginDraw(e);
      return;
    }
    if (effectiveTool === 'text') {
      if (isCanvasBg && editable && !overlayOpen) {
        if (freeText?.isComposing?.()) return;
        e.stopPropagation();
        e.preventDefault();
        const pt = clientToWorldExact(e.clientX, e.clientY);
        freeText?.beginCreateAt(pt, DEFAULT_FREE_TEXT_COLOR);
      }
      return;
    }
    if (isCanvasBg) {
      if (freeText?.isEditing()) {
        if (freeText.isComposing?.()) return;
        e.stopPropagation();
        e.preventDefault();
        freeText.finishEditing();
        return;
      }
      freeText?.clearSelection();
    }

    if (effectiveTool === 'erase' && editable) {
      if (eraserState.current) return;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      const worldPt = clientToWorldExact(e.clientX, e.clientY);
      const [lx, ly] = clientToLocal(e.clientX, e.clientY);
      eraserState.current = { pointerId: e.pointerId, boardId: board.id, lastWorld: worldPt };
      eraserTrailRef.current = [{ x: lx, y: ly, time: performance.now() }];
      applyEraserSegment(worldPt, worldPt, Boolean(e.altKey));
      scheduleEraserTrailDecay();
      return;
    }

    if ((effectiveTool === 'pen' || isShapeTool(effectiveTool)) && editable) {
      if (penState.current) return;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      const pt = clientToWorld(e.clientX, e.clientY);
      const kind: SketchKind = effectiveTool === 'pen' ? 'freehand' : effectiveTool;
      sketchSeedSeqRef.current += 1;
      const seed = deriveStrokeSeed(`${board.id}:${sketchSeedSeqRef.current}:${pt[0]}:${pt[1]}`);
      const pts: Array<[number, number]> = kind === 'freehand' ? [pt] : [pt, pt];
      penState.current = {
        pointerId: e.pointerId,
        boardId: board.id,
        kind,
        seed,
        color: activeInk,
        points: pts,
      };
      setLiveStroke({ kind, points: pts, seed, color: activeInk });
      return;
    }

    if (effectiveTool !== 'pan') {
      if (!isCanvasBg) return;
      setSelectedEdgeId(null);
      setSelectedStrokeId(null);
    }
    if (panState.current.active) return;

    e.currentTarget.setPointerCapture?.(e.pointerId);
    userTouchedCameraRef.current = true;
    focusIndexRef.current = -1;
    suppressClickRef.current = false;
    panState.current = {
      active: true,
      pointerId: e.pointerId,
      sx: e.clientX,
      sy: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
    };
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (eraserState.current) {
      if (e.pointerId !== eraserState.current.pointerId) return;
      if (effectiveTool !== 'erase' || eraserState.current.boardId !== board.id) {
        abortStageGestures();
        return;
      }
      const worldPt = clientToWorldExact(e.clientX, e.clientY);
      const [lx, ly] = clientToLocal(e.clientX, e.clientY);
      applyEraserSegment(eraserState.current.lastWorld, worldPt, Boolean(e.altKey));
      eraserState.current.lastWorld = worldPt;
      const now = performance.now();
      eraserTrailRef.current.push({ x: lx, y: ly, time: now });
      if (eraserTrailRef.current.length > 24) {
        eraserTrailRef.current = eraserTrailRef.current.slice(-24);
      }
      setEraserTrailPath(
        buildEraserTrailPath(eraserTrailRef.current, now, {
          decayTimeMs: 220,
          decayLength: 14,
          baseRadius: 5.5,
        }),
      );
      scheduleEraserTrailDecay();
      return;
    }

    if (penState.current) {
      if (e.pointerId !== penState.current.pointerId) return;
      const expectedTool: ToolMode = penState.current.kind === 'freehand' ? 'pen' : penState.current.kind;
      if (effectiveTool !== expectedTool || penState.current.boardId !== board.id) {
        abortStageGestures();
        return;
      }
      if (penState.current.kind === 'freehand') {
        const pt = clientToWorld(e.clientX, e.clientY);
        const pts = penState.current.points;
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(pt[0] - last[0], pt[1] - last[1]) >= 4) {
          pts.push(pt);
          setLiveStroke({
            kind: 'freehand',
            points: [...pts],
            seed: penState.current.seed,
            color: penState.current.color,
          });
        }
      } else {
        const start = penState.current.points[0];
        const rawEnd = clientToWorldExact(e.clientX, e.clientY);
        const end = constrainShapeEndpoint(penState.current.kind, start, rawEnd, Boolean(e.shiftKey));
        const roundedEnd: [number, number] = [Math.round(end[0]), Math.round(end[1])];
        penState.current.points = [start, roundedEnd];
        setLiveStroke({
          kind: penState.current.kind,
          points: [start, roundedEnd],
          seed: penState.current.seed,
          color: penState.current.color,
        });
      }
      return;
    }
    if (!panState.current.active || e.pointerId !== panState.current.pointerId) return;
    const dx = e.clientX - panState.current.lastX;
    const dy = e.clientY - panState.current.lastY;
    panState.current.lastX = e.clientX;
    panState.current.lastY = e.clientY;
    if (dx !== 0 || dy !== 0) {
      commitCamera(
        {
          scale: cameraRef.current.scale,
          x: cameraRef.current.x + dx,
          y: cameraRef.current.y + dy,
        },
        'gesture',
      );
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (eraserState.current) {
      if (e.pointerId !== eraserState.current.pointerId) return;
      const { boardId, lastWorld } = eraserState.current;
      const endWorld = clientToWorldExact(e.clientX, e.clientY);
      applyEraserSegment(lastWorld, endWorld, Boolean(e.altKey));
      const toDelete = [...pendingEraseIdsRef.current];
      eraserState.current = null;
      clearPendingErase();
      if (effectiveTool === 'erase' && boardId === board.id && toDelete.length > 0) {
        onDeleteStrokes?.(toDelete);
      }
      scheduleEraserTrailDecay();
      return;
    }

    if (penState.current) {
      if (e.pointerId !== penState.current.pointerId) return;
      const { points, boardId, kind, seed, color } = penState.current;
      const expectedTool: ToolMode = kind === 'freehand' ? 'pen' : kind;
      if (kind === 'freehand') {
        const endPt = clientToWorld(e.clientX, e.clientY);
        const last = points[points.length - 1];
        if (!last || Math.hypot(endPt[0] - last[0], endPt[1] - last[1]) >= 4) {
          points.push(endPt);
        }
        penState.current = null;
        setLiveStroke(null);
        if (effectiveTool === expectedTool && boardId === board.id && points.length >= 2) {
          onAddStroke?.(downsampleStrokePoints(points), { color, width: 2.6 });
        }
      } else {
        const start = points[0];
        const rawEnd = clientToWorldExact(e.clientX, e.clientY);
        const end = constrainShapeEndpoint(kind, start, rawEnd, Boolean(e.shiftKey));
        const roundedEnd: [number, number] = [Math.round(end[0]), Math.round(end[1])];
        penState.current = null;
        setLiveStroke(null);
        if (
          effectiveTool === expectedTool &&
          boardId === board.id &&
          Math.hypot(roundedEnd[0] - start[0], roundedEnd[1] - start[1]) >= 6
        ) {
          const created = onAddStroke?.([start, roundedEnd], { kind, seed, color, width: 2.4 });
          if (!onAddStroke || created === null) return;
          setTool('select');
          setSelectedEdgeId(null);
          freeTextRef.current?.clearSelection();
          setSelectedStrokeId(created ? created.id : null);
          e.currentTarget.closest<HTMLElement>('.sb-app-shell')?.focus({ preventScroll: true });
        }
      }
      return;
    }
    if (!panState.current.active || e.pointerId !== panState.current.pointerId) return;
    const finalDx = e.clientX - panState.current.lastX;
    const finalDy = e.clientY - panState.current.lastY;
    const moved = Math.hypot(e.clientX - panState.current.sx, e.clientY - panState.current.sy);
    panState.current.active = false;
    panState.current.pointerId = null;
    if (finalDx !== 0 || finalDy !== 0) {
      commitCamera(
        {
          scale: cameraRef.current.scale,
          x: cameraRef.current.x + finalDx,
          y: cameraRef.current.y + finalDy,
        },
        'gesture',
      );
    }
    if (moved >= 4) {
      suppressClickRef.current = true;
    } else if (effectiveTool !== 'pan') {
      onSelectItem(null);
      setConnectFrom(null);
    }
  };

  const handleStagePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (eraserState.current && (e.pointerId === undefined || e.pointerId === eraserState.current.pointerId)) {
      eraserState.current = null;
      clearPendingErase();
      eraserTrailRef.current = [];
      setEraserTrailPath('');
      stopEraserTrailLoop();
    }
    if (penState.current && (e.pointerId === undefined || e.pointerId === penState.current.pointerId)) {
      penState.current = null;
      setLiveStroke(null);
    }
    if (panState.current.active && (e.pointerId === undefined || e.pointerId === panState.current.pointerId)) {
      panState.current.active = false;
      panState.current.pointerId = null;
    }
  };

  // Keep hit testing in board space. The frame, card wrappers and routes each apply the preview once.
  const nodeBoxes = useMemo(() => {
    if (!liveBatchDelta || !liveBatchDelta.nodeIds.size) return baseNodeBoxes;
    const boxes: Record<string, EdgeNodeBox> = Object.assign(Object.create(null), baseNodeBoxes);
    for (const id of liveBatchDelta.nodeIds) {
      const box = baseNodeBoxes[id];
      if (box) boxes[id] = {
        ...box, x: roundCoordinate(box.x + liveBatchDelta.dx), y: roundCoordinate(box.y + liveBatchDelta.dy),
      };
    }
    return boxes;
  }, [baseNodeBoxes, liveBatchDelta]);

  const nodeBoxesRef = useRef(nodeBoxes);
  nodeBoxesRef.current = nodeBoxes;
  const paintOrderRef = useRef(paintOrder);
  paintOrderRef.current = paintOrder;

  const effectiveConnections = useMemo(
    () =>
      draggingEdgeBend
        ? board.connections.map(c => (c.id === draggingEdgeBend.id ? { ...c, bend: draggingEdgeBend.bend } : c))
        : board.connections,
    [board.connections, draggingEdgeBend],
  );

  // Compare against the last committed frame. An image can resize a second
  // card during a drag, and a drop can reposition several siblings at once.
  const previousRouting = useRef<{
    boardId: string;
    nodeIdKey: string;
    connections: Connection[];
    boxes: Record<string, EdgeNodeBox>;
    routes: RoutedEdge[];
  } | null>(null);
  const routes = useMemo(() => {
    const prev = previousRouting.current;
    if (!prev || prev.boardId !== board.id || prev.nodeIdKey !== nodeIdKey || prev.connections !== effectiveConnections) {
      return computeRoutedEdges(effectiveConnections, nodeBoxes);
    }
    const moved = paintOrder.filter(id => {
      const a = prev.boxes[id], b = nodeBoxes[id];
      return a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height;
    });
    return moved.length
      ? updateRoutedEdgesForMovedNodes(prev.routes, effectiveConnections, nodeBoxes, moved)
      : prev.routes;
  }, [board.id, effectiveConnections, nodeIdKey, nodeBoxes, paintOrder]);
  useLayoutEffect(() => {
    previousRouting.current = { boardId: board.id, nodeIdKey, connections: effectiveConnections, boxes: nodeBoxes, routes };
  }, [board.id, effectiveConnections, nodeIdKey, nodeBoxes, routes]);

  // Valid boards have a route at every connection index. Only dangling
  // endpoints need an ID lookup to account for skipped connections.
  const sparseRoutes = useMemo(() => routes.length === effectiveConnections.length
    ? null : new Map(routes.map(route => [route.id, route])), [routes, effectiveConnections.length]);

  useEffect(() => {
    setSelectedEdgeId(null);
    setEdgeEdit(null);
    setSelectedStrokeId(null);
    setEditingStrokeId(null);
    setDraggingEdgeBend(null);
  }, [board.id]);

  useEffect(() => {
    if (activeTool === 'select') return;
    setSelectedStrokeId(null);
    setSelectedEdgeId(null);
    setEditingStrokeId(null);
    setEdgeEdit(null);
  }, [activeTool]);

  useEffect(() => {
    if (selectedStrokeId && !board.strokes?.some(s => s.id === selectedStrokeId)) setSelectedStrokeId(null);
    if (editingStrokeId && !board.strokes?.some(s => s.id === editingStrokeId)) setEditingStrokeId(null);
  }, [board.strokes, selectedStrokeId, editingStrokeId]);

  const beginEdgeEdit = useCallback((edge: Connection) => {
    cancelEdgeEditRef.current = false;
    setSelectedEdgeId(edge.id);
    setEdgeEdit({ boardId: board.id, edgeId: edge.id, draft: edge.label ?? '' });
  }, [board.id]);

  const finishEdgeEdit = (edgeId: string) => {
    if (!edgeEdit || edgeEdit.edgeId !== edgeId || edgeEdit.boardId !== activeBoardIdRef.current ||
        cancelEdgeEditRef.current) return;
    cancelEdgeEditRef.current = true;
    setEdgeEdit(null);
    onUpdateConnectionLabel(edgeId, edgeEdit.draft.trim(), edgeEdit.boardId);
  };

  // Excalidraw keyboard workflow on selected connector / arrow: Enter to type label, Backspace/Delete to remove, Esc to deselect
  useEffect(() => {
    if (overlayOpen || !editable || effectiveTool !== 'select' || (!selectedEdgeId && !selectedStrokeId)) return;
    const ownsKey = (e: KeyboardEvent) => {
      const shell = containerRef.current?.closest<HTMLElement>('.sb-app-shell') ?? containerRef.current;
      return isEventOwnedByShell(shell, e) && !isEditingTarget(e.target) && !e.isComposing && e.keyCode !== 229;
    };
    const onDragKeyDown = (e: KeyboardEvent) => {
      const cancelDrag = activeStrokeDragCleanupRef.current ?? activeEdgeDragCleanupRef.current;
      if (!cancelDrag || !ownsKey(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelDrag();
      } else if (e.key === 'Enter' || e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (activeStrokeDragCleanupRef.current || activeEdgeDragCleanupRef.current || !ownsKey(e)) return;
      if (e.key === 'Escape') {
        setSelectedEdgeId(null);
        setSelectedStrokeId(null);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        if (selectedEdgeId) {
          const edge = board.connections.find(c => c.id === selectedEdgeId);
          if (edge) beginEdgeEdit(edge);
        } else if (selectedStrokeId) {
          const st = (board.strokes ?? []).find(s => s.id === selectedStrokeId && s.kind === 'arrow');
          if (st) {
            cancelStrokeEditRef.current = false;
            setEditingStrokeId(st.id);
            setStrokeLabelDraft(st.label ?? '');
          }
        }
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        if (selectedEdgeId) {
          onDeleteConnection(selectedEdgeId);
          setSelectedEdgeId(null);
        } else if (selectedStrokeId) {
          onDeleteStrokes?.([selectedStrokeId]);
          setSelectedStrokeId(null);
        }
      }
    };
    window.addEventListener('keydown', onDragKeyDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onDragKeyDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [
    overlayOpen, editable, effectiveTool, selectedEdgeId, selectedStrokeId,
    board.connections, board.strokes, onDeleteConnection, onDeleteStrokes, beginEdgeEdit,
  ]);

  const startEdgeBendDrag = (edge: Connection, e: React.PointerEvent<SVGElement>) => {
    if (!canQuickEdit || !onUpdateConnectionBend || overlayOpen || e.button !== 0 || e.isPrimary === false) return;
    if (activeEdgeDragCleanupRef.current) return;
    const fromBox = nodeBoxes[edge.fromId];
    const toBox = nodeBoxes[edge.toId];
    if (!fromBox || !toBox) return;
    e.stopPropagation();
    e.preventDefault();
    setSelectedEdgeId(edge.id);
    setSelectedStrokeId(null);
    const [smx, smy] = getConnectionStraightMidpoint(fromBox, toBox);
    const { pointerId, clientX: originX, clientY: originY, currentTarget: target } = e;
    const dragBoardId = board.id;
    let latestBend: [number, number] | undefined;
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (dragBoardId !== activeBoardIdRef.current) return cleanup();
      if (!latestBend && Math.hypot(ev.clientX - originX, ev.clientY - originY) < 3) return;
      const [wx, wy] = clientToWorldExact(ev.clientX, ev.clientY);
      latestBend = [Math.round((wx - smx) * 10) / 10, Math.round((wy - smy) * 10) / 10];
      setDraggingEdgeBend({ id: edge.id, bend: latestBend });
    };
    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      if (ev.type === 'pointerup' && latestBend && dragBoardId === activeBoardIdRef.current) {
        onUpdateConnectionBend(edge.id, latestBend, dragBoardId);
      }
    };
    const cleanup = () => {
      activeEdgeDragCleanupRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      window.removeEventListener('blur', cleanup);
      target.removeEventListener('lostpointercapture', onEnd);
      try {
        if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
      } catch {}
      setDraggingEdgeBend(null);
    };
    activeEdgeDragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    window.addEventListener('blur', cleanup);
    target.addEventListener('lostpointercapture', onEnd);
    try { target.setPointerCapture?.(pointerId); } catch {}
  };

  const createStrokeDragHandler = (mode: 'move' | 'bend') => (stroke: RedlineStroke, e: React.PointerEvent<SVGElement>) => {
    if (!canQuickEdit || !onUpdateStroke || overlayOpen || stroke.points.length < 2 || e.button !== 0 || e.isPrimary === false) return;
    if (activeStrokeDragCleanupRef.current) return;
    e.stopPropagation();
    e.preventDefault();
    const target = e.currentTarget;
    const shell = containerRef.current?.closest<HTMLElement>('.sb-app-shell') ?? containerRef.current;
    const active = target.ownerDocument.activeElement as HTMLElement | null;
    if (active && active !== shell && typeof active.blur === 'function' &&
        (!shell?.contains(active) || isInteractiveSpaceTarget(active))) {
      active.blur();
    }
    shell?.focus({ preventScroll: true });
    target.ownerDocument.getSelection()?.removeAllRanges();
    setSelectedStrokeId(stroke.id);
    setSelectedEdgeId(null);

    const { pointerId, clientX: originX, clientY: originY } = e;
    const dragBoardId = activeBoardIdRef.current;
    const [startWorldX, startWorldY] = clientToWorldExact(originX, originY);
    const originalPoints = stroke.points.slice();
    let moved = false;
    let cleaned = false;

    const pointsAt = (ev: PointerEvent): RedlineStroke['points'] => {
      const [wx, wy] = clientToWorldExact(ev.clientX, ev.clientY);
      if (mode === 'bend') return [originalPoints[0], [Math.round(wx), Math.round(wy)], originalPoints[originalPoints.length - 1]];
      return translateStrokePoints(originalPoints, wx - startWorldX, wy - startWorldY);
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (dragBoardId !== activeBoardIdRef.current) return cleanup();
      if (!moved && Math.hypot(ev.clientX - originX, ev.clientY - originY) < 3) return;
      moved = true;
      const points = pointsAt(ev);
      if (mode === 'move') setDraggingStrokeMove({ id: stroke.id, points });
      else setDraggingStrokeBend({ id: stroke.id, mid: points[1] });
    };
    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      if (ev.type !== 'pointerup' || !moved || dragBoardId !== activeBoardIdRef.current) return;
      const points = pointsAt(ev);
      if (mode === 'bend') {
        onUpdateStroke(stroke.id, { points });
      } else if (points.some(([x, y], i) => x !== originalPoints[i][0] || y !== originalPoints[i][1])) {
        onUpdateStroke(stroke.id, { points }, 'Moved sketch');
      }
    };
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      activeStrokeDragCleanupRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      window.removeEventListener('blur', cleanup);
      target.removeEventListener('lostpointercapture', onEnd);
      try {
        if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
      } catch {}
      setDraggingStrokeMove(null);
      setDraggingStrokeBend(null);
    };
    activeStrokeDragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    window.addEventListener('blur', cleanup);
    target.addEventListener('lostpointercapture', onEnd);
    try { target.setPointerCapture?.(pointerId); } catch {}
  };
  const startStrokeMoveDrag = createStrokeDragHandler('move');
  const startStrokeBendDrag = createStrokeDragHandler('bend');

  const buildLiveNodeBoxes = (overrideDragged?: { id: string; x: number; y: number }): Record<string, EdgeNodeBox> => {
    const base = nodeBoxesRef.current;
    const boxes: Record<string, EdgeNodeBox> = Object.create(null);
    for (const key in base) {
      if (Object.prototype.hasOwnProperty.call(base, key)) {
        boxes[key] = base[key];
      }
    }
    const root = containerRef.current;
    if (root && typeof root.querySelectorAll === 'function') {
      root.querySelectorAll<HTMLElement>('[data-node-wrapper]').forEach(el => {
        const id = el.dataset?.nodeWrapper;
        if (id && Object.prototype.hasOwnProperty.call(boxes, id) && el.offsetHeight > 0) {
          boxes[id] = { ...boxes[id], height: el.offsetHeight };
        }
      });
    }
    if (overrideDragged && Object.prototype.hasOwnProperty.call(boxes, overrideDragged.id)) {
      boxes[overrideDragged.id] = {
        ...boxes[overrideDragged.id],
        x: overrideDragged.x,
        y: overrideDragged.y,
      };
    }
    return boxes;
  };

  const startNodeDrag = (node: CardNode, e: React.PointerEvent, onTap?: () => void) => {
    suppressClickRef.current = false;
    if (e.button !== 0 || e.ctrlKey || e.isPrimary === false || overlayOpen) return;
    if (effectiveTool === 'pan' || effectiveTool === 'text' || effectiveTool === 'lasso' || isCanvasSketchTool(effectiveTool)) return;
    if (effectiveTool === 'connect') {
      e.stopPropagation();
      suppressClickRef.current = true;
      if (!connectFrom) {
        setConnectFrom(node.id);
      } else if (connectFrom === node.id) {
        setConnectFrom(null);
      } else {
        onAddConnection(connectFrom, node.id, '');
        if (onCompleteConnection) onCompleteConnection();
        else {
          setConnectFrom(null);
          setTool('select');
        }
      }
      return;
    }
    const dragPolicy = resolveNodeDragPolicy(node, { editable, altKey: e.altKey });
    // Read-only notes still need the same tap threshold, without any move commits.
    if (dragPolicy.mode === 'locked' && dragPolicy.reason === 'readonly') {
      if (!onOpenNote || 'sourceKind' in node) return;
    }
    const rawTarget = e.target as HTMLElement | null;
    if (rawTarget?.closest?.('a, button, input, textarea, select, [contenteditable="true"]') &&
        !rawTarget.classList?.contains('sb-judgment-input')) {
      return;
    }
    // Blur any other active text input/textarea before preventDefault blocks native blur
    if (typeof document !== 'undefined') {
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable) &&
        activeEl !== rawTarget
      ) {
        activeEl.blur?.();
      }
    }
    e.stopPropagation();
    e.preventDefault?.();
    if (typeof window !== 'undefined') {
      window.getSelection?.()?.removeAllRanges?.();
    }
    // Ignore secondary pointer grabs while a drag is already active
    if (dragNodeRef.current) return;
    if (dragPolicy.mode === 'drag') clearPinnedHint();

    userTouchedCameraRef.current = true;
    cancelFocus();
    cancelBoardFitTimer();
    focusIndexRef.current = -1;

    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture?.(e.pointerId);
    const activePointerId = e.pointerId;
    const [downWorldX, downWorldY] = clientToWorldExact(e.clientX, e.clientY);
    let standalonePreview: [number, number] | undefined;
    dragNodeRef.current = {
      ...dragPolicy,
      id: node.id,
      boardId: activeBoardIdRef.current,
      pointerId: activePointerId,
      sx: e.clientX,
      sy: e.clientY,
      clearPreview: () => {
        if (onClearDragPreview) return onClearDragPreview(node.id, board.id);
        // Standalone hosts may feed the preview back as the board. Only clear that exact preview.
        if (!standalonePreview || board.id !== activeBoardIdRef.current) return;
        const live = allNodesRef.current.find(n => n.id === node.id);
        if (live && live.x === standalonePreview[0] && live.y === standalonePreview[1] && live.verdict === node.verdict) {
          onMoveNode(node.id, node.x, node.y, false, board.id);
        }
      },
      grabOffsetX: downWorldX - node.x,
      grabOffsetY: downWorldY - node.y,
      moved: false,
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      target.removeEventListener?.('lostpointercapture', onCancel);
      dragNodeRef.current = null;
      if (dragPolicy.mode === 'drag') clearDropFeedback();
      if (activeDragCleanupRef.current === cleanup) {
        activeDragCleanupRef.current = null;
      }
    };

    const resolveDropTarget = (
      nodeId: string,
      nextX: number,
      nextY: number,
      clientX: number,
      clientY: number,
      boxes: Readonly<Record<string, EdgeNodeBox>>,
    ) => {
      if (!onReparentNode) return null;
      const base = Object.prototype.hasOwnProperty.call(boxes, nodeId) ? boxes[nodeId] : null;
      if (!base) return null;
      const pointerWorld = clientToWorldExact(clientX, clientY);
      const draggedBox: EdgeNodeBox = { ...base, x: nextX, y: nextY };
      return findDropParentTarget(nodeId, pointerWorld, draggedBox, boxes, paintOrderRef.current);
    };

    const onMove = (ev: PointerEvent) => {
      const d = dragNodeRef.current;
      if (!d || ev.pointerId !== d.pointerId) return;
      if (d.boardId !== activeBoardIdRef.current) {
        cancelActiveNodeDrag();
        return;
      }
      if (!d.moved && Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy) > 4) {
        d.moved = true;
        if (d.mode === 'locked') {
          if (d.reason === 'pinned') showPinnedHint(d.id);
          else cancelActiveNodeDrag();
          return;
        }
        setDraggingNodeId(d.id);
        if (typeof window !== 'undefined') {
          window.getSelection?.()?.removeAllRanges?.();
        }
      }
      if (d.moved && d.mode === 'drag') {
        const [wx, wy] = clientToWorldExact(ev.clientX, ev.clientY);
        const nextX = Math.round(wx - d.grabOffsetX);
        const nextY = Math.round(wy - d.grabOffsetY);
        if (!onClearDragPreview) standalonePreview = [nextX, nextY];
        onMoveNode(d.id, nextX, nextY, false, d.boardId);
        if (!d.allowReparent) return;
        const hoveredParent = resolveDropTarget(d.id, nextX, nextY, ev.clientX, ev.clientY, nodeBoxesRef.current);
        if (hoveredParent !== dropTargetIdRef.current) {
          dropTargetIdRef.current = hoveredParent;
          setDropTargetId(hoveredParent);
        }
      }
    };

    const onUp = (ev: PointerEvent) => {
      const d = dragNodeRef.current;
      if (!d || ev.pointerId !== d.pointerId) return;
      if (d.boardId !== activeBoardIdRef.current) {
        cancelActiveNodeDrag();
        return;
      }
      const didMove = d.moved || Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy) > 4;
      cleanup();
      if (!didMove) {
        if (onTap) suppressClickRef.current = true;
        onTap?.();
        return;
      }
      if (d.mode === 'locked') {
        if (d.reason === 'pinned' && !d.moved) showPinnedHint(d.id);
        // An uncaptured release outside the card won't send it a trailing click.
        suppressClickRef.current = d.reason === 'readonly' || ev.composedPath().includes(target);
        return;
      }

      suppressClickRef.current = true;
      const liveNode = allNodesRef.current.find(n => n.id === d.id);
      // Only a gesture that started as an Alt adjustment may move a pin.
      const policy = liveNode && resolveNodeDragPolicy(liveNode, {
        editable: canDragNodeRef.current, altKey: !d.allowReparent,
      });
      if (!policy || policy.mode === 'locked') {
        d.clearPreview();
        return;
      }
      const [wx, wy] = clientToWorldExact(ev.clientX, ev.clientY);
      const nextX = Math.round(wx - d.grabOffsetX);
      const nextY = Math.round(wy - d.grabOffsetY);
      if (d.allowReparent && policy.allowReparent && onReparentNode) {
        const liveBoxes = buildLiveNodeBoxes({ id: d.id, x: nextX, y: nextY });
        const targetParentId = resolveDropTarget(d.id, nextX, nextY, ev.clientX, ev.clientY, liveBoxes);
        if (targetParentId) {
          const accepted = onReparentNode(targetParentId, d.id, liveBoxes, d.boardId);
          if (accepted === false) d.clearPreview();
          return;
        }
      }
      onMoveNode(d.id, nextX, nextY, true, d.boardId);
    };

    const onCancel = (ev: Event) => {
      const d = dragNodeRef.current;
      if (!d) return;
      const pid = (ev as PointerEvent).pointerId;
      if (pid !== undefined && pid !== d.pointerId) return;
      cancelActiveNodeDrag();
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    target.addEventListener?.('lostpointercapture', onCancel);
  };

  const nodeWrapperProps = (node: CardNode, layer: 'source' | 'ai' | 'pink') => {
    const { id, width } = node;
    const { x, y } = nodeBoxes[id];
    const selected = lasso.selectedNodeIds.has(id);
    return {
      className: [
        'sb-node-pos', `layer-${layer}`, draggingNodeId === id && 'is-dragging',
        dropTargetId === id && 'is-drop-target', selected && 'is-lasso-selected',
      ].filter(Boolean).join(' '),
      'data-node-wrapper': id,
      'data-pinned': isNodePinned(node) ? 'true' : undefined,
      'data-lasso-selected': selected ? 'true' : undefined,
      style: { left: x, top: y, width },
    };
  };

  const renderPinnedHint = (node: CardNode) => pinnedHintNodeId === node.id && isNodePinned(node) && (
    <span className="sb-pinned-hint" role="status" aria-live="polite" data-pinned-hint={node.id}>
      Pinned — hold Option/Alt to move
    </span>
  );

  const noteInteractions = (noteKind: NoteTarget['noteKind'], note: CardNode) => {
    const onOpen = onOpenNote && effectiveTool === 'select' && !draggingNodeId && !overlayOpen
      ? () => { if (!dragNodeRef.current) onOpenNote(noteKind, note.id); }
      : undefined;
    return {
      editable,
      connectingFrom: connectFrom === note.id,
      onPointerDown: (e: React.PointerEvent, onTap?: () => void) => startNodeDrag(note, e, onTap),
      onContextMenu: canQuickEdit && !overlayOpen ? (e: React.MouseEvent) => {
        if (freeTextRef.current?.isComposing?.()) return;
        e.preventDefault();
        e.stopPropagation();
        cancelActiveNodeDrag();
        freeTextRef.current?.clearSelection();
        const [x, y] = clientToLocal(e.clientX, e.clientY);
        setNoteCtxMenu({ boardId: board.id, noteKind, noteId: note.id, x, y });
      } : undefined,
      onSetVerdict: canQuickEdit && onCycleVerdict ? (next: Verdict) => onCycleVerdict(note.id, next) : undefined,
      onDelete: canQuickEdit ? () => onDeleteNode(note.id) : undefined,
      onOpen,
      onClick: onOpen ? (e: React.MouseEvent) => {
        e.stopPropagation();
        if (e.ctrlKey || noteCtxMenu || suppressClickRef.current) {
          suppressClickRef.current = false;
          return;
        }
        onOpen();
      } : undefined,
    };
  };

  const deleteConnectionProps = buildTooltipProps(tooltipMode, {
    ariaLabel: 'Delete connection', title: 'Delete connection',
  });
  const renderEdge = (edge: Connection, index: number) => {
    const routed = sparseRoutes ? sparseRoutes.get(edge.id) : routes[index];
    if (!routed) return null;
    const isEditing = edgeEdit?.boardId === board.id && edgeEdit.edgeId === edge.id;
    const isSelected = selectedEdgeId === edge.id;
    const isBending = draggingEdgeBend?.id === edge.id;
    // Keep all curves (including bends that cross the screen) in the first
    // frame, but avoid laying out offscreen HTML labels inside SVG.
    const showControls = routed.labelY - 18 <= openingBottom && (Boolean(edge.label) || isEditing || canQuickEdit);
    const bendHandleY = edge.label || isEditing ? routed.labelY - 24 : routed.labelY;

    return (
      <g
        key={edge.id}
        className={['sb-edge-group', isSelected || isBending ? 'is-selected' : ''].filter(Boolean).join(' ')}
        data-edge-id={edge.id}
        data-shared-trunk={routed.isSharedTrunk ? 'true' : undefined}
      >
        {canQuickEdit && (
          <path
            d={routed.d}
            className="sb-edge-hit"
            data-edge-hit={edge.id}
            onPointerDown={e => {
              if (e.button !== 0) return;
              e.stopPropagation();
              setSelectedEdgeId(edge.id);
              setSelectedStrokeId(null);
            }}
            onDoubleClick={e => {
              e.stopPropagation();
              beginEdgeEdit(edge);
            }}
          />
        )}
        <path
          d={routed.d}
          className={[
            'sb-edge-path',
            edge.style === 'dashed' ? 'is-dashed' : '',
            isSelected || isBending ? 'is-selected' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        />
        {routed.arrowHeadD && (
          <path
            d={routed.arrowHeadD}
            className={['sb-edge-arrowhead', isSelected || isBending ? 'is-selected' : ''].filter(Boolean).join(' ')}
            data-edge-arrowhead={edge.id}
            aria-hidden="true"
          />
        )}
        {canQuickEdit && onUpdateConnectionBend && (isSelected || isBending) && (
          <circle
            cx={routed.labelX}
            cy={bendHandleY}
            r={5.5}
            className={`sb-arrow-bend-handle ${isBending ? 'is-dragging' : ''}`}
            data-edge-bend-handle={edge.id}
            onPointerDown={e => startEdgeBendDrag(edge, e)}
            onDoubleClick={e => {
              e.stopPropagation();
              onUpdateConnectionBend(edge.id, undefined);
            }}
          >
            <title>Drag to bend curve · Double-click to reset</title>
          </circle>
        )}
        {showControls && (
          <foreignObject x={routed.labelX - 96} y={routed.labelY - 18} width={192} height={36} className="sb-edge-fo">
            <div className="sb-edge-label-wrap">
              {isEditing && editable ? (
                <input
                  type="text"
                  aria-label="Edit connection label"
                  className="sb-edge-input"
                  value={edgeEdit.draft}
                  placeholder="Type label..."
                  autoFocus
                  onClick={e => e.stopPropagation()}
                  onPointerDown={e => e.stopPropagation()}
                  onChange={e => setEdgeEdit({ ...edgeEdit, draft: e.target.value })}
                  onBlur={() => finishEdgeEdit(edge.id)}
                  onKeyDown={e => {
                    if (e.nativeEvent?.isComposing || e.keyCode === 229 || e.nativeEvent?.keyCode === 229) return;
                    if (e.key === 'Enter') {
                      finishEdgeEdit(edge.id);
                    } else if (e.key === 'Escape') {
                      e.stopPropagation();
                      cancelEdgeEditRef.current = true;
                      setEdgeEdit(null);
                    }
                  }}
                />
              ) : edge.label ? (
                <div
                  className="sb-edge-pill"
                  data-edge-label={edge.id}
                  onPointerDown={e => e.stopPropagation()}
                  onClick={e => {
                    if (!canQuickEdit) return;
                    e.stopPropagation();
                    beginEdgeEdit(edge);
                  }}
                >
                  <span aria-label={canQuickEdit ? 'Edit connection label' : undefined}>{edge.label}</span>
                  {canQuickEdit && (
                    <button
                      type="button"
                      className="sb-edge-del"
                      {...deleteConnectionProps}
                      onPointerDown={e => e.stopPropagation()}
                      onClick={e => {
                        e.stopPropagation();
                        onDeleteConnection(edge.id);
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              ) : (
                <div
                  className="sb-edge-ghost-actions"
                  onPointerDown={e => e.stopPropagation()}
                  onClick={e => {
                    e.stopPropagation();
                    beginEdgeEdit(edge);
                  }}
                >
                  <button
                    type="button"
                    className="sb-edge-del"
                    {...deleteConnectionProps}
                    onPointerDown={e => e.stopPropagation()}
                    onClick={e => {
                      e.stopPropagation();
                      onDeleteConnection(edge.id);
                    }}
                  >
                    ×
                  </button>
                </div>
              )}
            </div>
          </foreignObject>
        )}
      </g>
    );
  };

  const renderedStrokes = useMemo(
    () =>
      (board.strokes ?? []).flatMap(raw => {
        let st = raw;
        if (draggingStrokeMove?.id === raw.id) {
          st = { ...raw, points: draggingStrokeMove.points };
        } else if (draggingStrokeBend?.id === raw.id && raw.points.length >= 2) {
          st = { ...raw, points: [raw.points[0], draggingStrokeBend.mid, raw.points[raw.points.length - 1]] };
        }
        const d = buildSketchPath(st);
        const mid = st.kind === 'arrow' ? getArrowMidpoint(st) : null;
        return d ? [{ raw, st, d, mid }] : [];
      }),
    [board.strokes, draggingStrokeMove, draggingStrokeBend],
  );

  const renderCamera = worldRef.current ? cameraRef.current : viewport;
  const gridPeriod = 18 * renderCamera.scale;
  const gridOffsetX = (((renderCamera.x % gridPeriod) + gridPeriod) % gridPeriod) - gridPeriod;
  const gridOffsetY = (((renderCamera.y % gridPeriod) + gridPeriod) % gridPeriod) - gridPeriod;
  const gridScaleFloor = Math.max(0.05, Math.min(MIN_SCALE, renderCamera.scale));
  const gridWidth = Math.ceil(stageSize.width / gridScaleFloor) + 36;
  const gridHeight = Math.ceil(stageSize.height / gridScaleFloor) + 36;

  const toolButtonProps = (ariaLabel: string, dataTip: string) =>
    buildTooltipProps(tooltipMode, { ariaLabel, dataTip, position: 'top' });

  const stage = (
    <div
      ref={containerRef}
      className={`sb-canvas-stage tool-${effectiveTool}`}
      data-canvas-bg="true"
      data-editable={editable ? 'true' : undefined}
      inert={overlayOpen || undefined}
      onPointerDown={handleStagePointerDown}
      onPointerMove={handleStagePointerMove}
      onPointerUp={handleStagePointerUp}
      onPointerCancel={handleStagePointerCancel}
      onLostPointerCapture={handleStagePointerCancel}
      onDragOver={e => {
        if (!editable || !onDropVaultFiles) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'link';
      }}
      onDrop={e => {
        if (!editable || !onDropVaultFiles) return;
        const rect = containerRef.current?.getBoundingClientRect();
        const cam = cameraRef.current;
        const worldPos = rect
          ? {
              x: Math.round((e.clientX - rect.left - cam.x) / cam.scale),
              y: Math.round((e.clientY - rect.top - cam.y) / cam.scale),
            }
          : { x: viewportCenterRef.current.x, y: viewportCenterRef.current.y };
        e.preventDefault();
        onDropVaultFiles(e.dataTransfer, worldPos);
      }}
    >
      <span id={edgesLabelId} className="sb-sr-only">Node connections</span>
      <span id={strokesLabelId} className="sb-sr-only">Redline markup strokes</span>
      <span id={toolbarLabelId} className="sb-sr-only">Canvas toolbar</span>
      <span id={inkGroupLabelId} className="sb-sr-only">Sketch ink color</span>

      {/* Dedicated GPU-composited dot-grid layer (modulo-wrapped, zero full-stage background repaints) */}
      <div
        ref={gridRef}
        className="sb-dot-grid"
        aria-hidden="true"
        data-canvas-bg="true"
        style={{
          width: gridWidth,
          height: gridHeight,
          transform: `translate3d(${gridOffsetX}px, ${gridOffsetY}px, 0) scale(${renderCamera.scale})`,
        }}
      />

      {effectiveTool === 'connect' && (
        <div className="sb-connect-banner" onPointerDown={e => e.stopPropagation()}>
          {connectFrom ? 'Click a target card to connect (Esc to cancel)' : 'Click a source card, then a target card'}
        </div>
      )}
      {effectiveTool === 'pen' && (
        <div className="sb-connect-banner is-red" onPointerDown={e => e.stopPropagation()}>
          Freehand sketch: draw anywhere on canvas (⌘Z undo, E erase, Esc exit)
        </div>
      )}
      {effectiveTool === 'erase' && (
        <div className="sb-connect-banner is-red" onPointerDown={e => e.stopPropagation()}>
          Stroke eraser: drag across sketches to erase (hold Alt to restore, Esc cancel)
        </div>
      )}

      <div
        ref={worldRef}
        className="sb-world"
        data-canvas-bg="true"
        onPointerDownCapture={e => {
          if (e.button !== 0 || e.isPrimary === false) return;
          if (!(e.target as Element | null)?.closest?.('.sb-node-pos, .sb-edges-svg, .sb-strokes-svg')) return;
          // Note inputs and link controls stop bubbling. Claim their pointer before they can edit or navigate.
          if (effectiveTool === 'lasso') return handleStagePointerDown(e);
          if (freeTextRef.current?.isEditing() || effectiveTool === 'text') {
            suppressClickRef.current = true;
            // A node drag would reset click suppression and could open a note on pointerup.
            e.stopPropagation();
          }
          freeTextRef.current?.clearSelection();
        }}
        onClickCapture={effectiveTool === 'lasso' ? e => {
          e.preventDefault();
          e.stopPropagation();
        } : undefined}
        style={{
          ['--canvas-scale' as string]: String(renderCamera.scale),
          transform: worldRef.current
            ? `translate3d(${renderCamera.x}px, ${renderCamera.y}px, 0) scale(${renderCamera.scale})`
            : `translate(${renderCamera.x}px, ${renderCamera.y}px) scale(${renderCamera.scale})`,
        }}
      >
        <svg className="sb-edges-svg" aria-labelledby={edgesLabelId}>
          {board.connections.map(renderEdge)}
        </svg>

        {board.items.map(item => item.y > openingBottom ? null : (
          <div
            key={`${board.id}:${item.id}`}
            {...nodeWrapperProps(item, 'source')}
          >
            {dropTargetId === item.id && (
              <span className="sb-drop-badge" aria-hidden="true">Drop to connect as child ↓</span>
            )}
            <SourceCard
              item={item}
              showCaption
              selected={selectedItemId === item.id}
              connectingFrom={connectFrom === item.id}
              onSetVerdict={canQuickEdit && onCycleVerdict ? next => onCycleVerdict(item.id, next) : undefined}
              onDelete={canQuickEdit ? () => onDeleteNode(item.id) : undefined}
              onPeelToInbox={
                canQuickEdit && !item.vaultLink
                  ? () => (onDemoteItem ? onDemoteItem(item.id) : onDeleteNode(item.id))
                  : undefined
              }
              onOpenVaultFile={onOpenVaultFile}
              vaultFileMissing={Boolean(item.vaultLink && vaultFileExists && !vaultFileExists(item.vaultLink.path))}
              onPointerDown={e => startNodeDrag(item, e)}
              onClick={e => {
                e.stopPropagation();
                if (suppressClickRef.current) {
                  suppressClickRef.current = false;
                  return;
                }
                if (effectiveTool !== 'select' || dragNodeRef.current?.moved) return;
                onSelectItem(item);
              }}
            />
            {renderPinnedHint(item)}
          </div>
        ))}

        {board.aiNotes.map(note => note.y > openingBottom ? null : (
          <div
            key={`${board.id}:${note.id}`}
            {...nodeWrapperProps(note, 'ai')}
          >
            {dropTargetId === note.id && (
              <span className="sb-drop-badge" aria-hidden="true">Drop to connect as child ↓</span>
            )}
            <AINoteView note={note} {...noteInteractions('ai', note)} />
            {renderPinnedHint(note)}
          </div>
        ))}

        {board.judgmentNotes.map(note => note.y > openingBottom ? null : (
          <div
            key={`${board.id}:${note.id}`}
            {...nodeWrapperProps(note, 'pink')}
          >
            {dropTargetId === note.id && (
              <span className="sb-drop-badge" aria-hidden="true">Drop to connect as child ↓</span>
            )}
            <JudgmentNoteView
              note={note}
              {...noteInteractions('judgment', note)}
              onChangeText={text => onUpdateJudgmentNote(note.id, text)}
            />
            {renderPinnedHint(note)}
          </div>
        ))}

        {/* Hand-drawn Excalidraw sketches & redline strokes overlay */}
        <svg className="sb-strokes-svg" aria-labelledby={strokesLabelId}>
          {renderedStrokes.map(({ raw, st, d, mid }) => {
            const isArrow = st.kind === 'arrow' && mid !== null;
            const isSelected = selectedStrokeId === st.id;
            const isEditing = editingStrokeId === st.id;
            const isBending = draggingStrokeBend?.id === st.id;
            const isMoving = draggingStrokeMove?.id === st.id;
            const bendY = isArrow && (st.label || isEditing) ? mid[1] - 32 : (mid?.[1] ?? 0);
            return (
              <g
                key={st.id}
                className={['sb-stroke-group', (isSelected || isBending) && 'is-selected', isMoving && 'is-dragging'].filter(Boolean).join(' ')}
              >
                {canQuickEdit && (
                  <path
                    d={d}
                    className={isMoving ? 'sb-stroke-hit is-dragging' : 'sb-stroke-hit'}
                    data-stroke-hit={st.id}
                    onPointerDown={e => startStrokeMoveDrag(raw, e)}
                    onDoubleClick={isArrow ? e => {
                      e.stopPropagation();
                      cancelStrokeEditRef.current = false;
                      setSelectedStrokeId(st.id);
                      setEditingStrokeId(st.id);
                      setStrokeLabelDraft(st.label ?? '');
                    } : undefined}
                  />
                )}
                <path
                  data-stroke-id={st.id}
                  data-stroke-kind={st.kind ?? 'freehand'}
                  className={pendingEraseIds.has(st.id) ? 'is-pending-erase' : undefined}
                  d={d}
                  fill="none"
                  stroke={st.color ?? '#b8255f'}
                  strokeWidth={st.width ?? 2.6}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {isArrow && canQuickEdit && onUpdateStroke && (isSelected || isBending) && (
                  <>
                    <circle
                      cx={st.points[0][0]}
                      cy={st.points[0][1]}
                      r={3.5}
                      className="sb-arrow-end-dot"
                      aria-hidden="true"
                    />
                    <circle
                      cx={st.points[st.points.length - 1][0]}
                      cy={st.points[st.points.length - 1][1]}
                      r={3.5}
                      className="sb-arrow-end-dot"
                      aria-hidden="true"
                    />
                    <circle
                      cx={mid[0]}
                      cy={bendY}
                      r={5.5}
                      className={`sb-arrow-bend-handle ${isBending ? 'is-dragging' : ''}`}
                      data-stroke-bend-handle={st.id}
                      onPointerDown={e => startStrokeBendDrag(raw, e)}
                      onDoubleClick={e => {
                        e.stopPropagation();
                        onUpdateStroke(st.id, { points: [st.points[0], st.points[st.points.length - 1]] });
                      }}
                    >
                      <title>Drag to bend arrow · Double-click to straighten</title>
                    </circle>
                  </>
                )}
                {isArrow && (st.label || isEditing) && (
                  <foreignObject x={mid[0] - 220} y={mid[1] - 28} width={440} height={56} className="sb-edge-fo">
                    <div className="sb-edge-label-wrap">
                      {isEditing && editable ? (
                        <input
                          type="text"
                          aria-label="Edit arrow label"
                          className="sb-edge-input sb-stroke-label-input"
                          value={strokeLabelDraft}
                          placeholder="Type label..."
                          autoFocus
                          onClick={e => e.stopPropagation()}
                          onPointerDown={e => e.stopPropagation()}
                          onChange={e => setStrokeLabelDraft(e.target.value)}
                          onBlur={() => {
                            if (cancelStrokeEditRef.current) {
                              cancelStrokeEditRef.current = false;
                              setEditingStrokeId(null);
                              return;
                            }
                            onUpdateStroke?.(st.id, { label: strokeLabelDraft.trim() });
                            setEditingStrokeId(null);
                          }}
                          onKeyDown={e => {
                            if (e.nativeEvent?.isComposing || e.keyCode === 229 || e.nativeEvent?.keyCode === 229) return;
                            if (e.key === 'Enter') {
                              cancelStrokeEditRef.current = false;
                              onUpdateStroke?.(st.id, { label: strokeLabelDraft.trim() });
                              setEditingStrokeId(null);
                            } else if (e.key === 'Escape') {
                              e.stopPropagation();
                              cancelStrokeEditRef.current = true;
                              setEditingStrokeId(null);
                            }
                          }}
                        />
                      ) : (
                        <div
                          className="sb-edge-pill sb-stroke-label-pill"
                          data-stroke-label={st.id}
                          style={{ color: st.color ?? '#26246e' }}
                          onPointerDown={e => e.stopPropagation()}
                          onClick={e => {
                            if (!canQuickEdit) return;
                            e.stopPropagation();
                            cancelStrokeEditRef.current = false;
                            setSelectedStrokeId(st.id);
                            setEditingStrokeId(st.id);
                            setStrokeLabelDraft(st.label ?? '');
                          }}
                        >
                          <span>{st.label}</span>
                        </div>
                      )}
                    </div>
                  </foreignObject>
                )}
              </g>
            );
          })}
          {liveStroke && liveStroke.points.length >= 2 && (() => {
            const d = buildSketchPath({
              id: 'live-sketch',
              kind: liveStroke.kind,
              seed: liveStroke.seed,
              points: liveStroke.points,
            });
            return d ? (
              <path
                className={liveStroke.kind !== 'freehand' ? 'is-live-shape' : undefined}
                d={d}
                fill="none"
                stroke={liveStroke.color}
                strokeWidth={liveStroke.kind === 'freehand' ? 2.6 : 2.4}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : null;
          })()}
        </svg>
        <CanvasTextLayer
          ref={freeTextRef}
          boardId={board.id}
          texts={board.texts ?? EMPTY_TEXTS}
          batchOffset={liveBatchDelta && { ids: liveBatchDelta.textIds, dx: liveBatchDelta.dx, dy: liveBatchDelta.dy }}
          lassoSelectedIds={lasso.selectedTextIds}
          editable={editable}
          effectiveTool={effectiveTool}
          overlayOpen={overlayOpen}
          getShellElement={() => containerRef.current?.closest<HTMLElement>('.sb-app-shell') ?? containerRef.current}
          clientToWorldExact={clientToWorldExact}
          getLiveText={getLiveText}
          onAddText={onAddFreeText}
          onUpdateText={onUpdateFreeText}
          onMoveText={onMoveFreeText}
          onResizeText={onResizeFreeText}
          onDeleteText={onDeleteFreeText}
          onStartCreate={() => setTool('select')}
          onSelectFreeText={() => {
            userTouchedCameraRef.current = true;
            cancelFocus();
            setSelectedEdgeId(null);
            setSelectedStrokeId(null);
            onSelectItem(null);
          }}
        />
        <LassoOverlayLayer
          interaction={lasso.interaction}
          selectionBounds={lasso.selectionBounds}
          onBeginDrag={e => {
            cancelFocus();
            lasso.beginDragSelection(e);
          }}
        />
      </div>

      {menuNote && noteCtxMenu && (
        <NoteContextMenu
          key={`${board.id}:${noteCtxMenu.noteKind}:${menuNote.id}`}
          note={menuNote}
          x={noteCtxMenu.x}
          y={noteCtxMenu.y}
          copiedNote={copiedNoteRef.current}
          onCopy={payload => { copiedNoteRef.current = payload; }}
          canPasteAI={Boolean(onAddAINote)}
          onPaste={(x, y, payload) => {
            if (payload.kind === 'ai') {
              const { kind, ...initial } = payload;
              onAddAINote?.(x, y, initial);
            } else {
              const { kind, ...initial } = payload;
              onAddJudgmentNote(x, y, initial);
            }
          }}
          onDelete={onDeleteNode}
          onClose={closeNoteCtxMenu}
        />
      )}

      {/* Separate Viewport-Space SVG for Excalidraw Tapered Eraser Trail */}
      {eraserTrailPath && (
        <svg className="sb-eraser-trail-svg" aria-hidden="true">
          <path d={eraserTrailPath} fill="rgba(42, 35, 28, 0.16)" />
        </svg>
      )}

      {/* Rock-Steady Centered Excalidraw Studio Bottom Toolbar */}
      <div
        className="sb-toolbar"
        role="toolbar"
        aria-labelledby={toolbarLabelId}
        onPointerDown={e => e.stopPropagation()}
      >
        <button
          type="button"
          className={`sb-tool-btn has-shortcut ${effectiveTool === 'select' ? 'is-active' : ''}`}
          {...toolButtonProps(
            editable ? 'Select and drag' : 'Select card',
            editable ? 'Select & drag [V]' : 'Select card [V]',
          )}
          aria-pressed={effectiveTool === 'select'}
          onClick={() => setTool('select')}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5.5 4.2L18.2 11.2L12.5 13L10.2 19L5.5 4.2Z" />
          </svg>
          <span className="sb-tool-key" aria-hidden="true">V</span>
        </button>

        <button
          type="button"
          className={`sb-tool-btn has-shortcut ${effectiveTool === 'pan' ? 'is-active' : ''}`}
          {...toolButtonProps('Pan canvas', 'Pan canvas [H / Space]')}
          aria-pressed={effectiveTool === 'pan'}
          onClick={() => setTool('pan')}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M18 11V6a1.5 1.5 0 0 0-3 0v4M15 10V4.5a1.5 1.5 0 0 0-3 0V10M12 10V5.5a1.5 1.5 0 0 0-3 0V12M9 12v-2a1.5 1.5 0 0 0-3 0v4.5A5.5 5.5 0 0 0 11.5 20h1A5.5 5.5 0 0 0 18 14.5V11" />
          </svg>
          <span className="sb-tool-key" aria-hidden="true">H</span>
        </button>

        <span className="sb-tool-divider" aria-hidden="true" />

        {editable && (
          <>
            <button
              type="button"
              className={`sb-tool-btn sb-tool-lasso has-shortcut ${effectiveTool === 'lasso' ? 'is-active' : ''}`}
              {...toolButtonProps('Lasso select', 'Lasso select [S]')}
              aria-pressed={effectiveTool === 'lasso'}
              onClick={() => toggleTool('lasso')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 15.8C.5 13.1 2 5.6 10.1 3.9C20.8 1.6 25 12.4 16.7 15.8Q13 17.3 9.4 16.5" strokeDasharray="3 2.5" />
                <path d="M9.5 16.6C8.3 13.5 4.8 15.1 6.5 17.4C8 19.2 10 17 9.1 15.9C13.2 17 14.6 23 19 19.7" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">S</span>
            </button>

            <button
              type="button"
              className={`sb-tool-btn pen-nib has-shortcut ${effectiveTool === 'pen' ? 'is-active' : ''}`}
              {...toolButtonProps('Redline pen', 'Freehand pen [P]')}
              aria-pressed={effectiveTool === 'pen'}
              onClick={() => toggleTool('pen')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M15.8 4.8l3.4 3.4L8.6 18.8 4.5 19.5l.7-4.1L15.8 4.8Z" />
                <path d="M4.5 19.5l2.8-.5-2.3-2.3-.5 2.8Z" fill={activeInk} stroke={activeInk} />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">P</span>
            </button>

            <button
              type="button"
              className={`sb-tool-btn has-shortcut ${effectiveTool === 'ellipse' ? 'is-active' : ''}`}
              {...toolButtonProps('Sketch circle', 'Sketch circle [O]')}
              aria-pressed={effectiveTool === 'ellipse'}
              onClick={() => toggleTool('ellipse')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12.4 4.6c4.6.2 7.5 3.4 7.3 7.4-.2 4.3-3.7 7.4-8.1 7.3-4.3-.1-7.4-3.3-7.2-7.5.2-4.1 3.7-7.4 8.5-7.1" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">O</span>
            </button>

            <button
              type="button"
              className={`sb-tool-btn has-shortcut ${effectiveTool === 'rect' ? 'is-active' : ''}`}
              {...toolButtonProps('Sketch box', 'Sketch box [R]')}
              aria-pressed={effectiveTool === 'rect'}
              onClick={() => toggleTool('rect')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5.2 6.1c4.5-.4 9.1-.3 13.7-.1.2 4.1.3 8.1.1 12.1-4.5.3-9.2.2-13.9 0-.2-4-.1-8 .1-12Z" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">R</span>
            </button>

            <button
              type="button"
              className={`sb-tool-btn has-shortcut ${effectiveTool === 'arrow' ? 'is-active' : ''}`}
              {...toolButtonProps('Sketch arrow', 'Sketch arrow [L]')}
              aria-pressed={effectiveTool === 'arrow'}
              onClick={() => toggleTool('arrow')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5.5 18.2c3.8-4.1 7.9-8 12.6-12.1" />
                <path d="M11.6 6.2l6.6-.2-.6 6.5" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">L</span>
            </button>

            <button
              type="button"
              className={`sb-tool-btn sb-tool-text has-shortcut ${effectiveTool === 'text' ? 'is-active' : ''}`}
              {...toolButtonProps('Text tool', 'Text [T]')}
              aria-pressed={effectiveTool === 'text'}
              onClick={() => toggleTool('text')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5.5 19L12 4.8L18.5 19" />
                <path d="M7.9 14.2h8.2" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">T</span>
            </button>

            <button
              type="button"
              className={`sb-tool-btn eraser-btn has-shortcut ${effectiveTool === 'erase' ? 'is-active' : ''}`}
              {...toolButtonProps('Eraser', 'Eraser [E]')}
              aria-pressed={effectiveTool === 'erase'}
              onClick={() => toggleTool('erase')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M15.2 5.4l4.4 4.4a1.6 1.6 0 0 1 0 2.3l-6.7 6.7a1.8 1.8 0 0 1-1.3.5H8.3a1.8 1.8 0 0 1-1.3-.5l-2.6-2.6a1.6 1.6 0 0 1 0-2.3l8.5-8.5a1.6 1.6 0 0 1 2.3 0Z" />
                <path d="M10.2 10.4l4.8 4.8" />
                <path d="M13 19.3h6.5" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">E</span>
            </button>

            <span className="sb-tool-divider" aria-hidden="true" />

            <div
              className={`sb-ink-group ${effectiveTool === 'pan' || effectiveTool === 'erase' || effectiveTool === 'text' ? 'is-dimmed' : ''}`}
              role="group"
              aria-labelledby={inkGroupLabelId}
            >
              {CURATED_SKETCH_INKS.map(ink => (
                <button
                  key={ink.id}
                  type="button"
                  className={`sb-ink-btn ${activeInk === ink.hex ? 'is-active' : ''}`}
                  data-ink={ink.id}
                  {...buildTooltipProps(tooltipMode, {
                    ariaLabel: tooltipMode === 'obsidian' && ink.label.endsWith(' Ink') ? ink.label : `${ink.label} ink`,
                    title: ink.label,
                    position: 'top',
                  })}
                  aria-pressed={activeInk === ink.hex}
                  onClick={() => setActiveInk(ink.hex)}
                >
                  <span
                    className="sb-ink-dot"
                    style={{ ['--swatch-color' as string]: ink.hex }}
                    aria-hidden="true"
                  />
                </button>
              ))}
            </div>

            <span className="sb-tool-divider" aria-hidden="true" />

            <button
              type="button"
              className="sb-tool-btn"
              {...toolButtonProps(undoLabel, `${undoLabel} [⌘Z]`)}
              disabled={!canUndoStroke && (board.strokes?.length ?? 0) === 0}
              onClick={() => onUndoStroke?.()}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 14L4 9l5-5" />
                <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
              </svg>
            </button>
          </>
        )}

        <button
          type="button"
          className="sb-tool-btn has-shortcut"
          {...toolButtonProps('Fit board or step through cards', 'Fit / Step focus [F]')}
          onClick={() => focusFrame(1)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="7.5" strokeDasharray="3.2 2.8" />
          </svg>
          <span className="sb-tool-key" aria-hidden="true">F</span>
        </button>

        {editable && (
          <>
            <button
              type="button"
              className="sb-tool-btn pink-accent has-shortcut"
              {...toolButtonProps('Add margin note', 'Add margin note [N]')}
              onClick={() =>
                onAddJudgmentNote(viewportCenterRef.current.x, viewportCenterRef.current.y)
              }
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 4.5h14v10.2L14.7 19.5H5V4.5Z" />
                <path d="M14.5 19.5v-5h5" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">N</span>
            </button>

            <button
              type="button"
              className={`sb-tool-btn has-shortcut ${effectiveTool === 'connect' ? 'is-active' : ''}`}
              {...toolButtonProps('Draw curved arrow', 'Connect cards [A]')}
              aria-pressed={effectiveTool === 'connect'}
              onClick={() => toggleTool('connect')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 18L18 6M10 6h8v8" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">A</span>
            </button>

            {onPickVaultFile && (
              <button
                type="button"
                className="sb-tool-btn sb-tool-vault-link"
                {...toolButtonProps('Link local Vault file', 'Link local Vault note (.md)')}
                onClick={onPickVaultFile}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M10 13a5 5 0 0 0 7.1.4l2.1-2.1a5 5 0 0 0-7.1-7.1L10.8 5.5" />
                  <path d="M14 11a5 5 0 0 0-7.1-.4L4.8 12.7a5 5 0 0 0 7.1 7.1l1.3-1.3" />
                </svg>
              </button>
            )}

            <button
              type="button"
              className={`sb-tool-btn sb-tool-inbox has-shortcut ${inboxOpen ? 'is-active' : ''}`}
              {...toolButtonProps(`Inbox (${inboxCount})`, `Inbox (${inboxCount}) [I]`)}
              aria-expanded={inboxOpen}
              onClick={onToggleInbox}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="4" y="5" width="16" height="14" rx="2.2" />
                <circle cx="9.2" cy="9.8" r="1.3" />
                <path d="M4.8 16.5l4.4-4.2 3.2 3.1 2.4-2.2 4.4 4.3" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">I</span>
              {inboxCount > 0 && <span className="sb-tool-badge">{inboxCount}</span>}
            </button>
          </>
        )}
      </div>

      {/* Minimal Bottom-Right Zoom Pill Only (Minimap removed) */}
      <div className="sb-hud-right" onPointerDown={e => e.stopPropagation()}>
        <div className="sb-zoom-pill">
          <button
            type="button"
            onClick={() => zoomBy(-0.1)}
            {...buildTooltipProps(tooltipMode, { ariaLabel: 'Zoom out', title: 'Zoom out', position: 'top' })}
          >
            −
          </button>
          <button
            ref={zoomTextRef}
            type="button"
            className="sb-zoom-val"
            {...buildTooltipProps(tooltipMode, {
              ariaLabel: 'Reset zoom to fit (⌘0)', title: 'Reset zoom to fit (⌘0)', position: 'top',
            })}
            onClick={fitBoard}
          >
            {`${Math.round(renderCamera.scale * 100)}%`}
          </button>
          <button
            type="button"
            onClick={() => zoomBy(0.1)}
            {...buildTooltipProps(tooltipMode, { ariaLabel: 'Zoom in', title: 'Zoom in', position: 'top' })}
          >
            +
          </button>
        </div>
      </div>
    </div>
  );

  return <TooltipHostProvider mode={tooltipMode}>{stage}</TooltipHostProvider>;
};
