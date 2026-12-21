// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { defaultWebAdapter, type WorkspaceAdapter } from '../src/api/storageAdapter';
import { INBOX_REACTION_KINDS } from '../src/core/characterCast';
import type { HoseTabsElement, HoseToastElement } from '../src/core/rubberHoseBridge';
import { createBoard, promoteInboxItemToBoard } from '../src/core/store';
import type { InboxItem } from '../src/core/types';

const date = '2026-12-21T00:00:00.000Z';
const link = (id: string): InboxItem => ({
  id, title: id, sourceKind: 'other', tags: [], createdAt: date, url: 'https://example.org/' + id,
});
let host: HTMLElement;
let root: Root;

beforeAll(() => {
  // Register the shipped controls. Only the canvas paint loop is idle.
  for (const kind of INBOX_REACTION_KINDS) {
    const script = readFileSync(`public/rubber-hose-ui/${kind}.js`, 'utf8');
    new Function('requestAnimationFrame', script)(() => 1);
  }
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function one<T extends HTMLElement = HTMLElement>(selector: string): T {
  const matches = host.querySelectorAll<T>(selector);
  expect(matches.length, selector).toBe(1);
  return matches[0];
}
const click = (selector: string) => act(async () => one(selector).click());
const openInbox = () => click('.sb-tool-inbox');
const pressKey = (key: string, metaKey = false) => act(async () => {
  one('.sb-app-shell').dispatchEvent(new KeyboardEvent('keydown', { key, metaKey, bubbles: true }));
});
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const input = () => one<HTMLInputElement>('#sb-url-input');
const toast = () => one<HoseToastElement>('.sb-hose-toast-dock hose-toast');
const leftDock = () => one('.sb-hose-toast-dock[data-dock-anchor="left"]');
const rightDock = () => one('.sb-hose-toast-dock[data-dock-anchor="right"]');

async function mount(inbox: InboxItem[] = []) {
  let board = createBoard({ slug: 'desk', title: 'Desk', updatedAt: date });
  const add = (item: InboxItem) => {
    inbox = [item, ...inbox];
    return item;
  };
  const adapter = {
    ...defaultWebAdapter,
    loadWorkspace: async () => ({
      mode: 'local' as const, boards: [board], inbox,
      site: { title: 'Desk', subtitle: '', author: '', handle: '', bio: '' },
    }),
    saveBoard: async next => (board = next),
    captureUrl: vi.fn(async (url: string) => add(link(new URL(url).pathname.slice(1)))),
    pasteImage: vi.fn(async () => add({ ...link('shot'), sourceKind: 'screenshot' })),
    promoteInbox: vi.fn(async (id: string, _boardId: string, x: number, y: number) => {
      if (!inbox.some(item => item.id === id)) throw new Error('Inbox item not found');
      ({ board, inbox } = promoteInboxItemToBoard(inbox, board, id, { x, y }));
      return { board, inbox };
    }),
    resolveVaultNoteLink: async () => ({
      ok: true as const, snapshot: { path: 'Study.md', title: 'Study', tags: [] },
    }),
  } satisfies WorkspaceAdapter;
  await act(async () => root.render(createElement(App, { adapter, disableHashSync: true })));
  return { adapter, show: vi.spyOn(toast(), 'show') };
}

async function submit(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('.sb-pocket-add');
}

async function captureUntilToast() {
  for (let i = 0; i < INBOX_REACTION_KINDS.length; i++) {
    await submit('https://example.org/link-' + i);
    if (activeReaction() === toast()) return;
  }
  throw new Error('No toast in a full cycle');
}

function paste(text: string, files: File[] = []) {
  return act(async () => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.assign(event, { clipboardData: { files, getData: () => text } });
    one('.sb-canvas-stage').dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
}

// The toast host is permanent. Its shadow dismiss button is active only during a toast.
function activeReaction(dock = rightDock()) {
  if (toast().shadowRoot!.querySelector('button.up')) {
    expect(dock.querySelector('.sb-hose-mascot-pop')).toBeNull();
    return toast();
  }
  const pop = one('.sb-hose-mascot-pop');
  const actor = one('.sb-hose-mascot-actor > :only-child');
  expect(actor.localName).toBe('hose-' + pop.dataset.mascotKind);
  expect(pop.hasAttribute('inert')).toBe(true);
  expect(pop.getAttribute('aria-hidden')).toBe('true');
  return actor;
}

function expectQuiet(dock = rightDock()) {
  expect(dock.querySelector('.sb-hose-mascot-pop')).toBeNull();
  expect(toast().shadowRoot!.querySelector('button.up')).toBeNull();
}

describe('Inbox capture feedback', () => {
  it('rotates all nine controls on consecutive Drops and highlights only the latest row for 200ms', async () => {
    const { show } = await mount();
    await openInbox();
    const seen: string[] = [];
    for (let i = 0; i < 10; i++) {
      await submit('https://example.org/item-' + i);
      const actor = activeReaction();
      expect(actor.localName).not.toBe(seen.at(-1));
      seen.push(actor.localName);
      expect(one('[data-inbox-fresh="true"]').dataset.inboxItem).toBe('item-' + i);
      expect(one('.sb-pocket-row.is-just-captured')).toBe(one('[data-inbox-item]:first-child'));
      await advance(100);
      if (i === 8) {
        expect([...seen].sort()).toEqual(INBOX_REACTION_KINDS.map(kind => 'hose-' + kind).sort());
        expect(show).toHaveBeenCalledOnce();
      }
    }
    await advance(99);
    expect(one('[data-inbox-fresh="true"]').dataset.inboxItem).toBe('item-9');
    await advance(1);
    expect(host.querySelector('[data-inbox-fresh], .is-just-captured')).toBeNull();
  });

  it('animates the real React 19 hose-tabs once and keeps it on the right through Pin', async () => {
    const errors = vi.spyOn(console, 'error');
    const { show } = await mount();
    await openInbox();
    vi.spyOn(Math, 'random').mockReturnValue(0.999999);
    await submit('https://example.org/study');
    const dock = rightDock();
    const tabs = one<Required<HoseTabsElement>>('.sb-hose-mascot-actor > hose-tabs');
    expect(tabs.ready).toBe(true);
    expect(tabs.value).toBe('inbox');
    const set = vi.spyOn(tabs, 'set');
    await advance(16);
    expect(set.mock.calls).toEqual([[0, true], [1]]);
    expect(tabs.value).toBe('board');
    await click('.sb-pocket-pin');
    expect(host.querySelector('[data-inbox-panel]')).toBeNull();
    expect(one('[data-node-id="study"]')).toBeTruthy();
    expect(rightDock()).toBe(dock);
    expect(activeReaction()).toBe(tabs);
    await advance(2383);
    expect(activeReaction()).toBe(tabs);
    expect(set).toHaveBeenCalledTimes(2);
    await advance(1);
    expectQuiet();
    expect(show).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
  });

  it('continues the same toast when a freshly captured URL is dragged onto the board', async () => {
    const { show } = await mount();
    await openInbox();
    const bounds = new DOMRect(0, 0, 1000, 740);
    vi.spyOn(one('.sb-app-shell'), 'getBoundingClientRect').mockReturnValue(bounds);
    vi.spyOn(one('.sb-canvas-stage'), 'getBoundingClientRect').mockReturnValue(bounds);
    vi.spyOn(one('[data-inbox-panel]'), 'getBoundingClientRect').mockReturnValue(new DOMRect(640, 0, 360, 600));
    await captureUntilToast();
    const fresh = one('[data-inbox-fresh="true"]');
    const pointer = (target: EventTarget, type: string, clientX: number) => act(async () => {
      target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, pointerId: 3, pointerType: 'mouse', button: 0, clientX, clientY: 220,
      }));
    });
    await pointer(fresh, 'pointerdown', 800);
    await pointer(window, 'pointermove', 320);
    expect(one('[data-inbox-drag-ghost]')).toBeTruthy();
    await pointer(window, 'pointerup', 320);
    expect(host.querySelector('[data-inbox-panel]')).toBeNull();
    expect(one('[data-node-id]').dataset.nodeId).toBe(fresh.dataset.inboxItem);
    expect(activeReaction()).toBe(toast());
    expect(show).toHaveBeenCalledOnce();
  });

  it('stays quiet when pinning an earlier capture after the animation ends', async () => {
    const { show } = await mount();
    await openInbox();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    await submit('https://example.org/first');
    await submit('https://example.org/second');
    await advance(2500);
    expectQuiet();
    await click('[data-inbox-item="first"] .sb-pocket-pin');
    expect(one('[data-node-id="first"]')).toBeTruthy();
    expectQuiet();
    expect(show).not.toHaveBeenCalled();
  });

  it('does not replay a Pin reaction when Escape closes Inbox during a fresh URL promotion', async () => {
    const { adapter } = await mount();
    await openInbox();
    await submit('https://example.org/fresh');
    const actor = activeReaction();
    const promote = adapter.promoteInbox.getMockImplementation()!;
    let finishPin!: () => void;
    adapter.promoteInbox.mockImplementationOnce((...args) => new Promise(resolve => {
      finishPin = () => resolve(promote(...args));
    }));
    await click('.sb-pocket-pin');
    expect(adapter.promoteInbox).toHaveBeenCalledOnce();
    await pressKey('Escape');
    expect(host.querySelector('[data-inbox-panel]')).toBeNull();
    expect(host.querySelector('[data-node-id="fresh"]')).toBeNull();
    await act(async () => finishPin());
    expect(one('[data-node-id="fresh"]')).toBeTruthy();
    expect(activeReaction()).toBe(actor);
  });

  it('pins a waiting card only once on two synchronous clicks and keeps the success reaction', async () => {
    const { adapter } = await mount([link('waiting')]);
    await openInbox();
    const pin = one('.sb-pocket-pin');
    await act(async () => {
      pin.click();
      pin.click();
    });
    expect(adapter.promoteInbox).toHaveBeenCalledOnce();
    expect(one('[data-node-id="waiting"]')).toBeTruthy();
    expect(host.querySelector('.sb-toast-error')).toBeNull();
    expect(host.textContent).not.toContain('Inbox item not found');
    activeReaction();
  });

  it('rotates one pin hint per waiting card across Inbox sessions, including a capture from a closed session', async () => {
    const waiting = Array.from({ length: 7 }, (_, i) => link('waiting-' + i));
    const { show } = await mount(waiting);
    await openInbox();
    await submit('https://example.org/previous');
    const seen = [activeReaction().localName];
    await click('.sb-pocket-close');
    for (const id of ['previous', ...waiting.map(item => item.id)]) {
      await openInbox();
      expect(host.querySelector('[data-inbox-fresh]')).toBeNull();
      await click(`[data-inbox-item="${id}"] .sb-pocket-pin`);
      expect(host.querySelector('[data-inbox-panel]')).toBeNull();
      const actor = activeReaction();
      expect(actor.localName).not.toBe(seen.at(-1));
      seen.push(actor.localName);
      const hint = actor === toast() ? show.mock.lastCall?.[1] :
        actor.getAttribute('text') ?? one('.sb-hose-mascot-caption').textContent;
      expect(hint).toMatch(/peel.*left.*return/i);
    }
    expect(new Set(seen).size).toBe(9);
    expect(show).toHaveBeenCalledOnce();
  });

  it('clears positive feedback and keeps failed URLs and pins available to retry in place', async () => {
    const { adapter } = await mount();
    await openInbox();
    await captureUntilToast();
    adapter.captureUrl.mockRejectedValueOnce(new Error('Offline'));
    await submit('https://example.org/retry');
    expect(input().value).toBe('https://example.org/retry');
    const alert = () => one('[data-inbox-panel] .sb-pocket-error[role="alert"][aria-live="assertive"]');
    expect(alert().textContent).toBe('Offline');
    expectQuiet();
    await click('.sb-pocket-add');
    expect(host.querySelector('.sb-pocket-error')).toBeNull();
    expect(activeReaction()).not.toBe(toast());
    adapter.promoteInbox.mockRejectedValueOnce(new Error('Disk full'));
    await click('[data-inbox-item="retry"] .sb-pocket-pin');
    expect(alert().textContent).toBe('Disk full');
    expectQuiet();
    await click('[data-inbox-item="retry"] .sb-pocket-pin');
    expect(one('[data-node-id="retry"]')).toBeTruthy();
    expectQuiet();
  });

  it('keeps the capture error visible when an earlier board save finishes', async () => {
    const { adapter } = await mount();
    let finishSave!: () => void;
    vi.spyOn(adapter, 'saveBoard').mockImplementationOnce(board => new Promise(resolve => {
      finishSave = () => resolve(board);
    }));
    await click('[aria-label="Add margin note"]');
    await openInbox();
    adapter.captureUrl.mockRejectedValueOnce(new Error('Offline'));
    await submit('https://example.org/retry');
    await act(async () => finishSave());
    expect(one('.sb-pocket-error[role="alert"]').textContent).toBe('Offline');
    expectQuiet(leftDock());
  });

  it('clears the capture reaction and shows a fallback alert when deletion fails without a message', async () => {
    const { adapter } = await mount();
    vi.spyOn(adapter, 'deleteInboxItem').mockRejectedValueOnce(new Error(''));
    await openInbox();
    await submit('https://example.org/keep');
    activeReaction();
    await click('.sb-pocket-rm');
    await click('[data-inbox-confirm-delete="keep"]');
    expect(one('.sb-pocket-error[role="alert"]').textContent).toBe('Delete failed');
    expect(one('[data-inbox-item="keep"]')).toBeTruthy();
    expectQuiet();
  });

  it.each([
    { kind: 'toast', random: 0.999999 },
    { kind: 'mascot', random: 0 },
  ])('closes Inbox on Cmd+N and shows the Margin Note $kind on the left', async ({ kind, random }) => {
    await mount();
    await openInbox();
    expect(one('[data-inbox-panel]')).toBeTruthy();
    vi.spyOn(Math, 'random').mockReturnValue(random);
    await pressKey('n', true);
    expect(host.querySelector('[data-inbox-panel]')).toBeNull();
    expect(one('.sb-judgment-note')).toBeTruthy();
    expect(activeReaction(leftDock()) === toast()).toBe(kind === 'toast');
  });

  it('clears a left canvas mascot when Inbox opens', async () => {
    await mount();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    await click('[aria-label="Add margin note"]');
    expect(activeReaction(leftDock())).not.toBe(toast());
    await openInbox();
    expect(one('[data-inbox-panel]')).toBeTruthy();
    expectQuiet(leftDock());
  });

  it('lets a canvas toast exit on the left and shows the next Inbox reaction on the right', async () => {
    await mount();
    await paste('[[Study]]');
    expect(activeReaction(leftDock())).toBe(toast());
    await openInbox();
    expectQuiet(leftDock());
    await submit('https://example.org/next');
    activeReaction();
  });

  it('keeps Inbox vault links on the right after close and returns to the left for Cmd+N or canvas paste', async () => {
    const { show } = await mount();
    await openInbox();
    await submit('[[Study]]');
    expect(host.querySelector('[data-inbox-panel]')).toBeNull();
    expect(one('.vault-note-path').textContent).toBe('Study.md');
    activeReaction();
    await pressKey('n', true);
    expect(one('.sb-judgment-note')).toBeTruthy();
    expect(one('.sb-hose-toast-dock').dataset.dockAnchor).toBe('left');
    await paste('[[Study]]');
    expect(one('.sb-hose-toast-dock').dataset.dockAnchor).toBe('left');
    expect(show).toHaveBeenLastCalledWith('Vault note added to board!');
  });

  it('opens Inbox for a canvas image paste and carries its reaction through Pin', async () => {
    const { adapter } = await mount();
    await paste('', [new File(['image'], 'shot.png', { type: 'image/png' })]);
    await act(async () => {
      await vi.waitUntil(() => adapter.pasteImage.mock.calls.length, { interval: 5 });
    });
    expect(one('[data-inbox-fresh="true"]').dataset.inboxItem).toBe('shot');
    const actor = activeReaction();
    await click('.sb-pocket-pin');
    expect(one('[data-node-id="shot"]')).toBeTruthy();
    expect(activeReaction()).toBe(actor);
  });
});
