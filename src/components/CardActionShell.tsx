import React from 'react';
import { buildTooltipProps, useTooltipHostMode } from '../api/TooltipHostContext';
import type { Verdict } from '../core/types';
import { VerdictPlunger } from './VerdictPlunger';

const PEEL_THRESHOLD = 0.52;
const PEEL_RELEASE_MS = 170;

interface CardActionShellProps {
  as?: 'article' | 'aside';
  nodeId: string;
  cardKind: 'source' | 'judgment-note' | 'ai-note';
  cardWidth?: number;
  verdict?: Verdict;
  className: string;
  unitClassName?: string;
  peelClassName?: string;
  peelAttr?: 'source' | 'note';
  plungerScope?: 'source' | 'note';
  peelAriaLabel: string;
  peelTitle?: string;
  onPeel?: () => void;
  onSetVerdict?: (next: Verdict) => void;
  onPointerDown?: (e: React.PointerEvent) => void;
  onClick?: (e: React.MouseEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  afterCard?: React.ReactNode;
  children: React.ReactNode;
}

export function CardActionShell({
  as: Card = 'article', nodeId, cardKind, cardWidth = 340, verdict = 'none', className,
  unitClassName, peelClassName, peelAttr = 'source', plungerScope = 'source', peelAriaLabel, peelTitle,
  onPeel, onSetVerdict, onPointerDown, onClick, onContextMenu, afterCard, children,
}: CardActionShellProps) {
  const tooltipMode = useTooltipHostMode();
  const cardRef = React.useRef<HTMLElement>(null);
  const [peelState, setPeelState] = React.useState<{ progress: number; arcY: number; releasing?: boolean } | null>(null);
  const cleanupRef = React.useRef<(() => void) | null>(null);

  const canPeel = Boolean(onPeel);
  React.useEffect(() => {
    setPeelState(null);
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, [nodeId, canPeel]);

  const handlePeelPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!onPeel || e.button !== 0 || e.ctrlKey || e.isPrimary === false) return;
    e.stopPropagation();
    e.preventDefault();
    if (cleanupRef.current) return;
    const { currentTarget: target, pointerId, clientX: startX, clientY: startY } = e;
    try { target.setPointerCapture?.(pointerId); } catch {}
    const width = Math.max(200, cardRef.current?.getBoundingClientRect().width || cardWidth);
    let progress = 0;
    let arcY = 0;

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      progress = Math.max(0, Math.min(1, (startX - ev.clientX) / (width * 0.65)));
      arcY = Math.max(-0.28, Math.min(0.28, (ev.clientY - startY) / 180));
      setPeelState(progress > 0.02 ? { progress, arcY } : null);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onCancel);
      target.removeEventListener?.('lostpointercapture', onCancel);
      try { target.releasePointerCapture?.(pointerId); } catch {}
      cleanupRef.current = null;
    };
    const onCancel = (ev: Event) => {
      if ('pointerId' in ev && ev.pointerId !== pointerId) return;
      cleanup();
      setPeelState(null);
    };
    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      if (progress < PEEL_THRESHOLD) {
        setPeelState(null);
        return;
      }
      setPeelState({ progress: 1, arcY, releasing: true });
      const timer = window.setTimeout(() => {
        cleanupRef.current = null;
        setPeelState(null);
        onPeel();
      }, PEEL_RELEASE_MS);
      cleanupRef.current = () => window.clearTimeout(timer);
    };
    cleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onCancel);
    target.addEventListener?.('lostpointercapture', onCancel);
  };

  const peelP = peelState?.progress ?? 0;
  const peelArcY = peelState?.arcY ?? 0;
  const isPeeling = peelState !== null;
  const peelReady = peelP >= PEEL_THRESHOLD;
  const peelTx = Math.max(0, 100 - peelP * 96);
  const peelBx = Math.max(0, Math.min(100, 100 - Math.max(0, peelP * 96 - 14 + peelArcY * 26)));
  const peelMx = Math.max(0, (peelTx + peelBx) / 2 - peelP * 4.5);
  const peelFlapW = Math.min(48, peelP * 54);
  const peelClip = isPeeling
    ? `polygon(0% 0%, ${peelTx.toFixed(1)}% 0%, ${peelMx.toFixed(1)}% 50%, ${peelBx.toFixed(1)}% 100%, 0% 100%)`
    : undefined;
  const peelGradId = React.useId();

  const unitClass = [
    unitClassName,
    isPeeling && 'is-peeling',
    peelState?.releasing && 'is-peeling-out',
  ].filter(Boolean).join(' ');
  const cardClass = [
    className, 'sb-peel-card',
    verdict === 'keep' && 'is-keep',
    verdict === 'reject' && 'is-reject',
    isPeeling && 'is-peeling',
  ].filter(Boolean).join(' ');

  return (
    <div className={unitClass} onPointerDown={onPointerDown} onClick={onClick}>
      <Card
        ref={cardRef}
        className={cardClass}
        data-node-id={nodeId}
        data-card-kind={cardKind}
        data-verdict={verdict}
        data-pinned={verdict === 'keep' ? 'true' : undefined}
        tabIndex={cardKind !== 'source' ? -1 : undefined}
        onContextMenu={onContextMenu}
      >
        {isPeeling && (
          <div className={`sb-peel-underlay ${peelReady ? 'is-ready' : ''}`} aria-hidden="true" />
        )}
        {onSetVerdict && (
          <VerdictPlunger itemId={nodeId} verdict={verdict} onSetVerdict={onSetVerdict} scope={plungerScope} />
        )}
        {onPeel && (
          <button
            type="button"
            className={['sb-peel-corner', peelClassName].filter(Boolean).join(' ')}
            data-source-peel={peelAttr === 'source' ? nodeId : undefined}
            data-note-peel={peelAttr === 'note' ? nodeId : undefined}
            {...buildTooltipProps(tooltipMode, { ariaLabel: peelAriaLabel, title: peelTitle })}
            onPointerDown={handlePeelPointerDown}
            onClick={e => {
              e.stopPropagation();
              if (e.detail === 0 && !cleanupRef.current) onPeel();
            }}
          >
            <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
              <path className="sb-peel-corner-bg" d="M2 0 L32 0 L32 30 Q20 12 2 0 Z" />
              <path className="sb-peel-corner-fold" d="M2 0 Q10 14 2 22 Q16 14 32 30 Q20 12 2 0 Z" />
            </svg>
          </button>
        )}
        <div className="sb-source-peel-body" style={peelClip ? { clipPath: peelClip } : undefined}>
          {verdict === 'keep' && (
            <>
              <svg className="sb-highlight-ring" viewBox="0 0 360 270" preserveAspectRatio="none" aria-hidden="true">
                <path
                  className="sb-highlight-ring-main"
                  d="M22,16 C115,4 252,7 338,15 C354,20 356,132 348,250 C340,263 202,266 22,256 C6,250 4,132 13,22 C15,12 46,10 98,12"
                />
                <path
                  className="sb-highlight-ring-echo"
                  d="M32,11 C146,8 264,11 335,20 C350,29 351,142 343,252 C324,262 168,264 19,252 C9,239 10,114 16,20"
                />
              </svg>
              <span className="sb-highlight-sticker" aria-hidden="true">✦ KEY</span>
            </>
          )}
          {verdict === 'reject' && (
            <svg className="sb-reject-cross" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <path className="sb-reject-stroke-halo" d="M6,7 Q48,51 94,93 M93,6 Q52,49 7,94" />
              <path className="sb-reject-stroke-main" d="M6,7 Q48,51 94,93 M93,6 Q52,49 7,94" />
              <path className="sb-reject-stroke-echo" d="M8,5 Q51,48 95,91 M95,9 Q50,52 5,92" />
            </svg>
          )}
          {children}
        </div>
        {isPeeling && (
          <svg
            className="sb-peel-flap-svg"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={peelGradId} x1="0%" y1="50%" x2="100%" y2="50%">
                <stop offset="0%" stopColor="#dfd6c3" />
                <stop offset="48%" stopColor="#fffdf9" />
                <stop offset="86%" stopColor="#efe7d6" />
                <stop offset="100%" stopColor="#d4cab5" />
              </linearGradient>
            </defs>
            <path
              className="sb-peel-shadow"
              d={`M ${peelTx.toFixed(1)} 0 Q ${(peelMx - 6).toFixed(1)} 50 ${peelBx.toFixed(1)} 100 L ${Math.max(0, peelBx - peelFlapW * 0.92).toFixed(1)} 100 Q ${Math.max(0, peelMx - peelFlapW * 1.15).toFixed(1)} 50 ${Math.max(0, peelTx - peelFlapW * 1.08).toFixed(1)} 0 Z`}
            />
            <path
              className="sb-peel-flap"
              fill={`url(#${peelGradId})`}
              d={`M ${peelTx.toFixed(1)} 0 Q ${peelMx.toFixed(1)} 50 ${peelBx.toFixed(1)} 100 Q ${Math.max(0, peelBx - peelFlapW * 0.42).toFixed(1)} ${(100 - peelP * 3).toFixed(1)} ${Math.max(0, peelBx - peelFlapW * 0.72).toFixed(1)} ${(98 - peelP * 6).toFixed(1)} C ${Math.max(0, peelMx - peelFlapW * 1.06).toFixed(1)} 66 ${Math.max(0, peelTx - peelFlapW * 1.14).toFixed(1)} 32 ${Math.max(0, peelTx - peelFlapW).toFixed(1)} ${(peelP * 5).toFixed(1)} Q ${Math.max(0, peelTx - peelFlapW * 0.48).toFixed(1)} ${(-peelP * 6).toFixed(1)} ${peelTx.toFixed(1)} 0 Z`}
            />
          </svg>
        )}
      </Card>
      {afterCard}
    </div>
  );
}
