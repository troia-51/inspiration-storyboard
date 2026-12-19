import { describe, expect, it } from 'vitest';
import { createBoard } from '../src/core/store';
import {
  canUndoForBoard,
  dropStrokeUndoEntriesForBoard,
  popUndoForBoard,
  pushUndoEntry,
  type WorkspaceUndoEntry,
} from '../src/core/undoHistory';

const updatedAt = '2026-12-19T00:00:00Z';

function makeBoard(slug: string) {
  return createBoard({ id: `id-${slug}`, slug, title: slug, published: true, updatedAt });
}

describe('undoHistory pure stack', () => {
  it('enforces max stack limit cleanly without mutating previous arrays', () => {
    const b = makeBoard('alpha');
    let stack: WorkspaceUndoEntry[] = [];
    for (let i = 0; i < 60; i += 1) {
      const prev = stack;
      stack = pushUndoEntry(stack, {
        kind: 'board-snapshot',
        boardId: b.id,
        label: `Step ${i}`,
        before: b,
      }, 5);
      expect(prev.length).toBeLessThanOrEqual(5);
    }
    expect(stack).toHaveLength(5);
    expect(stack[0]).toMatchObject({ label: 'Step 55' });
    expect(stack[4]).toMatchObject({ label: 'Step 59' });
  });

  it('scopes board-snapshot and stroke-op entries to the active board while allowing global board-delete undo', () => {
    const alpha = makeBoard('alpha');
    const beta = makeBoard('beta');
    let stack: WorkspaceUndoEntry[] = [];
    stack = pushUndoEntry(stack, { kind: 'board-snapshot', boardId: alpha.id, label: 'Deleted card', before: alpha });
    stack = pushUndoEntry(stack, { kind: 'stroke-op', boardId: beta.id });

    expect(canUndoForBoard(stack, alpha.id)).toBe(true);
    expect(canUndoForBoard(stack, beta.id)).toBe(true);
    expect(canUndoForBoard(stack, 'id-gamma')).toBe(false);

    // Popping for alpha skips beta's stroke-op and returns alpha's snapshot
    const poppedAlpha = popUndoForBoard(stack, alpha.id);
    expect(poppedAlpha.entry).toMatchObject({ kind: 'board-snapshot', boardId: alpha.id, label: 'Deleted card' });
    expect(poppedAlpha.nextStack).toHaveLength(1);
    expect(canUndoForBoard(poppedAlpha.nextStack, alpha.id)).toBe(false);

    // Pushing a global board-delete makes undo available from ANY active board
    const withDelete = pushUndoEntry(poppedAlpha.nextStack, {
      kind: 'board-delete',
      board: alpha,
      prevOrder: ['alpha', 'beta'],
      prevIndex: 0,
      label: 'Deleted "alpha"',
    });
    expect(canUndoForBoard(withDelete, 'id-gamma')).toBe(true);
    const poppedDelete = popUndoForBoard(withDelete, 'id-gamma');
    expect(poppedDelete.entry).toMatchObject({ kind: 'board-delete', prevIndex: 0 });
  });

  it('drops only stroke-op entries for a specific board when stroke history empties', () => {
    const alpha = makeBoard('alpha');
    let stack: WorkspaceUndoEntry[] = [
      { kind: 'stroke-op', boardId: alpha.id },
      { kind: 'board-snapshot', boardId: alpha.id, label: 'Moved card', before: alpha },
      { kind: 'stroke-op', boardId: 'id-beta' },
    ];
    stack = dropStrokeUndoEntriesForBoard(stack, alpha.id);
    expect(stack).toHaveLength(2);
    expect(stack[0]).toMatchObject({ kind: 'board-snapshot', boardId: alpha.id });
    expect(stack[1]).toMatchObject({ kind: 'stroke-op', boardId: 'id-beta' });
  });
});
