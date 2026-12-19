// @vitest-environment happy-dom
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import postcss, { type Rule } from 'postcss';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { defaultWebAdapter } from '../src/api/storageAdapter';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { createBoard } from '../src/core/store';
import type { BoardDocument } from '../src/core/types';

const build = pathToFileURL(resolve('scripts/build-obsidian-plugin.mjs'));
const { assertScopedLeafChrome, writeObsidianStyles }: {
  assertScopedLeafChrome(css: string): void;
  writeObsidianStyles(outDir: string): void;
} = await import(build.href);

// Run the production CSS writer even on a clean checkout, without updating an installed bundle.
function builtStyles() {
  const temp = mkdtempSync(join(tmpdir(), 'storyboard-round17-'));
  const dist = join(temp, 'dist-obsidian');
  try {
    mkdirSync(dist);
    writeObsidianStyles(dist);
    return postcss.parse(readFileSync(join(dist, 'styles.css'), 'utf8'));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

const leaf = '.workspace-leaf-content[data-type="inspiration-storyboard-view"]';
const header = leaf + ' > .view-header';
const hidden = leaf + ':has(.sb-app-shell:not([data-overlay="none"])) > .view-header';
const app = leaf + ' .sb-obsidian-root';

describe('Round 17 · dist-obsidian/styles.css', () => {
  const styles = builtStyles();
  const rules: Rule[] = [];
  styles.walkRules(rule => {
    if (rule.parent?.type === 'atrule' && /^(?:-webkit-)?keyframes$/i.test(rule.parent.name)) return;
    rules.push(rule);
  });

  function properties(selector: string) {
    const matches = rules.filter(rule => rule.parent === styles && rule.selectors.includes(selector));
    expect(matches.length, selector).toBeGreaterThan(0);
    return Object.fromEntries(matches.flatMap(rule => rule.nodes.flatMap(node =>
      node.type === 'decl' ? [[node.prop, node.value + (node.important ? ' !important' : '')]] : [],
    )));
  }

  it('keeps every selector at or below one of the two roots, with leaf overrides last and no fixed positions', () => {
    const selectors = rules.flatMap(rule => rule.selectors);
    const firstLeaf = selectors.findIndex(s => s.startsWith(leaf));
    expect(firstLeaf).toBeGreaterThan(0);
    expect(selectors.slice(0, firstLeaf).filter(s => s !== '.sb-obsidian-root' && !s.startsWith('.sb-obsidian-root ')))
      .toEqual([]);
    expect(selectors.slice(firstLeaf).filter(s =>
      !s.startsWith(leaf) || /[+~|&]/.test(s.slice(leaf.length)),
    )).toEqual([]);
    const fixed: string[] = [];
    styles.walkDecls(/^position$/i, decl => {
      if (/^fixed$/i.test(decl.value.trim())) fixed.push(decl.toString());
    });
    expect(fixed).toEqual([]);
  });

  it('carries normal and film paper through the full-height canvas under a transparent, borderless header', () => {
    expect(properties(leaf)).toMatchObject({ position: 'relative', background: '#EFECE6' });
    expect(properties(app)['--canvas-bg']).toBe('#EFECE6');
    expect(properties(leaf + ':has(.sb-app-shell.is-film-mode)').background).toBe('#EFE8D5');
    expect(properties(app + ' .sb-app-shell.is-film-mode')['--canvas-bg']).toBe('#EFE8D5');
    expect(properties(leaf + ' > .view-content')).toMatchObject({
      height: '100%', padding: '0 !important', 'margin-top': '0 !important', background: 'transparent', overflow: 'hidden',
    });
    expect(properties(header)).toMatchObject({
      position: 'absolute', top: '0', left: '0', right: '0', height: '44px', padding: '0 10px', 'z-index': '25',
      background: 'transparent !important', 'border-bottom': 'none !important', 'box-shadow': 'none !important',
      'pointer-events': 'none', transition: expect.stringContaining('opacity'),
    });
    expect(properties(header + ' .view-header-title-container')).toMatchObject({
      opacity: '0', 'pointer-events': 'none', visibility: 'hidden',
    });
  });

  it('keeps native controls interactive with warm ink independent of the host theme, except during overlays', () => {
    for (const controls of [' .view-header-nav-buttons', ' .view-actions']) {
      expect(properties(header + controls)['pointer-events']).toBe('auto');
      expect(properties(hidden + controls)['pointer-events']).toBe('none');
    }
    expect(properties(header + ' .clickable-icon')).toMatchObject({
      color: 'rgba(37, 29, 22, 0.58)', background: 'transparent',
    });
    expect(properties(header + ' .clickable-icon:hover').background).toBe('rgba(37, 29, 22, 0.08)');
    expect(properties(hidden)).toMatchObject({ opacity: '0', 'pointer-events': 'none' });
    expect(properties(hidden + ' .clickable-icon')['pointer-events']).toBe('none');
  });

  it('reserves the sides of a single row, contains New board and clears the mobile header and status bar', () => {
    expect(properties(app + ' .sb-topbar')).toMatchObject({
      top: '6px', left: '50%', right: 'auto', transform: 'translateX(-50%)', 'max-width': 'calc(100cqw - 156px)',
      'min-height': '32px', padding: '3px 8px', 'z-index': '30',
    });
    expect(properties(app + ' .sb-newboard-popover')).toMatchObject({
      top: '52px', left: '50%', transform: 'translateX(-50%)', width: 'min(380px, calc(100cqw - 32px))',
    });
    const mobile = properties(app + ' .sb-app-shell.is-mobile .sb-mobile-stream');
    expect(parseFloat(mobile['padding-top'])).toBeGreaterThanOrEqual(44);
    expect(properties(app + ' .sb-hud-right')).toMatchObject({ bottom: '26px', 'padding-bottom': '6px' });
  });

  it('allows horizontal scrolling and moves the zoom pill clear of the toolbar in narrow split leaves', () => {
    function inContainer(selector: string, width: number) {
      return rules.filter(rule => rule.parent?.type === 'atrule' && rule.parent.name === 'container'
        && rule.parent.params === `(max-width: ${width}px)` && rule.selectors.includes(app + ' ' + selector));
    }
    for (const selector of ['.sb-workspace-bar', '.sb-toolbar']) {
      expect(inContainer(selector, 740).some(rule =>
        rule.some(node => node.type === 'decl' && node.prop === 'overflow-x' && node.value === 'auto'),
      )).toBe(true);
    }
    expect(inContainer('.sb-hud-right', 920).some(rule =>
      rule.some(node => node.type === 'decl' && node.prop === 'bottom' && parseFloat(node.value) > 64),
    )).toBe(true);
  });
});

describe('Round 17 · reject unsafe leaf chrome during the build', () => {
  it.each([
    '.view-header {}',
    leaf + ' > .view-header, .workspace-leaf-content[data-type="markdown"] {}',
    '@media (max-width: 800px) { ' + header + ', .view-content {} }',
    leaf + ' + .workspace-leaf-content {}',
    leaf + ':has(.sb-app-shell) ~ .workspace-leaf-content {}',
    '@import "other.css";',
    header + ' { POSITION: FIXED !important }',
    header + String.raw` { pos\69tion: f\69xed }`,
    header + ' { position: var(--external-position, fixed) }',
  ])('rejects %s', css => {
    expect(() => assertScopedLeafChrome(css)).toThrow();
  });
});

describe('Round 17 · rendered StoryboardCanvas framing', () => {
  let host: HTMLElement;
  let root: Root;

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function mount(width: number, height: number, nodeHeight = 260) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(height);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(nodeHeight);
    const board: BoardDocument = {
      ...createBoard({ title: 'Framing', slug: 'framing', updatedAt: '2026-12-20' }),
      items: [{
        id: 'guide', sourceKind: 'other', title: 'A Field Guide to Fable', createdAt: '2026-12-20',
        tags: [], verdict: 'none', x: 100, y: -175, width: 412,
      }],
      judgmentNotes: [{ id: 'note', text: 'Last note', x: 280, y: 1080, width: 300 }],
    };
    const site = { title: 'Library', subtitle: '', author: '', handle: '', bio: '' };
    const adapter = {
      ...defaultWebAdapter,
      loadWorkspace: async () => ({ boards: [board], mode: 'local' as const, site, inbox: [] }),
    };
    host = document.body.appendChild(document.createElement('div'));
    host.className = 'sb-obsidian-root';
    root = createRoot(host);
    await act(async () => root.render(createElement(App, { adapter, disableHashSync: true })));
  }

  // happy-dom has no layout engine. Project the rendered node wrappers through the real camera transform.
  function screenBounds(id: string) {
    const node = host.querySelector<HTMLElement>(`[data-node-wrapper="${id}"]`)!;
    const transform = host.querySelector<HTMLElement>('.sb-world')!.style.transform;
    const [, y, scale] = transform.match(/translate3d\([^,]+, ([-.\d]+)px, 0\) scale\(([.\d]+)\)/)!.map(Number);
    const top = y + parseFloat(node.style.top) * scale;
    return { top, bottom: top + node.offsetHeight * scale, scale };
  }

  it.each([[1440, 900], [1000, 760]])('clears the top row at %i×%i on open, ⌘0 and zoom reset', async (w, h) => {
    await mount(w, h);
    const opening = screenBounds('guide');
    expect(opening.top).toBeGreaterThanOrEqual(76);
    expect(opening.top).toBeCloseTo(80);
    const fit = new KeyboardEvent('keydown', { key: '0', metaKey: true, bubbles: true, cancelable: true });
    await act(async () => { host.querySelector('.sb-canvas-stage')!.dispatchEvent(fit); });
    expect(fit.defaultPrevented).toBe(true);
    const fitted = screenBounds('guide');
    expect(fitted.scale).toBeLessThan(opening.scale);
    expect(fitted.top).toBeGreaterThanOrEqual(76);
    expect(screenBounds('note').bottom).toBeCloseTo(h - 96);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!.click());
    expect(screenBounds('guide').scale).toBeGreaterThan(fitted.scale);
    await act(async () => host.querySelector<HTMLButtonElement>('.sb-zoom-val')!.click());
    expect(screenBounds('guide')).toEqual(fitted);
  });

  it('locates a tall note inside the usable space even when it requires zooming below the manual minimum', async () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: false } as MediaQueryList);
    await mount(1000, 760, 1800);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-note-open="note"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Locate on board"]')!.click());
    const note = screenBounds('note');
    expect(note.top).toBeCloseTo(80);
    expect(note.bottom).toBeCloseTo(760 - 96);
  });

  it('applies the popover and mobile selectors to the live workspace when switching modes', async () => {
    await mount(1000, 760);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="New board"]')!.click());
    expect(host.querySelector('[data-overlay="new-board"] .sb-newboard-popover [aria-label="New board title"]'))
      .not.toBeNull();
    vi.stubGlobal('innerWidth', 390);
    await act(async () => { window.dispatchEvent(new Event('resize')); });
    expect(host.querySelector('.sb-app-shell.is-mobile .sb-mobile-stream[data-mobile-stream]')).not.toBeNull();
  });
});
