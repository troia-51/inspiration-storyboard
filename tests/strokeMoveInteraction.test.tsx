// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { defaultWebAdapter, type WorkspaceAdapter } from '../src/api/storageAdapter';
import { StoryboardCanvas } from '../src/components/StoryboardCanvas';
import { CanvasNodesLayer } from '../src/components/canvas/CanvasNodesLayer';
import { CanvasToolbar } from '../src/components/canvas/CanvasToolbar';
import { JudgmentNoteView } from '../src/components/NoteCard';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { strokeIntersectsEraserSegment, translateStrokePoints } from '../src/core/sketchGeometry';
import { createBoard } from '../src/core/store';
import { parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import { validateBoardDocument, type BoardDocument, type RedlineStroke, type WorkspaceState } from '../src/core/types';

type Point = [number, number];
const stamp = '2026-12-21T01:00:00Z';
const arrow: RedlineStroke = { id: 'arrow', kind: 'arrow', seed: 37, points: [[100, 120], [420, 120]] };
const movedArrow: RedlineStroke = { ...arrow, points: [[200, 170], [520, 170]] };
const bent: RedlineStroke = { ...arrow, points: [[100, 200], [260, 120], [420, 200]], label: 'Cut here' };
const pen: RedlineStroke = { id: 'pen', points: [[80, 100], [160, 110], [260, 100]] };
const shapes: RedlineStroke[] = [
  { id: 'ellipse', kind: 'ellipse', seed: 7, points: [[80, 100], [260, 220]] },
  { id: 'rect', kind: 'rect', seed: 9, points: [[80, 100], [260, 220]] },
];
const board = (strokes = [arrow], slug = 'alpha'): BoardDocument => ({
  ...createBoard({ slug, title: slug, updatedAt: stamp, published: true }),
  strokes: structuredClone(strokes),
});

let root: Root;
let host: HTMLElement;
let writes: BoardDocument[];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(760);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  writes = [];
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function mount(boards = [board()], mode: WorkspaceState['mode'] = 'local') {
  const workspace = {
    boards, mode, inbox: [], site: { title: 'Studio', subtitle: '', author: '', handle: '', bio: '' },
  };
  const adapter: WorkspaceAdapter = {
    ...defaultWebAdapter,
    loadWorkspace: async () => workspace,
    peekCachedWorkspace: () => workspace,
    saveBoard: async next => {
      writes.push(structuredClone(next));
      return next;
    },
  };
  await act(async () => root.render(<App adapter={adapter} disableHashSync />));
  await advance(100);
}

function one<T extends Element = HTMLElement>(selector: string) {
  const el = host.querySelector<T>(selector);
  expect(el, 'Missing ' + selector).not.toBeNull();
  return el!;
}

const hit = (id: string) => one<SVGPathElement>(`[data-stroke-hit="${id}"]`);
function path(id: string) {
  const d = one<SVGPathElement>(`[data-stroke-id="${id}"]`).getAttribute('d');
  expect(d).toBeTruthy();
  return d;
}

function camera() {
  const { transform } = one('.sb-world').style;
  const match = transform.match(/translate3d\(([^,]+)px, ([^,]+)px, 0\) scale\(([^)]+)\)/);
  if (!match) throw new Error('Unexpected transform ' + transform);
  const [, x, y, scale] = match.map(Number);
  return { x, y, scale };
}

function client([x, y]: Point): Point {
  const cam = camera();
  const rect = one('.sb-canvas-stage').getBoundingClientRect();
  return [rect.left + cam.x + x * cam.scale, rect.top + cam.y + y * cam.scale];
}

const dispatch = (target: EventTarget, event: Event) => act(async () => { target.dispatchEvent(event); });
const click = (selector: string) => act(async () => one(selector).click());
async function key(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  await dispatch(document.activeElement ?? document.body, event);
  return event;
}
const pointer = (target: EventTarget, type: string, [clientX, clientY]: Point, init: PointerEventInit = {}) => dispatch(target,
  new PointerEvent(type, {
    bubbles: true, cancelable: true, clientX, clientY, pointerId: 7, pointerType: 'mouse',
    isPrimary: true, button: 0, buttons: type === 'pointerdown' || type === 'pointermove' ? 1 : 0, ...init,
  }));

async function draw(from: Point, to: Point) {
  const stage = one('.sb-canvas-stage');
  await pointer(stage, 'pointerdown', client(from));
  await pointer(stage, 'pointermove', client(to));
  await pointer(stage, 'pointerup', client(to));
}

async function drag(target: Element, from: Point, to: Point) {
  await pointer(target, 'pointerdown', client(from));
  const end = client(to);
  await pointer(window, 'pointermove', end);
  await advance(16);
  await pointer(window, 'pointerup', end);
}

async function select(id: string, point: Point, jitter = 0) {
  const [x, y] = client(point);
  await pointer(hit(id), 'pointerdown', [x, y]);
  if (jitter) await pointer(window, 'pointermove', [x + jitter, y]);
  await pointer(window, 'pointerup', [x + jitter, y]);
  await dispatch(hit(id), new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x + jitter, clientY: y }));
  expect(one<SVGPathElement>(`[data-stroke-id="${id}"]`).closest('.sb-stroke-group.is-selected')).not.toBeNull();
}

async function reopenFromMarkdown(expected: RedlineStroke, writeCount = 1) {
  expect(writes).toHaveLength(writeCount);
  const saved = writes[writeCount - 1];
  expect(validateBoardDocument(saved)).toBe(true);
  expect(saved.strokes).toEqual([expected]);
  const parsed = parseBoardFromMarkdown(serializeBoardToMarkdown(saved));
  if (!parsed.ok) throw new Error(parsed.error);
  expect(parsed.board.strokes).toEqual([expected]);
  const committed = path(expected.id);
  await act(async () => root.unmount());
  root = createRoot(host);
  await mount([parsed.board]);
  expect(path(expected.id)).toBe(committed);
  expect(writes).toHaveLength(writeCount);
  return parsed.board.strokes![0];
}

describe('drawing canvas strokes', () => {
  const shapeTools = [['arrow', 'l'], ['rect', 'r'], ['ellipse', 'o']] as const;

  it.each(shapeTools)('selects a new %s on release and saves an immediate drag to .storyboard.md', async (kind, shortcut) => {
    await mount([board([])]);
    await key(shortcut);
    expect(host.querySelector('.sb-connect-banner')).toBeNull();
    await draw([100, 120], [300, 240]);
    expect(one('.sb-canvas-stage').classList.contains('tool-select')).toBe(true);
    const [drawn] = writes[0].strokes!;
    expect(drawn.kind).toBe(kind);
    expect(hit(drawn.id).closest('.sb-stroke-group.is-selected')).not.toBeNull();
    if (kind === 'arrow') expect(one(`[data-stroke-bend-handle="${drawn.id}"]`)).toBeTruthy();

    const original = path(drawn.id);
    const [x, y] = kind === 'arrow' ? [150, 150] : [200, 120];
    await drag(hit(drawn.id), [x, y], [x + 50, y + 40]);
    expect(path(drawn.id)).not.toBe(original);
    await reopenFromMarkdown({ ...drawn, points: [[150, 160], [350, 280]] }, 2);
  });

  async function chooseFromToolbar(label: string) {
    const button = one(`button[aria-label="${label}"]`);
    button.focus();
    await act(async () => button.click());
    expect(document.activeElement).toBe(button);
  }

  async function renderCanvas(
    data: BoardDocument, onAddStroke?: React.ComponentProps<typeof StoryboardCanvas>['onAddStroke'],
  ) {
    const noop = () => {};
    await act(async () => root.render(
      <div className="sb-app-shell" tabIndex={-1}>
        <StoryboardCanvas
          board={data} editable selectedItemId={null} inboxCount={0} viewportCenterRef={{ current: { x: 0, y: 0 } }}
          onSelectItem={noop} onMoveNode={noop} onAddConnection={noop} onUpdateConnectionLabel={noop}
          onDeleteConnection={noop} onAddJudgmentNote={noop} onUpdateJudgmentNote={noop} onDeleteNode={noop}
          onToggleInbox={noop} onAddStroke={onAddStroke} onUpdateStroke={noop}
        />
      </div>,
    ));
    await advance(100);
  }

  it.each([
    ['missing', undefined, 'rect', 'button[aria-label="Sketch box"]'],
    ['returning null', vi.fn(() => null), 'rect', 'button[aria-label="Sketch box"]'],
    ['returning void', vi.fn(() => {}), 'select', '.sb-app-shell'],
  ] as const)('sets the tool and focus after a 6px box with onAddStroke %s', async (_, onAddStroke, tool, focus) => {
    await renderCanvas(board(), onAddStroke);
    const original = path('arrow');
    await chooseFromToolbar('Sketch box');
    await draw([100, 180], [106, 180]);
    if (onAddStroke) expect(onAddStroke).toHaveBeenCalledOnce();
    expect(one('.sb-canvas-stage').classList.contains('tool-' + tool)).toBe(true);
    expect(document.activeElement).toBe(one(focus));
    expect(path('arrow')).toBe(original);
    expect(host.querySelector('.sb-stroke-group.is-selected')).toBeNull();
  });

  it('forgets selection and label editing when an arrow disappears and its ID returns in Select', async () => {
    await renderCanvas(board());
    await select('arrow', [180, 120]);
    await key('Enter');
    expect(document.activeElement).toBe(one('.sb-edge-input'));
    await renderCanvas(board([]));
    await renderCanvas(board());
    expect(hit('arrow').closest('.is-selected')).toBeNull();
    expect(host.querySelector('.sb-edge-input')).toBeNull();
  });

  it.each(['stroke', 'edge'])('closes the %s label editor and deselects when leaving Select', async kind => {
    const note = { id: 'a', x: 0, y: 0, width: 200, text: 'Note' };
    await renderCanvas({
      ...board(), judgmentNotes: [note, { ...note, id: 'b', x: 400 }],
      connections: [{ id: 'link', fromId: 'a', toId: 'b' }],
    });
    await dispatch(one(`[data-${kind}-hit]`), new MouseEvent('dblclick', { bubbles: true }));
    expect(document.activeElement).toBe(one(`.sb-${kind}-group.is-selected .sb-edge-input`));
    await click('button[aria-label="Redline pen"]');
    expect(host.querySelector(`.sb-${kind}-group.is-selected`)).toBeNull();
    expect(host.querySelector('.sb-edge-input')).toBeNull();
  });

  it('does not select or delete a pen stroke that reuses an undone rectangle ID', async () => {
    await mount([board([])]);
    const uuid = crypto.randomUUID();
    vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(uuid).mockReturnValueOnce(uuid);
    await key('r');
    await draw([100, 120], [300, 240]);
    const id = writes[0].strokes![0].id;
    expect(hit(id).closest('.sb-stroke-group.is-selected')).not.toBeNull();
    await key('z', { metaKey: true });
    expect(host.querySelector('[data-stroke-id]')).toBeNull();
    await key('p');
    await draw([100, 180], [300, 180]);
    expect(host.querySelector('.sb-stroke-group.is-selected')).toBeNull();
    await key('Backspace');
    expect(one(`[data-stroke-id="${id}"]`).getAttribute('data-stroke-kind')).toBe('freehand');
  });

  it.each([['pen', 'p'], ['erase', 'e'], ['pan', 'h']])('deselects the new arrow when switching to %s', async (tool, shortcut) => {
    await mount([board([])]);
    await key('l');
    await draw([100, 120], [300, 240]);
    const id = writes[0].strokes![0].id;
    expect(hit(id).closest('.sb-stroke-group.is-selected')).not.toBeNull();
    await key(shortcut);
    expect(one('.sb-canvas-stage').classList.contains('tool-' + tool)).toBe(true);
    expect(host.querySelector('.sb-stroke-group.is-selected')).toBeNull();
    await key('Enter');
    expect(host.querySelector('.sb-edge-input')).toBeNull();
    await key('Backspace');
    expect(one(`[data-stroke-id="${id}"]`).getAttribute('data-stroke-kind')).toBe('arrow');
  });

  it('moves focus from Sketch arrow to the shell so Enter labels a 6px arrow immediately', async () => {
    await mount([board([])]);
    await chooseFromToolbar('Sketch arrow');
    await draw([100, 120], [106, 120]);
    expect(document.activeElement).toBe(one('.sb-app-shell'));
    await key('Enter');
    expect(document.activeElement).toBe(one('.sb-edge-input'));
  });

  it('moves focus from Sketch box to the shell so Backspace deletes only the new rectangle', async () => {
    await mount([board([pen])]);
    await chooseFromToolbar('Sketch box');
    await draw([100, 120], [300, 240]);
    expect(document.activeElement).toBe(one('.sb-app-shell'));
    expect(one('[data-stroke-kind="rect"]')).toBeTruthy();
    await key('Backspace');
    expect(host.querySelector('[data-stroke-kind="rect"]')).toBeNull();
    expect(writes.at(-1)?.strokes).toEqual([pen]);
  });

  it.each(shapeTools)('keeps %s active without creating a stroke after a 5px gesture', async (kind, shortcut) => {
    await mount([board([])]);
    await key(shortcut);
    await draw([100, 120], [103, 124]);
    expect(one('.sb-canvas-stage').classList.contains('tool-' + kind)).toBe(true);
    expect(host.querySelector('[data-stroke-id]')).toBeNull();
    expect(writes).toHaveLength(0);
  });

  it('keeps the pen active for two consecutive freehand strokes without selecting either', async () => {
    await mount([board([])]);
    await key('p');
    expect(host.querySelector('.sb-connect-banner')).not.toBeNull();
    for (const y of [120, 180]) {
      await draw([100, y], [300, y]);
      expect(one('.sb-canvas-stage').classList.contains('tool-pen')).toBe(true);
      expect(host.querySelector('.sb-stroke-group.is-selected')).toBeNull();
    }
    expect(host.querySelectorAll('[data-stroke-kind="freehand"]')).toHaveLength(2);
  });
});

describe('moving canvas strokes in Select mode', () => {
  it.each(['move', 'bend'])('isolates the arrow %s preview from the toolbar, node layer and cards', async mode => {
    function track<P extends object>(component: React.NamedExoticComponent<P>) {
      return vi.spyOn(component as React.MemoExoticComponent<React.FC<P>>, 'type');
    }
    const renders = [track(CanvasToolbar), track(CanvasNodesLayer), track(JudgmentNoteView)];
    await mount([{ ...board(), judgmentNotes: [{ id: 'note', text: 'Frame', x: 0, y: 400, width: 200 }] }]);
    if (mode === 'bend') await select('arrow', [260, 120]);
    const target = mode === 'bend' ? one('[data-stroke-bend-handle="arrow"]') : hit('arrow');
    for (const render of renders) {
      expect(render).toHaveBeenCalled();
      render.mockClear();
    }
    let previous = path('arrow');
    await pointer(target, 'pointerdown', client([260, 120]));
    for (let i = 1; i <= 20; i++) {
      await pointer(window, 'pointermove', client([260, 120 + 5 * i]));
      await advance(16);
      const next = path('arrow');
      expect(next).not.toBe(previous);
      previous = next;
    }
    for (const render of renders) expect(render).not.toHaveBeenCalled();
    expect(writes).toHaveLength(0);
    await pointer(window, 'pointerup', client([260, 220]));
    expect(writes).toHaveLength(1);
    expect(path('arrow')).toBe(previous);
  });

  it.each([[NaN, 1], [1, Infinity]])('copies points without moving them for invalid offset (%s, %s)', (dx, dy) => {
    const points: Point[] = [[1.5, 2], [3, 4]];
    const copy = translateStrokePoints(points, dx, dy);
    expect(copy).toEqual(points);
    copy[0][0] = 9;
    expect(points[0][0]).toBe(1.5);
  });

  it('previews vertical and horizontal arrow movement, saves on release and reopens the moved .storyboard.md', async () => {
    await mount();
    await key('-');
    expect(camera().scale).not.toBe(1);
    expect(one('.sb-canvas-stage').classList.contains('tool-select')).toBe(true);
    const original = path('arrow');
    await pointer(hit('arrow'), 'pointerdown', client([180, 120]));
    await pointer(window, 'pointermove', client([180, 170]));
    await advance(16);
    const vertical = path('arrow');
    const end = client([280, 170]);
    await pointer(window, 'pointermove', end);
    await advance(16);
    const preview = path('arrow');
    expect(writes).toHaveLength(0);
    await pointer(window, 'pointerup', end);
    expect(vertical, 'The first pointermove should move the arrow vertically').not.toBe(original);
    expect(preview, 'The second pointermove should move the arrow horizontally').not.toBe(vertical);
    expect(preview).not.toBe(original);
    expect(path('arrow')).toBe(preview);
    await reopenFromMarkdown(movedArrow);
  });

  it.each([
    ['a pen drawing', pen], ['an explicit freehand stroke', { ...pen, kind: 'freehand' }],
  ] as const)('moves every point of %s and detects the eraser only at the new position after reload', async (_, stroke) => {
    await mount([board([stroke])]);
    const original = path('pen');
    await drag(hit('pen'), [160, 110], [210, 210]);
    expect(path('pen')).not.toBe(original);
    const restored = await reopenFromMarkdown({ ...stroke, points: [[130, 200], [210, 210], [310, 200]] });
    expect(strokeIntersectsEraserSegment(restored, [210, 190], [210, 230], camera().scale)).toBe(true);
    expect(strokeIntersectsEraserSegment(restored, [160, 90], [160, 130], camera().scale)).toBe(false);
  });

  it.each(shapes)('moves the entire $kind outline and preserves both corners in .storyboard.md', async shape => {
    await mount([board([shape])]);
    const original = path(shape.id);
    await drag(hit(shape.id), [170, 100], [120, 150]);
    expect(path(shape.id)).not.toBe(original);
    await reopenFromMarkdown({ ...shape, points: [[30, 150], [210, 270]] });
  });

  it('translates the start, bend and tip of a labelled arrow together', async () => {
    await mount([board([bent])]);
    await drag(hit('arrow'), [140, 165], [90, 265]);
    expect(one('[data-stroke-label="arrow"]').textContent).toBe(bent.label);
    await reopenFromMarkdown({ ...bent, points: [[50, 300], [210, 220], [370, 300]] });
  });

  it('bends only the midpoint with the handle and opens the label on double-click without moving the arrow', async () => {
    await mount([board([bent])]);
    await select('arrow', [140, 165]);
    const handle = one<SVGCircleElement>('[data-stroke-bend-handle="arrow"]');
    await drag(handle, [Number(handle.getAttribute('cx')), Number(handle.getAttribute('cy'))], [260, 160]);
    await reopenFromMarkdown({ ...bent, points: [[100, 200], [260, 160], [420, 200]] });
    const afterBend = path('arrow');
    await select('arrow', [140, 182.5]);
    await select('arrow', [140, 182.5]);
    const [clientX, clientY] = client([140, 182.5]);
    await dispatch(hit('arrow'), new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2, clientX, clientY }));
    expect(one<HTMLInputElement>('.sb-edge-input').value).toBe(bent.label);
    expect(document.activeElement).toBe(one('.sb-edge-input'));
    expect(path('arrow')).toBe(afterBend);
    expect(writes).toHaveLength(1);
  });

  it.each([0, 2])('selects with %i px of pointer travel without changing or saving points', async jitter => {
    const initial = board();
    await mount([initial]);
    const original = path('arrow');
    await select('arrow', [180, 120], jitter);
    await advance(500);
    expect(path('arrow')).toBe(original);
    expect(initial.strokes).toEqual([arrow]);
    expect(writes).toHaveLength(0);
  });

  it.each([
    'pointercancel', 'Escape', 'blur', 'lostpointercapture', 'read-only',
  ])('discards the live preview on %s and ignores late pointer events', async reason => {
    const initial = board();
    await mount([initial]);
    const original = path('arrow');
    await pointer(hit('arrow'), 'pointerdown', client([180, 120]));
    const end = client([280, 170]);
    await pointer(window, 'pointermove', end);
    await advance(16);
    expect(path('arrow')).not.toBe(original);
    if (reason === 'Escape') {
      expect((await key(reason)).defaultPrevented).toBe(true);
      expect(hit('arrow').closest('.is-selected')).not.toBeNull();
    } else if (reason === 'blur') await dispatch(window, new Event(reason));
    else if (reason === 'read-only') await mount([initial], 'public');
    else await pointer(hit('arrow'), reason, end);
    expect(path('arrow')).toBe(original);
    await pointer(window, 'pointermove', client([310, 200]));
    expect(path('arrow')).toBe(original);
    await pointer(window, 'pointerup', end);
    await advance(500);
    expect(path('arrow')).toBe(original);
    expect(writes).toHaveLength(0);
  });

  it('lets Escape close the board menu before clearing a stroke selection', async () => {
    await mount();
    await select('arrow', [180, 120]);
    await dispatch(one('[data-board-tab-slug="alpha"]'), new MouseEvent('contextmenu', { bubbles: true }));
    expect(one('.sb-hose-ctx-menu')).toBeTruthy();
    await key('Escape');
    expect(host.querySelector('.sb-hose-ctx-menu')).toBeNull();
    expect(hit('arrow').closest('.is-selected')).not.toBeNull();
  });

  it('ignores label editing and deletion until the stroke drag finishes', async () => {
    await mount();
    const end = client([280, 170]);
    await pointer(hit('arrow'), 'pointerdown', client([180, 120]));
    await pointer(window, 'pointermove', end);
    expect((await key('Escape', { isComposing: true })).defaultPrevented).toBe(false);
    for (const name of ['Enter', 'Backspace', 'Delete']) {
      expect((await key(name)).defaultPrevented).toBe(true);
      expect(host.querySelector('.sb-edge-input')).toBeNull();
      expect(writes).toHaveLength(0);
    }
    await pointer(window, 'pointerup', end);
    expect(writes).toHaveLength(1);
    expect(writes[0].strokes).toEqual([movedArrow]);
  });

  it('keeps the original drag when another pointer or a right click intervenes', async () => {
    await mount([board([arrow, pen])]);
    const end = client([280, 170]);
    await pointer(hit('arrow'), 'pointerdown', client([180, 120]));
    await pointer(window, 'pointermove', end);
    const preview = path('arrow');
    const other = client([160, 110]);
    await pointer(hit('pen'), 'pointerdown', other, { button: 2, buttons: 2 });
    await pointer(hit('pen'), 'pointerdown', other, { pointerId: 8, isPrimary: false });
    await pointer(hit('pen'), 'pointerdown', other, { pointerId: 9, pointerType: 'pen' });
    await pointer(window, 'pointermove', other, { pointerId: 9 });
    await pointer(hit('arrow'), 'lostpointercapture', other, { pointerId: 9 });
    await pointer(window, 'pointerup', other, { pointerId: 9 });
    expect(path('arrow')).toBe(preview);
    expect(writes).toHaveLength(0);
    await pointer(window, 'pointerup', end);
    expect(writes).toHaveLength(1);
    expect(writes[0].strokes).toEqual([movedArrow, pen]);
  });

  it('abandons a drag on board switch even when both boards have the same stroke ID', async () => {
    const beta = board([{ ...arrow, points: [[40, 80], [340, 80]] }], 'beta');
    await mount([board(), beta]);
    const original = path('arrow');
    await click('[data-board-tab-slug="beta"]');
    const other = path('arrow');
    expect(other).not.toBe(original);
    await click('[data-board-tab-slug="alpha"]');
    await pointer(hit('arrow'), 'pointerdown', client([180, 120]));
    const end = client([280, 170]);
    await pointer(window, 'pointermove', end);
    await advance(16);
    const preview = path('arrow');
    await click('[data-board-tab-slug="beta"]');
    await pointer(window, 'pointerup', end);
    await advance(500);
    expect(path('arrow')).toBe(other);
    await click('[data-board-tab-slug="alpha"]');
    expect(path('arrow')).toBe(original);
    expect(writes).toHaveLength(0);
    expect(preview, 'There must be a live drag when switching boards').not.toBe(original);
  });

  it('renders strokes without drag targets on a public board', async () => {
    await mount([board([arrow, pen, ...shapes])], 'public');
    expect(host.querySelectorAll('[data-stroke-id]')).toHaveLength(4);
    expect(host.querySelector('[data-stroke-hit]')).toBeNull();
  });

  it.each([
    ['pen', 'p'], ['arrow', 'l'], ['erase', 'e'], ['pan', 'h'], ['text', 't'], ['ellipse', 'o'], ['rect', 'r'],
  ])('hides stroke drag targets with the %s tool', async (tool, shortcut) => {
    await mount([board([arrow, pen, ...shapes])]);
    expect(host.querySelector('[data-stroke-hit]')).not.toBeNull();
    await key(shortcut);
    expect(one('.sb-canvas-stage').classList.contains('tool-' + tool)).toBe(true);
    expect(host.querySelectorAll('[data-stroke-id]')).toHaveLength(4);
    expect(host.querySelector('[data-stroke-hit]')).toBeNull();
  });

  it('undoes and redoes the entire move with Cmd+Z and Cmd+Shift+Z', async () => {
    await mount();
    const original = path('arrow');
    await drag(hit('arrow'), [180, 120], [280, 170]);
    const moved = path('arrow');
    expect(writes, 'Releasing the arrow should save the move before undo').toHaveLength(1);
    expect(writes[0].strokes).toEqual([movedArrow]);
    await key('z', { metaKey: true });
    expect(path('arrow')).toBe(original);
    expect(writes.at(-1)?.strokes).toEqual([arrow]);
    await key('Z', { metaKey: true, shiftKey: true });
    expect(path('arrow')).toBe(moved);
    expect(writes.at(-1)?.strokes).toEqual([movedArrow]);
  });

  it('undoes and redoes drawing and moving a new arrow as separate actions', async () => {
    await mount([board([])]);
    await key('l');
    await draw([100, 120], [420, 120]);
    const [drawn] = writes[0].strokes!;
    expect(drawn.points).toEqual(arrow.points);
    await drag(hit(drawn.id), [180, 120], [280, 170]);
    const moved = { ...drawn, points: movedArrow.points };
    expect(writes.at(-1)?.strokes).toEqual([moved]);
    await key('z', { metaKey: true });
    expect(writes.at(-1)?.strokes).toEqual([drawn]);
    await key('z', { metaKey: true });
    expect(host.querySelector('[data-stroke-id]')).toBeNull();
    expect(writes.at(-1)?.strokes).toEqual([]);
    await key('Z', { metaKey: true, shiftKey: true });
    expect(writes.at(-1)?.strokes).toEqual([drawn]);
    await key('Z', { metaKey: true, shiftKey: true });
    expect(writes.at(-1)?.strokes).toEqual([moved]);
  });

  it.each(['Backspace', 'Delete'])('takes focus from an external note so %s removes only the selected stroke', async name => {
    await mount([board([arrow, pen])]);
    const note = host.appendChild(document.createElement('div'));
    note.setAttribute('contenteditable', 'true');
    note.focus();
    expect(document.activeElement).toBe(note);
    await select('pen', [80, 100]);
    expect(document.activeElement).toBe(one('.sb-app-shell'));
    await key(name);
    expect(host.querySelector('[data-stroke-id="pen"]')).toBeNull();
    expect(writes).toHaveLength(1);
    expect(writes[0].strokes).toEqual([arrow]);
    await key('z', { metaKey: true });
    expect(writes.at(-1)?.strokes).toEqual([arrow, pen]);
  });

  it('takes focus from the toolbar and pauses stroke shortcuts without losing selection during Space-pan', async () => {
    await mount();
    const button = one('button[aria-label="Redline pen"]');
    button.focus();
    expect(document.activeElement).toBe(button);
    await select('arrow', [180, 120]);
    expect(document.activeElement).toBe(one('.sb-app-shell'));
    expect((await key(' ', { code: 'Space' })).defaultPrevented).toBe(true);
    expect(one('.sb-canvas-stage').classList.contains('tool-pan')).toBe(true);
    await key('Enter');
    expect(host.querySelector('.sb-edge-input')).toBeNull();
    await key('Backspace');
    await key('Delete');
    await draw([40, 40], [80, 60]);
    await dispatch(document.activeElement!, new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true }));
    expect(one('.sb-canvas-stage').classList.contains('tool-select')).toBe(true);
    expect(hit('arrow').closest('.is-selected')).not.toBeNull();
    await key('Enter');
    expect(document.activeElement).toBe(one('.sb-edge-input'));
  });

  it('still drags a SourceCard and opens the Margin Note menu alongside free text after a stroke move', async () => {
    const note = { id: 'note', x: 400, y: 300, width: 260, text: 'Margin Note' };
    const caption = { id: 'caption', x: 520, y: 80, text: 'Frame', fontSize: 24 };
    await mount([{
      ...board(), texts: [caption], judgmentNotes: [note],
      items: [{ id: 'card', x: 0, y: 240, width: 240, sourceKind: 'other', createdAt: stamp, title: 'Shot', verdict: 'none', tags: [] }],
    }]);
    await drag(hit('arrow'), [180, 120], [280, 170]);
    await drag(one('[data-node-id="card"]'), [60, 280], [160, 330]);
    expect(writes.at(-1)?.items[0]).toMatchObject({ id: 'card', x: 100, y: 290 });
    const [clientX, clientY] = client([430, 330]);
    await dispatch(one('[data-node-id="note"]'), new MouseEvent('contextmenu', {
      button: 2, bubbles: true, cancelable: true, clientX, clientY,
    }));
    expect(one('[data-note-ctx-menu="note"]').getAttribute('aria-label')).toBe('Margin note actions');
    expect(one('[data-free-text-id="caption"]').textContent).toBe(caption.text);
    expect(writes.at(-1)?.judgmentNotes).toEqual([note]);
    expect(writes.at(-1)?.texts).toEqual([caption]);
    expect(writes.at(-1)?.strokes).toEqual([movedArrow]);
  });
});
