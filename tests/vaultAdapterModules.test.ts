import { describe, expect, it } from 'vitest';
import { addConnection, addJudgmentNote, deleteNode } from '../src/core/store';
import { reconcileDeletedPositions } from '../src/core/undoHistory';
import { createBoardLineageTracker } from '../src/obsidian/boardLineage';
import { deepEqual, mergeBoard, semanticEqual } from '../src/obsidian/boardMerge';
import { deepEqual as adapterDeepEqual } from '../src/obsidian/vaultAdapter';
import { applyLinkRenames, recordLinkRename, renameBoardIndex, type LinkRename } from '../src/obsidian/vaultLinkRenames';
import { boardWithIds } from './propertyFixtures';

describe('boardMerge', () => {
  it('preserves JSON order and null slots while merge equality ignores key order', () => {
    const a = { first: 1, missing: undefined, second: [undefined, NaN] };
    const b = { second: [null, NaN], first: 1 };
    expect(adapterDeepEqual).toBe(deepEqual);
    expect(deepEqual(a, b)).toBe(false);
    expect(semanticEqual(a, b)).toBe(true);
    expect(deepEqual(a, { first: 1, second: [null, Infinity] })).toBe(true);
    expect(semanticEqual(NaN, null)).toBe(false);
  });

  it('keeps the disk timestamp and reports the exact field of a concurrent edit', () => {
    const base = boardWithIds();
    const local = { ...base, title: 'Local', updatedAt: '2026-12-02' };
    const disk = { ...base, description: 'Peer', updatedAt: '2026-12-03' };
    expect(mergeBoard(base, local, disk)).toEqual({ ...disk, title: 'Local' });
    expect(() => mergeBoard(base, local, { ...disk, title: 'Peer' }))
      .toThrow(new Error('Conflicting storyboard edits to title. Reload before saving.'));
  });

  it('detaches a stale undo and drops its orphan edge unless the source was private', () => {
    const base = boardWithIds('card');
    const note = { id: 'note', sourceItemId: 'card', x: 0, y: 0, text: 'Restored' };
    const undo = addConnection(addJudgmentNote(base, note), 'card', 'note');
    const { positions } = reconcileDeletedPositions(undo, base);
    const disk = deleteNode(base, 'card');
    const merged = mergeBoard(base, undo, disk, positions);
    expect(merged.judgmentNotes).toMatchObject([{ id: 'note', sourceItemId: undefined }]);
    expect(merged.connections).toEqual([]);

    const items = [{ ...base.items[0], vaultLink: { path: 'Private.md' } }];
    expect(() => mergeBoard({ ...base, items }, { ...undo, items }, disk, positions))
      .toThrow(new Error('Conflicting storyboard edits to judgmentNotes.note.sourceItemId. Reload before saving.'));
  });
});

describe('vaultLinkRenames', () => {
  it('replays asset moves without redirecting a new wikilink that reused the old path', () => {
    const board = boardWithIds('note', 'image');
    board.items[0].vaultLink = { path: 'A/Note.md' };
    board.items[1].thumbnailAsset = 'A/Photo.png';
    const renames: LinkRename[] = [];
    expect(recordLinkRename(board, renames, 'A', 'B').items[0].vaultLink?.path).toBe('B/Note.md');
    board.items[1].vaultLink = { path: 'A/Note.md' };
    expect(applyLinkRenames(board, renames).items[1]).toMatchObject({
      thumbnailAsset: 'B/Photo.png', vaultLink: { path: 'A/Note.md' },
    });
  });

  it('moves live and deleted paths, preserves baselines and rekeys only matching notices', () => {
    const board = boardWithIds('card');
    board.items[0].vaultLink = { path: 'A/Card.md' };
    const live = { filePath: 'A/Live.md', linkRenames: [], lastKnownBoard: board };
    const deleted = { filePath: 'A/Sub/Gone.md', linkRenames: [], lastKnownBoard: boardWithIds(), deletedBoard: board };
    const notice = { filePath: 'A/Bad.md', error: 'bad', conflictDetected: true };
    const other = { ...notice, filePath: 'AA/Bad.md' };
    const notices = new Map([[notice.filePath, notice], [other.filePath, other]]);
    const count = renameBoardIndex(new Map([['live', live]]), notices, 'A', 'B', new Map([['gone', deleted]]));
    expect(count).toBe(1);
    expect([...notices]).toEqual([[other.filePath, other], ['B/Bad.md', { ...notice, filePath: 'B/Bad.md' }]]);
    expect([live.filePath, deleted.filePath]).toEqual(['B/Live.md', 'B/Sub/Gone.md']);
    for (const entry of [live, deleted]) {
      expect(applyLinkRenames(board, entry.linkRenames).items[0].vaultLink?.path).toBe('B/Card.md');
    }
    expect(board.items[0].vaultLink.path).toBe('A/Card.md');
  });
});

describe('boardLineage', () => {
  it('copies reused rows shallowly and inherits new rows without reparenting old ones', () => {
    const file = { path: 'Desk.md' };
    const tracker = createBoardLineageTracker({ hasFileIdentity: true, getFile: () => file });
    const base = boardWithIds('card');
    const next = structuredClone(base);
    const first = tracker.issue(base, base);
    const replacement = { ...file };
    const second = tracker.issue(base, next, replacement);
    expect(first.items[0]).toBe(base.items[0]);
    expect(second.items[0]).not.toBe(first.items[0]);
    expect(second.items[0].tags).toBe(first.items[0].tags);
    expect(tracker.baseFile(base)).toBe(file);
    expect(tracker.baseFile(next)).toBe(replacement);

    const added = boardWithIds('new').items[0];
    const items = [second.items[0], added];
    expect(tracker.inherit({ ...first, items })).toBe(base);
    expect(tracker.inherit({ ...boardWithIds(), items })).toBe(base);
    expect(tracker.inherit({ ...boardWithIds(), items: [added] })).toBe(base);
    expect(tracker.inherit({ ...boardWithIds(), items: [second.items[0]] })).toBe(next);
  });

  it('falls back to the superseded submission only for the exact object until cleared', () => {
    const tracker = createBoardLineageTracker({ hasFileIdentity: false, getFile: () => ({ path: 'Desk.md' }) });
    const ancestor = boardWithIds();
    const submitted = tracker.issue(ancestor, ancestor);
    const entry = { lastKnownBoard: boardWithIds() };
    const fresh = structuredClone(submitted);
    expect(tracker.baseFile(ancestor)).toBeUndefined();
    tracker.recordSubmission(submitted, ancestor);
    tracker.onSaveSuperseded(fresh);
    expect(tracker.submissionBase(fresh, entry).base).toBe(entry.lastKnownBoard);
    tracker.onSaveSuperseded(submitted);
    const result = tracker.submissionBase(fresh, entry);
    expect(result.ancestor).toBe(ancestor);
    expect(result.base).toBe(submitted);
    expect(tracker.supersededSubmission(submitted.id)).toBe(submitted);
    tracker.clearSubmission(submitted.id);
    expect(tracker.submissionBase(fresh, entry).base).toBe(entry.lastKnownBoard);
  });
});
