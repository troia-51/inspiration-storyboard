// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { addFreeText, moveFreeText } from '../src/core/freeText';
import * as rubberHose from '../src/core/rubberHoseBridge';
import {
  addJudgmentNote, addVaultLinkItem, deleteNode, moveNode, promoteInboxItemToBoard, updateStroke,
} from '../src/core/store';
import { parseBoardFromMarkdown } from '../src/core/storyboardMarkdown';
import { validateBoardDocument, type BoardDocument, type InboxItem, type RedlineStroke } from '../src/core/types';
import {
  popUndoForBoard, pushRedoEntry, pushUndoEntry, restoreDeletion, restoreSnapshotWithPins,
  type BoardRedoEntry, type WorkspaceUndoEntry,
} from '../src/core/undoHistory';
import { createObsidianVaultAdapter } from '../src/obsidian/vaultAdapter';
import { boardWithIds, memoryVault } from './propertyFixtures';

const path = 'Storyboard/Desk.storyboard.md';
const caption = { id: 'caption', x: 300, y: 200, fontSize: 24, text: 'Frame' };
const note = { id: 'note', x: 0, y: 300, width: 260, text: 'Original note' };
const replacement = { ...note, x: 120, text: 'Replacement note' };
const remote: RedlineStroke = { id: 'remote-s1', points: [[0, 0], [10, 10]] };
const peerEdits = (b: BoardDocument) => ({ ...b, judgmentNotes: [{ ...note, text: 'PEER_EDIT' }], strokes: [remote] });
const pin = (id: string): InboxItem => ({
  id, title: 'Reference', sourceKind: 'other', tags: [], createdAt: '2026-12-22', notes: 'Only copy',
});
type Vault = ReturnType<typeof memoryVault>;

describe('Wave 1 · Undo and Redo in an Obsidian pane', () => {
  let root: Root;
  let host: HTMLElement;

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
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  async function mount(vault: Vault) {
    const adapter = createObsidianVaultAdapter(vault.host, { singleFilePath: path });
    await act(async () => root.render(<App adapter={adapter} disableHashSync singleFileMode />));
    await advance(100);
    one('.sb-canvas-stage');
    return () => {
      const parsed = parseBoardFromMarkdown(vault.files.get(path)!);
      if (!parsed.ok) throw new Error(parsed.error);
      return parsed.board;
    };
  }

  async function editInPeer(vault: Vault, edit: (board: BoardDocument) => BoardDocument) {
    const peer = vault.pane();
    const [current] = (await peer.loadWorkspace()).boards;
    await peer.saveBoard(edit(current));
  }

  function one<T extends Element = HTMLElement>(selector: string) {
    const el = host.querySelector<T>(selector);
    if (!el) throw new Error('Missing ' + selector);
    return el;
  }

  const dispatch = (target: EventTarget, event: Event) => act(async () => { target.dispatchEvent(event); });
  const click = (selector: string) => act(async () => one(selector).click());
  const key = (key: string, mods: KeyboardEventInit = {}) => dispatch(one('.sb-app-shell'),
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods }));
  const undo = () => key('z', { metaKey: true });
  const redo = () => key('Z', { metaKey: true, shiftKey: true });
  const pointer = (target: EventTarget, type: string, clientX: number, clientY: number) => dispatch(target,
    new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', isPrimary: true,
      button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY,
    }));
  const captionEl = () => one('[data-free-text-id="caption"]');
  const noteText = () => host.querySelector<HTMLTextAreaElement>('.sb-judgment-input')?.value;
  const visibleStrokes = () => Array.from(host.querySelectorAll('[data-stroke-id]'), el => el.getAttribute('data-stroke-id'));
  const notice = () => one('.sb-app-shell > [role="status"]').textContent ?? '';

  async function dragCaption() {
    const scale = Number(one('.sb-world').style.getPropertyValue('--canvas-scale'));
    expect(scale).toBeGreaterThan(0);
    await pointer(captionEl(), 'pointerdown', 310, 210);
    await pointer(window, 'pointermove', 310 + 100 * scale, 210);
    await pointer(window, 'pointerup', 310 + 100 * scale, 210);
  }

  async function syncByPinning(id = 'pin') {
    await key('i');
    await click(`[data-inbox-item="${id}"] .sb-pocket-pin`);
    one(`[data-node-id="${id}"]`);
    one('.sb-app-shell[data-overlay="none"]');
  }

  function scene(board: BoardDocument) {
    return {
      saved: { texts: board.texts, notes: board.judgmentNotes, strokes: board.strokes ?? [] },
      canvas: { x: parseFloat(captionEl().style.left), text: noteText(), ids: visibleStrokes() },
    };
  }

  const expectedScene = (x: number, text: string, strokes: RedlineStroke[] = []) => ({
    saved: { texts: [{ ...caption, x }], notes: [{ ...note, text }], strokes },
    canvas: { x, text, ids: strokes.map(s => s.id) },
  });

  async function expectMoveReplay(disk: () => BoardDocument, text: string, strokes: RedlineStroke[] = []) {
    expect(scene(disk()), 'saved before Undo').toEqual(expectedScene(400, text, strokes));
    await undo();
    expect.soft(scene(disk()), 'Undo only the move').toEqual(expectedScene(300, text, strokes));
    await redo();
    expect.soft(scene(disk()), 'Redo only the move').toEqual(expectedScene(400, text, strokes));
  }

  it('P0-01 · preserves a later saved judgment note through Undo and Redo of a move', async () => {
    const disk = await mount(memoryVault(path, { ...boardWithIds(), texts: [caption], judgmentNotes: [note] }));
    await dragCaption();
    await click('.sb-judgment-input');
    const input = one<HTMLTextAreaElement>('.sb-note-inspector-input');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'SAVED_EDIT');
    await dispatch(input, new Event('input', { bubbles: true }));
    await click('[aria-label="Close note inspector"]');
    await advance(400);
    await expectMoveReplay(disk, 'SAVED_EDIT');
  });

  it('P0-01 · preserves a merged peer note and stroke through Undo and Redo of a move', async () => {
    const vault = memoryVault(path, { ...boardWithIds(), texts: [caption], judgmentNotes: [note] });
    const disk = await mount(vault);
    await editInPeer(vault, peerEdits);
    await dragCaption();
    await expectMoveReplay(disk, 'PEER_EDIT', [remote]);
  });

  it('P0-01 · Redo preserves peer edits that arrived after Undo', async () => {
    const vault = memoryVault(path, { ...boardWithIds(), texts: [caption], judgmentNotes: [note] }, [pin('pin')]);
    const disk = await mount(vault);
    await dragCaption();
    expect(scene(disk())).toEqual(expectedScene(400, note.text));
    await undo();
    expect(scene(disk())).toEqual(expectedScene(300, note.text));
    await editInPeer(vault, peerEdits);
    await syncByPinning();
    expect(scene(disk())).toEqual(expectedScene(300, 'PEER_EDIT', [remote]));
    await redo();
    expect(scene(disk())).toEqual(expectedScene(400, 'PEER_EDIT', [remote]));
  });

  async function expectBlockedUndo(disk: () => BoardDocument, readCanvas: () => unknown) {
    const saved = disk();
    const visible = readCanvas();
    await undo();
    expect.soft(disk(), 'conflicting Undo').toEqual(saved);
    expect.soft(readCanvas()).toEqual(visible);
    expect.soft(notice()).not.toMatch(/^Undid:/);
    await redo();
    expect.soft(disk(), 'no Redo after a conflict').toEqual(saved);
    expect.soft(readCanvas()).toEqual(visible);
    expect.soft(notice()).not.toMatch(/^Redid:/);
  }

  it('P0-01 · refuses to undo over a peer move of the same caption without creating Redo', async () => {
    const vault = memoryVault(path, { ...boardWithIds(), texts: [caption] }, [pin('pin')]);
    const disk = await mount(vault);
    await dragCaption();
    expect(disk().texts).toEqual([{ ...caption, x: 400 }]);
    await editInPeer(vault, b => moveFreeText(b, 'caption', 650, 200));
    await syncByPinning();
    expect(disk().texts).toEqual([{ ...caption, x: 650 }]);
    expect(captionEl().style.left).toBe('650px');
    await expectBlockedUndo(disk, () => captionEl().style.left);
  });

  it.each([[41, 41], [51, 50]])(
    'P0-02 · after %i deletions restores the latest %i strokes and ignores one extra Undo',
    async (count, retained) => {
      const strokes = Array.from({ length: count }, (_, i): RedlineStroke => ({
        id: `s${i}`, points: [[i * 2, 10], [i * 2 + 5, 10]],
      }));
      const disk = await mount(memoryVault(path, { ...boardWithIds(), strokes }));
      for (const { id } of strokes) {
        await pointer(one<SVGPathElement>(`[data-stroke-hit="${id}"]`), 'pointerdown', 50, 50);
        await pointer(window, 'pointerup', 50, 50);
        await key('Delete');
      }
      const read = () => ({ saved: disk().strokes ?? [], visible: visibleStrokes() });
      expect(read()).toEqual({ saved: [], visible: [] });
      for (let i = 1; i <= retained; i++) {
        await undo();
        if (i === 40) expect(disk().strokes).toEqual(strokes.slice(-40));
      }
      const restored = read();
      await undo();
      const extra = read();
      expect({
        restored: restored.saved.length, afterExtraUndo: extra.saved.length,
        visible: restored.visible.length, visibleAfterExtraUndo: extra.visible.length,
      }).toEqual({ restored: retained, afterExtraUndo: retained, visible: retained, visibleAfterExtraUndo: retained });
      const expected = strokes.slice(-retained);
      expect(restored).toEqual({ saved: expected, visible: expected.map(s => s.id) });
      expect(extra).toEqual(restored);
    },
  );

  async function draw(y: number) {
    await key('p');
    const stage = one('.sb-canvas-stage');
    await pointer(stage, 'pointerdown', 400, y);
    await pointer(stage, 'pointermove', 460, y + 40);
    await pointer(stage, 'pointerup', 520, y + 80);
    await key('v');
  }

  it.each([
    { count: 1, label: 'keeps the peer-edited stroke' },
    { count: 2, label: 'stops before an intervening text move and the earlier stroke' },
  ])('P0-03 · stale Undo of stroke $count $label', async ({ count }) => {
    const vault = memoryVault(path, { ...boardWithIds(), texts: [caption] }, [pin('pin')]);
    const disk = await mount(vault);
    await draw(280);
    if (count === 2) {
      await dragCaption();
      expect(disk().texts).toEqual([{ ...caption, x: 400 }]);
      await draw(420);
    }
    const original = disk();
    const ids = original.strokes!.map(s => s.id);
    expect(ids).toHaveLength(count);
    expect(new Set(ids).size).toBe(count);
    expect(visibleStrokes()).toEqual(ids);
    const target = ids[count - 1];
    const paths = () => Array.from(host.querySelectorAll('[data-stroke-id]'), el => el.getAttribute('d'));
    const local = paths();
    const points: [number, number][] = [[4, 4], [8, 8]];
    await editInPeer(vault, b => updateStroke(b, target, { points }));
    await syncByPinning();
    const expected = original.strokes!.map(s => s.id === target ? { ...s, points } : s);
    expect(disk().strokes).toEqual(expected);
    expect(visibleStrokes()).toEqual(ids);
    const synced = paths();
    expect(synced.at(-1)).not.toEqual(local.at(-1));

    await undo();
    expect.soft(disk().strokes).toEqual(expected);
    expect.soft(visibleStrokes()).toEqual(ids);
    expect.soft(paths()).toEqual(synced);
    expect.soft(disk().texts).toEqual(original.texts);
    expect.soft(parseFloat(captionEl().style.left)).toBe(original.texts![0].x);
  });

  it('P1-10 · keeps a blocked deletion undoable without claiming success or creating Redo', async () => {
    const vault = memoryVault(path, { ...boardWithIds(), judgmentNotes: [note] }, [pin('pin'), pin('retry')]);
    const disk = await mount(vault);
    await click('[data-note-peel="note"]');
    expect(disk().judgmentNotes).toEqual([]);
    await editInPeer(vault, b => addJudgmentNote(b, replacement));
    await syncByPinning();
    expect(disk().judgmentNotes).toEqual([replacement]);
    expect(noteText()).toBe(replacement.text);
    await expectBlockedUndo(disk, noteText);

    await editInPeer(vault, b => deleteNode(b, note.id));
    await syncByPinning('retry');
    expect(disk().judgmentNotes).toEqual([]);
    expect(noteText()).toBeUndefined();
    await undo();
    expect.soft(disk().judgmentNotes).toEqual([note]);
    expect.soft(noteText()).toBe(note.text);
  });

  it('P1-11 · undoes and redoes a pasted Vault note card', async () => {
    const vault = memoryVault(path, boardWithIds());
    vault.files.set('Test.md', '# Test');
    vault.host.resolveVaultNoteLink = async () => ({ ok: true, snapshot: { path: 'Test.md', title: 'Test', tags: [] } });
    const disk = await mount(vault);
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', '[[Test]]');
    await dispatch(one('.sb-canvas-stage'), new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    const linked = disk().items;
    expect(linked).toMatchObject([{ vaultLink: { path: 'Test.md' } }]);
    const card = `[data-node-id="${linked[0].id}"]`;
    one(card);
    await undo();
    expect.soft(disk().items).toEqual([]);
    expect.soft(host.querySelectorAll(card).length).toBe(0);
    await redo();
    expect(disk().items).toEqual(linked);
    one(card);
  });
});

describe('Wave 1 · restoring a live board', () => {
  it('P1-10 · restoreDeletion leaves a replacement with the same note ID untouched', () => {
    const before = { ...boardWithIds(), judgmentNotes: [note] };
    const live = { ...boardWithIds(), judgmentNotes: [{ ...replacement }] };
    const restored = restoreDeletion(live, before, { kind: 'note', id: note.id });
    expect(restored).toBe(live);
    expect(restored.judgmentNotes).toEqual([replacement]);
  });

  it('P1-11 · restoring the board before a Vault link addition removes the link', () => {
    const base = boardWithIds();
    const linked = addVaultLinkItem(base, 'Test.md', { x: 0, y: 0 }).board;
    expect(linked.items).toMatchObject([{ vaultLink: { path: 'Test.md' } }]);
    expect(restoreSnapshotWithPins(linked, base).items).toEqual([]);
  });

  it('P1-11 · keeps the Inbox pin and a valid board when snapshot text has the same ID', () => {
    const base = boardWithIds();
    const clip = pin('text-1');
    const live = promoteInboxItemToBoard([clip], base, clip.id, { x: 10, y: 20 }).board;
    const snapshot = addFreeText(base, { id: 'text-1', x: 0, y: 0, text: 'Hello' }).board;
    expect(snapshot.texts).toMatchObject([{ id: clip.id }]);
    expect(validateBoardDocument(live)).toBe(true);
    expect(validateBoardDocument(snapshot)).toBe(true);
    const merged = restoreSnapshotWithPins(live, snapshot);
    expect(merged.items).toMatchObject([clip]);
    expect.soft(merged.texts?.some(t => t.id === clip.id) ?? false).toBe(false);
    expect.soft(validateBoardDocument(merged)).toBe(true);
  });
});

describe('P2-04 · memory retained by history on a 5,000-card board', () => {
  function largeBoard(version: number) {
    const board = boardWithIds(...Array.from({ length: 5_000 }, (_, i) => `c-${version}-${i}`));
    board.connections = board.items.slice(1).map((item, i) => ({
      id: `edge-${i}`, fromId: board.items[i].id, toId: item.id,
    }));
    board.texts = board.items.map(item => ({ ...caption, id: 'text-' + item.id, text: item.title }));
    return board;
  }

  function snapshot(entry: WorkspaceUndoEntry | BoardRedoEntry | null) {
    if (entry?.kind !== 'board-snapshot') throw new Error('Expected a board snapshot');
    return 'before' in entry ? entry.before : entry.after;
  }

  // Count each retained card, edge or text once, even when multiple levels share it.
  function retainedRows(boards: BoardDocument[]) {
    const rows = new Set<object>();
    for (const board of boards) {
      for (const collection of [board.items, board.connections, board.texts ?? []]) {
        for (const row of collection) rows.add(row);
      }
    }
    return rows.size;
  }

  it.each(['Undo', 'Redo'])('bounds %s storage for 51 independent snapshots and keeps the newest', direction => {
    let undo: WorkspaceUndoEntry[] = [];
    let redo: BoardRedoEntry[] = [];
    for (let i = 0; i < 51; i++) {
      const board = largeBoard(i);
      const entry = { kind: 'board-snapshot' as const, boardId: board.id, label: String(i) };
      if (direction === 'Undo') undo = pushUndoEntry(undo, { ...entry, before: board });
      else redo = pushRedoEntry(redo, { ...entry, after: board });
    }
    const boards = (direction === 'Undo' ? undo : redo).map(snapshot);
    expect(boards.length).toBeGreaterThan(0);
    expect(boards.map(b => b.items[0].id)).toEqual(
      Array.from({ length: boards.length }, (_, i) => `c-${51 - boards.length + i}-0`),
    );
    const newest = boards.at(-1)!;
    expect(validateBoardDocument(newest)).toBe(true);
    expect([newest.items.length, newest.connections.length, newest.texts?.length]).toEqual([5_000, 4_999, 5_000]);
    expect(retainedRows(boards)).toBeLessThan(100_000);
  });

  it('replays all 50 single-card moves without retaining 50 complete copies', () => {
    let board = largeBoard(0);
    let stack: WorkspaceUndoEntry[] = [];
    for (let step = 1; step <= 50; step++) {
      // Independent inputs ensure any sharing comes from history, not the fixture.
      stack = pushUndoEntry(stack, {
        kind: 'board-snapshot', boardId: board.id, label: 'Moved card', before: structuredClone(board),
      });
      board = moveNode(board, 'c-0-0', step, 0);
    }
    expect(board.items[0].x).toBe(50);
    expect(stack.length).toBe(50);
    const retained = retainedRows(stack.map(snapshot));
    for (let x = 49; x >= 0; x--) {
      const { entry, nextStack } = popUndoForBoard(stack, board.id);
      const previous = snapshot(entry);
      expect(previous.items[0].x).toBe(x);
      expect(previous.items.length).toBe(5_000);
      stack = nextStack;
    }
    expect(retained).toBeLessThan(100_000);
  });
});
