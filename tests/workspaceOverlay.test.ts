import { describe, expect, it } from 'vitest';
import { createBoard } from '../src/core/store';
import type { BoardDocument } from '../src/core/types';
import {
  getBackdropVariant, getEvidenceTarget, getNoteTarget, hasActiveOverlay, INITIAL_INTERACTION_STATE as initial,
  isEditOnlyTool, reconcileInteractionState as reconcile, resolveCanvasShortcut as shortcut,
  workspaceInteractionReducer as reduce,
} from '../src/core/workspaceOverlay';
import type {
  CanvasShortcutCommand, OverlaySurface, WorkspaceInteractionAction, WorkspaceInteractionState,
} from '../src/core/workspaceOverlay';

const target = { boardId: 'ideas', itemId: 'post' };
const evidence: OverlaySurface = { kind: 'evidence', target };
const pink = { boardId: 'ideas', noteKind: 'judgment', noteId: 'take' } as const;
const note: OverlaySurface = { kind: 'note', target: pink };
const panels: OverlaySurface[] = [evidence, note, { kind: 'inbox' }, { kind: 'new-board' }];
const connecting: WorkspaceInteractionState = { ...initial, tool: 'connect', connectFromId: 'post' };
const editTools = ['pen', 'stamp', 'connect'] as const;

describe('exclusive workspace overlays', () => {
  it('starts on the canvas with no evidence or connection selected', () => {
    expect(initial).toStrictEqual({ overlay: { kind: 'none' }, tool: 'select', connectFromId: null });
    expect(hasActiveOverlay(initial)).toBe(false);
    expect(getEvidenceTarget(initial)).toBeNull();
    expect(getBackdropVariant(initial.overlay)).toBe('none');
  });

  it.each([
    [evidence, 'frosted-paper'],
    [note, 'frosted-paper'],
    [{ kind: 'inbox' }, 'soft-scrim'],
    [{ kind: 'new-board' }, 'transparent'],
  ] as const)('identifies %o and its backdrop', (overlay, backdrop) => {
    const state = { ...initial, overlay };
    expect(hasActiveOverlay(state)).toBe(true);
    expect(getEvidenceTarget(state)).toEqual(overlay.kind === 'evidence' ? target : null);
    expect(getNoteTarget(state)).toEqual(overlay.kind === 'note' ? pink : null);
    expect(getBackdropVariant(overlay)).toBe(backdrop);
  });

  const openings: [WorkspaceInteractionAction, OverlaySurface][] = [
    [{ type: 'OPEN_NOTE', ...pink }, note],
    [{ type: 'OPEN_EVIDENCE', ...target }, evidence],
    [{ type: 'JUMP_TO_CARD', ...target }, evidence],
    [{ type: 'OPEN_INBOX' }, { kind: 'inbox' }],
    [{ type: 'TOGGLE_INBOX' }, { kind: 'inbox' }],
    [{ type: 'TOGGLE_NEW_BOARD' }, { kind: 'new-board' }],
  ];

  it.each(openings)('%o replaces every other panel and leaves pan active', (action, expected) => {
    for (const overlay of panels) {
      if (overlay.kind === expected.kind) continue;
      const state = { ...initial, overlay, tool: 'pan' } as const;
      expect(reduce(state, action)).toStrictEqual({ ...state, overlay: expected });
    }
  });

  it.each(openings)('%o cancels editing and any pending connection', (action, overlay) => {
    for (const tool of editTools) {
      const state = tool === 'connect' ? connecting : { ...initial, tool };
      expect(reduce(state, action)).toStrictEqual({ ...initial, overlay });
    }
  });

  it('retargets evidence without keeping the previous card or drawer', () => {
    const inbox = reduce(initial, { type: 'OPEN_INBOX' });
    const first = reduce(inbox, { type: 'JUMP_TO_CARD', ...target });
    const second = reduce(first, { type: 'OPEN_EVIDENCE', boardId: 'next', itemId: 'pin' });
    expect(getEvidenceTarget(first)).toEqual(target);
    expect(getEvidenceTarget(second)).toEqual({ boardId: 'next', itemId: 'pin' });
    expect(reduce(second, { type: 'CLOSE_OVERLAY' })).toEqual(initial);
  });

  it('keeps the panel open on a second OPEN_INBOX', () => {
    const state = reduce(initial, { type: 'OPEN_INBOX' });
    expect(reduce(state, { type: 'OPEN_INBOX' })).toEqual(state);
  });

  it.each(['TOGGLE_INBOX', 'TOGGLE_NEW_BOARD'] as const)(
    'closes the matching panel on a second %s', type => {
      const state = reduce(initial, { type });
      expect(reduce(state, { type })).toEqual(initial);
    });

  it.each(['OPEN_INBOX', 'TOGGLE_INBOX', 'TOGGLE_NEW_BOARD'] as const)(
    'ignores %s entirely in read-only mode', type => {
      for (const state of [connecting, { ...initial, overlay: evidence }]) {
        expect(reduce(state, { type, editable: false })).toBe(state);
      }
    });

  it.each(['CLOSE_OVERLAY', 'BACKDROP_CLICK'] as const)('%s dismisses just the visible panel', type => {
    const pan = { ...initial, tool: 'pan' } as const;
    for (const overlay of panels) expect(reduce({ ...pan, overlay }, { type })).toEqual(pan);
    expect(reduce(connecting, { type })).toBe(connecting);
  });

  it('focuses the canvas after promotion unless the caller keeps the inbox open', () => {
    const inbox = reduce({ ...initial, tool: 'pan' }, { type: 'OPEN_INBOX', editable: true });
    expect(reduce(inbox, { type: 'PROMOTE_INBOX_ITEM' })).toEqual(initial);
    expect(reduce(inbox, { type: 'PROMOTE_INBOX_ITEM', focusOnCanvas: true })).toEqual(initial);
    expect(reduce(inbox, { type: 'PROMOTE_INBOX_ITEM', focusOnCanvas: false })).toBe(inbox);
    const reading = reduce(inbox, { type: 'OPEN_EVIDENCE', ...target });
    expect(reduce(reading, { type: 'PROMOTE_INBOX_ITEM' })).toBe(reading);
  });
});

describe('Escape, board switches and node deletion', () => {
  it('closes a note only when that note is removed from the matching board', () => {
    const state = { ...initial, overlay: note };
    const remove = { type: 'DELETE_NODE', boardId: pink.boardId, nodeId: pink.noteId } as const;
    expect(reduce(state, { ...remove, boardId: 'elsewhere' })).toBe(state);
    expect(reduce(state, { ...remove, nodeId: 'post' })).toBe(state);
    expect(reduce(state, remove)).toEqual(initial);
  });

  it('consumes one layer per Escape in priority order', () => {
    const escape = { type: 'ESCAPE' } as const;
    const dismissed = reduce({ ...connecting, overlay: evidence }, escape);
    expect(dismissed).toEqual(connecting);
    const cancelled = reduce(dismissed, escape);
    expect(cancelled).toEqual({ ...initial, tool: 'connect' });
    expect(reduce(cancelled, escape)).toEqual(initial);
    expect(reduce(initial, escape)).toBe(initial);
    for (const tool of ['pan', 'pen', 'stamp'] as const) {
      expect(reduce({ ...initial, tool }, escape)).toEqual(initial);
    }
  });

  it('leaves Escape to text editing except in the new-board form', () => {
    const escape = { type: 'ESCAPE', isEditingText: true } as const;
    expect(reduce(connecting, escape)).toBe(connecting);
    for (const overlay of panels) {
      const state = { ...initial, overlay };
      if (overlay.kind === 'new-board') expect(reduce(state, escape)).toEqual(initial);
      else expect(reduce(state, escape)).toBe(state);
    }
  });

  it('only keeps the inbox across an explicit keepDrawer switch', () => {
    const change = { type: 'SWITCH_BOARD', boardId: 'other' } as const;
    for (const overlay of panels) {
      const state = { ...initial, overlay };
      expect(reduce(state, change)).toEqual(initial);
      expect(reduce(state, { ...change, keepDrawer: false })).toEqual(initial);
      const keep = overlay.kind === 'inbox';
      expect(reduce(state, { ...change, keepDrawer: true })).toEqual(keep ? state : initial);
    }
    expect(reduce(connecting, { ...change, keepDrawer: true })).toEqual({ ...initial, tool: 'connect' });
  });

  it('matches evidence by board and item, and the connection source independently by node ID', () => {
    const remove = { type: 'DELETE_NODE', boardId: 'ideas', nodeId: 'post' } as const;
    const state = { ...initial, overlay: evidence };
    expect(reduce(state, { ...remove, boardId: 'other' })).toBe(state);
    expect(reduce(state, { ...remove, nodeId: 'other' })).toBe(state);
    expect(reduce(state, remove)).toEqual(initial);
    expect(reduce(connecting, { ...remove, nodeId: 'other' })).toBe(connecting);
    expect(reduce(connecting, { ...remove, boardId: 'other' })).toEqual({ ...initial, tool: 'connect' });
    expect(reduce({ ...connecting, overlay: evidence }, remove)).toEqual({ ...initial, tool: 'connect' });
  });
});

describe('tool selection and connections', () => {
  it.each(editTools)('restricts %s to editors without disturbing the current panel', tool => {
    expect(isEditOnlyTool(tool)).toBe(true);
    const state = { ...initial, overlay: evidence };
    for (const type of ['SET_TOOL', 'TOGGLE_TOOL'] as const) {
      expect(reduce(state, { type, tool, editable: false })).toBe(state);
      expect(reduce(state, { type, tool, editable: true })).toEqual({ ...initial, tool });
    }
  });

  it.each(['select', 'pan'] as const)('allows read-only users to select %s', tool => {
    expect(isEditOnlyTool(tool)).toBe(false);
    for (const overlay of panels) {
      expect(reduce({ ...initial, overlay }, { type: 'SET_TOOL', tool, editable: false }))
        .toEqual({ ...initial, tool });
    }
  });

  it.each(['pan', ...editTools] as const)('toggles %s back to select and clears stale sources', tool => {
    const toggle = { type: 'TOGGLE_TOOL', tool } as const;
    const selected = reduce({ ...initial, overlay: evidence }, toggle);
    expect(selected).toEqual({ ...initial, tool });
    expect(reduce(selected, toggle)).toEqual(initial);
    expect(reduce(connecting, toggle)).toEqual(tool === 'connect' ? initial : selected);
  });

  it('retains the pending source only when staying in connect mode', () => {
    const connect = { type: 'SET_TOOL', tool: 'connect' } as const;
    const ready = reduce(initial, connect);
    const pending = reduce(ready, { type: 'SET_CONNECT_FROM', nodeId: 'post' });
    expect(pending).toEqual(connecting);
    expect(reduce(pending, connect)).toEqual(connecting);
    expect(reduce(pending, { type: 'SET_CONNECT_FROM', nodeId: null })).toEqual(ready);
    expect(reduce(pending, { type: 'COMPLETE_CONNECTION' })).toEqual(initial);
    for (const tool of ['select', 'pan', 'pen', 'stamp'] as const) {
      expect(reduce(pending, { type: 'SET_TOOL', tool })).toEqual({ ...initial, tool });
    }
  });
});

describe('reconciling board data and permissions', () => {
  const board: BoardDocument = {
    ...createBoard({ slug: 'ideas', title: 'Ideas', updatedAt: '2026-12-01' }),
    items: [{
      id: 'post', sourceKind: 'other', title: 'Reference', tags: [], createdAt: '2026-12-01',
      x: 1, y: 2, width: 300, verdict: 'none',
    }],
  };
  const other = { ...board, id: 'other' };
  const state = { ...initial, overlay: evidence };

  it('requires the same board, kind and note ID even in read-only mode', () => {
    const position = { id: pink.noteId, x: 10, y: 20, width: 300 };
    const withNote = { ...board, judgmentNotes: [{ ...position, text: 'My note' }] };
    for (const editable of [true, false]) {
      const open = reduce(initial, { type: 'OPEN_NOTE', ...pink });
      expect(reconcile(open, [withNote], editable)).toBe(open);
      expect(reconcile(open, [board, { ...withNote, id: other.id }], editable)).toEqual(initial);
      const ai = reduce(open, { type: 'OPEN_NOTE', ...pink, noteKind: 'ai' });
      expect(reconcile(ai, [withNote], editable)).toEqual(initial);
      expect(reconcile(ai, [{ ...board, aiNotes: [{ ...position, breakdown: {
        sourceKind: 'other', keyTakeaway: 'A', tradeoff: 'B', whenToUse: 'C',
      } }] }], editable)).toBe(ai);
    }
  });

  it('requires the item to exist on the exact board, even if another board reuses the ID', () => {
    const deleted = { ...board, items: [], judgmentNotes: [{ id: 'post', text: '', x: 0, y: 0, width: 10 }] };
    for (const editable of [true, false]) {
      expect(reconcile(state, [other, board], editable)).toBe(state);
      expect(reconcile(state, [other, deleted], editable)).toEqual(initial);
      expect(reconcile(state, [other], editable)).toEqual(initial);
      expect(reconcile(state, [], editable)).toEqual(initial);
    }
  });

  it('drops private panels and edit tools together when edit access is lost', () => {
    for (const overlay of [{ kind: 'inbox' }, { kind: 'new-board' }] as const) {
      const pan = { ...initial, tool: 'pan', overlay } as const;
      expect(reconcile(pan, [], true)).toBe(pan);
      expect(reconcile(pan, [], false)).toEqual({ ...initial, tool: 'pan' });
      for (const tool of editTools) {
        expect(reconcile({ ...connecting, tool, overlay }, [], false)).toEqual(initial);
      }
    }
    expect(reconcile(connecting, [board], true)).toBe(connecting);
    expect(reconcile(connecting, [board], false)).toEqual(initial);
    expect(reconcile({ ...connecting, overlay: evidence }, [], false)).toEqual(initial);
    expect(reconcile(initial, [], false)).toBe(initial);
  });
});

describe('canvas shortcuts', () => {
  const canvas = { editable: true, isEditingText: false, overlayKind: 'none' } as const;
  const reading = { ...canvas, editable: false };
  const typing = { ...canvas, isEditingText: true };

  it('forwards Escape and the actual text-editing flag to the reducer', () => {
    for (const isEditingText of [true, false]) {
      expect(shortcut({ key: 'Escape' }, { ...reading, overlayKind: 'new-board', isEditingText }))
        .toStrictEqual({ kind: 'action', action: { type: 'ESCAPE', isEditingText } });
    }
  });

  it.each(['metaKey', 'ctrlKey'] as const)('resolves fit, undo and redo commands with %s', modifier => {
    const chord = { [modifier]: true };
    expect(shortcut({ ...chord, key: '0' }, { ...reading, overlayKind: 'evidence' })).toEqual({ kind: 'fit-board' });
    for (const key of ['z', 'Z']) {
      const undo = { ...chord, key };
      expect(shortcut(undo, canvas)).toEqual({ kind: 'undo-stroke' });
      expect(shortcut({ ...undo, shiftKey: true }, canvas)).toEqual({ kind: 'redo-board' });
      expect(shortcut(undo, reading)).toBeNull();
      for (const { kind } of panels) expect(shortcut(undo, { ...canvas, overlayKind: kind })).toBeNull();
    }
    for (const key of ['0', 'z']) {
      expect(shortcut({ ...chord, key }, typing)).toBeNull();
      expect(shortcut({ key }, canvas)).toBeNull();
    }
  });

  it.each(['metaKey', 'ctrlKey'] as const)('requires edit access and no Shift for %s + N', modifier => {
    for (const key of ['n', 'N']) {
      const chord = { key, [modifier]: true };
      for (const overlayKind of ['none', 'inbox', 'evidence', 'new-board'] as const) {
        const context = { ...canvas, overlayKind };
        expect(shortcut(chord, context)).toStrictEqual({ kind: 'add-pink-note' });
        expect(shortcut({ ...chord, shiftKey: true }, context)).toBeNull();
        expect(shortcut(chord, { ...context, editable: false })).toBeNull();
        expect(shortcut(chord, { ...context, isEditingText: true })).toBeNull();
      }
    }
  });

  it.each(['n', 'N'])('leaves bare %s, Shift+N and Alt+N alone', key => {
    for (const context of [canvas, reading, typing, { ...canvas, overlayKind: 'inbox' } as const]) {
      expect(shortcut({ key }, context)).toBeNull();
      expect(shortcut({ key, shiftKey: true }, context)).toBeNull();
      expect(shortcut({ key, altKey: true }, context)).toBeNull();
    }
  });

  const letters: [string, CanvasShortcutCommand, boolean][] = [
    ['v', { kind: 'action', action: { type: 'SET_TOOL', tool: 'select' } }, false],
    ['h', { kind: 'action', action: { type: 'SET_TOOL', tool: 'pan' } }, false],
    ['p', { kind: 'action', action: { type: 'TOGGLE_TOOL', tool: 'pen', editable: true } }, true],
    ['k', { kind: 'action', action: { type: 'TOGGLE_TOOL', tool: 'stamp', editable: true } }, true],
    ['a', { kind: 'action', action: { type: 'TOGGLE_TOOL', tool: 'connect', editable: true } }, true],
    ['i', { kind: 'action', action: { type: 'TOGGLE_INBOX', editable: true } }, true],
  ];
  it.each(letters)('maps both cases of %s and respects edit access', (letter, command, editOnly) => {
    for (const key of [letter, letter.toUpperCase()]) {
      expect(shortcut({ key }, canvas)).toStrictEqual(command);
      expect(shortcut({ key }, { ...canvas, overlayKind: 'evidence' })).toStrictEqual(command);
      expect(shortcut({ key }, reading)).toStrictEqual(editOnly ? null : command);
    }
  });

  it.each([
    ['f', false, { kind: 'focus-frame', direction: 1 }],
    ['F', false, { kind: 'focus-frame', direction: 1 }],
    ['f', true, { kind: 'focus-frame', direction: -1 }],
    ['F', true, { kind: 'focus-frame', direction: -1 }],
    ['+', true, { kind: 'zoom', delta: 0.1 }],
    ['=', false, { kind: 'zoom', delta: 0.1 }],
    ['-', false, { kind: 'zoom', delta: -0.1 }],
  ] as const)('limits %s (shift %s) to the unobstructed canvas', (key, shiftKey, command) => {
    const event = { key, shiftKey };
    expect(shortcut(event, reading)).toEqual(command);
    for (const { kind } of panels) expect(shortcut(event, { ...canvas, overlayKind: kind })).toBeNull();
  });

  it('does not capture typing, modified single keys or unrelated keys', () => {
    for (const key of 'vhpkaif+=-') {
      expect(shortcut({ key }, typing)).toBeNull();
      for (const modifier of ['metaKey', 'ctrlKey', 'altKey']) {
        expect(shortcut({ key, [modifier]: true }, canvas)).toBeNull();
      }
    }
    for (const key of ['x', 'Delete', 'Tab', 'ArrowLeft']) expect(shortcut({ key }, canvas)).toBeNull();
  });
});
