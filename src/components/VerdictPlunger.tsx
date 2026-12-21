import React, { useEffect, useRef, useState } from 'react';
import { buildTooltipProps, useTooltipHostMode } from '../api/TooltipHostContext';
import type { Verdict } from '../core/types';

interface VerdictPlungerProps {
  itemId: string;
  verdict: Verdict;
  onSetVerdict: (next: Verdict) => void;
  scope?: 'source' | 'note';
  className?: string;
  alwaysVisible?: boolean;
}

const HOLD_REJECT_MS = 440;
const label = 'Tap to highlight, hold to cross out';

export const VerdictPlunger: React.FC<VerdictPlungerProps> = ({
  itemId,
  verdict,
  onSetVerdict,
  scope = 'source',
  className = '',
  alwaysVisible = false,
}) => {
  const tooltipMode = useTooltipHostMode();
  const [holdProgress, setHoldProgress] = useState<number | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const pointerHandledRef = useRef(false);

  useEffect(() => {
    setHoldProgress(null);
    pointerHandledRef.current = false;
    return () => cleanupRef.current?.();
  }, [itemId]);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || e.ctrlKey || e.isPrimary === false) return;
    e.stopPropagation();
    e.preventDefault();
    if (cleanupRef.current) return;
    pointerHandledRef.current = true;
    const { currentTarget: target, pointerId } = e;
    try { target.setPointerCapture?.(pointerId); } catch {}
    let frame: number | undefined;
    const t0 = performance.now();
    let heldRejected = false;
    setHoldProgress(0);

    const tick = (now: number) => {
      const elapsed = Math.max(0, now - t0);
      const frac = Math.min(1, elapsed / HOLD_REJECT_MS);
      setHoldProgress(frac);
      if (elapsed >= HOLD_REJECT_MS) {
        heldRejected = true;
        frame = undefined;
        setHoldProgress(null);
        onSetVerdict('reject');
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    if (typeof requestAnimationFrame !== 'undefined') {
      frame = requestAnimationFrame(tick);
    }

    const cleanup = () => {
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', finish);
      target.removeEventListener?.('lostpointercapture', finish);
      try { target.releasePointerCapture?.(pointerId); } catch {}
      if (frame !== undefined && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(frame);
      setHoldProgress(null);
      pointerHandledRef.current = false;
      cleanupRef.current = null;
    };
    const finish = (ev: Event) => {
      if ('pointerId' in ev && ev.pointerId !== pointerId) return;
      cleanup();
      if (ev.type !== 'pointerup') return;
      // The click following this release must not toggle the verdict a second time.
      pointerHandledRef.current = true;
      if (heldRejected) return;
      const elapsed = performance.now() - t0;
      if (elapsed >= HOLD_REJECT_MS) {
        onSetVerdict('reject');
      } else {
        // Tap: Normal -> Highlight, Highlight -> Normal, Reject -> Normal
        onSetVerdict(verdict === 'none' ? 'keep' : 'none');
      }
    };

    cleanupRef.current = cleanup;
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', finish);
    target.addEventListener?.('lostpointercapture', finish);
  };

  const cls = [
    'sb-card-plunger',
    verdict === 'keep' ? 'is-lit' : '',
    verdict === 'reject' ? 'is-rejected' : '',
    holdProgress !== null ? 'is-holding' : '',
    alwaysVisible ? 'is-always-visible' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type="button"
      className={cls}
      data-source-plunger={scope === 'source' ? itemId : undefined}
      data-note-plunger={scope === 'note' ? itemId : undefined}
      data-verdict-plunger={itemId}
      {...buildTooltipProps(tooltipMode, {
        ariaLabel: label,
        title: scope === 'note' ? label : 'Tap: Highlight / Board · Hold: Red Cross',
      })}
      onPointerDown={handlePointerDown}
      onClick={e => {
        e.stopPropagation();
        const handled = pointerHandledRef.current;
        pointerHandledRef.current = false;
        // Capture can be lost before a pointer click arrives. Keyboard clicks have zero detail.
        if (e.detail !== 0 && (e.ctrlKey || handled || 'pointerId' in e.nativeEvent)) return;
        onSetVerdict(verdict === 'none' ? 'keep' : 'none');
      }}
    >
      {holdProgress !== null && (
        <span
          className="sb-plunger-charge"
          style={{ transform: `scaleY(${holdProgress.toFixed(3)})` }}
          aria-hidden="true"
        />
      )}
      <span className="sb-plunger-icon" aria-hidden="true">
        {verdict === 'keep' ? '☀' : verdict === 'reject' ? '✕' : '●'}
      </span>
    </button>
  );
};
