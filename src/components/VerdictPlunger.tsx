import React, { useEffect, useRef, useState } from 'react';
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
  const [holdProgress, setHoldProgress] = useState<number | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const pointerHandledRef = useRef(false);

  useEffect(() => () => cleanupRef.current?.(), [itemId]);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || e.isPrimary === false) return;
    e.stopPropagation();
    e.preventDefault();
    if (cleanupRef.current) return;
    pointerHandledRef.current = true;
    const { pointerId } = e;
    e.currentTarget.setPointerCapture?.(pointerId);
    let frame: number | undefined;
    const t0 = performance.now();
    let heldRejected = false;
    setHoldProgress(0);

    const tick = (now: number) => {
      const elapsed = now - t0;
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
      if (frame !== undefined && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(frame);
      cleanupRef.current = null;
    };
    const finish = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      setHoldProgress(null);
      if (ev.type === 'pointercancel' || heldRejected) return;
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
      aria-label={label}
      title={scope === 'note' ? label : 'Tap: Highlight / Board · Hold: Red Cross'}
      onPointerDown={handlePointerDown}
      onClick={e => {
        e.stopPropagation();
        const handled = pointerHandledRef.current;
        pointerHandledRef.current = false;
        if (handled && e.detail !== 0) return;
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
