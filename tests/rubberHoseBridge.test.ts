import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import type { ComponentProps, ComponentRef } from 'react';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  formatHoseToastMessage, loadAllRubberHoseControls, loadRubberHoseControl,
  resetRubberHoseLoaderForTests, smoothStrokeSvgPath,
  type HoseCheckboxElement, type HoseControlName, type HoseProgressElement, type HoseRatingElement,
  type HoseSliderElement, type HoseTabsElement, type HoseToastElement, type HoseToggleElement,
} from '../src/core/rubberHoseBridge';

const bundled = ['button', 'toggle', 'tabs', 'toast', 'tooltip', 'checkbox', 'slider', 'rating', 'progress'] as const;

function scriptHost() {
  const registry = new Map<string, CustomElementConstructor>();
  const scripts: HTMLScriptElement[] = [];
  const createElement = vi.fn((tag: string) => ({ tag, type: '', remove: vi.fn() }));
  const appendChild = vi.fn((script: HTMLScriptElement) => scripts.push(script));
  const doc = {
    defaultView: { customElements: registry }, head: { appendChild }, createElement,
  } as unknown as Document;
  return { doc, scripts, registry, createElement, appendChild };
}

afterEach(() => {
  resetRubberHoseLoaderForTests();
  vi.unstubAllGlobals();
});

describe('Rubber Hose script loading', () => {
  it('can be imported and called during SSR with no document', async () => {
    await expect(loadRubberHoseControl('toast')).resolves.toBe(false);
    await expect(loadAllRubberHoseControls(['button', 'tabs'])).resolves.toEqual([false, false]);
  });

  it('uses an existing definition without appending a script', async () => {
    const { doc, registry, createElement } = scriptHost();
    const get = vi.spyOn(registry, 'get');
    registry.set('hose-tooltip', vi.fn());
    expect(await loadRubberHoseControl('tooltip', { doc })).toBe(true);
    expect(get).toHaveBeenCalledWith('hose-tooltip');
    expect(createElement).not.toHaveBeenCalled();
  });

  it('shares a single classic script across callers and supports a cache reset', async () => {
    const { doc, createElement, scripts } = scriptHost();
    vi.stubGlobal('document', doc);
    const first = loadRubberHoseControl('toast');
    const second = loadRubberHoseControl('toast', { doc });
    expect(first).toBe(second);
    expect(createElement).toHaveBeenCalledWith('script');
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toMatchObject({ src: '/rubber-hose-ui/toast.js', type: '' });
    scripts[0].onload?.(new Event('load'));
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(await loadRubberHoseControl('toast')).toBe(true);
    expect(scripts).toHaveLength(1);
    resetRubberHoseLoaderForTests();
    const reloaded = loadRubberHoseControl('toast');
    expect(scripts).toHaveLength(2);
    scripts[1].onload?.(new Event('load'));
    expect(await reloaded).toBe(true);
  });

  it('keeps separate documents independent and returns ordered results for a subset', async () => {
    const a = scriptHost();
    const b = scriptHost();
    const batch = loadAllRubberHoseControls(['toggle', 'tabs', 'toggle'], { doc: a.doc, basePath: '/custom/' });
    const single = loadRubberHoseControl('toggle', { doc: b.doc });
    expect(a.scripts.map(script => script.src)).toEqual(['/custom/toggle.js', '/custom/tabs.js']);
    expect(b.scripts.map(script => script.src)).toEqual(['/rubber-hose-ui/toggle.js']);
    a.scripts[1].onload?.(new Event('load'));
    b.scripts[0].onload?.(new Event('load'));
    a.scripts[0].onerror?.(new Event('error'));
    await expect(batch).resolves.toEqual([false, true, false]);
    await expect(single).resolves.toBe(true);
  });

  it('recovers after both a DOM exception and a network failure', async () => {
    const { doc, appendChild, scripts } = scriptHost();
    appendChild.mockImplementationOnce(() => { throw new Error('Blocked'); });
    await expect(loadRubberHoseControl('button', { doc })).resolves.toBe(false);
    const failed = loadRubberHoseControl('button', { doc });
    scripts[0].onerror?.(new Event('error'));
    await expect(failed).resolves.toBe(false);
    expect(scripts[0].remove).toHaveBeenCalledOnce();
    const retried = loadRubberHoseControl('button', { doc });
    scripts[1].onload?.(new Event('load'));
    await expect(retried).resolves.toBe(true);
  });

  it('registers all nine bundled scripts together in a shared classic script context', async () => {
    const { doc, scripts, registry } = scriptHost();
    const result = loadAllRubberHoseControls(undefined, { doc });
    expect(scripts.map(({ src, type }) => [src, type])).toEqual(
      bundled.map(name => [`/rubber-hose-ui/${name}.js`, '']),
    );
    // Exercise the real standalone files up to registration. No canvas is mounted in Node.
    const context = createContext({
      window: {}, HTMLElement: class {}, Image: class {},
      document: { createElement: () => ({ getContext: () => ({}) }) },
      customElements: {
        get: registry.get.bind(registry),
        define(name: string, ctor: CustomElementConstructor) {
          expect(registry.has(name), name).toBe(false);
          expect(ctor).toBeTypeOf('function');
          registry.set(name, ctor);
        },
      },
    });
    for (const script of scripts) {
      const source = await readFile(new URL('../public' + script.src, import.meta.url), 'utf8');
      runInContext(source, context, { filename: script.src });
      script.onload?.(new Event('load'));
    }
    expect(await result).toEqual(bundled.map(() => true));
    expect([...registry.keys()]).toEqual(bundled.map(name => `hose-${name}`));
    expect(new Set(registry.values()).size).toBe(bundled.length);
  });
});

describe('formatHoseToastMessage', () => {
  it('collapses whitespace and keeps short messages intact', () => {
    expect(formatHoseToastMessage('  Saved\n\n  to\t board  ')).toBe('Saved to board');
    expect(formatHoseToastMessage('\r\n  ')).toBe('');
    expect(formatHoseToastMessage('Done', 4)).toBe('Done');
  });

  it('counts the ellipsis in the limit and preserves whole characters', () => {
    expect(formatHoseToastMessage('a'.repeat(43))).toBe('a'.repeat(41) + '…');
    expect(formatHoseToastMessage('已儲存到畫布', 4)).toBe('已儲存…');
    expect(formatHoseToastMessage('👩🏽‍💻 Done', 2)).toBe('👩🏽‍💻…');
    expect(formatHoseToastMessage('👩🏽‍💻好', 2)).toBe('👩🏽‍💻好');
    expect(formatHoseToastMessage('Saved', 1)).toBe('…');
    expect(formatHoseToastMessage('Saved', 0)).toBe('');
  });
});

describe('smoothStrokeSvgPath', () => {
  it('handles an empty stroke, a single point and a straight line', () => {
    expect(smoothStrokeSvgPath([])).toBe('');
    expect(smoothStrokeSvgPath([[1, 2]])).toBe('M 1 2');
    expect(smoothStrokeSvgPath([[1, 2], [3, 4]])).toBe('M 1 2 L 3 4');
  });

  it('uses each interior point as a quadratic control and ends at the last sample', () => {
    const points = [[0, 0], [4, 8], [10, 2], [15, 7]] as const;
    expect(smoothStrokeSvgPath(points)).toBe('M 0 0 Q 4 8 7 5 Q 10 2 12.5 4.5 L 15 7');
  });

  it('rounds after computing midpoints and omits redundant decimal places', () => {
    expect(smoothStrokeSvgPath([[0.04, -1.26], [2.01, 3.769], [2.06, -1.02]]))
      .toBe('M 0 -1.3 Q 2 3.8 2 1.4 L 2.1 -1');
  });
});

it('types custom JSX attributes and refs with React 19', () => {
  expectTypeOf<HoseControlName>().toEqualTypeOf<typeof bundled[number]>();
  expectTypeOf<ComponentRef<'hose-toast'>>().toEqualTypeOf<HoseToastElement>();
  expectTypeOf<ComponentRef<'hose-toggle'>>().toEqualTypeOf<HoseToggleElement>();
  expectTypeOf<ComponentRef<'hose-tabs'>>().toEqualTypeOf<HoseTabsElement>();
  expectTypeOf<ComponentProps<'hose-button'>['disabled']>().toEqualTypeOf<boolean | undefined>();
  expectTypeOf<ComponentProps<'hose-tooltip'>['text']>().toEqualTypeOf<string | undefined>();
  expectTypeOf<ComponentRef<'hose-checkbox'>>().toEqualTypeOf<HoseCheckboxElement>();
  expectTypeOf<ComponentRef<'hose-slider'>>().toEqualTypeOf<HoseSliderElement>();
  expectTypeOf<ComponentRef<'hose-rating'>>().toEqualTypeOf<HoseRatingElement>();
  expectTypeOf<ComponentRef<'hose-progress'>>().toEqualTypeOf<HoseProgressElement>();
  expectTypeOf<ComponentProps<'hose-checkbox'>['checked']>().toEqualTypeOf<boolean | undefined>();
  expectTypeOf<ComponentProps<'hose-checkbox'>['disabled']>().toEqualTypeOf<boolean | undefined>();
  expectTypeOf<ComponentProps<'hose-slider'>['min']>().toEqualTypeOf<string | number | undefined>();
  type NumericProps = { max?: number | string; value?: number | string; label?: string };
  expectTypeOf<Pick<ComponentProps<'hose-slider'>, keyof NumericProps>>().toEqualTypeOf<NumericProps>();
  expectTypeOf<Pick<ComponentProps<'hose-rating'>, keyof NumericProps>>().toEqualTypeOf<NumericProps>();
  expectTypeOf<Pick<ComponentProps<'hose-progress'>, keyof NumericProps>>().toEqualTypeOf<NumericProps>();
});
