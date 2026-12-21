import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from 'react';
import { INITIAL_DECK_SWIPE_STATE, stepDeckSwipe } from '../core/deckSwipeGesture';

function canScrollHorizontally(event: WheelEvent, container: HTMLElement): boolean {
  const { deltaX } = event;
  if (!deltaX) return false;
  const start = event.target instanceof Element ? event.target : (event.target as Node | null)?.parentElement ?? null;
  for (let el = start; el; el = el.parentElement) {
    const range = el.scrollWidth - el.clientWidth;
    if (range > 1) {
      const { overflowX, direction } = getComputedStyle(el);
      const position = direction === 'rtl' ? range + el.scrollLeft : el.scrollLeft;
      if ((overflowX === 'auto' || overflowX === 'scroll') && (deltaX > 0 ? position < range - 1 : position > 1)) {
        return true;
      }
    }
    if (el === container) break;
  }
  return false;
}

export function useDeckSwipe(
  containerRef: RefObject<HTMLElement | null>,
  { active, onStep }: { active: boolean; onStep: (direction: -1 | 1) => void },
) {
  const gesture = useRef(INITIAL_DECK_SWIPE_STATE);
  const step = useEffectEvent(onStep);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!active || !container) return;
    const resetGesture = () => {
      gesture.current = INITIAL_DECK_SWIPE_STATE;
    };
    const onWheel = (event: WheelEvent) => {
      if (event.defaultPrevented || canScrollHorizontally(event, container)) return;
      const { state, direction, consume } = stepDeckSwipe(gesture.current, event);
      gesture.current = state;
      if (consume) event.preventDefault();
      if (direction !== 0) step(direction);
    };
    container.addEventListener('pointerdown', resetGesture, { capture: true, passive: true });
    container.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      container.removeEventListener('pointerdown', resetGesture, { capture: true });
      container.removeEventListener('wheel', onWheel);
      resetGesture();
    };
  }, [containerRef, active]);
}
