import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { resolveEagerProjectIndex } from '../../core/boardSwitchCache';
import type { ProjectGroup, ProjectKey } from '../../core/projects';

export function useProjectCarouselScroll(
  projects: readonly ProjectGroup[],
  activeProjectKey: ProjectKey,
  onSelectProject: (key: ProjectKey) => void,
) {
  const carouselRef = useRef<HTMLDivElement | null>(null);
  const pipElsRef = useRef<Map<number, HTMLSpanElement>>(new Map());
  const pipRafRef = useRef<number | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const programmaticScrollRef = useRef(false);
  const lastProgrammaticTimerRef = useRef<number | null>(null);
  const userScrollSelectRef = useRef<ProjectKey | null>(null);
  const pendingJumpIdxRef = useRef<number | null>(null);
  const mouseDragCleanupRef = useRef<(() => void) | null>(null);
  const onSelectProjectRef = useRef(onSelectProject);
  onSelectProjectRef.current = onSelectProject;

  const activeProjectIdx = useMemo(() => {
    const idx = projects.findIndex(p => p.key === activeProjectKey);
    return idx >= 0 ? idx : 0;
  }, [projects, activeProjectKey]);

  const activeProjectIdxRef = useRef(activeProjectIdx);
  activeProjectIdxRef.current = activeProjectIdx;
  const projectsRef = useRef(projects);
  projectsRef.current = projects;

  const updateContinuousPips = useCallback(() => {
    const el = carouselRef.current;
    const count = projectsRef.current.length;
    if (count === 0) return;
    const w = el?.clientWidth || 176;
    const pos = el
      ? Math.max(0, Math.min(count - 1, el.scrollLeft / w))
      : activeProjectIdxRef.current;
    pipElsRef.current.forEach((pipEl, idx) => {
      const dist = Math.min(1, Math.abs(pos - idx));
      const width = 6 + (1 - dist) * 14;
      pipEl.style.width = `${width.toFixed(1)}px`;
      pipEl.style.backgroundColor = dist < 0.5 ? '#26246e' : 'rgba(37, 29, 22, 0.22)';
    });
  }, []);

  const clearProgrammaticLock = useCallback(() => {
    if (lastProgrammaticTimerRef.current !== null) {
      window.clearTimeout(lastProgrammaticTimerRef.current);
      lastProgrammaticTimerRef.current = null;
    }
    programmaticScrollRef.current = false;
  }, []);

  const armProgrammaticLock = useCallback((ms: number) => {
    programmaticScrollRef.current = true;
    if (lastProgrammaticTimerRef.current !== null) {
      window.clearTimeout(lastProgrammaticTimerRef.current);
    }
    lastProgrammaticTimerRef.current = window.setTimeout(() => {
      lastProgrammaticTimerRef.current = null;
      programmaticScrollRef.current = false;
      pendingJumpIdxRef.current = null;
    }, ms);
  }, []);

  // Keep native scrollport aligned whenever activeProjectKey changes externally
  useLayoutEffect(() => {
    const el = carouselRef.current;
    if (!el) return;
    if (userScrollSelectRef.current === activeProjectKey) {
      userScrollSelectRef.current = null;
      updateContinuousPips();
      return;
    }
    if (pendingJumpIdxRef.current === activeProjectIdx) {
      updateContinuousPips();
      return;
    }
    const w = el.clientWidth || 176;
    const targetLeft = activeProjectIdx * w;
    if (Math.abs(el.scrollLeft - targetLeft) > 2) {
      pendingJumpIdxRef.current = activeProjectIdx;
      armProgrammaticLock(140);
      if (typeof el.scrollTo === 'function') {
        el.scrollTo({ left: targetLeft, behavior: 'auto' });
      } else {
        el.scrollLeft = targetLeft;
      }
    }
    updateContinuousPips();
  }, [activeProjectIdx, activeProjectKey, projects.length, updateContinuousPips, armProgrammaticLock]);

  const syncProjectFromScroll = useCallback((eager = false) => {
    const el = carouselRef.current;
    const list = projectsRef.current;
    if (!el || list.length <= 1) return;
    const w = el.clientWidth || 176;
    if (pendingJumpIdxRef.current !== null) {
      const targetLeft = pendingJumpIdxRef.current * w;
      if (Math.abs(el.scrollLeft - targetLeft) <= 2) {
        pendingJumpIdxRef.current = null;
        clearProgrammaticLock();
      }
      return;
    }
    if (programmaticScrollRef.current) return;
    const idx = eager
      ? resolveEagerProjectIndex(el.scrollLeft, w, list.length, activeProjectIdxRef.current, 0.08)
      : Math.max(0, Math.min(list.length - 1, Math.round(el.scrollLeft / w)));
    const next = list[idx];
    if (next && idx !== activeProjectIdxRef.current) {
      activeProjectIdxRef.current = idx;
      userScrollSelectRef.current = next.key;
      onSelectProjectRef.current(next.key);
    }
  }, [clearProgrammaticLock]);

  // Passive scroll listener (NEVER blocks compositor thread!) + eager hysteresis midpoint switch
  useEffect(() => {
    const el = carouselRef.current;
    if (!el) return;

    const onUserGesture = () => {
      pendingJumpIdxRef.current = null;
      clearProgrammaticLock();
    };

    const onScroll = () => {
      if (pipRafRef.current === null) {
        pipRafRef.current = window.requestAnimationFrame(() => {
          pipRafRef.current = null;
          updateContinuousPips();
          syncProjectFromScroll(true);
        });
      }
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
      }
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null;
        syncProjectFromScroll(false);
      }, 90);
    };

    const onScrollEnd = () => {
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
      if (pendingJumpIdxRef.current !== null) {
        const w = el.clientWidth || 176;
        if (Math.abs(el.scrollLeft - pendingJumpIdxRef.current * w) <= 2) {
          pendingJumpIdxRef.current = null;
          clearProgrammaticLock();
        }
        updateContinuousPips();
        return;
      }
      updateContinuousPips();
      syncProjectFromScroll(false);
    };

    el.addEventListener('wheel', onUserGesture, { passive: true });
    el.addEventListener('touchstart', onUserGesture, { passive: true });
    el.addEventListener('pointerdown', onUserGesture, { passive: true });
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('scrollend', onScrollEnd as EventListener, { passive: true });

    const ro = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          if (pendingJumpIdxRef.current !== null) return;
          const w = el.clientWidth || 176;
          const targetLeft = activeProjectIdxRef.current * w;
          if (Math.abs(el.scrollLeft - targetLeft) > 2) {
            armProgrammaticLock(120);
            el.scrollLeft = targetLeft;
          }
          updateContinuousPips();
        })
      : null;
    ro?.observe(el);

    return () => {
      el.removeEventListener('wheel', onUserGesture);
      el.removeEventListener('touchstart', onUserGesture);
      el.removeEventListener('pointerdown', onUserGesture);
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('scrollend', onScrollEnd as EventListener);
      ro?.disconnect();
      mouseDragCleanupRef.current?.();
      if (pipRafRef.current !== null) {
        window.cancelAnimationFrame(pipRafRef.current);
        pipRafRef.current = null;
      }
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
      clearProgrammaticLock();
    };
  }, [syncProjectFromScroll, updateContinuousPips, clearProgrammaticLock, armProgrammaticLock]);

  // Mouse click-and-drag paging fallback on empty area of the carousel
  const handleCarouselPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (projects.length <= 1) return;
    if (e.button !== 0 || e.pointerType !== 'mouse') return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, textarea, .sb-hose-ctx-menu')) return;
    const el = carouselRef.current;
    if (!el) return;

    mouseDragCleanupRef.current?.();
    const startX = e.clientX;
    const startScroll = el.scrollLeft;
    let dragging = false;

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onCancel);
      el.classList.remove('is-mouse-dragging');
      if (mouseDragCleanupRef.current === cleanup) {
        mouseDragCleanupRef.current = null;
      }
    };
    const onMove = (me: PointerEvent) => {
      const dx = me.clientX - startX;
      if (!dragging && Math.abs(dx) > 5) {
        dragging = true;
        el.classList.add('is-mouse-dragging');
      }
      if (dragging) {
        el.scrollLeft = startScroll - dx;
      }
    };
    const onCancel = () => {
      cleanup();
    };
    const onUp = () => {
      const wasDragging = dragging;
      cleanup();
      if (wasDragging) {
        const w = el.clientWidth || 176;
        const targetIdx = Math.max(0, Math.min(projectsRef.current.length - 1, Math.round(el.scrollLeft / w)));
        pendingJumpIdxRef.current = targetIdx;
        armProgrammaticLock(350);
        if (typeof el.scrollTo === 'function') {
          el.scrollTo({ left: targetIdx * w, behavior: 'smooth' });
        } else {
          el.scrollLeft = targetIdx * w;
        }
        const targetProj = projectsRef.current[targetIdx];
        if (targetProj) onSelectProjectRef.current(targetProj.key);
      }
    };
    mouseDragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onCancel);
  };

  const jumpToProject = (idx: number) => {
    const target = projects[idx];
    if (!target) return;
    // Cancel any queued mid-swipe callbacks so an in-flight swipe cannot override this click
    if (pipRafRef.current !== null) {
      window.cancelAnimationFrame(pipRafRef.current);
      pipRafRef.current = null;
    }
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    pendingJumpIdxRef.current = idx;
    activeProjectIdxRef.current = idx;
    armProgrammaticLock(350);
    const el = carouselRef.current;
    if (el) {
      const w = el.clientWidth || 176;
      if (typeof el.scrollTo === 'function') {
        el.scrollTo({ left: idx * w, behavior: 'smooth' });
      } else {
        el.scrollLeft = idx * w;
      }
    }
    onSelectProjectRef.current(target.key);
  };

  const registerPip = (idx: number, node: HTMLSpanElement | null) => {
    if (node) pipElsRef.current.set(idx, node);
    else pipElsRef.current.delete(idx);
  };

  return { carouselRef, registerPip, handleCarouselPointerDown, jumpToProject };
}
