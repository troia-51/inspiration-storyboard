import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { TooltipHostProvider, useTooltipHostMode, type TooltipHostMode } from '../api/TooltipHostContext';
import {
  EMPTY_TEXTS,
  MIN_SCALE,
  applyBatchDeltaToNodeBoxes,
  applyDragPreviewToNodeBoxes,
  buildBaseNodeBoxes,
  type CardNode,
} from '../core/canvasSketchHelpers';
import type { LassoSelectionTarget } from '../core/lassoSelection';
import type {
  BoardDocument,
  CanvasItem,
  Connection,
  RedlineStroke,
  SiteConfig,
  SketchKind,
  Verdict,
} from '../core/types';
import { BoardLayoutCache } from '../core/storyboardBoardCache';
import type { EdgeNodeBox } from '../core/edgeRouting';
import type { NoteTarget, ToolMode } from '../core/workspaceOverlay';
import { CanvasTextLayer, type CanvasTextLayerProps } from './CanvasTextLayer';
import { CanvasEdgesLayer } from './canvas/CanvasEdgesLayer';
import { CanvasNodesLayer } from './canvas/CanvasNodesLayer';
import { CanvasStrokesLayer } from './canvas/CanvasStrokesLayer';
import { CanvasToolbar } from './canvas/CanvasToolbar';
import { useEdgeInteractions } from './canvas/useEdgeInteractions';
import { useNodeDragController } from './canvas/useNodeDragController';
import { useStageInteractions, useStageTools } from './canvas/useStageInteractions';
import { useStrokeInteractions } from './canvas/useStrokeInteractions';
import { useCanvasHeightCache } from './useCanvasHeightCache';
import { useCanvasCamera } from './useCanvasCamera';
import { useEraserController } from './useEraserController';
import type { FreeTextControllerHandle } from './useFreeTextController';
import { useLassoController } from './useLassoController';
import { LassoOverlayLayer } from './LassoOverlayLayer';
import { NoteContextMenu, type CopiedAINote, type CopiedJudgmentNote, type CopiedNote } from './NoteContextMenu';

// Bind events to the last committed controller without changing memoized layer props.
function useCanvasHandler<Args extends unknown[], Result>(handler: (...args: Args) => Result) {
  const latest = useRef(handler);
  useLayoutEffect(() => { latest.current = handler; }, [handler]);
  return useCallback((...args: Args) => latest.current(...args), []);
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
  onAddConnection: (fromId: string, toId: string, label?: string, style?: Connection['style']) => void;
  onUpdateConnectionLabel: (connId: string, label: string, boardId?: string) => void;
  onUpdateConnectionStyle?: (connId: string, style: 'curved' | 'dashed', boardId?: string) => void;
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
  onUpdateConnectionStyle,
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
  const {
    activeTool, effectiveTool, connectFrom, setTool, toggleTool, setConnectFrom, releaseStageCapture,
  } = useStageTools({
    containerRef, overlayOpen, controlledTool, controlledConnectFrom, onSetTool, onToggleTool, onSetConnectFrom,
  });
  const userTouchedCameraRef = useRef(false);
  const activeBoardIdRef = useRef(board.id);
  activeBoardIdRef.current = board.id;
  const lastBoardIdRef = useRef<string | null>(null);
  const [localLayoutCache] = useState(() => new BoardLayoutCache());
  const cache = layoutCache ?? localLayoutCache;

  const canQuickEdit = editable && effectiveTool === 'select';
  const menuNote = noteCtxMenu?.boardId === board.id && canQuickEdit && !overlayOpen
    ? (noteCtxMenu.noteKind === 'ai' ? board.aiNotes : board.judgmentNotes)
      .find(note => note.id === noteCtxMenu.noteId)
    : null;
  useLayoutEffect(() => {
    if (noteCtxMenu && !menuNote) closeNoteCtxMenu();
  }, [noteCtxMenu, menuNote, closeNoteCtxMenu]);

  const allNodes: CardNode[] = useMemo(
    () => [...board.items, ...board.aiNotes, ...board.judgmentNotes],
    [board.items, board.aiNotes, board.judgmentNotes],
  );
  const allNodesRef = useRef(allNodes);
  allNodesRef.current = allNodes;

  // Register cache eviction before the camera's board-switch layout effect reads the viewport.
  const measurements = useCanvasHeightCache({
    board, cache, openingSize, overlayOpen, allNodes, allNodesRef,
    containerRef, activeBoardIdRef, lastBoardIdRef, userTouchedCameraRef,
  });
  const { measuredHeights, openingBottom, nodeIdKey, evictBoardCache } = measurements;
  const camera = useCanvasCamera({
    board, allNodes, allNodesRef, openingSize, inboxOpen, viewportCache: cache.viewports,
    containerRef, worldRef, gridRef, zoomTextRef, viewportCenterRef,
    lastBoardIdRef, userTouchedCameraRef, measurements,
  });
  const {
    viewport, cameraRef, stageSize, focusIndexRef,
    cancelBoardFitTimer, cancelFocus, fitBoard, zoomBy, focusNode, focusFrame,
    clientToWorldExact, clientToWorld, clientToLocal,
  } = camera;

  const cancelEraserDragRef = useRef<() => boolean>(() => false);
  const abortActiveGesturesRef = useRef<() => void>(() => {});

  const { nodeBoxes: baseNodeBoxes, paintOrder } = useMemo(
    () => buildBaseNodeBoxes(board, measuredHeights),
    [board.items, board.aiNotes, board.judgmentNotes, measuredHeights],
  );

  const lasso = useLassoController({
    board, nodeBoxes: baseNodeBoxes, worldRef, editable, effectiveTool, overlayOpen, clientToWorldExact, onTranslateSelection,
  });
  const { clearSelection: cancelLassoSelection, liveBatchDelta } = lasso;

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

  const eraser = useEraserController({
    board, effectiveTool, cameraRef, clientToWorldExact, clientToLocal, releaseStageCapture, onDeleteStrokes,
  });
  const { pendingEraseIds, eraserTrailPath, cancelEraserDrag } = eraser;

  const nodeDrag = useNodeDragController({
    boardId: board.id, activeBoardIdRef, allNodes, allNodesRef, nodeBoxes: baseNodeBoxes, paintOrder, containerRef,
    editable, canQuickEdit, overlayOpen, effectiveTool, connectFrom, setConnectFrom, setTool,
    canOpenNote: Boolean(onOpenNote), userTouchedCameraRef, focusIndexRef, cancelFocus,
    cancelBoardFitTimer, clientToWorldExact, onMoveNode, onClearDragPreview, onReparentNode,
    onAddConnection, onCompleteConnection,
    clearEdgeAndStrokeSelection: () => {
      setSelectedStrokeId(null);
      setSelectedEdgeId(null);
    },
  });
  const {
    cancelActiveNodeDrag, dragNodeRef, dragPreview, dropTargetId, pinnedHintNodeId,
  } = nodeDrag;

  // Hit testing uses board space. Wrappers and routes share one projected frame.
  const nodeBoxes = useMemo(
    () => applyDragPreviewToNodeBoxes(applyBatchDeltaToNodeBoxes(baseNodeBoxes, liveBatchDelta), board.id, dragPreview),
    [baseNodeBoxes, liveBatchDelta, board.id, dragPreview],
  );
  const draggingNodeId = dragPreview?.boardId === board.id ? dragPreview.nodeId : null;

  const edges = useEdgeInteractions({
    board, activeBoardIdRef, activeTool, canQuickEdit, overlayOpen, nodeBoxes, nodeIdKey, paintOrder,
    clientToWorldExact, onUpdateConnectionLabel, onUpdateConnectionBend,
    clearStrokeSelection: () => setSelectedStrokeId(null),
  });
  const {
    routes, sparseRoutes, selectedEdgeId, setSelectedEdgeId, selectEdge, draggingEdgeBend,
    edgeEdit, setEdgeEdit, beginEdgeEdit, finishEdgeEdit, cancelEdgeEdit, startEdgeBendDrag,
  } = edges;

  const strokes = useStrokeInteractions({
    board, activeBoardIdRef, activeTool, effectiveTool, canQuickEdit, overlayOpen, containerRef,
    clientToWorld, clientToWorldExact, releaseStageCapture, setTool, onAddStroke, onUpdateStroke,
    clearEdgeSelection: () => setSelectedEdgeId(null),
    clearTextSelection: () => freeTextRef.current?.clearSelection(),
  });
  const {
    activeInk, setActiveInk, liveStroke, selectedStrokeId, setSelectedStrokeId,
    editingStrokeId, strokeLabelDraft, setStrokeLabelDraft,
    beginStrokeLabelEdit, commitStrokeLabelEdit, cancelStrokeLabelEdit,
    draggingStrokeMove, draggingStrokeBend, draggingStrokeResize, renderedStrokes,
    startStrokeMoveDrag, startStrokeBendDrag, startStrokeResizeDrag,
  } = strokes;

  const {
    handleStagePointerDown, handleStagePointerMove, handleStagePointerUp, handleStagePointerCancel,
    handleWorldPointerDownCapture, consumeSuppressedClick, abortStageGestures,
  } = useStageInteractions({
    board, editable, canQuickEdit, effectiveTool, overlayOpen, containerRef, freeTextRef, userTouchedCameraRef,
    camera, lasso, eraser, edges, strokes, nodeDrag, releaseStageCapture, setConnectFrom,
    onSelectItem, onDeleteConnection, onDeleteStrokes,
  });

  cancelEraserDragRef.current = cancelEraserDrag;
  abortActiveGesturesRef.current = abortStageGestures;

  const startNodeDrag = useCanvasHandler(nodeDrag.startNodeDrag);
  const consumeClick = useCanvasHandler(consumeSuppressedClick);
  const isNodeDragging = useCallback(() => Boolean(dragNodeRef.current), [dragNodeRef]);
  const didDragNodeMove = useCallback(() => Boolean(dragNodeRef.current?.moved), [dragNodeRef]);
  const focusNextFrame = useCallback(() => focusFrame(1), [focusFrame]);
  const addNoteAtCenter = useCallback(() => {
    onAddJudgmentNote(viewportCenterRef.current.x, viewportCenterRef.current.y);
  }, [onAddJudgmentNote, viewportCenterRef]);
  const handleOpenNoteContextMenu = useCanvasHandler((noteKind: NoteTarget['noteKind'], noteId: string, e: React.MouseEvent) => {
    if (freeTextRef.current?.isComposing?.()) return;
    e.preventDefault();
    e.stopPropagation();
    cancelActiveNodeDrag();
    freeTextRef.current?.clearSelection();
    const [x, y] = clientToLocal(e.clientX, e.clientY);
    setNoteCtxMenu({ boardId: board.id, noteKind, noteId, x, y });
  });

  const renderCamera = worldRef.current ? cameraRef.current : viewport;
  const gridPeriod = 18 * renderCamera.scale;
  const gridOffsetX = (((renderCamera.x % gridPeriod) + gridPeriod) % gridPeriod) - gridPeriod;
  const gridOffsetY = (((renderCamera.y % gridPeriod) + gridPeriod) % gridPeriod) - gridPeriod;
  const gridScaleFloor = Math.max(0.05, Math.min(MIN_SCALE, renderCamera.scale));
  const gridWidth = Math.ceil(stageSize.width / gridScaleFloor) + 36;
  const gridHeight = Math.ceil(stageSize.height / gridScaleFloor) + 36;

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

      <div
        ref={worldRef}
        className="sb-world"
        data-canvas-bg="true"
        onPointerDownCapture={handleWorldPointerDownCapture}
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
        <CanvasEdgesLayer
          boardId={board.id}
          connections={board.connections}
          routes={routes}
          sparseRoutes={sparseRoutes}
          edgesLabelId={edgesLabelId}
          tooltipMode={tooltipMode}
          editable={editable}
          canQuickEdit={canQuickEdit}
          openingBottom={openingBottom}
          selectedEdgeId={selectedEdgeId}
          draggingEdgeBend={draggingEdgeBend}
          edgeEdit={edgeEdit}
          onSelectEdge={selectEdge}
          onBeginEdgeEdit={beginEdgeEdit}
          onChangeEdgeDraft={setEdgeEdit}
          onFinishEdgeEdit={finishEdgeEdit}
          onCancelEdgeEdit={cancelEdgeEdit}
          onStartEdgeBendDrag={startEdgeBendDrag}
          onUpdateConnectionStyle={onUpdateConnectionStyle}
          onUpdateConnectionBend={onUpdateConnectionBend}
          onDeleteConnection={onDeleteConnection}
        />

        <CanvasNodesLayer
          board={board}
          nodeBoxes={nodeBoxes}
          openingBottom={openingBottom}
          editable={editable}
          canQuickEdit={canQuickEdit}
          overlayOpen={overlayOpen}
          effectiveTool={effectiveTool}
          selectedItemId={selectedItemId}
          connectFrom={connectFrom}
          draggingNodeId={draggingNodeId}
          dropTargetId={draggingNodeId ? dropTargetId : null}
          pinnedHintNodeId={pinnedHintNodeId}
          selectedNodeIds={lasso.selectedNodeIds}
          hasNoteContextMenu={Boolean(noteCtxMenu)}
          isNodeDragging={isNodeDragging}
          didDragNodeMove={didDragNodeMove}
          consumeSuppressedClick={consumeClick}
          onStartNodeDrag={startNodeDrag}
          onOpenNoteContextMenu={handleOpenNoteContextMenu}
          onSelectItem={onSelectItem}
          onOpenNote={onOpenNote}
          onCycleVerdict={onCycleVerdict}
          onDeleteNode={onDeleteNode}
          onDemoteItem={onDemoteItem}
          onUpdateJudgmentNote={onUpdateJudgmentNote}
          onOpenVaultFile={onOpenVaultFile}
          vaultFileExists={vaultFileExists}
        />

        <CanvasStrokesLayer
          strokesLabelId={strokesLabelId}
          renderedStrokes={renderedStrokes}
          liveStroke={liveStroke}
          pendingEraseIds={pendingEraseIds}
          editable={editable}
          canQuickEdit={canQuickEdit}
          overlayOpen={overlayOpen}
          cameraScale={renderCamera.scale}
          selectedStrokeId={selectedStrokeId}
          editingStrokeId={editingStrokeId}
          strokeLabelDraft={strokeLabelDraft}
          draggingStrokeMove={draggingStrokeMove}
          draggingStrokeBend={draggingStrokeBend}
          draggingStrokeResize={draggingStrokeResize}
          onChangeStrokeLabelDraft={setStrokeLabelDraft}
          onBeginStrokeLabelEdit={beginStrokeLabelEdit}
          onCommitStrokeLabelEdit={commitStrokeLabelEdit}
          onCancelStrokeLabelEdit={cancelStrokeLabelEdit}
          onStartStrokeMoveDrag={startStrokeMoveDrag}
          onStartStrokeBendDrag={startStrokeBendDrag}
          onStartStrokeResizeDrag={startStrokeResizeDrag}
          onUpdateStroke={onUpdateStroke}
        />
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

      <CanvasToolbar
        toolbarLabelId={toolbarLabelId}
        inkGroupLabelId={inkGroupLabelId}
        tooltipMode={tooltipMode}
        editable={editable}
        effectiveTool={effectiveTool}
        connectFrom={connectFrom}
        activeInk={activeInk}
        undoLabel={undoLabel}
        undoDisabled={!canUndoStroke && (board.strokes?.length ?? 0) === 0}
        inboxCount={inboxCount}
        inboxOpen={inboxOpen}
        cameraScale={renderCamera.scale}
        zoomTextRef={zoomTextRef}
        onSetTool={setTool}
        onToggleTool={toggleTool}
        onSetActiveInk={setActiveInk}
        onUndoStroke={onUndoStroke}
        onFocusFrame={focusNextFrame}
        onAddJudgmentNote={addNoteAtCenter}
        onPickVaultFile={onPickVaultFile}
        onToggleInbox={onToggleInbox}
        onZoomBy={zoomBy}
        onFitBoard={fitBoard}
      />
    </div>
  );

  return <TooltipHostProvider mode={tooltipMode}>{stage}</TooltipHostProvider>;
};
