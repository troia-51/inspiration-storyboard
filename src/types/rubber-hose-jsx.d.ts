import type { DetailedHTMLProps, HTMLAttributes } from 'react';
import type {
  HoseButtonElement,
  HoseToggleElement,
  HoseTabsElement,
  HoseToastElement,
  HoseTooltipElement,
  HoseCheckboxElement,
  HoseSliderElement,
  HoseRatingElement,
  HoseProgressElement,
} from '../core/rubberHoseBridge.ts';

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
