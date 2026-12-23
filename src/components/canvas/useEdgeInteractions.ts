import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  computeRoutedEdges,
  getConnectionStraightMidpoint,
  updateRoutedEdgesForMovedNodes,
  type EdgeNodeBox,
  type RoutedEdge,
} from '../../core/edgeRouting';
import type { BoardDocument, Connection } from '../../core/types';
import type { ToolMode } from '../../core/workspaceOverlay';
import { usePointerDragSession } from './usePointerDragSession';

interface EdgeInteractionOptions {
  board: BoardDocument;
  activeBoardIdRef: RefObject<string>;
  activeTool: ToolMode;
  canQuickEdit: boolean;
  overlayOpen: boolean;
  nodeBoxes: Record<string, EdgeNodeBox>;
  nodeIdKey: string;
  paintOrder: readonly string[];
  clientToWorldExact: (clientX: number, clientY: number) => [number, number];
  clearStrokeSelection: () => void;
  onUpdateConnectionLabel: (connId: string, label: string, boardId?: string) => void;
  onUpdateConnectionBend?: (connId: string, bend?: [number, number], boardId?: string) => void;
}

export function useEdgeInteractions({
  board, activeBoardIdRef, activeTool, canQuickEdit, overlayOpen, nodeBoxes, nodeIdKey, paintOrder,
  clientToWorldExact, clearStrokeSelection, onUpdateConnectionLabel, onUpdateConnectionBend,
}: EdgeInteractionOptions) {
  const [edgeEdit, setEdgeEdit] = useState<{ boardId: string; edgeId: string; draft: string } | null>(null);
  const cancelEdgeEditRef = useRef(false);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [draggingEdgeBend, setDraggingEdgeBend] = useState<{ id: string; bend: [number, number] } | null>(null);
  const { start: startEdgeDrag, abort: abortEdgeDrag, isActive: isDraggingEdge } = usePointerDragSession();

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
    setDraggingEdgeBend(null);
  }, [board.id]);

  useEffect(() => {
    if (activeTool === 'select') return;
    setSelectedEdgeId(null);
    setEdgeEdit(null);
  }, [activeTool]);

  useEffect(() => {
    if (selectedEdgeId && !board.connections.some(c => c.id === selectedEdgeId)) setSelectedEdgeId(null);
  }, [board.connections, selectedEdgeId]);

  const selectEdge = (edgeId: string) => {
    setSelectedEdgeId(edgeId);
    clearStrokeSelection();
  };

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

  const cancelEdgeEdit = () => {
    cancelEdgeEditRef.current = true;
    setEdgeEdit(null);
  };

  const startEdgeBendDrag = (edge: Connection, e: React.PointerEvent<SVGElement>) => {
    if (!canQuickEdit || !onUpdateConnectionBend || overlayOpen || e.button !== 0 || e.isPrimary === false) return;
    if (isDraggingEdge()) return;
    const fromBox = nodeBoxes[edge.fromId];
    const toBox = nodeBoxes[edge.toId];
    if (!fromBox || !toBox) return;
    e.stopPropagation();
    e.preventDefault();
    selectEdge(edge.id);
    const [smx, smy] = getConnectionStraightMidpoint(fromBox, toBox);
    const { clientX: originX, clientY: originY } = e;
    const dragBoardId = board.id;
    let latestBend: [number, number] | undefined;
    startEdgeDrag(e, {
      onMove(ev) {
        if (dragBoardId !== activeBoardIdRef.current) return abortEdgeDrag();
        if (!latestBend && Math.hypot(ev.clientX - originX, ev.clientY - originY) < 3) return;
        const [wx, wy] = clientToWorldExact(ev.clientX, ev.clientY);
        latestBend = [Math.round((wx - smx) * 10) / 10, Math.round((wy - smy) * 10) / 10];
        setDraggingEdgeBend({ id: edge.id, bend: latestBend });
      },
      onEnd(release) {
        setDraggingEdgeBend(null);
        if (release && latestBend && dragBoardId === activeBoardIdRef.current) {
          onUpdateConnectionBend(edge.id, latestBend, dragBoardId);
        }
      },
    });
  };

  return {
    routes, sparseRoutes, selectedEdgeId, setSelectedEdgeId, selectEdge, draggingEdgeBend,
    edgeEdit, setEdgeEdit, beginEdgeEdit, finishEdgeEdit, cancelEdgeEdit,
    startEdgeBendDrag, abortEdgeDrag, isDraggingEdge,
  };
}
