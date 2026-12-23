import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type RefObject } from 'react';
import {
  afterPaint,
  createFrameCoalescer,
  shouldCommitHeightPatch,
  type NodeHeights,
} from '../core/boardSwitchCache';
import { BOARD_PAD_TOP, MIN_SCALE, computeNodeSignatures } from '../core/canvasSketchHelpers';
import type { BoardLayoutCache } from '../core/storyboardBoardCache';
import type { BoardDocument, CanvasNode } from '../core/types';

interface CanvasHeightCacheOptions {
  board: BoardDocument;
  cache: BoardLayoutCache;
  openingSize?: { width: number; height: number };
  overlayOpen: boolean;
  allNodes: readonly CanvasNode[];
  allNodesRef: RefObject<readonly CanvasNode[]>;
  containerRef: RefObject<HTMLDivElement | null>;
  activeBoardIdRef: RefObject<string>;
  lastBoardIdRef: RefObject<string | null>;
  userTouchedCameraRef: RefObject<boolean>;
}

export function useCanvasHeightCache({
  board, cache, openingSize, overlayOpen, allNodes, allNodesRef,
  containerRef, activeBoardIdRef, lastBoardIdRef, userTouchedCameraRef,
}: CanvasHeightCacheOptions) {
  const { heights: heightCache, heightSignatures, viewports: viewportCache } = cache;
  const [measurementRevision, resetMeasurements] = useReducer((n: number) => n + 1, 0);

  const nodeSignatures = useMemo(
    () => computeNodeSignatures(board),
    [board.items, board.aiNotes, board.judgmentNotes],
  );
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

  const evictBoardCache = useCallback((targetBoardId: string) => {
    cache.evict(targetBoardId);
    if (activeBoardIdRef.current === targetBoardId) resetMeasurements();
    setMeasuredState(prev =>
      prev.boardId === targetBoardId ? { boardId: targetBoardId, heights: Object.create(null) } : prev,
    );
  }, [cache]);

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

  return {
    measuredHeights, openingBottom, nodeIdKey, evictBoardCache,
    nodeSignaturesRef, getValidCachedHeights, measuredState, setMeasuredState, readLiveHeights, measurementRevision,
  };
}
