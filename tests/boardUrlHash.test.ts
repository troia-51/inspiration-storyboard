// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  findBoardNode, findFreeNotePosition, openingBoard, readBoardSlugFromHash,
  syncBoardHashIfPresent, uniqueBoardSlug,
} from '../src/core/boardUrlHash';
import { createBoard } from '../src/core/store';

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('uniqueBoardSlug', () => {
  it('reserves space within 48 characters for the next available suffix', () => {
    const title = 'X'.repeat(60);
    const base = 'x'.repeat(48);
    const prefix = 'x'.repeat(46);
    expect(uniqueBoardSlug(title, [])).toBe(base);
    expect(uniqueBoardSlug(title, [base, prefix + '-2'])).toBe(prefix + '-3');
    expect(uniqueBoardSlug('  First / Draft! ', ['first-draft'])).toBe('first-draft-2');
  });

  it('falls back to a timestamp for non-ASCII titles and still avoids collisions', () => {
    vi.spyOn(Date, 'now').mockReturnValue(36);
    expect(uniqueBoardSlug('分鏡', ['board-10'])).toBe('board-10-2');
  });
});

it('opens by ID before slug, then by hash, and distinguishes fallback from a link', () => {
  const boards = [
    createBoard({ id: 'one', slug: 'two', title: 'First', updatedAt: '' }),
    createBoard({ id: 'two', slug: 'next', title: 'Second', updatedAt: '' }),
    createBoard({ id: 'three', slug: 'last', title: 'Third', updatedAt: '' }),
  ];
  window.history.replaceState(null, '', '/#board=last');
  expect(openingBoard(boards, 'two', false)).toEqual({ id: 'two', linkedId: 'two' });
  expect(openingBoard(boards, 'next', false)).toEqual({ id: 'two', linkedId: 'two' });
  expect(openingBoard(boards, 'missing', false)).toEqual({ id: 'three', linkedId: 'three' });
  expect(openingBoard(boards, undefined, true)).toEqual({ id: 'one', linkedId: null });
  expect(openingBoard([], undefined, false)).toEqual({ id: null, linkedId: null });
});

it('reads a complete board hash case-insensitively and preserves the path and query on sync', () => {
  window.history.replaceState(null, '', '/desk?q=ink#BOARD=Page-2');
  expect(readBoardSlugFromHash()).toBe('page-2');
  syncBoardHashIfPresent('next', false);
  expect(window.location.hash).toBe('#board=next');
  syncBoardHashIfPresent('first', true);
  expect(window.location.href).toMatch(/\/desk\?q=ink$/);
});

it('rejects malformed slugs and leaves unrelated or absent hashes alone', () => {
  window.history.replaceState(null, '', '/#board=bad/slug');
  expect(readBoardSlugFromHash()).toBeNull();
  for (const hash of ['', '#section']) {
    window.history.replaceState(null, '', '/' + hash);
    syncBoardHashIfPresent('next', false);
    expect(window.location.hash).toBe(hash);
  }
});

describe('board nodes', () => {
  const board = createBoard({ slug: 'desk', title: 'Desk', updatedAt: '' });
  board.items.push({ id: 'card', x: 14, y: 26, width: 120, sourceKind: 'other', title: 'Card',
    tags: [], createdAt: '', verdict: 'none' });
  board.judgmentNotes.push({ id: 'pink', x: 10, y: 20, width: 100, text: '' });
  board.aiNotes.push({ id: 'ai', x: 12, y: 23, width: 100,
    breakdown: { sourceKind: 'other', keyTakeaway: '', tradeoff: '', whenToUse: '' } });

  it('returns the original card or note, or undefined when absent', () => {
    expect(findBoardNode(board, 'card')).toBe(board.items[0]);
    expect(findBoardNode(board, 'pink')).toBe(board.judgmentNotes[0]);
    expect(findBoardNode(board, 'ai')).toBe(board.aiNotes[0]);
    expect(findBoardNode(board, 'missing')).toBeUndefined();
    expect(findBoardNode(null, 'card')).toBeUndefined();
  });

  it('rounds the origin and steps past both kinds of notes, ignoring cards', () => {
    expect(findFreeNotePosition(board, 9.8, 20.2, 2, 3)).toEqual({ x: 14, y: 26 });
  });
});
