import { describe, expect, it, vi } from 'vitest';
import { allocateUniqueStoryboardPath, formatStoryboardTimestampName } from '../src/core/projects';
import { addVaultLinkItem } from '../src/core/store';
import { parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import { createObsidianVaultAdapter } from '../src/obsidian/vaultAdapter';
import { boardWithIds, memoryVault } from './propertyFixtures';

describe('Storyboard filenames', () => {
  it('formats the local date and time to the second with filename-safe separators', () => {
    const date = new Date(2026, 0, 2, 3, 4, 5, 987);
    expect(formatStoryboardTimestampName(date)).toBe('Storyboard 2026-01-02 03.04.05');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59));
      expect(formatStoryboardTimestampName()).toBe('Storyboard 2026-12-31 23.59.59');
    } finally {
      vi.useRealTimers();
    }
  });

  it('normalizes folders and checks each candidate in order, starting the suffix at 2', async () => {
    const exists = vi.fn(async (path: string) => !path.endsWith(' 3.storyboard.md'));
    const path = await allocateUniqueStoryboardPath('/Journal//.\\Ideas/', '  設計🚒 / 圖: *?"<>|#[]^... ', exists);
    expect(path).toBe('Journal/Ideas/設計🚒 圖 3.storyboard.md');
    expect(exists.mock.calls).toEqual([
      ['Journal/Ideas/設計🚒 圖.storyboard.md'],
      ['Journal/Ideas/設計🚒 圖 2.storyboard.md'],
      ['Journal/Ideas/設計🚒 圖 3.storyboard.md'],
    ]);
  });

  it.each(['', '/'])('supports synchronous existence checks at the Vault root %j', async folder => {
    const name = 'Storyboard 2026-01-02 03.04.05';
    const occupied = new Set([name + '.storyboard.md']);
    expect(await allocateUniqueStoryboardPath(folder, name, path => occupied.has(path))).toBe(name + ' 2.storyboard.md');
    expect(await allocateUniqueStoryboardPath(folder, 'CON', () => false)).toBe('_CON.storyboard.md');
    expect(await allocateUniqueStoryboardPath(folder, ' *? ', () => false)).toBe('Storyboard.storyboard.md');
  });

  it.each([
    ['../Journal', 'Desk'], ['A\\..\\B', 'Desk'], ['Journal', '..'], ['', 'A/../B'], ['/', '..\\Desk'],
  ])('rejects traversal in %j / %j before consulting the Vault', async (folder, stem) => {
    const exists = vi.fn(() => false);
    await expect(allocateUniqueStoryboardPath(folder, stem, exists)).rejects.toThrow(/invalid/i);
    expect(exists).not.toHaveBeenCalled();
  });

  it.each(['C:\\Notes', '/D:/Vault', 'Art/ .. /Drafts'])('rejects non-Vault folder %j before allocation', async folder => {
    const exists = vi.fn(() => false);
    await expect(allocateUniqueStoryboardPath(folder, 'Desk', exists)).rejects.toThrow(/invalid/i);
    expect(exists).not.toHaveBeenCalled();
  });
});

const path = 'Journal/2026/Desk.storyboard.md';
const siblingPath = 'Storyboard/Sibling.storyboard.md';
const conflict = '<<<<<<< HEAD\nlocal\n=======\nremote\n>>>>>>> sync\n';

function singleVault(filePath = path, board = boardWithIds()) {
  const { host, files } = memoryVault(filePath, board);
  // A copy can legitimately have the same ID and slug as the open file.
  files.set(siblingPath, serializeBoardToMarkdown({ ...board, title: 'Sibling' }));
  host.getMarkdownFiles = vi.fn(() => { throw new Error('Unexpected Vault scan'); });
  host.listProjectFolders = vi.fn(() => { throw new Error('Unexpected project scan'); });
  const subscribe = vi.fn(host.subscribeVaultRename!);
  host.subscribeVaultRename = subscribe;
  function renameFolder(from: string, to: string) {
    for (const [name, raw] of [...files]) {
      if (!name.startsWith(from + '/')) continue;
      files.delete(name);
      files.set(to + name.slice(from.length), raw);
    }
    subscribe.mock.calls[0][0](from, to);
  }
  return { host, files, board, renameFolder };
}

describe('single-file Vault adapter', () => {
  it.each([path, 'Desk.storyboard.md', 'Storyboard/Film/Desk.storyboard.md'])(
    'reads only %s, even with an extra file and a duplicate board ID', async filePath => {
      const { host, files, board } = singleVault(filePath);
      files.set('Storyboard/Broken.storyboard.md', conflict);
      const lookup = vi.spyOn(host, 'getFileByPath');
      const read = vi.spyOn(host, 'readFile');
      const adapter = createObsidianVaultAdapter(host, {
        singleFilePath: '/./' + filePath, extraFilePath: siblingPath,
      });
      expect((await adapter.loadWorkspace()).boards).toEqual([board]);
      expect(adapter.getCorruptBoards()).toEqual([]);
      expect(adapter.getBoardFilePath(board.id)).toBe(filePath);
      expect(adapter.getBoardIdForFilePath(siblingPath)).toBeNull();
      adapter.listProjects();
      expect(lookup.mock.calls).toEqual([[filePath]]);
      expect(read.mock.calls).toEqual([[{ path: filePath }]]);
      expect(host.getMarkdownFiles).not.toHaveBeenCalled();
      expect(host.listProjectFolders).not.toHaveBeenCalled();
    },
  );

  it('keeps two open tabs independent even if their files share an ID', async () => {
    const { host, board } = singleVault();
    const first = createObsidianVaultAdapter(host, { singleFilePath: path });
    const second = createObsidianVaultAdapter(host, { singleFilePath: siblingPath });
    await Promise.all([first.saveBoard({ ...board, title: 'First' }), second.saveBoard({ ...board, title: 'Second' })]);
    expect((await first.loadWorkspace()).boards.map(b => b.title)).toEqual(['First']);
    expect((await second.loadWorkspace()).boards.map(b => b.title)).toEqual(['Second']);
  });

  it('clears a missing board on reload and never creates a fallback file for a stale save', async () => {
    const { host, files, board } = singleVault();
    const adapter = createObsidianVaultAdapter(host, { singleFilePath: path });
    await adapter.loadWorkspace();
    files.delete(path);
    expect((await adapter.loadWorkspace()).boards).toEqual([]);
    expect(adapter.getBoardFilePath(board.id)).toBeNull();
    expect(adapter.getCorruptBoards()).toEqual([]);
    await expect(adapter.saveBoard(board)).rejects.toThrow();
    await expect(adapter.createBoard({ title: 'Other', slug: 'other' })).rejects.toThrow();
    expect(host.getMarkdownFiles).not.toHaveBeenCalled();
    expect([...files.keys()]).toEqual([siblingPath]);
  });

  it('saves, captures, promotes and demotes while preserving notes, frontmatter and siblings', async () => {
    const { host, files, board } = singleVault();
    const originalSibling = files.get(siblingPath);
    files.set(path, serializeBoardToMarkdown(board, { userNotes: 'My notes', customFrontmatterLines: ['author: Sam'] }));
    const text = '<title>Preview</title>';
    host.requestUrl = async () => ({
      status: 200, headers: { 'Content-Type': 'text/html' }, text, arrayBuffer: new TextEncoder().encode(text).buffer,
    });
    const adapter = createObsidianVaultAdapter(host, { singleFilePath: path });
    await adapter.saveBoard({ ...board, title: 'Edited' });
    const preview = await adapter.captureUrl('https://example.org/post');
    const image = await adapter.pasteImage({
      dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
      caption: 'Reference',
    });
    expect(preview.title).toBe('Preview');
    expect(image.screenshotData?.imageAsset).toMatch(/\.png$/);
    expect(host.createBinary).toHaveBeenCalledTimes(1);
    expect(host.getSettings().inbox).toEqual([image, preview]);
    const promoted = await adapter.promoteInbox(image.id, board.id, 12, 34);
    expect(promoted.inbox).toEqual([preview]);
    expect(parseBoardFromMarkdown(files.get(path)!)).toMatchObject({
      ok: true, board: { title: 'Edited', items: [{ id: image.id, x: 12, y: 34 }] },
      userNotes: 'My notes', customFrontmatter: ['author: Sam'],
    });
    await adapter.demoteToInbox(image.id, board.id);
    const { boards, inbox } = await adapter.loadWorkspace();
    expect(boards).toMatchObject([{ title: 'Edited', items: [] }]);
    expect(inbox).toEqual([image, preview]);
    expect(files.get(siblingPath)).toBe(originalSibling);
  });

  it('uses the new path for Markdown and dropped files without a rename subscription', async () => {
    const { host, board } = singleVault();
    const next = 'Moved.storyboard.md';
    const note = 'Notes/Reference.md';
    host.subscribeVaultRename = undefined;
    host.onOpenAsMarkdown = vi.fn();
    host.pickVaultFile = vi.fn(async () => note);
    host.resolveDroppedVaultFiles = vi.fn(() => [note]);
    host.openVaultFile = vi.fn();
    const adapter = createObsidianVaultAdapter(host, { singleFilePath: path });
    await adapter.loadWorkspace();
    await host.renameFile!({ path }, next);
    adapter.setSingleFilePath!('/./' + next);
    expect(adapter.getBoardIdForFilePath(path)).toBeNull();
    expect(adapter.getBoardIdForFilePath(next)).toBe(board.id);
    adapter.openAsMarkdown(board.id);
    expect(host.onOpenAsMarkdown).toHaveBeenCalledWith(next);
    expect(await adapter.pickVaultFile!()).toBe(note);
    expect(adapter.resolveDroppedVaultFiles!(null, board.id)).toEqual([note]);
    expect(host.resolveDroppedVaultFiles).toHaveBeenCalledWith(null, next);
    await adapter.openVaultFile!(note);
    expect(host.openVaultFile).toHaveBeenCalledWith(note);
    expect(adapter.vaultFileExists(path)).toBe(false);
    expect(adapter.vaultFileExists(next)).toBe(true);
    const saved = await adapter.saveBoard({ ...board, title: 'Moved' });
    expect((await adapter.loadWorkspace()).boards).toEqual([saved]);
  });

  it('follows file and ancestor renames before notifying subscribers, including linked cards', async () => {
    const linked = addVaultLinkItem(boardWithIds(), 'Journal/Ref.md', { x: 1, y: 2 }).board;
    const { host, board, renameFolder } = singleVault(path, linked);
    const adapter = createObsidianVaultAdapter(host, { singleFilePath: path });
    await adapter.loadWorkspace();
    const observed: (string | null)[] = [];
    const stop = adapter.subscribeVaultRename!(() => observed.push(adapter.getBoardFilePath(board.id)));
    const renamed = 'Journal/2026/Cut.storyboard.md';
    const moved = 'Archive/Journal/2026/Cut.storyboard.md';
    await host.renameFile!({ path }, renamed);
    expect((await adapter.loadWorkspace()).boards).toEqual([board]);
    renameFolder('Jour', 'Other');
    renameFolder('Journal', 'Archive/Journal');
    expect(observed).toEqual([renamed, renamed, moved]);
    expect(adapter.getBoardIdForFilePath(renamed)).toBeNull();
    const saved = await adapter.saveBoard({ ...board, title: 'After move' });
    expect(saved.items[0].vaultLink?.path).toBe('Archive/Journal/Ref.md');
    expect((await adapter.loadWorkspace()).boards).toEqual([saved]);
    expect(adapter.getBoardFilePath(board.id)).toBe(moved);
    stop();
  });

  it('discards a stale read when FileView reports a move before the Vault event', async () => {
    const { host, files, board } = singleVault();
    const next = 'Drafts/Desk.storyboard.md';
    const adapter = createObsidianVaultAdapter(host, { singleFilePath: path });
    const stop = adapter.subscribeVaultRename!(vi.fn());
    vi.spyOn(host, 'readFile').mockImplementationOnce(async file => {
      const stale = files.get(file.path)!;
      adapter.setSingleFilePath!(next);
      await host.renameFile!(file, next);
      files.set(next, serializeBoardToMarkdown({ ...board, title: 'Current' }));
      return stale;
    });
    expect((await adapter.loadWorkspace()).boards.map(b => b.title)).toEqual(['Current']);
    expect(adapter.getBoardFilePath(board.id)).toBe(next);
    stop();
  });

  it.each(['Journal', 'Notes'])('keeps links renamed under %s while the first read is pending', async from => {
    const linked = addVaultLinkItem(boardWithIds(), from + '/畫面 🚒.md', { x: 1, y: 2 }).board;
    const { host, files, renameFolder } = singleVault(path, linked);
    const adapter = createObsidianVaultAdapter(host, { singleFilePath: path });
    const stop = adapter.subscribeVaultRename!(vi.fn());
    vi.spyOn(host, 'readFile').mockImplementationOnce(async file => {
      const raw = files.get(file.path)!;
      renameFolder(from, 'Drafts');
      renameFolder('Drafts', 'Archive');
      return raw;
    });
    const [loaded] = (await adapter.loadWorkspace()).boards;
    const next = from === 'Journal' ? 'Archive/2026/Desk.storyboard.md' : path;
    expect(adapter.getBoardFilePath(loaded.id)).toBe(next);
    expect(loaded.items[0].vaultLink?.path).toBe('Archive/畫面 🚒.md');
    const [reloaded] = (await adapter.loadWorkspace()).boards;
    await adapter.saveBoard({ ...reloaded, title: 'Updated' });
    expect(files.get(next)).toContain('[[Archive/畫面 🚒.md]]');
    expect(host.getMarkdownFiles).not.toHaveBeenCalled();
    stop();
  });

  it('keeps a custom mixed-case filename when moving a single file between projects', async () => {
    const name = '分鏡 🚒.STORYBOARD.md';
    const { host, files, board } = singleVault(name);
    const adapter = createObsidianVaultAdapter(host, { singleFilePath: name });
    const raw = files.get(name);
    const next = 'Storyboard/Film/' + name;
    expect(await adapter.moveBoardToProject(board.id, './Film')).toBe(next);
    expect(files.get(next)).toBe(raw);
    expect(files.has(name)).toBe(false);
    expect((await adapter.loadWorkspace()).boards).toEqual([board]);
    expect(adapter.getBoardFilePath(board.id)).toBe(next);
  });

  it('does not renumber its own collision suffix when the same title is submitted twice', async () => {
    const { host, files, board } = singleVault();
    const adapter = createObsidianVaultAdapter(host, { singleFilePath: path });
    const occupied = 'Journal/2026/Scene.storyboard.md';
    files.set(occupied, 'Other draft');
    const move = vi.spyOn(host, 'renameFile');
    for (let i = 0; i < 2; i++) {
      await adapter.renameBoardFile(board.id, 'Scene');
      expect(adapter.getBoardFilePath(board.id)).toBe('Journal/2026/Scene 2.storyboard.md');
    }
    expect(move).toHaveBeenCalledOnce();
    expect(files.get(occupied)).toBe('Other draft');
  });

  it('restores a trashed file at its moved path without overwriting a replacement or allocating a sibling', async () => {
    const linked = addVaultLinkItem(boardWithIds(), 'Journal/Ref.md', { x: 1, y: 2 }).board;
    const { host, files, board, renameFolder } = singleVault(path, linked);
    const adapter = createObsidianVaultAdapter(host, { singleFilePath: path });
    const stop = adapter.subscribeVaultRename!(vi.fn());
    await adapter.deleteBoard(board.id);
    renameFolder('Journal', 'Archive');
    const next = 'Archive/2026/Desk.storyboard.md';
    expect(adapter.getLastDeletedBoard(board.id)?.items[0].vaultLink?.path).toBe('Archive/Ref.md');
    files.set(next, 'Replacement');
    await expect(adapter.restoreBoard(board)).rejects.toThrow();
    expect(files.get(next)).toBe('Replacement');
    files.delete(next);
    const restored = await adapter.restoreBoard(board);
    expect(restored.items[0].vaultLink?.path).toBe('Archive/Ref.md');
    expect(adapter.getBoardFilePath(board.id)).toBe(next);
    expect((await adapter.loadWorkspace()).boards).toEqual([restored]);
    expect([...files.keys()]).toEqual([siblingPath, next]);
    stop();
  });

  it.each([{ raw: 'Broken data', conflictDetected: false }, { raw: conflict, conflictDetected: true }])(
    'keeps a damaged file read-only through moves and clears its notice after repair (conflict $conflictDetected)',
    async ({ raw, conflictDetected }) => {
      const { host, files, board } = singleVault();
      files.set(path, raw);
      const onCorruptBoards = vi.fn();
      const adapter = createObsidianVaultAdapter(host, { singleFilePath: path, onCorruptBoards });
      const stop = adapter.subscribeVaultRename!(vi.fn());
      expect((await adapter.loadWorkspace()).boards).toEqual([]);
      expect(adapter.getCorruptBoards()).toEqual([{ filePath: path, conflictDetected, error: expect.any(String) }]);
      expect(onCorruptBoards).toHaveBeenLastCalledWith(adapter.getCorruptBoards());
      const next = 'Repair.storyboard.md';
      await host.renameFile!({ path }, next);
      expect(adapter.getCorruptBoards()[0].filePath).toBe(next);
      expect(onCorruptBoards).toHaveBeenLastCalledWith(adapter.getCorruptBoards());
      stop();
      await host.renameFile!({ path: next }, path);
      adapter.setSingleFilePath!(path);
      expect(adapter.getCorruptBoards()[0].filePath).toBe(path);
      await expect(adapter.saveBoard(board)).rejects.toThrow();
      expect(files.get(path)).toBe(raw);
      expect(files.size).toBe(2);
      expect(host.getMarkdownFiles).not.toHaveBeenCalled();
      files.set(path, serializeBoardToMarkdown(board));
      expect((await adapter.loadWorkspace()).boards).toEqual([board]);
      expect(adapter.getCorruptBoards()).toEqual([]);
      expect(onCorruptBoards).toHaveBeenLastCalledWith([]);
      await adapter.saveBoard({ ...board, title: 'Recovered' });
    },
  );
});
