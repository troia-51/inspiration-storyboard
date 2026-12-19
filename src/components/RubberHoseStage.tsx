import React, { useEffect, useRef } from 'react';
import type { MarginCharacterCue } from '../core/characterCast';
import type {
  HoseButtonElement,
  HoseCheckboxElement,
  HoseProgressElement,
  HoseRatingElement,
  HoseSliderElement,
  HoseToastElement,
  HoseToggleElement,
  HoseTooltipElement,
} from '../core/rubberHoseBridge';

export interface ActiveMarginReaction {
  seq: number;
  cue: MarginCharacterCue;
}

interface RubberHoseStageProps {
  toastRef: React.RefObject<HoseToastElement | null>;
  reaction: ActiveMarginReaction | null;
}

export const RubberHoseStage: React.FC<RubberHoseStageProps> = ({ toastRef, reaction }) => {
  const mascotRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!reaction || reaction.cue.kind === 'toast' || typeof window === 'undefined') return;
    let cancelled = false;
    let rafId: number | null = null;
    let tries = 0;

    const trigger = () => {
      if (cancelled) return;
      const el = mascotRef.current as
        | (HTMLElement & {
            ready?: boolean;
            set?: (...args: unknown[]) => void;
            impact?: (hold?: number) => void;
            show?: () => void;
            hide?: () => void;
            reset?: () => void;
            text?: string;
          })
        | null;
      if (!el || !el.ready) {
        if (tries < 24) {
          tries += 1;
          rafId = window.requestAnimationFrame(trigger);
        }
        return;
      }

      switch (reaction.cue.kind) {
        case 'checkbox':
          el.set?.(false, true);
          el.set?.(true);
          break;
        case 'slider':
          el.set?.(6, true);
          el.set?.(94);
          break;
        case 'rating':
          el.set?.(0, true);
          el.set?.(5);
          break;
        case 'toggle':
          el.set?.(false, true);
          el.set?.(true);
          break;
        case 'progress':
          el.reset?.();
          el.set?.(1);
          break;
        case 'button':
          el.impact?.(0.26);
          break;
        case 'tooltip':
          el.text = reaction.cue.caption;
          el.show?.();
          break;
      }
    };

    const tagName = `hose-${reaction.cue.kind}`;
    const registry = window.customElements;
    if (registry?.whenDefined && !registry.get(tagName)) {
      void registry.whenDefined(tagName).then(() => {
        if (!cancelled) trigger();
      });
    } else {
      rafId = window.requestAnimationFrame(trigger);
    }

    return () => {
      cancelled = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (reaction.cue.kind === 'tooltip') {
        (mascotRef.current as HoseTooltipElement | null)?.hide?.();
      }
    };
  }, [reaction]);

  const activeMascot = reaction && reaction.cue.kind !== 'toast' ? reaction : null;

  return (
    <div className="sb-hose-toast-dock">
      <hose-toast ref={toastRef} duration="2.4" aria-label="Dismiss notification" />
      {activeMascot && (
        <div
          key={activeMascot.seq}
          className={`sb-hose-mascot-pop is-${activeMascot.cue.kind}`}
          data-mascot-kind={activeMascot.cue.kind}
          aria-hidden="true"
          inert
        >
          <div className="sb-hose-mascot-actor">
            {activeMascot.cue.kind === 'checkbox' && (
              <hose-checkbox
                ref={mascotRef as React.RefObject<HoseCheckboxElement | null>}
                label={activeMascot.cue.caption}
              />
            )}
            {activeMascot.cue.kind === 'slider' && (
              <hose-slider
                ref={mascotRef as React.RefObject<HoseSliderElement | null>}
                value="6"
                label={activeMascot.cue.caption}
              />
            )}
            {activeMascot.cue.kind === 'rating' && (
              <hose-rating
                ref={mascotRef as React.RefObject<HoseRatingElement | null>}
                value="0"
                label={activeMascot.cue.caption}
              />
            )}
            {activeMascot.cue.kind === 'toggle' && (
              <hose-toggle
                ref={mascotRef as React.RefObject<HoseToggleElement | null>}
                label={activeMascot.cue.caption}
              />
            )}
            {activeMascot.cue.kind === 'progress' && (
              <hose-progress
                ref={mascotRef as React.RefObject<HoseProgressElement | null>}
                value="0"
                label={activeMascot.cue.caption}
              />
            )}
            {activeMascot.cue.kind === 'button' && (
              <hose-button
                ref={mascotRef as React.RefObject<HoseButtonElement | null>}
                type="button"
              >
                {activeMascot.cue.caption}
              </hose-button>
            )}
            {activeMascot.cue.kind === 'tooltip' && (
              <hose-tooltip
                ref={mascotRef as React.RefObject<HoseTooltipElement | null>}
                text={activeMascot.cue.caption}
                label={activeMascot.cue.caption}
              />
            )}
          </div>
          {activeMascot.cue.kind !== 'tooltip' && (
            <span className="sb-hose-mascot-caption">{activeMascot.cue.caption}</span>
          )}
        </div>
      )}
    </div>
  );
};
