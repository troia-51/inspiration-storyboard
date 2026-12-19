import React, { useEffect, useRef, useState } from 'react';
import type { Verdict } from '../core/types';

interface VerdictPlungerProps {
  itemId: string;
  verdict: Verdict;
  onSetVerdict: (next: Verdict) => void;
  className?: string;
  alwaysVisible?: boolean;
}

const HOLD_REJECT_MS = 440;

export const VerdictPlunger: React.FC<VerdictPlungerProps> = ({
  itemId,
  verdict,
  onSetVerdict,
  className = '',
  alwaysVisible = false,
}) => {
  const [holdProgress, setHoldProgress] = useState<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const pointerHandledRef = useRef(false);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || e.isPrimary === false) return;
    pointerHandledRef.current = true;
    e.stopPropagation();
    e.preventDefault();
    const t0 = performance.now();
    let heldRejected = false;
    setHoldProgress(0);

    const tick = (now: number) => {
      const elapsed = now - t0;
      const frac = Math.min(1, elapsed / HOLD_REJECT_MS);
      setHoldProgress(frac);
      if (elapsed >= HOLD_REJECT_MS) {
        heldRejected = true;
        rafRef.current = null;
        setHoldProgress(null);
        onSetVerdict('reject');
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    if (typeof requestAnimationFrame !== 'undefined') {
      rafRef.current = requestAnimationFrame(tick);
    }

    const finish = (cancelled: boolean) => {
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (rafRef.current !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      setHoldProgress(null);
      if (cancelled || heldRejected) return;
      const elapsed = performance.now() - t0;
      if (elapsed >= HOLD_REJECT_MS) {
        onSetVerdict('reject');
      } else {
        // Tap: Normal -> Highlight, Highlight -> Normal, Reject -> Normal
        onSetVerdict(verdict === 'none' ? 'keep' : 'none');
      }
    };

    const onUp = () => finish(false);
    const onCancel = () => finish(true);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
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
      data-source-plunger={itemId}
      aria-label="Tap to highlight, hold to cross out"
      title="Tap: Highlight / Board · Hold: Red Cross"
      onPointerDown={handlePointerDown}
      onClick={e => {
        e.stopPropagation();
        if (pointerHandledRef.current) {
          pointerHandledRef.current = false;
          return;
        }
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
