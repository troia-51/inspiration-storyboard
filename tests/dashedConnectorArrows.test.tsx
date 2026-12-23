// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { defaultWebAdapter, type WorkspaceAdapter } from '../src/api/storageAdapter';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { updateConnectionStyle } from '../src/core/store';
import { parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import { validateBoardDocument, type Connection } from '../src/core/types';
import {
  INITIAL_INTERACTION_STATE, reconcileInteractionState, resolveCanvasShortcut,
  workspaceInteractionReducer as reduce,
} from '../src/core/workspaceOverlay';
import { boardWithIds, memoryVault, site } from './propertyFixtures';

function edge(style: Connection['style'], label = 'Pair'): Connection {
  return { id: 'pair', fromId: 'source', toId: 'target', label, bend: [15, -35], style };
}

function board(...connections: Connection[]) {
  const b = boardWithIds('source', 'target', 'third');
  b.items.forEach((item, i) => Object.assign(item, { x: 250 * i, width: 180 }));
  return { ...b, connections };
}

function parse(raw: string) {
  const result = parseBoardFromMarkdown(raw);
  if (!result.ok) throw Error(result.error);
  return result.board;
}

describe('updateConnectionStyle', () => {
  it.each([
    ['curved', 'dashed'], ['dashed', 'curved'], [undefined, 'dashed'],
    ['solid', 'curved'], ['solid', 'dashed'],
  ] as const)('changes %s to %s without changing the original board or other edges', (from, to) => {
    const other = { id: 'other', fromId: 'target', toId: 'third' };
    const original = board(other, edge(from));
    const before = structuredClone(original);
    const updated = updateConnectionStyle(original, 'pair', to);
    expect(original).toStrictEqual(before);
    expect(updated).not.toBe(original);
    expect(updated.connections).not.toBe(original.connections);
    expect(updated.connections[0]).toBe(other);
    expect(updated.connections[1]).not.toBe(original.connections[1]);
    expect(updated.connections[1]).toEqual({ ...before.connections[1], style: to });
    expect(validateBoardDocument(updated)).toBe(true);
    expect(parse(serializeBoardToMarkdown(updated))).toEqual(updated);
  });

  it.each([
    ['dashed', 'dashed'], ['curved', 'curved'], [undefined, 'curved'],
  ] as const)('preserves board identity for %s to %s', (from, to) => {
    const original = board(edge(from));
    expect(updateConnectionStyle(original, 'pair', to)).toBe(original);
  });

  it('ignores a missing ID and unsupported styles at runtime', () => {
    const original = board(edge('curved'));
    expect(updateConnectionStyle(original, 'missing', 'dashed')).toBe(original);
    // @ts-expect-error Exercise the runtime guard for an untyped caller.
    expect(updateConnectionStyle(original, 'pair', 'dotted')).toBe(original);
    expect(original.connections).toEqual([edge('curved')]);
  });
});

describe('connector shortcuts and pending sources', () => {
  const ctx = { editable: true, isEditingText: false, overlayKind: 'none' } as const;
  const shiftA = { key: 'A', shiftKey: true };

  it.each(['a', 'A'])('uses Shift, independent of the case of %s', key => {
    for (const shiftKey of [true, false]) {
      expect(resolveCanvasShortcut({ key, shiftKey }, ctx)).toEqual({
        kind: 'action', action: { type: 'TOGGLE_TOOL', tool: shiftKey ? 'connect-dashed' : 'connect', editable: true },
      });
    }
  });

  it('leaves Shift+A unhandled for read-only boards, text, IME and other modifiers', () => {
    expect(resolveCanvasShortcut(shiftA, { ...ctx, editable: false })).toBeNull();
    expect(resolveCanvasShortcut(shiftA, { ...ctx, isEditingText: true })).toBeNull();
    for (const extra of [{ isComposing: true }, { keyCode: 229 }, { metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
      expect(resolveCanvasShortcut({ ...shiftA, ...extra }, ctx)).toBeNull();
    }
  });

  const dashed = reduce(INITIAL_INTERACTION_STATE, { type: 'SET_TOOL', tool: 'connect-dashed' });
  const source = { type: 'SET_CONNECT_FROM', nodeId: 'source' } as const;

  it('clears the pending source when switching either way between arrow tools', () => {
    const pending = reduce(dashed, source);
    expect(pending.connectFromId).toBe('source');
    const curved = reduce(pending, { type: 'TOGGLE_TOOL', tool: 'connect' });
    expect(curved).toMatchObject({ tool: 'connect', connectFromId: null });
    const next = reduce(curved, source);
    expect(next.connectFromId).toBe('source');
    expect(reduce(next, { type: 'TOGGLE_TOOL', tool: 'connect-dashed' })).toEqual(dashed);
  });

  it('takes two Escapes to exit a pending arrow, but read-only mode clears it immediately', () => {
    const pending = reduce(dashed, source);
    const cleared = reduce(pending, { type: 'ESCAPE' });
    expect(cleared).toEqual(dashed);
    expect(reduce(cleared, { type: 'ESCAPE' })).toEqual(INITIAL_INTERACTION_STATE);
    expect(reconcileInteractionState(pending, [board()], false)).toEqual(INITIAL_INTERACTION_STATE);
  });
});

describe('connector arrows in the workspace', () => {
  const path = 'Storyboard/Desk.storyboard.md';
  const dashed = 'button[aria-label="Draw dashed arrow"]';
  const curved = 'button[aria-label="Draw curved arrow"]';
  const banner = '.sb-connect-banner.is-dashed-mode';
  const prompt = 'Click a source card, then a target card (dashed)';
  const toggle = '[data-edge-style-toggle="pair"]';
  let host: HTMLElement;
  let root: Root;
  let vault: ReturnType<typeof memoryVault>;
  let flush: () => Promise<void>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(760);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });

  afterEach(async () => {
    try {
      await act(async () => root.unmount());
    } finally {
      host.remove();
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  async function mount(b = board(), adapter?: WorkspaceAdapter) {
    vault = memoryVault(path, b);
    const pane = adapter ?? vault.pane();
    await act(async () => root.render(
      <App adapter={pane} disableHashSync onRegisterFlush={fn => { flush = fn; }} />,
    ));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    return pane;
  }

  async function saved() {
    await act(flush);
    return parse(vault.files.get(path)!).connections;
  }
  function one(selector: string) {
    const el = host.querySelector<HTMLElement>(selector);
    if (!el) throw Error('Missing ' + selector);
    return el;
  }
  const stage = () => one('.sb-canvas-stage');
  const click = (selector: string) => act(async () => one(selector).click());
  const dispatch = (target: EventTarget, event: Event) => act(async () => { target.dispatchEvent(event); });
  const pointer = (selector: string, type: string) => dispatch(one(selector), new PointerEvent(type, {
    button: 0, pointerId: 11, isPrimary: true, bubbles: true, cancelable: true,
  }));
  async function tapCard(id: string) {
    const selector = `[data-node-id="${id}"]`;
    await pointer(selector, 'pointerdown');
    await pointer(selector, 'pointerup');
    await click(selector);
    expect(one('.sb-app-shell').dataset.overlay).toBe('none');
  }
  async function key(key: string, init: KeyboardEventInit = {}, target: EventTarget = one('.sb-app-shell')) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    // Some DOM implementations ignore legacy and composition fields in KeyboardEventInit.
    if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: init.keyCode });
    if (init.isComposing !== undefined) Object.defineProperty(event, 'isComposing', { value: init.isComposing });
    await dispatch(target, event);
    return event;
  }
  function expectPath(id: string, dashed: boolean) {
    expect(one(`[data-edge-id="${id}"] .sb-edge-path`).classList.contains('is-dashed')).toBe(dashed);
  }
  async function expectSelected(connection: Connection) {
    const isDashed = connection.style === 'dashed';
    expectPath(connection.id, isDashed);
    expect(one(toggle).getAttribute('aria-pressed')).toBe(String(isDashed));
    expect(await saved()).toEqual([connection]);
  }

  it('draws a dashed arrow and persists undo and redo', async () => {
    await mount();
    await click(dashed);
    expect(stage().matches('.tool-connect-dashed')).toBe(true);
    expect(one(banner).textContent).toBe(prompt);
    await tapCard('source');
    expect(one(banner).textContent).toBe('Click a target card to connect with dashed arrow (Esc to cancel)');
    expect(await saved()).toEqual([]);
    await tapCard('target');
    expect(one('.sb-action-status').textContent).toBe('Connected with dashed arrow!');
    expect(stage().matches('.tool-select')).toBe(true);
    expect(host.querySelector('.sb-connect-banner, .is-connect-source')).toBeNull();
    const created = await saved();
    expect(created).toMatchObject([{ fromId: 'source', toId: 'target', style: 'dashed' }]);
    expectPath(created[0].id, true);

    await key('z', { metaKey: true });
    expect(host.querySelector('.sb-edge-path')).toBeNull();
    expect(await saved()).toEqual([]);
    await key('Z', { metaKey: true, shiftKey: true });
    expect(await saved()).toEqual(created);
    expectPath(created[0].id, true);
  });

  it('keeps an existing curve without a success toast, save or undo entry on a duplicate dashed arrow', async () => {
    const existing = edge('curved');
    const pane = await mount(board(existing));
    const save = vi.spyOn(pane, 'saveBoard');
    await click(dashed);
    await tapCard('source');
    await tapCard('target');

    expect(stage().matches('.tool-select')).toBe(true);
    expectPath(existing.id, false);
    expect(host.textContent).not.toContain('Connected with dashed arrow');
    expect(await saved()).toEqual([existing]);
    expect(save).not.toHaveBeenCalled();
    expect(one('button[aria-label="Undo sketch"]').hasAttribute('disabled')).toBe(true);
  });

  it('draws a curved arrow alongside a saved dashed arrow', async () => {
    const existing = edge('dashed');
    await mount(board(existing));
    await click(curved);
    expect(stage().matches('.tool-connect')).toBe(true);
    await tapCard('target');
    await tapCard('third');
    expect(stage().matches('.tool-select')).toBe(true);
    const both = await saved();
    expect(both).toMatchObject([existing, { fromId: 'target', toId: 'third', style: 'curved' }]);
    expectPath(existing.id, true);
    expectPath(both[1].id, false);
  });

  it('clears the source on first Escape and leaves the dashed tool on second Escape', async () => {
    await mount();
    await click(dashed);
    await tapCard('source');
    expect(one('[data-node-id="source"]').matches('.is-connect-source')).toBe(true);
    await key('Escape');
    expect(host.querySelector('.is-connect-source')).toBeNull();
    expect(one(banner).textContent).toBe(prompt);
    expect(stage().matches('.tool-connect-dashed')).toBe(true);
    await key('Escape');
    expect(stage().matches('.tool-select')).toBe(true);
    expect(host.querySelector(banner)).toBeNull();
    expect(await saved()).toEqual([]);
  });

  it.each(['Pair', ''])('toggles and saves both styles on a connection with label "%s"', async label => {
    await mount(board(edge('curved', label)));
    expect(host.querySelector(toggle)).toBeNull();
    await pointer('[data-edge-hit="pair"]', 'pointerdown');
    await expectSelected(edge('curved', label));
    await click(toggle);
    await expectSelected(edge('dashed', label));
    await click(toggle);
    await expectSelected(edge('curved', label));
  });

  it('removes ghost actions from a selected unlabeled edge and leaves its bend handle accessible', async () => {
    await mount(board(edge('curved', '')));
    const remove = '[aria-label="Delete connection"]';
    const hit = '[data-edge-hit="pair"]';
    expect(one(remove).closest('.sb-edge-ghost-actions')).not.toBeNull();
    await pointer(hit, 'pointerdown');

    expect(host.querySelector('.sb-edge-ghost-actions')).toBeNull();
    expect(host.querySelectorAll(remove)).toHaveLength(1);
    expect(one(remove).closest('.sb-edge-selected-capsule')).not.toBeNull();

    const before = one(hit).getAttribute('d');
    await pointer('[data-edge-bend-handle="pair"]', 'pointerdown');
    await dispatch(window, new PointerEvent('pointermove', {
      pointerId: 11, isPrimary: true, buttons: 1, clientX: 80, clientY: 60,
    }));
    expect(one(hit).getAttribute('d')).not.toBe(before);
    await dispatch(window, new PointerEvent('pointercancel', { pointerId: 11 }));
  });

  it.each([
    ['Enter', 'Enter'], ['Space', ' '],
  ])('activates the focused style toggle with %s without editing or panning', async (code, value) => {
    await mount(board(edge('curved')));
    await pointer('[data-edge-hit="pair"]', 'pointerdown');
    const button = one(toggle);
    button.focus();
    expect(document.activeElement).toBe(button);

    const bubbled = vi.fn();
    window.addEventListener('keydown', bubbled);
    try {
      const down = await key(value, { code }, button);
      expect(bubbled).not.toHaveBeenCalled();
      expect(down.defaultPrevented).toBe(false);
      expect(host.querySelector('.sb-edge-input')).toBeNull();
      expect(stage().matches('.tool-pan')).toBe(false);
    } finally {
      window.removeEventListener('keydown', bubbled);
    }

    // happy-dom needs an explicit click at the browser's normal activation point.
    if (code === 'Enter') await click(toggle);
    const up = new KeyboardEvent('keyup', { key: value, code, bubbles: true, cancelable: true });
    await dispatch(button, up);
    if (code === 'Space') {
      expect(up.defaultPrevented).toBe(false);
      await click(toggle);
    }
    await expectSelected(edge('dashed'));
    expect(host.querySelector('.sb-edge-input')).toBeNull();
    expect(stage().matches('.tool-pan')).toBe(false);
  });

  it.each([
    ['solid', 'dashed'], ['curved', 'dashed'], ['dashed', 'curved'],
  ] as const)('undoes and redoes a switch from %s to %s in the canvas and Markdown', async (from, to) => {
    await mount(board(edge(from)));
    await pointer('[data-edge-hit="pair"]', 'pointerdown');
    await click(toggle);
    await expectSelected(edge(to));
    await key('z', { metaKey: true });
    await expectSelected(edge(from));
    await key('Z', { metaKey: true, shiftKey: true });
    await expectSelected(edge(to));
  });

  it('keeps the dashed arrow tool active when Shift+A repeats', async () => {
    await mount();
    one('.sb-app-shell').focus();
    await key('A', { shiftKey: true });
    expect(stage().matches('.tool-connect-dashed')).toBe(true);
    await key('A', { shiftKey: true, repeat: true });
    expect(stage().matches('.tool-connect-dashed')).toBe(true);
  });

  it('handles Shift+A only in its own shell, outside composition and text editing', async () => {
    await mount();
    const shell = one('.sb-app-shell');
    shell.focus();
    for (const extra of [{ isComposing: true }, { keyCode: 229 }]) {
      const event = await key('A', { shiftKey: true, ...extra });
      expect(event).toMatchObject(extra);
      expect(event.defaultPrevented).toBe(false);
      expect(stage().matches('.tool-select')).toBe(true);
    }
    const input = shell.appendChild(document.createElement('input'));
    input.focus();
    expect((await key('A', { shiftKey: true }, input)).defaultPrevented).toBe(false);
    expect(stage().matches('.tool-select')).toBe(true);
    const sibling = host.appendChild(document.createElement('button'));
    sibling.focus();
    expect((await key('A', { shiftKey: true }, sibling)).defaultPrevented).toBe(false);
    expect(stage().matches('.tool-select')).toBe(true);
    expect((await key('A', { shiftKey: true }, document.body)).defaultPrevented).toBe(false);
    expect(stage().matches('.tool-select')).toBe(true);
    expect(document.activeElement).toBe(sibling);

    shell.focus();
    expect((await key('A', { shiftKey: true })).defaultPrevented).toBe(true);
    expect(stage().matches('.tool-connect-dashed')).toBe(true);
    expect((await key('a', { shiftKey: true })).defaultPrevented).toBe(true);
    expect(stage().matches('.tool-select')).toBe(true);
  });

  it('uses only Obsidian tooltips on the toolbar and the selected connection', async () => {
    await mount(board(edge('curved')));
    await pointer('[data-edge-hit="pair"]', 'pointerdown');
    for (const [selector, name] of [[dashed, 'Draw dashed arrow'], [toggle, 'Switch to dashed arrow']]) {
      const button = one(selector);
      expect(button.getAttribute('aria-label')).toBe(name);
      expect(button.getAttribute('data-tooltip-position')).toBe('top');
      expect(button.matches('[title], [data-tip]')).toBe(false);
    }
  });

  it('renders dashed connections on a public board without edit controls or shortcuts', async () => {
    const published = board(edge('dashed'));
    await mount(published, {
      ...defaultWebAdapter, loadWorkspace: async () => ({ site, boards: [published], mode: 'public', inbox: [] }),
    });
    expectPath('pair', true);
    expect(host.querySelector(`${dashed}, ${curved}, [data-edge-style-toggle], [data-edge-hit]`)).toBeNull();
    expect((await key('A', { shiftKey: true })).defaultPrevented).toBe(false);
    expect(stage().matches('.tool-select')).toBe(true);
  });
});
