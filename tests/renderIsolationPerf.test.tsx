// @vitest-environment happy-dom
import { act, type FC, type NamedExoticComponent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { defaultWebAdapter, type WorkspaceAdapter } from '../src/api/storageAdapter';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { createBoard } from '../src/core/store';
import { BoardLayoutCache } from '../src/core/storyboardBoardCache';
import type { BoardDocument, CanvasNode, WorkspaceState } from '../src/core/types';

const { track, renders } = await vi.hoisted(async () => {
  const { memo } = await import('react');
  const renders = new Map<string, number>();
  type Key<P> = string | ((props: P) => string);

  function track<P extends object>(comp: NamedExoticComponent<P>, key: Key<P>): NamedExoticComponent<P>;
  function track<P extends object>(comp: FC<P>, key: Key<P>): FC<P>;
  function track<P extends object>(comp: FC<P>, key: Key<P>) {
    const spy = (render: FC<P>) => (props: P) => {
      const id = typeof key === 'string' ? key : key(props);
      renders.set(id, (renders.get(id) ?? 0) + 1);
      return render(props);
    };
    // Count execution inside the original memo boundary so a bailout costs zero.
    if ('$$typeof' in comp && comp.$$typeof === Symbol.for('react.memo')) {
      const { type, compare } = comp as NamedExoticComponent<P> & {
        type: FC<P>;
        compare: ((prev: Readonly<P>, next: Readonly<P>) => boolean) | null;
      };
      return memo(spy(type), compare ?? undefined);
    }
    return spy(comp);
  }
  return { track, renders };
});

vi.mock(import('../src/App'), async original => {
  const real = await original();
  return { ...real, App: track(real.App, 'App') };
});
vi.mock(import('../src/components/WavyHoseNav'), async original => {
  const real = await original();
  return { ...real, WavyHoseNav: track(real.WavyHoseNav, 'WavyHoseNav') };
});
vi.mock(import('../src/components/EvidenceDrawer'), async original => {
  const real = await original();
  return { ...real, EvidenceDrawer: track(real.EvidenceDrawer, 'EvidenceDrawer') };
});
vi.mock(import('../src/components/InboxPanel'), async original => {
  const real = await original();
  return { ...real, InboxPanel: track(real.InboxPanel, 'InboxPanel') };
});
vi.mock(import('../src/components/SourceCard'), async original => {
  const real = await original();
  return { ...real, SourceCard: track(real.SourceCard, ({ item }) => item.id) };
});
vi.mock(import('../src/components/NoteCard'), async original => {
  const real = await original();
  return {
    ...real,
    AINoteView: track(real.AINoteView, ({ note }) => note.id),
    JudgmentNoteView: track(real.JudgmentNoteView, ({ note }) => note.id),
  };
});
vi.mock(import('../src/components/canvas/CanvasNodesLayer'), async original => {
  const real = await original();
  return { ...real, CanvasNodesLayer: track(real.CanvasNodesLayer, 'CanvasNodesLayer') };
});
vi.mock(import('../src/components/canvas/CanvasToolbar'), async original => {
  const real = await original();
  return { ...real, CanvasToolbar: track(real.CanvasToolbar, 'CanvasToolbar') };
});

const stamp = '2026-12-23T00:00:00Z';
const position = (i: number) => ({ x: 100 + (i % 6) * 460, y: 350 + Math.floor(i / 6) * 340, width: 240 });
const board: BoardDocument = {
  ...createBoard({ slug: 'render-isolation', title: 'Opening sequence', updatedAt: stamp }),
  items: Array.from({ length: 30 }, (_, i) => ({
    ...position(i), id: `item-${i}`, title: `Shot ${i + 1}`, sourceKind: 'other', createdAt: stamp,
    description: 'Wide shot with room for the opening titles.', tags: ['reference'], verdict: 'none',
  })),
  aiNotes: Array.from({ length: 6 }, (_, i) => ({
    ...position(30 + i), id: `ai-${i}`, sourceItemId: `item-${24 + i}`,
    breakdown: { sourceKind: 'other', keyTakeaway: 'Leave space for type', tradeoff: 'Less detail', whenToUse: 'Titles' },
  })),
  judgmentNotes: Array.from({ length: 6 }, (_, i) => ({
    ...position(36 + i), id: `note-${i}`, sourceItemId: `item-${24 + i}`, text: `Try crop ${i + 1}`,
  })),
  connections: [
    { id: 'edge-right', fromId: 'item-0', toId: 'item-1' },
    { id: 'edge-down', fromId: 'item-0', toId: 'item-6' },
    ...Array.from({ length: 6 }, (_, i) => [
      { id: `shot-${i}`, fromId: `item-${18 + i}`, toId: `item-${24 + i}` },
      { id: `analysis-${i}`, fromId: `item-${24 + i}`, toId: `ai-${i}` },
      { id: `review-${i}`, fromId: `ai-${i}`, toId: `note-${i}` },
    ]).flat(),
  ],
  strokes: [
    { id: 'rect', kind: 'rect', seed: 37, points: [[100, 60], [300, 170]] },
    { id: 'oval', kind: 'ellipse', points: [[850, 100], [970, 200]] },
    { id: 'arrow', kind: 'arrow', points: [[960, 220], [1100, 310]] },
    { id: 'ink', kind: 'freehand', points: [[500, 90], [540, 80], [600, 90]] },
  ],
};

function counts(since?: ReadonlyMap<string, number>) {
  const count = (id: string) => (renders.get(id) ?? 0) - (since?.get(id) ?? 0);
  const sum = (nodes: CanvasNode[]) => nodes.reduce((n, node) => n + count(node.id), 0);
  const item0 = count('item-0');
  const otherSources = sum(board.items.slice(1));
  const AINoteView = sum(board.aiNotes);
  const JudgmentNoteView = sum(board.judgmentNotes);
  const staticCards = otherSources + AINoteView + JudgmentNoteView;
  return {
    App: count('App'), WavyHoseNav: count('WavyHoseNav'),
    EvidenceDrawer: count('EvidenceDrawer'), InboxPanel: count('InboxPanel'),
    CanvasNodesLayer: count('CanvasNodesLayer'), CanvasToolbar: count('CanvasToolbar'),
    SourceCardItem0: item0, SourceCardOther29: otherSources, AINoteView, JudgmentNoteView,
    staticCards, totalCards: item0 + staticCards,
  };
}

let host: HTMLElement;
let root: Root;
const saveBoard = vi.fn(async (next: BoardDocument) => next);
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

function one<T extends Element = HTMLElement>(selector: string) {
  const el = host.querySelector<T>(selector);
  if (!el) throw new Error('Missing ' + selector);
  return el;
}

function path(selector: string) {
  const d = one<SVGPathElement>(selector).getAttribute('d');
  if (!d) throw new Error('Empty path ' + selector);
  return d;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
  const size = { width: 1440, height: 900 };
  const cache = new BoardLayoutCache();
  // Restore a 1:1 camera so client deltas are also world deltas.
  cache.viewports.set(board.id, {
    x: 0, y: 0, scale: 1, userTouched: true, stageWidth: size.width, stageHeight: size.height,
  });
  const workspace: WorkspaceState = {
    mode: 'local', boards: [structuredClone(board)], inbox: [],
    site: { title: 'Studio', subtitle: '', author: '', handle: '', bio: '' },
  };
  const adapter: WorkspaceAdapter = {
    ...defaultWebAdapter, peekCachedWorkspace: () => workspace, loadWorkspace: async () => workspace,
    getLayoutCache: () => cache, saveBoard,
  };
  renders.clear();
  saveBoard.mockClear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<App adapter={adapter} openingSize={size} disableHashSync />));
  // The first paint mounts offscreen cards. Their height measurement runs in a later frame.
  await advance(32);
  await advance(320);
  expect(host.querySelectorAll('[data-node-wrapper]')).toHaveLength(42);
  expect(host.querySelectorAll('.sb-edge-path')).toHaveLength(20);
  expect(host.querySelectorAll('[data-stroke-id]')).toHaveLength(4);
  for (const [name, hits] of Object.entries(counts())) expect(hits, name + ' on mount').toBeGreaterThan(0);
  renders.clear();
  await advance(320);
  expect([...renders], 'idle renders before input').toEqual([]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Point = [number, number];
function pointer(target: EventTarget, type: string, [clientX, clientY]: Point) {
  return act(async () => {
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 7, isPrimary: true, pointerType: 'mouse',
      button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY,
    }));
  });
}

async function move20(
  label: string, target: EventTarget, [x, y]: Point, [dx, dy]: Point, checkFrame: (i: number) => void,
) {
  const afterDown = new Map(renders);
  for (let i = 1; i <= 20; i++) {
    x += dx;
    y += dy;
    await pointer(target, 'pointermove', [x, y]);
    await advance(16);
    checkFrame(i);
  }
  expect(saveBoard).not.toHaveBeenCalled();
  const measured = counts();
  console.info(label, afterDown.size ? { moves20: counts(afterDown), downAnd20Moves: measured } : { moves20: measured });
  await pointer(target, 'pointerup', [x, y]);
  return measured;
}

it('drags item-0 with live edges without rendering the shell, toolbar or 41 static cards', async () => {
  const wrapper = () => one('[data-node-wrapper="item-0"]');
  const startX = parseFloat(wrapper().style.left);
  const edge = () => path('[data-edge-id="edge-right"] path.sb-edge-path');
  let previous = edge();
  const start: Point = [140, 390];
  await pointer(one('[data-node-id="item-0"]'), 'pointerdown', start);
  renders.clear();
  const measured = await move20('SourceCard drag', window, start, [8, 4], i => {
    expect(parseFloat(wrapper().style.left) - startX).toBeCloseTo(i * 8);
    const d = edge();
    expect(d).not.toBe(previous);
    previous = d;
  });
  expect(saveBoard).toHaveBeenCalledOnce();
  expect(saveBoard.mock.calls[0][0].items[0]).toMatchObject({ id: 'item-0', x: 260, y: 430 });
  expect(measured).toMatchObject({ WavyHoseNav: 0, staticCards: 0, CanvasToolbar: 0 });
});

const strokeTargets = { WavyHoseNav: 0, CanvasNodesLayer: 0, totalCards: 0, CanvasToolbar: 0 };

it('draws a live freehand stroke without rendering the shell, nodes or toolbar', async () => {
  await act(async () => one('button[aria-label="Redline pen"]').click());
  await advance(100);
  const stage = one('.sb-canvas-stage.tool-pen');
  const start: Point = [530, 180];
  let length = 0;
  renders.clear();
  await pointer(stage, 'pointerdown', start);
  const measured = await move20('Freehand pen', stage, start, [10, 0], () => {
    const d = path('.sb-strokes-svg > path');
    expect(d.length).toBeGreaterThan(length);
    length = d.length;
  });
  expect(measured).toMatchObject(strokeTargets);
});

it('resizes the rectangle from its SE handle without rendering the shell, nodes or toolbar', async () => {
  const hit = one<SVGPathElement>('[data-stroke-hit="rect"]');
  await pointer(hit, 'pointerdown', [200, 60]);
  await pointer(hit, 'pointerup', [200, 60]);
  await advance(100);
  const grip = one<SVGRectElement>('[data-stroke-resize-handle="se"]');
  const attr = (name: string) => Number(grip.getAttribute(name));
  const start: Point = [attr('x') + attr('width') / 2, attr('y') + attr('height') / 2];
  const rect = () => path('[data-stroke-id="rect"]');
  let previous = rect();
  renders.clear();
  await pointer(grip, 'pointerdown', start);
  const measured = await move20('Rectangle SE resize', window, start, [6, 6], () => {
    const d = rect();
    expect(d).not.toBe(previous);
    previous = d;
  });
  expect(measured).toMatchObject(strokeTargets);
});
