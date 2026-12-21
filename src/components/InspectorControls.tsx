import { useEffect, useId, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { buildTooltipProps, useTooltipHostMode, type ObsidianTooltipPosition } from '../api/TooltipHostContext';
import {
  DEFAULT_INSPECTOR_ZOOM,
  INSPECTOR_ZOOM_STEP,
  MAX_INSPECTOR_ZOOM,
  MIN_INSPECTOR_ZOOM,
  formatZoomPercent,
  stepInspectorZoom,
} from '../core/noteInspector';
import { isEditingTarget, isEventOwnedByShell } from './workspaceEvents';

type SetZoom = Dispatch<SetStateAction<number>>;

export function ZoomControls({ zoom, setZoom }: { zoom: number; setZoom: SetZoom }) {
  const tooltipMode = useTooltipHostMode();
  const labelId = useId();
  return (
    <div className="sb-zoom-dock-group" role="group" aria-labelledby={labelId}>
      <span className="sb-sr-only" id={labelId}>Zoom</span>
      <button
        type="button"
        {...buildTooltipProps(tooltipMode, { ariaLabel: 'Zoom out', title: 'Zoom out', position: 'top' })}
        disabled={zoom <= MIN_INSPECTOR_ZOOM}
        onClick={() => setZoom(z => stepInspectorZoom(z, -INSPECTOR_ZOOM_STEP))}
      >−</button>
      <button
        type="button" className="sb-zoom-reset"
        {...buildTooltipProps(tooltipMode, {
          ariaLabel: 'Reset zoom to 100%', title: 'Reset zoom to 100%', position: 'top',
        })}
        onClick={() => setZoom(DEFAULT_INSPECTOR_ZOOM)}
      >
        <span aria-live="polite">{formatZoomPercent(zoom)}</span>
      </button>
      <button
        type="button"
        {...buildTooltipProps(tooltipMode, { ariaLabel: 'Zoom in', title: 'Zoom in', position: 'top' })}
        disabled={zoom >= MAX_INSPECTOR_ZOOM}
        onClick={() => setZoom(z => stepInspectorZoom(z, INSPECTOR_ZOOM_STEP))}
      >+</button>
    </div>
  );
}

export function InspectorClose({ label, tooltipPosition, onClose }: {
  label: string;
  tooltipPosition?: ObsidianTooltipPosition;
  onClose: () => void;
}) {
  const tooltipMode = useTooltipHostMode();
  return (
    <button
      type="button" className="sb-inspector-close"
      {...buildTooltipProps(tooltipMode, { ariaLabel: label, title: label, position: tooltipPosition })}
      onClick={onClose}
    >
      <span aria-hidden="true">esc</span>
      <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden="true">
        <path d="M3 3l8 8M11 3l-8 8" />
      </svg>
    </button>
  );
}

function cycleFocus(root: HTMLElement, event: KeyboardEvent) {
  const controls = Array.from(root.querySelectorAll<HTMLElement>(
    'button, a[href], textarea, input, [tabindex="0"], hose-button, hose-rating',
  )).filter(el => !el.matches(':disabled, [disabled], [tabindex="-1"]') && !el.closest('[inert]'));
  const first = controls[0];
  const last = controls.at(-1);
  const active = root.ownerDocument.activeElement;
  if (active === root || active === (event.shiftKey ? first : last) || !root.contains(active)) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
}

// Capture local shortcuts before the canvas or the host acts on the same keystroke.
export function useInspectorKeys(
  ref: RefObject<HTMLElement | null>,
  setZoom: SetZoom,
  { active = true, onEscape, composing }: {
    active?: boolean;
    onEscape?: () => void;
    composing?: RefObject<boolean>;
  },
) {
  useEffect(() => {
    const root = ref.current;
    if (!active || !root) return;
    const shell = root.closest<HTMLElement>('.sb-app-shell') ?? root;
    const handleKey = (e: KeyboardEvent) => {
      if (!isEventOwnedByShell(shell, e)) return;
      if (e.isComposing || e.keyCode === 229 || composing?.current) return;
      if (e.key === 'Tab') {
        cycleFocus(root, e);
        return;
      }
      if (e.key === 'Escape' && onEscape) {
        e.preventDefault();
        e.stopPropagation();
        onEscape();
        return;
      }
      const target = e.target === window ? root.ownerDocument.activeElement : e.target;
      if (e.altKey || (!(e.metaKey || e.ctrlKey) && isEditingTarget(target))) return;
      const key = e.key;
      if (key !== '+' && key !== '=' && key !== '-' && key !== '0') return;
      e.preventDefault();
      e.stopPropagation();
      if (key === '0') setZoom(DEFAULT_INSPECTOR_ZOOM);
      else setZoom(z => stepInspectorZoom(z, key === '-' ? -INSPECTOR_ZOOM_STEP : INSPECTOR_ZOOM_STEP));
    };
    const options = { capture: true };
    window.addEventListener('keydown', handleKey, options);
    return () => window.removeEventListener('keydown', handleKey, options);
  }, [ref, active, setZoom, onEscape, composing]);
}
