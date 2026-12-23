import { useEffect, useEffectEvent, useLayoutEffect, useRef, type RefObject } from 'react';
import type { WorkspaceAdapter } from '../api/storageAdapter';
import { applyRecapturedItem, shouldSilentRefreshItem } from '../core/store';
import type { CanvasItem } from '../core/types';
import type { useBoardPersistence } from './useBoardPersistence';

export const DEFAULT_SILENT_REFRESH_COOLDOWN_MS = 5 * 60 * 1000;

interface SilentCardRefreshOptions {
  editable: boolean;
  adapter: WorkspaceAdapter;
  adapterRef: RefObject<WorkspaceAdapter>;
  targetBoardId: string | null;
  targetItem: CanvasItem | null;
  mutateBoardById: ReturnType<typeof useBoardPersistence>['mutateBoardById'];
  cooldownMs?: number;
  now?: () => number;
}

export function useSilentCardRefresh({
  editable, adapter, adapterRef, targetBoardId, targetItem, mutateBoardById,
  cooldownMs = DEFAULT_SILENT_REFRESH_COOLDOWN_MS, now = () => Date.now(),
}: SilentCardRefreshOptions) {
  const mountedRef = useRef(false);
  const previousAdapterRef = useRef(adapter);
  const inFlightRef = useRef(new Set<string>());
  const lastAttemptRef = useRef(new Map<string, number>());

  useLayoutEffect(() => {
    mountedRef.current = true;
    // StrictMode replays effects with the same adapter. Keep those requests in flight.
    if (previousAdapterRef.current !== adapter) {
      previousAdapterRef.current = adapter;
      inFlightRef.current = new Set();
      lastAttemptRef.current = new Map();
    }
    return () => { mountedRef.current = false; };
  }, [adapter]);

  const refreshOnOpen = useEffectEvent(async () => {
    const requestAdapter = adapter;
    if (!editable || !targetBoardId || !targetItem?.url || typeof requestAdapter.refetchUrl !== 'function' ||
      !shouldSilentRefreshItem(targetItem)) return;

    const lockedBoardId = targetBoardId;
    const lockedItemId = targetItem.id;
    const lockedUrl = targetItem.url;
    const key = lockedBoardId + '\0' + lockedItemId + '\0' + lockedUrl;
    const inFlight = inFlightRef.current;
    const lastAttempt = lastAttemptRef.current.get(key);
    if (inFlight.has(key) || (lastAttempt !== undefined && now() - lastAttempt < cooldownMs)) return;

    inFlight.add(key);
    try {
      const captured = await requestAdapter.refetchUrl(lockedUrl);
      if (!mountedRef.current || adapterRef.current !== requestAdapter || inFlightRef.current !== inFlight) return;
      mutateBoardById(lockedBoardId, board => {
        const live = board.items.find(entry => entry.id === lockedItemId);
        if (!live || live.vaultLink || live.url !== lockedUrl) return board;
        return applyRecapturedItem(board, lockedItemId, captured);
      }, false, undefined, true);
    } catch {
      // A failed background capture leaves the card untouched.
    } finally {
      if (adapterRef.current === requestAdapter && inFlightRef.current === inFlight) {
        inFlight.delete(key);
        lastAttemptRef.current.set(key, now());
      }
    }
  });

  // Only opening a card starts a request. Closing it leaves pending work intact.
  useEffect(() => {
    void refreshOnOpen();
  }, [adapter, editable, targetBoardId, targetItem?.id]);
}
