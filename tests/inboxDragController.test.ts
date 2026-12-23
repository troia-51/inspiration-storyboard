// @vitest-environment happy-dom
import { act, createElement, type PointerEvent as ReactPointerEvent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useInboxDragController } from '../src/components/useInboxDragController';
import type { InboxItem } from '../src/core/types';

const item: InboxItem = {
  id: 'clip', title: 'Clip', sourceKind: 'other', tags: [], createdAt: '2026-12-20T00:00:00Z',
};
const panel = new DOMRect(100, 90, 200, 140);
let shell: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  shell = document.body.appendChild(document.createElement('div'));
  root = createRoot(shell);
});

afterEach(async () => {
  await act(async () => root.unmount());
  shell.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount() {
  const bounds = vi.spyOn(shell, 'getBoundingClientRect').mockReturnValue(new DOMRect(80, 50, 800, 500));
  const clientToWorld = vi.fn(() => ({ x: 350.6, y: -41.3 }));
  const onPromote = vi.fn(async () => {});
  const options: Parameters<typeof useInboxDragController>[0] = {
    appShellRef: { current: shell }, canvasActionsRef: { current: { clientToWorld } },
    activeBoardId: 'desk', overlayKind: 'inbox', editable: true, isMobile: false, busy: false, onPromote,
  };
  function Pocket() {
    const { inboxDrag, startInboxDrag, handlePinClick } = useInboxDragController(options);
    return createElement('div', {
      onPointerDown: (event: ReactPointerEvent) => startInboxDrag(item, event, panel),
    },
    createElement('button', { className: 'sb-pocket-pin', onClick: () => handlePinClick(item.id) }),
    inboxDrag && createElement('div', { 'data-ghost': inboxDrag.item.id, ref: inboxDrag.attachGhost }));
  }
  const render = (changes: Partial<typeof options> = {}) => act(async () => {
    Object.assign(options, changes);
    root.render(createElement(Pocket));
  });
  await render();
  const row = shell.firstElementChild as HTMLElement;
  const pin = row.querySelector('button')!;
  const capture = vi.fn();
  const release = vi.fn();
  Object.assign(row, { setPointerCapture: capture, hasPointerCapture: () => true, releasePointerCapture: release });
  const ghost = () => shell.querySelector<HTMLElement>('[data-ghost]');
  const down = (target = row) => pointer('pointerdown', 140, 120, 7, target);
  return { bounds, clientToWorld, onPromote, render, row, pin, capture, release, ghost, down };
}

async function pointer(type: string, clientX: number, clientY: number, pointerId = 7, target: EventTarget = window) {
  const event = new PointerEvent(type, {
    clientX, clientY, pointerId, pointerType: 'mouse', isPrimary: true, bubbles: true, cancelable: true,
  });
  await act(async () => { target.dispatchEvent(event); });
  return event.defaultPrevented;
}

async function escape(target: EventTarget, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init });
  await act(async () => { target.dispatchEvent(event); });
  return event.defaultPrevented;
}

describe('useInboxDragController', () => {
  it('starts a row drag at six pixels and positions the same ghost relative to the live shell', async () => {
    const { down, capture, release, ghost, bounds, onPromote, clientToWorld } = await mount();
    await down();
    expect(await pointer('pointermove', 320, 320, 8)).toBe(false);
    expect(await pointer('pointermove', 144, 124)).toBe(false);
    expect(ghost()).toBeNull();
    expect(capture).not.toHaveBeenCalled();
    expect(await pointer('pointermove', 146, 120)).toBe(true);
    expect(capture.mock.calls).toEqual([[7]]);
    const preview = ghost()!;
    expect(preview.dataset.ghost).toBe('clip');
    expect([preview.style.left, preview.style.top]).toEqual(['66px', '70px']);
    bounds.mockReturnValue(new DOMRect(100, 80, 800, 500));
    await pointer('pointermove', 420, 340);
    await pointer('pointerup', 490, 350, 8);
    expect(ghost()).toBe(preview);
    expect([preview.style.left, preview.style.top]).toEqual(['320px', '260px']);
    await pointer('pointerup', 600, 410);
    expect(ghost()).toBeNull();
    expect(release.mock.calls).toEqual([[7]]);
    expect(clientToWorld.mock.calls).toEqual([[600, 410]]);
    expect(onPromote.mock.calls).toEqual([['clip', { x: 161, y: -151 }]]);
  });

  it('keeps six pixels on Pin clickable and suppresses just the trailing click after a longer drag', async () => {
    const { down, pin, ghost, onPromote } = await mount();
    await down(pin);
    await pointer('pointermove', 146, 120);
    expect(ghost()).toBeNull();
    await pointer('pointerup', 146, 120);
    await act(async () => pin.click());
    expect(onPromote.mock.calls).toEqual([['clip']]);
    await down(pin);
    await pointer('pointermove', 147, 120);
    expect(ghost()).not.toBeNull();
    await pointer('pointerup', 440, 320);
    await act(async () => pin.click());
    expect(onPromote.mock.calls).toEqual([['clip'], ['clip', { x: 161, y: -151 }]]);
    await act(async () => pin.click());
    expect(onPromote).toHaveBeenLastCalledWith('clip');
    expect(onPromote).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['inside the panel', 160, 105], ['on the panel edge', 300, 150], ['outside the shell', 881, 250],
  ] as const)('discards a drop %s without projecting or accepting a synthetic Pin click', async (_, x, y) => {
    const { down, pin, ghost, onPromote, clientToWorld } = await mount();
    await down(pin);
    await pointer('pointermove', 440, 320);
    expect(ghost()).not.toBeNull();
    await pointer('pointerup', x, y);
    await act(async () => pin.click());
    expect(ghost()).toBeNull();
    expect(clientToWorld).not.toHaveBeenCalled();
    expect(onPromote).not.toHaveBeenCalled();
  });

  it('reserves Escape for the owning shell and leaves both IME signals alone', async () => {
    const { down, row, ghost, onPromote } = await mount();
    const sibling = document.body.appendChild(document.createElement('input'));
    try {
      await down();
      await pointer('pointermove', 440, 320);
      expect(await escape(sibling)).toBe(false);
      expect(await escape(row, { isComposing: true })).toBe(false);
      expect(await escape(row, { keyCode: 229 })).toBe(false);
      expect(ghost()).not.toBeNull();
      expect(await escape(row)).toBe(true);
      expect(ghost()).toBeNull();
      expect(await escape(row)).toBe(false);
      await pointer('pointerup', 440, 320);
      expect(onPromote).not.toHaveBeenCalled();
    } finally {
      sibling.remove();
    }
  });

  it.each(['blur', 'pointercancel', 'unmount', 'board', 'overlay', 'editable', 'mobile', 'busy'])(
    'releases capture once on %s and ignores a late pointerup', async reason => {
      const { down, render, ghost, release, onPromote } = await mount();
      await down();
      await pointer('pointermove', 440, 320);
      await pointer('pointercancel', 440, 320, 8);
      expect(ghost()).not.toBeNull();
      switch (reason) {
        case 'blur': await act(async () => { window.dispatchEvent(new Event('blur')); }); break;
        case 'pointercancel': await pointer('pointercancel', 440, 320); break;
        case 'unmount': await act(async () => root.render(null)); break;
        case 'board': await render({ activeBoardId: 'other' }); break;
        case 'overlay': await render({ overlayKind: 'none' }); break;
        case 'editable': await render({ editable: false }); break;
        case 'mobile': await render({ isMobile: true }); break;
        case 'busy': await render({ busy: true }); break;
      }
      expect(ghost()).toBeNull();
      await pointer('pointerup', 440, 320);
      expect(release.mock.calls).toEqual([[7]]);
      expect(onPromote).not.toHaveBeenCalled();
    },
  );
});
