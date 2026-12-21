// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { defaultWebAdapter } from '../src/api/storageAdapter';
import * as rubberHose from '../src/core/rubberHoseBridge';
import {
  clampInspectorZoom, findLinkedSourceItem, formatZoomPercent, INSPECTOR_ZOOM_STEP, stepInspectorZoom,
} from '../src/core/noteInspector';
import { createBoard } from '../src/core/store';
import type { BoardDocument } from '../src/core/types';

function board(): BoardDocument {
  const box = { x: 0, y: 0, width: 300 };
  return {
    ...createBoard({ title: 'Notes', slug: 'notes', updatedAt: '2026-12-20' }),
    items: [
      { ...box, id: 'shot', sourceKind: 'screenshot', title: 'Screenshot', tags: [], createdAt: '2026-12-20',
        verdict: 'none', screenshotData: { imageAsset: 'shot.png' } },
      { ...box, id: 'post', x: 400, sourceKind: 'other', title: 'Post', tags: [], createdAt: '2026-12-20',
        verdict: 'none', description: 'A long read' },
    ],
    judgmentNotes: [{ ...box, id: 'pink', x: 800, text: 'A margin note' }],
    aiNotes: [{
      ...box, id: 'blue', x: 400, y: 400, sourceItemId: 'post', commentary: 'First\n\nSecond',
      breakdown: { sourceKind: 'other', keyTakeaway: 'Idea', tradeoff: 'Cost', whenToUse: 'Now' },
    }],
    connections: [
      { id: 'one', fromId: 'pink', toId: 'blue' },
      { id: 'two', fromId: 'shot', toId: 'pink' },
      { id: 'three', fromId: 'shot', toId: 'blue' },
    ],
  };
}

describe('Inspector helpers', () => {
  it('bounds the scale and rounds steps and labels without floating point drift', () => {
    expect(clampInspectorZoom(NaN)).toBe(1);
    expect(stepInspectorZoom(0.85, -INSPECTOR_ZOOM_STEP)).toBe(0.75);
    expect(stepInspectorZoom(1.75, INSPECTOR_ZOOM_STEP)).toBe(1.8);
    expect(stepInspectorZoom(1.15, INSPECTOR_ZOOM_STEP)).toBe(1.3);
    expect(formatZoomPercent(1.149999)).toBe('115%');
  });

  it('prefers the direct source, skips adjacent notes and resolves either edge direction', () => {
    const b = board();
    expect(findLinkedSourceItem(b, 'ai', 'blue')).toBe(b.items[1]);
    expect(findLinkedSourceItem(b, 'judgment', 'pink')).toBe(b.items[0]);
    b.aiNotes[0].sourceItemId = 'missing';
    b.connections[2] = { id: 'three', fromId: 'blue', toId: 'shot' };
    expect(findLinkedSourceItem(b, 'ai', 'blue')).toBe(b.items[0]);
    expect(findLinkedSourceItem(b, 'ai', 'pink')).toBeNull();
    expect(findLinkedSourceItem({ ...b, items: [] }, 'judgment', 'pink')).toBeNull();
  });
});

describe('Round 16 · reading and editing on the board', () => {
  let host: HTMLElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function render(mode: 'local' | 'public' = 'local') {
    const saveBoard = vi.fn(async (b: BoardDocument) => b);
    const site = { title: 'Studio', subtitle: '', author: '', handle: '', bio: '' };
    const adapter = {
      ...defaultWebAdapter, saveBoard, resolveAssetUrl: (name: string) => 'app://vault/' + name,
      loadWorkspace: async () => ({ boards: [board()], mode, site, inbox: [] }),
    };
    await act(async () => root.render(createElement(App, { adapter })));
    return saveBoard;
  }

  function one(selector: string) {
    const nodes = host.querySelectorAll<HTMLElement>(selector);
    expect(nodes, selector).toHaveLength(1);
    return nodes[0];
  }
  const click = (selector: string) => act(async () => one(selector).click());
  async function key(key: string, mods: KeyboardEventInit = {}, target = document.activeElement) {
    const event = new KeyboardEvent('keydown', { key, ...mods, bubbles: true, cancelable: true });
    await act(async () => { (target ?? document.body).dispatchEvent(event); });
    return event.defaultPrevented;
  }
  const type = (value: string) => act(async () => {
    const input = one('.sb-note-inspector-input');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  function pointer(type: string, x: number, target: EventTarget = window, y = 10) {
    return act(async () => {
      target.dispatchEvent(new PointerEvent(type, {
        pointerId: 1, button: 0, isPrimary: true, clientX: x, clientY: y, bubbles: true, cancelable: true,
      }));
    });
  }
  const overlay = () => one('.sb-app-shell').dataset.overlay;
  const inspector = '[data-note-inspector]';
  const drawer = '[data-evidence-drawer]';
  const lightbox = '[data-image-lightbox]';
  const percent = (selector: string) => one(selector + ' .sb-zoom-reset').textContent;
  function setupViewport() {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(160);
  }
  function camera() {
    const transform = one('.sb-world').style.transform;
    const [, x, y, scale] = transform.match(/translate3d\(([-.\d]+)px, ([-.\d]+)px, 0\) scale\(([.\d]+)\)/)!.map(Number);
    return { x, y, scale };
  }

  it('opens at 4px, keeps typing live, respects composition and restores keyboard focus', async () => {
    await render();
    await pointer('pointerdown', 100, one('.sb-judgment-input'));
    await pointer('pointerup', 104);
    expect(overlay()).toBe('note');
    const input = one('.sb-note-inspector-input');
    expect(document.activeElement === input).toBe(true);
    for (const group of [one(inspector), one('.sb-note-inspector-dock'), one('.sb-zoom-dock-group')]) {
      expect(group.hasAttribute('aria-label')).toBe(false);
      expect(document.getElementById(group.getAttribute('aria-labelledby')!)?.textContent).toBeTruthy();
    }
    for (const button of one(inspector).querySelectorAll('button')) {
      expect(button.title).toBeTruthy();
      expect(button.title).toBe(button.getAttribute('aria-label'));
    }
    await type('Current draft');
    expect((one('.sb-judgment-input') as HTMLTextAreaElement).value).toBe('Current draft');
    for (const char of ['0', '=', '+', '-']) expect(await key(char)).toBe(false);
    expect(await key('=', { metaKey: true })).toBe(true);
    expect(percent(inspector)).toBe('115%');
    await key('-', { ctrlKey: true });
    expect(percent(inspector)).toBe('100%');
    await act(async () => { input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); });
    expect(await key('Escape')).toBe(false);
    expect(overlay()).toBe('note');
    await act(async () => { input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })); });
    await key('Escape');
    expect(overlay()).toBe('none');
    expect(document.activeElement === one('[data-node-id="pink"]')).toBe(true);
  });

  it.each(['.sb-judgment-input', '.sb-ai-prose p:first-child'])('ignores the trailing click of a drag from %s', async selector => {
    const save = await render();
    await pointer('pointerdown', 100, one(selector));
    await pointer('pointermove', 180);
    expect(host.querySelector('[data-note-open]')).toBeNull();
    await pointer('pointerup', 103);
    await click(selector);
    expect(overlay()).toBe('none');
    expect(save).toHaveBeenCalledOnce();
  });

  it('reparents from the text surface and opens the new source on the next tap', async () => {
    setupViewport();
    const save = await render();
    const { x, y, scale } = camera();
    await pointer('pointerdown', x + 850 * scale, one('.sb-judgment-input'), y + 40 * scale);
    await pointer('pointermove', x + 450 * scale, window, y + 40 * scale);
    await pointer('pointerup', x + 450 * scale, window, y + 40 * scale);
    await click('.sb-judgment-note');
    expect(overlay()).toBe('none');
    expect(save.mock.calls[0][0].judgmentNotes[0].sourceItemId).toBe('post');
    await pointer('pointerdown', 400, one('.sb-judgment-input'));
    await pointer('pointerup', 400);
    await click('.sb-note-link');
    expect(one('.sb-tear-title').textContent).toBe('Post');
  });

  it.each(['pink', 'blue'])('animates Locate on board to the measured centre of %s', async id => {
    setupViewport();
    await render();
    const initial = camera();
    await click(id === 'pink' ? '.sb-judgment-input' : '[data-note-open="blue"]');
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    await click('.sb-note-locate');
    expect(overlay()).toBe('none');
    const start = performance.now();
    await act(async () => frames.shift()!(start + 100));
    const midway = camera();
    expect(midway.scale).toBeGreaterThan(initial.scale);
    await act(async () => frames.shift()!(start + 350));
    const { x, y, scale } = camera();
    const b = board();
    const note = id === 'pink' ? b.judgmentNotes[0] : b.aiNotes[0];
    expect(scale).toBeGreaterThan(midway.scale);
    expect(x + (note.x + note.width / 2) * scale).toBeCloseTo(600);
    expect(y + (note.y + 160 / 2) * scale).toBeCloseTo((80 + 800 - 96) / 2);
  });

  it('requires explicit AI edit and save and keeps the structured breakdown intact', async () => {
    const save = await render();
    await click('.sb-ai-prose p:first-child');
    expect(host.querySelector(inspector + ' textarea')).toBeNull();
    expect(one('.sb-note-breakdown').querySelectorAll('dd')).toHaveLength(3);
    expect(one(inspector).querySelectorAll('p')).toHaveLength(2);
    await click('[aria-label="Edit AI commentary"]');
    await type('Draft');
    expect(one('.sb-ai-prose').textContent).toBe('FirstSecond');
    await key('Escape');
    expect(save).not.toHaveBeenCalled();
    expect(document.activeElement === one('[data-note-open="blue"]')).toBe(true);
    await click('[data-note-open="blue"]');
    await click('[aria-label="Edit AI commentary"]');
    await type('Revised');
    await click('[aria-label="Save AI commentary"]');
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0][0].aiNotes[0]).toEqual({ ...board().aiNotes[0], commentary: 'Revised' });
    expect(one('.sb-ai-prose').textContent).toBe('Revised');
    expect(one('.sb-note-breakdown > div:first-child dd').textContent).toBe('Idea');
    await click('.sb-note-link');
    expect(overlay()).toBe('evidence');
    expect(one('.sb-tear-title').textContent).toBe('Post');
  });

  it('keeps Tab in the note and leaves shortcuts in a neighbouring pane alone', async () => {
    await render();
    await click('[data-note-open="blue"]');
    await key('Tab', { shiftKey: true });
    expect(document.activeElement === one('.sb-note-locate')).toBe(true);
    await key('Tab');
    expect(document.activeElement === one('.sb-note-link')).toBe(true);
    const outside = host.appendChild(document.createElement('input'));
    outside.focus();
    expect(await key('=', { metaKey: true })).toBe(false);
    expect(await key('Escape')).toBe(false);
    expect(percent(inspector)).toBe('100%');
    expect(document.activeElement === outside).toBe(true);
  });

  it('opens both note kinds read-only in the mobile stream even for a local board', async () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(400);
    const save = await render();
    for (const [selector, kind] of [
      ['.sb-judgment-text', 'judgment'],
      ['.sb-mobile-entry:first-child .sb-ai-note', 'ai'],
    ]) {
      await click(selector);
      expect(one(inspector).dataset.noteKind).toBe(kind);
      expect(one(inspector).querySelector('textarea, [data-note-remove], .sb-note-locate, [aria-label="Edit AI commentary"]')).toBeNull();
      await click('[aria-label="Zoom in"]');
      expect(percent(inspector)).toBe('115%');
      await key('Escape');
      expect(overlay()).toBe('none');
    }
    expect(save).not.toHaveBeenCalled();
  });

  it.each(['pink', 'blue'])('removes %s, keeps undo in this pane and restores all edges', async id => {
    const save = await render();
    if (id === 'pink') {
      await click('[data-note-peel="pink"]');
    } else {
      await click('[data-note-open="blue"]');
      await click('[data-note-remove]');
    }
    expect(overlay()).toBe('none');
    expect(document.activeElement === one('.sb-app-shell')).toBe(true);
    expect(host.querySelector(`[data-node-id="${id}"]`)).toBeNull();
    await key('z', { metaKey: true });
    expect(save.mock.calls.at(-1)?.[0].connections).toEqual(board().connections);
    expect(one(`[data-node-id="${id}"]`)).toBeTruthy();
  });

  it('keeps the drawer, lightbox and board zoom independent and handles Escape one layer at a time', async () => {
    await render();
    const camera = one('.sb-world').style.transform;
    await click('.sb-judgment-note');
    await click('.sb-note-link');
    await key('=', { ctrlKey: true });
    expect(percent(drawer)).toBe('115%');
    const plate = one('.sb-tear-gallery.count-1 button');
    await click('.sb-tear-plate img');
    expect(one(lightbox + ' img').getAttribute('src')).toBe('app://vault/shot.png');
    await click(lightbox + ' img');
    expect(percent(lightbox)).toBe('175%');
    await click(lightbox + ' img');
    expect(percent(lightbox)).toBe('100%');
    await key('+', { metaKey: true });
    await key('2');
    expect(percent(lightbox)).toBe('115%');
    expect(one('[data-pos="0"]').dataset.deckCard).toBe('source');
    await key('0', { metaKey: true });
    expect(percent(lightbox)).toBe('100%');
    await key('Escape');
    expect(host.querySelector(lightbox)).toBeNull();
    expect(document.activeElement === plate).toBe(true);
    expect(percent(drawer)).toBe('115%');
    await key('0', { ctrlKey: true });
    expect(percent(drawer)).toBe('100%');
    await key('Escape');
    expect(overlay()).toBe('none');
    expect(one('.sb-world').style.transform).toBe(camera);
  });

  it('provides selectable read-only prose, bounded zoom and no edit controls', async () => {
    const save = await render('public');
    await click('.sb-judgment-text');
    expect(one('.sb-note-inspector-prose').textContent).toBe('A margin note');
    expect(host.querySelector('textarea, [data-note-remove]')).toBeNull();
    for (let i = 0; i < 8; i++) await key('+');
    expect(percent(inspector)).toBe('180%');
    expect(one(inspector + ' [aria-label="Zoom in"]').hasAttribute('disabled')).toBe(true);
    await click('.sb-zoom-reset');
    expect(percent(inspector)).toBe('100%');
    await key('-');
    await key('-');
    expect(percent(inspector)).toBe('75%');
    expect(one(inspector + ' [aria-label="Zoom out"]').hasAttribute('disabled')).toBe(true);
    await click('.sb-overlay-backdrop');
    await click('[data-note-open="blue"]');
    expect(host.querySelector('[data-note-remove], [aria-label="Edit AI commentary"]')).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });
});
