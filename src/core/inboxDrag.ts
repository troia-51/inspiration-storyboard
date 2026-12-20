import type { CanvasItem, InboxItem } from './types';

type Point = Pick<CanvasItem, 'x' | 'y'>;

export const INBOX_DRAG_THRESHOLD = 6;
export const INBOX_CARD_WIDTH = 380;

export function shouldStartInboxDrag(startX: number, startY: number, curX: number, curY: number): boolean {
  return Math.hypot(curX - startX, curY - startY) >= INBOX_DRAG_THRESHOLD;
}

export function isPointInsideRect(
  x: number, y: number, rect: { left: number; top: number; right: number; bottom: number } | null,
): boolean {
  return rect !== null && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

export function computeDropWorldPosition(worldCursor: Point, _sourceKind: InboxItem['sourceKind']): Point {
  // Every source has the same promoted width. Use the canvas's 220px fallback until content is measured.
  return {
    x: Math.round(worldCursor.x - INBOX_CARD_WIDTH / 2),
    y: Math.round(worldCursor.y - 220 / 2),
  };
}

export function computeSmartCenterPlacement(center: Point, existingItems: readonly Point[]): Point {
  // The canvas already reports the top-left origin for a centered card.
  let { x, y } = center;
  // At very large coordinates a pixel step can round back to the same double.
  // Choose the direction once so every step makes progress, including near MAX_VALUE.
  const dx = Math.abs(x) > Number.MAX_SAFE_INTEGER ? -Math.sign(x) * Math.max(28, Math.abs(x) * Number.EPSILON) : 28;
  const dy = Math.abs(y) > Number.MAX_SAFE_INTEGER ? -Math.sign(y) * Math.max(24, Math.abs(y) * Number.EPSILON) : 24;
  while (existingItems.some(item => Math.hypot(item.x - x, item.y - y) <= 24)) {
    x += dx;
    y += dy;
  }
  return { x, y };
}
