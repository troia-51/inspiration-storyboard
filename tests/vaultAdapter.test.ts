import type { App, requestUrl } from 'obsidian';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { StoryboardBoardCache } from '../src/core/storyboardBoardCache';
import { addVaultLinkItem, createBoard } from '../src/core/store';
import { parseBoardFromMarkdown, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import type { BoardDocument, InboxItem } from '../src/core/types';
import {
  createObsidianVaultAdapter, DEFAULT_OBSIDIAN_SETTINGS,
  type ObsidianStoryboardSettings, type ObsidianVaultHost, type VaultFileLike,
} from '../src/obsidian/vaultAdapter';
import { memoryVault } from './propertyFixtures';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const dataUrl = 'data:image/png;base64,' + png;
const hash = '5e3d382db4dd83d59aa5742793ad6b7903409e865c83bcbc54835049f043bc15';
const pngPath = 'Attachment transfer🚒/Storyboard/' + hash + '.png';
const timestamp = '2020-01-01T00:00:00.000Z';
const clip: InboxItem = { id: 'clip', sourceKind: 'other', title: 'Inspiration', tags: [], createdAt: timestamp };
const path = 'Storyboard/Ideas.storyboard.md';
const ideas = createBoard({ slug: 'ideas', title: 'Ideas', updatedAt: timestamp });
const other = createBoard({ slug: 'other', title: 'Other', updatedAt: timestamp });
const conflict = '<<<<<<< HEAD\nlocal\n=======\nremote\n>>>>>>> sync\n';

function vault(overrides: Partial<ObsidianStoryboardSettings> = {}) {
  let settings = structuredClone({ ...DEFAULT_OBSIDIAN_SETTINGS, ...overrides });
  const files = new Map<string, string>();
  const binaries = new Map<string, ArrayBuffer>();
  const trash = new Map<string, string>();
  const folders = new Set(['']);
  const exists = (path: string) => files.has(path) || binaries.has(path) || folders.has(path);
  function checkNewPath(path: string) {
    if (!folders.has(path.split('/').slice(0, -1).join('/'))) throw new Error('Missing folder');
    if (exists(path)) throw new Error('Path already exists');
  }
  function read(path: string) {
    const text = files.get(path);
    if (text === undefined) throw new Error('Missing file');
    return text;
  }
  function put(path: string, board: BoardDocument, userNotes = '') {
    files.set(path, serializeBoardToMarkdown(board, { userNotes }));
  }
  function parsed(path: string) {
    const result = parseBoardFromMarkdown(read(path));
    if (!result.ok) throw new Error(result.error);
    return result;
  }
  const host = {
    getSettings: () => settings,
    saveSettings: vi.fn(async (next: ObsidianStoryboardSettings) => {
      await Promise.resolve();
      settings = next;
    }),
    getMarkdownFiles: () => [...files.keys()].filter(p => /\.md$/i.test(p)).map(path => ({ path })),
    getFileByPath: (path: string) => files.has(path) ? { path } : null,
    readFile: vi.fn(async (file: VaultFileLike) => read(file.path)),
    createFile: vi.fn(async (path: string, text: string) => {
      checkNewPath(path);
      files.set(path, text);
      return { path };
    }),
    processFile: vi.fn(async (file: VaultFileLike, updater: (raw: string) => string) => {
      const next = updater(read(file.path));
      files.set(file.path, next);
      return next;
    }),
    trashFile: vi.fn(async ({ path }: VaultFileLike) => {
      trash.set(path, read(path));
      files.delete(path);
    }),
    ensureFolder: vi.fn(async (path: string) => { folders.add(path); }),
    exists: vi.fn(async (path: string) => exists(path)),
    createBinary: vi.fn(async (path: string, data: ArrayBuffer) => {
      checkNewPath(path);
      binaries.set(path, data);
      return { path };
    }),
    requestUrl: vi.fn<ObsidianVaultHost['requestUrl']>(async () => { throw new Error('Unexpected request'); }),
    getResourcePath: vi.fn((path: string) => 'app://vault/' + encodeURI(path)),
    onOpenAsMarkdown: vi.fn<(path: string) => void>(),
  } satisfies ObsidianVaultHost;
  return { host, files, binaries, trash, put, parsed };
}

describe('vault discovery and Markdown navigation', () => {
  it('keeps a live pane on its board when another pane caches a replacement at the same path', async () => {
    const { host, files } = memoryVault(path, ideas);
    host.boardCache = new StoryboardBoardCache();
    host.getFileByPath = name => files.has(name) ? { path: name, stat: { mtime: 1, size: files.get(name)!.length } } : null;
    const open = () => createObsidianVaultAdapter(host, { singleFilePath: path });
    const live = open();
    await live.loadWorkspace();
    files.set(path, serializeBoardToMarkdown(other));
    await open().loadWorkspace();
    expect(open().peekCachedWorkspace()?.boards).toEqual([other]);
    expect(live.peekCachedWorkspace()).toBeNull();
    expect(live.getBoardIdForFilePath(path)).toBe(ideas.id);
  });

  it('follows a linked note renamed while scanning a later board for the first time', async () => {
    const linked = addVaultLinkItem(ideas, 'Notes/A.md', { x: 0, y: 0 }, timestamp).board;
    const { host, files, pane } = memoryVault(path, linked);
    files.set('Storyboard/Other.storyboard.md', serializeBoardToMarkdown(other));
    files.set('Notes/A.md', 'note');
    const adapter = pane();
    const stop = adapter.subscribeVaultRename!(() => {});
    const read = host.readFile;
    host.readFile = async file => {
      if (file.path !== path && files.has('Notes/A.md')) await host.renameFile!({ path: 'Notes/A.md' }, 'Notes/B.md');
      return read(file);
    };
    const { boards } = await adapter.loadWorkspace();
    stop();
    expect(boards.find(b => b.id === ideas.id)?.items[0].vaultLink?.path).toBe('Notes/B.md');
    await adapter.saveBoard(linked);
    expect(files.get(path)).toContain('[[Notes/B.md]]');
  });

  it('accepts Obsidian vault methods and requestUrl without a runtime dependency on Obsidian', () => {
    type Vault = App['vault'];
    type ObsidianMethods = {
      getMarkdownFiles: Vault['getMarkdownFiles'];
      getFileByPath: Vault['getFileByPath'];
      readFile: Vault['read'];
      createFile: Vault['create'];
      processFile: Vault['process'];
      createBinary: Vault['createBinary'];
      exists: Vault['adapter']['exists'];
      getResourcePath: Vault['adapter']['getResourcePath'];
      requestUrl: typeof requestUrl;
    };
    expectTypeOf<ObsidianMethods>().toMatchTypeOf<Pick<ObsidianVaultHost, keyof ObsidianMethods>>();
  });

  it('starts with an empty local workspace and the plugin defaults', async () => {
    const { host } = vault();
    const adapter = createObsidianVaultAdapter(host);
    expect(DEFAULT_OBSIDIAN_SETTINGS).toEqual({
      boardsFolder: 'Storyboard', attachmentsFolder: 'Attachment transfer🚒/Storyboard',
      autoOpenStoryboardMarkdown: true, site: { title: 'Storyboard', subtitle: '', author: '', handle: '', bio: '' },
      inbox: [],
    });
    expect(await adapter.loadWorkspace()).toEqual({
      mode: 'local', site: DEFAULT_OBSIDIAN_SETTINGS.site, boards: [], inbox: [],
    });
    expect(adapter.getBoardFilePath('missing')).toBeNull();
    expect(adapter.getCorruptBoards()).toEqual([]);
    expect(host.ensureFolder).not.toHaveBeenCalled();
  });

  it('scans a folder recursively, includes an explicit note outside it and orders by slug', async () => {
    const site = { ...DEFAULT_OBSIDIAN_SETTINGS.site, boardOrder: ['other', 'ideas'] };
    const { host, put, files, parsed } = vault({ boardsFolder: '/Boards/畫板/', site, inbox: [clip] });
    const nested = 'Boards/畫板/2026/Ideas.STORYBOARD.MD';
    const extraFilePath = 'Notes/Elsewhere.md';
    const unlisted = createBoard({ slug: 'third', title: 'Third', updatedAt: timestamp });
    put('Boards/畫板/Third.storyboard.md', unlisted);
    put(nested, ideas);
    put(extraFilePath, { ...other, id: 'other_ID' }, 'External notes');
    files.set('Boards/畫板/ordinary.md', 'ignore');
    files.set('Boards/畫板-copy/Skip.storyboard.md', 'ignore');
    files.set('Boards/畫板/Fake.storyboard.md.bak', 'ignore');
    files.set('Storyboard/Unrelated.storyboard.md', 'ignore');
    const adapter = createObsidianVaultAdapter(host, { extraFilePath });
    const workspace = await adapter.loadWorkspace();
    expect(workspace).toEqual({
      mode: 'local', site, boards: [{ ...other, id: 'other_ID' }, ideas, unlisted], inbox: [clip],
    });
    expect(host.readFile).toHaveBeenCalledTimes(3);
    expect(adapter.getBoardFilePath(ideas.id)).toBe(nested);
    expect(adapter.getBoardFilePath('other_ID')).toBe(extraFilePath);
    expect(adapter.getCorruptBoards()).toEqual([]);
    adapter.openAsMarkdown('unknown');
    adapter.openAsMarkdown('other_ID');
    expect(host.onOpenAsMarkdown).toHaveBeenCalledTimes(1);
    expect(host.onOpenAsMarkdown).toHaveBeenCalledWith(extraFilePath);
    await adapter.saveBoard({ ...workspace.boards[0], title: 'Renamed' });
    expect(parsed(extraFilePath)).toMatchObject({ board: { title: 'Renamed' }, userNotes: 'External notes' });
    expect(host.createFile).not.toHaveBeenCalled();
  });

  it('reads a matching extra file once and refreshes the path map on reload', async () => {
    const { host, put, files } = vault();
    put(path, ideas);
    const adapter = createObsidianVaultAdapter({ ...host, onOpenAsMarkdown: undefined }, { extraFilePath: path });
    expect((await adapter.loadWorkspace()).boards).toEqual([ideas]);
    expect(host.readFile).toHaveBeenCalledTimes(1);
    expect(() => adapter.openAsMarkdown(ideas.id)).not.toThrow();
    files.delete(path);
    put('Storyboard/Moved.storyboard.md', other);
    expect((await adapter.loadWorkspace()).boards).toEqual([other]);
    expect(adapter.getBoardFilePath(ideas.id)).toBeNull();
  });

  it('isolates unreadable, malformed and conflicted files and clears notices after repair', async () => {
    const { host, files, put } = vault();
    const onCorruptBoards = vi.fn();
    const unreadable = 'Storyboard/Unreadable.storyboard.md';
    const broken = 'Storyboard/Broken.storyboard.md';
    const conflicted = 'Storyboard/Work.storyboard.md';
    files.set(unreadable, 'cannot read');
    host.readFile.mockRejectedValueOnce(new Error('Offline'));
    files.set(broken, 'My notes');
    files.set(conflicted, conflict + serializeBoardToMarkdown(other));
    put(path, ideas);
    const original = new Map(files);
    const adapter = createObsidianVaultAdapter(host, { onCorruptBoards });
    expect((await adapter.loadWorkspace()).boards).toEqual([ideas]);
    const notices = adapter.getCorruptBoards();
    expect(notices).toEqual([
      { filePath: unreadable, conflictDetected: false, error: expect.stringContaining('Offline') },
      { filePath: broken, conflictDetected: false, error: expect.stringContaining('Board Data') },
      { filePath: conflicted, conflictDetected: true, error: expect.stringMatching(/conflict/i) },
    ]);
    expect(onCorruptBoards).toHaveBeenCalledWith(notices);
    notices[0].error = 'changed';
    expect(adapter.getCorruptBoards()[0].error).toContain('Offline');
    expect(files).toEqual(original);
    files.delete(unreadable);
    files.delete(broken);
    put(conflicted, other);
    expect((await adapter.loadWorkspace()).boards).toEqual([other, ideas]);
    expect(adapter.getCorruptBoards()).toEqual([]);
    expect(onCorruptBoards).toHaveBeenLastCalledWith([]);
  });

  it('keeps protected paths reserved even if the host temporarily reports them missing', async () => {
    const { host, files } = vault();
    files.set(path, conflict);
    const adapter = createObsidianVaultAdapter(host);
    await adapter.loadWorkspace();
    host.exists.mockResolvedValue(false);
    await adapter.saveBoard(ideas);
    expect(files.get(path)).toBe(conflict);
    expect(adapter.getBoardFilePath(ideas.id)).toBe('Storyboard/Ideas 2.storyboard.md');
    expect(host.processFile).not.toHaveBeenCalled();
  });

  it('does not redirect writes to another file with the same board ID', async () => {
    const { host, put, parsed } = vault();
    put(path, ideas);
    const copy = 'Storyboard/Copy.storyboard.md';
    put(copy, { ...other, id: ideas.id });
    const adapter = createObsidianVaultAdapter(host);
    expect((await adapter.loadWorkspace()).boards).toEqual([ideas]);
    expect(adapter.getCorruptBoards()).toMatchObject([{ filePath: copy, error: expect.stringMatching(/duplicate/i) }]);
    await adapter.saveBoard({ ...ideas, title: 'Updated' });
    expect(parsed(copy).board.title).toBe(other.title);
  });
});

describe('board creation and filenames', () => {
  it('sanitizes path separators and reserved characters while keeping emoji and the original title', async () => {
    const { host, parsed } = vault({ boardsFolder: 'Notes/看板/' });
    const adapter = createObsidianVaultAdapter(host);
    const input = {
      slug: 'design', title: '../設計🚒 / 視覺\\圖像: *?"<>|#[]^... ', description: 'Ideas', published: true,
    };
    const board = await adapter.createBoard(input);
    expect(board).toEqual(createBoard({ ...input, updatedAt: board.updatedAt }));
    expect(new Date(board.updatedAt).toISOString()).toBe(board.updatedAt);
    expect(host.ensureFolder).toHaveBeenCalledWith('Notes/看板');
    const filePath = 'Notes/看板/設計🚒 視覺 圖像.storyboard.md';
    expect(adapter.getBoardFilePath(board.id)).toBe(filePath);
    expect(parsed(filePath).board).toEqual(board);
  });

  it.each([
    [' /...\\:?* ', 'fallback'], ['💡'.repeat(100), 'fallback'], ['CON', '_CON'], ['💡', '💡'],
  ])('chooses a safe filename for %s at the vault root', async (title, stem) => {
    const { host, files } = vault({ boardsFolder: '/' });
    const adapter = createObsidianVaultAdapter(host);
    const board = await adapter.createBoard({ title, slug: 'fallback' });
    expect([...files.keys()]).toEqual([stem + '.storyboard.md']);
    expect((await adapter.loadWorkspace()).boards).toEqual([board]);
  });

  it('allocates distinct names for simultaneous creates and leaves existing files alone', async () => {
    const { host, put, parsed } = vault();
    put(path, ideas);
    const adapter = createObsidianVaultAdapter(host);
    const [a, b] = await Promise.all(['a', 'b'].map(slug => adapter.createBoard({ slug, title: 'Ideas' })));
    expect(adapter.getBoardFilePath(a.id)).toBe('Storyboard/Ideas 2.storyboard.md');
    expect(adapter.getBoardFilePath(b.id)).toBe('Storyboard/Ideas 3.storyboard.md');
    expect(parsed(path).board).toEqual(ideas);
    expect((await adapter.loadWorkspace()).boards).toEqual([ideas, a, b]);
  });

  it('rejects invalid input, duplicate IDs and duplicate slugs even before an explicit load', async () => {
    const { host, put } = vault();
    put(path, { ...ideas, id: 'custom' });
    const adapter = createObsidianVaultAdapter(host);
    await expect(adapter.createBoard({ slug: 'Bad/slug', title: 'T' })).rejects.toThrow(/slug/);
    await expect(adapter.createBoard({ slug: 'test', title: '  ' })).rejects.toThrow(/title/);
    for (const slug of ['custom', 'ideas']) {
      await expect(adapter.createBoard({ slug, title: 'T' })).rejects.toThrow(/already exists/);
    }
    expect(host.createFile).not.toHaveBeenCalled();
  });

  it('only registers a new file after a successful write and retries after failure', async () => {
    const { host, parsed } = vault();
    const adapter = createObsidianVaultAdapter(host);
    host.createFile.mockRejectedValueOnce(new Error('Full'));
    await expect(adapter.saveBoard(ideas)).rejects.toThrow('Full');
    expect(adapter.getBoardFilePath(ideas.id)).toBeNull();
    const saved = await adapter.saveBoard(ideas);
    expect(saved.updatedAt).not.toBe(timestamp);
    expect(parsed(path).board).toEqual(saved);
    expect(adapter.getBoardFilePath(ideas.id)).toBe(path);
  });
});

describe('vault writes and undo', () => {
  it('rejects a save queued behind trash and keeps the original notes for explicit undo', async () => {
    const { host, put, files, parsed } = vault();
    put(path, ideas, 'Keep me');
    const adapter = createObsidianVaultAdapter(host);
    await adapter.loadWorkspace();
    const trash = adapter.deleteBoard(ideas.id);
    const late = adapter.saveBoard(ideas);
    await trash;
    await expect(late).rejects.toThrow(/deleted|trash/i);
    expect(files.size).toBe(0);
    await adapter.restoreBoard(ideas);
    expect(parsed(path).userNotes).toBe('Keep me');
  });

  it.each(['rename', 'move'])('refuses to %s a replacement that arrived during name allocation', async action => {
    const { host, files, pane } = memoryVault(path, ideas);
    const adapter = pane();
    await adapter.loadWorkspace();
    const replacement = serializeBoardToMarkdown(other);
    host.exists = async () => { files.set(path, replacement); return false; };
    await expect(action === 'move' ? adapter.moveBoardToProject(ideas.id, './Film')
      : adapter.renameBoardFile(ideas.id, 'Revised')).rejects.toThrow(/different board/);
    expect([...files]).toEqual([[path, replacement]]);
  });

  it('does not trash a replacement when Sync invalidates the final read', async () => {
    const { host, files, pane } = memoryVault(path, ideas);
    const cache = host.boardCache = new StoryboardBoardCache();
    const adapter = pane();
    await adapter.loadWorkspace();
    const original = files.get(path)!;
    const replacement = serializeBoardToMarkdown(other);
    host.readFile = async () => { files.set(path, replacement); cache.invalidatePath(path); return original; };
    await expect(adapter.deleteBoard(ideas.id)).rejects.toThrow(/changed/i);
    expect(files.get(path)).toBe(replacement);
    expect(adapter.getLastDeletedBoard(ideas.id)).toBeNull();
  });

  it('preserves the latest Markdown notes, including an intentional clear, across successive saves', async () => {
    const { host, put, parsed } = vault();
    put(path, ideas, 'Original');
    const adapter = createObsidianVaultAdapter(host);
    await adapter.loadWorkspace();
    const userNotes = '## My notes\n\n- [[Links]]\n- 💡';
    put(path, ideas, userNotes);
    const saved = await adapter.saveBoard({ ...ideas, title: 'Revised' });
    expect(saved.updatedAt).not.toBe(timestamp);
    expect(new Date(saved.updatedAt).toISOString()).toBe(saved.updatedAt);
    expect(parsed(path)).toMatchObject({ board: saved, userNotes });
    expect(adapter.getBoardFilePath(saved.id)).toBe(path);
    const second = await adapter.saveBoard({ ...saved, description: 'New' });
    expect(parsed(path)).toMatchObject({ board: second, userNotes });
    put(path, second, '');
    await adapter.saveBoard(second);
    expect(parsed(path).userNotes).toBe('');
    expect(host.processFile).toHaveBeenCalledTimes(3);
    expect(host.createFile).not.toHaveBeenCalled();
  });

  it.each([
    { reason: 'conflicted', raw: conflict + serializeBoardToMarkdown(ideas), conflictDetected: true },
    { reason: 'corrupt', raw: 'Notes with a truncated board', conflictDetected: false },
  ])('protects a file that becomes $reason during processFile', async ({ reason, raw, conflictDetected }) => {
    const message = 'Refusing to overwrite ' + reason + ' storyboard file';
    const { host, put, files, parsed } = vault();
    put(path, ideas);
    const adapter = createObsidianVaultAdapter(host);
    await adapter.loadWorkspace();
    const process = host.processFile.getMockImplementation()!;
    host.processFile.mockImplementationOnce(async (file, update) => {
      files.set(file.path, raw);
      return process(file, update);
    });
    await expect(adapter.saveBoard(ideas)).rejects.toThrow(message);
    expect(adapter.getCorruptBoards()).toMatchObject([{ filePath: path, conflictDetected }]);
    await expect(adapter.deleteBoard(ideas.id)).rejects.toThrow(message);
    expect(host.trashFile).not.toHaveBeenCalled();
    expect(files.get(path)).toBe(raw);
    put(path, ideas, 'Repaired');
    await adapter.saveBoard(ideas);
    expect(parsed(path).userNotes).toBe('Repaired');
    expect(adapter.getCorruptBoards()).toEqual([]);
  });

  it('does not overwrite a different board at the cached path or write unreadable board data', async () => {
    const { host, put, parsed } = vault();
    put(path, ideas);
    const adapter = createObsidianVaultAdapter(host);
    await adapter.loadWorkspace();
    put(path, other);
    await expect(adapter.saveBoard(ideas)).rejects.toThrow(/different board/);
    expect(parsed(path).board).toEqual(other);
    put(path, ideas);
    await expect(adapter.saveBoard({ ...ideas, slug: '../bad' })).rejects.toThrow(/Cannot save/);
    expect(parsed(path).board).toEqual(ideas);
  });

  it('serializes same-board saves, lets a different board proceed and recovers from failed writes', async () => {
    const { host, put, parsed } = vault();
    put(path, ideas);
    put('Storyboard/Other.storyboard.md', other);
    const adapter = createObsidianVaultAdapter(host);
    await adapter.loadWorkspace();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const process = host.processFile.getMockImplementation()!;
    host.processFile.mockImplementationOnce(async (file, update) => {
      await gate;
      return process(file, update);
    });
    const first = adapter.saveBoard({ ...ideas, title: 'First' });
    const second = adapter.saveBoard({ ...ideas, title: 'Second' });
    await adapter.saveBoard(other);
    expect(host.processFile.mock.calls.map(([file]) => file.path)).toEqual([path, 'Storyboard/Other.storyboard.md']);
    expect(parsed(path).board).toEqual(ideas);
    release();
    expect((await first).title).toBe('First');
    expect((await second).title).toBe('Second');
    expect(parsed(path).board.title).toBe('Second');

    host.processFile.mockRejectedValueOnce(new Error('Busy'));
    const failed = adapter.saveBoard(ideas);
    const last = adapter.saveBoard({ ...ideas, title: 'Last' });
    await expect(failed).rejects.toThrow('Busy');
    expect((await last).title).toBe('Last');
    expect(parsed(path).board.title).toBe('Last');
  });

  it('trashes the file, forgets its path, and restores the latest notes to a unique name', async () => {
    const { host, put, files, parsed, trash } = vault();
    put(path, ideas, 'At load');
    const adapter = createObsidianVaultAdapter(host);
    await adapter.loadWorkspace();
    put(path, ideas, 'Just before delete');
    const original = files.get(path);
    await adapter.deleteBoard(ideas.id);
    expect(host.trashFile).toHaveBeenCalledWith({ path });
    expect(trash.get(path)).toBe(original);
    expect(files.has(path)).toBe(false);
    expect(adapter.getBoardFilePath(ideas.id)).toBeNull();
    adapter.openAsMarkdown(ideas.id);
    expect(host.onOpenAsMarkdown).not.toHaveBeenCalled();
    put(path, other);
    await adapter.loadWorkspace();
    expect(await adapter.restoreBoard(ideas)).toEqual(ideas);
    const restored = 'Storyboard/Ideas 2.storyboard.md';
    expect(adapter.getBoardFilePath(ideas.id)).toBe(restored);
    expect(parsed(restored)).toMatchObject({ board: ideas, userNotes: 'Just before delete' });
    expect(parsed(path).board).toEqual(other);
    await expect(adapter.restoreBoard(ideas)).rejects.toThrow(/already exists/);
  });

  it('keeps the board on trash failure and processes save, delete and restore in call order', async () => {
    const { host, put, parsed, trash } = vault();
    put(path, ideas, 'Keep');
    const adapter = createObsidianVaultAdapter(host);
    host.trashFile.mockRejectedValueOnce(new Error('Read only'));
    await expect(adapter.deleteBoard(ideas.id)).rejects.toThrow('Read only');
    expect(adapter.getBoardFilePath(ideas.id)).toBe(path);
    const changed = { ...ideas, title: 'Changed' };
    const [saved] = await Promise.all([
      adapter.saveBoard(changed), adapter.deleteBoard(ideas.id), adapter.restoreBoard(changed),
    ]);
    expect(trash.get(path)).toBe(serializeBoardToMarkdown(saved, { userNotes: 'Keep' }));
    expect(parsed('Storyboard/Changed.storyboard.md')).toMatchObject({ board: changed, userNotes: 'Keep' });
    await expect(adapter.deleteBoard('unknown')).rejects.toThrow(/not found/);
  });
});

describe('site settings and asset URLs', () => {
  it('normalizes the title, merges patches and reloads the saved order without losing other settings', async () => {
    const site = { ...DEFAULT_OBSIDIAN_SETTINGS.site, author: 'Artist' };
    const { host, put } = vault({ site, inbox: [clip], autoOpenStoryboardMarkdown: false });
    put(path, ideas);
    put('Storyboard/Other.storyboard.md', other);
    const adapter = createObsidianVaultAdapter(host);
    const [renamed, reordered] = await Promise.all([
      adapter.saveSite({ title: '  🌱 New name  ' }), adapter.saveSite({ boardOrder: ['other', 'ideas'] }),
    ]);
    expect(renamed).toEqual({ ...site, title: '🌱 New name' });
    expect(reordered).toEqual({ ...renamed, boardOrder: ['other', 'ideas'] });
    expect(host.getSettings()).toMatchObject({ site: reordered, inbox: [clip], autoOpenStoryboardMarkdown: false });
    expect((await adapter.loadWorkspace()).boards).toEqual([other, ideas]);
    expect(await adapter.saveSite({ boardOrder: [] })).toEqual({ ...renamed, boardOrder: [] });
  });

  it('rejects invalid titles and board orders without partially applying a patch', async () => {
    const { host } = vault();
    const adapter = createObsidianVaultAdapter(host);
    for (const title of ['   ', 'a'.repeat(81)]) {
      await expect(adapter.saveSite({ title })).rejects.toThrow(/site title/);
    }
    for (const boardOrder of [['a', 'a'], ['bad slug'], Array.from({ length: 201 }, (_, i) => 'a-' + i)]) {
      await expect(adapter.saveSite({ title: 'Changed', boardOrder })).rejects.toThrow(/board order/);
    }
    expect(host.saveSettings).not.toHaveBeenCalled();
    expect(host.getSettings()).toEqual(DEFAULT_OBSIDIAN_SETTINGS);
  });

  it('passes through browser and Obsidian URLs and resolves only cleaned vault paths', () => {
    const { host } = vault();
    const adapter = createObsidianVaultAdapter(host);
    for (const url of [
      'http://example.org/a', 'HTTPS://example.org/b', dataUrl, 'blob:opaque', 'app://local/a', 'capacitor://localhost/b',
    ]) expect(adapter.resolveAssetUrl(url)).toBe(url);
    expect(host.getResourcePath).not.toHaveBeenCalled();
    expect(adapter.resolveAssetUrl(pngPath)).toBe('app://vault/' + encodeURI(pngPath));
    expect(adapter.resolveAssetUrl('/content/assets/a.png')).toBe('app://vault/content/assets/a.png');
    expect(host.getResourcePath.mock.calls).toEqual([[pngPath], ['content/assets/a.png']]);
  });
});

describe('capture, attachments and inbox', () => {
  it('fetches a web preview and reuses its hashed vault image for a paste, even across sessions', async () => {
    const { host, binaries } = vault({ inbox: [clip] });
    const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
    const url = 'https://example.org/article';
    const html = '<title>Preview</title><meta property="og:image" content="/photo.png">';
    host.requestUrl.mockResolvedValueOnce({
      status: 200, headers: { 'Content-Type': 'text/html' }, text: html, arrayBuffer: new TextEncoder().encode(html).buffer,
    }).mockResolvedValueOnce({
      status: 200, headers: { 'Content-Type': 'image/png' }, text: '', arrayBuffer: bytes.buffer,
    });
    const preview = await createObsidianVaultAdapter(host).captureUrl(url);
    expect(host.requestUrl.mock.calls.map(([req]) => req.url)).toEqual([url, 'https://example.org/photo.png']);
    expect(preview).toMatchObject({ title: 'Preview', url, sourceKind: 'other', thumbnailAsset: pngPath });
    expect(host.getSettings().inbox).toEqual([preview, clip]);
    expect(host.ensureFolder).toHaveBeenCalledWith('Attachment transfer🚒/Storyboard');
    expect(binaries.get(pngPath)).toEqual(bytes.buffer);

    const adapter = createObsidianVaultAdapter(host);
    const item = await adapter.pasteImage({ dataUrl, caption: 'A screenshot', url, sourceKind: 'pinterest' });
    expect(item).toMatchObject({
      title: 'A screenshot', sourceKind: 'pinterest', url, thumbnailAsset: pngPath,
      screenshotData: { imageAsset: pngPath, caption: 'A screenshot' },
    });
    expect(host.exists).toHaveBeenCalledWith(pngPath);
    expect(host.createBinary).toHaveBeenCalledTimes(1);
    expect(host.saveSettings).toHaveBeenCalledTimes(2);
    expect((await adapter.loadWorkspace()).inbox).toEqual([item, preview, clip]);
    await adapter.deleteInboxItem(preview.id);
    expect(host.getSettings().inbox).toEqual([item, clip]);
    expect(binaries.size).toBe(1);
    await expect(adapter.deleteInboxItem(preview.id)).rejects.toThrow(/Inbox item not found/);
    expect(host.saveSettings).toHaveBeenCalledTimes(3);
  });

  it('deduplicates concurrent pastes in a custom folder without dropping inbox or site changes', async () => {
    const { host, binaries } = vault({ attachmentsFolder: '圖庫/Attachments/', inbox: [clip] });
    const adapter = createObsidianVaultAdapter(host);
    const [first, second] = await Promise.all([
      adapter.pasteImage({ dataUrl, caption: 'First' }), adapter.pasteImage({ dataUrl, caption: 'Second' }),
      adapter.saveSite({ title: 'Latest' }), adapter.deleteInboxItem(clip.id),
    ]);
    expect([...binaries.keys()]).toEqual(['圖庫/Attachments/' + hash + '.png']);
    expect(host.createBinary).toHaveBeenCalledTimes(1);
    expect(first.id).not.toBe(second.id);
    expect(host.getSettings().inbox).toHaveLength(2);
    expect(host.getSettings().inbox).toEqual(expect.arrayContaining([first, second]));
    expect(host.getSettings().site.title).toBe('Latest');
  });

  it('leaves settings alone on failed captures and can retry the same binary', async () => {
    const { host } = vault();
    const adapter = createObsidianVaultAdapter(host);
    await expect(adapter.captureUrl('https://example.org/page')).rejects.toThrow(/reach the site/);
    await expect(adapter.pasteImage({ dataUrl: 'invalid' })).rejects.toThrow(/image/i);
    host.createBinary.mockRejectedValueOnce(new Error('No space'));
    await expect(adapter.pasteImage({ dataUrl })).rejects.toThrow(/save the image/);
    expect(host.saveSettings).not.toHaveBeenCalled();
    const item = await adapter.pasteImage({ dataUrl });
    expect(host.getSettings().inbox).toEqual([item]);
    expect(item.thumbnailAsset).toBe(pngPath);
  });

  it('promotes into the live file and round-trips images, external edits and Markdown notes', async () => {
    const { host, put, parsed, files } = vault({ inbox: [clip] });
    put(path, ideas, 'At load');
    const adapter = createObsidianVaultAdapter(host);
    await adapter.loadWorkspace();
    const item = await adapter.pasteImage({ dataUrl, caption: 'My screenshot' });
    const current = {
      ...ideas, title: 'Edited on disk',
      judgmentNotes: [{ id: 'note', text: 'Remember', x: 0, y: 20, width: 200 }],
    };
    put(path, current, 'New notes');
    const { board, inbox } = await adapter.promoteInbox(item.id, ideas.id, -10, 32.5);
    expect(board).toEqual({
      ...current, updatedAt: expect.any(String), items: [{ ...item, x: -10, y: 32.5, width: 380, verdict: 'none' }],
    });
    expect(board.updatedAt).not.toBe(timestamp);
    expect(inbox).toEqual([clip]);
    expect(host.getSettings().inbox).toEqual(inbox);
    expect(files.get(path)).toContain('![[' + pngPath + ']]');
    expect(parsed(path).userNotes).toBe('New notes');
    expect((await adapter.loadWorkspace()).boards).toEqual([board]);
  });

  it('does not consume the inbox item on missing data, an invalid position or a failed board save', async () => {
    const { host, put, files, parsed } = vault({ inbox: [clip] });
    put(path, ideas);
    const adapter = createObsidianVaultAdapter(host);
    await expect(adapter.promoteInbox('missing', ideas.id, 0, 0)).rejects.toThrow('Inbox item not found');
    await expect(adapter.promoteInbox(clip.id, 'missing', 0, 0)).rejects.toThrow('Board not found');
    await expect(adapter.promoteInbox(clip.id, ideas.id, NaN, 0)).rejects.toThrow('Cannot promote');
    host.processFile.mockRejectedValueOnce(new Error('No space'));
    await expect(adapter.promoteInbox(clip.id, ideas.id, 0, 0)).rejects.toThrow('No space');
    expect(parsed(path).board).toEqual(ideas);
    files.set(path, conflict);
    await expect(adapter.promoteInbox(clip.id, ideas.id, 0, 0)).rejects.toThrow(/conflicted/);
    expect(files.get(path)).toBe(conflict);
    expect(host.getSettings().inbox).toEqual([clip]);
    expect(host.saveSettings).not.toHaveBeenCalled();
  });

  it('queues promotions after pending saves and prevents a second promotion of the same item', async () => {
    const { host, put, parsed } = vault({ inbox: [clip, { ...clip, id: 'two' }] });
    put(path, ideas);
    const adapter = createObsidianVaultAdapter(host);
    const [, first, second] = await Promise.all([
      adapter.saveBoard({ ...ideas, title: 'New title' }),
      adapter.promoteInbox(clip.id, ideas.id, 1, 2),
      adapter.promoteInbox('two', ideas.id, 3, 4),
    ]);
    expect(first.inbox.map(item => item.id)).toEqual(['two']);
    expect(second.inbox).toEqual([]);
    expect(second.board.items.map(item => item.id)).toEqual([clip.id, 'two']);
    expect(second.board.title).toBe('New title');
    expect(parsed(path).board).toEqual(second.board);
    await expect(adapter.promoteInbox('two', ideas.id, 5, 6)).rejects.toThrow('Inbox item not found');
    expect(parsed(path).board.items).toHaveLength(2);
  });

  it('rolls back the exact Markdown when the inbox write fails and permits a retry', async () => {
    const { host, put, files, parsed } = vault({ inbox: [clip] });
    put(path, ideas, 'Original note');
    const original = files.get(path);
    const adapter = createObsidianVaultAdapter(host);
    host.saveSettings.mockRejectedValueOnce(new Error('Settings unavailable'));
    await expect(adapter.promoteInbox(clip.id, ideas.id, 3, 4)).rejects.toThrow('Settings unavailable');
    expect(files.get(path)).toBe(original);
    expect(host.getSettings().inbox).toEqual([clip]);
    await adapter.promoteInbox(clip.id, ideas.id, 3, 4);
    expect(parsed(path).board.items).toHaveLength(1);
    expect(host.getSettings().inbox).toEqual([]);
  });

  it('never rolls back over an external edit made while the inbox write was pending', async () => {
    const { host, put, files } = vault({ inbox: [clip] });
    put(path, ideas);
    const adapter = createObsidianVaultAdapter(host);
    const edit = conflict + serializeBoardToMarkdown(ideas, { userNotes: 'Sync edit' });
    host.saveSettings.mockImplementationOnce(async () => {
      files.set(path, edit);
      throw new Error('Settings unavailable');
    });
    await expect(adapter.promoteInbox(clip.id, ideas.id, 3, 4)).rejects.toThrow(/storyboard changed/);
    expect(files.get(path)).toBe(edit);
    expect(host.getSettings().inbox).toEqual([clip]);
  });
});
