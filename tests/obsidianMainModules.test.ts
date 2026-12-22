import { TFile, type App } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { BoardLayoutCache, StoryboardBoardCache } from '../src/core/storyboardBoardCache';
import { mergeSettings } from '../src/obsidian/settingsTab';
import { DEFAULT_OBSIDIAN_SETTINGS } from '../src/obsidian/vaultAdapter';
import { normalizeVaultFilePath } from '../src/obsidian/vaultFilePicker';
import { createVaultHost, type VaultHostBridgeContext } from '../src/obsidian/vaultHostBridge';

vi.mock('obsidian', async () => ({
  ...await import('./obsidianMock'),
  FuzzySuggestModal: undefined,
  PluginSettingTab: class {},
  TFile: class {},
}));

describe('mergeSettings', () => {
  it('returns isolated defaults for invalid data', () => {
    const settings = mergeSettings(null);
    expect(settings).toEqual(DEFAULT_OBSIDIAN_SETTINGS);
    expect(settings.site).not.toBe(DEFAULT_OBSIDIAN_SETTINGS.site);
    expect(settings.inbox).not.toBe(DEFAULT_OBSIDIAN_SETTINGS.inbox);
  });

  it('normalizes folders, preserves false and fills in missing or malformed values', () => {
    expect(mergeSettings({
      boardsFolder: ' /Notes//Boards/ ', attachmentsFolder: '  ',
      autoOpenStoryboardMarkdown: false, site: { title: 'Custom' }, inbox: 'invalid',
    })).toEqual({
      ...DEFAULT_OBSIDIAN_SETTINGS,
      boardsFolder: 'Notes/Boards', autoOpenStoryboardMarkdown: false,
      site: { ...DEFAULT_OBSIDIAN_SETTINGS.site, title: 'Custom' },
    });
  });
});

it.each([
  ['  .\\.\\Notes\\Draft.md  ', 'Notes/Draft.md'],
  [' /Notes//Draft.md ', 'Notes/Draft.md'],
  ['  ', ''], ['././', ''], ['.', ''],
])('normalizeVaultFilePath(%j) returns %j', (raw, expected) => {
  expect(normalizeVaultFilePath(raw)).toBe(expected);
});

function vaultFixture() {
  const file = Object.assign(new TFile(), { path: 'Draft.md' });
  const vault = {
    getAbstractFileByPath: (path: string) => path === file.path ? file : null,
    read: async () => 'original',
    process: async (_file: TFile, update: (raw: string) => string) => update('original'),
  };
  const ctx: VaultHostBridgeContext = {
    app: { vault } as unknown as App,
    isUnloaded: () => false,
    boardCache: new StoryboardBoardCache(), layoutCache: new BoardLayoutCache(),
    pendingDrafts: new Map(), internalWrites: new Map(),
    vaultChangeListeners: new Set(), vaultRenameListeners: new Set(),
    getSettings: () => DEFAULT_OBSIDIAN_SETTINGS,
    saveSettings: vi.fn(), updateSettings: vi.fn(), openFileAsMarkdown: vi.fn(),
  };
  return { ctx, file, host: createVaultHost(ctx) };
}

describe('createVaultHost', () => {
  it('returns no selection when Obsidian lacks FuzzySuggestModal', async () => {
    await expect(vaultFixture().host.pickVaultFile!()).resolves.toBeNull();
  });

  it('stops exposing both caches when the plugin unloads', () => {
    const { ctx, host } = vaultFixture();
    expect(host.boardCache).toBe(ctx.boardCache);
    expect(host.layoutCache).toBe(ctx.layoutCache);
    ctx.isUnloaded = () => true;
    expect(host.boardCache).toBeUndefined();
    expect(host.layoutCache).toBeUndefined();
  });

  it('rejects stale TFile identities and missing paths but accepts a path-only reference', async () => {
    const { file, host } = vaultFixture();
    const replaced = Object.assign(new TFile(), { path: file.path });
    expect(host.isSameFile!(file, replaced)).toBe(false);
    await expect(host.readFile(replaced)).rejects.toThrow(new Error('File was replaced: Draft.md'));
    await expect(host.readFile({ path: 'Gone.md' })).rejects.toThrow(new Error('File not found: Gone.md'));
    await expect(host.readFile({ path: file.path })).resolves.toBe('original');
  });

  it('only marks the active host and path, releasing the token when processing settles', async () => {
    const { ctx, file, host } = vaultFixture();
    const sibling = createVaultHost(ctx);
    const write = host.processFile(file, () => {
      sibling.markInternalWrite!(file.path, 'wrong host');
      host.markInternalWrite!('Other.md', 'wrong path');
      expect(ctx.internalWrites.size).toBe(0);
      host.markInternalWrite!(file.path, '稿');
      return '稿';
    });
    expect(ctx.internalWrites.get(file.path)).toEqual({ file, size: 3 });
    await expect(write).resolves.toBe('稿');
    expect(ctx.internalWrites.size).toBe(0);
  });

  it('releases the token even if the updater throws', async () => {
    const { ctx, file, host } = vaultFixture();
    await expect(host.processFile(file, () => {
      host.markInternalWrite!(file.path, 'text', 10);
      expect(ctx.internalWrites.get(file.path)?.size).toBe(10);
      throw new Error('aborted');
    })).rejects.toThrow('aborted');
    expect(ctx.internalWrites.size).toBe(0);
  });
});
