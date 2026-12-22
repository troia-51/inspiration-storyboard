import { describe, expect, it } from 'vitest';
import { addFreeText, deleteFreeText } from '../src/core/freeText';
import { buildPublicSnapshot } from '../src/core/publishFilter';
import {
  addAINote, addConnection, addJudgmentNote, addStroke, addVaultLinkItem, deleteConnection,
  deleteNode, deleteStroke, updateItem, updateJudgmentNote,
} from '../src/core/store';
import { parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import { isRecord, isValidId, type BoardDocument, type CanvasItem } from '../src/core/types';
import { reconcileDeletedPositions, restoreDeletion, restoreDeletionDetailed } from '../src/core/undoHistory';
import { boardWithIds, memoryVault, site } from './propertyFixtures';

const path = 'Storyboard/Desk.storyboard.md';
const origin = { x: 0, y: 0 };
const breakdown = { sourceKind: 'other', keyTakeaway: 'Idea', tradeoff: 'Time', whenToUse: 'Now' } as const;

function readDisk(files: Map<string, string>) {
  const parsed = parseBoardFromMarkdown(files.get(path)!);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.board;
}

async function twoPanes(initial: BoardDocument) {
  const { pane, files } = memoryVault(path, initial);
  async function open() {
    const adapter = pane();
    const { boards } = await adapter.loadWorkspace();
    expect(boards).toHaveLength(1);
    return { board: boards[0], saveBoard: (edit: BoardDocument) => adapter.saveBoard(edit) };
  }
  const [peer, local] = await Promise.all([open(), open()]);

  async function expectLocalRejection(edit: BoardDocument, reason: 'conflict' | 'invalid' = 'conflict') {
    const before = files.get(path);
    const [result] = await Promise.allSettled([local.saveBoard(edit)]);
    expect.soft(result.status, 'saveBoard').toBe('rejected');
    if (result.status === 'rejected') {
      expect(result.reason).toBeInstanceOf(Error);
      if (reason === 'conflict') expect(result.reason.message).toMatch(/conflict/i);
    }
    expect.soft(files.get(path), 'Markdown must stay unchanged').toBe(before);
  }

  return { peer, local, disk: () => readDisk(files), expectLocalRejection };
}

describe('P0-04 R2-01 · private Vault notes', () => {
  const secret = 'TOP_SECRET_PRIVATE';

  describe.each(['judgmentNotes', 'aiNotes'] as const)('%s', collection => {
    function addPrivateNote(board: BoardDocument, sourceItemId: string) {
      const note = { ...origin, id: 'n', sourceItemId };
      return collection === 'judgmentNotes'
        ? addJudgmentNote(board, { ...note, text: secret })
        : addAINote(board, { ...note, commentary: secret, breakdown });
    }

    it.each([
      ['peer', 'reparents'], ['local', 'reparents'], ['peer', 'creates'], ['local', 'creates'],
    ])('%s %s n on fileB while the other pane deletes fileB', async (writer, action) => {
      const board = boardWithIds('fileA', 'fileB');
      board.items[0].vaultLink = { path: 'A.md' };
      board.items[1].vaultLink = { path: 'B.md' };
      const initial = action === 'creates' ? board : addPrivateNote(board, 'fileA');
      const { peer, local, disk, expectLocalRejection } = await twoPanes(initial);
      const [author, remover] = writer === 'peer' ? [peer, local] : [local, peer];
      // Change just the source so a new connection cannot trigger the conflict instead.
      const linked = action === 'creates' ? addPrivateNote(author.board, 'fileB') : {
        ...author.board, [collection]: author.board[collection].map(note => ({ ...note, sourceItemId: 'fileB' })),
      };
      expect(linked[collection]).toMatchObject([{ id: 'n', sourceItemId: 'fileB' }]);
      const deleted = deleteNode(remover.board, 'fileB');
      await peer.saveBoard(writer === 'peer' ? linked : deleted);
      await expectLocalRejection(writer === 'peer' ? deleted : linked);

      const saved = disk();
      const expectedSources = writer === 'peer' ? ['fileB'] : action === 'creates' ? [] : ['fileA'];
      expect.soft(saved[collection].map(note => note.sourceItemId)).toEqual(expectedSources);
      const { snapshot } = buildPublicSnapshot(site, [saved]);
      expect.soft(snapshot.boards[0][collection]).toHaveLength(0);
      expect(JSON.stringify(snapshot)).not.toContain(secret);
    });
  });
});

describe('P0-19 PERS-17 · fresh canvas IDs', () => {
  type Collection = 'judgmentNotes' | 'aiNotes' | 'items' | 'texts' | 'connections' | 'strokes';
  const cycles: [string, Collection, (board: BoardDocument) => BoardDocument, typeof deleteNode][] = [
    ['addJudgmentNote', 'judgmentNotes', b => addJudgmentNote(b, { ...origin, text: 'Note' }), deleteNode],
    ['addAINote', 'aiNotes', b => addAINote(b, { ...origin, breakdown }), deleteNode],
    ['addVaultLinkItem', 'items', b => addVaultLinkItem(b, 'A.md', origin).board, deleteNode],
    ['addFreeText', 'texts', b => addFreeText(b, { ...origin, text: 'A' }).board, deleteFreeText],
    ['addConnection', 'connections', b => addConnection(b, 'c', 'd'), deleteConnection],
    ['addStroke', 'strokes', b => addStroke(b, { points: [[0, 0], [1, 1]] }), deleteStroke],
  ];

  it.each(cycles)('%s gives each creation a new valid ID', (_, collection, add, remove) => {
    let board = boardWithIds('c', 'd');
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const next = add(board);
      expect(next[collection]).toHaveLength((board[collection]?.length ?? 0) + 1);
      const id = next[collection]!.at(-1)!.id;
      expect(isValidId(id)).toBe(true);
      ids.push(id);
      board = remove(next, id);
      expect(board[collection]?.some(row => row.id === id)).not.toBe(true);
    }
    expect(new Set(ids).size, 'distinct IDs').toBe(ids.length);
  });

  it('rejects a stale edit without overwriting the replacement note', async () => {
    const initial = addJudgmentNote(boardWithIds(), { ...origin, text: 'Draft' });
    const { peer, local, disk, expectLocalRejection } = await twoPanes(initial);
    const oldId = local.board.judgmentNotes[0].id;
    const deleted = await peer.saveBoard(deleteNode(peer.board, oldId));
    // Same initial text, different location. A text-vs-text conflict would hide ID reuse.
    const replacement = addJudgmentNote(deleted, { x: 10, y: 0, text: 'Draft' });
    const [fresh] = replacement.judgmentNotes;
    expect(isValidId(fresh.id)).toBe(true);
    expect.soft(fresh.id).not.toBe(oldId);
    await peer.saveBoard(replacement);
    await expectLocalRejection(updateJudgmentNote(local.board, oldId, 'old-secret'));
    expect(disk().judgmentNotes.map(note => note.text)).toEqual(['Draft']);
  });
});

describe('P0-20 PERS-18 · deleted connection endpoints', () => {
  it.each([
    ['peer', 'adds'], ['local', 'adds'], ['peer', 'changes d → n to'], ['local', 'changes d → n to'],
  ])('%s %s c → n while the other pane deletes c', async (writer, action) => {
    const board = addJudgmentNote(boardWithIds('c', 'd'), { ...origin, id: 'n', text: 'Note' });
    const initial = action === 'adds' ? board : addConnection(board, 'd', 'n');
    const { peer, local, disk, expectLocalRejection } = await twoPanes(initial);
    const [author, remover] = writer === 'peer' ? [peer, local] : [local, peer];
    const linked = action === 'adds' ? addConnection(author.board, 'c', 'n', 'ONLY_LABEL') : {
      ...author.board, connections: [{ ...author.board.connections[0], fromId: 'c', label: 'ONLY_LABEL' }],
    };
    expect(linked.connections).toMatchObject([{ fromId: 'c', toId: 'n', label: 'ONLY_LABEL' }]);
    const deleted = deleteNode(remover.board, 'c');
    await peer.saveBoard(writer === 'peer' ? linked : deleted);
    await expectLocalRejection(writer === 'peer' ? deleted : linked);
    expect(disk().connections).toEqual(writer === 'peer' ? linked.connections : deleted.connections);
  });
});

describe('P1-03 PERS-19 · concurrent card order', () => {
  function reorder(board: BoardDocument, ...ids: string[]) {
    return { ...board, items: ids.map(id => board.items.find(item => item.id === id)!) };
  }

  it('rejects incompatible reorders and keeps the first order', async () => {
    const { peer, local, disk, expectLocalRejection } = await twoPanes(boardWithIds('c', 'd', 'e'));
    await peer.saveBoard(reorder(peer.board, 'c', 'e', 'd'));
    await expectLocalRejection(reorder(local.board, 'd', 'c', 'e'));
    expect(disk().items.map(item => item.id)).toEqual(['c', 'e', 'd']);
  });

  it('accepts identical reorders', async () => {
    const { peer, local, disk } = await twoPanes(boardWithIds('c', 'd', 'e'));
    await peer.saveBoard(reorder(peer.board, 'e', 'd', 'c'));
    await local.saveBoard(reorder(local.board, 'e', 'd', 'c'));
    expect(disk().items.map(item => item.id)).toEqual(['e', 'd', 'c']);
  });

  it.each(['peer', 'local'])('keeps the %s reorder and the other title edit', async writer => {
    const { peer, local, disk } = await twoPanes(boardWithIds('c', 'd', 'e'));
    const edit = (board: BoardDocument, pane: string) => pane === writer
      ? reorder(board, 'e', 'd', 'c') : updateItem(board, 'c', { title: 'Edited' });
    await peer.saveBoard(edit(peer.board, 'peer'));
    await local.saveBoard(edit(local.board, 'local'));
    expect(disk().items.map(({ id, title }) => [id, title])).toEqual([['e', 'e'], ['d', 'd'], ['c', 'Edited']]);
  });
});

describe('P1-09 CORE-10 · undo after replacing a Vault card', () => {
  it.each(['restoreDeletion', 'restoreDeletionDetailed'])('%s restores the note without linking it to B.md', method => {
    const a = addVaultLinkItem(boardWithIds(), 'A.md', origin);
    const cardId = a.item!.id;
    const withNote = addJudgmentNote(a.board, { ...origin, sourceItemId: cardId, text: 'Original' });
    const noteId = withNote.judgmentNotes[0].id;
    const withEdge = addConnection(withNote, cardId, noteId);
    expect(withEdge.connections).toHaveLength(1);
    const deleted = deleteNode(deleteNode(withEdge, noteId), cardId);
    const b = addVaultLinkItem(deleted, 'B.md', origin);
    expect.soft(b.item!.id).not.toBe(cardId);
    const target = { kind: 'note', id: noteId } as const;
    const restored = method === 'restoreDeletion'
      ? restoreDeletion(b.board, withEdge, target)
      : restoreDeletionDetailed(b.board, withEdge, target).board;
    expect(restored.items).toEqual([b.item]);
    expect(restored.judgmentNotes).toMatchObject([{ id: noteId, text: 'Original' }]);
    expect.soft(restored.judgmentNotes[0].sourceItemId).toBeUndefined();
    expect(restored.connections).toEqual([]);
  });
});

describe('P1-19 CORE-23 · free text z-order', () => {
  const textA = { ...origin, text: 'A' };
  function withBothTexts() {
    const a = addFreeText(boardWithIds(), textA);
    return addFreeText(a.board, { ...origin, text: 'B' }).board;
  }

  it('keeps a newly created A above B after reconciliation', () => {
    const ab = withBothTexts();
    const deleted = deleteFreeText(ab, ab.texts![0].id);
    const hist = reconcileDeletedPositions(ab, deleted);
    const reAdded = addFreeText(deleted, textA).board;
    const { board } = reconcileDeletedPositions(deleted, reAdded, hist.positions);
    expect(board.texts?.map(item => item.text)).toEqual(['B', 'A']);
  });

  it('persists a newly created A above B through saveBoard', async () => {
    const { files, pane } = memoryVault(path, withBothTexts());
    const adapter = pane();
    const [ab] = (await adapter.loadWorkspace()).boards;
    const deleted = await adapter.saveBoard(deleteFreeText(ab, ab.texts![0].id));
    const saved = await adapter.saveBoard(addFreeText(deleted, textA).board);
    expect.soft(saved.texts?.map(item => item.text)).toEqual(['B', 'A']);
    expect(readDisk(files).texts?.map(item => item.text)).toEqual(['B', 'A']);
  });
});

describe('P1-20 R2-06 · JSON key order', () => {
  it('deletes c when only its object keys changed order on disk', async () => {
    const { files, pane } = memoryVault(path, boardWithIds('c'));
    const adapter = pane();
    const [board] = (await adapter.loadWorkspace()).boards;
    const reversed = Object.fromEntries(Object.entries(board.items[0]).reverse()) as CanvasItem;
    files.set(path, serializeBoardToMarkdown({ ...board, items: [reversed] }));
    const rewritten = readDisk(files);
    expect(rewritten).toStrictEqual(board);
    expect(Object.keys(rewritten.items[0])).toEqual(Object.keys(board.items[0]).reverse());
    await adapter.saveBoard(deleteNode(board, 'c'));
    expect(readDisk(files).items).toEqual([]);
  });
});

describe('P1-21 R2-07 · duplicate IDs before merge', () => {
  it('rejects duplicate card ID c after the peer adds d', async () => {
    const { peer, local, expectLocalRejection } = await twoPanes(boardWithIds('c'));
    const [c] = local.board.items;
    await peer.saveBoard({ ...peer.board, items: [...peer.board.items, ...boardWithIds('d').items] });
    await expectLocalRejection({
      ...local.board, items: [{ ...c, title: 'FIRST' }, { ...c, title: 'LAST' }],
    }, 'invalid');
  });

  it('rejects duplicate judgment notes after a peer adds a note', async () => {
    const initial = addJudgmentNote(boardWithIds('c'), { ...origin, id: 'n', text: 'Original' });
    const { peer, local, expectLocalRejection } = await twoPanes(initial);
    const [n] = local.board.judgmentNotes;
    await peer.saveBoard(addJudgmentNote(peer.board, { ...origin, id: 'other', text: 'Peer' }));
    await expectLocalRejection({
      ...local.board, judgmentNotes: [{ ...n, text: 'FIRST' }, { ...n, text: 'LAST' }],
    }, 'invalid');
  });

  it('rejects a local card and note sharing c even if the peer removed c', async () => {
    const { peer, local, expectLocalRejection } = await twoPanes(boardWithIds('c'));
    await peer.saveBoard({ ...peer.board, items: boardWithIds('d').items });
    await expectLocalRejection({
      ...local.board, judgmentNotes: [{ ...origin, id: 'c', width: 260, text: 'Collision' }],
    }, 'invalid');
  });
});

describe('P2-13 R2-10 · extra JSON properties', () => {
  function extraOf(board: BoardDocument) {
    if (!('extra' in board) || !isRecord(board.extra)) throw new Error('Missing extra object');
    return board.extra;
  }

  it.each(['constructor', 'toString', '__proto__'])('deletes own %s and keeps the peer edit to x', async key => {
    const extra = key === '__proto__'
      ? Object.fromEntries([['__proto__', 'custom'], ['x', 1]])
      : { constructor: 'custom', toString: 'label', x: 1 };
    const initial = { ...boardWithIds(), extra };
    const { peer, local, disk } = await twoPanes(initial);
    const theirs = { ...peer.board, extra: { ...extraOf(peer.board), x: 2 } };
    await peer.saveBoard(theirs);
    const ours = { ...local.board, extra: { ...extraOf(local.board) } };
    expect(Object.hasOwn(ours.extra, key)).toBe(true);
    delete ours.extra[key];
    const saved = await local.saveBoard(ours);
    for (const result of [saved, disk()]) {
      const merged = extraOf(result);
      expect.soft(Object.hasOwn(merged, key)).toBe(false);
      expect.soft(merged).toEqual({ ...ours.extra, x: 2 });
    }
  });
});
