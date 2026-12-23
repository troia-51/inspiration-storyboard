// @vitest-environment happy-dom
import { act, createElement, StrictMode, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { defaultWebAdapter } from '../src/api/storageAdapter';
import { AINoteView, JudgmentNoteView } from '../src/components/NoteCard';
import { StoryboardCanvas } from '../src/components/StoryboardCanvas';
import { buildPublicSnapshot } from '../src/core/publishFilter';
import * as rubberHose from '../src/core/rubberHoseBridge';
import {
  addAINote, addJudgmentNote, deleteNode, setItemVerdict, setNodeVerdict, updateAINote, updateJudgmentNote,
} from '../src/core/store';
import { parseBoardFromMarkdown, serializeAndValidateBoardToMarkdown } from '../src/core/storyboardMarkdown';
import { isVerdict, validateBoardDocument, type AINoteCard, type BoardDocument, type Verdict } from '../src/core/types';
import { restoreDeletion } from '../src/core/undoHistory';
import { boardWithIds, memoryVault, site } from './propertyFixtures';

const path = 'Storyboard/Desk.storyboard.md';
const note = { id: 'pink', x: 400, y: 0, width: 250, sourceItemId: 'post', text: 'First take' };
const read: AINoteCard = {
  id: 'blue', x: 110, y: 200, width: 375, sourceItemId: 'post', title: 'Layout idea',
  commentary: '  Leave space\n\nfor a caption.  ',
  breakdown: { sourceKind: 'pinterest', layout: 'Two columns', palette: '', typography: 'Serif', whyItWorks: '' },
};
function board(): BoardDocument {
  return {
    ...boardWithIds('post'), judgmentNotes: [{ ...note }],
    connections: [{ id: 'link', fromId: 'post', toId: 'pink' }],
  };
}

function blueBoard(): BoardDocument {
  return {
    ...boardWithIds('post'), aiNotes: [structuredClone(read)],
    connections: [{ id: 'link', fromId: 'post', toId: 'blue' }],
  };
}

function parse(markdown: string) {
  const parsed = parseBoardFromMarkdown(markdown);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.board;
}

describe('Margin note verdicts', () => {
  it('accepts legacy notes and only the three supported marks on notes and sources', () => {
    const initial = board();
    expect(validateBoardDocument(initial)).toBe(true);
    for (const verdict of ['none', 'keep', 'reject', 'maybe', '', 0, null, false, {}]) {
      const valid = verdict === 'none' || verdict === 'keep' || verdict === 'reject';
      expect(isVerdict(verdict)).toBe(valid);
      expect(validateBoardDocument({ ...initial, judgmentNotes: [{ ...note, verdict }] })).toBe(valid);
      expect(validateBoardDocument({ ...initial, items: [{ ...initial.items[0], verdict }] })).toBe(valid);
      if (!valid) {
        expect(setNodeVerdict(initial, 'post', verdict as Verdict)).toBe(initial);
        expect(setNodeVerdict(initial, 'pink', verdict as Verdict)).toBe(initial);
        expect(addJudgmentNote(initial, { ...note, id: 'bad', verdict: verdict as Verdict })).toBe(initial);
      }
    }
    const explicit = { ...initial, judgmentNotes: [{ ...note, verdict: 'none' as const }] };
    expect(setNodeVerdict(explicit, 'pink', 'none').judgmentNotes[0]).not.toHaveProperty('verdict');
    expect(setNodeVerdict(initial, 'missing', 'keep')).toBe(initial);
    expect(setItemVerdict(initial, 'pink', 'keep')).toBe(initial);
  });

  it('keeps marks independent, restores the marked note with its edge and clears back to legacy shape', () => {
    const initial = board();
    const marked = setNodeVerdict(setNodeVerdict(initial, 'post', 'reject'), 'pink', 'keep');
    expect(marked.items[0].verdict).toBe('reject');
    expect(marked.judgmentNotes[0]).toEqual({ ...note, verdict: 'keep' });
    const restored = restoreDeletion(deleteNode(marked, 'pink'), marked, { kind: 'note', id: 'pink' });
    expect(restored.judgmentNotes).toEqual(marked.judgmentNotes);
    expect(restored.connections).toEqual(initial.connections);
    const cleared = setNodeVerdict(setNodeVerdict(restored, 'post', 'none'), 'pink', 'none');
    expect(cleared.items[0].verdict).toBe('none');
    expect(cleared.judgmentNotes[0]).not.toHaveProperty('verdict');
    expect(initial).toEqual(board());
  });

  it.each(['keep', 'reject', 'none'] as const)('round-trips %s in Board Data and indexes only visible marks', verdict => {
    const initial = { ...board(), judgmentNotes: [{ ...note, verdict }] };
    const raw = serializeAndValidateBoardToMarkdown(initial);
    const suffix = verdict === 'none' ? '' : ' · ' + verdict;
    expect(raw).toContain('## Margin Notes\n- First take' + suffix + '\n');
    expect(raw.split('## Board Data')[1].split('"judgmentNotes"')[1]).toContain('"verdict": "' + verdict + '"');
    const parsed = parse(raw);
    expect(parsed).toEqual(initial);
    expect(validateBoardDocument(parsed)).toBe(true);
    const published = buildPublicSnapshot(site, [initial]).snapshot.boards[0];
    if (verdict === 'none') expect(published.judgmentNotes[0]).not.toHaveProperty('verdict');
    else expect(published.judgmentNotes).toEqual(initial.judgmentNotes);
    expect(validateBoardDocument(published)).toBe(true);
  });

  it.each([true, false])('merges edits in two VaultAdapter panes when the mark is saved first: %s', async markFirst => {
    const vault = memoryVault(path, board());
    for (const verdict of ['keep', 'none'] as const) {
      const a = vault.pane(), b = vault.pane();
      const baseA = (await a.loadWorkspace()).boards[0];
      const baseB = (await b.loadWorkspace()).boards[0];
      const text = verdict === 'keep' ? 'Edited' : 'Edited again';
      const mark = () => a.saveBoard(setNodeVerdict(baseA, 'pink', verdict));
      const edit = () => b.saveBoard(updateJudgmentNote(baseB, 'pink', text));
      for (const save of markFirst ? [mark, edit] : [edit, mark]) await save();
      const saved = parse(vault.files.get(path)!);
      expect(saved.judgmentNotes[0]).toStrictEqual(verdict === 'none' ? { ...note, text } : { ...note, text, verdict });
      expect(saved.connections).toEqual(baseA.connections);
    }
  });
});

describe('Collaborator read verdicts', () => {
  it('validates marks on load, creation and edits, and leaves unrelated cards untouched', () => {
    const initial = board();
    const added = addAINote(initial, read);
    expect(added.aiNotes).toEqual([read]);
    expect(validateBoardDocument(added)).toBe(true);
    for (const invalid of ['maybe', '', false, 42, null, {}]) {
      const verdict = invalid as Verdict;
      expect(validateBoardDocument({ ...initial, aiNotes: [{ ...read, verdict }] })).toBe(false);
      expect(addAINote(initial, { ...read, verdict })).toBe(initial);
      expect(updateAINote(added, read.id, { verdict })).toBe(added);
      expect(setNodeVerdict(added, read.id, verdict)).toBe(added);
    }
    expect(setNodeVerdict(added, read.id, 'none')).toBe(added);
    const marked = setNodeVerdict(added, read.id, 'keep');
    expect(setNodeVerdict(marked, read.id, 'keep')).toBe(marked);
    expect(marked.aiNotes[0].verdict).toBe('keep');
    expect(marked.judgmentNotes).toBe(initial.judgmentNotes);
    expect(marked.items).toBe(initial.items);
    const cleared = setNodeVerdict(marked, read.id, 'none');
    expect(cleared.aiNotes[0]).not.toHaveProperty('verdict');
    expect(cleared).toStrictEqual(added);
    expect(marked.aiNotes[0].verdict).toBe('keep');
  });

  it.each(['keep', 'reject', 'none'] as const)('round-trips %s and publishes only visible marks', verdict => {
    const initial = addAINote(board(), { ...read, commentary: 'Caption', verdict });
    expect(validateBoardDocument(initial)).toBe(true);
    const raw = serializeAndValidateBoardToMarkdown(initial);
    const index = raw.split('## AI Reads\n')[1].split('\n\n')[0];
    expect(index).toBe('- Layout idea · Caption · Two columns · Serif' + (verdict === 'none' ? '' : ' · ' + verdict));
    expect(raw.split('## Board Data')[1].split('"aiNotes"')[1].split(']')[0]).toContain(`"verdict": "${verdict}"`);
    expect(parse(raw)).toEqual(initial);
    const published = buildPublicSnapshot(site, [initial]).snapshot.boards[0];
    if (verdict === 'none') expect(published.aiNotes[0]).not.toHaveProperty('verdict');
    else expect(published.aiNotes).toEqual(initial.aiNotes);
    const cleared = setNodeVerdict(initial, read.id, 'none');
    expect(parse(serializeAndValidateBoardToMarkdown(cleared)).aiNotes[0]).not.toHaveProperty('verdict');
    initial.items[0].vaultLink = { path: 'Private.md' };
    expect(buildPublicSnapshot(site, [initial]).snapshot.boards[0].aiNotes).toEqual([]);
  });
});

describe('Margin and collaborator note actions', () => {
  let root: Root;
  let host: HTMLElement;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function mount(initial = board(), singleFileMode = false) {
    const vault = memoryVault(path, initial);
    const adapter = vault.pane();
    await act(async () => root.render(createElement(App, {
      adapter, disableHashSync: true, singleFileMode,
    })));
    return () => parse(vault.files.get(path)!);
  }

  function one(selector: string) {
    const matches = host.querySelectorAll<HTMLElement>(selector);
    expect(matches.length, selector).toBe(1);
    return matches[0];
  }
  const card = 'aside.sb-peel-card[data-node-id="pink"][data-card-kind="judgment-note"]';
  const inspector = '[data-note-inspector]';
  const corner = '.sb-judgment-del.sb-peel-corner[data-note-peel="pink"]';
  const blue = 'aside.sb-peel-card[data-node-id="blue"][data-card-kind="ai-note"]';
  const noteCases = [
    { id: 'pink', card, corner, collection: 'judgmentNotes', initial: board },
    { id: 'blue', card: blue, corner: '.sb-ai-del.sb-peel-corner[data-note-peel="blue"]', collection: 'aiNotes', initial: blueBoard },
  ] as const;
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const click = (selector: string, detail = 1) => act(async () => {
    one(selector).dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
  });
  const pointer = (target: EventTarget, type: string, clientX = 300, pointerId = 1) => act(async () => {
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId, isPrimary: true, button: 0, clientX, clientY: 40,
    }));
  });
  const key = (key: string, metaKey = false) => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, metaKey }));
  });
  const menu = '[data-note-ctx-menu]';
  const copy = '[data-note-ctx-action="copy"]';
  const paste = '[data-note-ctx-action="paste"]';
  async function rightClick(selector = card, clientX = 180, clientY = 120) {
    const event = new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true, clientX, clientY });
    await act(async () => { one(selector).dispatchEvent(event); });
    return event.defaultPrevented;
  }

  function slowClipboard() {
    let resolve!: (text: string) => void;
    const pending = new Promise<string>(done => { resolve = done; });
    const read = vi.spyOn(navigator.clipboard, 'readText').mockReturnValue(pending);
    return { read, resolve };
  }

  it.each(noteCases)('opens from the $id note body with just Close in the header actions and restores focus', async ({ id, card, initial }) => {
    await mount(initial());
    expect(host.querySelector('[data-note-open], .sb-mini-x, .sb-ai-corner-tools')).toBeNull();
    await click(card + (id === 'pink' ? ' .sb-judgment-input' : ' .sb-ai-prose'));
    expect(one(inspector).dataset.noteKind).toBe(id === 'pink' ? 'judgment' : 'ai');
    one(`${inspector} [data-note-plunger="${id}"]`);
    expect(host.querySelector('[data-note-remove]')).toBeNull();
    const close = inspector + ' .sb-note-head-actions button';
    expect(one(close).getAttribute('aria-label')).toBe('Close note inspector');
    const focus = vi.spyOn(one(card), 'focus');
    await click(close);
    expect(host.querySelector(inspector)).toBeNull();
    expect(document.activeElement === one(card)).toBe(true);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('copies only note content, pastes beside the target and saves the verdict and width in Markdown', async () => {
    const initial = setNodeVerdict(board(), 'pink', 'reject');
    initial.judgmentNotes.push({ id: 'target', x: 90, y: 170, width: 310, text: 'Other take' });
    const saved = await mount(initial);
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(note.text);
    expect(await rightClick(card + ' .sb-judgment-input')).toBe(true);
    const actions = one('.sb-canvas-stage > [data-note-ctx-menu="pink"][role="menu"][aria-label="Margin note actions"]');
    expect([...actions.querySelectorAll('[role="menuitem"]')].map(el => el.textContent)).toEqual(['Copy', 'Paste', 'Delete']);
    expect(host.querySelector(inspector)).toBeNull();
    await click(copy);
    expect(write).toHaveBeenCalledWith(note.text);
    expect(host.querySelector(menu)).toBeNull();
    await rightClick('[data-node-id="target"]');
    await click(paste);
    expect(host.querySelector(menu)).toBeNull();
    const stored = saved();
    expect(stored.judgmentNotes).toHaveLength(3);
    const added = stored.judgmentNotes[2];
    expect(added).toEqual({ id: expect.any(String), x: 118, y: 198, text: note.text, width: 250, verdict: 'reject' });
    expect(one(`[data-node-id="${added.id}"]`).dataset.verdict).toBe('reject');
    expect(stored.connections).toEqual(initial.connections);
  });

  it('copies plain commentary but pastes the complete independent read even on a pink note', async () => {
    const initial = addAINote(board(), { ...read, verdict: 'reject' });
    const saved = await mount(initial);
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('Leave space\n\nfor a caption.');
    expect(await rightClick(blue)).toBe(true);
    const actions = one('[data-note-ctx-menu="blue"][role="menu"][aria-label="Collaborator note actions"]');
    expect([...actions.querySelectorAll('[role="menuitem"]')].map(el => el.textContent)).toEqual(['Copy', 'Paste', 'Delete']);
    await click(copy);
    expect(write).toHaveBeenCalledWith('Leave space\n\nfor a caption.');
    expect(document.activeElement === one(blue)).toBe(true);
    for (const [target, { x, y }] of [[blue, read], [card, note]] as const) {
      await rightClick(target);
      await click(paste);
      expect(document.activeElement === one(target)).toBe(true);
      expect(host.querySelector(menu)).toBeNull();
      const stored = saved();
      expect(stored.judgmentNotes).toEqual([note]);
      expect(stored.connections).toEqual(initial.connections);
      const added = stored.aiNotes.at(-1)!;
      expect(added).toStrictEqual({
        id: expect.any(String), x: x + 28, y: y + 28, width: read.width,
        title: read.title, commentary: read.commentary, breakdown: read.breakdown, verdict: 'reject',
      });
      expect(added).not.toHaveProperty('sourceItemId');
      one(`[data-node-id="${added.id}"] .sb-reject-cross`);
    }
    expect(saved().aiNotes).toHaveLength(3);
    await key('z', true);
    expect(saved().aiNotes).toHaveLength(2);
  });

  it('keeps a copied margin note pink on a blue target, but creates a fresh read for external text', async () => {
    const saved = await mount(addJudgmentNote(blueBoard(), { ...note, verdict: 'keep' }));
    const external = '  Outside text\nwith whitespace  ';
    vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValueOnce(note.text).mockResolvedValueOnce(external).mockResolvedValue('  ');
    await rightClick(card);
    await click(copy);
    await rightClick(blue);
    await click(paste);
    expect(saved().judgmentNotes[1]).toStrictEqual({
      id: expect.any(String), x: 138, y: 228, text: note.text, width: note.width, verdict: 'keep',
    });
    expect(saved().aiNotes).toEqual([read]);
    await rightClick(blue);
    await click(paste);
    expect(saved().aiNotes[1]).toStrictEqual({
      id: expect.any(String), x: 162, y: 252, width: 320, commentary: external,
      breakdown: { sourceKind: 'other', keyTakeaway: '', tradeoff: '', whenToUse: '' },
    });
    await rightClick(blue);
    await click(paste);
    expect(saved().aiNotes).toHaveLength(2);
    expect(saved().judgmentNotes).toHaveLength(2);
  });

  type CanvasProps = ComponentProps<typeof StoryboardCanvas>;
  function renderCanvas(
    initial: BoardDocument, onAddJudgmentNote: CanvasProps['onAddJudgmentNote'], onAddAINote?: CanvasProps['onAddAINote'],
  ) {
    const noop = () => {};
    return act(async () => root.render(createElement(StoryboardCanvas, {
      board: initial, editable: true, selectedItemId: null, inboxCount: 0, viewportCenterRef: { current: { x: 0, y: 0 } },
      onSelectItem: noop, onMoveNode: noop, onAddConnection: noop, onUpdateConnectionLabel: noop, onDeleteConnection: noop,
      onUpdateJudgmentNote: noop, onDeleteNode: noop, onToggleInbox: noop, onAddJudgmentNote, onAddAINote,
    })));
  }

  it('copies the title and nonblank rows and snapshots the breakdown on both copy and paste', async () => {
    const initial = blueBoard();
    const original = initial.aiNotes[0];
    original.commentary = '  ';
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    vi.spyOn(navigator.clipboard, 'readText').mockRejectedValue(new Error('Denied'));
    const addRead = vi.fn<NonNullable<CanvasProps['onAddAINote']>>();
    await renderCanvas(initial, vi.fn(), addRead);
    await rightClick(blue);
    await click(copy);
    expect(write).toHaveBeenCalledWith('Layout idea\nLayout: Two columns\nTypography: Serif');
    Object.assign(original.breakdown, { layout: 'Changed after copy' });
    for (let i = 0; i < 2; i++) {
      await rightClick(blue);
      await click(paste);
      const pasted = addRead.mock.calls[i][2];
      expect(pasted.breakdown).toEqual(read.breakdown);
      expect(pasted).not.toHaveProperty('kind');
      Object.assign(pasted.breakdown, { layout: 'Changed after paste' });
    }
    expect(original.breakdown).toMatchObject({ layout: 'Changed after copy' });
  });

  it('keeps pink paste available on canvases without a collaborator note creator', async () => {
    const addPink = vi.fn();
    await renderCanvas(addAINote(board(), read), addPink);
    vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValueOnce(read.commentary!.trim()).mockResolvedValue(note.text);
    await rightClick(blue);
    expect(one(paste).hasAttribute('disabled')).toBe(true);
    await click(copy);
    await rightClick(card);
    expect(one(paste).hasAttribute('disabled')).toBe(false);
    await click(paste);
    expect(addPink).not.toHaveBeenCalled();
    await rightClick(card);
    await click(copy);
    await rightClick(blue);
    expect(one(paste).hasAttribute('disabled')).toBe(false);
    await click(paste);
    expect(addPink).toHaveBeenCalledWith(138, 228, expect.objectContaining({ text: note.text, width: note.width }));
  });

  it('defaults a standalone collaborator note to read-only and opens it from the body', async () => {
    const open = vi.fn(), context = vi.fn();
    await act(async () => root.render(createElement(AINoteView, {
      note: read, onOpen: open, onDelete: vi.fn(), onSetVerdict: vi.fn(), onContextMenu: context,
    })));
    expect(host.querySelector('button')).toBeNull();
    await rightClick(blue);
    expect(context).not.toHaveBeenCalled();
    await click(blue);
    expect(open).toHaveBeenCalledOnce();
  });

  it.each(noteCases)('protects composition and clears canvas text selection before opening the $id menu', async ({ card, initial }) => {
    const text = { id: 'label', x: 50, y: 50, fontSize: 24, text: '標題' };
    const saved = await mount({ ...initial(), texts: [text] });
    const label = '[data-free-text-id="label"]';
    await act(async () => { one(label).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    const editor = one('[data-free-text-editor]');
    await act(async () => { editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); });
    expect(await rightClick(card)).toBe(false);
    expect(host.querySelector(menu)).toBeNull();
    expect(document.activeElement === editor).toBe(true);
    await act(async () => { editor.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })); });
    await advance(50);
    await key('Escape');
    one(label + '[data-selected]');
    expect(await rightClick(card)).toBe(true);
    expect(host.querySelector(label + '[data-selected]')).toBeNull();
    await key('Escape');
    await key('Delete');
    expect(saved().texts).toEqual([text]);
  });

  it('prefers different clipboard text without copying marks, and ignores a successful empty read', async () => {
    const saved = await mount(setNodeVerdict(board(), 'pink', 'keep'));
    const external = '  An external take\nwith a second line';
    vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValueOnce(external).mockResolvedValue('');
    await rightClick();
    await click(copy);
    await rightClick();
    await click(paste);
    expect(saved().judgmentNotes[1]).toEqual({ id: expect.any(String), x: 428, y: 28, text: external, width: 260 });
    await rightClick();
    await click(paste);
    expect(host.querySelector(menu)).toBeNull();
    expect(saved().judgmentNotes).toHaveLength(2);
  });

  it('can paste before Copy, and leaves unmarked notes without a stored verdict', async () => {
    const saved = await mount({ ...board(), judgmentNotes: [{ ...note, verdict: 'none' }] });
    vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    vi.spyOn(navigator.clipboard, 'readText')
      .mockRejectedValueOnce(new Error('Denied'))
      .mockResolvedValueOnce('External note')
      .mockResolvedValueOnce(note.text);
    await rightClick();
    await click(paste);
    expect(host.querySelector(menu)).toBeNull();
    expect(saved().judgmentNotes).toHaveLength(1);
    await rightClick();
    await click(paste);
    expect(saved().judgmentNotes[1].text).toBe('External note');
    await rightClick();
    await click(copy);
    await rightClick();
    await click(paste);
    expect(saved().judgmentNotes[2]).toEqual({
      id: expect.any(String), x: 452, y: 52, text: note.text, width: note.width,
    });
  });

  it.each(['denied', 'missing'])('retains the copied note when clipboard access is %s', async access => {
    const saved = await mount(setNodeVerdict(board(), 'pink', 'keep'));
    if (access === 'denied') {
      vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('Denied'));
      vi.spyOn(navigator.clipboard, 'readText').mockRejectedValue(new Error('Denied'));
    } else {
      vi.stubGlobal('navigator', { clipboard: undefined });
    }
    await rightClick();
    expect(one(paste).hasAttribute('disabled')).toBe(access === 'missing');
    await click(copy);
    await rightClick();
    expect(one(paste).hasAttribute('disabled')).toBe(false);
    await click(paste);
    expect(host.querySelector(menu)).toBeNull();
    expect(saved().judgmentNotes[1]).toEqual({
      id: expect.any(String), x: 428, y: 28, text: note.text, width: note.width, verdict: 'keep',
    });
  });

  it.each(noteCases)('deletes $id from the menu, then ⌘Z restores the stamp and connection', async ({ id, card, collection, initial: makeBoard }) => {
    const initial = setNodeVerdict(makeBoard(), id, 'keep');
    const saved = await mount(initial);
    await rightClick(card);
    await click('[data-note-ctx-action="delete"]');
    expect(host.querySelector(menu + ', ' + card)).toBeNull();
    expect(document.activeElement === one('.sb-app-shell')).toBe(true);
    expect(saved()[collection]).toEqual([]);
    expect(saved().connections).toEqual([]);
    await key('z', true);
    expect(one(card).dataset.verdict).toBe('keep');
    expect(saved()[collection]).toEqual(initial[collection]);
    expect(saved().connections).toEqual(initial.connections);
  });

  it.each(['Copy', 'Paste', 'Escape'])('keeps focus and immediate ⌘Z in pane 2 after %s', async action => {
    const panes = [memoryVault(path, board()), memoryVault(path, board())];
    const apps = panes.map((vault, i) =>
      createElement('div', { key: i, id: 'pane' + (i + 1) }, createElement(App, {
        adapter: vault.pane(), disableHashSync: true, singleFileMode: true,
      })),
    );
    await act(async () => root.render(createElement(StrictMode, null, apps)));
    vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('Pasted in pane 2');
    const counts = () => panes.map(vault => parse(vault.files.get(path)!).judgmentNotes.length);
    // Both panes have the same note ID and an edit to undo.
    one('#pane1 ' + card).focus();
    await key('n');
    if (action !== 'Paste') {
      one('#pane2 ' + card).focus();
      await key('n');
    }
    await rightClick('#pane2 ' + card);
    expect(document.activeElement === one('#pane2 ' + copy)).toBe(true);
    if (action === 'Escape') await key('Escape');
    else await click(action === 'Copy' ? copy : paste);
    expect(host.querySelector(menu)).toBeNull();
    expect(document.activeElement === one('#pane2 ' + card)).toBe(true);
    expect(counts()).toEqual([2, 2]);
    await key('z', true);
    expect(counts()).toEqual([2, 1]);
  });

  it('accepts only one Paste while the clipboard read is pending', async () => {
    const saved = await mount();
    const { read, resolve } = slowClipboard();
    await rightClick();
    const button = one(paste);
    await act(async () => {
      button.focus();
      button.click();
      button.click();
    });
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(one(menu).contains(document.activeElement)).toBe(true);
    expect(read).toHaveBeenCalledOnce();
    await act(async () => { resolve('Only once'); });
    expect(saved().judgmentNotes.map(n => n.text)).toEqual([note.text, 'Only once']);
    expect(host.querySelector(menu)).toBeNull();
    expect(document.activeElement === one(card)).toBe(true);
  });

  it.each(['Escape', 'Copy', 'Delete', 'outside press'])('ignores a late Paste after %s, even before unmount', async action => {
    const saved = await mount();
    const { resolve } = slowClipboard();
    vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const outside = host.appendChild(document.createElement('button'));
    await rightClick();
    await click(paste);
    await act(async () => {
      if (action === 'Escape') {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      } else if (action === 'outside press') {
        outside.focus();
        outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      } else {
        one(action === 'Copy' ? copy : '[data-note-ctx-action="delete"]').click();
      }
      // Settle in the same turn, before React commits the menu removal.
      resolve('Too late');
    });
    expect(host.querySelector(menu)).toBeNull();
    expect(saved().judgmentNotes).toEqual(action === 'Delete' ? [] : [note]);
    if (action === 'outside press') expect(document.activeElement === outside).toBe(true);
    if (action === 'Delete') expect(document.activeElement === one('.sb-app-shell')).toBe(true);
  });

  const contextCases = noteCases.flatMap(example => [true, false].map(ctrlKey => ({ ...example, ctrlKey })));
  it.each(contextCases)('keeps the $id menu open on release after contextmenu (ctrlKey=$ctrlKey)', async ({
    ctrlKey, card, initial,
  }) => {
    await mount(initial());
    const target = one(card);
    const init = { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0, ctrlKey };
    const down = new PointerEvent('pointerdown', init);
    await act(async () => { target.dispatchEvent(down); });
    await act(async () => { target.dispatchEvent(new MouseEvent('contextmenu', { ...init, button: 2 })); });
    await act(async () => { target.dispatchEvent(new PointerEvent('pointerup', init)); });
    await act(async () => { target.dispatchEvent(new MouseEvent('click', { ...init, detail: 1 })); });
    one(menu);
    expect(host.querySelector(inspector)).toBeNull();
    if (ctrlKey) expect(down.defaultPrevented).toBe(false);
    await key('Escape');
    expect(host.querySelector(menu)).toBeNull();
    expect(document.activeElement === target).toBe(true);
  });

  it.each(['[data-note-plunger="blue"]', '[data-note-peel="blue"]'])('opens the menu without activating %s on Ctrl+Click', async selector => {
    const saved = await mount(blueBoard());
    const button = one(selector);
    const init = { bubbles: true, cancelable: true, button: 0, ctrlKey: true, pointerId: 1, isPrimary: true, clientX: 300 };
    await act(async () => { button.dispatchEvent(new PointerEvent('pointerdown', init)); });
    await rightClick(selector);
    await pointer(window, 'pointermove', 100);
    await pointer(window, 'pointerup', 100);
    await act(async () => { button.dispatchEvent(new MouseEvent('click', { ...init, detail: 1 })); });
    await advance(200);
    one(menu);
    expect(saved().aiNotes).toEqual([read]);
    expect(host.querySelector(inspector)).toBeNull();
  });

  it('does not reopen the menu when a note removed outside the menu is restored', async () => {
    await mount();
    await rightClick();
    one(menu);
    await click(corner, 0);
    expect(host.querySelector(menu + ', ' + card)).toBeNull();
    await key('z', true);
    one(card);
    expect(host.querySelector(menu)).toBeNull();
  });

  it('leaves sibling and IME Escape alone and consumes a local Escape before the host', async () => {
    await mount();
    await rightClick();
    const sibling = host.appendChild(document.createElement('textarea'));
    const escape = async (target: HTMLElement, init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init });
      await act(async () => { target.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    const received = vi.fn();
    sibling.addEventListener('keydown', received);
    sibling.focus();
    expect(await escape(sibling)).toBe(false);
    expect(received).toHaveBeenCalledOnce();
    one(copy).focus();
    expect(await escape(one(copy), { isComposing: true })).toBe(false);
    expect(await escape(one(copy), { keyCode: 229 })).toBe(false);
    const leaked = vi.fn();
    window.addEventListener('keydown', leaked, true);
    try {
      expect(await escape(one(copy))).toBe(true);
      expect(leaked).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', leaked, true);
    }
    expect(host.querySelector(menu)).toBeNull();
  });

  it('keeps the menu in the stage, suppresses nested context menus and dismisses on outside press or overlay', async () => {
    await mount();
    const stage = one('.sb-canvas-stage');
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === stage) return new DOMRect(80, 50, 480, 300);
      return this.matches(menu) ? new DOMRect(0, 0, 230, 110) : new DOMRect();
    });
    await rightClick();
    expect([one(menu).style.left, one(menu).style.top]).toEqual(['100px', '70px']);
    await pointer(one(copy), 'pointerdown');
    expect(await rightClick(copy)).toBe(true);
    one(menu);
    await pointer(stage, 'pointerdown');
    expect(host.querySelector(menu)).toBeNull();
    await rightClick(card, 559, 349);
    expect(parseFloat(one(menu).style.left)).toBeLessThanOrEqual(250);
    expect(parseFloat(one(menu).style.top)).toBeLessThanOrEqual(190);
    await key('i');
    one('[data-inbox-panel]');
    expect(host.querySelector(menu)).toBeNull();
    await key('Escape');
    await key('p');
    expect(await rightClick()).toBe(false);
    expect(host.querySelector(menu)).toBeNull();
  });

  it('discards a pending paste on board switch even when both boards have the same note ID', async () => {
    const other = { ...board(), id: 'other', slug: 'other', title: 'Other' };
    const saveBoard = vi.fn(async (b: BoardDocument) => b);
    const adapter = { ...defaultWebAdapter, saveBoard, loadWorkspace: async () => ({
      mode: 'local' as const, boards: [board(), other], site, inbox: [],
    }) };
    await act(async () => root.render(createElement(App, { adapter, disableHashSync: true })));
    const { resolve } = slowClipboard();
    await rightClick();
    await click(paste);
    await click('[data-board-tab-slug="other"]');
    one('[data-board-tab-slug="other"][aria-current="page"]');
    expect(host.querySelector(menu)).toBeNull();
    await act(async () => { resolve('Stale result'); });
    expect(saveBoard).not.toHaveBeenCalled();
    one('.sb-judgment-note');
  });

  async function renderActions() {
    const remove = vi.fn(), mark = vi.fn();
    const show = (id: string) => act(async () => root.render(createElement(JudgmentNoteView, {
      note: { ...note, id }, editable: true, onDelete: remove, onSetVerdict: mark,
    })));
    await show(note.id);
    return { show, remove, mark };
  }

  it.each(noteCases)('requires a left peel or keyboard activation on $id, then ⌘Z restores the mark and link', async ({
    id, card, corner, collection, initial: makeBoard,
  }) => {
    const initial = setNodeVerdict(makeBoard(), id, 'keep');
    const saved = await mount(initial);
    vi.spyOn(one(card), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 140));
    const button = one(corner);
    expect(button.localName).toBe('button');
    expect(button.hasAttribute('data-source-peel')).toBe(false);
    const labelId = button.getAttribute('aria-labelledby') ?? '';
    expect(labelId).toMatch(/^\S+$/);
    const label = one(corner + ' span.sb-sr-only');
    expect(button.ownerDocument.getElementById(labelId)).toBe(label);
    expect(label.textContent).toBe(id === 'pink' ? 'Delete margin note' : 'Delete collaborator note');
    expect(button.querySelector('svg[aria-hidden="true"] path')).not.toBeNull();
    for (const target of [button, ...button.querySelectorAll('*')]) {
      expect(target.matches('[aria-label], [title], [data-tip], [data-tooltip-position]')).toBe(false);
      expect(target.closest('[aria-label]')).toBeNull();
    }
    expect(one(card + ' .sb-highlight-sticker').textContent).toContain('KEY');
    await pointer(one(corner), 'pointerdown');
    await pointer(window, 'pointerup');
    await click(corner);
    expect(host.querySelector(inspector)).toBeNull();
    const thresholdX = 300 - 500 * 0.65 * 0.52;
    for (const [x, end] of [[400, 'pointerup'], [thresholdX + 1, 'pointerup'], [100, 'pointercancel']] as const) {
      await pointer(one(corner), 'pointerdown');
      await pointer(window, 'pointermove', x);
      await pointer(window, end, x);
      await advance(200);
      expect(saved()[collection]).toEqual(initial[collection]);
    }
    expect(host.querySelector('.is-peeling, .is-dragging')).toBeNull();

    await pointer(one(corner), 'pointerdown');
    await pointer(window, 'pointermove', thresholdX);
    expect(one(card + ' .sb-source-peel-body').style.clipPath).toContain('polygon');
    one('.sb-peel-underlay.is-ready');
    one('.sb-peel-flap-svg .sb-peel-shadow');
    expect(host.querySelector('[data-note-open]')).toBeNull();
    await pointer(window, 'pointerup', thresholdX, 2);
    one(card + '.is-peeling');
    await pointer(window, 'pointerup', thresholdX);
    await advance(169);
    one('.sb-note-unit.is-peeling-out');
    expect(saved()[collection]).toHaveLength(1);
    await advance(1);
    expect(host.querySelector(card)).toBeNull();
    expect(saved()[collection]).toEqual([]);
    expect(saved().connections).toEqual([]);
    await key('z', true);
    expect(one(card).dataset.verdict).toBe('keep');
    expect(saved()[collection]).toEqual(initial[collection]);
    expect(saved().connections).toEqual(initial.connections);

    await click(corner, 0);
    expect(saved()[collection]).toEqual([]);
    await key('z', true);
    expect(saved()[collection]).toEqual(initial[collection]);
    expect(saved().connections).toEqual(initial.connections);
  });

  it('cancels unfinished peels and holds when leaving Select', async () => {
    const saved = await mount();
    for (const selector of [corner, '[data-note-plunger="pink"]']) {
      await pointer(one(selector), 'pointerdown');
      await pointer(window, 'pointermove', 100);
      await key('p');
      expect(host.querySelector('[data-note-peel], [data-note-plunger], .is-peeling')).toBeNull();
      await advance(500);
      await pointer(window, 'pointerup', 100);
      await advance(200);
      expect(saved().judgmentNotes).toEqual([note]);
      await key('v');
      one(selector);
    }
  });

  it('still handles a press and a peel when capture and release throw NotFoundError', async () => {
    const { remove, mark } = await renderActions();
    const inactive = () => { throw new DOMException('Inactive pointer', 'NotFoundError'); };
    const setPointerCapture = vi.fn(inactive), releasePointerCapture = vi.fn(inactive);
    const plunger = '[data-note-plunger]';
    for (const button of [one(plunger), one(corner)]) {
      Object.assign(button, { setPointerCapture, releasePointerCapture });
    }
    await pointer(one(plunger), 'pointerdown');
    await pointer(window, 'pointerup');
    expect(mark.mock.calls).toEqual([['keep']]);
    await click(plunger);
    expect(mark).toHaveBeenCalledOnce();
    await pointer(one(corner), 'pointerdown', 300, 2);
    await pointer(window, 'pointermove', 100, 2);
    await pointer(window, 'pointerup', 100, 2);
    await advance(200);
    expect(remove).toHaveBeenCalledOnce();
    expect(setPointerCapture.mock.calls).toEqual([[1], [2]]);
    expect(releasePointerCapture.mock.calls).toEqual([[1], [2]]);
  });

  const interruptions = ['lostpointercapture', 'blur', 'pointercancel', 'card change'] as const;
  async function interrupt(reason: typeof interruptions[number], button: HTMLElement, show: (id: string) => Promise<void>) {
    if (reason === 'card change') await show('next');
    else if (reason === 'blur') await act(async () => { window.dispatchEvent(new Event('blur')); });
    else await pointer(button, reason);
  }

  it.each(interruptions)('cancels a ready peel on %s and allows a new peel', async reason => {
    const { show, remove } = await renderActions();
    const button = one(corner);
    button.releasePointerCapture = vi.fn();
    await pointer(button, 'pointerdown');
    await pointer(window, 'pointermove', 100);
    await pointer(button, 'lostpointercapture', 100, 2);
    one('.sb-peel-underlay.is-ready');
    await interrupt(reason, button, show);
    expect(button.releasePointerCapture).toHaveBeenCalledWith(1);
    expect(host.querySelector('.is-peeling')).toBeNull();
    await pointer(window, 'pointerup', 100);
    await advance(200);
    expect(remove).not.toHaveBeenCalled();

    await pointer(one('[data-note-peel]'), 'pointerdown');
    await pointer(window, 'pointermove', 100);
    await pointer(window, 'pointerup', 100);
    await advance(200);
    expect(remove).toHaveBeenCalledOnce();
  });

  it('drops the pending peel animation and deletion when the card changes during release', async () => {
    const { show, remove } = await renderActions();
    await pointer(one(corner), 'pointerdown');
    await pointer(window, 'pointermove', 100);
    await pointer(window, 'pointerup', 100);
    one('.sb-note-unit.is-peeling-out');
    await show('next');
    expect(host.querySelector('.is-peeling')).toBeNull();
    await advance(200);
    expect(remove).not.toHaveBeenCalled();
    await click('[data-note-peel="next"]', 0);
    expect(remove).toHaveBeenCalledOnce();
  });

  it.each(interruptions)('cancels a hold on %s without a tap or reject and allows a new press', async reason => {
    const { show, mark } = await renderActions();
    const plunger = '[data-note-plunger]';
    const button = one(plunger);
    button.releasePointerCapture = vi.fn();
    await pointer(button, 'pointerdown');
    await advance(200);
    await pointer(button, 'lostpointercapture', 300, 2);
    one('.is-holding .sb-plunger-charge');
    await interrupt(reason, button, show);
    expect(button.releasePointerCapture).toHaveBeenCalledWith(1);
    expect(host.querySelector('.is-holding, .sb-plunger-charge')).toBeNull();
    await advance(500);
    await pointer(window, 'pointerup');
    await act(async () => {
      one(plunger).dispatchEvent(new PointerEvent('click', { bubbles: true, pointerId: 1, detail: 1 }));
    });
    expect(mark).not.toHaveBeenCalled();

    await pointer(one(plunger), 'pointerdown');
    await pointer(window, 'pointerup');
    await click(plunger);
    expect(mark.mock.calls).toEqual([['keep']]);
    await click(plunger, 0);
    expect(mark).toHaveBeenCalledTimes(2);
  });

  it('never shows a negative charge when the first frame predates the press', async () => {
    await renderActions();
    vi.spyOn(performance, 'now').mockReturnValue(25);
    await pointer(one('[data-note-plunger]'), 'pointerdown');
    await advance(16);
    expect(one('.sb-plunger-charge').style.transform).toMatch(/^scaleY\(0(?:\.0+)?\)$/);
  });

  it('mirrors edits and shrinkage immediately without measuring or scheduling a collapse frame', async () => {
    const observer = vi.fn();
    vi.stubGlobal('ResizeObserver', observer);
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get');
    const frame = vi.spyOn(globalThis, 'requestAnimationFrame');
    for (const text of [note.text, 'First line\n  <second> & third\n\n', 'Short', '']) {
      await act(async () => root.render(createElement(JudgmentNoteView, {
        note: { ...note, text }, editable: true, onChangeText: vi.fn(),
      })));
      const area = one('.sb-judgment-grow > textarea.sb-judgment-input') as HTMLTextAreaElement;
      const mirror = one('.sb-judgment-grow > .sb-judgment-mirror[aria-hidden="true"]');
      expect(mirror.textContent).toBe(text);
      expect(area.value).toBe(text);
      expect(area.style.height).toBe('');
      await advance(32);
      expect(area.style.height).toBe('');
    }
    expect(observer).not.toHaveBeenCalled();
    expect(height).not.toHaveBeenCalled();
    expect(frame).not.toHaveBeenCalled();
  });

  const markCases = noteCases.flatMap(example => [example.card, inspector].map(scope => ({ ...example, scope })));
  it.each(markCases)('taps to highlight and clear, holds to reject, and saves $id from $scope', async ({
    id, card, collection, initial, scope,
  }) => {
    const saved = await mount(initial());
    const plunger = `${scope} [data-note-plunger="${id}"][data-verdict-plunger="${id}"]`;
    one('[data-source-plunger="post"][data-verdict-plunger="post"]');
    if (scope === inspector) {
      await click(card);
      one(plunger + '.sb-modal-plunger.is-always-visible');
    }
    expect(one(plunger).hasAttribute('data-source-plunger')).toBe(false);
    const check = (verdict: Verdict) => {
      expect(one(card).dataset.verdict).toBe(verdict);
      expect(one(scope).dataset.verdict).toBe(verdict);
      const stored = saved();
      if (verdict === 'none') expect(stored[collection][0]).not.toHaveProperty('verdict');
      else expect(stored[collection][0].verdict).toBe(verdict);
      if (verdict === 'keep') {
        one(card + '.is-keep .sb-highlight-ring');
        expect(one(card + ' .sb-highlight-sticker').textContent).toBe('✦ KEY');
      }
      expect(stored.items[0].verdict).toBe('none');
    };
    check('none');
    for (const verdict of ['keep', 'none', 'reject'] as const) {
      await pointer(one(plunger), 'pointerdown');
      if (verdict === 'reject') {
        await advance(460);
        check('reject');
      }
      await pointer(window, 'pointerup');
      await click(plunger);
      check(verdict);
    }
    one(card + '.is-reject .sb-reject-cross');
    expect(host.querySelector(card + ' .sb-highlight-ring')).toBeNull();
    if (scope === card) expect(host.querySelector(inspector)).toBeNull();
  });

  it('focuses once and keeps the edge stable until the inspector closes without measuring the textarea', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get');
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(175);
    const saved = await mount(board(), true);
    const area = one('.sb-judgment-input');
    await advance(350);
    expect(height).not.toHaveBeenCalled();

    const stage = vi.spyOn(one('.sb-canvas-stage'), 'getBoundingClientRect');
    const focus = vi.spyOn(HTMLTextAreaElement.prototype, 'focus');
    await pointer(area, 'pointerdown');
    expect(stage).toHaveBeenCalled();
    stage.mockClear();
    await pointer(window, 'pointerup');
    expect(stage).not.toHaveBeenCalled();
    const input = one('.sb-note-inspector-input');
    expect(document.activeElement === input).toBe(true);
    expect(focus).toHaveBeenCalledOnce();
    const wrapper = vi.spyOn(one('[data-node-wrapper="pink"]'), 'offsetHeight', 'get');
    const pathBeforeTyping = one('.sb-edge-path').getAttribute('d');
    for (const value of ['Long\ntext\nwith\nline breaks', 'Shorter']) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(one(card + ' .sb-judgment-mirror').textContent).toBe(value);
    }
    expect(wrapper).not.toHaveBeenCalled();
    expect(one('.sb-edge-path').getAttribute('d')).toBe(pathBeforeTyping);
    expect(height).not.toHaveBeenCalled();
    expect(focus).toHaveBeenCalledOnce();
    await advance(400);
    expect(height).not.toHaveBeenCalled();
    expect(area.style.height).toBe('');
    expect(saved().judgmentNotes[0].text).toBe('Shorter');
    wrapper.mockReturnValue(95);
    await key('Escape');
    expect(one('.sb-edge-path').getAttribute('d')).not.toBe(pathBeforeTyping);
  });

  it.each(noteCases)('shows a read-only published $id mark and opens the source after a cancelled drag', async ({ id, card, initial }) => {
    const { snapshot } = buildPublicSnapshot(site, [setNodeVerdict(initial(), id, 'keep')]);
    const adapter = { ...defaultWebAdapter, loadWorkspace: async () => snapshot };
    await act(async () => root.render(createElement(App, { adapter, disableHashSync: true })));
    one(card + '.is-keep .sb-highlight-ring');
    expect(await rightClick(card)).toBe(false);
    expect(host.querySelector(menu)).toBeNull();
    await click(card);
    expect(one(inspector).dataset.verdict).toBe('keep');
    expect(host.querySelector('[data-note-peel], [data-verdict-plunger], [data-note-remove], textarea, .sb-judgment-mirror')).toBeNull();
    await key('Escape');
    // A cancelled drag need not generate a click. The next source press must still open the drawer.
    await pointer(one(card), 'pointerdown');
    await pointer(window, 'pointercancel');
    const source = '[data-node-id="post"]';
    await pointer(one(source), 'pointerdown');
    await pointer(window, 'pointerup');
    await click(source);
    one('[data-evidence-drawer]');
  });
});
