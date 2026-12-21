import { roundCoordinate } from './canvasCoordinates.ts';
import type { DetailedHTMLProps, HTMLAttributes } from 'react';

const controls = [
  'button',
  'toggle',
  'tabs',
  'toast',
  'tooltip',
  'checkbox',
  'slider',
  'rating',
  'progress',
] as const;
export type HoseControlName = typeof controls[number];
export type HoseToastElement = HTMLElement & {
  show: (message: string, shortText?: string) => void;
  hide: () => void;
  ready?: boolean;
};
export type HoseButtonElement = HTMLElement & {
  impact?: (hold?: number) => void;
  ready?: boolean;
};
export type HoseToggleElement = HTMLElement & {
  checked: boolean;
  label: string;
  on?: boolean;
  ready?: boolean;
  set?: (val: boolean, quiet?: boolean) => void;
};
export type HoseTabsElement = HTMLElement & {
  value?: string;
  index?: number;
  selected?: number;
  ready?: boolean;
  set?: (val: number, quiet?: boolean) => void;
};
export type HoseTooltipElement = HTMLElement & {
  text?: string;
  show?: () => void;
  hide?: () => void;
  ready?: boolean;
};
export type HoseCheckboxElement = HTMLElement & {
  checked?: boolean;
  ready?: boolean;
  set?: (val: boolean, quiet?: boolean) => void;
};
export type HoseSliderElement = HTMLElement & {
  value?: number;
  ready?: boolean;
  set?: (val: number, quiet?: boolean) => void;
};
export type HoseRatingElement = HTMLElement & {
  value?: number;
  ready?: boolean;
  set?: (val: number, quiet?: boolean) => void;
  g?: CanvasRenderingContext2D;
  frame?: (time: number, dt: number) => void;
};
export type HoseProgressElement = HTMLElement & {
  value?: number;
  ready?: boolean;
  reset?: () => void;
  set?: (val: number, jump?: boolean) => void;
};

function rubberHose() {
  return (globalThis.window as Window & { RubberHose?: { paused?: boolean; now?: number } })?.RubberHose;
}

// Split panes share a clock. Only the last drawer can release a pause we started.
const pauseLeases = new WeakMap<object, number>();

export function pauseRubberHose() {
  const hose = rubberHose();
  if (!hose) return;
  const activeLeases = pauseLeases.get(hose) ?? 0;
  if (activeLeases === 0 && hose.paused) return;

  pauseLeases.set(hose, activeLeases + 1);
  if (activeLeases === 0) hose.paused = true;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = pauseLeases.get(hose)! - 1;
    if (remaining === 0) {
      pauseLeases.delete(hose);
      hose.paused = false;
    } else {
      pauseLeases.set(hose, remaining);
    }
  };
}

export function paintPausedRating(el: HoseRatingElement) {
  // The initial fit() runs before rating.js installs its frame renderer in setup().
  const hose = rubberHose();
  if (hose?.paused && el.g?.setTransform) el.frame?.(hose.now ?? 0, 0);
}

type LoaderOptions = {
  doc?: Document;
  basePath?: string;
  resolveUrl?: (name: HoseControlName) => string;
};
type ControlLoads = Map<HoseControlName, Promise<boolean>>;

// Each document (including an iframe) has its own custom element registry.
let loads = new WeakMap<Document, ControlLoads>();

export function resetRubberHoseLoaderForTests() {
  loads = new WeakMap();
}

export function loadRubberHoseControl(name: HoseControlName,
  { doc = globalThis.document, basePath = '/rubber-hose-ui', resolveUrl }: LoaderOptions = {}): Promise<boolean> {
  if (!doc || !controls.includes(name)) return Promise.resolve(false);
  const registry = doc.defaultView?.customElements ?? globalThis.customElements;
  if (registry?.get(`hose-${name}`)) return Promise.resolve(true);

  let cache = loads.get(doc);
  if (!cache) {
    cache = new Map();
    loads.set(doc, cache);
  }
  const existing = cache.get(name);
  if (existing) return existing;

  const loading = new Promise<boolean>((resolve, reject) => {
    const script = doc.createElement('script');
    script.src = resolveUrl ? resolveUrl(name) : `${basePath.split(/[?#]/, 1)[0].replace(/\/+$/, '')}/${name}.js`;
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => {
      script.remove?.();
      reject();
    };
    (doc.head ?? doc.body ?? doc.documentElement).appendChild(script);
  }).catch(() => {
    cache.delete(name);
    return false;
  });
  cache.set(name, loading);
  return loading;
}

/** One result per requested control, in the same order as names. */
export function loadAllRubberHoseControls(names: readonly HoseControlName[] = controls, options?: LoaderOptions) {
  return Promise.all(names.map(name => loadRubberHoseControl(name, options)));
}

const graphemes = new Intl.Segmenter();

export function formatHoseToastMessage(raw: string, maxLen = 42): string {
  const limit = Math.floor(maxLen);
  if (!(limit > 0)) return '';
  const text = raw.trim().replace(/\s+/g, ' ');
  if (text.length <= limit) return text;
  let count = 0;
  for (const { index, segment } of graphemes.segment(text)) {
    if (++count === limit) {
      return index + segment.length === text.length ? text : text.slice(0, index).trimEnd() + '…';
    }
  }
  return text;
}

function svgPoint(x: number, y: number): string {
  return `${roundCoordinate(x)} ${roundCoordinate(y)}`;
}

export function smoothStrokeSvgPath(points: ReadonlyArray<readonly [number, number]>): string {
  if (!points.length) return '';
  let path = `M ${svgPoint(...points[0])}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const [nextX, nextY] = points[i + 1];
    path += ` Q ${svgPoint(x, y)} ${svgPoint(x / 2 + nextX / 2, y / 2 + nextY / 2)}`;
  }
  if (points.length > 1) path += ` L ${svgPoint(...points[points.length - 1])}`;
  return path;
}

type HoseProps<T extends HTMLElement = HTMLElement> = DetailedHTMLProps<HTMLAttributes<T>, T>;

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'hose-button': HoseProps<HoseButtonElement> & { type?: 'button' | 'submit'; disabled?: boolean };
      'hose-toggle': HoseProps<HoseToggleElement> & {
        checked?: boolean; label?: string; disabled?: boolean; name?: string; value?: string;
        onchange?: (event: CustomEvent) => void;
      };
      'hose-tabs': HoseProps<HoseTabsElement> & {
        label?: string; value?: string; index?: number; selected?: number;
        onchange?: (event: CustomEvent<{ index: number; value: string; label: string }>) => void;
      };
      'hose-toast': HoseProps<HoseToastElement> & { duration?: number | string; stay?: boolean };
      'hose-tooltip': HoseProps<HoseTooltipElement> & { text?: string; label?: string };
      'hose-checkbox': HoseProps<HoseCheckboxElement> & { checked?: boolean; label?: string; disabled?: boolean };
      'hose-slider': HoseProps<HoseSliderElement> & {
        min?: number | string; max?: number | string; value?: number | string; label?: string; disabled?: boolean;
      };
      'hose-rating': HoseProps<HoseRatingElement> & {
        max?: number | string; value?: number | string; label?: string; disabled?: boolean;
      };
      'hose-progress': HoseProps<HoseProgressElement> & {
        value?: number | string; max?: number | string; label?: string;
      };
    }
  }
}
