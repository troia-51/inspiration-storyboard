import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { clampStarRating, getChorusCaption } from '../../core/risoPaper';
import { paintPausedRating, type HoseRatingElement } from '../../core/rubberHoseBridge';
import type { StarRating } from '../../core/types';

export interface StarChorusRatingProps {
  rating: StarRating;
  editable: boolean;
  compact?: boolean;
  label: string;
  onChange?: (next: StarRating) => void;
}

export const StarChorusRating: React.FC<StarChorusRatingProps> = ({
  rating,
  editable,
  compact = false,
  label,
  onChange,
}) => {
  const ref = useRef<HoseRatingElement | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const hoseKey = `${editable ? 'edit' : 'ro'}:${label}`;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const syncValue = () => {
      if (el.ready && el.set) {
        el.set(rating, true);
        paintPausedRating(el);
      } else {
        // Never assign el.value before customElements.define() upgrades the element,
        // or the own data property would permanently shadow HoseRating.prototype.value.
        el.setAttribute('value', String(rating));
      }
    };
    syncValue();
    let cancelled = false;
    if (typeof customElements !== 'undefined' && !customElements.get('hose-rating')) {
      void customElements.whenDefined('hose-rating').then(() => {
        if (!cancelled) syncValue();
      });
    }
    return () => {
      cancelled = true;
    };
  }, [rating, hoseKey]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !editable) return;
    const handleChange = () => {
      const next = clampStarRating(Number(el.value));
      onChangeRef.current?.(next);
    };
    el.addEventListener('change', handleChange);
    return () => el.removeEventListener('change', handleChange);
  }, [editable, hoseKey]);

  const caption = !editable && rating === 0 ? 'All 5 asleep' : getChorusCaption(rating);

  return (
    <div
      className={`sb-star-chorus ${compact ? 'is-compact' : 'is-pad'}`}
      data-star-chorus={compact ? 'compact' : 'pad'}
      data-rating={rating}
    >
      <div className="sb-star-chorus-stage">
        <hose-rating
          key={hoseKey}
          ref={ref}
          value={String(rating)}
          label={label}
          aria-label={editable ? label : `${label} (read-only)`}
          disabled={!editable || undefined}
        />
      </div>
      <span className="sb-star-chorus-caption">{caption}</span>
    </div>
  );
};
