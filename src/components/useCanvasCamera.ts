import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { ViewportCache } from '../core/boardSwitchCache';
import {
  BOARD_PAD_TOP,
  MAX_SCALE,
  MIN_FIT_SCALE,
  MIN_SCALE,
  boardContentHeight,
  getMeasuredHeight,
  type Viewport,
} from '../core/canvasSketchHelpers';
import { estimateFreeTextBounds } from '../core/freeText';
import type { BoardDocument, CanvasNode } from '../core/types';
import type { useCanvasHeightCache } from './useCanvasHeightCache';

interface CanvasCameraOptions {
  board: BoardDocument;
  allNodes: readonly CanvasNode[];
  allNodesRef: RefObject<readonly CanvasNode[]>;
  openingSize?: { width: number; height: number };
  inboxOpen: boolean;
  viewportCache: ViewportCache;
  containerRef: RefObject<HTMLDivElement | null>;
  worldRef: RefObject<HTMLDivElement | null>;
  gridRef: RefObject<HTMLDivElement | null>;
  zoomTextRef: RefObject<HTMLButtonElement | null>;
  viewportCenterRef: RefObject<{ x: number; y: number }>;
  lastBoardIdRef: RefObject<string | null>;
  userTouchedCameraRef: RefObject<boolean>;
  measurements: ReturnType<typeof useCanvasHeightCache>;
}

export function useCanvasCamera({
  board, allNodes, allNodesRef, openingSize, inboxOpen, viewportCache,
  containerRef, worldRef, gridRef, zoomTextRef, viewportCenterRef,
  lastBoardIdRef, userTouchedCameraRef, measurements,
}: CanvasCameraOptions) {
  const {
    nodeSignaturesRef, getValidCachedHeights, measuredState, setMeasuredState, readLiveHeights, measurementRevision,
  } = measurements;
  const [viewport, setViewport] = useState<Viewport>({ x: 40, y: 40, scale: 0.78 });
  const cameraRef = useRef<Viewport>({ x: 40, y: 40, scale: 0.78 });
  const cameraRafRef = useRef<number | null>(null);
  const focusRafRef = useRef<number | null>(null);
  const cameraSyncTimerRef = useRef<number | null>(null);
  const boardFitTimerRef = useRef<number | null>(null);
  const [stageSize, setStageSize] = useState(openingSize ?? { width: 1280, height: 800 });
  const stageSizeRef = useRef(stageSize);
  stageSizeRef.current = stageSize;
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

  const clientToWorldExact = useCallback((clientX: number, clientY: number): [number, number] => {
    const rect = containerRef.current?.getBoundingClientRect();
    const lx = clientX - (rect?.left ?? 0);
    const ly = clientY - (rect?.top ?? 0);
    const vp = cameraRef.current;
    return [(lx - vp.x) / vp.scale, (ly - vp.y) / vp.scale];
  }, []);

  const clientToWorld = (clientX: number, clientY: number): [number, number] => {
    const [wx, wy] = clientToWorldExact(clientX, clientY);
    return [Math.round(wx), Math.round(wy)];
  };

  const clientToLocal = (clientX: number, clientY: number): [number, number] => {
    const rect = containerRef.current?.getBoundingClientRect();
    return [clientX - (rect?.left ?? 0), clientY - (rect?.top ?? 0)];
  };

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

  return {
    viewport, cameraRef, stageSize, focusIndexRef,
    cancelBoardFitTimer, cancelFocus, commitCamera, fitBoard, zoomBy, focusNode, focusFrame,
    clientToWorldExact, clientToWorld, clientToLocal,
  };
}
