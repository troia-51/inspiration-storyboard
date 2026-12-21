// @vitest-environment happy-dom
import type { App as ObsidianApp } from 'obsidian';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import type { WorkspaceAdapter } from '../src/api/storageAdapter';
import {
  extractVaultNotePreview, isObsidianLocalLink, parseObsidianLink, type VaultNoteCaptureResult,
} from '../src/core/obsidianLinkParser';
import { buildPublicSnapshot } from '../src/core/publishFilter';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { addVaultLinkItem, createBoard, demoteBoardItemToInbox, rewriteVaultLinkPath } from '../src/core/store';
import { parseBoardFromMarkdown, serializeAndValidateBoardToMarkdown } from '../src/core/storyboardMarkdown';
import { validateBoardDocument } from '../src/core/types';
import {
  createObsidianVaultAdapter, DEFAULT_OBSIDIAN_SETTINGS, type ObsidianVaultHost,
} from '../src/obsidian/vaultAdapter';
import { captureVaultNoteSnapshotFromObsidian } from '../src/obsidian/vaultNoteCapture';

const open = 'obsidian://open?vault=My%20Vault&file=Notes%2FStudy%20A';
const advanced = 'obsidian://advanced-uri?vault=My+Vault&filepath=Notes%2FStudy%20A.md&heading=Intro';
const boardPath = 'Storyboard/Desk.storyboard.md';
const notePath = 'Notes/Study A.md';
const markdown = '---\ntitle: "Field notes"\ntags: [one, two, three, four]\n---\nFirst **observation**.\n\nSee [[Spec|details]].';
const timestamp = '2026-12-20T08:00:00Z';
const board = createBoard({ slug: 'desk', title: 'Desk', published: true, updatedAt: timestamp });

describe('Obsidian clipboard links', () => {
  it('decodes open and Advanced URI targets once, including Markdown labels and headings', () => {
    expect(parseObsidianLink(open)).toEqual({ kind: 'obsidian-uri', targetVault: 'My Vault', file: 'Notes/Study A' });
    expect(parseObsidianLink(advanced)).toEqual({ kind: 'obsidian-uri', targetVault: 'My Vault', file: notePath });
    expect(parseObsidianLink('[Open this](' + open + '%23Part%201)')).toEqual(parseObsidianLink(open));
    expect(parseObsidianLink('[Label](' + advanced + ')')).toEqual(parseObsidianLink(advanced));
    expect(parseObsidianLink('obsidian://open?file=100%252F')).toEqual({ kind: 'obsidian-uri', file: '100%2F' });
  });

  it.each(['[[筆記]]', ' [[筆記|顯示名稱]] ', '[[筆記#一]]', '[[筆記#一|別名]]'])('resolves only the file in %s', raw => {
    expect(parseObsidianLink(raw)).toEqual({ kind: 'wikilink', file: '筆記' });
    expect(isObsidianLocalLink(raw)).toBe(true);
  });

  it.each([
    'obsidian://open?vault=V&file=Note check this out',
    'obsidian://advanced-uri?filepath=Note#Heading more',
    '[Open this](obsidian://open?file=Note\tmore)',
    '[A](obsidian://open?file=One) and [B](obsidian://open?file=Two)',
    '[A](obsidian://open?file=One)[B](obsidian://open?file=Two)',
  ])('leaves prose and multiple links on the clipboard untouched for %s', raw => {
    expect(parseObsidianLink(raw)).toBeNull();
    expect(isObsidianLocalLink(raw)).toBe(false);
  });

  it('does not consume web links, embedded links, empty targets or prose', () => {
    for (const raw of [
      'http://example.org', 'https://github.com/a/b', '[x](https://x.com)', '[[https://example.org]]',
      '[[Note]]\n[[Other]]', open + '\nmore', 'see [[Note]]', '[[Note]] and [[Two]]', '![[Picture]]',
      '', '[[ ]]', '[[|label]]', '[[#heading]]', 'obsidian://open?vault=Other', 'obsidian://open?file=%20',
      'obsidian://advanced-uri?filepath=', 'obsidian://new?file=Bad', '[incomplete](' + open,
    ]) {
      expect(parseObsidianLink(raw), raw).toBeNull();
      expect(isObsidianLocalLink(raw), raw).toBe(false);
    }
  });
});

describe('Vault note preview', () => {
  it('stops inline YAML tags before a comment containing brackets', () => {
    const note = '---\ntags: [alpha, beta] # [note]\n---';
    expect(extractVaultNotePreview(note, 'Filename').tags).toEqual(['alpha', 'beta']);
  });

  it('reads YAML properties and produces independent paragraphs without comments or embedded paths', () => {
    const note = [
      "\uFEFF---", "title: 'Ava''s study' # internal", 'tags:', '  - sketch', '  - "research/a"',
      'other:', '  title: Wrong', '---', '# Heading', 'A **bold** [[Note#Part|alias]]', 'and [link](https://x.com).',
      '', '%%private', 'comment%%', '<!-- hidden -->', '![[private.jpg|200]]', '', '> See [[Other]].',
    ].join('\r\n');
    expect(extractVaultNotePreview(note, 'Filename')).toEqual({
      title: "Ava's study", tags: ['sketch', 'research/a'],
      description: 'Heading\n\nA bold alias and link.\n\nSee Other.',
    });
    expect(extractVaultNotePreview(markdown, 'Filename')).toEqual({
      title: 'Field notes', tags: ['one', 'two', 'three', 'four'], description: 'First observation.\n\nSee details.',
    });
  });

  it('keeps the filename for automatic renames, including with an H1 or empty body', () => {
    expect(extractVaultNotePreview('---\ntags: a, b\n---\n# Other title', 'Study A'))
      .toEqual({ title: 'Study A', tags: ['a', 'b'], description: 'Other title' });
    expect(extractVaultNotePreview('---\ntitle: ""\n---\n%%hidden%%', 'Study A'))
      .toEqual({ title: 'Study A', tags: [] });
  });

  it('preserves filenames, link text and plain arithmetic while cleaning inline markup', () => {
    const text = '---\ntitle: 123\n---\n[[some_file_name]] %%ignore%% _uses_ **2 * 3 * 4**.\n\n![Chart](assets/test.png)';
    expect(extractVaultNotePreview(text, 'File')).toEqual({
      title: 'File', tags: [], description: 'some_file_name uses 2 * 3 * 4.\n\nChart',
    });
  });

  it('counts the ellipsis within the limit and keeps surrogate pairs intact', () => {
    expect(extractVaultNotePreview('short', 'File', 5).description).toBe('short');
    expect(extractVaultNotePreview('abcdefgh', 'File', 5).description).toBe('abcd…');
    expect(extractVaultNotePreview('abc🍎xyz', 'File', 5).description).toBe('abc…');
    expect(extractVaultNotePreview('long', 'File', 0).description).toBeUndefined();
    expect(extractVaultNotePreview('a'.repeat(4001), 'File').description).toBe('a'.repeat(3999) + '…');
  });
});

function vaultFile(path: string) {
  return { path, extension: path.split('.').pop() };
}

function obsidian() {
  const note = vaultFile(notePath);
  const attachment = vaultFile('Photo.png');
  const getFirstLinkpathDest = vi.fn((name: string) => name === 'Study A' ? note : null);
  const vault = {
    getName: () => 'My Vault', configDir: '.custom-settings',
    getAbstractFileByPath: vi.fn((path: string) => path === 'Notes' ? { path, children: [] }
      : [note, attachment].find(file => file.path === path) ?? null),
    cachedRead: vi.fn(async () => markdown),
    read: vi.fn(async () => '# Heading\n\nBody'),
  };
  const app = { vault, metadataCache: { getFirstLinkpathDest } } as unknown as ObsidianApp;
  const capture = (raw: string, source?: string | null) => captureVaultNoteSnapshotFromObsidian(app, raw, source);
  return { vault, capture, note, getFirstLinkpathDest };
}

describe('Local file resolution', () => {
  it('uses the sibling Markdown note when a folder matches the extensionless link', async () => {
    const { capture, vault, getFirstLinkpathDest } = obsidian();
    const folder = { path: 'Projects/Alpha', children: [] };
    const file = vaultFile('Projects/Alpha.md');
    vault.getAbstractFileByPath.mockImplementation(path =>
      path === folder.path ? folder : path === file.path ? file : null);
    expect(await capture('[[Projects/Alpha]]')).toMatchObject({ ok: true, snapshot: { path: file.path } });
    expect(vault.cachedRead).toHaveBeenCalledWith(file);
    expect(getFirstLinkpathDest).not.toHaveBeenCalled();
  });

  it('tries the metadata cache relative to the normalized board path even after folder matches', async () => {
    const { capture, vault, getFirstLinkpathDest } = obsidian();
    vault.getAbstractFileByPath.mockImplementation(path => ({ path, children: [] }));
    expect(await capture('[[Study A]]', '/Storyboard//Desk.storyboard.md/'))
      .toMatchObject({ ok: true, snapshot: { path: notePath } });
    expect(getFirstLinkpathDest).toHaveBeenCalledWith('Study A', boardPath);
  });

  it('blocks mixed-case config paths before lookup and after resolving short links', async () => {
    const { capture, vault, getFirstLinkpathDest } = obsidian();
    vault.configDir = '/Settings//Vault/';
    for (const path of ['.Obsidian/secret.md', 'settings/VAULT/secret.md']) {
      expect(await capture('[[' + path + ']]')).toMatchObject({ ok: false, reason: 'blocked-file' });
      expect(vault.getAbstractFileByPath).not.toHaveBeenCalled();
    }
    getFirstLinkpathDest.mockReturnValueOnce(vaultFile('Settings/vault/secret.md'));
    expect(await capture('[[secret]]')).toMatchObject({ ok: false, reason: 'blocked-file' });
    expect(vault.cachedRead).not.toHaveBeenCalled();
  });

  it('blocks the current file even when the board path needs normalization', async () => {
    const { capture, vault } = obsidian();
    expect(await capture(open, '/Notes//Study A.md/')).toMatchObject({ ok: false, reason: 'blocked-file' });
    expect(vault.cachedRead).not.toHaveBeenCalled();
  });

  it('uses the same vault, tries .md, and reads the direct path for Advanced URI', async () => {
    const { capture, vault, note, getFirstLinkpathDest } = obsidian();
    for (const raw of [open, advanced]) {
      expect(await capture(raw)).toEqual({ ok: true, snapshot: {
        path: notePath, title: 'Field notes', description: 'First observation.\n\nSee details.',
        tags: ['one', 'two', 'three', 'four'],
      } });
    }
    expect(vault.cachedRead).toHaveBeenCalledWith(note);
    expect(vault.read).not.toHaveBeenCalled();
    expect(getFirstLinkpathDest).not.toHaveBeenCalled();
  });

  it('resolves a wikilink relative to the board, falling back to read and the real basename', async () => {
    const { capture, getFirstLinkpathDest, vault } = obsidian();
    Reflect.deleteProperty(vault, 'cachedRead');
    expect(await capture('[[Study A#Section|Alias]]', boardPath)).toEqual({
      ok: true, snapshot: { path: notePath, title: 'Study A', description: 'Heading\n\nBody', tags: [] },
    });
    expect(getFirstLinkpathDest).toHaveBeenCalledWith('Study A', boardPath);
    expect(vault.read).toHaveBeenCalledOnce();
  });

  it('rejects a different vault before lookup and distinguishes missing files from unsupported input', async () => {
    const { capture, vault } = obsidian();
    expect(await capture('https://example.org')).toMatchObject({ ok: false, reason: 'not-obsidian-link' });
    expect(await capture(open.replace('My%20Vault', 'Other'))).toMatchObject({ ok: false, reason: 'wrong-vault' });
    expect(vault.getAbstractFileByPath).not.toHaveBeenCalled();
    expect(await capture('[[Missing]]')).toMatchObject({ ok: false, reason: 'not-found' });
    expect(vault.cachedRead).not.toHaveBeenCalled();
  });

  it('retries a failed cached read and returns a failure if the note disappeared', async () => {
    const { capture, vault } = obsidian();
    vault.cachedRead.mockRejectedValue(new Error('Cache miss'));
    expect(await capture(open)).toMatchObject({ ok: true, snapshot: { title: 'Study A' } });
    vault.read.mockRejectedValueOnce(new Error('Removed'));
    expect(await capture(open)).toMatchObject({ ok: false, reason: 'not-found' });
  });

  it('does not retry against a file moved into the config directory during a cache miss', async () => {
    const { capture, vault, note } = obsidian();
    vault.cachedRead.mockImplementationOnce(async () => {
      note.path = '.obsidian/Hidden.md';
      throw new Error('Moved');
    });
    expect(await capture(open)).toMatchObject({ ok: false, reason: 'blocked-file' });
    expect(vault.read).not.toHaveBeenCalled();
  });

  it('blocks folders, unsafe paths, configuration, storyboards and the current file even via the cache', async () => {
    const { vault, capture, getFirstLinkpathDest } = obsidian();
    for (const path of ['Notes', '../escape', '/absolute', '.obsidian/config', '.custom-settings/file.md',
      'Other.STORYBOARD.md', notePath]) {
      expect(await capture('[[' + path + ']]', notePath), path).toMatchObject({ ok: false, reason: 'blocked-file' });
    }
    getFirstLinkpathDest.mockReturnValueOnce(vaultFile('.obsidian/Private.md'));
    expect(await capture('[[Private]]')).toMatchObject({ ok: false, reason: 'blocked-file' });
    expect(await capture('obsidian://open?file=..%2Fsecret')).toMatchObject({ ok: false, reason: 'blocked-file' });
    expect(vault.cachedRead).not.toHaveBeenCalled();
    expect(vault.read).not.toHaveBeenCalled();
  });

  it('keeps attachments as path-only links and handles an in-flight rename', async () => {
    const { capture, vault, note } = obsidian();
    expect(await capture('[[Photo.png]]')).toEqual({
      ok: true, snapshot: { path: 'Photo.png', title: 'Photo.png', tags: [] },
    });
    expect(vault.cachedRead).not.toHaveBeenCalled();
    vault.cachedRead.mockImplementationOnce(async () => {
      note.path = 'Moved/Study B.md';
      return 'Private';
    });
    expect(await capture(open)).toMatchObject({ ok: true, snapshot: { path: note.path, title: 'Study B' } });
  });
});

it('round-trips snapshots, renames only auto titles and excludes all private text from Inbox and public output', () => {
  const preview = extractVaultNotePreview('---\ntags: [secret-tag]\n---\n# Private heading\n\nConfidential text', 'Study A');
  const first = addVaultLinkItem(board, notePath, { x: 8, y: 20 }, timestamp, preview);
  const second = addVaultLinkItem(first.board, notePath, { x: 36, y: 44 }, timestamp, { ...preview, title: 'Explicit title' });
  expect(validateBoardDocument(second.board)).toBe(true);
  const raw = serializeAndValidateBoardToMarkdown(second.board);
  expect(raw).toContain('[[Notes/Study A.md]]');
  const parsed = parseBoardFromMarkdown(raw);
  if (!parsed.ok) throw new Error(parsed.error);
  expect(parsed.board).toEqual(second.board);
  const renamed = rewriteVaultLinkPath(parsed.board, notePath, 'Moved/Study B.md');
  expect(renamed.items.map(item => item.title)).toEqual(['Study B', 'Explicit title']);
  for (const item of renamed.items) {
    expect(item).toMatchObject({
      sourceKind: 'other', vaultLink: { path: 'Moved/Study B.md' }, tags: ['secret-tag'],
      description: 'Private heading\n\nConfidential text',
    });
    expect(demoteBoardItemToInbox([], renamed, item.id)).toEqual({ board: renamed, inbox: [], returnedItem: null });
  }
  const { snapshot } = buildPublicSnapshot(DEFAULT_OBSIDIAN_SETTINGS.site, [renamed]);
  expect(snapshot.boards[0].items).toEqual([]);
  expect(JSON.stringify(snapshot)).not.toMatch(/Confidential text|Private heading|secret-tag|Study B|Explicit title/);
});

// Exercise the real single-file adapter and re-read the saved storyboard after each gesture.
function workspace() {
  const { vault, capture } = obsidian();
  let raw = serializeAndValidateBoardToMarkdown(board);
  const host = {
    getMarkdownFiles: vi.fn(() => []),
    getFileByPath: (path: string) => path === boardPath ? { path } : vault.getAbstractFileByPath(path),
    readFile: async () => raw,
    processFile: async (_, update) => (raw = update(raw)),
    getSettings: () => DEFAULT_OBSIDIAN_SETTINGS, saveSettings: vi.fn(),
    createFile: vi.fn(), trashFile: vi.fn(), ensureFolder: vi.fn(), exists: vi.fn(),
    createBinary: vi.fn(), requestUrl: vi.fn(), getResourcePath: vi.fn(),
    resolveVaultNoteLink: vi.fn(capture), openVaultFile: vi.fn(),
  } satisfies ObsidianVaultHost;
  const adapter = createObsidianVaultAdapter(host, { singleFilePath: boardPath });
  const captureUrl = vi.spyOn(adapter, 'captureUrl').mockImplementation(async url => ({
    id: url.includes('github.com') ? 'repo' : 'post', sourceKind: 'other', title: url, url, tags: [], createdAt: timestamp,
  }));
  function saved() {
    const parsed = parseBoardFromMarkdown(raw);
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.board;
  }
  return { adapter, host, saved, captureUrl };
}

describe('Paste and submit in the mounted editor', () => {
  let container: HTMLElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(740);
    container = document.body.appendChild(document.createElement('div'));
    container.className = 'sb-obsidian-root';
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function one<T extends HTMLElement = HTMLElement>(selector: string) {
    const el = container.querySelector<T>(selector);
    if (!el) throw new Error('Missing ' + selector);
    return el;
  }
  const mount = (adapter: WorkspaceAdapter) => act(async () => {
    root.render(createElement(App, { adapter, disableHashSync: true, singleFileMode: true }));
  });
  const click = (selector: string) => act(async () => one(selector).click());
  const input = () => one<HTMLInputElement>('#sb-url-input');
  async function submit(text: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text);
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('.sb-pocket-add');
  }
  function paste(text: string, target: EventTarget = one('.sb-canvas-stage')) {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.assign(event, { clipboardData: { files: [], getData: (type: string) => type === 'text/plain' ? text : '' } });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it('places one rich sticker on the board and exposes paragraphs, clipping and the original in the drawer', async () => {
    const { adapter, host, saved, captureUrl } = workspace();
    await mount(adapter);
    await act(async () => { expect(paste('[[Study A#Intro|Label]]')).toBe(true); });
    expect(host.resolveVaultNoteLink).toHaveBeenCalledWith('[[Study A#Intro|Label]]', boardPath);
    expect(host.getMarkdownFiles).not.toHaveBeenCalled();
    expect(host.saveSettings).not.toHaveBeenCalled();
    expect(captureUrl).not.toHaveBeenCalled();
    expect(saved().items).toMatchObject([{ vaultLink: { path: notePath }, tags: ['one', 'two', 'three', 'four'] }]);
    expect(one('.vault-note-excerpt').textContent).toBe('First observation.\n\nSee details.');
    expect(one('.vault-note-link-btn').textContent).toBe('[[Field notes]]');
    expect(one('.vault-note-path').textContent).toBe(notePath);
    expect([...container.querySelectorAll('.vault-note-tags .vault-note-tag')].map(t => t.textContent))
      .toEqual(['#one', '#two', '#three']);
    await click('.vault-note-link-btn');
    expect(host.openVaultFile).toHaveBeenCalledWith(notePath);
    await click('.vault-note-excerpt');
    expect(one('.sb-fan-who').textContent).toBe('VAULT NOTE');
    expect([...container.querySelectorAll('.sb-clip-para p')].map(p => p.textContent))
      .toEqual(['First observation.', 'See details.']);
    expect(one('[data-source-remove]').textContent).toBe('Remove from board');
    const openNote = '[data-deck-card="source"] header button.sb-tear-orig-link';
    expect(one(openNote).textContent).toBe('Open in Obsidian ↗');
    await click(openNote);
    expect(host.openVaultFile.mock.calls).toEqual([[notePath], [notePath]]);
    await click('[data-clip-para="1"]');
    expect(saved().judgmentNotes).toMatchObject([{ sourceItemId: saved().items[0].id, text: '[PRINCIPLE] “See details.”' }]);
    expect(paste(open)).toBe(false);
  });

  it('leaves other panes, editing targets, ordinary URLs and overlays alone', async () => {
    const { adapter, host } = workspace();
    await mount(adapter);
    const shell = one('.sb-app-shell');
    const sibling = container.appendChild(document.createElement('div'));
    sibling.tabIndex = 0;
    sibling.focus();
    expect(paste(open, sibling)).toBe(false);
    expect(paste(open, window)).toBe(false);
    const editor = shell.appendChild(document.createElement('textarea'));
    editor.focus();
    expect(paste(open, editor)).toBe(false);
    expect(paste(open, window)).toBe(false);
    editor.remove();
    expect(paste('https://x.com/a/status/1')).toBe(false);
    await click('.sb-tool-inbox');
    expect(paste('[[Study A]]', input())).toBe(false);
    expect(paste(open)).toBe(false);
    expect(host.resolveVaultNoteLink).not.toHaveBeenCalled();
  });

  it('leaves paste on a text node inside a contenteditable descendant to the editor', async () => {
    const { adapter, host } = workspace();
    await mount(adapter);
    const editor = one('.sb-app-shell').appendChild(document.createElement('div'));
    editor.contentEditable = 'true';
    const text = editor.appendChild(document.createElement('span')).appendChild(document.createTextNode('Draft'));
    await act(async () => { expect(paste(open, text)).toBe(false); });
    expect(host.resolveVaultNoteLink).not.toHaveBeenCalled();
  });

  it('uses the new viewport and avoids a card added while the vault read was pending', async () => {
    const { adapter, host, saved } = workspace();
    let finish!: (result: VaultNoteCaptureResult) => void;
    host.resolveVaultNoteLink.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await mount({ ...adapter, pickVaultFile: async () => 'Other.md' });
    await act(async () => { expect(paste(open)).toBe(true); });
    await act(async () => {
      one('.sb-canvas-stage').dispatchEvent(new WheelEvent('wheel', { deltaX: 120, cancelable: true }));
    });
    await click('.sb-tool-vault-link');
    const [first] = saved().items;
    expect(first.vaultLink?.path).toBe('Other.md');
    await act(async () => finish({ ok: true, snapshot: { path: notePath, title: 'Study A', tags: [] } }));
    expect(saved().items).toMatchObject([
      first,
      { vaultLink: { path: notePath }, x: first.x + 28, y: first.y + 24 },
    ]);
  });

  it('deduplicates while a read is pending and accepts the next paste after failure', async () => {
    const { adapter, host, saved } = workspace();
    let finish!: (result: VaultNoteCaptureResult) => void;
    host.resolveVaultNoteLink.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await mount(adapter);
    await act(async () => {
      expect(paste(open)).toBe(true);
      expect(paste(open)).toBe(true);
    });
    await act(async () => { expect(paste(open)).toBe(true); });
    expect(host.resolveVaultNoteLink).toHaveBeenCalledOnce();
    await act(async () => finish({ ok: false, reason: 'not-found', message: 'Missing note' }));
    expect(one('[role="alert"]').textContent).toBe('Missing note');
    expect(saved().items).toHaveLength(0);
    await act(async () => { expect(paste(advanced)).toBe(true); });
    expect(host.resolveVaultNoteLink).toHaveBeenCalledTimes(2);
    expect(saved().items).toHaveLength(1);
  });

  it('routes local submissions directly to the board and web captures to Inbox', async () => {
    const { adapter, host, saved, captureUrl } = workspace();
    await mount(adapter);
    await click('.sb-tool-inbox');
    expect(input().type).toBe('text');
    expect(input().getAttribute('inputmode')).toBe('url');
    expect(input().placeholder).toContain('Obsidian');
    await submit('[[Missing]]');
    expect(one('.sb-pocket-error').textContent).toContain('not found');
    expect(input().value).toBe('[[Missing]]');
    await submit('[[Study A]]');
    expect(container.querySelector('[data-inbox-panel]')).toBeNull();
    expect(saved().items).toHaveLength(1);
    expect(host.saveSettings).not.toHaveBeenCalled();
    expect(captureUrl).not.toHaveBeenCalled();
    await click('.sb-tool-inbox');
    expect(input().value).toBe('');
    expect(container.querySelectorAll('[data-inbox-item]')).toHaveLength(0);
    const urls = ['https://x.com/a/status/42', 'https://github.com/org/repo'];
    for (const url of urls) await submit(url);
    expect(captureUrl.mock.calls).toEqual(urls.map(url => [url]));
    expect(container.querySelectorAll('[data-inbox-item]')).toHaveLength(2);
    expect(saved().items).toHaveLength(1);
  });

  it('keeps local links out of the web URL handler when the adapter lacks vault access', async () => {
    const { adapter, captureUrl, saved } = workspace();
    await mount({ ...adapter, resolveVaultNoteLink: undefined });
    await click('.sb-tool-inbox');
    await submit('[Open](' + open + ')');
    expect(one('.sb-pocket-error').textContent).toContain('Obsidian');
    expect(input().value).toContain(open);
    expect(captureUrl).not.toHaveBeenCalled();
    expect(saved().items).toHaveLength(0);
  });
});
