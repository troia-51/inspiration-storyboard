import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  groupBoardsByProject,
  normalizeProjectName,
  normalizeVaultLinkPath,
  projectKeyFromBoardPath,
} from '../src/core/projects';
import { buildPublicSnapshot } from '../src/core/publishFilter';
import {
  addAINote,
  addConnection,
  addJudgmentNote,
  addVaultLinkItem,
  createBoard,
  demoteBoardItemToInbox,
  rewriteVaultLinkPath,
} from '../src/core/store';
import {
  parseBoardFromMarkdown,
  serializeAndValidateBoardToMarkdown,
} from '../src/core/storyboardMarkdown';
import { validateBoardDocument, type SiteConfig } from '../src/core/types';
import {
  createObsidianVaultAdapter,
  DEFAULT_OBSIDIAN_SETTINGS,
  type ObsidianStoryboardSettings,
  type ObsidianVaultHost,
  type VaultFileLike,
} from '../src/obsidian/vaultAdapter';

const NOW = '2026-12-20T08:00:00.000Z';
const SITE: SiteConfig = {
  title: 'Inspiration & Engineering',
  subtitle: '',
  author: '',
  handle: '',
  bio: '',
};

function makeMockVaultHost() {
  const files = new Map<string, string>();
  const folders = new Set<string>(['Storyboard']);
  let settings: ObsidianStoryboardSettings = structuredClone(DEFAULT_OBSIDIAN_SETTINGS);

  const host: ObsidianVaultHost = {
    getMarkdownFiles: () =>
      [...files.keys()].filter(p => p.endsWith('.md')).map(path => ({ path })),
    getFileByPath: (path: string): VaultFileLike | null =>
      files.has(path) ? { path } : null,
    readFile: async file => {
      const content = files.get(file.path);
      if (content === undefined) throw new Error('Missing file ' + file.path);
      return content;
    },
    createFile: async (path, content) => {
      files.set(path, content);
      return { path };
    },
    processFile: async (file, updater) => {
      const current = files.get(file.path);
      if (current === undefined) throw new Error('Missing file ' + file.path);
      const next = updater(current);
      files.set(file.path, next);
      return next;
    },
    trashFile: async file => {
      files.delete(file.path);
    },
    ensureFolder: async folder => {
      if (folder) folders.add(folder);
    },
    exists: async path => files.has(path),
    createBinary: async path => ({ path }),
    getResourcePath: path => 'app://vault/' + encodeURI(path),
    requestUrl: vi.fn(),
    getSettings: () => settings,
    saveSettings: async next => {
      settings = structuredClone(next);
    },
    renameFile: async (file, newPath) => {
      const raw = files.get(file.path);
      if (raw === undefined) throw new Error('Missing file ' + file.path);
      files.delete(file.path);
      files.set(newPath, raw);
      return { path: newPath };
    },
    listProjectFolders: boardsFolder => {
      const prefix = boardsFolder.replace(/\/+$/, '') + '/';
      const names = new Set<string>();
      for (const f of folders) {
        if (f.startsWith(prefix)) {
          const rest = f.slice(prefix.length).split('/')[0];
          if (rest) names.add(rest);
        }
      }
      return [...names];
    },
    revealFile: vi.fn(async () => true),
  };

  return { host, files, folders };
}

describe('Round 22 · Multi-Project folder path rules', () => {
  it('derives ProjectKey with strict segment matching and root "/" support', () => {
    expect(projectKeyFromBoardPath('Storyboard/Spec.storyboard.md', 'Storyboard')).toBe('.');
    expect(projectKeyFromBoardPath('Storyboard/Visual Craft/Hose.storyboard.md', 'Storyboard')).toBe('./Visual Craft');
    expect(projectKeyFromBoardPath('Storyboard/App/Deep/Old.storyboard.md', 'Storyboard')).toBe('./App');
    expect(projectKeyFromBoardPath('Storyboard-copy/Leak.storyboard.md', 'Storyboard')).toBeNull();
    expect(projectKeyFromBoardPath('Notes/External.storyboard.md', 'Storyboard')).toBeNull();
    expect(projectKeyFromBoardPath('Root.storyboard.md', '/')).toBe('.');
    expect(projectKeyFromBoardPath('Engineering/Loop.storyboard.md', '/')).toBe('./Engineering');
  });

  it('rejects unsafe project names and vault link paths', () => {
    for (const bad of ['', '  ', '.hidden', 'a/b', 'a\\b', '../escape', 'CON', 'aux.txt', 'a:b']) {
      expect(normalizeProjectName(bad), bad).toBeNull();
    }
    expect(normalizeProjectName('AI Video Editor')).toBe('AI Video Editor');
    expect(normalizeProjectName('視覺工藝')).toBe('視覺工藝');

    for (const badPath of ['', '../secret.md', '/abs.md', 'C:\\note.md', 'a|b.md', 'a[[b]].md', 'a#h.md']) {
      expect(normalizeVaultLinkPath(badPath), badPath).toBeNull();
    }
    expect(normalizeVaultLinkPath('Projects/Agent Workflow Notes.md')).toBe('Projects/Agent Workflow Notes.md');
  });

  it('groups boards cleanly under Default and named Projects while keeping empty created folders', () => {
    const a = createBoard({ slug: 'a', title: 'Alpha', updatedAt: NOW });
    const b = createBoard({ slug: 'b', title: 'Beta', updatedAt: NOW });
    const map = new Map<string, '.' | `./${string}`>([
      [a.id, '.'],
      [b.id, './Visual Craft'],
    ]);
    const groups = groupBoardsByProject(
      [a, b],
      board => map.get(board.id) ?? '.',
      'Engineering',
      'Storyboard',
      ['./Agent Loops'],
    );
    expect(groups.map(g => [g.key, g.name, g.boards.map(x => x.slug)])).toEqual([
      ['.', 'Engineering', ['a']],
      ['./Agent Loops', 'Agent Loops', []],
      ['./Visual Craft', 'Visual Craft', ['b']],
    ]);
  });
});

describe('Round 22 · Local Vault note cards, Markdown wikilinks & public export safety', () => {
  it('round-trips vaultLink cards with ## Linked Files and reconciles Obsidian renames on parse', () => {
    let board = createBoard({ slug: 'work', title: 'Work', updatedAt: NOW });
    const added = addVaultLinkItem(board, 'Projects/Video/Timeline Architecture.md', { x: 120, y: 240 }, NOW);
    expect(added.item).not.toBeNull();
    board = added.board;
    expect(validateBoardDocument(board)).toBe(true);

    const md = serializeAndValidateBoardToMarkdown(board);
    expect(md).toContain('## Linked Files');
    expect(md).toContain(`- link-${added.item!.id}: [[Projects/Video/Timeline Architecture.md]]`);

    // Simulate Obsidian updating the visible wikilink after the user renamed the target note
    const obsidianUpdatedMd = md.replace(
      '[[Projects/Video/Timeline Architecture.md]]',
      '[[Projects/Video/Timeline v2.md]]',
    );
    const parsed = parseBoardFromMarkdown(obsidianUpdatedMd);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.board.items[0].vaultLink?.path).toBe('Projects/Video/Timeline v2.md');
    expect(parsed.board.items[0].title).toBe('Timeline v2');
  });

  it('updates exact and folder-prefix vault links live and blocks demotion to Inbox', () => {
    let board = createBoard({ slug: 'notes', title: 'Notes', updatedAt: NOW });
    board = addVaultLinkItem(board, 'Docs/Specs/Architecture.md', { x: 40, y: 60 }, NOW).board;
    const itemId = board.items[0].id;

    // Demoting a Vault note card into Inbox must refuse rather than stripping vaultLink
    const demoted = demoteBoardItemToInbox([], board, itemId);
    expect(demoted.returnedItem).toBeNull();
    expect(demoted.board.items).toHaveLength(1);

    // Whole-folder rename updates path prefix
    const renamed = rewriteVaultLinkPath(board, 'Docs/Specs', 'Archive/Specs');
    expect(renamed.items[0].vaultLink?.path).toBe('Archive/Specs/Architecture.md');
    expect(renamed.items[0].title).toBe('Architecture');
  });

  it('strips private vaultLink cards, attached notes and edges from public static exports', () => {
    let board = createBoard({ slug: 'pub', title: 'Pub', published: true, updatedAt: NOW });
    const vaultRes = addVaultLinkItem(board, 'Private/Journal.md', { x: 100, y: 100 }, NOW);
    board = vaultRes.board;
    const vaultId = vaultRes.item!.id;
    board = addJudgmentNote(board, { sourceItemId: vaultId, text: 'Private margin thought', x: 300, y: 120 });
    board = addAINote(board, {
      sourceItemId: vaultId,
      x: 500,
      y: 120,
      breakdown: { sourceKind: 'other', keyTakeaway: 'Private', tradeoff: 'None', whenToUse: 'Never' },
    });
    const standaloneNote = addJudgmentNote(board, { text: 'Public standalone note', x: 100, y: 400 });
    board = standaloneNote;
    const standaloneId = board.judgmentNotes.find(n => !n.sourceItemId)!.id;
    board = addConnection(board, vaultId, standaloneId, 'secret link');

    const { snapshot } = buildPublicSnapshot(SITE, [board]);
    const pubBoard = snapshot.boards[0];
    expect(pubBoard.items).toHaveLength(0);
    expect(pubBoard.aiNotes).toHaveLength(0);
    expect(pubBoard.judgmentNotes.map(n => n.text)).toEqual(['Public standalone note']);
    expect(pubBoard.connections).toHaveLength(0);
    expect(JSON.stringify(snapshot)).not.toContain('Private/Journal.md');
  });

  it('rejects invalid vaultLink combinations in validateBoardDocument', () => {
    let board = createBoard({ slug: 'bad', title: 'Bad', updatedAt: NOW });
    board = addVaultLinkItem(board, 'Notes/Valid.md', { x: 10, y: 10 }, NOW).board;
    const mixedWithUrl = structuredClone(board);
    mixedWithUrl.items[0].url = 'https://example.com';
    expect(validateBoardDocument(mixedWithUrl)).toBe(false);

    const traversal = structuredClone(board);
    traversal.items[0].vaultLink = { path: '../outside.md' };
    expect(validateBoardDocument(traversal)).toBe(false);
  });
});

describe('Round 22 · Obsidian VaultAdapter Project folders, rename & move lifecycle', () => {
  it('creates Project folders, creates boards inside them, renames .storyboard.md and moves without collisions', async () => {
    const { host, files } = makeMockVaultHost();
    const adapter = createObsidianVaultAdapter(host);
    await adapter.loadWorkspace();

    const craftKey = await adapter.createProject('Visual Craft');
    expect(craftKey).toBe('./Visual Craft');
    expect(adapter.listProjects()).toContain('./Visual Craft');

    const created = await adapter.createBoard({
      slug: 'hose-study',
      title: 'Hose Study',
      projectKey: craftKey,
    });
    expect(adapter.getBoardFilePath(created.id)).toBe('Storyboard/Visual Craft/Hose Study.storyboard.md');
    expect(adapter.getBoardProjectKey(created.id)).toBe('./Visual Craft');

    // Rename updates both board title and .storyboard.md filename while preserving board.id and slug
    const renamed = await adapter.renameBoardFile(created.id, 'Rubber Hose Craft');
    expect(renamed.id).toBe(created.id);
    expect(renamed.slug).toBe('hose-study');
    expect(renamed.title).toBe('Rubber Hose Craft');
    expect(adapter.getBoardFilePath(created.id)).toBe('Storyboard/Visual Craft/Rubber Hose Craft.storyboard.md');
    expect(files.has('Storyboard/Visual Craft/Hose Study.storyboard.md')).toBe(false);

    // Pre-create a colliding filename in root Storyboard/ to verify zero overwrite on move
    files.set('Storyboard/Rubber Hose Craft.storyboard.md', 'unrelated existing content');
    const movedPath = await adapter.moveBoardToProject(created.id, '.');
    expect(movedPath).toBe('Storyboard/Rubber Hose Craft 2.storyboard.md');
    expect(adapter.getBoardProjectKey(created.id)).toBe('.');
    expect(files.get('Storyboard/Rubber Hose Craft.storyboard.md')).toBe('unrelated existing content');
  });
});

describe('Round 22 · Left-center Shantell Sans 120fps Wavy Hose CSS invariants', () => {
  it('enforces slim length-for-width left-center positioning, native 120Hz scroll-snap paging, Shantell Sans and Inbox clearance', () => {
    const css = readFileSync(new URL('../src/styles/app.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.sb-hose-nav-overlay\s*\{[^}]*top:\s*50%;[^}]*transform:\s*translateY\(-50%\);[^}]*width:\s*176px;/s);
    expect(css).toMatch(/\.sb-hose-carousel\s*\{[^}]*scroll-snap-type:\s*x mandatory;[^}]*overscroll-behavior-x:\s*contain;/s);
    expect(css).toMatch(/\.sb-hose-project-page\s*\{[^}]*scroll-snap-stop:\s*always;/s);
    expect(css).toMatch(/\.sb-hose-proj-head \.sb-title-text,\s*\.sb-hose-proj-title\s*\{[^}]*font-family:\s*var\(--font-note\);/s);
    expect(css).toMatch(/\.sb-inbox-panel\.sb-manila-folder\s*\{[^}]*left:\s*min\(196px,/s);
  });
});
