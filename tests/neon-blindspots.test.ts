import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import {
  act, Children, createElement, isValidElement, StrictMode, useLayoutEffect,
  type ComponentProps, type ElementType, type FC, type ReactElement, type ReactNode,
} from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import * as client from '../src/api/client';
import { StoryboardCanvas } from '../src/components/StoryboardCanvas';
import { WavyHoseNav } from '../src/components/WavyHoseNav';
import { EvidenceDrawer } from '../src/components/EvidenceDrawer';
import { VerdictPlunger } from '../src/components/VerdictPlunger';
import { InboxPanel } from '../src/components/InboxPanel';
import { MobileStream } from '../src/components/MobileStream';
import { AINoteView, JudgmentNoteView } from '../src/components/NoteCard';
import { SourceCard } from '../src/components/SourceCard';
import { CardActionShell } from '../src/components/CardActionShell';
import { RubberHoseStage } from '../src/components/RubberHoseStage';
import { MARGIN_NOTE_CAST, type MarginCharacterKind } from '../src/core/characterCast';
import type { DeckCardId } from '../src/core/indexDeck';
import { addStroke, createBoard, filterItemsForStream, promoteInboxItemToBoard } from '../src/core/store';
import { isSiteConfig, isValidBoardSlug, validateBoardDocument } from '../src/core/types';
import type { BoardDocument, CanvasItem, InboxItem, RedlineStroke, WorkspaceState } from '../src/core/types';
import { ContentRepository } from '../src/server/localApiPlugin';

const site = { title: 'Library', subtitle: '', author: '', handle: '', bio: '' };
const date = '2026-12-18T00:00:00Z';
function board(slug: string): BoardDocument {
  const item: CanvasItem = {
    id: 'post', x: 0, y: 0, width: 380, sourceKind: 'other', title: slug + ' source',
    tags: [], createdAt: date, verdict: 'none',
  };
  return {
    ...createBoard({ slug, title: slug, updatedAt: date }), items: [item],
    judgmentNotes: [{ id: 'note', text: 'original', x: 400, y: 0, width: 200 }],
  };
}

const roots: Root[] = [];
afterEach(async () => {
  await act(async () => { for (const root of roots.splice(0)) root.unmount(); });
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// The project runs Vitest in Node. Let React run the real hooks and effects,
// retaining the returned elements so tests can drive their actual event handlers.
// Nothing is painted, so the root only needs an event target, not a DOM library.
async function mount<P extends object>(
  Component: FC<P>, props: () => P, strict = false, hosts?: Record<string, object>,
) {
  if (!roots.length) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', Object.assign(new EventTarget(), {
      document: new EventTarget(), HTMLIFrameElement: class {}, innerWidth: 1280, setTimeout, clearTimeout,
    }));
  }
  const fragment = Object.assign(new EventTarget(), { nodeType: 11, ownerDocument: window.document });
  const root = createRoot(fragment as unknown as DocumentFragment);
  roots.push(root);
  let elements: ReactElement[] = [];
  let navElements: ReactElement[] = [];
  function collectInto(target: ReactElement[], node: ReactNode) {
    Children.forEach(node, child => {
      if (!isValidElement<{ children?: ReactNode }>(child)) return;
      target.push(child);
      collectInto(target, child.props.children);
    });
  }
  function SubProbe({ el }: { el: ReactElement }) {
    const fn = el.type as FC<Record<string, unknown>>;
    navElements = [];
    collectInto(navElements, fn(el.props as Record<string, unknown>) as ReactNode);
    useLayoutEffect(() => {
      if (!hosts) return;
      for (const element of navElements) {
        const { className, ref } = element.props as ComponentProps<'div'>;
        if (!ref || typeof ref !== 'object' || !className) continue;
        const host = hosts[className.split(' ')[0]];
        if (host) Object.assign(ref, { current: host });
      }
    });
    return null;
  }
  function Probe() {
    // Bind opt-in host refs before the component's effects subscribe to the DOM.
    useLayoutEffect(() => {
      if (!hosts) return;
      for (const element of [...elements, ...navElements]) {
        const { className, ref } = element.props as ComponentProps<'div'>;
        if (!ref || typeof ref !== 'object' || !className) continue;
        const host = hosts[className.split(' ')[0]];
        if (host) Object.assign(ref, { current: host });
      }
    });
    elements = [];
    const rendered = Component(props()) as ReactNode;
    if (isValidElement(rendered) && rendered.type === CardActionShell) {
      return createElement(SubProbe, { el: rendered });
    }
    collectInto(elements, rendered);
    const navEl = elements.find(el => el.type === WavyHoseNav);
    if (!navEl) navElements = [];
    return navEl ? createElement(SubProbe, { el: navEl }) : null;
  }
  const refresh = () => act(async () => {
    const child = createElement(Probe);
    root.render(strict ? createElement(StrictMode, null, child) : child);
  });
  await refresh();
  function all<T extends ElementType>(type: T) {
    return [...elements, ...navElements].filter(el => el.type === type).map(el => el.props as ComponentProps<T>);
  }
  function one<T extends ElementType>(type: T, match?: (props: ComponentProps<T>) => boolean) {
    const found = all(type).filter(props => !match || match(props));
    expect(found).toHaveLength(1);
    return found[0];
  }
  const detach = () => act(async () => { root.render(null); });
  return { all, one, refresh, detach, elements: () => [...elements, ...navElements] };
}

async function editor(
  boards = [board('alpha')], strict = false, mode: WorkspaceState['mode'] = 'local',
  options: { site?: WorkspaceState['site']; hosts?: Record<string, object> } = {},
) {
  const workspace: WorkspaceState = { mode, site: options.site ?? site, boards, inbox: [] };
  vi.spyOn(client, 'loadWorkspace').mockResolvedValue(workspace);
  const save = vi.spyOn(client, 'saveBoardRemote').mockImplementation(async next => next);
  const view = await mount(App, () => ({}), strict, options.hosts);
  const canvas = () => view.one(StoryboardCanvas);
  const typeNote = (text: string) => act(async () => canvas().onUpdateJudgmentNote('note', text));
  return { ...view, canvas, save, typeNote };
}

function advance(ms: number) {
  return act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

function settleTimers() {
  return advance(1_000);
}

function change(input: ComponentProps<'input'>, value: string) {
  return act(async () => input.onChange!({ target: { value } } as React.ChangeEvent<HTMLInputElement>));
}

function submit(form: ComponentProps<'form'>) {
  return act(async () => form.onSubmit!({ preventDefault() {} } as React.SubmitEvent<HTMLFormElement>));
}

describe('local editor', () => {
  it('saves both boards when switching during debounce', async () => {
    const app = await editor([board('alpha'), board('beta')]);
    await app.typeNote('first edit');
    const tabs = app.all('button').filter(b => b.className?.startsWith('sb-board-tab'));
    await act(async () => tabs[1].onClick!({} as React.MouseEvent<HTMLButtonElement>));
    expect(app.canvas().board.id).toBe('beta');
    await app.typeNote('second edit');
    await settleTimers();
    const saved = Object.fromEntries(app.save.mock.calls.map(([b]) => [b.id, b.judgmentNotes[0].text]));
    expect(saved).toEqual({ alpha: 'first edit', beta: 'second edit' });
  });

  it('keeps newer typing when an earlier save resolves', async () => {
    const app = await editor();
    let acknowledge!: () => void;
    app.save.mockImplementationOnce(next => new Promise(resolve => { acknowledge = () => resolve(next); }));
    await app.typeNote('first draft');
    await settleTimers();
    expect(app.save).toHaveBeenCalledOnce();
    await app.typeNote('revised draft');
    expect(app.canvas().board.judgmentNotes[0].text).toBe('revised draft');
    await act(async () => acknowledge());
    expect(app.canvas().board.judgmentNotes[0].text).toBe('revised draft');
  });

  it('keeps a promoted item on disk across a pending note save', async () => {
    const root = await mkdtemp(join(tmpdir(), 'neon-promotion-'));
    try {
      const repo = new ContentRepository(root);
      const initial = board('alpha');
      await repo.createBoard(initial);
      await repo.addInboxItem({ id: 'new', title: 'New', sourceKind: 'other', tags: [], createdAt: date });
      vi.spyOn(client, 'loadWorkspace').mockResolvedValue(await repo.readWorkspace());
      vi.spyOn(client, 'saveBoardRemote').mockImplementation(next => repo.saveBoard(next.id, next));
      vi.spyOn(client, 'promoteInboxRemote').mockImplementation((...args) => repo.promote(...args));
      const app = await mount(App, () => ({}));
      await act(async () => app.one(StoryboardCanvas).onUpdateJudgmentNote('note', 'changed'));
      await act(async () => app.one(StoryboardCanvas).onToggleInbox());
      await act(async () => app.one(InboxPanel).onPromote('new'));
      expect(app.one(StoryboardCanvas).board.items.map(i => i.id)).toContain('new');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
        await repo.readWorkspace();
      });
      const reloaded = await new ContentRepository(root).readWorkspace();
      expect(reloaded.inbox).toEqual([]);
      expect(reloaded.boards[0].judgmentNotes[0].text).toBe('changed');
      expect(reloaded.boards[0].items.map(i => i.id)).toEqual([initial.items[0].id, 'new']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('edits the selected board after a mobile to desktop resize', async () => {
    const alpha = board('alpha');
    const beta = board('beta');
    const app = await editor([alpha, beta]);
    const resize = (width: number) => act(async () => {
      window.innerWidth = width;
      window.dispatchEvent(new Event('resize'));
    });
    await resize(390);
    await act(async () => app.one(MobileStream).onSelectItem(beta, beta.items[0]));
    await resize(1280);
    const drawer = app.one(EvidenceDrawer);
    expect(drawer.board?.id).toBe('beta');
    await act(async () => drawer.onSetVerdict!('keep'));
    await settleTimers();
    expect(app.save.mock.calls.map(([b]) => b.id)).toEqual(['beta']);
  });

  it('sends a single save per action in StrictMode', async () => {
    const app = await editor([board('alpha')], true);
    await act(async () => app.canvas().onAddJudgmentNote(10, 20));
    await settleTimers();
    expect(app.save).toHaveBeenCalledTimes(1);
  });

  it('creates a valid slug when truncation lands on a separator', async () => {
    const app = await editor();
    const create = vi.spyOn(client, 'createBoardRemote').mockImplementation(async data =>
      createBoard({ ...data, updatedAt: date }));
    const add = app.one('button', b => !!b.className?.includes('add-tab'));
    await act(async () => add.onClick!({} as React.MouseEvent<HTMLButtonElement>));
    await change(app.one('input'), 'a'.repeat(47) + ' next');
    await submit(app.one('form'));
    const { slug } = create.mock.calls[0][0];
    expect(isValidBoardSlug(slug), slug).toBe(true);
  });

  it('keeps the URL for retry after a failed inbox capture', async () => {
    const app = await editor();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'Disk full' }, { status: 500 })));
    await act(async () => app.canvas().onToggleInbox());
    const panel = await mount(InboxPanel, () => app.one(InboxPanel));
    const field = () => panel.one('input', input => input.id === 'sb-url-input');
    const url = 'https://example.test/retry';
    await change(field(), url);
    await submit(panel.one('form'));
    await panel.refresh();
    expect(app.one(InboxPanel).error).toBe('Disk full');
    expect(field().value).toBe(url);
  });

  it('allows a second tag to be typed one character at a time', async () => {
    const app = await editor();
    await act(async () => app.canvas().onSelectItem(app.canvas().board.items[0]));
    const drawer = await mount(EvidenceDrawer, () => app.one(EvidenceDrawer));
    const field = () => drawer.one('input', input => input.type === 'text');
    for (const char of 'a,b') {
      await change(field(), String(field().value) + char);
      await drawer.refresh();
    }
    await act(async () => field().onBlur?.({ target: { value: field().value } } as React.FocusEvent<HTMLInputElement>));
    await settleTimers();
    expect(app.canvas().board.items[0].tags).toEqual(['a', 'b']);
  });
});

it('surfaces local workspace errors instead of loading stale public data', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/__local/workspace'
    ? Response.json({ error: 'Cannot read or write local content' }, { status: 500 })
    : Response.json({ mode: 'public', site, boards: [], inbox: [] })));
  await expect(client.loadWorkspace()).rejects.toThrow('Cannot read or write local content');
});

describe('canvas pointers', () => {
  async function startDrag() {
    const app = await editor();
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    const canvas = await mount(StoryboardCanvas, app.canvas);
    const target = { setPointerCapture: vi.fn(), closest: () => null };
    const down = {
      pointerId: 1, button: 0, clientX: 10, clientY: 10, stopPropagation() {}, target, currentTarget: target,
    } as unknown as React.PointerEvent;
    const pointer = (type: string, pointerId: number) => act(async () => {
      window.dispatchEvent(Object.assign(new Event(type), { pointerId, clientX: 46, clientY: 10 }));
    });
    return { app, canvas, down, pointer };
  }

  it('does not open evidence on the click following a drag', async () => {
    const { app, canvas, down, pointer } = await startDrag();
    await act(async () => canvas.one(SourceCard).onPointerDown!(down));
    await pointer('pointermove', 1);
    await pointer('pointerup', 1);
    expect(app.canvas().board.items[0].x).toBeGreaterThan(0);
    await canvas.refresh();
    await act(async () => canvas.one(SourceCard).onClick!({ stopPropagation() {} } as React.MouseEvent));
    expect(app.one(EvidenceDrawer).item?.id).toBeUndefined();
  });

  it('ends a cancelled note drag before the next pointer moves', async () => {
    const { app, canvas, down, pointer } = await startDrag();
    const note = await mount(JudgmentNoteView, () => canvas.one(JudgmentNoteView));
    const originalX = app.canvas().board.judgmentNotes[0].x;
    await act(async () => note.one('div', d => d.className === 'sb-note-unit').onPointerDown!(down as React.PointerEvent<HTMLDivElement>));
    await pointer('pointercancel', 1);
    await pointer('pointermove', 2);
    await pointer('pointerup', 2);
    expect(app.canvas().board.judgmentNotes[0].x).toBe(originalX);
  });
});

describe('rendered content and filtering', () => {
  it('isolates a board whose valid ID is all', async () => {
    const boards = [board('all'), board('beta')];
    expect(boards.every(validateBoardDocument)).toBe(true);
    const stream = await mount(MobileStream, () => ({ site, boards, onSelectItem: vi.fn() }));
    const chip = stream.one('button', b => b.children === 'all');
    await act(async () => chip.onClick!({} as React.MouseEvent<HTMLButtonElement>));
    expect(stream.all(SourceCard).map(card => card.item.title)).toEqual(['all source']);
  });

  it('uses the local asset route for a valid bare image filename', () => {
    const local = board('alpha');
    const item = local.items[0];
    item.sourceKind = 'screenshot';
    item.screenshotData = { imageAsset: 'sample.avif' };
    expect(validateBoardDocument(local)).toBe(true);
    const html = renderToStaticMarkup(createElement(SourceCard, { item }));
    expect(/<img [^>]*src="([^"]+)"/.exec(html)?.[1]).toBe('/content/assets/sample.avif');
  });

  it('shows a searchable Pinterest description in the drawer', () => {
    const local = board('alpha');
    const item = local.items[0];
    item.sourceKind = 'pinterest';
    item.pinterestData = { description: 'Twelve columns' };
    expect(validateBoardDocument(local)).toBe(true);
    expect(filterItemsForStream([local], { query: 'Twelve columns' })).toHaveLength(1);
    const html = renderToStaticMarkup(createElement(EvidenceDrawer, {
      board: local, item, editable: false, onClose: vi.fn(),
    }));
    expect(html).toContain('Twelve columns');
  });

  it('offers AVIF in the inbox file picker', () => {
    const html = renderToStaticMarkup(createElement(InboxPanel, {
      open: true, inbox: [], activeBoard: null, busy: false, error: null, onClose: vi.fn(),
      onCaptureUrl: vi.fn(), onPasteImageFile: vi.fn(), onPromote: vi.fn(), onDelete: vi.fn(),
    }));
    expect(/accept="([^"]+)"/.exec(html)?.[1].split(',')).toContain('image/avif');
  });
});

type Editor = Awaited<ReturnType<typeof editor>>;

async function keyDown(key: string, init: KeyboardEventInit = {}, target?: object) {
  const event = Object.assign(new Event('keydown', { cancelable: true }), { key, ...init });
  if (target) Object.defineProperty(event, 'target', { value: target });
  await act(async () => { window.dispatchEvent(event); });
  return event;
}

function click(button: ComponentProps<'button'>) {
  return act(async () => button.onClick!({ stopPropagation() {} } as React.MouseEvent<HTMLButtonElement>));
}

function selectBoard(app: Editor, index: number) {
  return click(app.all('button').filter(b => b.className?.startsWith('sb-board-tab'))[index]);
}

function attachToast(app: Editor) {
  let visible: string | null = null;
  const show = vi.fn((message: string) => { visible = message; });
  const hide = vi.fn(() => { visible = null; });
  Object.assign(app.one(RubberHoseStage).toastRef, { current: { show, hide } });
  return { show, hide, message: () => visible };
}

describe('workspace top bar', () => {
  it.each(['local', 'public'] as const)('renders no corner orb or StudioDrawer in %s mode', async mode => {
    const app = await editor([{ ...board('alpha'), published: true }], false, mode);
    expect(app.one('aside').className).toBe('sb-hose-nav-overlay');
    for (const { type, props } of app.elements()) {
      if (typeof type === 'function') expect(type.name).not.toBe('StudioDrawer');
      const { className } = props as { className?: string };
      expect(className?.split(/\s+/) ?? []).not.toContain('sb-corner-orb');
    }
    expect(app.canvas().overlayOpen).toBe(false);
  });

  it('publishes and unpublishes only the selected board from the board options menu', async () => {
    const app = await editor([board('alpha'), { ...board('beta'), published: true }]);
    async function togglePublishFromMenu() {
      await click(app.one('button', b => (b as Record<string, unknown>)['data-active-board-more'] === 'true'));
      await click(app.one('button', b => b['aria-label'] === 'Mark Public' || b['aria-label'] === 'Move to Draft'));
    }
    function expectPublished(id: string, published: boolean) {
      expect(app.canvas().board).toMatchObject({ id, published });
      expect(app.canvas().overlayOpen).toBe(false);
    }
    expectPublished('alpha', false);
    await selectBoard(app, 1);
    expectPublished('beta', true);
    await togglePublishFromMenu();
    expectPublished('beta', false);
    await selectBoard(app, 0);
    expectPublished('alpha', false);
    await togglePublishFromMenu();
    expectPublished('alpha', true);
    await selectBoard(app, 1);
    expectPublished('beta', false);
    await settleTimers();
    expect(app.save.mock.calls.map(([b]) => [b.id, b.published])).toEqual([['beta', false], ['alpha', true]]);
  });

  it('hides publication controls and leaves note shortcuts native in public mode', async () => {
    const app = await editor([{ ...board('alpha'), published: true }], false, 'public');
    expect(app.all('button').some(b => b['aria-label'] === 'Mark Public' || b['aria-label'] === 'Move to Draft')).toBe(false);
    expect(app.all('button').some(b => b['aria-label'] === 'New board')).toBe(false);
    expect(app.all('button').some(b => b.className?.includes('sb-pub-toggle'))).toBe(false);
    expect(app.all(InboxPanel)).toHaveLength(0);
    for (const init of [{ metaKey: true }, { ctrlKey: true }]) {
      expect((await keyDown('n', init)).defaultPrevented).toBe(false);
    }
    expect(app.canvas().board.judgmentNotes).toHaveLength(1);
    expect(app.save).not.toHaveBeenCalled();
  });
});

describe('Inbox pocket', () => {
  const url = 'https://example.test/idea';
  const link: InboxItem = { id: 'link', title: 'Idea', url, sourceKind: 'other', tags: [], createdAt: date };
  const shot: InboxItem = {
    id: 'shot', title: 'Image', sourceKind: 'screenshot', tags: [], createdAt: date,
    thumbnailAsset: 'sample.avif', screenshotData: { imageAsset: 'sample.avif' },
  };

  async function pocket() {
    const app = await editor();
    await keyDown('i');
    const panel = await mount(InboxPanel, () => app.one(InboxPanel));
    const field = () => panel.one('input', input => input.id === 'sb-url-input');
    const add = () => panel.one('button', b => b.type === 'submit');
    const rows = () => panel.all('div').flatMap(d => 'data-inbox-item' in d ? [d['data-inbox-item']] : []);
    async function capture() {
      await change(field(), '  ' + url + '  ');
      expect(add().disabled).toBe(false);
      await submit(panel.one('form'));
      await panel.refresh();
    }
    return { app, panel, field, add, rows, capture };
  }

  it('keeps just the Inbox heading, a borderless close control and a working URL form', async () => {
    const { app, panel, field, add, capture, rows } = await pocket();
    const save = vi.spyOn(client, 'captureUrlRemote').mockResolvedValue(link);
    const html = () => renderToStaticMarkup(createElement('aside', panel.one('aside')));
    expect(panel.one('aside')).toMatchObject({ 'aria-label': 'Private Inbox', 'data-inbox-panel': true });
    expect(panel.one('h2').children).toBe('Inbox');
    const expectCompact = () => {
      const markup = html();
      expect(markup).not.toMatch(/agent tip|kicker/i);
      expect(markup.replace(/<[^>]+>/g, ' ')).not.toMatch(/PRIVATE INBOX|NEVER PUBLISHED|[A-Z]{3,}\s+[A-Z]{3,}/);
    };
    expectCompact();
    expect(field()).toMatchObject({ type: 'text', inputMode: 'url' });
    await change(field(), '  ');
    expect(add().disabled).toBe(true);
    await submit(panel.one('form'));
    expect(save).not.toHaveBeenCalled();
    await capture();
    expect(save.mock.calls).toEqual([[url]]);
    expect(field().value).toBe('');
    expect(add().disabled).toBe(true);
    expect(rows()).toEqual(['link']);
    expect(app.canvas().inboxCount).toBe(1);
    expectCompact();
    const close = panel.one('button', b => b['aria-label'] === 'Close inbox');
    const control = renderToStaticMarkup(createElement('button', close));
    expect(control).toContain('<svg');
    expect(control).not.toContain('×');
    expect((await appDeclarations())('.' + close.className)).toMatch(/border:\s*(none|0)\s*;/);
    await click(close);
    await panel.refresh();
    expect(app.canvas().inboxOpen).toBe(false);
    expect(panel.all('aside')).toHaveLength(0);
  });

  it('retries an AVIF upload, deletes only the URL row and pins the image to the current board', async () => {
    const { app, panel, rows, capture } = await pocket();
    vi.spyOn(client, 'captureUrlRemote').mockResolvedValue(link);
    await capture();
    const bytes = Buffer.from('00000018667479706176696600000000617669666d6966310000000c6d64617401020304', 'hex');
    const image = new File([bytes], 'sample.avif', { type: 'image/avif' });
    vi.stubGlobal('FileReader', class {
      result = '';
      onload!: () => void;
      async readAsDataURL(file: File) {
        this.result = `data:${file.type};base64,${Buffer.from(await file.arrayBuffer()).toString('base64')}`;
        this.onload();
      }
    });
    const upload = vi.spyOn(client, 'pasteImageRemote')
      .mockRejectedValueOnce(new Error('Disk full')).mockResolvedValueOnce(shot);
    const pick = async () => {
      const file = panel.one('input', input => input.type === 'file');
      expect(file.accept?.split(',')).toContain('image/avif');
      const target = { files: [image], value: image.name };
      await act(async () => file.onChange!({ target } as unknown as React.ChangeEvent<HTMLInputElement>));
      await panel.refresh();
      expect(target.value).toBe('');
    };
    await pick();
    expect(panel.one('div', d => d.className === 'sb-pocket-error').children).toBe('Disk full');
    expect(rows()).toEqual(['link']);
    await pick();
    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload).toHaveBeenLastCalledWith({ dataUrl: 'data:image/avif;base64,' + bytes.toString('base64') });
    expect(app.one(InboxPanel).error).toBeNull();
    expect(rows()).toEqual(['shot', 'link']);
    expect(panel.one('img').src).toBe('/content/assets/sample.avif');
    expect(app.canvas().board.items.map(i => i.id)).toEqual(['post']);

    const remove = vi.spyOn(client, 'deleteInboxItemRemote').mockResolvedValue();
    await click(panel.one('button', b => b['aria-label'] === 'Delete Idea'));
    await panel.refresh();
    expect(remove).not.toHaveBeenCalled();
    await click(panel.one('button', b => b['aria-label'] === 'Confirm delete Idea'));
    await panel.refresh();
    expect(remove.mock.calls).toEqual([['link']]);
    expect(rows()).toEqual(['shot']);
    const promote = vi.spyOn(client, 'promoteInboxRemote').mockImplementation(async (id, _, x, y) =>
      promoteInboxItemToBoard([shot], app.canvas().board, id, { x, y }));
    await click(panel.one('button', b => b.children === 'Pin'));
    expect(promote).toHaveBeenCalledWith('shot', 'alpha', expect.any(Number), expect.any(Number));
    expect(app.canvas()).toMatchObject({ inboxOpen: false, inboxCount: 0, overlayOpen: false });
    expect(app.canvas().board.items.map(i => i.id)).toEqual(['post', 'shot']);
    expect(app.canvas().board.items[1].screenshotData).toEqual(shot.screenshotData);
    await keyDown('i');
    await panel.refresh();
    expect(rows()).toEqual([]);
    expect(panel.one('div', d => d.className === 'sb-pocket-empty')).toBeDefined();
  });

  it('blocks Pin without a destination and disables edits while capture is pending', async () => {
    const props: ComponentProps<typeof InboxPanel> = {
      open: true, inbox: [shot], activeBoard: null, busy: false, error: null, onClose: vi.fn(),
      onCaptureUrl: vi.fn(), onPasteImageFile: vi.fn(), onPromote: vi.fn(), onDelete: vi.fn(),
    };
    const panel = await mount(InboxPanel, () => props);
    const pin = () => panel.one('button', b => b.children === 'Pin');
    expect(pin().disabled).toBe(true);
    props.activeBoard = board('alpha');
    await panel.refresh();
    expect(pin().disabled).toBe(false);
    props.busy = true;
    await panel.refresh();
    expect(pin().disabled).toBe(true);
    expect(panel.one('button', b => b.title === 'Delete').disabled).toBe(true);
    expect(panel.one('button', b => b.type === 'submit').disabled).toBe(true);
    expect(panel.one('input', i => i.id === 'sb-url-input').disabled).toBe(true);
  });
});

describe('inbox handoff and interaction reconciliation', () => {
  const entry: InboxItem = { id: 'new', title: 'New', sourceKind: 'other', tags: [], createdAt: date };

  async function openInbox() {
    const app = await editor();
    vi.spyOn(client, 'captureUrlRemote').mockResolvedValue(entry);
    await keyDown('i');
    await act(async () => { await app.one(InboxPanel).onCaptureUrl('https://example.test/post'); });
    return app;
  }

  // Promotion reads the latest board on disk. PUT replaces that whole board.
  async function startPromotion(disk: BoardDocument) {
    const app = await openInbox();
    app.save.mockImplementation(async next => (disk = next));
    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const promote = vi.spyOn(client, 'promoteInboxRemote').mockImplementation(async (id, _, x, y) => {
      await gate;
      const result = promoteInboxItemToBoard([entry], disk, id, { x, y });
      disk = result.board;
      return result;
    });
    let pending!: Promise<void>;
    await act(async () => { pending = app.one(InboxPanel).onPromote(entry.id); });
    expect(promote).toHaveBeenCalledOnce();
    const finish = () => act(async () => { resume(); await pending; });
    return { app, finish, stored: () => disk };
  }

  it('keeps both the promoted item and a pink note added during promotion, on screen and on disk', async () => {
    const { app, finish, stored } = await startPromotion(board('alpha'));
    await keyDown('Escape');
    await keyDown('n', { metaKey: true });
    const notes = app.canvas().board.judgmentNotes;
    expect(notes).toHaveLength(2);
    await finish();
    await settleTimers();
    const ids = (b: BoardDocument) => [...b.items, ...b.judgmentNotes].map(node => node.id).sort();
    const expected = ['post', 'new', ...notes.map(note => note.id)].sort();
    expect({ screen: ids(app.canvas().board), disk: ids(stored()) }).toEqual({ screen: expected, disk: expected });
  });

  it('does not discard a pending edit when the save before promotion fails', async () => {
    const app = await openInbox();
    app.save.mockRejectedValueOnce(new Error('Board write failed'));
    vi.spyOn(client, 'promoteInboxRemote').mockImplementation(async (id, _, x, y) =>
      promoteInboxItemToBoard([entry], board('alpha'), id, { x, y }));
    await keyDown('Escape');
    await app.typeNote('unsaved revision');
    await keyDown('i');
    await act(async () => app.one(InboxPanel).onPromote(entry.id));
    expect(app.save).toHaveBeenCalledOnce();
    expect(app.canvas().board.judgmentNotes[0].text).toBe('unsaved revision');
  });

  it('does not spend Escape dismissing evidence that reconciliation already removed', async () => {
    // The local board file was edited elsewhere while this tab still showed "post".
    const { app, finish } = await startPromotion({ ...board('alpha'), items: [] });
    await keyDown('Escape');
    await keyDown('h');
    await act(async () => app.canvas().onSelectItem(app.canvas().board.items[0]));
    expect(app.one(EvidenceDrawer).item?.id).toBe('post');
    await finish();
    expect(app.canvas()).toMatchObject({ overlayOpen: false, selectedItemId: null, tool: 'pan' });
    await keyDown('Escape');
    expect(app.canvas().tool).toBe('select');
  });

  it('clears a pending connection when the refreshed board no longer contains its source', async () => {
    const { app, finish } = await startPromotion({ ...board('alpha'), items: [] });
    await keyDown('Escape');
    await keyDown('a');
    await act(async () => app.canvas().onSetConnectFrom!('post'));
    expect(app.canvas().connectFromId).toBe('post');
    await finish();
    expect(app.canvas().board.items.map(i => i.id)).toEqual(['new']);
    expect(app.canvas().connectFromId).toBeNull();
  });
});

describe('desktop shortcuts and pink notes', () => {
  it('keeps the pen selected through auto-repeat of a single P keypress', async () => {
    const app = await editor();
    await keyDown('p');
    expect(app.canvas().tool).toBe('pen');
    await keyDown('p', { repeat: true });
    expect(app.canvas().tool).toBe('pen');
  });

  it('leaves bare N alone, including repeat, while a tool or Inbox is active', async () => {
    const app = await editor();
    const { show, hide } = attachToast(app);
    for (const key of ['n', 'N']) expect((await keyDown(key)).defaultPrevented).toBe(false);
    await keyDown('p');
    expect((await keyDown('n', { repeat: true })).defaultPrevented).toBe(false);
    expect(app.canvas().tool).toBe('pen');
    await keyDown('i');
    expect((await keyDown('n')).defaultPrevented).toBe(false);
    expect(app.one(InboxPanel).open).toBe(true);
    expect(app.canvas().board.judgmentNotes).toHaveLength(1);
    expect(app.save).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
    expect(hide).not.toHaveBeenCalled();
  });

  it.each(['metaKey', 'ctrlKey'] as const)('adds once per %s + N press on the current board', async modifier => {
    const app = await editor([board('alpha'), board('beta')]);
    const chord = { [modifier]: true };
    const { show, hide } = attachToast(app);
    for (const target of [{ tagName: 'INPUT' }, { tagName: 'TEXTAREA' }, { isContentEditable: true }]) {
      expect((await keyDown('n', chord, target)).defaultPrevented).toBe(false);
    }
    expect((await keyDown('N', { ...chord, shiftKey: true })).defaultPrevented).toBe(false);
    expect((await keyDown('n', { ...chord, isComposing: true })).defaultPrevented).toBe(false);
    expect(app.save).not.toHaveBeenCalled();
    await keyDown('i');
    for (const id of ['alpha', 'beta']) {
      expect((await keyDown('n', chord)).defaultPrevented).toBe(true);
      expect(app.canvas()).toMatchObject({ overlayOpen: false, tool: 'select', board: { id } });
      await keyDown('n', { ...chord, repeat: true });
      expect(app.canvas().board.judgmentNotes).toHaveLength(2);
      if (id === 'alpha') await selectBoard(app, 1);
    }
    expect(show.mock.calls.length + hide.mock.calls.length).toBe(2);
    expect(app.save.mock.calls.map(([b]) => [b.id, b.judgmentNotes.length])).toEqual([['alpha', 2], ['beta', 2]]);
  });

  it('leaves Escape to an active IME composition in the new-board field', async () => {
    const app = await editor();
    await click(app.one('button', b => !!b.className?.includes('add-tab')));
    await change(app.one('input'), '研究');
    await keyDown('Escape', { isComposing: true }, { tagName: 'INPUT' });
    expect(app.all('form')).toHaveLength(1);
  });

  it('does not stack two consecutive notes on one board because another board used four offsets', async () => {
    const app = await editor([board('alpha'), board('beta')]);
    const addHere = () => act(async () => app.canvas().onAddJudgmentNote(120, 80));
    await addHere();
    await selectBoard(app, 1);
    for (let n = 0; n < 4; n++) await keyDown('n', { metaKey: true });
    await selectBoard(app, 0);
    await addHere();
    const [first, second] = app.canvas().board.judgmentNotes.slice(1);
    expect([second.x, second.y]).not.toEqual([first.x, first.y]);
  });
});

type StageEvent = 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onLostPointerCapture';
type CanvasProps = ComponentProps<typeof StoryboardCanvas>;

async function mountedCanvas(
  boards = [board('alpha')], itemHeight = 260, layers?: Record<string, object>,
  wrap?: (props: CanvasProps) => CanvasProps,
) {
  const app = await editor(boards);
  const frame = layers ? 8 : 16;
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => window.setTimeout(() => fn(frame), frame));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  const target = Object.assign(new EventTarget(), {
    clientWidth: 1280, clientHeight: 800, dataset: { canvasBg: 'true' }, closest: () => null,
    setPointerCapture: vi.fn(), getBoundingClientRect: () => ({ left: 0, top: 0 }),
    querySelectorAll: () => {
      const b = app.canvas().board;
      return [...b.items, ...b.aiNotes, ...b.judgmentNotes].map(node => ({
        dataset: { nodeWrapper: node.id },
        offsetHeight: 'sourceKind' in node ? itemHeight : 'breakdown' in node ? 180 : 140,
      }));
    },
  });
  const props = wrap ? () => wrap(app.canvas()) : app.canvas;
  const view = await mount(StoryboardCanvas, props, false, { 'sb-canvas-stage': target, ...layers });
  const stage = () => view.one('div', d => !!d.className?.startsWith('sb-canvas-stage'));
  const transform = () => view.one('div', d => d.className === 'sb-world').style!.transform!;
  // Commit the measurement render before the separate 70 ms auto-fit task.
  await advance(16);
  await settleTimers();

  async function press(key: string, init?: KeyboardEventInit) {
    await keyDown(key, init);
    await view.refresh();
  }
  function point(clientX: number, pointerId = 1, buttons = 1) {
    return {
      pointerId, button: 0, buttons, clientX, clientY: 200, target, currentTarget: target,
      stopPropagation() {}, preventDefault() {},
    } as unknown as React.PointerEvent<HTMLDivElement>;
  }
  function pointer(name: StageEvent, x: number, id = 1, buttons?: number) {
    const pressed = name === 'onPointerDown' || name === 'onPointerMove';
    const event = point(x, id, buttons ?? (pressed ? 1 : 0));
    return act(async () => {
      stage()[name]?.(event);
      window.dispatchEvent(Object.assign(new Event(name.slice(2).toLowerCase()), {
        pointerId: id, clientX: x, clientY: event.clientY, buttons: event.buttons,
      }));
    });
  }
  return { app, ...view, stage, target, transform, press, point, pointer };
}

describe('stage gestures', () => {
  it('discards the pen preview on pointercancel instead of leaving live ink', async () => {
    const canvas = await mountedCanvas();
    const ink = () => Children.toArray(canvas.one('svg', s => s.className === 'sb-strokes-svg').children);
    await canvas.press('p');
    await canvas.pointer('onPointerDown', 120);
    await canvas.pointer('onPointerMove', 180);
    expect(ink()).toHaveLength(1);
    await canvas.pointer('onPointerCancel', 180);
    await canvas.pointer('onLostPointerCapture', 180);
    expect(ink()).toHaveLength(0);
    expect(canvas.app.canvas().board.strokes ?? []).toHaveLength(0);
  });

  it('does not splice a second pointer into a pen stroke', async () => {
    const canvas = await mountedCanvas();
    await canvas.press('p');
    await canvas.pointer('onPointerDown', 120);
    await canvas.pointer('onPointerMove', 180);
    await canvas.pointer('onPointerMove', 900, 2, 0);
    await canvas.pointer('onPointerUp', 180);
    const strokes = canvas.app.canvas().board.strokes ?? [];
    expect(strokes).toHaveLength(1);
    expect(strokes[0].points).toHaveLength(2);
  });

  it('includes a distant release point even when there was no intermediate pointermove', async () => {
    const canvas = await mountedCanvas();
    await canvas.press('p');
    await canvas.pointer('onPointerDown', 120);
    await canvas.pointer('onPointerUp', 240);
    expect(canvas.app.canvas().board.strokes ?? []).toHaveLength(1);
  });

  it('preserves a long redline past the 2,000-point storage limit', async () => {
    const canvas = await mountedCanvas();
    await canvas.press('p');
    await canvas.pointer('onPointerDown', 100);
    // Trace back and forth inside the stage, always above the sampling threshold.
    const move = canvas.stage().onPointerMove!;
    await act(async () => {
      for (let i = 1; i <= 2000; i++) move(canvas.point(100 + 8 * (100 - Math.abs(i % 200 - 100))));
    });
    await canvas.pointer('onPointerUp', 100);
    await settleTimers();
    const saved = canvas.app.save.mock.calls.at(-1)?.[0];
    expect(saved?.strokes?.length ?? 0).toBeGreaterThan(0);
    expect(validateBoardDocument(saved)).toBe(true);
  });

  it.each(['Escape', 'i'])('stops collecting pen input when %s exits the tool', async key => {
    const canvas = await mountedCanvas();
    await canvas.press('p');
    await canvas.pointer('onPointerDown', 120);
    await canvas.press(key);
    expect(canvas.app.canvas().tool).toBe('select');
    expect(canvas.app.one(InboxPanel).open).toBe(key === 'i');
    await canvas.pointer('onPointerMove', 180);
    await canvas.pointer('onPointerUp', 180);
    expect(canvas.app.canvas().board.strokes ?? []).toHaveLength(0);
  });

  it('never commits an unfinished stroke to a different board', async () => {
    const canvas = await mountedCanvas([board('alpha'), board('beta')]);
    await canvas.press('p');
    await canvas.pointer('onPointerDown', 120);
    await canvas.pointer('onPointerMove', 180);
    await selectBoard(canvas.app, 1);
    await canvas.refresh();
    await canvas.pointer('onPointerUp', 180);
    expect(canvas.app.canvas().board.id).toBe('beta');
    expect(canvas.app.canvas().board.strokes ?? []).toHaveLength(0);
  });

  it('stops panning on cancellation even after Space is released', async () => {
    const canvas = await mountedCanvas();
    await canvas.press(' ', { code: 'Space' });
    expect(canvas.stage().className).toContain('tool-pan');
    await canvas.pointer('onPointerDown', 120);
    await canvas.pointer('onPointerMove', 180);
    await canvas.pointer('onPointerCancel', 180);
    await canvas.pointer('onLostPointerCapture', 180);
    await act(async () => { window.dispatchEvent(Object.assign(new Event('keyup'), { key: ' ' })); });
    expect(canvas.stage().className).toContain('tool-select');
    const stopped = canvas.transform();
    await canvas.pointer('onPointerMove', 320, 2, 0);
    expect(canvas.transform()).toBe(stopped);
  });

  it('ignores an unrelated pointer while panning', async () => {
    const canvas = await mountedCanvas();
    await canvas.press('h');
    await canvas.pointer('onPointerDown', 120);
    const start = canvas.transform();
    await canvas.pointer('onPointerMove', 320, 2);
    expect(canvas.transform()).toBe(start);
  });

  it('does not steal native Space activation from a focused toolbar button', async () => {
    const canvas = await mountedCanvas();
    const button = canvas.one('button', b => b['aria-label'] === 'Add margin note');
    const event = await keyDown(' ', { code: 'Space' }, { ...button, tagName: 'BUTTON' });
    expect(event.defaultPrevented).toBe(false);
  });

  it('renders no minimap and keeps zoom pill gestures isolated from the pen', async () => {
    const canvas = await mountedCanvas();
    await canvas.press('p');
    expect(canvas.app.canvas().tool).toBe('pen');
    const minimaps = [...canvas.all('div'), ...canvas.all('svg')]
      .filter(el => el.className?.split(/\s+/).includes('sb-minimap-box'));
    expect(minimaps).toHaveLength(0);
    const hud = canvas.one('div', d => !!d.className?.split(/\s+/).includes('sb-hud-right'));
    const pill = {
      tagName: 'DIV', className: hud.className, dataset: {},
      closest: (selector: string) => selector.includes('.sb-hud-right') ? pill : null,
    };
    let stopped = false;
    const down = {
      ...canvas.point(1160), target: pill, currentTarget: pill,
      stopPropagation() { stopped = true; }, isPropagationStopped: () => stopped,
    };
    await act(async () => {
      hud.onPointerDown?.(down as unknown as React.PointerEvent<HTMLDivElement>);
      if (!stopped) {
        const bubbled = { ...down, currentTarget: canvas.target };
        canvas.stage().onPointerDown!(bubbled as unknown as React.PointerEvent<HTMLDivElement>);
      }
    });
    expect(canvas.target.setPointerCapture).not.toHaveBeenCalled();
    await canvas.pointer('onPointerMove', 1220);
    const ink = canvas.one('svg', s => s.className === 'sb-strokes-svg');
    expect(Children.toArray(ink.children)).toHaveLength(0);
    await canvas.pointer('onPointerUp', 1220);
    expect(canvas.app.canvas().board.strokes ?? []).toHaveLength(0);
  });
});

// Drive the pointerdown path separately from click. Capturing on an ancestor
// redirects pointerup and the resulting click away from the pressed button.
async function pressNestedButton(
  button: ComponentProps<'button'>,
  parent: ComponentProps<'aside'>,
  stage?: ComponentProps<'div'>,
) {
  const capture = vi.fn();
  const classes = [button.className, parent.className].join(' ').split(/\s+/).filter(Boolean);
  const target = {
    tagName: 'BUTTON', className: button.className, dataset: {},
    closest: (selector: string) => selector.includes('button') || classes.some(c => selector.includes('.' + c))
      ? target : null,
  };
  let stopped = false;
  const event = {
    pointerId: 1, button: 0, buttons: 1, clientX: 200, clientY: 200, target,
    stopPropagation() { stopped = true; }, isPropagationStopped: () => stopped, preventDefault() {},
  };
  const ancestor = { setPointerCapture: capture };
  await act(async () => {
    button.onPointerDown?.({ ...event, currentTarget: target } as unknown as React.PointerEvent<HTMLButtonElement>);
    const down = { ...event, currentTarget: ancestor } as unknown as React.PointerEvent<HTMLDivElement>;
    if (!stopped) parent.onPointerDown?.(down);
    if (!stopped) stage?.onPointerDown?.(down);
  });
  return capture;
}

describe('canvas controls and node events', () => {
  it.each(['p', 'h'])('keeps the select button clickable while tool %s is active', async key => {
    const canvas = await mountedCanvas();
    await canvas.press(key);
    const button = canvas.one('button', b => b['aria-label'] === 'Select and drag');
    const capture = await pressNestedButton(button, canvas.one('div', d => d.role === 'toolbar'), canvas.stage());
    expect(capture).not.toHaveBeenCalled();
  });

  it.each(['judgment', 'ai'])('does not capture a press on the %s note delete button for dragging', async kind => {
    const local = board('alpha');
    local.aiNotes = [{
      id: 'ai', x: 50, y: 330, width: 300,
      breakdown: { sourceKind: 'other', keyTakeaway: 'Idea', tradeoff: 'Cost', whenToUse: 'Now' },
    }];
    const canvas = await mountedCanvas([local]);
    const note = kind === 'ai'
      ? await mount(AINoteView, () => canvas.one(AINoteView))
      : await mount(JudgmentNoteView, () => canvas.one(JudgmentNoteView));
    const parent = kind === 'ai' ? note.one('aside') : note.one('div', d => d.className === 'sb-note-unit');
    const capture = await pressNestedButton(note.one('button'), parent);
    expect(capture).not.toHaveBeenCalled();
  });

  it('leaves the card verdict unchanged and skips saving on a secondary click', async () => {
    const canvas = await mountedCanvas();
    const right = { ...canvas.point(150), button: 2, buttons: 2 };
    await act(async () => canvas.one(SourceCard).onPointerDown!(right));
    expect(canvas.app.canvas().board.items[0].verdict).toBe('none');
    expect(canvas.app.save).not.toHaveBeenCalled();
  });

  it('does not persist a cancelled drag as part of adding a note with Cmd+N', async () => {
    const canvas = await mountedCanvas();
    const original = canvas.app.canvas().board.items[0].x;
    await act(async () => canvas.one(SourceCard).onPointerDown!(canvas.point(420)));
    await canvas.pointer('onPointerMove', 500);
    expect(canvas.app.canvas().board.items[0].x).toBeGreaterThan(original);
    await canvas.press('n', { metaKey: true });
    await canvas.pointer('onPointerCancel', 500);
    await settleTimers();
    expect(canvas.app.canvas().board.items[0].x).toBe(original);
    expect(canvas.app.save.mock.calls.at(-1)?.[0].items[0].x).toBe(original);
  });

  it('rolls back the first node when two overlapping drags are cancelled', async () => {
    const canvas = await mountedCanvas();
    const original = canvas.app.canvas().board.items[0].x;
    await act(async () => canvas.one(SourceCard).onPointerDown!(canvas.point(420)));
    await canvas.pointer('onPointerMove', 500);
    expect(canvas.app.canvas().board.items[0].x).toBeGreaterThan(original);
    await canvas.refresh();
    await act(async () => canvas.one(JudgmentNoteView).onPointerDown!(canvas.point(800, 2)));
    await canvas.pointer('onPointerCancel', 500, 1);
    await canvas.pointer('onPointerCancel', 800, 2);
    expect(canvas.app.canvas().board.items[0].x).toBe(original);
  });

  async function connectToSource() {
    const canvas = await mountedCanvas();
    await canvas.press('a');
    await act(async () => canvas.one(JudgmentNoteView).onPointerDown!(canvas.point(800)));
    await canvas.pointer('onPointerUp', 800);
    await canvas.refresh();
    expect(canvas.app.canvas().connectFromId).toBe('note');
    await act(async () => canvas.one(SourceCard).onPointerDown!(canvas.point(420)));
    await canvas.refresh();
    await canvas.pointer('onPointerUp', 420);
    expect(canvas.app.canvas().board.connections).toMatchObject([{ fromId: 'note', toId: 'post' }]);
    expect(canvas.app.canvas().tool).toBe('select');
    return canvas;
  }

  it('consumes the click that completes a connection instead of opening evidence', async () => {
    const canvas = await connectToSource();
    await act(async () => canvas.one(SourceCard).onClick!({ stopPropagation() {} } as React.MouseEvent));
    expect(canvas.app.canvas().selectedItemId).toBeNull();
  });

  it('offers the edge delete action on a newly drawn, unlabelled connection', async () => {
    const canvas = await connectToSource();
    expect(canvas.all('g').filter(g => g.className === 'sb-edge-group')).toHaveLength(1);
    const buttons = canvas.all('button').filter(b => b.title === 'Delete connection');
    expect(buttons).toHaveLength(1);
    await click(buttons[0]);
    expect(canvas.app.canvas().board.connections).toEqual([]);
  });

  it('leaves Enter to the IME while composing a connection label', async () => {
    const local = board('alpha');
    local.connections.push({ id: 'edge', fromId: 'post', toId: 'note', label: 'Before' });
    const canvas = await mountedCanvas([local]);
    const pill = canvas.one('div', d => d.className === 'sb-edge-pill');
    await act(async () => pill.onClick!({ stopPropagation() {} } as React.MouseEvent<HTMLDivElement>));
    await change(canvas.one('input'), '組字');
    const enter = { key: 'Enter', nativeEvent: { isComposing: true } } as React.KeyboardEvent<HTMLInputElement>;
    await act(async () => canvas.one('input').onKeyDown!(enter));
    expect(canvas.app.canvas().board.connections[0].label).toBe('Before');
    expect(canvas.all('input')).toHaveLength(1);
  });
});

describe('canvas framing', () => {
  it('uses measurements already available before the initial fit timer fires', async () => {
    const canvas = await mountedCanvas([board('alpha')], 800);
    const automatic = canvas.transform();
    await canvas.press('0', { metaKey: true });
    expect(automatic).toBe(canvas.transform());
  });

  it('fits again on F after manually zooming out of a card with the keyboard', async () => {
    const local = board('alpha');
    local.items.push({ ...local.items[0], id: 'next', x: 1200 });
    const canvas = await mountedCanvas([local]);
    const fit = canvas.transform();
    await canvas.press('f');
    expect(canvas.transform()).not.toBe(fit);
    await canvas.press('-');
    await canvas.press('f');
    expect(canvas.transform()).toBe(fit);
  });

  it('brings ink into view on Cmd+0 on a board containing only redlines', async () => {
    const local = createBoard({ slug: 'alpha', title: 'Ink', updatedAt: date });
    local.strokes = [{ id: 'ink', points: [[4000, 100], [4080, 100]] }];
    expect(validateBoardDocument(local)).toBe(true);
    const canvas = await mountedCanvas([local]);
    await canvas.press('0', { metaKey: true });
    const [x, , scale] = canvas.transform().match(/-?[\d.]+/g)!.map(Number);
    expect(x + 4000 * scale).toBeGreaterThanOrEqual(0);
    expect(x + 4080 * scale).toBeLessThanOrEqual(canvas.target.clientWidth);
  });

  it('keeps a finite viewport when focusing a valid card named __proto__', async () => {
    const local = board('alpha');
    local.items[0].id = '__proto__';
    expect(validateBoardDocument(local)).toBe(true);
    const canvas = await mountedCanvas([local]);
    await canvas.press('f');
    expect(canvas.transform()).not.toMatch(/NaN|Infinity/);
  });

  it('draws an edge whose source has the valid ID __proto__', async () => {
    const local = board('alpha');
    local.items[0].id = '__proto__';
    local.connections = [{ id: 'edge', fromId: '__proto__', toId: 'note', label: 'Link' }];
    expect(validateBoardDocument(local)).toBe(true);
    const canvas = await mountedCanvas([local]);
    expect(canvas.all('g').filter(g => g.className === 'sb-edge-group')).toHaveLength(1);
  });
});

function installReactionFrames() {
  Object.assign(window, {
    requestAnimationFrame: (cb: FrameRequestCallback) => window.setTimeout(() => cb(16), 16),
    cancelAnimationFrame: clearTimeout,
  });
}

async function manualStage() {
  const props: ComponentProps<typeof RubberHoseStage> = { toastRef: { current: null }, reaction: null };
  const view = await mount(RubberHoseStage, () => props);
  installReactionFrames();
  async function play(kind: MarginCharacterKind) {
    const cue = MARGIN_NOTE_CAST.find(c => c.kind === kind)!;
    props.reaction = { seq: (props.reaction?.seq ?? 0) + 1, cue };
    await view.refresh();
    return cue;
  }
  return { ...view, play };
}

async function mountReactions(app: Editor) {
  const toast = attachToast(app);
  installReactionFrames();
  const stage = await mount(RubberHoseStage, () => app.one(RubberHoseStage));
  const pops = () => stage.all('div').filter(d => d.className?.split(' ').includes('sb-hose-mascot-pop'));

  async function read(): Promise<MarginCharacterKind> {
    await stage.refresh();
    expect(stage.one('hose-toast').ref).toBe(app.one(RubberHoseStage).toastRef);
    const { reaction } = app.one(RubberHoseStage);
    if (!reaction) {
      expect(pops()).toHaveLength(0);
      expect(toast.message()).toBe(MARGIN_NOTE_CAST.find(c => c.kind === 'toast')!.caption);
      return 'toast';
    }
    const { kind, caption } = reaction.cue;
    expect(toast.message()).toBeNull();
    expect(kind).not.toBe('toast');
    expect(pops()).toMatchObject([{ 'data-mascot-kind': kind }]);
    const actor = stage.one('div', d => d.className === 'sb-hose-mascot-actor');
    const children = Children.toArray(actor.children).filter(isValidElement);
    expect(children.map(child => child.type)).toEqual(['hose-' + kind]);
    const captions = stage.all('span').filter(s => s.className === 'sb-hose-mascot-caption');
    if (kind === 'tooltip') {
      expect(captions).toHaveLength(0);
      expect(stage.one('hose-tooltip').text).toBe(caption);
    } else {
      expect(captions.map(s => s.children)).toEqual([caption]);
    }
    return kind;
  }
  return { stage, toast, read, pops };
}

describe('Rubber Hose margin reactions', () => {
  it('cycles two full bags on successive Cmd+N presses with exactly one active reaction', async () => {
    const app = await editor();
    const { read, toast } = await mountReactions(app);
    const seen: MarginCharacterKind[] = [];
    for (let i = 0; i < 16; i++) {
      await keyDown('n', { metaKey: true });
      expect(app.canvas().board.judgmentNotes).toHaveLength(i + 2);
      const kind = await read();
      expect(kind).not.toBe(seen.at(-1));
      seen.push(kind);
    }
    const cast = MARGIN_NOTE_CAST.map(c => c.kind).sort();
    expect(seen.slice(0, 8).sort()).toEqual(cast);
    expect(seen.slice(8).sort()).toEqual(cast);
    expect(toast.show).toHaveBeenCalledTimes(2);
  });

  it('shares one bag across the toolbar, keyboard and board switches', async () => {
    const c = await mountedCanvas([board('alpha'), board('beta')]);
    const { read } = await mountReactions(c.app);
    const seen = new Set<MarginCharacterKind>();
    for (let i = 0; i < 8; i++) {
      if (i === 4) await selectBoard(c.app, 1);
      await c.refresh();
      if (i % 2) await keyDown('n', { ctrlKey: true });
      else await click(c.one('button', b => b['aria-label'] === 'Add margin note'));
      seen.add(await read());
    }
    expect(seen.size).toBe(8);
    expect(c.app.canvas().board.judgmentNotes).toHaveLength(5);
    await selectBoard(c.app, 0);
    expect(c.app.canvas().board.judgmentNotes).toHaveLength(5);
  });

  it('draws from the same cast for the Cuts + Margin Note button and keeps its source link', async () => {
    const { app, drawer } = await sheet();
    const { read } = await mountReactions(app);
    await keyDown('3');
    expectFront(drawer, 'cuts');
    await click(drawer.one('button', b => b.children === '+ Margin Note'));
    expect(app.canvas().board.judgmentNotes.at(-1)?.sourceItemId).toBe('post');
    const first = await read();
    await keyDown('n', { metaKey: true });
    expect(await read()).not.toBe(first);
  });

  it('cancels stale timeouts, expires the current mascot and clears it for an unrelated toast', async () => {
    const app = await editor();
    const { stage, read, pops, toast } = await mountReactions(app);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const add = () => keyDown('n', { metaKey: true });
    await add();
    const first = await read();
    expect(first).not.toBe('toast');
    await advance(1500);
    await add();
    const second = await read();
    expect(second).not.toBe('toast');
    await advance(1200);
    expect(await read()).toBe(second);
    await advance(1500);
    await stage.refresh();
    expect(pops()).toHaveLength(0);
    await add();
    expect(await read()).not.toBe('toast');
    await click(app.one('button', b => (b as Record<string, unknown>)['data-active-board-more'] === 'true'));
    await click(app.one('button', b => b['aria-label'] === 'Mark Public'));
    await stage.refresh();
    expect(pops()).toHaveLength(0);
    expect(toast.message()).toBe('Published to Public!');
  });

  it.each(['checkbox', 'slider', 'rating', 'progress'] as const)(
    'mounts the %s reaction in React 19 after the bundled element has registered', async kind => {
      // The hook probe alone cannot catch React writing props to a getter-only custom element.
      const script = await readFile(new URL(`../public/rubber-hose-ui/${kind}.js`, import.meta.url), 'utf8');
      class Host extends EventTarget {
        attrs = new Map<string, string>();
        getAttribute(key: string) { return this.attrs.get(key) ?? null; }
        setAttribute(key: string, value: string) { this.attrs.set(key, String(value)); }
      }
      const registry = new Map<string, typeof Host>();
      const RubberHose = { Base: Host, define: registry.set.bind(registry), addArt() {} };
      runInNewContext(script, { window: { RubberHose } });
      const tag = `hose-${kind}`;
      const Control = registry.get(tag)!;
      const stage = await manualStage();
      await stage.play(kind);
      const actor = stage.elements().find(el => el.type === tag);
      expect(actor).toBeDefined();
      const container = Object.assign(new EventTarget(), {
        nodeType: 11,
        ownerDocument: Object.assign(new EventTarget(), { createElement: () => new Control() }),
        appendChild: vi.fn(), removeChild: vi.fn(),
      });
      const root = createRoot(container as unknown as DocumentFragment);
      roots.push(root);
      await act(async () => root.render(actor));
      expect(container.appendChild).toHaveBeenCalledWith(expect.any(Control));
    },
  );

  it('ignores a late element upgrade after the reaction has been replaced', async () => {
    const stage = await manualStage();
    let finish!: () => void;
    const upgrade = new Promise<void>(resolve => { finish = resolve; });
    const whenDefined = vi.fn(() => upgrade);
    Object.assign(window, { customElements: { get: () => undefined, whenDefined } });
    await stage.play('checkbox');
    await stage.play('rating');
    expect(whenDefined.mock.calls).toEqual([['hose-checkbox'], ['hose-rating']]);
    const actor = { ready: true, set: vi.fn() };
    Object.assign(stage.one('hose-rating').ref!, { current: actor });
    await act(async () => finish());
    expect(actor.set.mock.calls).toEqual([[0, true], [5]]);
  });

  it.each([
    ['checkbox', [[false, true], [true]]],
    ['slider', [[6, true], [94]]],
    ['rating', [[0, true], [5]]],
    ['toggle', [[false, true], [true]]],
    ['progress', [[1]]],
    ['button', []],
    ['tooltip', []],
  ] as const)('animates the %s actor once it is ready', async (kind, calls) => {
    const view = await manualStage();
    const cue = await view.play(kind);
    const actor = { ready: false, set: vi.fn(), reset: vi.fn(), show: vi.fn(), impact: vi.fn(), text: '' };
    Object.assign(view.one(`hose-${kind}`).ref!, { current: actor });
    await advance(16);
    expect([actor.set, actor.reset, actor.show, actor.impact].every(fn => !fn.mock.calls.length)).toBe(true);
    actor.ready = true;
    await advance(32);
    expect(actor.set.mock.calls).toEqual(calls);
    if (kind === 'progress') {
      expect(actor.reset).toHaveBeenCalledOnce();
      expect(actor.reset.mock.invocationCallOrder[0]).toBeLessThan(actor.set.mock.invocationCallOrder[0]);
    }
    if (kind === 'button') expect(actor.impact).toHaveBeenCalledOnce();
    if (kind === 'tooltip') {
      expect(actor.text).toBe(cue.caption);
      expect(actor.show).toHaveBeenCalledOnce();
    }
  });
});

async function sheet(item: Partial<CanvasItem> = {}, mode: WorkspaceState['mode'] = 'local') {
  const local = board('alpha');
  local.published = mode === 'public';
  Object.assign(local.items[0], item);
  expect(validateBoardDocument(local)).toBe(true);
  const app = await editor([local], false, mode);
  await act(async () => app.canvas().onSelectItem(local.items[0]));
  const drawer = await mount(EvidenceDrawer, () => app.one(EvidenceDrawer));
  const snip = (i = 0) => click(drawer.all('button').filter(b => b.className === 'sb-snip-btn')[i]);
  const html = () => renderToStaticMarkup(createElement('aside', drawer.one('aside')));
  return { app, drawer, snip, html };
}

describe('evidence quick clips and filing', () => {
  async function openEvidence(source: Partial<CanvasItem>) {
    const { app, drawer } = await sheet(source);
    const quickButtons = () => drawer.all('button').filter(b => b.className === 'sb-snip-btn');
    async function quickClip() {
      const first = quickButtons()[0];
      if (first) await click(first);
      await drawer.refresh();
    }
    const clips = () => app.canvas().board.judgmentNotes.filter(n => n.sourceItemId === 'post');
    return { app, drawer, quickButtons, quickClip, clips };
  }

  it('does not offer an enabled quick clip for a screenshot without a paragraph', async () => {
    const { drawer, quickButtons } = await openEvidence({
      sourceKind: 'screenshot', screenshotData: { imageAsset: 'sample.avif' },
    });
    expect(drawer.all('button').filter(b => b.className === 'sb-snip-btn')).toHaveLength(0);
    expect(quickButtons()).toHaveLength(0);
  });

  it('does not save an empty quotation for whitespace-only source text', async () => {
    const { quickClip, clips } = await openEvidence({ description: '   \n\n  ' });
    await quickClip();
    expect(clips().map(n => n.text)).toEqual([]);
  });

  it('quick-clips only the lead paragraph when the source uses CRLF', async () => {
    const { quickClip, clips } = await openEvidence({ description: 'First\r\n\r\nSecond' });
    await quickClip();
    expect(clips().map(n => n.text)).toEqual(['[PRINCIPLE] “First”']);
  });

  it('shows a searchable description when GitHub metadata has an empty description', async () => {
    const { app, drawer } = await openEvidence({
      sourceKind: 'github', description: 'Captured description',
      githubData: { owner: 'org', repo: 'project', stars: 0, description: '' },
    });
    expect(filterItemsForStream([app.canvas().board], { query: 'Captured description' })).toHaveLength(1);
    expect(drawer.all('p').map(p => p.children)).toContain('Captured description');
  });

  it.each([
    {
      sourceKind: 'x', xData: {
        tweetId: '1', authorName: 'Author', handle: 'author', createdAt: date, text: '  ', mediaAssets: [],
        metrics: { replies: 0, reposts: 0, likes: 0, views: 0 },
        article: { title: 'Article', previewText: 'Available text' },
      },
    },
    {
      sourceKind: 'github', description: 'Available text',
      githubData: { owner: 'org', repo: 'project', stars: 0, description: '  ' },
    },
    { sourceKind: 'pinterest', description: '  ', pinterestData: { description: 'Available text' } },
  ] satisfies Partial<CanvasItem>[])('can clip the $sourceKind fallback when the main field is all spaces', async item => {
    const { quickClip, clips } = await openEvidence(item);
    await quickClip();
    expect(clips().map(n => n.text)).toEqual(['[PRINCIPLE] “Available text”']);
  });

  it('does not reuse the position of a surviving cutout after deleting an earlier one', async () => {
    const { drawer, clips } = await openEvidence({ description: 'First\n\nSecond\n\nThird' });
    const snip = async (idx: number) => {
      await click(drawer.all('button').filter(b => b.className === 'sb-snip-btn')[idx]);
      await drawer.refresh();
    };
    await snip(0);
    await snip(1);
    await click(drawer.all('button').filter(b => b.className === 'sb-cutout-rm')[0]);
    await drawer.refresh();
    await snip(2);
    const [second, third] = clips();
    expect(second.text).toContain('Second');
    expect(third.text).toContain('Third');
    expect([third.x, third.y]).not.toEqual([second.x, second.y]);
  });

  it('does not place repeated linked handwritten notes exactly on top of each other', async () => {
    const { drawer, clips } = await openEvidence({});
    const add = () => click(drawer.one('button', b => b.children === '+ Margin Note'));
    await add();
    await drawer.refresh();
    await add();
    const [first, second] = clips();
    expect([second.x, second.y]).not.toEqual([first.x, first.y]);
  });

  it('does not commit unfinished tags on the Enter that confirms an IME candidate', async () => {
    const { app, drawer } = await openEvidence({});
    await change(drawer.one('input'), '設計');
    const enter = {
      key: 'Enter', nativeEvent: { isComposing: true }, preventDefault() {},
    } as React.KeyboardEvent<HTMLInputElement>;
    await act(async () => drawer.one('input').onKeyDown!(enter));
    expect(app.canvas().board.items[0].tags).toEqual([]);
  });

  it('isolates session clippings across boards that reuse the same item ID', async () => {
    const alpha = board('alpha');
    const beta = board('beta');
    alpha.items[0].description = 'Only on alpha';
    beta.items[0].description = 'Only on beta';
    let current = alpha;
    const drawer = await mount(EvidenceDrawer, () => ({
      board: current, item: current.items[0], editable: false, onClose: vi.fn(),
    }));
    await click(drawer.one('button', b => b.className === 'sb-snip-btn'));
    expect(drawer.all('article')).toHaveLength(1);
    current = beta;
    await drawer.refresh();
    expect(drawer.one('h2').children).toBe('beta source');
    expect(drawer.all('article')).toHaveLength(0);
  });

  it('does not show the previous card’s SNIP animation on a freshly opened card', async () => {
    const local = board('alpha');
    local.items[0].description = 'Clip me';
    local.items.push({ ...local.items[0], id: 'other', description: 'Never clipped' });
    const app = await editor([local]);
    await act(async () => app.canvas().onSelectItem(local.items[0]));
    const drawer = await mount(EvidenceDrawer, () => app.one(EvidenceDrawer));
    await click(drawer.one('button', b => b.className === 'sb-snip-btn'));
    await act(async () => app.one(EvidenceDrawer).onClose());
    await drawer.refresh();
    await act(async () => app.canvas().onSelectItem(local.items[1]));
    await drawer.refresh();
    expect(drawer.one('p').children).toBe('Never clipped');
    expect(drawer.all('span').map(s => s.children)).not.toContain('SNIP!');
  });
});

describe('late completions and empty workspaces', () => {
  function screenshot() {
    vi.stubGlobal('FileReader', class {
      result = 'data:image/png;base64,iVBORw0KGgo=';
      onload!: () => void;
      readAsDataURL() { this.onload(); }
    });
    return new File(['image'], 'capture.png', { type: 'image/png' });
  }

  it('keeps the newly selected evidence open when an earlier Inbox upload finishes', async () => {
    const app = await editor();
    await keyDown('i');
    let finish!: () => void;
    const upload = vi.spyOn(client, 'pasteImageRemote').mockImplementation(() => new Promise(resolve => {
      finish = () => resolve({ id: 'shot', title: 'Shot', sourceKind: 'screenshot', tags: [], createdAt: date });
    }));
    let pending!: Promise<void>;
    await act(async () => { pending = app.one(InboxPanel).onPasteImageFile(screenshot()); });
    expect(upload).toHaveBeenCalledOnce();
    await keyDown('Escape');
    await act(async () => app.canvas().onSelectItem(app.canvas().board.items[0]));
    expect(app.one(EvidenceDrawer).item?.id).toBe('post');
    await act(async () => { finish(); await pending; });
    expect(app.canvas().inboxCount).toBe(1);
    expect(app.one(EvidenceDrawer).item?.id).toBe('post');
    expect(app.one(InboxPanel).open).toBe(false);
  });

  it('preserves the screenshot caption for retry when the upload fails', async () => {
    const app = await editor();
    vi.spyOn(client, 'pasteImageRemote').mockRejectedValue(new Error('Disk full'));
    await keyDown('i');
    const panel = await mount(InboxPanel, () => app.one(InboxPanel));
    const image = panel.one('label', l => l.className === 'sb-pocket-upload');
    await act(async () => image.onClick?.({} as React.MouseEvent<HTMLLabelElement>));
    const caption = () => panel.one('input', input => input.className === 'sb-pocket-caption-input');
    expect(panel.all('input').some(input => input.className === 'sb-pocket-caption-input'),
      'The Image control should make the optional caption reachable before upload').toBe(true);
    await change(caption(), 'Screenshot title');
    const file = panel.one('input', input => input.type === 'file');
    const target = { files: [screenshot()], value: 'capture.png' };
    await act(async () => file.onChange!({ target } as unknown as React.ChangeEvent<HTMLInputElement>));
    await panel.refresh();
    expect(app.one(InboxPanel).error).toBe('Disk full');
    expect(caption().value).toBe('Screenshot title');
  });

  it('flushes the last typed edit when the editor unmounts before debounce', async () => {
    const app = await editor();
    await app.typeNote('final change');
    await act(async () => roots.at(-1)!.render(null));
    await settleTimers();
    expect(app.save.mock.calls.at(-1)?.[0].judgmentNotes[0].text).toBe('final change');
  });

  it('skips the Cmd+N reaction and publish toggle when there is no board', async () => {
    const app = await editor([]);
    const { show, hide } = attachToast(app);
    await keyDown('n', { metaKey: true });
    expect(app.save).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
    expect(hide).not.toHaveBeenCalled();
    expect(app.one(RubberHoseStage).reaction).toBeNull();
    expect(app.all('button').some(b => b.className?.includes('sb-pub-toggle'))).toBe(false);
  });
});

function cameraOf(transform: string) {
  const match = /^translate(?:3d)?\(([^,]+)px, ([^,]+)px(?:, 0)?\) scale\(([^)]+)\)$/.exec(transform);
  if (!match) throw new Error('Unexpected camera transform ' + transform);
  return { x: Number(match[1]), y: Number(match[2]), scale: Number(match[3]) };
}

// The original Probe leaves worldRef null, which deliberately bypasses the
// gesture code. Keep the host writes separate from React's last rendered props.
async function liveCanvas(boards = [board('alpha')], wrap?: (props: CanvasProps) => CanvasProps) {
  const world = { style: { transform: '' } };
  const grid = { style: { transform: '' } };
  const zoom = { textContent: '' };
  const observers = new Map<object, () => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private notify: () => void) {}
    observe(el: object) { observers.set(el, this.notify); }
    disconnect() {
      for (const [el, notify] of observers) if (notify === this.notify) observers.delete(el);
    }
  });
  const view = await mountedCanvas(boards, 260, { 'sb-world': world, 'sb-dot-grid': grid, 'sb-zoom-val': zoom }, wrap);
  const camera = () => cameraOf(world.style.transform);
  const resize = (clientWidth: number, clientHeight: number) => act(async () => {
    Object.assign(view.target, { clientWidth, clientHeight });
    observers.get(view.target)!();
  });
  const wheel = (deltaX: number, deltaY: number, init: WheelEventInit = {}) => act(async () => {
    const event = Object.assign(new Event('wheel', { cancelable: true }), {
      clientX: 300, clientY: 200, deltaMode: 0, deltaX, deltaY, ...init,
    });
    view.target.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
  const switchTo = async (index: number) => {
    await selectBoard(view.app, index);
    await view.refresh();
  };
  return { ...view, camera, world, grid, zoom, resize, wheel, switchTo };
}

function distantBoard() {
  const beta = board('beta');
  beta.items[0].x += 4200;
  beta.judgmentNotes[0].x += 4200;
  return beta;
}

describe('Sprint 2 camera', () => {
  it('paints a wheel burst in one frame and syncs React 120 ms after the last input', async () => {
    const c = await liveCanvas();
    const before = c.camera();
    const rendered = c.transform();
    const raf = vi.spyOn(globalThis, 'requestAnimationFrame');
    await c.wheel(25, -13);
    await advance(4);
    await c.wheel(0, -30, { ctrlKey: true });
    expect(raf).toHaveBeenCalledTimes(1);
    expect(c.camera()).toEqual(before);
    await advance(4);
    const { x, y, scale } = c.camera();
    expect(scale).toBeGreaterThan(before.scale);
    expect((300 - x) / scale).toBeCloseTo((300 - before.x + 25) / before.scale);
    expect((200 - y) / scale).toBeCloseTo((200 - before.y - 13) / before.scale);
    expect(c.zoom.textContent).toBe(Math.round(scale * 100) + '%');
    const grid = cameraOf(c.grid.style.transform);
    expect(grid.scale).toBe(scale);
    for (const offset of [x - grid.x, y - grid.y]) {
      const periods = offset / (18 * scale);
      expect(periods).toBeCloseTo(Math.round(periods));
    }
    await advance(115);
    expect(c.transform()).toBe(rendered);
    await advance(1);
    expect(c.transform()).toBe(c.world.style.transform);
  });

  it('keeps the live center on resize and lets immediate fit cancel pending wheel work', async () => {
    const c = await liveCanvas();
    await c.wheel(-90, 35);
    await c.resize(960, 600);
    await advance(8);
    const { x, y, scale } = c.camera();
    expect(c.app.canvas().viewportCenterRef.current).toEqual({
      x: Math.round((480 - x) / scale - 180), y: Math.round((300 - y) / scale - 110),
    });
    await c.wheel(0, 75, { metaKey: true });
    await keyDown('0', { metaKey: true });
    const fit = c.camera();
    expect(fit.x + 300 * fit.scale).toBeCloseTo(480);
    await advance(130);
    expect(c.camera()).toEqual(fit);
    expect(c.transform()).toBe(c.world.style.transform);
  });

  it('includes the final pan displacement on pointerup', async () => {
    const c = await liveCanvas();
    const before = c.camera();
    await c.pointer('onPointerDown', 120);
    await c.pointer('onPointerMove', 150);
    await c.pointer('onPointerUp', 240);
    await advance(120);
    expect(c.camera().x - before.x).toBe(120);
  });

  it('preserves wheel travel between two pan samples', async () => {
    const c = await liveCanvas();
    await c.pointer('onPointerDown', 120);
    await c.pointer('onPointerMove', 160);
    await c.wheel(0, 75);
    await advance(8);
    const afterWheel = c.camera();
    await c.pointer('onPointerMove', 180);
    await c.pointer('onPointerUp', 180);
    await advance(120);
    expect(c.camera()).toEqual({ ...afterWheel, x: afterWheel.x + 20 });
  });

  it('pans one viewport for a page-mode wheel notch', async () => {
    const c = await liveCanvas();
    const before = c.camera();
    await c.wheel(0, 1, { deltaMode: 2 }); // WheelEvent.DOM_DELTA_PAGE
    await advance(120);
    expect(before.y - c.camera().y).toBe(c.target.clientHeight);
  });

  it('places a Cmd+N note on the new board during the first frame after a switch', async () => {
    const c = await liveCanvas([board('alpha'), distantBoard()]);
    const { x } = c.app.canvas().viewportCenterRef.current;
    await c.wheel(92, 0);
    await c.switchTo(1);
    await advance(8);
    await keyDown('n', { metaKey: true });
    const saved = c.app.save.mock.calls.at(-1)![0];
    expect(saved.id).toBe('beta');
    // Identical layouts, translated by exactly 4,200 world units.
    expect(saved.judgmentNotes.at(-1)?.x).toBe(x + 4200);
  });

  it('keeps a user pan made after explicit fit on a newly selected board', async () => {
    const c = await liveCanvas([board('alpha'), distantBoard()]);
    await c.switchTo(1);
    await advance(16);
    await keyDown('0', { metaKey: true });
    const fit = c.camera();
    await c.wheel(0, 80);
    await advance(8);
    expect(c.camera().y).toBe(fit.y - 80);
    await advance(120);
    expect(c.camera().y).toBe(fit.y - 80);
  });

  it('fits a tall board that fits above minimum zoom', async () => {
    const local = board('alpha');
    local.judgmentNotes[0].y = 1100;
    const c = await liveCanvas([local]);
    await keyDown('0', { metaKey: true });
    const { y, scale } = c.camera();
    // 1,240 units fit at 50% inside the 624px available between the toolbars.
    expect(y + (1100 + 140) * scale).toBeLessThanOrEqual(c.target.clientHeight);
  });

  it('keeps the focused card visible after a desktop resize', async () => {
    const c = await liveCanvas();
    await c.resize(2560, 1000);
    await keyDown('0', { metaKey: true });
    await keyDown('f');
    const card = c.app.canvas().board.items[0];
    expect(c.camera().x + card.width * c.camera().scale / 2).toBeCloseTo(1280);
    await c.resize(900, 600);
    await settleTimers();
    expect(c.camera().x + card.x * c.camera().scale).toBeLessThan(c.target.clientWidth);
  });

  it('pins to the initiating camera when a save delays Inbox promotion', async () => {
    const c = await liveCanvas([board('alpha'), distantBoard()]);
    const { app } = c;
    const entry: InboxItem = { id: 'pin', title: 'Pin', tags: [], sourceKind: 'other', createdAt: date };
    vi.spyOn(client, 'captureUrlRemote').mockResolvedValue(entry);
    const promote = vi.spyOn(client, 'promoteInboxRemote').mockImplementation(async (id, _, x, y) =>
      promoteInboxItemToBoard([entry], app.save.mock.calls[0][0], id, { x, y }));
    let finishSave!: () => void;
    app.save.mockImplementationOnce(b => new Promise(resolve => { finishSave = () => resolve(b); }));
    await app.typeNote('pending');
    await c.press('i');
    await act(async () => { await app.one(InboxPanel).onCaptureUrl('https://example.test/pin'); });
    const center = { ...app.canvas().viewportCenterRef.current };
    let pending!: Promise<void>;
    await act(async () => { pending = app.one(InboxPanel).onPromote(entry.id); });
    await c.switchTo(1);
    await settleTimers();
    expect(app.canvas().viewportCenterRef.current.x).not.toBe(center.x);
    await act(async () => { finishSave(); await pending; });
    expect(promote).toHaveBeenCalledWith('pin', 'alpha', center.x, center.y);
  });
});

type LiveCanvas = Awaited<ReturnType<typeof liveCanvas>>;

// Positions are the note's desired top-left in world space. Grab its top
// margin, keeping the same offset from the pointer through every sample.
async function grabNote(c: LiveCanvas, pointerId = 1) {
  const note = c.one(JudgmentNoteView, p => p.note.id === 'note');
  const target = Object.assign(new EventTarget(), { setPointerCapture: vi.fn() });
  const point = (x: number, y: number) => {
    const cam = c.camera();
    return { pointerId, clientX: cam.x + (x + 10) * cam.scale, clientY: cam.y + (y + 6) * cam.scale };
  };
  await act(async () => note.onPointerDown!({
    ...point(note.note.x, note.note.y), target, currentTarget: target, button: 0, buttons: 1, stopPropagation() {},
  } as unknown as React.PointerEvent));
  async function send(type: string, x: number, y: number) {
    await act(async () => {
      const receiver = type === 'lostpointercapture' ? target : window;
      receiver.dispatchEvent(Object.assign(new Event(type), point(x, y), { buttons: type === 'pointermove' ? 1 : 0 }));
    });
    await c.refresh();
  }
  return {
    move: (x: number, y = 0) => send('pointermove', x, y),
    up: (x: number, y = 0) => send('pointerup', x, y),
    cancel: () => send('pointercancel', 0, 0),
    loseCapture: () => send('lostpointercapture', 0, 0),
  };
}

describe('Sprint 2 drag onto parent', () => {
  const hovered = (c: LiveCanvas) => c.all('div').filter(el => el.className?.includes('is-drop-target'));
  function saved(c: LiveCanvas) {
    expect(c.app.save).toHaveBeenCalled();
    return c.app.save.mock.calls.at(-1)![0];
  }

  it('snaps and saves once before wheel zoom has synced to React', async () => {
    const c = await liveCanvas();
    await c.wheel(0, -35, { ctrlKey: true, clientY: 64 });
    await advance(8);
    expect(c.world.style.transform).not.toBe(c.transform());
    const drag = await grabNote(c);
    await drag.move(110);
    expect(hovered(c)).toHaveLength(1);
    await drag.up(90);
    await settleTimers();
    expect(c.app.save).toHaveBeenCalledOnce();
    expect(saved(c).connections).toMatchObject([{ fromId: 'post', toId: 'note', style: 'curved' }]);
    expect(saved(c).judgmentNotes[0]).toMatchObject({ sourceItemId: 'post', x: 90, y: 344 });
    expect(hovered(c)).toHaveLength(0);
    expect(c.app.canvas().board).toEqual(saved(c));
  });

  it('links a rapid drop without an intermediate pointermove', async () => {
    const c = await liveCanvas();
    const drag = await grabNote(c);
    await drag.up(90);
    expect(c.app.canvas().board.connections).toMatchObject([{ fromId: 'post', toId: 'note' }]);
    expect(saved(c).judgmentNotes[0]).toMatchObject({ sourceItemId: 'post', x: 90, y: 344 });
  });

  it('does not turn two pixels of click jitter into a link at minimum zoom', async () => {
    const local = board('alpha');
    local.judgmentNotes[0].x = 350; // Margin note over a corner of the source.
    const c = await liveCanvas([local]);
    async function jitter() {
      const drag = await grabNote(c);
      const x = 350 + 2 / c.camera().scale;
      await drag.move(x);
      await drag.up(x);
    }
    await jitter();
    expect(c.app.canvas().board.connections).toEqual([]);
    await c.wheel(0, 120, { ctrlKey: true });
    await c.wheel(0, 120, { ctrlKey: true });
    await advance(120);
    expect(c.camera().scale).toBe(0.35);
    await jitter();
    expect(c.app.canvas().board.connections).toEqual([]);
  });

  it('drops on empty space after leaving a highlighted parent at release', async () => {
    const c = await liveCanvas();
    const drag = await grabNote(c);
    await drag.move(350);
    expect(hovered(c)).toHaveLength(1);
    await drag.up(420);
    expect(saved(c)).toMatchObject({ connections: [], judgmentNotes: [{ x: 420, y: 0 }] });
  });

  it('uses release geometry for sibling order', async () => {
    const local = board('alpha');
    // Existing two-child row centered under the 380-wide post, with a 44-unit gap.
    local.judgmentNotes = ['note', 'sibling'].map((id, i) => ({
      ...local.judgmentNotes[0], id, sourceItemId: 'post', x: -32 + 244 * i, y: 344,
    }));
    local.connections = local.judgmentNotes.map(n => ({ id: 'to-' + n.id, fromId: 'post', toId: n.id }));
    const c = await liveCanvas([local]);
    const drag = await grabNote(c);
    await drag.move(0, 344); // last move still in row
    await drag.up(90, 200); // dropped outside row, onto the post
    const [child, sibling] = saved(c).judgmentNotes;
    expect(saved(c).connections).toHaveLength(2);
    expect(child.x).toBeGreaterThan(sibling.x);
  });

  it('accepts an already aligned preview without reporting a loop', async () => {
    const local = board('alpha');
    local.judgmentNotes[0].sourceItemId = 'post';
    local.connections = [{ id: 'existing', fromId: 'post', toId: 'note' }];
    const c = await liveCanvas([local]);
    const { show } = attachToast(c.app);
    const drag = await grabNote(c);
    await drag.move(90, 344);
    await drag.up(90, 220);
    expect({ note: saved(c).judgmentNotes[0], loop: show.mock.calls.some(([msg]) => msg.includes('loop')) })
      .toMatchObject({ note: { x: 90, y: 344 }, loop: false });
  });

  it.each(['pan', 'zoom'])('keeps the grabbed point under the pointer after wheel %s', async gesture => {
    const c = await liveCanvas();
    const drag = await grabNote(c);
    await drag.move(450);
    if (gesture === 'pan') await c.wheel(92, 0); // 100 world units at 92%
    else await c.wheel(0, -40, { ctrlKey: true, clientY: 64 });
    await advance(8);
    await drag.up(600);
    expect(saved(c).judgmentNotes[0].x).toBe(600);
  });

  it('uses the new parent height on a drop before the next measurement frame', async () => {
    const c = await liveCanvas();
    const drag = await grabNote(c);
    await drag.move(90);
    // An image finishes loading after the last move. Layout is current,
    // but neither ResizeObserver nor the next animation frame has run yet.
    const wrappers = c.target.querySelectorAll();
    wrappers.find(el => el.dataset.nodeWrapper === 'post')!.offsetHeight = 460;
    vi.spyOn(c.target, 'querySelectorAll').mockReturnValue(wrappers);
    await drag.up(90);
    await settleTimers();
    expect(saved(c).judgmentNotes[0].y).toBe(460 + 84);
  });

  it('keeps the live preview when a pre-drag save returns', async () => {
    const c = await liveCanvas();
    await c.app.typeNote('edited');
    await c.refresh();
    const drag = await grabNote(c);
    await drag.move(90);
    expect(c.one(JudgmentNoteView).note.x).toBe(90);
    await settleTimers();
    await c.refresh();
    expect(saved(c).judgmentNotes[0]).toMatchObject({ x: 400, text: 'edited' });
    const preview = c.one(JudgmentNoteView).note.x;
    await drag.cancel();
    expect(preview).toBe(90);
  });

  it('excludes a pending drag from the save triggered by Cmd+N', async () => {
    const c = await liveCanvas();
    const drag = await grabNote(c);
    await drag.move(90);
    await c.press('n', { metaKey: true });
    const duringDrag = saved(c);
    expect(duringDrag.judgmentNotes).toHaveLength(2);
    await drag.cancel();
    expect(duringDrag.judgmentNotes[0].x).toBe(400);
  });

  it('chooses the front card even with integer-like IDs', async () => {
    const local = board('alpha');
    local.items = ['20', '3'].map(id => ({ ...local.items[0], id }));
    expect(validateBoardDocument(local)).toBe(true);
    const c = await liveCanvas([local]);
    const front = c.all(SourceCard).at(-1)!.item.id;
    const drag = await grabNote(c);
    await drag.move(90);
    await drag.up(90);
    expect(saved(c).connections[0].fromId).toBe(front);
  });

  it('rolls back a transitive cycle on screen and in the save', async () => {
    const local = board('alpha');
    local.items.push({ ...local.items[0], id: 'middle', x: 640 });
    local.connections = [
      { id: 'a', fromId: 'note', toId: 'middle' }, { id: 'b', fromId: 'middle', toId: 'post' },
    ];
    const c = await liveCanvas([local]);
    const drag = await grabNote(c);
    await drag.move(90);
    expect(hovered(c)).toHaveLength(1);
    await drag.up(90);
    expect(hovered(c)).toHaveLength(0);
    expect(c.app.canvas().board).toEqual(local);
    for (const [snapshot] of c.app.save.mock.calls) expect(snapshot).toEqual(local);
  });

  it.each(['cancel', 'loseCapture'] as const)('clears the hover and ignores late up after %s', async action => {
    const local = board('alpha');
    const c = await liveCanvas([local]);
    const drag = await grabNote(c);
    await drag.move(90);
    expect(hovered(c)).toHaveLength(1);
    await drag[action]();
    await drag.up(90);
    expect(hovered(c)).toHaveLength(0);
    expect(c.app.canvas().board).toEqual(local);
    for (const [snapshot] of c.app.save.mock.calls) expect(snapshot).toEqual(local);
  });

  it('rolls back both pointers grabbing the same note', async () => {
    const c = await liveCanvas();
    const first = await grabNote(c);
    await first.move(500);
    const second = await grabNote(c, 2);
    await first.cancel();
    await second.move(630);
    await second.cancel();
    expect(c.app.canvas().board.judgmentNotes[0].x).toBe(400);
    for (const [snapshot] of c.app.save.mock.calls) expect(snapshot.judgmentNotes[0].x).toBe(400);
  });

  it.each(['Inbox', 'pen'] as const)('cancels a captured drag on switching to %s', async action => {
    const local = board('alpha');
    const c = await liveCanvas([local]);
    const drag = await grabNote(c);
    await drag.move(90);
    expect(hovered(c)).toHaveLength(1);
    await c.press(action === 'Inbox' ? 'i' : 'p');
    expect(hovered(c)).toHaveLength(0);
    expect(c.app.canvas()).toMatchObject(action === 'Inbox' ? { overlayOpen: true } : { tool: 'pen' });
    await drag.up(90);
    expect(c.app.canvas().board).toMatchObject({ judgmentNotes: local.judgmentNotes, connections: [] });
  });

  it('does not apply the next board’s drop boxes to the previous board', async () => {
    const alpha = board('alpha');
    const beta = board('beta');
    beta.items[0].x = 40; // Same IDs and React keys, different parent geometry.
    const c = await liveCanvas([alpha, beta]);
    const drag = await grabNote(c);
    await drag.move(490);
    await c.switchTo(1);
    await settleTimers();
    await drag.up(90);
    expect(c.app.canvas().board).toEqual(beta);
    await c.switchTo(0);
    expect(c.app.canvas().board).toMatchObject({ judgmentNotes: alpha.judgmentNotes, connections: [] });
  });

  it('discards the preview when mobile layout unmounts the canvas', async () => {
    const c = await liveCanvas();
    const drag = await grabNote(c);
    await drag.move(90);
    const resizeWindow = (width: number) => act(async () => {
      window.innerWidth = width;
      window.dispatchEvent(new Event('resize'));
    });
    await resizeWindow(390);
    expect(c.app.all(StoryboardCanvas)).toHaveLength(0);
    await c.detach(); // The canvas and App probes have separate roots.
    await resizeWindow(1280);
    await c.app.typeNote('after resize');
    await settleTimers();
    expect(saved(c).judgmentNotes[0]).toMatchObject({ text: 'after resize', x: 400, y: 0 });
  });
});

function isMarked(button: ComponentProps<'button'>) {
  return [button['aria-current'], button['aria-pressed'], button['aria-selected']]
    .some(value => !!value && value !== 'false');
}

describe('Workspace file bar', () => {
  it('renders the left-center wavy hose nav classes styled by the stylesheet', async () => {
    const app = await editor();
    const css = await readFile(new URL('../src/styles/app.css', import.meta.url), 'utf8');
    expect(app.one('aside').className).toBe('sb-hose-nav-overlay');
    expect(css).toContain('.sb-hose-nav-overlay');
    expect(css).toContain('scroll-snap-type: x mandatory');
    expect(css).toContain('scroll-snap-stop: always');
  });

  it('identifies the current board to assistive technology after switching', async () => {
    const app = await editor([board('alpha'), board('beta')]);
    await selectBoard(app, 1);
    expect(app.canvas().board.id).toBe('beta');
    const tabs = app.all('button').filter(b => b.className?.startsWith('sb-board-tab'));
    expect(tabs.map(isMarked)).toEqual([false, true, false]); // alpha, beta, New board
  });

  it('keeps a newer selection and sheet when draft creation finishes late', async () => {
    const app = await editor([board('alpha'), board('beta')]);
    let finish!: () => void;
    const create = vi.spyOn(client, 'createBoardRemote').mockImplementationOnce(input =>
      new Promise(resolve => { finish = () => resolve(createBoard({ ...input, updatedAt: date })); }));
    await click(app.one('button', b => b['aria-label'] === 'New board'));
    await change(app.one('input'), 'Gamma');
    await act(async () => {
      app.one('form').onSubmit!({ preventDefault() {} } as React.SubmitEvent<HTMLFormElement>);
    });
    expect(create).toHaveBeenCalledOnce();
    await selectBoard(app, 1);
    await act(async () => app.canvas().onSelectItem(app.canvas().board.items[0]));
    expect(app.one(EvidenceDrawer).board?.id).toBe('beta');
    await act(async () => finish());
    const tabs = app.one('nav', n => n['aria-label'] === 'Switch board');
    expect(renderToStaticMarkup(createElement('nav', tabs))).toContain('>Gamma</span>');
    expect({ active: app.canvas().board.id, reading: app.one(EvidenceDrawer).board?.id })
      .toEqual({ active: 'beta', reading: 'beta' });
  });
});

describe('Sprint 2 Reading Sheet', () => {
  it('keeps hidden canvas controls out of the modal tab order', async () => {
    const c = await liveCanvas();
    await act(async () => c.one(SourceCard).onClick!({ stopPropagation() {} } as React.MouseEvent));
    await c.refresh();
    const drawer = await mount(EvidenceDrawer, () => c.app.one(EvidenceDrawer));
    const dialog = drawer.one('aside', a => a.role === 'dialog');
    // The evidence CSS only sets opacity and pointer-events. Neither removes
    // these native buttons from sequential keyboard navigation.
    const toolbar = c.one('div', d => d.role === 'toolbar');
    const hidden = c.stage().inert || toolbar.inert || toolbar.hidden;
    const tabStops = hidden ? [] : c.all('button')
      .filter(b => b.className?.includes('sb-tool-btn') && !b.disabled && !b.hidden && (b.tabIndex ?? 0) >= 0)
      .map(b => b['aria-label']);
    expect({ modal: String(dialog['aria-modal']), tabStops }).toEqual({ modal: 'true', tabStops: [] });
  });

  it('unifies verdict control in the modal to the top brass plunger without cluttering the bottom dock', async () => {
    const { app, drawer } = await sheet();
    expect(drawer.all('button').filter(b => /sb-(cat|verdict|fan-tab)-btn/.test(b.className ?? ''))).toHaveLength(0);
    const plunger = drawer.one(VerdictPlunger);
    expect(plunger.verdict).toBe('none');
    await act(async () => plunger.onSetVerdict('keep'));
    await drawer.refresh();
    expect(drawer.one(VerdictPlunger).verdict).toBe('keep');
    expect(app.canvas().board.items[0].verdict).toBe('keep');
  });

  it('distinguishes rejected from unmarked sources in read-only mode', async () => {
    const local = board('alpha');
    let item = local.items[0];
    const drawer = await mount(EvidenceDrawer, () => ({
      board: { ...local, items: [item] }, item, editable: false, onClose: vi.fn(),
    }));
    const html = () => renderToStaticMarkup(createElement('aside', drawer.one('aside')));
    const unmarked = html();
    item = { ...item, verdict: 'reject' };
    await drawer.refresh();
    expect(html() === unmarked, 'Rejected and unmarked sheets have identical markup').toBe(false);
  });

  it('shows the searchable screenshot caption when it differs from the title', async () => {
    const { app, html } = await sheet({
      sourceKind: 'screenshot', screenshotData: { imageAsset: 'reference.png', caption: 'Navigation spacing' },
    }, 'public');
    expect(filterItemsForStream([app.canvas().board], { query: 'Navigation spacing' })).toHaveLength(1);
    expect(html().includes('Navigation spacing'), 'Caption missing from the sheet').toBe(true);
  });

  it('does not direct readers to a missing CLIP button', async () => {
    const { drawer } = await sheet({ sourceKind: 'screenshot', screenshotData: { imageAsset: 'shot.png' } }, 'public');
    expect(drawer.all('button').some(b => b.className === 'sb-snip-btn')).toBe(false);
    expect(drawer.all('strong').map(s => s.children)).not.toContain('CLIP ✂');
  });

  it('preserves indentation when clipping a code paragraph verbatim', async () => {
    const { app, snip } = await sheet({ description: 'Inside the loop\n\n    yield item' });
    await snip(1);
    expect(app.save.mock.calls.at(-1)?.[0].judgmentNotes.at(-1)?.text).toBe('[PRINCIPLE] “    yield item”');
  });

  it('preserves a comma inside an untouched tag on blur', async () => {
    const tags = ['Paris, France', 'layout'];
    const { app, drawer } = await sheet({ tags });
    const field = drawer.one('input');
    await act(async () => field.onBlur!({ target: { value: field.value } } as React.FocusEvent<HTMLInputElement>));
    await settleTimers();
    expect(app.canvas().board.items[0].tags).toEqual(tags);
  });

  it('removes one of two session clips made in the same clock tick', async () => {
    const { drawer, snip } = await sheet({ description: 'Read twice' }, 'public');
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    await snip();
    await snip();
    expect(drawer.all('article')).toHaveLength(2);
    await click(drawer.all('button').filter(b => b['aria-label'] === 'Remove clipped note')[0]);
    expect(drawer.all('article')).toHaveLength(1);
  });

  it('does not let an earlier card cut short the next SNIP flash', async () => {
    const local = board('alpha');
    local.items[0].description = 'First';
    local.items.push({ ...local.items[0], id: 'other', description: 'Second' });
    const app = await editor([local]);
    const drawer = await mount(EvidenceDrawer, () => app.one(EvidenceDrawer));
    async function clip(index: number) {
      await act(async () => app.canvas().onSelectItem(local.items[index]));
      await drawer.refresh();
      await click(drawer.one('button', b => b.className === 'sb-snip-btn'));
    }
    await clip(0);
    await advance(400);
    await act(async () => app.one(EvidenceDrawer).onClose());
    await drawer.refresh();
    await clip(1);
    await advance(250); // First flash expires, second still has 400 ms left.
    expect(drawer.all('span').map(s => s.children)).toContain('SNIP!');
  });
});

// React's delegated key handler runs before App's native window listener.
// In particular, returning from an IME guard does not stop propagation.
async function fieldKey<T extends HTMLInputElement | HTMLTextAreaElement>(
  handler: React.KeyboardEventHandler<T> | undefined, target: object, key: string,
  isComposing = false, keyCode = key === 'Escape' ? 27 : 13,
) {
  const nativeEvent = Object.assign(new Event('keydown', { bubbles: true, cancelable: true }), {
    key, isComposing, keyCode,
  });
  Object.defineProperty(nativeEvent, 'target', { value: target });
  const stopPropagation = vi.fn();
  await act(async () => {
    handler?.({
      key, keyCode, target, currentTarget: target, nativeEvent, stopPropagation,
      preventDefault: () => nativeEvent.preventDefault(),
    } as unknown as React.KeyboardEvent<T>);
    if (!stopPropagation.mock.calls.length) window.dispatchEvent(nativeEvent);
  });
  return { stopped: stopPropagation.mock.calls.length > 0, prevented: nativeEvent.defaultPrevented };
}

function composition<T extends HTMLInputElement | HTMLTextAreaElement>(
  handler: React.CompositionEventHandler<T> | undefined, target: object,
) {
  return act(async () => handler?.({ target, currentTarget: target } as React.CompositionEvent<T>));
}

// Keep the real title client, including its PUT body and response validation.
// Resolve each HTTP request separately so intermediate optimistic renders are observable.
async function titleEditor(initial = 'A', mode: WorkspaceState['mode'] = 'local') {
  const doc = { title: 'Boot', activeElement: null as object | null, defaultView: { customElements: { get: () => true } } };
  vi.stubGlobal('document', doc);
  const requests: { url: RequestInfo | URL; init?: RequestInit; resolve: (res: Response) => void }[] = [];
  vi.stubGlobal('fetch', (url: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>(resolve => requests.push({ url, init, resolve })));
  const host = {
    tagName: 'INPUT', value: '', select: vi.fn(),
    focus: vi.fn(() => { doc.activeElement = host; }),
    blur: vi.fn(() => {
      if (doc.activeElement !== host) return;
      doc.activeElement = null;
      input().onBlur!({ target: host, currentTarget: host } as unknown as React.FocusEvent<HTMLInputElement>);
    }),
  };
  const app = await editor([board('alpha'), board('beta')], false, mode, {
    site: { ...site, title: initial }, hosts: { 'sb-title-input': host },
  });
  const input = () => app.one('input', el => el['aria-label'] === 'Workspace title');
  const errors = () => app.all('div').filter(el => el.className === 'sb-toast-error').map(el => el.children);
  const press = (key: string, composing = false, code?: number) =>
    fieldKey(input().onKeyDown, host, key, composing, code);
  async function edit(value: string) {
    const before = app.one('span', s => s.className === 'sb-title-text').children;
    await click(app.one('button', b => b['aria-label'] === 'Rename workspace'));
    expect(doc.activeElement).toBe(host);
    expect(input().value).toBe(before);
    host.value = value;
    await change(input(), value);
    expect(input().value).toBe(value);
  }
  async function rename(value: string) {
    await edit(value);
    await press('Enter');
  }
  function expectTitle(title: string) {
    expect(app.all('input').filter(el => el['aria-label'] === 'Workspace title')).toHaveLength(0);
    expect(app.one('span', s => s.className === 'sb-title-text').children).toBe(title);
    expect(doc.title).toBe(title);
  }
  function expectPuts(...titles: string[]) {
    expect(requests.map(({ url, init }) => [url, init?.method, JSON.parse(String(init?.body))]))
      .toEqual(titles.map(title => ['/__local/site', 'PUT', { title }]));
  }
  function reply(index: number, ok: boolean) {
    const { init, resolve } = requests[index];
    return act(async () => resolve(ok
      ? Response.json({ ...site, ...JSON.parse(String(init?.body)) })
      : Response.json({ error: 'Rename failed' }, { status: 500 })));
  }
  return { app, doc, host, edit, rename, input, press, expectTitle, expectPuts, reply, errors };
}

describe('Sprint 3 workspace title', () => {
  it.each([
    { last: 'C', b: true,  next: false, final: 'B' },
    { last: 'C', b: false, next: true,  final: 'C' },
    { last: 'A', b: true,  next: true,  final: 'A' },
    { last: 'C', b: false, next: false, final: 'A' },
  ])('serializes A → B → $last (successes $b, $next) and ends at $final', async ({ last, b, next, final }) => {
    const t = await titleEditor();
    t.expectTitle('A');
    await t.rename('B');
    t.expectTitle('B');
    await t.rename(last);
    t.expectTitle(last);
    t.expectPuts('B');
    await t.reply(0, b);
    t.expectPuts('B', last);
    t.expectTitle(last);
    expect(t.errors()).toEqual([]);
    await t.reply(1, next);
    t.expectTitle(final);
    expect(t.errors()).toEqual(next ? [] : ['Rename failed']);
    expect(t.app.save).not.toHaveBeenCalled();
  });

  it.each([
    ['empty', ''], ['whitespace', ' \t\u3000 '], ['unchanged', ' A '], ['81 characters', 'x'.repeat(81)],
  ])('discards a draft on blur without a PUT for %s', async (_, draft) => {
    const t = await titleEditor();
    // Direct injection also exercises validation if an IME bypasses native maxLength.
    await t.edit(draft);
    expect(t.input().maxLength).toBe(80);
    await act(async () => t.host.blur());
    t.expectPuts();
    t.expectTitle('A');
  });

  it('accepts exactly 80 characters and trims a subsequent blur commit', async () => {
    const t = await titleEditor();
    const limit = '字'.repeat(80);
    await t.rename(limit);
    t.expectPuts(limit);
    await t.reply(0, true);
    t.expectTitle(limit);
    await t.edit('  Studio  ');
    await act(async () => t.host.blur());
    t.expectPuts(limit, 'Studio');
    await t.reply(1, true);
    t.expectTitle('Studio');
  });

  it('selects the title and cancels on Escape without a PUT or dismissing Inbox', async () => {
    const t = await titleEditor();
    await keyDown('i');
    await t.edit('discard me');
    expect(t.host.select).toHaveBeenCalledOnce();
    expect(await t.press('Escape')).toEqual({ stopped: true, prevented: true });
    t.expectPuts();
    t.expectTitle('A');
    expect(t.app.one(InboxPanel).open).toBe(true);
    await t.rename('retry');
    t.expectPuts('retry');
    await t.reply(0, true);
    t.expectTitle('retry');
  });

  it('keeps Enter and Escape with the IME and commits the final value once after a pending blur', async () => {
    const t = await titleEditor();
    await t.edit('候');
    await composition(t.input().onCompositionStart, t.host);
    for (const key of ['Enter', 'Escape']) expect((await t.press(key, true)).prevented).toBe(false);
    // Some IMEs clear the native flag before the compositionend event.
    await t.press('Enter', false);
    await t.press('Enter', false, 229);
    expect(t.host.blur).not.toHaveBeenCalled();
    await act(async () => t.host.blur());
    t.expectPuts();
    expect(t.doc.title).toBe('A');
    expect(t.input().value).toBe('候');
    t.host.value = '候選字';
    await composition(t.input().onCompositionEnd, t.host);
    t.expectPuts('候選字');
    await t.reply(0, true);
    t.expectTitle('候選字');
  });

  it('does not let window Escape blur and submit a live composition when isComposing is false', async () => {
    const t = await titleEditor();
    await t.edit('拼');
    await composition(t.input().onCompositionStart, t.host);
    await t.press('Escape', false);
    await composition(t.input().onCompositionEnd, t.host);
    t.expectPuts();
    expect(t.doc.activeElement).toBe(t.host);
    expect(t.input().value).toBe('拼');
  });

  it('does not PUT a draft on IME Escape (229) before compositionstart', async () => {
    const t = await titleEditor();
    await t.edit('partial');
    await t.press('Escape', false, 229);
    t.expectPuts();
    expect(t.doc.activeElement).toBe(t.host);
  });

  it('accepts Enter again after mobile layout unmounts a composing title field', async () => {
    const t = await titleEditor();
    await t.edit('partial');
    await composition(t.input().onCompositionStart, t.host);
    const resize = (width: number) => act(async () => {
      window.innerWidth = width;
      window.dispatchEvent(new Event('resize'));
    });
    await resize(390);
    expect(t.app.all('input')).toHaveLength(0);
    t.doc.activeElement = null; // A detached input cannot receive compositionend.
    await resize(1280);
    // Either reopening or restoring the editor is fine. A new edit must work.
    if (t.app.all('input').length) {
      t.host.focus();
      t.host.value = 'Final';
      await change(t.input(), 'Final');
    } else await t.edit('Final');
    await t.press('Enter');
    t.expectPuts('Final');
    await t.reply(0, true);
    t.expectTitle('Final');
  });

  it('keeps public titles read-only across board switches and sends no PUT', async () => {
    const t = await titleEditor('Published', 'public');
    for (const index of [0, 1]) {
      await selectBoard(t.app, index);
      const title = t.app.one('span', s => s.className === 'sb-title-text');
      expect(renderToStaticMarkup(createElement('span', title))).toContain('Published');
      expect(t.doc.title).toBe('Published');
      expect(t.app.all('button').some(b => b['aria-label'] === 'Rename workspace')).toBe(false);
      expect(t.app.all('input')).toHaveLength(0);
      expect(t.app.canvas().editable).toBe(false);
    }
    t.expectPuts();
    expect(t.app.save).not.toHaveBeenCalled();
  });

  it('preserves a title draft across a board switch and a late board save', async () => {
    const t = await titleEditor();
    let finish!: () => void;
    t.app.save.mockImplementationOnce(b => new Promise(resolve => {
      finish = () => resolve({ ...b, updatedAt: '2026-12-19T00:00:00Z' });
    }));
    await t.app.typeNote('alpha edit');
    await settleTimers();
    await t.edit('Across boards');
    await selectBoard(t.app, 1);
    await act(async () => finish());
    expect(t.app.canvas().board.id).toBe('beta');
    expect(t.input().value).toBe('Across boards');
    expect(t.doc.title).toBe('A');
    t.expectPuts();
    await t.press('Enter');
    await selectBoard(t.app, 0);
    t.expectPuts('Across boards');
    await t.reply(0, true);
    t.expectTitle('Across boards');
    expect(t.app.canvas().board).toMatchObject({
      id: 'alpha', updatedAt: '2026-12-19T00:00:00Z', judgmentNotes: [{ text: 'alpha edit' }],
    });
    expect(t.app.save).toHaveBeenCalledOnce();
  });

  it('rolls the document title back even when the loaded site has an empty legacy title', async () => {
    // readSite accepts any string. Only new writes require a non-empty title.
    expect(isSiteConfig({ ...site, title: '' })).toBe(true);
    const t = await titleEditor('');
    await t.rename('Rejected');
    t.expectTitle('Rejected');
    await t.reply(0, false);
    t.expectTitle('');
  });

  it('keeps the next draft intact if the previous request fails before the next Enter', async () => {
    const t = await titleEditor();
    await t.rename('B');
    await t.edit('C');
    await t.reply(0, false);
    expect(t.doc.title).toBe('A');
    expect(t.input().value).toBe('C');
    expect(t.doc.activeElement).toBe(t.host);
    await t.press('Enter');
    t.expectPuts('B', 'C');
    await t.reply(1, true);
    t.expectTitle('C');
    expect(t.errors()).toEqual([]);
  });

  it('rolls back only the title after a board save lands during an optimistic rename', async () => {
    const t = await titleEditor();
    await t.rename('B');
    await t.app.typeNote('keep me');
    await settleTimers();
    expect(t.app.save).toHaveBeenCalledOnce();
    t.expectTitle('B');
    await t.reply(0, false);
    t.expectTitle('A');
    expect(t.app.canvas().board.judgmentNotes[0].text).toBe('keep me');
  });

  it('keeps a failed rename visible when an unrelated debounced board save succeeds', async () => {
    const t = await titleEditor();
    await t.app.typeNote('pending');
    await t.rename('B');
    await t.reply(0, false);
    t.expectTitle('A');
    expect(t.errors()).toEqual(['Rename failed']);
    await settleTimers();
    expect(t.app.save).toHaveBeenCalledOnce();
    expect(t.errors()).toEqual(['Rename failed']);
  });

  it('does not report a pending board write as resolved by a successful rename', async () => {
    const t = await titleEditor();
    t.app.save.mockRejectedValueOnce(new Error('Board unsaved'));
    await t.app.typeNote('unsaved');
    await settleTimers();
    expect(t.errors()).toEqual(['Board unsaved']);
    await t.rename('B');
    await t.reply(0, true);
    t.expectTitle('B');
    expect(t.app.save).toHaveBeenCalledOnce();
    expect(t.errors()).toEqual(['Board unsaved']);
  });
});

// Unlike grabNote (world coordinates), these gestures travel in CSS pixels.
// Hit an unfocused pink note on the aside, as dictated by app.css.
function cardPointer(c: LiveCanvas, node: { x: number; y: number }, inside?: string) {
  const owner = Object.assign(new EventTarget(), { setPointerCapture: vi.fn() });
  const cam = c.camera();
  const down = {
    pointerId: 7, button: 0, buttons: 1, isPrimary: true, currentTarget: owner,
    clientX: cam.x + (node.x + 50) * cam.scale, clientY: cam.y + (node.y + 40) * cam.scale,
    target: inside ? {
      tagName: 'SPAN', closest: (selectors: string) => selectors.split(/,\s*/).includes(inside) ? {} : null,
    } : owner,
    preventDefault: vi.fn(), stopPropagation: vi.fn(),
  };
  async function send(type: string, dx = 0, dy = 0) {
    await act(async () => {
      const receiver = type === 'lostpointercapture' ? owner : window;
      receiver.dispatchEvent(Object.assign(new Event(type), {
        pointerId: down.pointerId, clientX: down.clientX + dx, clientY: down.clientY + dy,
        buttons: type === 'pointermove' ? 1 : 0,
      }));
    });
    await c.refresh();
  }
  return {
    down, send, capture: owner.setPointerCapture,
    start: (handler: React.PointerEventHandler<HTMLDivElement>) =>
      act(async () => handler(down as unknown as React.PointerEvent<HTMLDivElement>)),
    click: (handler?: React.MouseEventHandler<HTMLDivElement>) => act(async () => {
      handler?.({
        target: owner, currentTarget: owner, button: 0, detail: 1, preventDefault() {}, stopPropagation() {},
      } as unknown as React.MouseEvent<HTMLDivElement>);
    }),
  };
}

function selectionHost() {
  const doc = { activeElement: null as object | null };
  vi.stubGlobal('document', doc);
  const clear = vi.fn();
  Object.assign(window, { getSelection: () => ({ removeAllRanges: clear }) });
  return { doc, clear };
}

async function pinkCanvas(local = board('alpha')) {
  const move = vi.fn();
  const reparent = vi.fn();
  const tap = vi.fn();
  const c = await liveCanvas([local, board('beta')], props => ({
    ...props,
    // Exercise the inline textarea fallback in hosts without a note inspector.
    onOpenNote: undefined,
    onMoveNode(...args) { move(...args); props.onMoveNode(...args); },
    onReparentNode(...args) { reparent(...args); return props.onReparentNode!(...args); },
  }));
  const { doc, clear } = selectionHost();
  const area = {
    tagName: 'TEXTAREA', style: {}, scrollHeight: 64,
    focus: vi.fn(() => { doc.activeElement = area; }),
    blur: vi.fn(() => { doc.activeElement = null; }),
  };
  const note = await mount(JudgmentNoteView, () => {
    const props = c.one(JudgmentNoteView);
    return {
      ...props,
      onPointerDown: (event, onTap) => props.onPointerDown!(event, () => { tap(); onTap?.(); }),
    };
  }, false, { 'sb-judgment-input': area });
  const field = () => note.one('textarea');
  const unit = () => note.one('div', d => d.className === 'sb-note-unit');
  const pointer = cardPointer(c, c.one(JudgmentNoteView).note);
  const start = async () => {
    await note.refresh();
    await pointer.start(unit().onPointerDown!);
  };
  // A captured release can be followed by a click on the capturing unit.
  // Count focus calls across the whole gesture, including that click.
  const release = async (dx = 0, dy = 0) => {
    await pointer.send('pointerup', dx, dy);
    await pointer.send('lostpointercapture', dx, dy);
    await note.refresh();
    await pointer.click(unit().onClick);
  };
  const expectNoTap = () => {
    expect(tap).not.toHaveBeenCalled();
    expect(area.focus).not.toHaveBeenCalled();
  };
  return { c, area, field, move, reparent, tap, doc, clear, ...pointer, start, release, expectNoTap };
}

describe('Sprint 3 full-card dragging', () => {
  it('does not open a different board’s source on the trailing click of a cancelled press', async () => {
    // Both boards use the same node ID and layout. The source wrapper is keyed
    // by item ID alone, so it can still own capture across a keyboard tab switch.
    const c = await liveCanvas([board('alpha'), board('beta')]);
    const source = c.one(SourceCard);
    const p = cardPointer(c, source.item, 'h3');
    await p.start(source.onPointerDown!);
    expect(p.capture).toHaveBeenCalledWith(7);
    await c.switchTo(1);
    const next = c.one(SourceCard);
    expect(next.item.id).toBe(source.item.id);
    expect(next.item.title).not.toBe(source.item.title);
    await p.send('pointerup');
    await p.send('lostpointercapture');
    await p.click(c.one(SourceCard).onClick);
    expect(c.app.one(EvidenceDrawer).item?.title).toBeUndefined();
  });

  it.each(['non-primary pointer', 'open overlay', 'button', 'a'])('ignores a press with %s', async reason => {
    const c = await liveCanvas();
    if (reason === 'open overlay') {
      await c.press('i');
      expect(c.stage().inert).toBe(true);
    }
    const { doc, clear } = selectionHost();
    const active = { tagName: 'INPUT', blur: vi.fn() };
    doc.activeElement = active;
    const p = cardPointer(c, c.one(SourceCard).item, reason);
    p.down.isPrimary = reason !== 'non-primary pointer';
    await p.start(c.one(SourceCard).onPointerDown!);
    await p.send('pointermove', 60);
    await p.send('pointerup', 60);
    expect(p.capture).not.toHaveBeenCalled();
    expect(active.blur).not.toHaveBeenCalled();
    expect(p.down.preventDefault).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(c.app.save).not.toHaveBeenCalled();
    expect(c.app.canvas().board.items[0].x).toBe(0);
  });

  it.each([
    ['source', 'INPUT'], ['ai', 'TEXTAREA'],
  ])('drags from %s text, blurs the active %s and clears selection', async (kind, tagName) => {
    const local = board('alpha');
    local.items[0].description = 'Body';
    local.aiNotes.push({
      id: 'ai', x: 0, y: 320, width: 300, commentary: 'Body',
      breakdown: { sourceKind: 'other', keyTakeaway: 'Idea', tradeoff: 'Cost', whenToUse: 'Now' },
    });
    const c = await liveCanvas([local]);
    const { doc, clear } = selectionHost();
    const active = { tagName, blur: vi.fn(() => { doc.activeElement = null; }) };
    doc.activeElement = active;
    const p = cardPointer(c, kind === 'source' ? local.items[0] : local.aiNotes[0], 'p');
    if (kind === 'source') {
      const source = await mount(SourceCard, () => c.one(SourceCard));
      expect(source.one('p').children).toBe('Body');
      expect(source.one('div', d => d.className === 'sb-outer-caption')).toBeDefined();
      await p.start(source.one('div', d => d.className === 'sb-source-unit').onPointerDown!);
    } else {
      const ai = await mount(AINoteView, () => c.one(AINoteView));
      expect(ai.one('p').children).toBe('Body');
      await p.start(ai.one('aside').onPointerDown!);
    }
    expect(active.blur).toHaveBeenCalledOnce();
    expect(p.down.preventDefault).toHaveBeenCalledOnce();
    expect(p.down.stopPropagation).toHaveBeenCalledOnce();
    expect(p.capture).toHaveBeenCalledWith(7);
    expect(clear).toHaveBeenCalledOnce();
    await p.send('pointermove', -43);
    expect(clear).toHaveBeenCalledTimes(2);
    expect(c.app.save).not.toHaveBeenCalled();
    await p.send('pointerup', -86);
    if (kind === 'source') await p.click(c.one(SourceCard).onClick);
    expect(c.app.save).toHaveBeenCalledOnce();
    const saved = c.app.save.mock.calls[0][0];
    expect((kind === 'source' ? saved.items : saved.aiNotes)[0].x).toBe(-100);
    expect(c.app.canvas().selectedItemId).toBeNull();
  });
});

describe('Sprint 3 pink note', () => {
  it.each([0, 4])('focuses exactly once without saving after %i px of travel', async dx => {
    const p = await pinkCanvas();
    await p.start();
    expect(p.down.preventDefault).toHaveBeenCalledOnce();
    expect(p.clear).toHaveBeenCalledOnce();
    if (dx) await p.send('pointermove', dx);
    p.expectNoTap();
    await p.release(dx);
    await settleTimers();
    expect(p.tap).toHaveBeenCalledOnce();
    expect(p.area.focus).toHaveBeenCalledOnce();
    expect(p.area.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(p.doc.activeElement).toBe(p.area);
    expect(p.move).not.toHaveBeenCalled();
    expect(p.reparent).not.toHaveBeenCalled();
    expect(p.c.app.save).not.toHaveBeenCalled();
  });

  it('previews then commits a free drag without tapping, even after returning inside the threshold', async () => {
    const p = await pinkCanvas();
    await p.start();
    await p.send('pointermove', 43);
    expect(p.move).toHaveBeenCalledWith('note', 450, 0, false, 'alpha');
    expect(p.clear).toHaveBeenCalledTimes(2);
    expect(p.c.app.save).not.toHaveBeenCalled();
    await p.release(2);
    expect(p.move).toHaveBeenLastCalledWith('note', 402, 0, true, 'alpha');
    expect(p.c.app.save).toHaveBeenCalledOnce();
    expect(p.c.app.save.mock.calls[0][0].judgmentNotes[0].x).toBe(402);
    expect(p.reparent).not.toHaveBeenCalled();
    p.expectNoTap();
  });

  it('treats a five-pixel release without pointermove as a drag, never a tap', async () => {
    const p = await pinkCanvas();
    await p.start();
    await p.release(3, 4);
    expect(p.move).toHaveBeenCalledWith('note', 403, 5, true, 'alpha');
    expect(p.c.app.save).toHaveBeenCalledOnce();
    p.expectNoTap();
  });

  it('reparents a dragged note once without a second move commit or tap', async () => {
    const p = await pinkCanvas();
    await p.start();
    await p.send('pointermove', -258);
    await p.release(-258);
    expect(p.move.mock.calls).toEqual([['note', 100, 0, false, 'alpha']]);
    expect(p.reparent).toHaveBeenCalledOnce();
    expect(p.reparent).toHaveBeenCalledWith('post', 'note', expect.objectContaining({
      note: expect.objectContaining({ x: 100, y: 0 }),
    }), 'alpha');
    expect(p.c.app.save).toHaveBeenCalledOnce();
    expect(p.c.app.save.mock.calls[0][0].judgmentNotes[0]).toMatchObject({ sourceItemId: 'post', x: 90, y: 344 });
    p.expectNoTap();
  });

  it('rejects a cyclic drop without saving the original coordinates as a new edit', async () => {
    const local = board('alpha');
    local.connections = [{ id: 'edge', fromId: 'note', toId: 'post' }];
    expect(validateBoardDocument(local)).toBe(true);
    const p = await pinkCanvas(local);
    await p.start();
    await p.send('pointermove', -258);
    await p.release(-258);
    p.expectNoTap();
    expect(p.reparent).toHaveBeenCalledOnce();
    expect(p.c.app.canvas().board).toEqual(local);
    expect(p.c.app.save.mock.calls.map(([b]) => b.id)).toEqual([]);
  });

  async function interrupt(p: Awaited<ReturnType<typeof pinkCanvas>>, reason: string) {
    if (reason === 'board switch') await p.c.switchTo(1);
    else if (reason === 'overlay') await p.c.press('i');
    else await p.send(reason);
    await p.send('pointerup');
    await settleTimers();
    p.expectNoTap();
    expect(p.reparent).not.toHaveBeenCalled();
  }

  const interruptions = ['pointercancel', 'lostpointercapture', 'board switch', 'overlay'];
  it.each(interruptions)('disarms a pending tap on %s even if a late pointerup arrives', async reason => {
    const p = await pinkCanvas();
    await p.start();
    expect(p.capture).toHaveBeenCalledOnce();
    await interrupt(p, reason);
    expect(p.move).not.toHaveBeenCalled();
    expect(p.c.app.save).not.toHaveBeenCalled();
  });

  it.each(interruptions)('discards a moved preview on %s without writing an unchanged board', async reason => {
    const p = await pinkCanvas();
    await p.start();
    await p.send('pointermove', 86);
    expect(p.c.app.canvas().board.judgmentNotes[0].x).toBe(500);
    expect(p.c.app.save).not.toHaveBeenCalled();
    await interrupt(p, reason);
    if (reason === 'board switch') await p.c.switchTo(0);
    expect(p.c.app.canvas().board.judgmentNotes[0].x).toBe(400);
    expect(p.c.app.save.mock.calls.map(([b]) => [b.id, b.judgmentNotes[0].x])).toEqual([]);
  });

  it('keeps native text selection while editing and consumes Escape without losing the edit', async () => {
    const p = await pinkCanvas();
    await p.start();
    await p.release();
    const event = { stopPropagation: vi.fn(), preventDefault: vi.fn(), target: p.area, currentTarget: p.area };
    await act(async () => p.field().onPointerDown!(event as unknown as React.PointerEvent<HTMLTextAreaElement>));
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(event.preventDefault).not.toHaveBeenCalled();
    await act(async () => p.field().onChange!({ target: { value: 'revised' } } as React.ChangeEvent<HTMLTextAreaElement>));
    await p.c.refresh();
    const globalKey = vi.fn();
    window.addEventListener('keydown', globalKey);
    expect(await fieldKey(p.field().onKeyDown, p.area, 'Escape')).toEqual({ prevented: true, stopped: true });
    expect(globalKey).not.toHaveBeenCalled();
    expect(p.area.blur).toHaveBeenCalledOnce();
    expect(p.doc.activeElement).toBeNull();
    await settleTimers();
    expect(p.c.app.save).toHaveBeenCalledOnce();
    expect(p.c.app.save.mock.calls[0][0].judgmentNotes[0].text).toBe('revised');
  });

  it('does not dismiss Inbox when Escape is delivered to the focused note as the overlay opens', async () => {
    const p = await pinkCanvas();
    await p.start();
    await p.release();
    await act(async () => p.c.app.canvas().onToggleInbox());
    await p.c.refresh();
    expect(p.c.app.one(InboxPanel).open).toBe(true);
    await fieldKey(p.field().onKeyDown, p.area, 'Escape');
    expect(p.area.blur).toHaveBeenCalledOnce();
    expect(p.c.app.one(InboxPanel).open).toBe(true);
  });

  it.each([
    [true, 229], [false, 229], [false, 27],
  ] as const)('leaves Escape to the composing IME (isComposing=%s, keyCode=%i)', async (composing, code) => {
    const p = await pinkCanvas();
    await p.start();
    await p.release();
    await composition(p.field().onCompositionStart, p.area);
    const key = await fieldKey(p.field().onKeyDown, p.area, 'Escape', composing, code);
    expect(p.area.blur).not.toHaveBeenCalled();
    expect(p.doc.activeElement).toBe(p.area);
    expect(key.prevented).toBe(false);
    expect(p.c.app.save).not.toHaveBeenCalled();
    await composition(p.field().onCompositionEnd, p.area);
    await fieldKey(p.field().onKeyDown, p.area, 'Escape');
    expect(p.area.blur).toHaveBeenCalledOnce();
  });
});

describe('Sprint 3 opening frame and explicit fit', () => {
  const fit = () => keyDown('0', { metaKey: true });

  it('opens a compact board at 86% and keeps an early explicit 92% fit past the opening timer', async () => {
    const c = await liveCanvas([board('alpha'), distantBoard()]);
    expect(c.camera().scale).toBeCloseTo(0.86);
    expect(c.zoom.textContent).toBe('86%');
    await c.switchTo(1);
    await advance(8);
    expect(c.camera().scale).toBeCloseTo(0.86);
    expect((await fit()).defaultPrevented).toBe(true);
    const explicit = c.camera();
    expect(explicit.scale).toBeCloseTo(0.92);
    expect(explicit.x + 4500 * explicit.scale).toBeCloseTo(640);
    await settleTimers();
    expect(c.camera()).toEqual(explicit);
    expect(c.zoom.textContent).toBe('92%');
  });

  it('opens a tall board at reading width, then fits its measured bottom on Cmd+0 and the zoom pill', async () => {
    const local = board('alpha');
    Object.assign(local.items[0], { x: -200, y: -100 });
    Object.assign(local.judgmentNotes[0], { x: 200, y: 1000 });
    const c = await liveCanvas([local]);
    const opening = c.camera();
    expect(opening.scale).toBeCloseTo(0.78);
    expect(opening.y - 100 * opening.scale).toBeCloseTo(80);
    expect(opening.y + 1140 * opening.scale).toBeGreaterThan(800);
    await fit();
    const full = c.camera();
    expect(full.scale).toBeCloseTo(624 / 1240);
    expect(full.y + 1140 * full.scale).toBeCloseTo(704);
    expect(full.x + 100 * full.scale).toBeCloseTo(640);
    await c.press('+');
    await click(c.one('button', b => b.className === 'sb-zoom-val'));
    expect(c.camera()).toEqual(full);
  });

  it('limits editorial width by the ink bounds and includes both axes on explicit fit', async () => {
    const local = board('alpha');
    local.strokes = [{ id: 'ink', points: [[-200, -100], [1376, 1476]] }];
    expect(validateBoardDocument(local)).toBe(true);
    const c = await liveCanvas([local]);
    const opening = c.camera();
    // The two ink endpoints, with 12 units of clearance, span 1600 × 1600.
    expect(opening.x - 212 * opening.scale).toBeCloseTo(72);
    expect(opening.x + 1388 * opening.scale).toBeCloseTo(1208);
    expect(opening.y - 112 * opening.scale).toBeCloseTo(80);
    await fit();
    const full = c.camera();
    expect(full.scale).toBeCloseTo(624 / 1600);
    expect(full.y - 112 * full.scale).toBeCloseTo(80);
    expect(full.y + 1488 * full.scale).toBeCloseTo(704);
  });

  it('fits a new board on the first Cmd+0 before its first measurement frame', async () => {
    const c = await liveCanvas([board('alpha'), board('beta')]);
    await c.switchTo(1);
    // The reused post ID now has a taller layout. The browser has offsetHeight
    // immediately, before the next RAF/ResizeObserver updates React state.
    const wrappers = c.target.querySelectorAll();
    wrappers.find(el => el.dataset.nodeWrapper === 'post')!.offsetHeight = 1200;
    vi.spyOn(c.target, 'querySelectorAll').mockReturnValue(wrappers);
    await fit();
    await advance(8);
    await settleTimers();
    const first = c.camera();
    await fit();
    const second = c.camera();
    expect(second.y + 1200 * second.scale).toBeCloseTo(704);
    expect(first.y + 1200 * first.scale).toBeLessThanOrEqual(c.target.clientHeight);
    expect(first).toEqual(second);
  });

  it('gives an untouched board the same opening frame when an image loads after 70 ms', async () => {
    const c = await liveCanvas([board('alpha'), board('beta')]);
    const wrappers = c.target.querySelectorAll();
    const post = wrappers.find(el => el.dataset.nodeWrapper === 'post')!;
    const layout = vi.spyOn(c.target, 'querySelectorAll').mockReturnValue(wrappers);
    await c.switchTo(1);
    await advance(8);
    await advance(70);
    layout.mockClear();
    post.offsetHeight = 1200;
    await advance(250);
    expect(layout).toHaveBeenCalled();
    const late = c.camera();
    await c.switchTo(0);
    await c.switchTo(1);
    await advance(8);
    await advance(70);
    expect(c.camera().scale).toBeCloseTo(0.78);
    expect(late).toEqual(c.camera());
  });

  it('does not reframe a live drag preview when the 70 ms opening timer fires', async () => {
    const c = await liveCanvas([board('alpha'), board('beta')]);
    await c.switchTo(1);
    await advance(8);
    const note = c.one(JudgmentNoteView);
    const p = cardPointer(c, note.note);
    await p.start(note.onPointerDown!);
    await p.send('pointermove', 86);
    const preview = c.app.canvas().board.judgmentNotes[0].x;
    expect(preview).toBe(500);
    await advance(70);
    await p.send('pointerup', 86);
    expect(c.app.save.mock.calls[0][0].judgmentNotes[0].x).toBe(preview);
  });

  it('does not chase the dragged source after stepping from Cmd+0 to F', async () => {
    const c = await liveCanvas();
    await fit();
    await c.press('f');
    const card = c.one(SourceCard);
    expect(c.camera().x + card.item.width * c.camera().scale / 2).toBeCloseTo(640);
    const p = cardPointer(c, card.item, 'h3');
    await p.start(card.onPointerDown!);
    await p.send('pointermove', -92);
    const preview = c.app.canvas().board.items[0].x;
    expect(preview).toBe(-100);
    await p.send('pointerup', -92);
    expect(c.app.save.mock.calls[0][0].items[0].x).toBe(preview);
  });

  it('fits a card in a short desktop window when the required zoom exceeds the manual minimum', async () => {
    const c = await liveCanvas();
    await c.resize(1280, 280);
    await fit();
    const { y, scale } = c.camera();
    // Even retaining both margins, 104/260 > 0.35.
    expect(y + 260 * scale).toBeLessThanOrEqual(c.target.clientHeight);
  });

  it('shows both ends of a board wider than the manual zoom range on explicit fit', async () => {
    const local = board('alpha');
    local.judgmentNotes[0].x = 3800;
    expect(validateBoardDocument(local)).toBe(true);
    const c = await liveCanvas([local]);
    await fit();
    const { x, scale } = c.camera();
    const left = x;
    const right = x + 4000 * scale;
    expect({ left: left >= 0, right: right <= c.target.clientWidth }).toEqual({ left: true, right: true });
  });
});

// The hook probes above don't perform browser hit-testing. Check the actual
// selector groups that route text presses to those handlers separately.
async function appDeclarations() {
  const css = await readFile(new URL('../src/styles/app.css', import.meta.url), 'utf8');
  const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  return (...selectors: string[]) => rules
    .filter(([, group]) => group.trim().split(/\s*,\s*/).some(selector => selectors.includes(selector)))
    .map(([, , body]) => body).join('\n');
}

describe('Sprint 3 stylesheet and rendered controls', () => {
  it('disables selection on source and AI descendants, including the external source caption', async () => {
    const css = await appDeclarations();
    const c = await liveCanvas();
    expect(c.stage()).toMatchObject({ 'data-editable': 'true' });
    expect(c.stage().className).toContain('tool-select');
    for (const card of ['.sb-source-unit', '.sb-ai-note']) {
      const root = ".sb-canvas-stage.tool-select[data-editable='true'] " + card;
      expect(css(root)).toMatch(/touch-action:\s*none/);
      for (const selector of [root, root + ' *']) {
        expect(css(selector)).toMatch(/\suser-select:\s*none/);
        expect(css(selector)).toMatch(/-webkit-user-select:\s*none/);
      }
    }
  });

  it('passes unfocused note presses through to the aside and restores text selection on focus', async () => {
    const css = await appDeclarations();
    const p = await pinkCanvas();
    const field = ".sb-canvas-stage.tool-select[data-editable='true'] ." + p.field().className;
    const idle = css(field + ':not(:focus)');
    const editing = css(field + ':focus');
    expect(idle).toMatch(/pointer-events:\s*none/);
    expect(idle).toMatch(/\suser-select:\s*none/);
    expect(editing).toMatch(/pointer-events:\s*auto/);
    expect(editing).toMatch(/\suser-select:\s*text/);
  });

  it('contains an 80-character unbroken public title before the board tabs', async () => {
    const title = 'W'.repeat(80);
    const t = await titleEditor(title, 'public');
    const slot = t.app.one('span', s => s.className === 'sb-title-text');
    expect(renderToStaticMarkup(createElement('span', slot))).toContain(title);
    const css = await appDeclarations();
    const rules = css('.sb-hose-proj-head .sb-title-text') + '\n' + css('.sb-title-text');
    expect(rules).toMatch(/overflow(?:-x)?:\s*(?:hidden|clip|auto|scroll)|overflow-wrap:\s*anywhere/);
  });
});

type FanView = Awaited<ReturnType<typeof sheet>>['drawer'];

function cardAt(drawer: FanView, position: number) {
  return drawer.one('section', card => 'data-pos' in card && Number(card['data-pos']) === position);
}

function expectFront(drawer: FanView, id: DeckCardId) {
  expect(cardAt(drawer, 0)).toMatchObject({ 'data-deck-card': id });
}

function quickClipLead(drawer: FanView) {
  const snipBtn = drawer.all('button').find(b => b.className === 'sb-snip-btn')!;
  return click(snipBtn);
}

describe('03 Index Fan navigation', () => {
  it('handles all five shortcuts once per keydown, only while open, including after reopening', async () => {
    const local = board('alpha');
    let open = false;
    const drawer = await mount(EvidenceDrawer, () => ({
      board: local, item: open ? local.items[0] : null, editable: true, onClose: () => { open = false; },
    }), true);
    expect((await keyDown(']')).defaultPrevented).toBe(false);
    open = true;
    await drawer.refresh();
    expectFront(drawer, 'source');
    for (const [key, front] of [
      ['2', 'ai'], ['3', 'cuts'], [']', 'source'], ['[', 'cuts'], ['1', 'source'], [']', 'ai'],
    ] as const) {
      expect((await keyDown(key)).defaultPrevented, key).toBe(true);
      expectFront(drawer, front);
    }
    await click(drawer.one('button', b => b['aria-label'] === 'Close detail deck'));
    await drawer.refresh();
    expect(drawer.all('aside')).toHaveLength(0);
    for (const key of '123[]') expect((await keyDown(key)).defaultPrevented, key).toBe(false);
    open = true;
    await drawer.refresh();
    expectFront(drawer, 'source');
    await keyDown(']');
    expectFront(drawer, 'ai');
    await drawer.detach();
    expect((await keyDown('2')).defaultPrevented).toBe(false);
  });

  it('leaves digits and brackets to both filing fields, IME events and Ctrl, Alt or Meta chords', async () => {
    const { drawer } = await sheet();
    await keyDown('3');
    expectFront(drawer, 'cuts');
    for (const key of '123[]') {
      const tags = await fieldKey(drawer.one('input').onKeyDown, { tagName: 'INPUT' }, key, false, 0);
      const notes = await fieldKey(drawer.one('textarea').onKeyDown, { tagName: 'TEXTAREA' }, key, false, 0);
      expect([tags.prevented, notes.prevented], key).toEqual([false, false]);
      for (const init of [
        { isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { altKey: true }, { metaKey: true },
      ]) {
        expect((await keyDown(key, init)).defaultPrevented, key + JSON.stringify(init)).toBe(false);
      }
      expectFront(drawer, 'cuts');
    }
  });

  it('ignores Shift even on layouts where the shifted key still produces a digit', async () => {
    const { drawer } = await sheet();
    const event = await keyDown('2', { code: 'Digit2', shiftKey: true });
    expect({ prevented: event.defaultPrevented, front: cardAt(drawer, 0) })
      .toMatchObject({ prevented: false, front: { 'data-deck-card': 'source' } });
  });

  it.each([
    [1, ['ai', 'cuts', 'source']],
    [2, ['cuts', 'ai', 'source']],
  ] as const)('promotes the card at position %i and leaves front clicks alone', async (pos, order) => {
    const { drawer } = await sheet();
    const press = (position: number) => act(async () => {
      const card = cardAt(drawer, position);
      if (!card.inert && !card.hidden) card.onClick?.({ stopPropagation() {} } as React.MouseEvent<HTMLElement>);
    });
    for (const id of order) {
      expect(cardAt(drawer, pos)).toMatchObject({ 'data-deck-card': id });
      await press(pos);
      expectFront(drawer, id);
      await press(0);
      expectFront(drawer, id);
    }
  });

  it.each(['item', 'board'])('resets to Source and clears session cuts when only the %s ID changes', async kind => {
    const alpha = board('alpha');
    const beta = board('beta');
    alpha.items[0].description = 'First';
    alpha.items.push({ ...alpha.items[0], id: 'other', description: 'Second' });
    beta.items[0].description = 'Same item ID on another board';
    let current = alpha;
    let item = alpha.items[0];
    const drawer = await mount(EvidenceDrawer, () => ({ board: current, item, editable: false, onClose: vi.fn() }));
    await quickClipLead(drawer);
    await keyDown('3');
    await drawer.refresh();
    expectFront(drawer, 'cuts');
    expect(drawer.all('article')).toHaveLength(1);
    if (kind === 'board') current = beta;
    item = current.items[kind === 'item' ? 1 : 0];
    await drawer.refresh();
    expectFront(drawer, 'source');
    expect(drawer.one('p').children).toBe(item.description);
    expect(drawer.all('article')).toHaveLength(0);
    expect(drawer.all('span').map(s => s.children)).not.toContain('SNIP!');
  });
});

// Keep ancestor boundaries when inspecting the React tree. The back card body's
// pointer-events rule doesn't affect Tab, and doesn't cover its sibling header.
function cardControls(card: ComponentProps<'section'>) {
  type Props = ComponentProps<'a'> & { disabled?: boolean };
  const controls: ReactElement<Props>[] = [];
  function visit(node: ReactNode) {
    Children.forEach(node, child => {
      if (!isValidElement<Props>(child)) return;
      const { hidden, inert, disabled, href, style, children } = child.props;
      if (hidden || inert || disabled || style?.display === 'none' || style?.visibility === 'hidden') return;
      if (child.type === 'button' || child.type === 'input' || child.type === 'textarea' ||
          (child.type === 'a' && href)) controls.push(child);
      visit(children);
    });
  }
  visit(createElement('section', card));
  return controls;
}

describe('03 Index Fan back-card controls', () => {
  const url = 'https://example.org/post';

  it('excludes the Source links and clips and the Cuts filing and delete controls from Tab behind AI', async () => {
    const { drawer, snip } = await sheet({ url, thumbnailAsset: 'plate.png', description: 'Lead' });
    await snip();
    await drawer.refresh();
    const tabStops = (pos: number) => cardControls(cardAt(drawer, pos))
      .filter(c => (c.props.tabIndex ?? 0) >= 0).flatMap(c => c.props.className?.split(/\s+/) ?? []);
    expect(tabStops(0)).toEqual(expect.arrayContaining(['sb-tear-orig-link', 'sb-tear-plate', 'sb-snip-btn']));
    await keyDown('3');
    expect(tabStops(0)).toEqual(expect.arrayContaining(['sb-field-input', 'sb-field-textarea', 'sb-cutout-rm']));
    await keyDown('2');
    expectFront(drawer, 'ai');
    expect({ cuts: tabStops(1), source: tabStops(2) }).toEqual({ cuts: [], source: [] });
  });

  it('promotes Source without navigating if a click reaches ORIGINAL in the back header', async () => {
    const { drawer } = await sheet({
      url, sourceKind: 'github',
      githubData: { owner: 'example-team', repo: 'collaborative-projects', stars: 2, description: 'Lead' },
    });
    expect(drawer.one('a')).toMatchObject({ href: url, target: '_blank' });
    await keyDown('2');
    const source = cardAt(drawer, 2);
    expect(source).toMatchObject({ 'data-deck-card': 'source' });
    const link = cardControls(source).find(c => c.props.href === url);
    const css = await appDeclarations();
    const blocked = ['.sb-fan-tabbar', '.sb-fan-tab-left', '.sb-tear-orig-link'].some(selector =>
      /pointer-events:\s*none/.test(css(selector) + css(".sb-fan-card[data-pos='2'] " + selector)));
    const hitLink = link && !blocked && link.props.style?.pointerEvents !== 'none';
    const event = new Event('click', { bubbles: true, cancelable: true });
    const press = event as unknown as React.MouseEvent<HTMLAnchorElement>;
    await act(async () => {
      source.onClickCapture?.(press);
      if (hitLink && !event.cancelBubble) link.props.onClick?.(press);
      if (!event.cancelBubble) source.onClick?.(press);
    });
    expect({ navigates: Boolean(hitLink && !event.defaultPrevented), front: cardAt(drawer, 0) })
      .toMatchObject({ navigates: false, front: { 'data-deck-card': 'source' } });
  });
});

describe('03 Index Fan clipping and filing', () => {
  it('keeps the shared field styles from boxing in the two paper inputs', async () => {
    const { drawer } = await sheet();
    await keyDown('3');
    const css = await appDeclarations();
    // Check the class rules in source order, then the more specific filing rules.
    // The optional bottom rule under Tags is independent of the full border.
    const fields = [drawer.one('input'), drawer.one('textarea')];
    const styles = fields.map(field => {
      const selectors = field.className!.split(/\s+/).map(name => '.' + name);
      const declarations = css(...selectors) + css(
        selectors.join(''), ...selectors.map(name => '.sb-paper-filing ' + name),
      );
      const values = Object.fromEntries([...declarations.matchAll(/\b(border|background):\s*([^;]+);/g)]
        .map(([, name, value]) => [name, value.trim()]));
      return { field: field['aria-label'], ...values };
    });
    const paper = { background: 'transparent', border: expect.stringMatching(/^(none|0)$/) };
    expect(styles).toEqual([{ field: 'Tags', ...paper }, { field: 'Margin thoughts', ...paper }]);
  });

  it('keeps filing on the Cuts paper without numbered kickers or a nested pin card', async () => {
    const { app, drawer, html } = await sheet({ tags: ['first'], notes: 'Earlier thought' });
    await keyDown('3');
    expectFront(drawer, 'cuts');
    expect(html()).not.toMatch(/CARD\s*0[123]\s*\/\s*03|CLIPPED QUOTES &amp; FILING|FILING · TAGS &amp; NOTES/i);
    const cuts = renderToStaticMarkup(createElement('section', cardAt(drawer, 0)));
    expect(cuts).not.toContain('sb-pin-card');
    expect(cuts).toContain('sb-paper-filing');
    const tags = drawer.one('input', i => i['aria-label'] === 'Tags');
    const notes = drawer.one('textarea', t => t['aria-label'] === 'Margin thoughts');
    expect(tags.className?.split(' ')).toEqual(expect.arrayContaining(['sb-field-input', 'sb-paper-line-input']));
    expect(notes.className?.split(' ')).toEqual(expect.arrayContaining(['sb-field-textarea', 'sb-paper-note-input']));
    expect(tags.value).toBe('first');
    expect(notes.value).toBe('Earlier thought');
    await change(tags, 'updated, second');
    const target = { tagName: 'INPUT', value: 'updated, second' };
    await fieldKey(drawer.one('input').onKeyDown, target, 'Enter');
    const edit = { target: { value: 'Revised thought' } } as React.ChangeEvent<HTMLTextAreaElement>;
    await act(async () => drawer.one('textarea').onChange!(edit));
    await settleTimers();
    const expected = { id: 'post', tags: ['updated', 'second'], notes: 'Revised thought' };
    expect(app.canvas().board.items[0]).toMatchObject(expected);
    expect(app.save.mock.calls.at(-1)?.[0].items[0]).toMatchObject(expected);
  });

  it('clips paragraph zero verbatim and displays it on Cuts', async () => {
    const lead = '    first()  \r\n\tsecond()  ';
    const { app, drawer } = await sheet({ description: lead + '\r\n \t\r\nDo not clip' });
    await quickClipLead(drawer);
    await keyDown('3');
    await drawer.refresh();
    expectFront(drawer, 'cuts');
    const clips = app.canvas().board.judgmentNotes.filter(n => n.sourceItemId === 'post');
    expect(clips.map(n => n.text)).toEqual([`[PRINCIPLE] “${lead}”`]);
    expect(drawer.one('p', p => p.className === 'sb-cutout-text').children).toBe(`“${lead}”`);
  });

  it('keeps Source in front across consecutive paragraph clips and moves the 650 ms flash', async () => {
    const { app, drawer, snip } = await sheet({ description: '  First\n\nSecond  ' });
    const flashing = () => drawer.all('div').filter(d => d.className === 'sb-clip-para')
      .flatMap((p, i) => renderToStaticMarkup(createElement('div', p)).includes('SNIP!') ? [i] : []);
    await snip(1);
    await drawer.refresh();
    expectFront(drawer, 'source');
    expect(flashing()).toEqual([1]);
    await advance(400);
    await snip(0);
    await drawer.refresh();
    expectFront(drawer, 'source');
    expect(app.canvas().board.judgmentNotes.filter(n => n.sourceItemId === 'post').map(n => n.text))
      .toEqual(['[PRINCIPLE] “Second  ”', '[PRINCIPLE] “  First”']);
    await advance(649);
    expect(flashing()).toEqual([0]);
    await advance(1);
    expect(flashing()).toEqual([]);
  });

  it('restarts the one-shot SNIP animation on a second clip of the same paragraph', async () => {
    const { drawer, snip } = await sheet({ description: 'Repeat me' }, 'public');
    const css = await appDeclarations();
    // React reuses a node at the same keyed path. Extending the removal
    // timer alone cannot restart the same CSS animation on that node.
    function flash(node: ReactNode): string | undefined {
      for (const child of Children.toArray(node)) {
        if (!isValidElement<ComponentProps<'span'>>(child)) continue;
        const { children, className, style } = child.props;
        const position = String(child.type) + child.key;
        if (children === 'SNIP!') {
          const animation = style?.animation ?? css('.' + className).match(/animation:\s*([^;]+)/)?.[1];
          return `${position}.${className} ${animation}`;
        }
        const nested = flash(children);
        if (nested) return position + ' > ' + nested;
      }
    }
    const sourceFlash = () => flash(drawer.one('aside').children);
    await snip();
    const first = sourceFlash();
    expect(first).toBeDefined();
    await advance(400);
    await snip();
    expect(drawer.all('article')).toHaveLength(2);
    const second = sourceFlash();
    expect(second).toBeDefined();
    await advance(250);
    expect(sourceFlash()).toBeDefined();
    expect(second, 'The second clip reused the running animation').not.toBe(first);
  });

  it('keeps public quick clips removable only in this session and protects the saved cut', async () => {
    const local = board('public');
    const item = { ...local.items[0], description: 'Lead\n\nMore', tags: ['type'], notes: 'Filed' };
    local.items = [item];
    local.judgmentNotes[0].sourceItemId = item.id;
    const write = vi.fn();
    const drawer = await mount(EvidenceDrawer, () => ({
      board: local, item, editable: false, onClose: vi.fn(), onClipQuote: write, onDeleteNote: write,
      onUpdateNotes: write, onUpdateTags: write, onSetVerdict: write, onAddLinkedJudgment: write, onDeleteItem: write,
    }));
    await quickClipLead(drawer);
    await keyDown('3');
    await drawer.refresh();
    expectFront(drawer, 'cuts');
    expect(drawer.all('input')).toHaveLength(0);
    expect(drawer.all('textarea')).toHaveLength(0);
    expect(drawer.all('button').filter(b => b.className?.includes('sb-verdict-btn') ||
      b.children === '+ Margin Note' || b.children === 'Remove from Board')).toHaveLength(0);
    const html = () => renderToStaticMarkup(createElement('section', cardAt(drawer, 0)));
    expect(html()).toContain('#type');
    expect(html()).toContain('Filed');
    expect(html()).toContain('“Lead”');
    expect(drawer.all('article')).toHaveLength(2);
    await click(drawer.one('button', b => b.className === 'sb-cutout-rm'));
    expect(drawer.all('article')).toHaveLength(1);
    expect(html()).toContain('original');
    expect(html()).not.toContain('“Lead”');
    expect(write).not.toHaveBeenCalled();
  });

  it('commits a changed tag draft only once across Enter, blur and a return to Cuts', async () => {
    const local = board('alpha');
    const onUpdateTags = vi.fn();
    const drawer = await mount(EvidenceDrawer, () => ({
      board: local, item: local.items[0], editable: true, onClose: vi.fn(), onUpdateTags,
    }));
    await keyDown('3');
    await change(drawer.one('input'), 'UI,  設計, ');
    const field = drawer.one('input');
    const target = { tagName: 'INPUT', value: field.value };
    await fieldKey(field.onKeyDown, target, 'Enter');
    await act(async () => field.onBlur!({ target } as React.FocusEvent<HTMLInputElement>));
    await keyDown('1');
    await keyDown('3');
    expect(onUpdateTags.mock.calls).toEqual([[['UI', '設計']]]);
  });

  it('clears a dirty draft when the next board has the same item ID and tags', async () => {
    const first = board('alpha');
    const second = board('beta');
    for (const doc of [first, second]) doc.items[0].tags = ['Paris, France'];
    let current = first;
    const onUpdateTags = vi.fn();
    const drawer = await mount(EvidenceDrawer, () => ({
      board: current, item: current.items[0], editable: true, onClose: vi.fn(), onUpdateTags,
    }));
    await keyDown('3');
    await change(drawer.one('input'), 'draft on alpha');
    current = second;
    await drawer.refresh();
    await keyDown('3');
    const field = drawer.one('input');
    expect(field.value).toBe('Paris, France');
    await act(async () => field.onBlur!({ target: { value: field.value } } as React.FocusEvent<HTMLInputElement>));
    expect(onUpdateTags).not.toHaveBeenCalled();
  });

  it('preserves an untouched comma-containing tag on Enter', async () => {
    const tags = ['Paris, France', 'layout'];
    const { app, drawer } = await sheet({ tags });
    await keyDown('3');
    const field = drawer.one('input');
    await fieldKey(field.onKeyDown, { tagName: 'INPUT', value: field.value }, 'Enter');
    await settleTimers();
    expect(app.canvas().board.items[0].tags).toEqual(tags);
    expect(app.save).not.toHaveBeenCalled();
  });

  it('does not consume Enter or commit partial tags on IME keyCode 229 with isComposing false', async () => {
    const { app, drawer } = await sheet();
    await keyDown('3');
    await change(drawer.one('input'), 'UI, 設');
    const field = drawer.one('input');
    const enter = await fieldKey(field.onKeyDown, { tagName: 'INPUT', value: field.value }, 'Enter', false, 229);
    expect({ prevented: enter.prevented, tags: app.canvas().board.items[0].tags })
      .toEqual({ prevented: false, tags: [] });
  });
});

function sketchBoard(slug = 'alpha') {
  const strokes: RedlineStroke[] = [
    { id: 'stroke-1', kind: 'rect', seed: 17, color: '#26246e', width: 2.4, points: [[80, 60], [200, 180]] },
    { id: 'stroke-2', kind: 'ellipse', seed: 31, color: '#c85a32', width: 3, points: [[280, 60], [400, 180]] },
  ];
  return { ...board(slug), strokes };
}

async function sketchCanvas(boards: BoardDocument[] = [sketchBoard()]) {
  const c = await liveCanvas(boards);
  // The trail uses window RAF. The camera uses the same clock via globalThis.
  Object.assign(window, { requestAnimationFrame, cancelAnimationFrame });
  async function at(name: StageEvent, x: number, y: number, init: PointerEventInit = {}) {
    const cam = c.camera();
    const pressed = name === 'onPointerDown' || name === 'onPointerMove';
    const event = Object.assign(c.point(cam.x + x * cam.scale, init.pointerId, pressed ? 1 : 0), {
      clientY: cam.y + y * cam.scale, isPrimary: true, ...init,
    });
    await act(async () => c.stage()[name]!(event));
    if (name === 'onPointerUp') await c.refresh();
  }
  const ghosts = () => c.all('path').flatMap(p =>
    p.className === 'is-pending-erase' && 'data-stroke-id' in p ? [p['data-stroke-id']] : []);
  const previews = () => c.all('path').filter(p => p.className === 'is-live-shape');
  const trail = () => c.all('svg').filter(s => s.className === 'sb-eraser-trail-svg');
  const undo = () => c.one('button', b => b['aria-label'] === 'Undo sketch');
  return { ...c, at, ghosts, previews, trail, undo };
}

describe('Neon sketch tools', () => {
  it.each([
    ['o', 'ellipse', 'Blueprint Navy', '#26246e', [200, 200]],
    ['r', 'rect', 'Terracotta', '#c85a32', [200, 200]],
    ['l', 'arrow', 'Charcoal Ink', '#252323', [196, 147]],
  ] as const)('%s keeps the chosen ink and Shift-constrained %s preview on commit', async (key, kind, ink, hex, end) => {
    const c = await sketchCanvas([board('alpha')]);
    const swatch = (name: string) => c.one('button', b => b['aria-label'] === name + ' ink');
    expect(swatch('Crimson Red')['aria-pressed']).toBe(true);
    await c.press(key);
    await click(swatch(ink));
    expect(swatch(ink)['aria-pressed']).toBe(true);
    expect(swatch('Crimson Red')['aria-pressed']).toBe(false);
    await c.at('onPointerDown', 80, 80);
    await c.at('onPointerMove', 200, 140, { shiftKey: true });
    const preview = c.one('path', p => p.className === 'is-live-shape');
    expect(preview.stroke).toBe(hex);
    expect(c.app.save).not.toHaveBeenCalled();
    await c.at('onPointerUp', 200, 140, { shiftKey: true });
    expect(c.previews()).toHaveLength(0);
    expect(c.app.save).toHaveBeenCalledOnce();
    const saved = c.app.save.mock.calls[0][0];
    expect(validateBoardDocument(saved)).toBe(true);
    expect(saved.strokes).toMatchObject([{ kind, seed: expect.any(Number), color: hex, points: [[80, 80], end] }]);
    expect(c.one('path', p => 'data-stroke-id' in p)).toMatchObject({
      'data-stroke-kind': kind, d: preview.d, stroke: hex,
    });
  });

  it('uses the final unsnapped release after letting go of Shift without another move', async () => {
    const c = await sketchCanvas([board('alpha')]);
    await click(c.one('button', b => b['aria-label'] === 'Sketch box'));
    await c.refresh();
    await c.at('onPointerDown', 250, 170);
    await c.at('onPointerMove', 150, 130, { shiftKey: true });
    await c.at('onPointerUp', 120, 130);
    expect(c.app.canvas().board.strokes).toMatchObject([{ kind: 'rect', points: [[250, 170], [120, 130]] }]);
  });

  it.each(['o', 'r', 'l'])('discards the %s preview on Escape even if the pointer is released later', async key => {
    const c = await sketchCanvas();
    await c.press(key);
    await c.at('onPointerDown', 20, 40);
    await c.at('onPointerMove', 200, 100);
    expect(c.previews()).toHaveLength(1);
    await c.press('Escape');
    expect(c.previews()).toHaveLength(0);
    await c.at('onPointerUp', 220, 110);
    expect(c.app.canvas().board.strokes).toEqual(sketchBoard().strokes);
    expect(c.app.save).not.toHaveBeenCalled();
  });

  it.each(['o', 'r', 'l', 'e'])('abandons the %s drag across boards with identical IDs and geometry', async key => {
    const c = await sketchCanvas([sketchBoard(), sketchBoard('beta')]);
    await c.press(key);
    await c.at('onPointerDown', 80, 120);
    await c.at('onPointerMove', 140, 150);
    expect(key === 'e' ? c.ghosts() : c.previews()).toHaveLength(1);
    await c.switchTo(1);
    expect(c.app.canvas().board.id).toBe('beta');
    expect([...c.ghosts(), ...c.previews(), ...c.trail()]).toHaveLength(0);
    await c.at('onPointerUp', 200, 180);
    expect(c.app.canvas().board.strokes).toEqual(sketchBoard().strokes);
    await c.switchTo(0);
    expect(c.app.canvas().board.strokes).toEqual(sketchBoard().strokes);
    expect(c.app.save).not.toHaveBeenCalled();
  });

  it.each(['o', 'r', 'l', 'e'])('lets %s take a card press without dragging the card or opening evidence', async key => {
    const c = await sketchCanvas();
    await c.press(key);
    const source = c.one(SourceCard);
    const p = cardPointer(c, source.item, 'h3');
    await p.start(source.onPointerDown!);
    expect(p.capture).not.toHaveBeenCalled();
    expect(p.down.stopPropagation).not.toHaveBeenCalled();
    // Bubble the press to the stage, then exercise both window drag listeners and the trailing click.
    const down = { ...p.down, currentTarget: c.target } as unknown as React.PointerEvent<HTMLDivElement>;
    await act(async () => c.stage().onPointerDown!(down));
    expect(c.target.setPointerCapture).toHaveBeenCalledWith(p.down.pointerId);
    await p.send('pointermove', 2);
    await c.at('onPointerUp', 50, 40, { pointerId: p.down.pointerId });
    await p.send('pointerup');
    await p.click(c.one(SourceCard).onClick);
    expect(c.app.one(EvidenceDrawer).item).toBeNull();
    expect(c.app.canvas().board.items).toEqual([source.item]);
    expect(c.app.save).not.toHaveBeenCalled();
  });
});

describe('Neon eraser', () => {
  it('ghosts every crossed outline, then Alt restores only the retraced one before commit', async () => {
    const c = await sketchCanvas();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
    await c.press('e');
    await c.at('onPointerDown', 40, 120);
    await c.at('onPointerMove', 440, 120);
    expect(c.ghosts()).toEqual(['stroke-1', 'stroke-2']);
    expect(c.trail()).toHaveLength(1);
    await c.at('onPointerMove', 340, 120, { altKey: true });
    expect(c.ghosts()).toEqual(['stroke-1']);
    expect(c.app.canvas().board.strokes).toEqual(sketchBoard().strokes);
    expect(c.app.save).not.toHaveBeenCalled();
    await c.at('onPointerUp', 340, 120);
    expect(c.ghosts()).toEqual([]);
    expect(c.app.save).toHaveBeenCalledOnce();
    expect(c.app.save.mock.calls[0][0].strokes).toEqual([sketchBoard().strokes[1]]);
    clock.mockReturnValue(400);
    await advance(16);
    expect(c.trail()).toHaveLength(0);
  });

  it('honours Alt on the final segment and records no history for a fully restored sweep', async () => {
    const c = await sketchCanvas();
    await c.press('e');
    await c.at('onPointerDown', 40, 120);
    await c.at('onPointerMove', 440, 120);
    expect(c.ghosts()).toHaveLength(2);
    await c.at('onPointerUp', 40, 120, { altKey: true });
    expect(c.ghosts()).toEqual([]);
    expect(c.app.canvas().canUndoStroke).toBe(false);
    expect(c.app.save).not.toHaveBeenCalled();
  });

  it.each(['Escape', 'onPointerCancel', 'onLostPointerCapture'] as const)(
    'clears ghosts and the trail after %s and ignores a late release', async cancel => {
      const c = await sketchCanvas();
      await c.press('e');
      await c.at('onPointerDown', 40, 120);
      await c.at('onPointerMove', 440, 120);
      expect(c.ghosts()).toHaveLength(2);
      expect(c.trail()).toHaveLength(1);
      if (cancel === 'Escape') await c.press(cancel);
      else await c.at(cancel, 440, 120);
      expect(c.ghosts()).toEqual([]);
      expect(c.trail()).toHaveLength(0);
      await c.at('onPointerUp', 80, 120);
      expect(c.app.canvas().canUndoStroke).toBe(false);
      expect(c.app.canvas().board.strokes).toEqual(sketchBoard().strokes);
      expect(c.app.save).not.toHaveBeenCalled();
    },
  );

  it('uses the first Escape to cancel the eraser drag and the next idle Escape to exit', async () => {
    const c = await sketchCanvas();
    await c.press('e');
    await c.at('onPointerDown', 40, 120);
    await c.at('onPointerMove', 140, 120);
    expect(c.ghosts()).toEqual(['stroke-1']);
    await c.press('Escape');
    expect(c.ghosts()).toEqual([]);
    expect(c.app.canvas().tool).toBe('erase');
    await c.at('onPointerUp', 140, 120);
    await c.press('Escape');
    expect(c.app.canvas().tool).toBe('select');
  });

  it.each([['in', -110], ['out', 110]] as const)(
    'erases only the near-edge click before React catches up with zooming %s', async (direction, dy) => {
      const c = await sketchCanvas();
      await c.press('e');
      await c.wheel(0, dy, { ctrlKey: true, clientX: 640, clientY: 400 });
      await advance(8);
      expect(c.world.style.transform).not.toBe(c.transform());
      const { scale } = c.camera();
      expect(scale > 1).toBe(direction === 'in');
      const tap = async (pixelOffset: number) => {
        const x = 80 + pixelOffset / scale;
        await c.at('onPointerDown', x, 120);
        await c.at('onPointerUp', x, 120);
      };
      await tap(15);
      expect(c.app.save).not.toHaveBeenCalled();
      await tap(8);
      expect(c.app.save).toHaveBeenCalledOnce();
      expect(c.app.canvas().board.strokes).toEqual([sketchBoard().strokes[1]]);
    },
  );

  it('ignores a second pointer and erases the release segment as one undoable batch', async () => {
    const c = await sketchCanvas();
    const original = structuredClone(c.app.canvas().board.strokes);
    await c.press('e');
    await c.at('onPointerDown', 80, 120);
    await c.at('onPointerUp', 400, 120, { pointerId: 2, isPrimary: false });
    expect(c.ghosts()).toEqual(['stroke-1']);
    expect(c.app.save).not.toHaveBeenCalled();
    await c.at('onPointerUp', 440, 120);
    expect(c.app.canvas().board.strokes).toEqual([]);
    expect(c.undo().disabled).toBe(false);
    expect((await keyDown('z', { metaKey: true })).defaultPrevented).toBe(true);
    expect(c.app.canvas().board.strokes).toStrictEqual(original);
    expect(c.app.save).toHaveBeenCalledTimes(2);
    expect(c.app.save.mock.calls[1][0].strokes).toStrictEqual(original);
  });
});

describe('Neon sketch history', () => {
  it('restores every stroke with toolbar Undo after a batch erase and an Inbox round trip', async () => {
    const local = sketchBoard();
    local.strokes.push({ id: 'legacy', points: [[0, 0], [12, 15], [20, 20]] });
    const original = structuredClone(local.strokes);
    const c = await sketchCanvas([local]);
    await c.press('e');
    await c.at('onPointerDown', 0, 0);
    await c.at('onPointerMove', 80, 120);
    await c.at('onPointerUp', 440, 120);
    await c.press('i');
    expect(c.app.one(InboxPanel).open).toBe(true);
    expect(c.app.canvas().board.strokes).toEqual([]);
    expect((await keyDown('z', { metaKey: true })).defaultPrevented).toBe(false);
    await c.press('Escape');
    expect(c.undo().disabled).toBe(false);
    await click(c.undo());
    expect(c.app.canvas().board.strokes).toStrictEqual(original);
    expect(c.app.save.mock.calls.map(([b]) => b.strokes)).toStrictEqual([[], original]);
  });

  async function replaceBoxWithArrow() {
    const [box] = sketchBoard().strokes;
    const c = await sketchCanvas([{ ...board('alpha'), strokes: [box] }]);
    await c.press('e');
    await c.at('onPointerDown', 80, 120);
    await c.at('onPointerUp', 80, 120);
    await c.press('l');
    await c.at('onPointerDown', 320, 100);
    await c.at('onPointerUp', 460, 100);
    expect(c.app.canvas().board.strokes).toMatchObject([{ id: box.id, kind: 'arrow' }]);
    return { c, box };
  }

  it('undoes a new arrow before restoring the erased box that used the same ID', async () => {
    const { c, box } = await replaceBoxWithArrow();
    await c.press('z', { metaKey: true });
    expect(c.app.canvas().board.strokes).toEqual([]);
    expect(c.undo().disabled).toBe(false);
    await click(c.undo());
    expect(c.app.canvas().board.strokes).toStrictEqual([box]);
    expect(c.app.save.mock.calls.at(-1)![0].strokes).toStrictEqual([box]);
    expect(c.app.canvas().canUndoStroke).toBe(false);
  });

  it('does not transfer an active eraser mark to a distant shape restored by Cmd+Z', async () => {
    const { c, box } = await replaceBoxWithArrow();
    await c.press('e');
    await c.at('onPointerDown', 340, 100);
    await c.at('onPointerMove', 380, 100);
    expect(c.ghosts()).toEqual([box.id]);
    await c.press('z', { metaKey: true }); // Undo the arrow.
    await c.press('z', { metaKey: true }); // Restore the box, entirely left of the eraser.
    expect(c.app.canvas().board.strokes).toStrictEqual([box]);
    const ghosts = c.ghosts();
    await c.at('onPointerUp', 410, 100);
    expect({ ghosts, saved: c.app.save.mock.calls.at(-1)![0].strokes }).toStrictEqual({ ghosts: [], saved: [box] });
  });

  it('restores the original paint order and subsequent Undo target for overlapping sketches', async () => {
    const local = sketchBoard();
    local.strokes[1] = { ...local.strokes[1], kind: 'arrow', points: [[30, 90], [240, 90]] };
    const c = await sketchCanvas([local]);
    await c.press('e');
    await c.at('onPointerDown', 80, 150);
    await c.at('onPointerUp', 80, 150);
    expect(c.app.canvas().board.strokes).toEqual([local.strokes[1]]);
    await c.press('z', { metaKey: true });
    const paintOrder = c.all('path').flatMap(p => 'data-stroke-id' in p ? [p['data-stroke-id']] : []);
    await c.press('z', { metaKey: true });
    const savedOrder = c.app.save.mock.calls.map(([b]) => b.strokes?.map(s => s.id));
    expect({ paintOrder, savedOrder }).toEqual({
      paintOrder: ['stroke-1', 'stroke-2'],
      savedOrder: [['stroke-2'], ['stroke-1', 'stroke-2'], ['stroke-1']],
    });
  });

  it('keeps erase and add history separate across boards even when both use stroke-1', async () => {
    const alpha = sketchBoard();
    const c = await sketchCanvas([alpha, board('beta')]);
    await act(async () => c.app.canvas().onDeleteStrokes!(['stroke-1', 'stroke-2']));
    await c.switchTo(1);
    expect(c.undo().disabled).toBe(true);
    await c.press('z', { metaKey: true });
    expect(c.app.save).toHaveBeenCalledOnce();
    await c.press('o');
    await c.at('onPointerDown', 40, 40);
    await c.at('onPointerUp', 180, 100);
    const beta = c.app.canvas().board.strokes;
    expect(beta).toMatchObject([{ id: 'stroke-1', kind: 'ellipse' }]);
    await c.switchTo(0);
    await c.press('z', { metaKey: true });
    expect(c.app.canvas().board.strokes).toStrictEqual(alpha.strokes);
    await c.switchTo(1);
    expect(c.app.canvas().board.strokes).toStrictEqual(beta);
    await click(c.undo());
    expect(c.app.canvas().board.strokes).toEqual([]);
    expect(c.app.save.mock.calls.map(([b]) => b.id)).toEqual(['alpha', 'beta', 'alpha', 'beta']);
  });

  it('preserves Undo when the original erase save resolves after switching boards', async () => {
    const alpha = sketchBoard();
    const app = await editor([alpha, board('beta')], true);
    let acknowledge!: () => void;
    app.save.mockImplementationOnce(next => new Promise(resolve => { acknowledge = () => resolve(next); }));
    await act(async () => app.canvas().onDeleteStrokes!(['stroke-2']));
    await keyDown('z', { metaKey: true });
    expect(app.canvas().board.strokes).toStrictEqual(alpha.strokes);
    await selectBoard(app, 1);
    await act(async () => acknowledge());
    expect(app.canvas().board).toEqual(board('beta'));
    await selectBoard(app, 0);
    expect(app.canvas().board.strokes).toStrictEqual(alpha.strokes);
    expect(app.save.mock.calls.map(([b]) => [b.id, b.strokes])).toStrictEqual([
      ['alpha', [alpha.strokes[0]]], ['alpha', alpha.strokes],
    ]);
  });

  it('keeps Cmd+Z native in public mode and rejects an Undo callback on published ink', async () => {
    const local = { ...sketchBoard(), published: true };
    const app = await editor([local], false, 'public');
    const html = renderToStaticMarkup(createElement(StoryboardCanvas, app.canvas()));
    expect(html).not.toContain('aria-label="Undo sketch"');
    expect((await keyDown('z', { metaKey: true })).defaultPrevented).toBe(false);
    await act(async () => app.canvas().onUndoStroke!());
    expect(app.canvas().board.strokes).toStrictEqual(local.strokes);
    expect(app.save).not.toHaveBeenCalled();
  });

  // A second tab can edit the saved file. Pinning an Inbox item returns that
  // entire board to this tab, without the other tab's undo stack.
  async function pinAfterExternalEdit(app: Editor, disk: BoardDocument) {
    const entry: InboxItem = { id: 'new', title: 'New', sourceKind: 'other', tags: [], createdAt: date };
    vi.spyOn(client, 'captureUrlRemote').mockResolvedValue(entry);
    vi.spyOn(client, 'promoteInboxRemote').mockImplementation(async (id, _, x, y) =>
      promoteInboxItemToBoard([entry], disk, id, { x, y }));
    await keyDown('i');
    await act(async () => { await app.one(InboxPanel).onCaptureUrl('https://example.test/post'); });
    await act(async () => app.one(InboxPanel).onPromote(entry.id));
    expect(app.canvas().overlayOpen).toBe(false);
    expect(app.canvas().board.strokes).toStrictEqual(disk.strokes);
    expect(validateBoardDocument(app.canvas().board)).toBe(true);
  }

  const replacement: Omit<RedlineStroke, 'id'> = {
    kind: 'arrow', color: '#252323', seed: 102, points: [[30, 90], [240, 90]],
  };

  it('does not report a successful restore when another tab reused the erased ID', async () => {
    const [box] = sketchBoard().strokes;
    const app = await editor([{ ...board('alpha'), strokes: [box] }]);
    await act(async () => app.canvas().onDeleteStrokes!([box.id]));
    const disk = addStroke(app.save.mock.calls[0][0], replacement);
    expect(disk.strokes).toEqual([{ ...replacement, id: box.id }]);
    await pinAfterExternalEdit(app, disk);
    const { show } = attachToast(app);
    await keyDown('z', { metaKey: true });
    expect(app.canvas().board.strokes).toContainEqual(disk.strokes![0]);
    expect(validateBoardDocument(app.canvas().board)).toBe(true);
    const restored = app.canvas().board.strokes!.some(s => s.kind === box.kind && s.seed === box.seed);
    if (!restored) expect(show).not.toHaveBeenCalledWith('Restored erased sketch');
  });

  it('never deletes another tab’s replacement stroke through a stale add entry', async () => {
    const app = await editor();
    await act(async () => app.canvas().onAddStroke!([[80, 60], [200, 180]], { kind: 'rect', seed: 17 }));
    const saved = app.save.mock.calls[0][0];
    // The replacement is not the latest stroke, so even a last-stroke fallback must leave it alone.
    const replaced = addStroke({ ...saved, strokes: [] }, replacement);
    const disk = addStroke(replaced, { points: [[0, 0], [30, 30]] });
    expect(disk.strokes![0].id).toBe(saved.strokes![0].id);
    await pinAfterExternalEdit(app, disk);
    app.save.mockClear();
    await keyDown('z', { metaKey: true });
    const persisted = app.save.mock.calls.at(-1)?.[0] ?? disk;
    const kept = expect.arrayContaining([disk.strokes![0]]);
    expect({ screen: app.canvas().board.strokes, saved: persisted.strokes }).toEqual({ screen: kept, saved: kept });
  });
});

describe('Neon toolbar and 03 Index Fan', () => {
  it('centres the full toolbar without shrinking buttons or shifting left for Inbox', async () => {
    const css = await appDeclarations();
    expect(css('.sb-toolbar')).toMatch(/(?:^|;)\s*left:\s*50%\s*;/);
    expect(css('.sb-toolbar')).toMatch(/transform:\s*translateX\(-50%\)/);
    expect(css('.sb-toolbar')).toMatch(/(?:^|;)\s*width:\s*max-content\s*;/);
    expect(css('.sb-tool-btn')).toMatch(/flex-shrink:\s*0\s*;/);
    for (const quote of ["'", '"', '']) {
      const selector = `.sb-app-shell[data-overlay=${quote}inbox${quote}] .sb-toolbar`;
      expect(css(selector), selector).not.toMatch(/(?:^|;)\s*left\s*:/m);
    }
  });

  it('keeps pending strokes visible but faded and lets pointer events through the trail', async () => {
    const css = await appDeclarations();
    const opacity = Number(css('.sb-strokes-svg path.is-pending-erase').match(/opacity:\s*([\d.]+)/)?.[1]);
    expect(opacity).toBeGreaterThan(0);
    expect(opacity).toBeLessThan(1);
    expect(css('.sb-eraser-trail-svg')).toMatch(/pointer-events:\s*none/);
  });

  it('closes Cuts with the borderless esc and SVG button and releases deck shortcuts', async () => {
    const { app, drawer } = await sheet();
    await keyDown('3');
    expectFront(drawer, 'cuts');
    const close = drawer.one('button', b => b['aria-label'] === 'Close detail deck');
    expect(close.className?.split(' ')).toEqual(expect.arrayContaining(['sb-icon-close', 'sb-fan-close-pin']));
    const html = renderToStaticMarkup(createElement('button', close));
    expect(html).toMatch(/<span[^>]*aria-hidden="true"[^>]*>esc<\/span>/);
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"[^>]*><path /);
    const css = await appDeclarations();
    const selector = '.sb-icon-close.sb-fan-close-pin';
    for (const state of ['', ':hover']) expect(css(selector + state)).toMatch(/border:\s*(none|0)\s*;/);
    await click(close);
    await drawer.refresh();
    expect(app.canvas().overlayOpen).toBe(false);
    expect(drawer.all('aside')).toHaveLength(0);
    expect((await keyDown(']')).defaultPrevented).toBe(false);
  });
});
