// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { defaultWebAdapter, type WorkspaceAdapter } from '../src/api/storageAdapter';
import { createBoard, promoteInboxItemToBoard } from '../src/core/store';
import type { InboxItem } from '../src/core/types';

const date = '2026-12-21T00:00:00.000Z';
const link = (id: string): InboxItem => ({
  id, title: id, sourceKind: 'other', tags: [], createdAt: date, url: 'https://example.org/' + id,
});
let host: HTMLElement;
let root: Root;

beforeAll(() => {
  const script = readFileSync('public/rubber-hose-ui/rating.js', 'utf8');
  new Function('requestAnimationFrame', script)(() => 1);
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
const pressKey = (key: string) => act(async () => {
  one('.sb-app-shell').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
});
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const input = () => one<HTMLInputElement>('#sb-url-input');
const message = () => host.querySelector('.sb-action-status')?.textContent;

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
  return { adapter };
}

async function submit(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('.sb-pocket-add');
}

function paste(text: string, files: File[] = []) {
  return act(async () => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.assign(event, { clipboardData: { files, getData: () => text } });
    one('.sb-canvas-stage').dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
}

describe('Inbox capture feedback', () => {
  it('highlights only the latest row for 200ms without mounting an animated character', async () => {
    await mount();
    await openInbox();
    for (const id of ['first', 'second']) {
      await submit('https://example.org/' + id);
      expect(one('[data-inbox-fresh="true"]').dataset.inboxItem).toBe(id);
      expect(one('.sb-pocket-row.is-just-captured')).toBe(one('[data-inbox-item]:first-child'));
      await advance(100);
    }
    await advance(99);
    expect(one('[data-inbox-fresh="true"]').dataset.inboxItem).toBe('second');
    await advance(1);
    expect(host.querySelector('[data-inbox-fresh], .is-just-captured, hose-toast, [data-mascot-kind]')).toBeNull();
  });

  it('keeps a single confirmation when a freshly captured URL is dragged onto the board', async () => {
    await mount();
    await openInbox();
    const bounds = new DOMRect(0, 0, 1000, 740);
    vi.spyOn(one('.sb-app-shell'), 'getBoundingClientRect').mockReturnValue(bounds);
    vi.spyOn(one('.sb-canvas-stage'), 'getBoundingClientRect').mockReturnValue(bounds);
    vi.spyOn(one('[data-inbox-panel]'), 'getBoundingClientRect').mockReturnValue(new DOMRect(640, 0, 360, 600));
    await submit('https://example.org/first');
    expect(message()).toBe('Link in Inbox!');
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
    expect(message()).toBe('Link in Inbox!');
  });

  it('stays quiet when pinning an earlier capture after the confirmation expires', async () => {
    await mount();
    await openInbox();
    await submit('https://example.org/first');
    await submit('https://example.org/second');
    await advance(2500);
    expect(message()).toBeUndefined();
    await click('[data-inbox-item="first"] .sb-pocket-pin');
    expect(one('[data-node-id="first"]')).toBeTruthy();
    expect(message()).toBeUndefined();
  });

  it('does not repeat the Pin hint when Escape closes Inbox during a fresh URL promotion', async () => {
    const { adapter } = await mount();
    await openInbox();
    await submit('https://example.org/fresh');
    const confirmation = message();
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
    expect(message()).toBe(confirmation);
  });

  it('pins a waiting card only once on two synchronous clicks and keeps the Pin hint', async () => {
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
    expect(message()).toMatch(/peel.*left.*return/i);
  });

  it('shows the Pin hint again for an item from an earlier session', async () => {
    await mount();
    await openInbox();
    await submit('https://example.org/previous');
    await click('.sb-pocket-close');
    await openInbox();
    expect(host.querySelector('[data-inbox-fresh]')).toBeNull();
    await click('.sb-pocket-pin');
    expect(message()).toMatch(/peel.*left.*return/i);
    await advance(2400);
    expect(message()).toBeUndefined();
  });

  it('clears positive feedback and keeps failed URLs and pins available to retry in place', async () => {
    const { adapter } = await mount();
    await openInbox();
    await submit('https://example.org/first');
    expect(message()).toBe('Link in Inbox!');
    adapter.captureUrl.mockRejectedValueOnce(new Error('Offline'));
    await submit('https://example.org/retry');
    expect(input().value).toBe('https://example.org/retry');
    const alert = () => one('[data-inbox-panel] .sb-pocket-error[role="alert"][aria-live="assertive"]');
    expect(alert().textContent).toBe('Offline');
    expect(message()).toBeUndefined();
    await click('.sb-pocket-add');
    expect(host.querySelector('.sb-pocket-error')).toBeNull();
    expect(message()).toBe('Link in Inbox!');
    adapter.promoteInbox.mockRejectedValueOnce(new Error('Disk full'));
    await click('[data-inbox-item="retry"] .sb-pocket-pin');
    expect(alert().textContent).toBe('Disk full');
    expect(message()).toBeUndefined();
    await click('[data-inbox-item="retry"] .sb-pocket-pin');
    expect(one('[data-node-id="retry"]')).toBeTruthy();
    expect(message()).toBeUndefined();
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
    expect(message()).toBeUndefined();
  });

  it('clears the confirmation and shows a fallback alert when deletion fails without a message', async () => {
    const { adapter } = await mount();
    vi.spyOn(adapter, 'deleteInboxItem').mockRejectedValueOnce(new Error(''));
    await openInbox();
    await submit('https://example.org/keep');
    expect(message()).toBe('Link in Inbox!');
    await click('.sb-pocket-rm');
    await click('[data-inbox-confirm-delete="keep"]');
    expect(one('.sb-pocket-error[role="alert"]').textContent).toBe('Delete failed');
    expect(one('[data-inbox-item="keep"]')).toBeTruthy();
    expect(message()).toBeUndefined();
  });

  it('closes Inbox on N and creates the note without a character or toast', async () => {
    await mount();
    await openInbox();
    await pressKey('n');
    expect(host.querySelector('[data-inbox-panel]')).toBeNull();
    expect(one('.sb-judgment-note')).toBeTruthy();
    expect(host.querySelector('hose-toast, [data-mascot-kind], .sb-action-status')).toBeNull();
  });

  it('confirms links added from Inbox and the canvas and clears old canvas notices on open', async () => {
    await mount();
    await openInbox();
    await submit('[[Study]]');
    expect(host.querySelector('[data-inbox-panel]')).toBeNull();
    expect(one('.vault-note-path').textContent).toBe('Study.md');
    expect(message()).toBe('Vault note linked!');
    await paste('[[Study]]');
    expect(message()).toBe('Vault note added to board!');
    await openInbox();
    expect(message()).toBeUndefined();
  });

  it('opens Inbox for a canvas image paste and keeps its confirmation through Pin', async () => {
    const { adapter } = await mount();
    await paste('', [new File(['image'], 'shot.png', { type: 'image/png' })]);
    await act(async () => {
      await vi.waitUntil(() => adapter.pasteImage.mock.calls.length, { interval: 5 });
    });
    expect(one('[data-inbox-fresh="true"]').dataset.inboxItem).toBe('shot');
    const confirmation = message();
    await click('.sb-pocket-pin');
    expect(one('[data-node-id="shot"]')).toBeTruthy();
    expect(message()).toBe(confirmation);
  });
});
