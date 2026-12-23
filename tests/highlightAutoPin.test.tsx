// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { defaultWebAdapter, type WorkspaceAdapter } from '../src/api/storageAdapter';
import { StoryboardCanvas } from '../src/components/StoryboardCanvas';
import { attachChildToParent, isNodePinned } from '../src/core/reparenting';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { createBoard, moveNode, setNodeVerdict } from '../src/core/store';
import { parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import type { BoardDocument, CanvasItem, Verdict, WorkspaceState } from '../src/core/types';

type CanvasProps = ComponentProps<typeof StoryboardCanvas>;
type Point = [number, number];
const ids = ['source', 'judgment', 'ai'] as const;
const stamp = '2026-12-21T00:00:00Z';

function board(slug = 'pins'): BoardDocument {
  const source: CanvasItem = {
    id: 'source', sourceKind: 'other', title: 'Evidence', createdAt: stamp, tags: [],
    x: 0, y: 0, width: 260, verdict: 'keep',
  };
  return {
    ...createBoard({ slug, title: 'Highlights', updatedAt: stamp }),
    items: [source, { ...source, id: 'target', x: 420, y: 40, title: 'Target', verdict: 'none' }],
    judgmentNotes: [{ id: 'judgment', x: 0, y: 320, width: 260, text: 'Margin note', verdict: 'keep' }],
    aiNotes: [{
      id: 'ai', x: 420, y: 320, width: 260, verdict: 'keep',
      breakdown: { sourceKind: 'other', keyTakeaway: 'Idea', tradeoff: 'Time', whenToUse: 'Today' },
    }],
  };
}

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(760);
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

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const dispatch = (target: EventTarget, event: Event) => act(async () => { target.dispatchEvent(event); });
const click = (el: Element) => dispatch(el, new MouseEvent('click', { bubbles: true, detail: 1 }));
const pointer = (target: EventTarget, type: string, [clientX, clientY]: Point, altKey = false) =>
  dispatch(target, new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 7, isPrimary: true, button: 0, clientX, clientY, altKey,
  }));

function one(selector: string) {
  const el = host.querySelector<HTMLElement>(selector);
  if (!el) throw new Error('Expected ' + selector);
  return el;
}
const card = (id: string) => one(`[data-node-id="${id}"]`);
const wrapper = (id: string) => one(`[data-node-wrapper="${id}"]`);
const hint = (id: string) => one(`[data-node-wrapper="${id}"] > [data-pinned-hint="${id}"]`);

// Grab the same point inside each card regardless of the opening zoom.
function point(id: string): Point {
  const transform = one('.sb-world').style.transform;
  const camera = transform.match(/translate3d\(([^,]+)px, ([^,]+)px, 0\) scale\(([^)]+)\)/);
  if (!camera) throw new Error('Unexpected transform ' + transform);
  const [, x, y, scale] = camera.map(Number);
  const { left, top } = wrapper(id).style;
  return [x + (parseFloat(left) + 30) * scale, y + (parseFloat(top) + 30) * scale];
}

async function mount(options: Partial<CanvasProps> = {}) {
  let current = board();
  const handlers = {
    onSelectItem: vi.fn(), onOpenNote: vi.fn(), onDeleteNode: vi.fn(),
    onReparentNode: vi.fn<NonNullable<CanvasProps['onReparentNode']>>((parentId, childId, boxes) =>
      render(attachChildToParent(current, parentId, childId, boxes))),
    onMoveNode: vi.fn((id: string, x: number, y: number) => render(moveNode(current, id, x, y))),
    onCycleVerdict: vi.fn((id: string, next: Verdict) => render(setNodeVerdict(current, id, next))),
  };
  const props = {
    editable: true, selectedItemId: null, inboxCount: 0, viewportCenterRef: { current: { x: 0, y: 0 } },
    onAddConnection: vi.fn(), onUpdateConnectionLabel: vi.fn(), onDeleteConnection: vi.fn(),
    onAddJudgmentNote: vi.fn(), onUpdateJudgmentNote: vi.fn(), onToggleInbox: vi.fn(),
    ...handlers, ...options,
  };
  function render(next: BoardDocument, overrides?: Partial<CanvasProps>) {
    current = next;
    root.render(<StoryboardCanvas board={current} {...props} {...overrides} />);
  }
  const show = (next: BoardDocument, overrides?: Partial<CanvasProps>) => act(async () => render(next, overrides));
  await show(current);
  await advance(100);
  return { ...handlers, show };
}

async function tap(el: HTMLElement, from: Point, dx = 0) {
  const to: Point = [from[0] + dx, from[1]];
  await pointer(el, 'pointerdown', from);
  await pointer(el, 'pointerup', to);
  await click(el);
}

async function blockedDrag(id: string, outside = false) {
  const el = card(id);
  const from = point(id);
  const to: Point = [from[0] + 12, from[1] + 8];
  await pointer(el, 'pointerdown', from);
  await pointer(window, 'pointermove', to);
  expect(host.querySelector('.is-dragging, .is-drop-target, .sb-drop-badge')).toBeNull();
  expect(hint(id).textContent).toBe('Pinned — hold Option/Alt to move');
  if (outside) {
    await pointer(window, 'pointerup', [1400, 900]);
  } else {
    // Even if the pointer comes back to its starting point, this is no longer a tap.
    await pointer(el, 'pointerup', from);
    await click(el);
  }
}

describe.each(ids)('highlighted %s card', id => {
  it('marks the card and wrapper only while highlighted', async () => {
    const { show } = await mount();
    expect(card(id).dataset.pinned).toBe('true');
    expect(wrapper(id).dataset.pinned).toBe('true');
    expect(card(id).querySelector('.sb-highlight-sticker')?.textContent).toBe('✦ KEY');
    for (const verdict of ['none', 'reject'] as const) {
      await show(setNodeVerdict(board(), id, verdict));
      expect(card(id).dataset.verdict).toBe(verdict);
      expect(card(id).hasAttribute('data-pinned')).toBe(false);
      expect(wrapper(id).hasAttribute('data-pinned')).toBe(false);
    }
  });

  it.each([false, true])('blocks a drag and allows the next click (released outside = %s)', async outside => {
    const { onMoveNode, onReparentNode, onSelectItem, onOpenNote } = await mount();
    await blockedDrag(id, outside);
    expect(onMoveNode).not.toHaveBeenCalled();
    expect(onReparentNode).not.toHaveBeenCalled();
    expect(onSelectItem).not.toHaveBeenCalled();
    expect(onOpenNote).not.toHaveBeenCalled();
    expect(hint(id).matches('.sb-pinned-hint[role="status"][aria-live="polite"]')).toBe(true);
    // Click without a fresh pointerdown: a stale suppression flag would swallow it.
    await click(card(id));
    if (id === 'source') expect(onSelectItem.mock.calls).toEqual([[board().items[0]]]);
    else expect(onOpenNote.mock.calls).toEqual([[id, id]]);
  });

  it('opens once at 4px but blocks a 5px release even without pointermove', async () => {
    const { onSelectItem, onOpenNote, onMoveNode, onReparentNode } = await mount();
    const el = id === 'judgment' ? one('.sb-judgment-input') : card(id);
    await tap(el, point(id), 4);
    expect(host.querySelector('[data-pinned-hint]')).toBeNull();
    await tap(el, point(id), 5);
    expect(hint(id)).toBeTruthy();
    expect(onSelectItem.mock.calls).toEqual(id === 'source' ? [[board().items[0]]] : []);
    expect(onOpenNote.mock.calls).toEqual(id === 'source' ? [] : [[id, id]]);
    expect(onMoveNode).not.toHaveBeenCalled();
    expect(onReparentNode).not.toHaveBeenCalled();
  });

  it('uses Option/Alt for one move over a target without reparenting, then locks again', async () => {
    const { onMoveNode, onReparentNode, onSelectItem, onOpenNote } = await mount();
    await blockedDrag(id);
    const end = point('target');
    await pointer(card(id), 'pointerdown', point(id), true);
    await pointer(window, 'pointermove', end, true);
    expect(host.querySelector('[data-pinned-hint], .is-drop-target, .sb-drop-badge')).toBeNull();
    expect(wrapper(id).style.left).toBe('420px');
    expect(wrapper(id).style.top).toBe('40px');
    // Releasing Alt before the pointer must not turn a fine adjustment into a drop.
    await pointer(card(id), 'pointerup', end);
    await click(card(id));
    expect(onMoveNode.mock.calls).toEqual([[id, 420, 40, false, 'pins'], [id, 420, 40, true, 'pins']]);
    expect(card(id).dataset.verdict).toBe('keep');
    await blockedDrag(id);
    expect(onMoveNode).toHaveBeenCalledTimes(2);
    expect(onReparentNode).not.toHaveBeenCalled();
    expect(onSelectItem).not.toHaveBeenCalled();
    expect(onOpenNote).not.toHaveBeenCalled();
  });

  it('unlocks via the plunger and restores free moves and drop-to-reparent', async () => {
    const { onMoveNode, onReparentNode, onCycleVerdict } = await mount();
    await blockedDrag(id);
    await tap(one(`[data-verdict-plunger="${id}"]`), point(id));
    expect(onCycleVerdict.mock.calls).toEqual([[id, 'none']]);
    expect(host.querySelector('[data-pinned-hint]')).toBeNull();
    expect(wrapper(id).hasAttribute('data-pinned')).toBe(false);
    await pointer(card(id), 'pointerdown', point(id));
    await pointer(window, 'pointermove', [1300, 900]);
    await pointer(window, 'pointerup', [1300, 900]);
    expect(onMoveNode).toHaveBeenLastCalledWith(id, expect.any(Number), expect.any(Number), true, 'pins');
    await pointer(card(id), 'pointerdown', point(id));
    await pointer(window, 'pointermove', point('target'));
    one('[data-node-wrapper="target"].is-drop-target .sb-drop-badge');
    await pointer(window, 'pointerup', point('target'));
    expect(onReparentNode.mock.calls).toEqual([['target', id, expect.any(Object), 'pins']]);
  });

  it('keeps the corner peel available without opening or moving the card', async () => {
    const { onDeleteNode, onSelectItem, onOpenNote, onMoveNode } = await mount();
    const peel = one(`[data-node-id="${id}"] .sb-peel-corner`);
    await pointer(peel, 'pointerdown', [300, 50]);
    await pointer(window, 'pointermove', [80, 50]);
    await pointer(window, 'pointerup', [80, 50]);
    await advance(170);
    expect(onDeleteNode.mock.calls).toEqual([[id]]);
    expect(onSelectItem).not.toHaveBeenCalled();
    expect(onOpenNote).not.toHaveBeenCalled();
    expect(onMoveNode).not.toHaveBeenCalled();
    expect(host.querySelector('[data-pinned-hint]')).toBeNull();
  });
});

it('clears the hint when leaving selection and accepts a drop without moving the pinned parent', async () => {
  const { show, onMoveNode, onReparentNode } = await mount();
  const initial = board();
  for (const mode of [{ tool: 'pan' }, { overlayOpen: true }, { editable: false }] as const) {
    await blockedDrag('source');
    await show(initial, mode);
    expect(host.querySelector('[data-pinned-hint]')).toBeNull();
    await show(initial);
    expect(host.querySelector('[data-pinned-hint]')).toBeNull();
  }

  const { left, top } = wrapper('source').style;
  const drop = point('source');
  await pointer(card('target'), 'pointerdown', point('target'));
  await pointer(window, 'pointermove', drop);
  one('[data-node-wrapper="source"].is-drop-target .sb-drop-badge');
  await pointer(window, 'pointerup', drop);
  expect(onReparentNode.mock.calls).toEqual([['source', 'target', expect.any(Object), 'pins']]);
  expect(onMoveNode.mock.calls.some(([id]) => id === 'source')).toBe(false);
  expect(wrapper('source').style).toMatchObject({ left, top });
  expect(wrapper('source').dataset.pinned).toBe('true');
});

it('replaces and expires the hint, clearing it when unpinned or switching boards with reused IDs', async () => {
  const { show } = await mount();
  await blockedDrag('source');
  await advance(1000);
  await blockedDrag('ai');
  expect(host.querySelectorAll('[data-pinned-hint]')).toHaveLength(1);
  await advance(1799);
  hint('ai');
  await advance(1);
  expect(host.querySelector('[data-pinned-hint]')).toBeNull();

  await blockedDrag('judgment');
  await show(setNodeVerdict(board(), 'judgment', 'none'));
  await show(board());
  expect(host.querySelector('[data-pinned-hint]')).toBeNull();
  await blockedDrag('source');
  await show(board('another'));
  expect(host.querySelector('[data-pinned-hint]')).toBeNull();
});

it('clears the pending hint timeout when the canvas unmounts', async () => {
  await mount();
  await blockedDrag('source');
  await act(async () => root.render(null));
  expect(vi.getTimerCount()).toBe(0);
});

it('never commits a rollback for a cancelled blocked drag', async () => {
  const { onMoveNode, onOpenNote, onReparentNode } = await mount();
  await pointer(card('ai'), 'pointerdown', point('ai'));
  await pointer(window, 'pointermove', point('target'));
  await pointer(window, 'pointercancel', point('target'));
  await pointer(window, 'pointerup', point('target'));
  expect(onMoveNode).not.toHaveBeenCalled();
  expect(onReparentNode).not.toHaveBeenCalled();
  expect(onOpenNote).not.toHaveBeenCalled();
});

it.each(['Escape', 'blur'])('rolls back a standalone Alt preview on %s and ignores late release', async reason => {
  const { onMoveNode, onOpenNote } = await mount();
  const end = point('target');
  await pointer(card('judgment'), 'pointerdown', point('judgment'), true);
  await pointer(window, 'pointermove', end, true);
  const input = one('.sb-judgment-input') as HTMLTextAreaElement;
  expect(input.readOnly).toBe(true);
  expect(input.tabIndex).toBe(-1);
  await click(card('judgment'));
  expect(onOpenNote).not.toHaveBeenCalled();
  const escape = (isComposing = false) => new KeyboardEvent('keydown', {
    key: 'Escape', isComposing, bubbles: true, cancelable: true,
  });
  await dispatch(document.body, escape(true));
  const sibling = document.body.appendChild(document.createElement('div'));
  const otherEscape = escape();
  await dispatch(sibling, otherEscape);
  sibling.remove();
  expect(otherEscape.defaultPrevented).toBe(false);
  expect(wrapper('judgment').style.left).toBe('420px');
  if (reason === 'blur') await dispatch(window, new Event('blur'));
  else await dispatch(document.body, escape());
  expect(wrapper('judgment').style).toMatchObject({ left: '0px', top: '320px' });
  expect(host.querySelector('.is-dragging')).toBeNull();
  await pointer(window, 'pointerup', end);
  expect(onMoveNode.mock.calls).toEqual([
    ['judgment', 420, 40, false, 'pins'], ['judgment', 0, 320, false, 'pins'],
  ]);
});

it('ends the local preview when a node disappears, even if its ID returns before release', async () => {
  const onMoveNode = vi.fn(), onClearDragPreview = vi.fn();
  const { show, onReparentNode } = await mount({ onMoveNode, onClearDragPreview });
  const end = point('source');
  await pointer(card('target'), 'pointerdown', point('target'));
  await pointer(window, 'pointermove', end);
  expect(wrapper('target').style.left).toBe('0px');
  expect(wrapper('source').classList.contains('is-drop-target')).toBe(true);
  const initial = board();
  await show({ ...initial, items: initial.items.slice(0, 1) });
  expect(host.querySelector('.is-drop-target')).toBeNull();
  await show(initial);
  await pointer(window, 'pointermove', end);
  await pointer(window, 'pointerup', end);
  expect(wrapper('target').style.left).toBe('420px');
  expect(onMoveNode.mock.calls).toEqual([['target', 0, 0, false, 'pins']]);
  expect(onClearDragPreview.mock.calls).toEqual([['target', 'pins']]);
  expect(onReparentNode).not.toHaveBeenCalled();
});

it('still focuses the inline textarea on a pinned tap without an inspector', async () => {
  const { onMoveNode } = await mount({ onOpenNote: undefined });
  await blockedDrag('judgment');
  const input = one('.sb-judgment-input');
  expect(document.activeElement === input).toBe(false);
  await tap(card('judgment'), point('judgment'));
  expect(document.activeElement === input).toBe(true);
  expect(onMoveNode).not.toHaveBeenCalled();
});

it.each([false, true])('preserves read-only taps and ignores Alt drags (pointermove = %s)', async withMove => {
  const { onMoveNode, onReparentNode, onOpenNote } = await mount({ editable: false });
  const el = card('judgment');
  await pointer(el, 'pointerdown', point('judgment'), true);
  if (withMove) await pointer(window, 'pointermove', point('target'), true);
  await pointer(window, 'pointerup', point('target'), true);
  await click(el);
  expect(onOpenNote).not.toHaveBeenCalled();
  expect(onMoveNode).not.toHaveBeenCalled();
  expect(onReparentNode).not.toHaveBeenCalled();
  expect(host.querySelector('[data-pinned-hint]')).toBeNull();
  await tap(el, point('judgment'), 4);
  expect(onOpenNote.mock.calls).toEqual([['judgment', 'judgment']]);
});

it('connects two pinned cards with A without opening or moving either endpoint', async () => {
  vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
  const initial = board();
  const workspace: WorkspaceState = {
    mode: 'local', boards: [initial], inbox: [], site: { title: 'Studio', subtitle: '', author: '', handle: '', bio: '' },
  };
  const writes: BoardDocument[] = [];
  const adapter: WorkspaceAdapter = {
    ...defaultWebAdapter,
    loadWorkspace: async () => workspace,
    peekCachedWorkspace: () => workspace,
    saveBoard: async next => { writes.push(next); return next; },
  };
  await act(async () => root.render(<App adapter={adapter} disableHashSync />));
  await advance(100);
  await dispatch(one('.sb-canvas-stage'), new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }));
  one('.sb-canvas-stage.tool-connect');
  await tap(card('judgment'), point('judgment'));
  await tap(card('source'), point('source'));
  one('.sb-canvas-stage.tool-select');
  expect(host.querySelector('[data-note-inspector], [data-evidence-drawer], [data-pinned-hint]')).toBeNull();
  expect(writes).toHaveLength(1);
  expect(writes[0].connections).toMatchObject([{ fromId: 'judgment', toId: 'source' }]);
  expect(writes[0].items).toEqual(initial.items);
  expect(writes[0].judgmentNotes).toEqual(initial.judgmentNotes);
});

it('round-trips the pin and exact position for all card types in .storyboard.md without a second flag', () => {
  const initial = moveNode(board(), 'judgment', -127.5, 306.25);
  const markdown = serializeBoardToMarkdown(initial);
  const parsed = parseBoardFromMarkdown(markdown);
  if (!parsed.ok) throw new Error(parsed.error);
  const { items, aiNotes, judgmentNotes } = parsed.board;
  expect(parsed.board).toEqual(initial);
  for (const node of [items[0], judgmentNotes[0], aiNotes[0]]) {
    expect(node.verdict).toBe('keep');
    expect(isNodePinned(node)).toBe(true);
    expect(node).not.toHaveProperty('pinned');
  }
});
