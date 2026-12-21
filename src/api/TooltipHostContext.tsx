import React, { createContext, useContext } from 'react';

export type TooltipHostMode = 'web' | 'obsidian';
export type ObsidianTooltipPosition = 'top' | 'bottom' | 'left' | 'right';

export interface TooltipSpec {
  ariaLabel: string;
  dataTip?: string;
  title?: string;
  position?: ObsidianTooltipPosition;
}

export interface TooltipAttributes {
  'aria-label': string;
  title?: string;
  'data-tip'?: string;
  'data-tooltip-position'?: ObsidianTooltipPosition;
}

export function buildTooltipProps(mode: TooltipHostMode, spec: TooltipSpec): TooltipAttributes {
  const props: TooltipAttributes = { 'aria-label': spec.ariaLabel };
  // Obsidian already shows the accessible name on hover.
  if (mode === 'obsidian') {
    if (spec.position) props['data-tooltip-position'] = spec.position;
  } else if (spec.dataTip?.trim()) {
    props['data-tip'] = spec.dataTip;
  } else if (spec.title?.trim()) {
    props.title = spec.title;
  }
  return props;
}

const TooltipHostContext = createContext<TooltipHostMode>('web');

export const TooltipHostProvider: React.FC<{
  mode: TooltipHostMode;
  children: React.ReactNode;
}> = ({ mode, children }) => (
  <TooltipHostContext.Provider value={mode}>{children}</TooltipHostContext.Provider>
);

export function useTooltipHostMode(): TooltipHostMode {
  return useContext(TooltipHostContext);
}
