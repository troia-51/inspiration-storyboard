// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { defaultWebAdapter, type WorkspaceAdapter } from '../src/api/storageAdapter';
import { MAX_SCALE, MIN_SCALE } from '../src/core/canvasSketchHelpers';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { buildSketchPath, type ShapeResizeHandle } from '../src/core/sketchGeometry';
import { createBoard } from '../src/core/store';
import { parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import { validateBoardDocument, type BoardDocument, type RedlineStroke, type WorkspaceState } from '../src/core/types';

type Point = readonly [number, number];
const directions = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
const rect: RedlineStroke = {
  id: 'rect', kind: 'rect', seed: 37, color: '#26246e', width: 2.4, points: [[100, 120], [300, 220]],
};
const ellipse: RedlineStroke = { ...rect, id: 'ellipse', kind: 'ellipse', points: [[300, 220], [100, 120]] };
const board = (strokes = [rect], slug = 'alpha'): BoardDocument => ({
  ...createBoard({ slug, title: slug, updatedAt: '2026-12-21T01:00:00Z', published: true }),
  strokes: structuredClone(strokes),
});

let host: HTMLElement;
let root: Root;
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
  if (!el) throw new Error('Missing ' + selector);
  return el;
}

const stage = () => one('.sb-canvas-stage');
const body = (id: string) => one<SVGPathElement>(`[data-stroke-hit="${id}"]`);
const path = (id = rect.id) => one<SVGPathElement>(`[data-stroke-id="${id}"]`).getAttribute('d');
const frame = () => one<SVGRectElement>('[data-stroke-selection-box]');
const handle = (dir: ShapeResizeHandle) => one<SVGRectElement>(`[data-stroke-resize-handle="${dir}"]`);
const hitArea = (dir: ShapeResizeHandle) => one<SVGRectElement>(`[data-stroke-resize-hit="${dir}"]`);
const attr = (el: SVGRectElement, name: string) => parseFloat(el.getAttribute(name) ?? '');
function center(el: SVGRectElement): Point {
  return [attr(el, 'x') + attr(el, 'width') / 2, attr(el, 'y') + attr(el, 'height') / 2];
}

function expectSelection(id: string) {
  expect(body(id).closest('.sb-stroke-group.is-selected')).not.toBeNull();
  const layer = one<SVGGElement>('.sb-strokes-svg > .sb-stroke-selection-layer');
  expect(layer.getAttribute('data-stroke-selection-layer')).toBe(id);
  expect(frame().parentElement).toBe(layer);
  expect(frame().getAttribute('data-stroke-selection-box')).toBe(id);
  const handles = layer.querySelectorAll('[data-stroke-resize-handle]');
  expect(Array.from(handles, el => el.getAttribute('data-stroke-resize-handle')).sort()).toEqual([...directions].sort());
}

function expectNoFrame() {
  expect(host.querySelector(
    '[data-stroke-selection-layer], [data-stroke-selection-box], [data-stroke-resize-handle], [data-stroke-resize-hit]',
  )).toBeNull();
}

function camera() {
  const { transform } = one('.sb-world').style;
  const match = transform.match(/translate3d\(([^,]+)px, ([^,]+)px, 0\) scale\(([^)]+)\)/);
  if (!match) throw new Error('Unexpected transform ' + transform);
  const [, x, y, scale] = match.map(Number);
  return { x, y, scale };
}

function client([x, y]: Point) {
  const cam = camera();
  const { left, top } = stage().getBoundingClientRect();
  return { clientX: left + cam.x + x * cam.scale, clientY: top + cam.y + y * cam.scale };
}

const dispatch = (target: EventTarget, event: Event) => act(async () => { target.dispatchEvent(event); });
const key = (key: string, init: KeyboardEventInit = {}) => dispatch(document.activeElement ?? document.body,
  new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
const pointer = (target: EventTarget, type: string, point: Point, init: PointerEventInit = {}) => dispatch(target,
  new PointerEvent(type, {
    bubbles: true, cancelable: true, ...client(point), pointerId: 7, isPrimary: true, pointerType: 'mouse',
    button: 0, buttons: type === 'pointerdown' || type === 'pointermove' ? 1 : 0, ...init,
  }));

async function clickAt(el: Element, point: Point, travelPx = 0) {
  const end: Point = travelPx ? [point[0] + travelPx / camera().scale, point[1]] : point;
  await pointer(el, 'pointerdown', point);
  if (travelPx) await pointer(el, 'pointermove', end);
  await pointer(el, 'pointerup', end);
  await dispatch(el, new MouseEvent('click', { bubbles: true, cancelable: true, ...client(end) }));
}

async function select(shape = rect) {
  await clickAt(body(shape.id), [200, 120]);
  expectSelection(shape.id);
}

async function draw(kind: 'rect' | 'ellipse') {
  await key(kind === 'rect' ? 'r' : 'o');
  await pointer(stage(), 'pointerdown', [100, 120]);
  await pointer(stage(), 'pointermove', [300, 220]);
  await pointer(stage(), 'pointerup', [300, 220]);
  expect(stage().classList.contains('tool-select')).toBe(true);
  expect(writes).toHaveLength(1);
  const [drawn] = writes[0].strokes!;
  expect(drawn).toMatchObject({ kind, points: rect.points });
  expectSelection(drawn.id);
  return drawn;
}

// Deltas are always measured from pointerdown in world units, including when the grip is padded.
async function grab(el: Element, origin: Point) {
  await pointer(el, 'pointerdown', origin);
  const at = (dx: number, dy: number): Point => [origin[0] + dx, origin[1] + dy];
  return {
    move: (dx: number, dy: number, init?: PointerEventInit) => pointer(window, 'pointermove', at(dx, dy), init),
    release: (dx: number, dy: number, init?: PointerEventInit) => pointer(window, 'pointerup', at(dx, dy), init),
  };
}

async function dragBy(el: Element, from: Point, [dx, dy]: Point) {
  const drag = await grab(el, from);
  await drag.move(dx, dy);
  await advance(16);
  await drag.release(dx, dy);
}

describe('shape selection and resize handles', () => {
  it.each(['rect', 'ellipse'] as const)('allows immediate resizing of a new %s and reopens it from Markdown', async kind => {
    await mount([board([])]);
    const drawn = await draw(kind);
    const original = path(drawn.id);
    const grip = handle('se');
    await dragBy(grip, center(grip), [80, 60]);
    expectSelection(drawn.id);
    expect(writes).toHaveLength(2);
    const expected = { ...drawn, points: [[100, 120], [380, 280]] };
    const saved = writes[1];
    expect(validateBoardDocument(saved)).toBe(true);
    expect(saved.strokes).toEqual([expected]);
    const committed = path(drawn.id);
    expect(committed).not.toBe(original);
    const parsed = parseBoardFromMarkdown(serializeBoardToMarkdown(saved));
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.board.strokes).toEqual([expected]);
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount([parsed.board]);
    expect(path(drawn.id)).toBe(committed);
    expect(writes).toHaveLength(2);
  });

  it.each(['freehand', 'arrow'] as const)('selects a %s stroke without offering resize handles', async kind => {
    const stroke: RedlineStroke = { id: kind, kind, points: [[100, 120], [300, 120]] };
    await mount([board([stroke])]);
    await clickAt(body(kind), [200, 120]);
    expect(body(kind).closest('.is-selected')).not.toBeNull();
    expectNoFrame();
    expect(writes).toHaveLength(0);
  });

  it('resizes the first rectangle above a later overlapping rectangle and arrow', async () => {
    // Both later strokes cross the padded east handle of the first rectangle.
    const other: RedlineStroke = { ...rect, id: 'other', points: [[240, 90], [307, 250]] };
    const arrow: RedlineStroke = { id: 'arrow', kind: 'arrow', points: [[307, 170], [410, 170]] };
    await mount([board([rect, other, arrow])]);
    await select();
    const svg = one<SVGSVGElement>('.sb-strokes-svg');
    const groups = svg.querySelectorAll('.sb-stroke-group');
    expect(Array.from(groups, group => group.querySelector('[data-stroke-id]')?.getAttribute('data-stroke-id')))
      .toEqual([rect.id, other.id, arrow.id]);
    expect(groups[2].nextElementSibling).toBe(one('[data-stroke-selection-layer="rect"]'));

    const grip = handle('e');
    await dragBy(grip, center(grip), [40, 0]);
    expectSelection(rect.id);
    expect(writes).toHaveLength(1);
    expect(writes[0].strokes).toEqual([{ ...rect, points: [[100, 120], [340, 220]] }, other, arrow]);
  });

  it.each([0, 1])('keeps selection, camera and history intact on a handle click with %ipx travel', async travel => {
    await mount([board([])]);
    const drawn = await draw('rect');
    const before = camera(), original = path(drawn.id);
    const grip = handle('nw');
    await clickAt(grip, center(grip), travel);
    await advance(500);
    expect(camera()).toEqual(before);
    expectSelection(drawn.id);
    expect(path(drawn.id)).toBe(original);
    expect(writes).toHaveLength(1);
    await key('z', { metaKey: true });
    expect(host.querySelector('[data-stroke-id]')).toBeNull();
    expect(writes).toHaveLength(2);
    expect(writes[1].strokes).toEqual([]);
  });

  it.each(['minimum', 'maximum', 'Ctrl+wheel'])('compensates handle sizes and drag distance at %s zoom', async zoom => {
    await mount();
    await select();
    const before = camera().scale;
    if (zoom === 'Ctrl+wheel') {
      // happy-dom's WheelEvent constructor drops modifier keys and mouse coordinates.
      await dispatch(stage(), Object.assign(new WheelEvent('wheel', {
        bubbles: true, cancelable: true, deltaY: -60,
      }), { ctrlKey: true, ...client([200, 170]) }));
      await advance(120);
      expect(camera().scale).toBeGreaterThan(before);
    } else {
      const limit = zoom === 'minimum' ? MIN_SCALE : MAX_SCALE;
      const steps = Math.ceil(Math.abs(limit - before) / 0.1);
      for (let i = 0; i < steps; i++) await key(zoom === 'minimum' ? '-' : '+');
      expect(camera().scale).toBe(limit);
    }

    const { scale } = camera();
    // SVG dimensions are rounded to tenths of a world unit.
    for (const dir of directions) {
      for (const [el, pixels] of [[handle(dir), 8], [hitArea(dir), 18]] as const) {
        for (const dim of ['width', 'height']) {
          expect(Math.abs(attr(el, dim) * scale - pixels)).toBeLessThan(0.1);
        }
      }
    }
    expect(Math.abs((attr(frame(), 'width') - 200) * scale - 12)).toBeLessThan(0.1);
    expect(Math.abs((attr(frame(), 'height') - 100) * scale - 12)).toBeLessThan(0.1);
    expect(writes).toHaveLength(0);

    const grip = handle('e');
    const dx = 18 / scale;
    await dragBy(grip, center(grip), [dx, 0]);
    expect(writes).toHaveLength(1);
    expect(writes[0].strokes).toEqual([{ ...rect, points: [[100, 120], [Math.round(300 + dx), 220]] }]);
  });
});

describe.each([rect, ellipse])('resizing a selected $kind', shape => {
  it.each([
    ['nw', [-40, -40], [[60, 80], [300, 220]]],
    ['n', [40, -40], [[100, 80], [300, 220]]],
    ['ne', [50, -40], [[100, 80], [350, 220]]],
    ['e', [50, 30], [[100, 120], [350, 220]]],
    ['se', [50, 20], [[100, 120], [350, 240]]],
    ['s', [-30, 20], [[100, 120], [300, 240]]],
    ['sw', [-40, 20], [[60, 120], [300, 240]]],
    ['w', [-40, -20], [[60, 120], [300, 220]]],
  ] as const)('resizes from %s while keeping the opposite side fixed', async (dir, delta, points) => {
    await mount([board([shape])]);
    await select(shape);
    const grip = handle(dir);
    const [x, y] = center(grip);
    const box = frame();
    const [cx, cy] = center(box);
    const horizontal = dir.includes('w') ? -1 : dir.includes('e') ? 1 : 0;
    const vertical = dir.includes('n') ? -1 : dir.includes('s') ? 1 : 0;
    expect(x).toBeCloseTo(cx + horizontal * attr(box, 'width') / 2, 0);
    expect(y).toBeCloseTo(cy + vertical * attr(box, 'height') / 2, 0);
    await dragBy(grip, [x, y], delta);
    expect(writes).toHaveLength(1);
    expect(writes[0].strokes).toEqual([{ ...shape, points }]);
    expectSelection(shape.id);
  });
});

describe('resize preview and commit', () => {
  it.each([
    ['handle center', handle, 0],
    ['outer hit area', hitArea, 7],
  ] as const)('shrinks immediately from the %s and skips saving at the origin', async (_, getGrip, offsetPx) => {
    await mount();
    await select();
    const original = path();
    const { scale } = camera();
    const grip = getGrip('se');
    const [x, y] = center(grip);
    const offset = offsetPx / scale;
    const drag = await grab(grip, [x + offset, y + offset]);
    const inward = 6 / scale;
    await drag.move(-inward, -inward);
    expect(path()).toBe(buildSketchPath({
      ...rect, points: [[100, 120], [Math.round(300 - inward), Math.round(220 - inward)]],
    }));
    expect(writes).toHaveLength(0);

    await drag.move(30, 20);
    expect(path()).toBe(buildSketchPath({ ...rect, points: [[100, 120], [330, 240]] }));
    await drag.move(0, 0);
    expect(path()).toBe(original);
    await drag.release(0, 0);
    await advance(500);
    expect(path()).toBe(original);
    expectSelection(rect.id);
    expect(writes).toHaveLength(0);
  });

  it.each([2, 8])('commits a fast %ipx inward resize on pointerup without a pointermove', async pixels => {
    await mount();
    await select();
    const grip = handle('e');
    const dx = -pixels / camera().scale;
    const drag = await grab(grip, center(grip));
    await drag.release(dx, 0);
    expect(writes).toHaveLength(1);
    expect(writes[0].strokes).toEqual([{ ...rect, points: [[100, 120], [Math.round(300 + dx), 220]] }]);
    expectSelection(rect.id);
  });

  it('previews each pointermove without saving, commits once, and undoes and redoes in one step', async () => {
    const initial = board();
    await mount([initial]);
    await key('-');
    await select();
    const original = path();
    const width = attr(frame(), 'width'), height = attr(frame(), 'height');
    const grip = handle('se');
    const drag = await grab(grip, center(grip));
    await drag.move(50, 0);
    await advance(16);
    const wider = path();
    expect(wider).not.toBe(original);
    expect(attr(frame(), 'width') - width).toBeCloseTo(50);
    expect(attr(frame(), 'height')).toBe(height);
    expect(writes).toHaveLength(0);

    await drag.move(50, 60);
    await advance(16);
    const preview = path();
    expect(preview).not.toBe(wider);
    expect(attr(frame(), 'height') - height).toBeCloseTo(60);
    await advance(500);
    expect(initial.strokes).toEqual([rect]);
    expect(writes).toHaveLength(0);
    await drag.release(50, 60);
    await advance(500);
    const resized = { ...rect, points: [[100, 120], [350, 280]] };
    expect(path()).toBe(preview);
    expect(writes).toHaveLength(1);
    expect(writes[0].strokes).toEqual([resized]);

    await key('z', { metaKey: true });
    expect(path()).toBe(original);
    expect(writes.at(-1)?.strokes).toEqual([rect]);
    await key('Z', { metaKey: true, shiftKey: true });
    expect(path()).toBe(preview);
    expect(writes.at(-1)?.strokes).toEqual([resized]);
    expect(writes).toHaveLength(3);
  });

  it('follows an edge across its opposite and continues resizing from the fixed anchor', async () => {
    await mount();
    await select();
    const grip = handle('e');
    const drag = await grab(grip, center(grip));
    for (const [dx, left, right] of [[-160, 100, 140], [-198, 100, 108], [-202, 92, 100], [-240, 60, 100]]) {
      await drag.move(dx, 70);
      expect(path()).toBe(buildSketchPath({ ...rect, points: [[left, 120], [right, 220]] }));
      expect(writes).toHaveLength(0);
    }
    await drag.release(-240, 70);
    expect(writes).toHaveLength(1);
    expect(writes[0].strokes).toEqual([{ ...rect, points: [[60, 120], [100, 220]] }]);
  });

  it('responds to Shift during a corner drag and keeps the original ratio after flipping both axes', async () => {
    await mount();
    await select();
    const grip = handle('se');
    const drag = await grab(grip, center(grip));
    await drag.move(60, -50);
    expect(path()).toBe(buildSketchPath({ ...rect, points: [[100, 120], [360, 170]] }));
    await drag.move(60, -50, { shiftKey: true });
    expect(path()).toBe(buildSketchPath({ ...rect, points: [[100, 120], [360, 250]] }));
    await drag.move(-220, -130, { shiftKey: true });
    expect(path()).toBe(buildSketchPath({ ...rect, points: [[40, 90], [100, 120]] }));
    expect(writes).toHaveLength(0);
    await drag.release(-220, -140, { shiftKey: true });
    expect(writes).toHaveLength(1);
    expect(writes[0].strokes).toEqual([{ ...rect, points: [[20, 80], [100, 120]] }]);
  });

  it('clamps both dimensions to 8px when dragging the outer hit area into the opposite corner', async () => {
    await mount();
    await select();
    const hit = hitArea('nw');
    const [x, y] = center(hit);
    await dragBy(hit, [x - 0.4 * attr(hit, 'width'), y], [199, 99]);
    expect(writes).toHaveLength(1);
    expect(writes[0].strokes).toEqual([{ ...rect, points: [[292, 212], [300, 220]] }]);
  });

  it('does not save a drag back to the original bounds of a reversed ellipse', async () => {
    await mount([board([ellipse])]);
    await select(ellipse);
    const original = path(ellipse.id);
    const grip = handle('se');
    const drag = await grab(grip, center(grip));
    await drag.move(60, 60);
    expect(path(ellipse.id)).not.toBe(original);
    await drag.release(0, 0);
    await advance(500);
    expectSelection(ellipse.id);
    expect(path(ellipse.id)).toBe(original);
    expect(writes).toHaveLength(0);
  });
});

describe('resize cancellation', () => {
  const switchTo = (slug: string) => act(async () => one(`[data-board-tab-slug="${slug}"]`).click());

  it.each(['Escape', 'pointercancel', 'blur', 'lostpointercapture', 'board switch', 'read-only', 'pen', 'Space', 'Inbox'])(
    'discards the preview on %s and ignores late pointer events', async reason => {
      const initial = board();
      // Reuse the same ID so a stale preview would also be visible on the second board.
      const other: RedlineStroke = { ...rect, points: [[20, 40], [220, 80]] };
      await mount([initial, board([other], 'beta')]);
      await select();
      const original = path();
      const grip = handle('se');
      const drag = await grab(grip, center(grip));
      await drag.move(120, 70);
      await advance(16);
      expect(path()).not.toBe(original);
      expect(writes).toHaveLength(0);

      if (reason === 'Escape') {
        await key('Escape');
        expectSelection(rect.id);
      } else if (reason === 'blur') {
        await dispatch(window, new Event('blur'));
      } else if (reason === 'board switch') {
        await switchTo('beta');
        expectNoFrame();
      } else if (reason === 'read-only') {
        await mount([initial], 'public');
        expect(host.querySelector('[data-stroke-hit]')).toBeNull();
        expectNoFrame();
      } else if (reason === 'pen') {
        await key('p');
        expect(stage().classList.contains('tool-pen')).toBe(true);
        expectNoFrame();
      } else if (reason === 'Space') {
        await key(' ', { code: 'Space' });
        expect(stage().classList.contains('tool-pan')).toBe(true);
        expectNoFrame();
      } else if (reason === 'Inbox') {
        await key('i');
        expect(one('.sb-app-shell').dataset.overlay).toBe('inbox');
        expect(host.querySelector('[data-inbox-panel]')).not.toBeNull();
        expectNoFrame();
      } else {
        await pointer(grip, reason, center(grip));
      }
      const expected = reason === 'board switch' ? buildSketchPath(other) : original;
      expect(path()).toBe(expected);
      expect(host.querySelector('.sb-stroke-group.is-resizing')).toBeNull();
      await drag.move(180, 100);
      expect(path()).toBe(expected);
      await drag.release(180, 100);
      await advance(500);
      expect(path()).toBe(expected);
      if (reason === 'board switch') {
        await switchTo('alpha');
        expect(path()).toBe(original);
      } else if (reason === 'Space') {
        await dispatch(window, new KeyboardEvent('keyup', { key: ' ', code: 'Space' }));
        expectSelection(rect.id);
      } else if (reason === 'Inbox') {
        expectNoFrame();
      }
      expect(initial.strokes).toEqual([rect]);
      expect(writes).toHaveLength(0);
    });
});

describe('resize controls outside Select', () => {
  it('keeps the pen active without resize handles throughout two consecutive freehand strokes', async () => {
    await mount();
    await select();
    await key('p');
    expectNoFrame();
    for (const y of [280, 330]) {
      await pointer(stage(), 'pointerdown', [100, y]);
      await pointer(stage(), 'pointermove', [200, y + 10]);
      expectNoFrame();
      await pointer(stage(), 'pointerup', [300, y]);
      expect(stage().classList.contains('tool-pen')).toBe(true);
      expectNoFrame();
    }
    expect(host.querySelectorAll('[data-stroke-kind="freehand"]')).toHaveLength(2);
    expect(writes).toHaveLength(2);
    expect(writes[1].strokes?.map(stroke => stroke.points)).toEqual([
      rect.points, [[100, 280], [200, 290], [300, 280]], [[100, 330], [200, 340], [300, 330]],
    ]);
  });

  it('shows both shapes on a public board without any resize controls', async () => {
    await mount([board([rect, ellipse])], 'public');
    expect(host.querySelectorAll('[data-stroke-id]')).toHaveLength(2);
    expect(host.querySelector('[data-stroke-hit]')).toBeNull();
    expectNoFrame();
    expect(writes).toHaveLength(0);
  });

  it.each([
    ['pan', 'h'], ['lasso', 's'], ['pen', 'p'], ['ellipse', 'o'], ['rect', 'r'], ['arrow', 'l'],
    ['erase', 'e'], ['text', 't'], ['connect', 'a'], ['connect-dashed', 'a'],
  ])('hides the selected shape’s frame and handles when switching to %s', async (tool, shortcut) => {
    await mount();
    await select();
    const original = path();
    await key(shortcut, { shiftKey: tool === 'connect-dashed' });
    expect(stage().classList.contains('tool-' + tool)).toBe(true);
    expect(path()).toBe(original);
    expectNoFrame();
    expect(writes).toHaveLength(0);
  });
});

describe('other gestures on a selected shape', () => {
  it.each(['click', 'drag'])('clears stroke selection on a card %s so Backspace leaves the shape intact', async gesture => {
    const initial = board();
    initial.items = [{
      id: 'card', x: 400, y: 120, width: 240, sourceKind: 'other', createdAt: initial.updatedAt,
      title: 'Evidence', verdict: 'none', tags: [],
    }];
    await mount([initial]);
    await select();
    const original = path();
    const card = one('[data-node-id="card"]');
    const drag = await grab(card, [460, 160]);
    expect(host.querySelector('.sb-stroke-group.is-selected')).toBeNull();
    expectNoFrame();
    if (gesture === 'drag') {
      await drag.move(50, 30);
      await drag.release(50, 30);
      expect(writes[0].items[0]).toMatchObject({ id: 'card', x: 450, y: 150 });
      expect(writes[0].strokes).toEqual([rect]);
    } else {
      await drag.release(0, 0);
      await dispatch(card, new MouseEvent('click', { bubbles: true, detail: 1, ...client([460, 160]) }));
      expect(one('.sb-app-shell').dataset.overlay).toBe('evidence');
      await key('Escape');
    }
    expect(one('.sb-app-shell').dataset.overlay).toBe('none');
    expectNoFrame();
    await key('Backspace');
    await advance(500);
    expect(path()).toBe(original);
    expect(writes).toHaveLength(gesture === 'drag' ? 1 : 0);
  });

  it('also clears a selected connection when dragging a note', async () => {
    const note = { id: 'a', x: 100, y: 300, width: 200, text: 'Margin note' };
    const connection = { id: 'link', fromId: 'a', toId: 'b' };
    await mount([{
      ...board(), judgmentNotes: [note, { ...note, id: 'b', x: 500 }], connections: [connection],
    }]);
    await clickAt(one('[data-edge-hit="link"]'), [400, 360]);
    expect(host.querySelector('.sb-edge-group.is-selected')).not.toBeNull();
    await dragBy(one('[data-node-id="a"]'), [150, 340], [30, 20]);
    expect(host.querySelector('.sb-edge-group.is-selected')).toBeNull();
    await key('Backspace');
    expect(writes).toHaveLength(1);
    expect(writes[0].judgmentNotes[0]).toMatchObject({ id: 'a', x: 130, y: 320 });
    expect(writes[0].connections).toEqual([connection]);
  });

  it.each(['Backspace', 'Delete'])('moves by the outline and removes only the selected shape with %s', async name => {
    const other: RedlineStroke = { ...ellipse, points: [[400, 100], [550, 260]] };
    await mount([board([rect, other])]);
    await select();
    await dragBy(body(rect.id), [200, 120], [50, 30]);
    expect(writes).toHaveLength(1);
    expect(writes[0].strokes).toEqual([{ ...rect, points: [[150, 150], [350, 250]] }, other]);
    expectSelection(rect.id);
    await key(name);
    expect(host.querySelector('[data-stroke-id="rect"]')).toBeNull();
    expectNoFrame();
    expect(writes).toHaveLength(2);
    expect(writes[1].strokes).toEqual([other]);
  });

  it('deselects on an empty canvas click so Delete leaves the shape alone', async () => {
    await mount();
    await select();
    const original = path();
    await clickAt(stage(), [480, 360]);
    expect(body(rect.id).closest('.is-selected')).toBeNull();
    expectNoFrame();
    await key('Delete');
    expect(path()).toBe(original);
    expect(writes).toHaveLength(0);
  });
});
