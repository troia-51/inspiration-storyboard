import { describe, expect, it } from 'vitest';
import {
  addFreeText, clampFreeTextFontSize, computeCornerResize, deleteFreeText, estimateFreeTextBounds,
  moveFreeText, normalizeFreeTextContent, resizeFreeText, updateFreeText,
} from '../src/core/freeText';
import { buildPublicSnapshot } from '../src/core/publishFilter';
import {
  addAINote, addConnection, addJudgmentNote, addStroke, addVaultLinkItem, deleteNode,
  promoteInboxItemToBoard, restoreStrokes,
} from '../src/core/store';
import {
  parseBoardFromMarkdown, serializeAndValidateBoardToMarkdown, serializeBoardToMarkdown,
} from '../src/core/storyboardMarkdown';
import {
  isCanvasTextItem, validateBoardDocument, type BoardDocument, type CanvasTextItem,
} from '../src/core/types';
import {
  canRedoForBoard, clearRedoForBoard, latestRedoForBoard, MAX_UNDO_HISTORY, popRedoForBoard,
  pushRedoEntry, reconcileDeletedPositions, restoreDeletion, type BoardRedoEntry,
} from '../src/core/undoHistory';
import {
  INITIAL_INTERACTION_STATE, resolveCanvasShortcut, workspaceInteractionReducer,
} from '../src/core/workspaceOverlay';
import { boardWithIds, memoryVault, site } from './propertyFixtures';

const caption: CanvasTextItem = {
  id: 'caption', x: -43.125, y: 87.625, text: '第一幕\n  雨後的香港', fontSize: 26.5, color: '#252323',
};
const title: CanvasTextItem = { id: 'title', x: 10, y: 20, text: '片頭', fontSize: 32 };
const end = { ...title, id: 'end', text: '片尾', color: 'navy' };

function mixedBoard(): BoardDocument {
  return {
    ...boardWithIds('card'),
    aiNotes: [{ id: 'ai', x: 2, y: 3, width: 200, breakdown: {
      sourceKind: 'other', keyTakeaway: 'Focus', tradeoff: 'Time', whenToUse: 'Now',
    } }],
    judgmentNotes: [{ id: 'margin', x: 4, y: 5, width: 260, text: '留意光線' }],
    connections: [{ id: 'edge', fromId: 'card', toId: 'ai' }],
    strokes: [{ id: 'ink', points: [[10, 10], [20, 20]] }],
    texts: [caption],
  };
}

describe('canvas text validation', () => {
  it('accepts optional text collections and inclusive size and content limits', () => {
    expect(validateBoardDocument(boardWithIds())).toBe(true);
    expect(validateBoardDocument({ ...boardWithIds(), texts: [] })).toBe(true);
    expect(validateBoardDocument(mixedBoard())).toBe(true);
    for (const item of [title, caption, { ...caption, fontSize: 10, color: 'navy' },
      { ...caption, fontSize: 320, text: '字'.repeat(4000), color: 'rgb(0 0 0 / 50%)' }]) {
      expect(isCanvasTextItem(item)).toBe(true);
      expect(validateBoardDocument({ ...boardWithIds(), texts: [item] })).toBe(true);
    }
  });

  it('rejects malformed rows, empty content, unsafe colors, invalid geometry and sparse arrays', () => {
    const board = boardWithIds();
    for (const texts of [null, {}, 'text', Array(1), [null]]) {
      expect(validateBoardDocument({ ...board, texts })).toBe(false);
    }
    for (const patch of [
      { id: '' }, { id: '../bad' }, { x: NaN }, { y: Infinity }, { x: '3' },
      { text: 4 }, { text: '' }, { text: ' \n\t　' }, { text: '字'.repeat(4001) },
      { fontSize: 9.99 }, { fontSize: 320.01 }, { fontSize: NaN }, { fontSize: '24' }, { fontSize: Infinity },
      { color: null }, { color: 'url(#paint)' }, { color: '#xyz' }, { color: 'var(--ink)' },
    ]) {
      const invalid = { ...caption, ...patch };
      expect(isCanvasTextItem(invalid)).toBe(false);
      expect(validateBoardDocument({ ...board, texts: [invalid] })).toBe(false);
    }
  });

  it.each(['card', 'ai', 'margin', 'edge', 'ink', 'caption'])('reserves the existing ID %s', id => {
    const board = mixedBoard();
    const duplicate = { ...title, id };
    expect(validateBoardDocument({ ...board, texts: [caption, duplicate] })).toBe(false);
    const result = addFreeText(board, duplicate);
    expect(result.item).toBeNull();
    expect(result.board).toBe(board);
  });

  it('reserves text IDs for future cards, notes, edges and ink without adding graph endpoints', () => {
    const board = { ...mixedBoard(), texts: [{ ...caption, id: 'edge-1' }, { ...title, id: 'stroke-1' }] };
    const clip = { ...board.items[0], id: 'edge-1' };
    const stroke = { ...board.strokes![0], id: clip.id };
    expect(promoteInboxItemToBoard([clip], board, clip.id, clip).board).toBe(board);
    expect(addAINote(board, { ...board.aiNotes[0], id: clip.id })).toBe(board);
    expect(addJudgmentNote(board, { ...board.judgmentNotes[0], id: clip.id })).toBe(board);
    expect(addStroke(board, stroke)).toBe(board);
    expect(restoreStrokes(board, [stroke])).toBe(board);
    const strokeId = addStroke(board, { points: stroke.points }).strokes?.at(-1)?.id;
    const edgeId = addConnection(board, 'ai', 'card').connections.at(-1)?.id;
    expect(strokeId).toMatch(/^stroke-[\w-]+$/);
    expect(edgeId).toMatch(/^edge-[\w-]+$/);
    expect(board.texts.map(text => text.id)).not.toContain(strokeId);
    expect(board.texts.map(text => text.id)).not.toContain(edgeId);
    expect(addConnection(board, 'card', clip.id)).toBe(board);
    expect(deleteNode(board, clip.id)).toBe(board);
    expect(validateBoardDocument({ ...board, connections: [{ id: 'bad', fromId: 'card', toId: clip.id }] })).toBe(false);
  });
});

describe('immutable free text edits', () => {
  it('normalizes line endings without trimming nonblank lines and allocates a fresh ID', () => {
    const board = boardWithIds('text-1');
    const input = { x: -1.25, y: 4.75, text: '  開場\r\n\r\n\t第二行  \r\n' };
    expect(normalizeFreeTextContent('\t \r\n　')).toBe('');
    const { board: added, item } = addFreeText(board, input);
    expect(item).toStrictEqual({
      id: expect.stringMatching(/^text-[\w-]+$/), x: -1.25, y: 4.75, text: '  開場\n\n\t第二行  \n', fontSize: 24, color: '#252323',
    });
    expect(item!.id).not.toBe(board.items[0].id);
    expect(added.texts?.[0]).toBe(item);
    expect(addFreeText(board, { ...input, id: item!.id }).board).toStrictEqual(added);
    expect(addFreeText(board, input).item!.id).not.toBe(item!.id);
    expect(board).not.toHaveProperty('texts');
    expect(deleteFreeText(added, item!.id).texts).toEqual([]);
    expect(added.texts).toHaveLength(1);
  });

  it('preserves existing precision and line endings when an unchanged edit is submitted', () => {
    const item = { ...caption, text: '第一幕\r\n第二幕', fontSize: 24.125 };
    const board = { ...boardWithIds(), texts: [item] };
    expect(updateFreeText(board, item.id, item)).toBe(board);
    expect(resizeFreeText(board, item.id, item)).toBe(board);
    expect(moveFreeText(board, item.id, 8, 9).texts).toStrictEqual([{ ...item, x: 8, y: 9 }]);
  });

  it('edits, moves, resizes and deletes only the target while keeping other collections intact', () => {
    const board = mixedBoard();
    const before = structuredClone(board);
    const added = addFreeText(board, title).board;
    const edited = updateFreeText(added, 'title', { text: '新片頭\r\n  字幕', color: 'navy' });
    const moved = moveFreeText(edited, 'title', -20.25, 9.75);
    const resized = resizeFreeText(moved, 'title', { x: 7, y: 12, fontSize: 42.56 });
    expect(added.texts?.[1].text).toBe('片頭');
    expect(edited.texts?.[1]).toMatchObject({ text: '新片頭\n  字幕', color: 'navy', x: 10, y: 20 });
    expect(moved.texts?.[1]).toMatchObject({ x: -20.25, y: 9.75, fontSize: 32 });
    expect(resized.texts?.[1]).toMatchObject({ x: 7, y: 12, fontSize: 42.6, text: '新片頭\n  字幕', color: 'navy' });
    expect(updateFreeText(resized, 'title', { color: undefined }).texts?.[1]).not.toHaveProperty('color');
    expect(deleteFreeText(resized, 'title')).toStrictEqual(before);
    expect(board).toStrictEqual(before);
    for (const changed of [added, edited, moved, resized]) {
      expect(validateBoardDocument(changed)).toBe(true);
      expect(changed.texts?.[0]).toBe(caption);
      expect(changed.strokes).toBe(board.strokes);
      expect(changed.judgmentNotes).toBe(board.judgmentNotes);
    }
  });

  it('rejects invalid edits atomically and preserves identity on missing or unchanged targets', () => {
    const board = mixedBoard();
    for (const patch of [{ text: '' }, { text: ' \n\t' }, { text: 'x'.repeat(4001) },
      { fontSize: NaN }, { fontSize: Infinity }, { x: Infinity }, { y: NaN }, { color: 'url(#paint)' }]) {
      const result = addFreeText(board, { ...title, ...patch });
      expect(result.board).toBe(board);
      expect(result.item).toBeNull();
      expect(updateFreeText(board, caption.id, { x: 99, ...patch })).toBe(board);
    }
    expect(updateFreeText(board, caption.id, {})).toBe(board);
    expect(updateFreeText(board, caption.id, { text: '第一幕\r\n  雨後的香港' })).toBe(board);
    expect(moveFreeText(board, caption.id, caption.x, caption.y)).toBe(board);
    expect(resizeFreeText(board, caption.id, caption)).toBe(board);
    for (const original of [board, boardWithIds()]) {
      expect(updateFreeText(original, 'absent', { text: 'x' })).toBe(original);
      expect(moveFreeText(original, 'absent', 10, 20)).toBe(original);
      expect(resizeFreeText(original, 'absent', title)).toBe(original);
      expect(deleteFreeText(original, 'absent')).toBe(original);
    }
  });
});

describe('world-space text geometry', () => {
  const box = { x: 10, y: -20, width: 120, height: 50 };

  it.each([
    ['nw', 130, 30, -1, -1],
    ['ne', 10, 30, 1, -1],
    ['sw', 130, -20, -1, 1],
    ['se', 10, -20, 1, 1],
  ] as const)('pins the opposite corner for %s at every zoom, including beyond both limits',
    (corner, anchorX, anchorY, dirX, dirY) => {
      for (const [scale, fontSize] of [[0.5, 20], [1.5, 60], [-1, 10], [0.1, 10], [10, 320]]) {
        // A component perpendicular to the diagonal must have no effect on the result.
        const worldX = anchorX + dirX * 120 * scale - dirY * 10;
        const worldY = anchorY + dirY * 50 * scale + dirX * 24;
        for (const zoom of [0.25, 1, 2.5]) {
          const clientX = 320 + worldX * zoom;
          const clientY = 240 + worldY * zoom;
          const next = computeCornerResize(box, corner, [(clientX - 320) / zoom, (clientY - 240) / zoom], 40);
          expect(next.fontSize).toBe(fontSize);
          const ratio = next.fontSize / 40;
          expect(next.x + (dirX < 0 ? box.width * ratio : 0)).toBe(anchorX);
          expect(next.y + (dirY < 0 ? box.height * ratio : 0)).toBe(anchorY);
        }
      }
    });

  it.each([
    ['nw', -1, -1], ['ne', 1, -1], ['sw', -1, 1], ['se', 1, 1],
  ] as const)('pins the center when scaling %s down, up and past the size limits', (corner, dirX, dirY) => {
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    for (const [scale, fontSize] of [[0.8, 16], [1.5, 30], [0.1, 10], [20, 320]]) {
      // Include pointer motion perpendicular to the half-diagonal.
      const next = computeCornerResize(box, corner, [
        cx + dirX * 60 * scale - dirY * 5,
        cy + dirY * 25 * scale + dirX * 12,
      ], 20, { fromCenter: true });
      expect(next.fontSize).toBe(fontSize);
      const ratio = fontSize / 20;
      expect(next.x + box.width * ratio / 2).toBeCloseTo(cx);
      expect(next.y + box.height * ratio / 2).toBeCloseTo(cy);
    }
  });

  it('uses the rounded font size to place the box and handles a box with no diagonal', () => {
    expect(clampFreeTextFontSize(-10)).toBe(10);
    expect(clampFreeTextFontSize(23.86)).toBe(23.9);
    expect(clampFreeTextFontSize(201)).toBe(201);
    expect(clampFreeTextFontSize(321)).toBe(320);
    expect(computeCornerResize({ x: 10, y: 5, width: 100, height: 40 }, 'nw', [-13.4, -4.36], 24))
      .toEqual({ x: -13.3, y: -4.3, fontSize: 29.6 });
    expect(computeCornerResize({ x: 3, y: 4, width: 0, height: 0 }, 'ne', [100, 100], 24))
      .toEqual({ x: 3, y: 4, fontSize: 24 });
  });

  it('estimates the widest line, including CJK width, blank lines and proportional font changes', () => {
    const ascii = estimateFreeTextBounds({ ...title, text: 'ab' });
    const wide = estimateFreeTextBounds(title);
    const multiline = estimateFreeTextBounds({ ...title, text: 'a\r\n片頭\n\n' });
    expect(wide.width).toBeGreaterThan(ascii.width);
    expect(multiline).toEqual({ x: title.x, y: title.y, width: wide.width, height: 4 * title.fontSize * 1.32 });
    const larger = estimateFreeTextBounds({ ...title, fontSize: 64 });
    expect(larger.width).toBe(wide.width * 2);
    expect(larger.height).toBe(wide.height * 2);
  });
});

describe('canvas text persistence', () => {
  it('indexes text after Margin Notes and round-trips the exact Board Data through Markdown', () => {
    const { board } = addVaultLinkItem(mixedBoard(), 'Notes/光線.md', { x: 0, y: 0 }, 'today');
    board.texts = [caption, title];
    const markdown = serializeAndValidateBoardToMarkdown(board);
    expect(markdown).toContain('## Margin Notes\n- 留意光線\n\n## Canvas Text\n- 第一幕   雨後的香港\n- 片頭\n\n## Linked Files');
    expect(markdown.indexOf('## Canvas Text')).toBeLessThan(markdown.indexOf('## Embedded Files'));
    const parsed = parseBoardFromMarkdown(markdown);
    if (!parsed.ok) throw Error(parsed.error);
    expect(parsed.board).toStrictEqual(board);
    expect(validateBoardDocument(parsed.board)).toBe(true);
    expect(serializeAndValidateBoardToMarkdown(parsed.board)).toBe(markdown);
  });

  it('rejects invalid text on both validated write and read', () => {
    const board = { ...mixedBoard(), texts: [{ ...caption, text: ' ' }] };
    expect(() => serializeAndValidateBoardToMarkdown(board)).toThrow(/validation/);
    expect(parseBoardFromMarkdown(serializeBoardToMarkdown(board))).toMatchObject({ ok: false });
  });

  it('omits the index for missing or empty texts and preserves the distinction in Markdown and public data', () => {
    for (const board of [boardWithIds(), { ...boardWithIds(), texts: [] }]) {
      const markdown = serializeAndValidateBoardToMarkdown(board);
      expect(markdown).not.toContain('## Canvas Text');
      const parsed = parseBoardFromMarkdown(markdown);
      if (!parsed.ok) throw Error(parsed.error);
      expect(parsed.board).toStrictEqual(board);
      const published = buildPublicSnapshot(site, [board]).snapshot.boards[0];
      if (board.texts === undefined) expect(published).not.toHaveProperty('texts');
      else expect(published.texts).toStrictEqual([]);
    }
  });

  it('merges concurrent additions, edits and moves by ID across VaultAdapter panes', async () => {
    const path = 'Storyboard/Desk.storyboard.md';
    const { pane, files } = memoryVault(path, { ...mixedBoard(), texts: [title, caption] });
    const [writer, mover, creator] = [pane(), pane(), pane()];
    const [a, b, c] = await Promise.all([writer.loadWorkspace(), mover.loadWorkspace(), creator.loadWorkspace()]);
    await Promise.all([
      writer.saveBoard(updateFreeText(a.boards[0], 'title', { text: '序章' })),
      mover.saveBoard(moveFreeText(b.boards[0], 'caption', 11.25, -13)),
      creator.saveBoard(addFreeText(c.boards[0], end).board),
    ]);
    const saved = parseBoardFromMarkdown(files.get(path)!);
    if (!saved.ok) throw Error(saved.error);
    expect(saved.board.texts).toStrictEqual([{ ...title, text: '序章' }, { ...caption, x: 11.25, y: -13 }, end]);
    expect(saved.board.judgmentNotes).toEqual(mixedBoard().judgmentNotes);
  });

  it('merges first additions on a legacy board and reports conflicting changes to the same text', async () => {
    const { pane } = memoryVault('Storyboard/Desk.storyboard.md', boardWithIds());
    const first = pane();
    const second = pane();
    const a = (await first.loadWorkspace()).boards[0];
    const b = (await second.loadWorkspace()).boards[0];
    await first.saveBoard(addFreeText(a, caption).board);
    const both = await second.saveBoard(addFreeText(b, title).board);
    expect(both.texts?.map(item => item.id)).toEqual(['caption', 'title']);
    const reloaded = (await first.loadWorkspace()).boards[0];
    await first.saveBoard(updateFreeText(reloaded, 'title', { text: 'A' }));
    await expect(second.saveBoard(updateFreeText(both, 'title', { text: 'B' }))).rejects.toThrow(/texts\.title\.text/);
    expect((await pane().loadWorkspace()).boards[0].texts?.[1].text).toBe('A');
  });

  it('publishes only text fields, separately from Margin Notes and strokes, on published boards', () => {
    const board = mixedBoard();
    const local = { ...caption, privateData: 'local' };
    board.texts = [local, title];
    const draft = { ...boardWithIds(), id: 'draft', slug: 'draft', published: false, texts: [end] };
    const { snapshot } = buildPublicSnapshot(site, [board, draft]);
    expect(snapshot.boards).toHaveLength(1);
    const published = snapshot.boards[0];
    expect(published.texts).toStrictEqual([caption, title]);
    expect(published.texts?.[0]).not.toBe(local);
    expect(published.judgmentNotes).toEqual(board.judgmentNotes);
    expect(published.strokes).toEqual(board.strokes);
    expect(validateBoardDocument(published)).toBe(true);
  });
});

describe('canvas shortcuts', () => {
  const canvas = { editable: true, isEditingText: false, overlayKind: 'none' } as const;
  const undo = { key: 'z', metaKey: true };
  const redo = [
    { key: 'Z', metaKey: true, shiftKey: true },
    { key: 'z', ctrlKey: true, shiftKey: true },
    { key: 'y', ctrlKey: true },
  ];

  it('toggles text only in editable mode and leaves modified T to the host', () => {
    const command = resolveCanvasShortcut({ key: 'T' }, canvas);
    expect(command).toStrictEqual({ kind: 'action', action: { type: 'TOGGLE_TOOL', tool: 'text', editable: true } });
    if (command?.kind !== 'action') throw Error('Expected a tool action');
    const active = workspaceInteractionReducer(INITIAL_INTERACTION_STATE, command.action);
    expect(active.tool).toBe('text');
    expect(workspaceInteractionReducer(active, command.action).tool).toBe('select');
    expect(resolveCanvasShortcut({ key: 't' }, { ...canvas, editable: false })).toBeNull();
    for (const modifier of ['shiftKey', 'metaKey', 'ctrlKey', 'altKey']) {
      expect(resolveCanvasShortcut({ key: 't', [modifier]: true }, canvas)).toBeNull();
    }
  });

  it('routes undo and redo only on the editable canvas and leaves Cmd+Y and Ctrl+Shift+Y alone', () => {
    expect(resolveCanvasShortcut(undo, canvas)).toEqual({ kind: 'undo-stroke' });
    for (const event of redo) expect(resolveCanvasShortcut(event, canvas)).toEqual({ kind: 'redo-board' });
    for (const event of [undo, ...redo]) {
      expect(resolveCanvasShortcut(event, { ...canvas, editable: false })).toBeNull();
      expect(resolveCanvasShortcut(event, { ...canvas, overlayKind: 'inbox' })).toBeNull();
    }
    expect(resolveCanvasShortcut({ key: 'y', metaKey: true }, canvas)).toBeNull();
    expect(resolveCanvasShortcut({ key: 'y', ctrlKey: true, shiftKey: true }, canvas)).toBeNull();
  });

  it('leaves editing and composition to the text input, including Escape during composition', () => {
    const typing = { ...canvas, isEditingText: true };
    const events = [...Array.from('tvhporlekai', key => ({ key })), undo, ...redo];
    for (const event of events) expect(resolveCanvasShortcut(event, typing)).toBeNull();
    expect(resolveCanvasShortcut({ key: 'Escape' }, typing))
      .toEqual({ kind: 'action', action: { type: 'ESCAPE', isEditingText: true } });
    for (const event of [...events, { key: 'Escape' }]) {
      expect(resolveCanvasShortcut({ ...event, isComposing: true }, canvas)).toBeNull();
      expect(resolveCanvasShortcut({ ...event, keyCode: 229 }, canvas)).toBeNull();
    }
  });
});

describe('canvas text history', () => {
  const before = { ...mixedBoard(), texts: [title, caption, end] };
  const deleted = { kind: 'text', id: caption.id } as const;

  it('restores a cloned text at its original position while retaining live edits and additions', () => {
    const liveTitle = { ...title, x: -400 };
    const extra = { ...caption, id: 'other' };
    const live = { ...before, texts: [liveTitle, end, extra] };
    const restored = restoreDeletion(live, before, deleted);
    expect(restored.texts).toStrictEqual([liveTitle, caption, end, extra]);
    expect(restored.texts?.[0]).toBe(liveTitle);
    expect(restored.texts?.[1]).not.toBe(caption);
    expect(restored.strokes).toBe(live.strokes);
    expect(restored.judgmentNotes).toBe(live.judgmentNotes);
    expect(live.texts).toEqual([liveTitle, end, extra]);
    expect(restoreDeletion(restored, before, deleted)).toBe(restored);
    const legacy = boardWithIds();
    expect(restoreDeletion(legacy, before, deleted).texts).toStrictEqual([caption]);
    expect(restoreDeletion(legacy, legacy, deleted)).toBe(legacy);
  });

  it('skips restore if another drawable took the ID and protects new text from a restored card or edge', () => {
    const live = mixedBoard();
    for (const id of ['card', 'ai', 'margin', 'edge', 'ink', 'caption']) {
      const original = { ...boardWithIds(), texts: [{ ...title, id }] };
      expect(restoreDeletion(live, original, { kind: 'text', id })).toBe(live);
    }
    const withoutCard = deleteNode(before, 'card');
    const taken = addFreeText(withoutCard, { ...caption, id: 'card' }).board;
    expect(restoreDeletion(taken, before, { kind: 'card', id: 'card' })).toBe(taken);
    const edgeTaken = addFreeText(withoutCard, { ...caption, id: 'edge' }).board;
    const restored = restoreDeletion(edgeTaken, before, { kind: 'card', id: 'card' });
    expect(restored.connections).toEqual([]);
    expect(validateBoardDocument(restored)).toBe(true);
    expect(restoreDeletion(restored, before, { kind: 'connection', id: 'edge' })).toBe(restored);
  });

  it('reconciles an exact appended inverse without materializing texts on legacy boards', () => {
    const legacy = boardWithIds();
    expect(reconcileDeletedPositions(legacy, legacy).board).not.toHaveProperty('texts');
    const removed = reconcileDeletedPositions(before, deleteFreeText(before, caption.id));
    const append = (item: CanvasTextItem) => reconcileDeletedPositions(
      removed.board, { ...removed.board, texts: [title, end, item] }, removed.positions,
    );
    expect(append(caption).board.texts).toStrictEqual(before.texts);
    const different = { ...caption, text: '新片段' };
    expect(append(different).board.texts).toStrictEqual([title, end, different]);
  });

  function redo(boardId: string, label: string): BoardRedoEntry {
    return { kind: 'board-snapshot', boardId, label, after: { ...before, id: boardId } };
  }

  it('pops the latest matching snapshot and clears only the chosen board without mutating history', () => {
    const first = redo('a', 'Add');
    const second = redo('a', 'Move');
    const other = redo('b', 'Resize');
    const previous = [first, second];
    const stack = pushRedoEntry(previous, other);
    expect(previous).toEqual([first, second]);
    expect(canRedoForBoard(stack, 'a')).toBe(true);
    expect(canRedoForBoard(stack, null)).toBe(false);
    expect(latestRedoForBoard(stack, 'a')).toBe(second);
    expect(popRedoForBoard(stack, 'a')).toEqual({ entry: second, nextStack: [first, other] });
    expect(popRedoForBoard(stack, 'missing')).toEqual({ entry: null, nextStack: stack });
    const cleared = clearRedoForBoard(stack, 'a');
    expect(cleared).toEqual([other]);
    expect(canRedoForBoard(cleared, 'a')).toBe(false);
    expect(latestRedoForBoard(cleared, 'b')).toBe(other);
    expect(stack).toEqual([first, second, other]);
  });

  it('evicts the oldest redo snapshot at the shared history limit', () => {
    const entries = Array.from({ length: MAX_UNDO_HISTORY }, (_, i) => redo('a', String(i)));
    const latest = redo('b', 'Edit');
    expect(pushRedoEntry(entries, latest)).toEqual([...entries.slice(1), latest]);
    expect(pushRedoEntry(entries, latest, 2)).toEqual([entries.at(-1), latest]);
  });
});
