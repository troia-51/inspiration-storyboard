import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { MarkdownView, TFile, WorkspaceLeaf, type App, type PluginManifest } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { addVaultLinkItem } from '../src/core/store';
import {
  hasStoryboardFrontmatter, parseBoardFromMarkdown, serializeAndValidateBoardToMarkdown, serializeBoardToMarkdown,
} from '../src/core/storyboardMarkdown';
import type { BoardDocument } from '../src/core/types';
import InspirationStoryboardPlugin from '../src/obsidian/main';
import { VIEW_TYPE_STORYBOARD } from '../src/obsidian/StoryboardView';
import { createObsidianVaultAdapter } from '../src/obsidian/vaultAdapter';
import { boardWithIds, memoryVault } from './propertyFixtures';

vi.mock('obsidian', async () => ({
  ...await import('./obsidianMock'),
  Plugin: class {
    constructor(readonly app: App, readonly manifest: PluginManifest) {}
    async loadData() { return null; }
    addRibbonIcon() {}
    addCommand() {}
    addSettingTab() {}
    registerView() {}
    registerEvent() {}
  },
  PluginSettingTab: class {},
  FuzzySuggestModal: class {},
  Setting: class {},
  requestUrl: vi.fn(),
  FileView: class {},
  TFile: class {},
  TFolder: class {},
  WorkspaceLeaf: class {},
  MarkdownView: class {},
  Notice: class { constructor(message: string) { throw new Error(message); } },
}));

const path = 'Storyboard/B.storyboard.md';
const notice = '==Switch to Storyboard View using the top-right toggle or ribbon icon.==';
const index = '# Storyboard Data';
const board: BoardDocument = {
  ...boardWithIds('c'), id: 'b', slug: 'b', title: 'B',
  judgmentNotes: [{ id: 'n', text: 'zero', x: 1, y: 2, width: 200 }],
};
const original = serializeBoardToMarkdown(board, { userNotes: 'KEEP' });
const addedLink = addVaultLinkItem(board, 'Docs/A.md', { x: 1, y: 1 }, board.updatedAt);
const linkId = addedLink.item!.id;
const linkPrefix = `- link-${linkId}: `;
const linked = serializeBoardToMarkdown(addedLink.board);

function edit(raw: string, before: string, after: string) {
  expect(raw).toContain(before);
  return raw.replace(before, () => after);
}

function parse(raw: string) {
  const parsed = parseBoardFromMarkdown(raw);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed;
}

function boardJson(raw: string) {
  const json = /^## Board Data\n(`{3,})json\n([\s\S]*?)\n\1\n%%$/m.exec(raw);
  if (!json) throw new Error('Missing Board Data JSON');
  return json[2];
}

function header(raw: string) {
  const match = /^---\n([\s\S]*?)^---$/m.exec(raw);
  if (!match) throw new Error('Missing frontmatter');
  return match[1];
}

function appendYaml(yaml: string) {
  return edit(original, '\n---\n', '\n' + yaml + '\n---\n');
}

async function openBoard(raw: string) {
  const { host, files } = memoryVault(path, board);
  files.set(path, raw);
  const adapter = createObsidianVaultAdapter(host, { singleFilePath: path });
  const { boards } = await adapter.loadWorkspace();
  expect(boards).toHaveLength(1);
  return { files, save: () => adapter.saveBoard({ ...boards[0], title: 'Next' }) };
}

async function saveMarkdown(raw: string, externalEdit?: string) {
  const { files, save } = await openBoard(raw);
  if (externalEdit !== undefined) files.set(path, externalEdit);
  await save();
  const saved = files.get(path)!;
  expect(parse(saved).board.title).toBe('Next');
  return saved;
}

async function expectRefusedSave(raw: string, externalEdit: string) {
  const { files, save } = await openBoard(raw);
  files.set(path, externalEdit);
  const [result] = await Promise.allSettled([save()]);
  expect.soft(result.status).toBe('rejected');
  expect(files.get(path)).toBe(externalEdit);
}

describe('P0-24 MD-01 · prose and view notice', () => {
  it('keeps the original prose before the notice on save', async () => {
    const before = 'BEFORE_USER_NOTE  \nMore [[reading]]';
    const saved = await saveMarkdown(edit(original, notice, before + '\n' + notice));
    const [prefix, suffix] = saved.split(notice);
    expect(prefix).toContain(before);
    expect(suffix).toContain('KEEP');
  });

  it('keeps four spaces on both lines of an indented code block', async () => {
    const code = '    indented_code()\n    line_two';
    const saved = await saveMarkdown(edit(original, 'KEEP', code));
    expect(parse(saved).userNotes).toBe(code);
    expect(saved).toContain('\n' + code + '\n');
  });

  it('keeps a fenced notice and the surrounding prose when the real notice is removed', async () => {
    const notes = ['Before the example', '~~~', notice, '~~~', 'After the example'].join('\n');
    const raw = edit(edit(original, notice, ''), 'KEEP', notes);
    expect(parse(await saveMarkdown(raw)).userNotes).toBe(notes);
  });
});

describe('P0-25 MD-02 · index boundaries', () => {
  it('keeps the closing fence and tail after a quoted index heading when the real heading changes', async () => {
    const notes = 'Draft\n~~~md\n# Storyboard Data\n~~~\nIMPORTANT_TAIL';
    const raw = edit(edit(original, index, '# Other Heading'), 'KEEP', notes);
    expect(await saveMarkdown(raw)).toContain(notes);
  });

  it('keeps handwritten prose between the index heading and Clipped Cards', async () => {
    const raw = edit(original, '## Clipped Cards', 'MY_DIARY_ENTRY\n## Clipped Cards');
    expect(await saveMarkdown(raw)).toContain('\nMY_DIARY_ENTRY\n');
  });
});

describe('P0-26 MD-03 · competing Board Data blocks', () => {
  it.each([
    ['intact', index], ['renamed', '# Other Heading'], ['removed', ''],
  ])('rejects a second top-level block with the index heading %s', (_, heading) => {
    const blank = serializeBoardToMarkdown({ ...board, items: [], judgmentNotes: [] });
    const start = blank.indexOf('\n%%\n## Board Data\n');
    expect(start).toBeGreaterThan(0);
    const doubled = edit(original, index, heading) + blank.slice(start);
    expect(parseBoardFromMarkdown(doubled).ok).toBe(false);
  });
});

describe('P0-27 MD-04 · ambiguous or lossy Board Data JSON', () => {
  it.each([
    ['duplicate judgmentNotes', '"connections": []', '"judgmentNotes": []'],
    ['nested duplicate text', '"text": "zero"', '"text": "changed"'],
    ['escaped duplicate text', '"text": "zero"', '"\\u0074ext": "changed"'],
    ['unsafe integer', '"connections": []', '"ticket": 9007199254740993'],
  ])('rejects %s', (_, field, extra) => {
    const raw = edit(original, field, field + ', ' + extra);
    expect(() => JSON.parse(boardJson(raw))).not.toThrow();
    expect(parseBoardFromMarkdown(raw).ok).toBe(false);
  });
});

describe('P0-28 MD-05 · managed frontmatter', () => {
  it.each([
    ['block tags and their comment', 'tags:\n  - storyboard\n  - work-secret # USER_TAG_COMMENT'],
    ['flow tags', 'tags: [storyboard, work]'],
  ])('keeps %s when the title changes', async (_, tags) => {
    const yaml = header(await saveMarkdown(edit(original, 'tags:\n  - storyboard', tags)));
    expect(yaml).toContain(tags);
    expect(yaml.match(/^tags:/gm)).toHaveLength(1);
    expect(yaml).toMatch(/^storyboard-title: (?:Next|"Next"|'Next')$/m);
  });

  it('keeps the inline comment on the updated title', async () => {
    const raw = edit(original, 'storyboard-title: "B"', 'storyboard-title: "B" # TITLE_COMMENT');
    expect(header(await saveMarkdown(raw))).toMatch(/^storyboard-title: (?:Next|"Next"|'Next') +# TITLE_COMMENT$/m);
  });
});

describe('P0-29 MD-06 · frontmatter boundaries', () => {
  it('rejects a missing closing delimiter followed by prose and a horizontal rule', () => {
    const raw = edit(original, '\n---\n', '\nFIRST_PARAGRAPH\n---\n');
    expect(parseBoardFromMarkdown(raw).ok).toBe(false);
  });

  it('rejects a commented closing delimiter', () => {
    expect(parseBoardFromMarkdown(edit(original, '\n---\n', '\n--- # final\n')).ok).toBe(false);
  });

  it('keeps an explicit mapping key and its value', async () => {
    const mapping = '? client\n: SECRET_VALUE';
    expect(header(await saveMarkdown(appendYaml(mapping)))).toContain(mapping);
  });
});

function withThumbnail(thumbnailAsset: string) {
  return serializeBoardToMarkdown({ ...board, items: [{ ...board.items[0], thumbnailAsset }] });
}

function linkedPath(data: BoardDocument) {
  return data.items.find(item => item.id === linkId)?.vaultLink?.path;
}

describe('P0-30 MD-07 · editable wikilinks', () => {
  it('updates the linked path and keeps the heading and alias on save', async () => {
    const link = '[[Docs/B.md#Section|MyAlias]]';
    const raw = edit(linked, '[[Docs/A.md]]', link);
    expect.soft(linkedPath(parse(raw).board)).toBe('Docs/B.md');
    const saved = await saveMarkdown(raw);
    expect(saved).toContain(linkPrefix + link);
    expect(linkedPath(parse(saved).board)).toBe('Docs/B.md');
    expect(linkedPath(JSON.parse(boardJson(saved)))).toBe('Docs/B.md');
  });

  it('keeps the display width on an edited image embed', async () => {
    const link = '![[Pics/y.png|80]]';
    const raw = edit(withThumbnail('Pics/x.png'), '![[Pics/x.png]]', link);
    const saved = await saveMarkdown(raw);
    expect(saved).toContain('asset-c-thumbnail: ' + link);
    expect(parse(saved).board.items[0].thumbnailAsset).toBe('Pics/y.png');
  });

  it('rejects duplicate Linked Files entries for one card', () => {
    const line = linkPrefix + '[[Docs/A.md]]';
    const raw = edit(linked, line, line + '\n' + linkPrefix + '[[Docs/B.md]]');
    expect(parseBoardFromMarkdown(raw).ok).toBe(false);
  });

  it('refuses to overwrite an unsafe external edit to a native image embed', async () => {
    const raw = withThumbnail('a.png');
    await expectRefusedSave(raw, edit(raw, '![[a.png]]', '![[b#.png]]'));
  });
});

describe('P0-31 MD-08 · conflicting link sources', () => {
  it('ignores a fenced Linked Files example before Embedded Files', () => {
    const example = `~~~\n## Linked Files\n${linkPrefix}[[Hijacked.md]]\n~~~`;
    const raw = edit(linked, '## Embedded Files', example + '\n\n## Embedded Files');
    expect(linkedPath(parse(raw).board)).toBe('Docs/A.md');
  });

  it('keeps the newer JSON path when the visible link still matches the loaded board', async () => {
    const external = edit(linked, '"path": "Docs/A.md"', '"path": "Docs/Latest.md"');
    const saved = await saveMarkdown(linked, external);
    expect(linkedPath(JSON.parse(boardJson(saved)))).toBe('Docs/Latest.md');
    expect(saved).toContain(linkPrefix + '[[Docs/Latest.md]]');
    expect(linkedPath(parse(saved).board)).toBe('Docs/Latest.md');
  });

  it('refuses to overwrite divergent visible and JSON edits since load', async () => {
    const external = edit(linked, '"path": "Docs/A.md"', '"path": "Docs/Latest.md"');
    await expectRefusedSave(linked, edit(external, '[[Docs/A.md]]', '[[Docs/B.md]]'));
  });
});

describe('P0-32 R2-04 · shared vault image after removing its original card', () => {
  const embed = 'asset-a-thumbnail: ![[Photos/private.jpg]]';

  function removeOwnerFromJson() {
    const shared = boardWithIds('a', 'z');
    for (const item of shared.items) item.thumbnailAsset = 'Photos/private.jpg';
    const raw = serializeAndValidateBoardToMarkdown(shared);
    const json = boardJson(raw);
    const data: BoardDocument = JSON.parse(json);
    data.items = data.items.filter(item => item.id !== 'a');
    expect(data.items[0].thumbnailAsset).toBe('storyboard-vault-asset-a-thumbnail.jpg');
    return edit(raw, json, JSON.stringify(data, null, 2));
  }

  it('resolves the surviving card through the original embed and keeps the image on save', async () => {
    const raw = removeOwnerFromJson();
    expect(raw).toContain(embed);
    const survivor = [{ id: 'z', thumbnailAsset: 'Photos/private.jpg' }];
    expect.soft(parse(raw).board.items).toMatchObject(survivor);
    const saved = await saveMarkdown(raw);
    expect(parse(saved).board.items).toMatchObject(survivor);
    expect(saved).toContain('![[Photos/private.jpg]]');
  });

  it.each([
    ['missing', ''], ['unsafe', 'asset-a-thumbnail: ![[../private.jpg]]'],
  ])('rejects the unresolved shared reference when the embed is %s', (_, replacement) => {
    const raw = edit(removeOwnerFromJson(), embed, replacement);
    expect(parseBoardFromMarkdown(raw).ok).toBe(false);
  });
});

describe('P0-33 R2-05 · multiline YAML', () => {
  it.each([
    ['flow mapping', 'memo: {\ntags: bar,\nstoryboard-title: foo\n}'],
    ['double-quoted scalar', 'memo: "abc\ntags: bar\nfoo"'],
  ])('keeps a complete %s containing managed-looking lines', async (_, memo) => {
    const saved = await saveMarkdown(appendYaml(memo));
    expect(header(saved)).toContain(memo + '\n');
    expect(hasStoryboardFrontmatter(saved)).toBe(true);
  });
});

describe('P1-08 MD-09 · unsupported schema versions', () => {
  describe.each(['2', '0', 'invalid'])('schema-version: %s', version => {
    const changedVersion = () => edit(original, 'schema-version: 1', 'schema-version: ' + version);

    it('rejects the file on parse', () => {
      expect(parseBoardFromMarkdown(changedVersion()).ok).toBe(false);
    });

    it('refuses to overwrite an externally changed version with version 1', async () => {
      await expectRefusedSave(original, changedVersion());
    });
  });
});

describe('P2-11 MD-10 · legitimate Markdown in user notes', () => {
  it.each([
    ['Setext H1', 'My Heading\n======='],
    ['fenced conflict example', '~~~text\n<<<<<<< demo\n~~~'],
  ])('reads and saves a %s without reporting a merge conflict', async (_, notes) => {
    const raw = edit(original, 'KEEP', notes);
    expect(parse(raw).userNotes).toBe(notes);
    const saved = await saveMarkdown(raw);
    expect(parse(saved).userNotes).toBe(notes);
  });

  it('round-trips an indented equals line through validated serialization', () => {
    const notes = '  =======\nBody';
    const parsed = parse(edit(original, 'KEEP', notes));
    const saved = serializeAndValidateBoardToMarkdown(parsed.board, { userNotes: parsed.userNotes });
    expect(parsed.userNotes).toBe(notes);
    expect(parse(saved).userNotes).toBe(notes);
  });
});

describe('P2-12 MD-11 · uncached Markdown detection', () => {
  async function openMarkdown(raw: string) {
    const file = Object.assign(new TFile(), { path: 'Notes/B.md', extension: 'md' });
    const leaf = new WorkspaceLeaf();
    leaf.view = Object.assign(new MarkdownView(leaf), { leaf, file, containerEl: { querySelector: () => null } });
    leaf.setViewState = vi.fn(async () => {});
    const workspace = Object.assign(new EventEmitter(), { getActiveViewOfType: () => leaf.view });
    const app = {
      workspace,
      metadataCache: { getFileCache: () => null },
      vault: {
        configDir: '.obsidian', adapter: { getResourcePath: (name: string) => name },
        cachedRead: async () => raw,
      },
    };
    const plugin = new InspirationStoryboardPlugin(app as unknown as App, { id: 'storyboard' } as PluginManifest);
    await plugin.onload();
    try {
      workspace.emit('file-open', file);
      await setImmediate();
      expect(leaf.setViewState, 'frontmatter length ' + header(raw).length).toHaveBeenCalledWith(expect.objectContaining({
        type: VIEW_TYPE_STORYBOARD, state: expect.objectContaining({ file: file.path, boardId: 'b' }),
      }));
    } finally {
      plugin.onunload();
    }
  }

  it('auto-opens a regular .md storyboard even when its frontmatter exceeds 8192 characters', async () => {
    await openMarkdown(original);
    const large = appendYaml('desc: |\n  ' + 'z'.repeat(8500));
    expect(hasStoryboardFrontmatter(large)).toBe(true);
    await openMarkdown(large);
  });
});

describe('P2-14 R2-11 · native image names', () => {
  it('keeps a native filename resembling a vault reference when its embed is removed', () => {
    const image = 'storyboard-vault-asset-c-thumbnail.jpg';
    const raw = edit(withThumbnail(image), 'asset-c-thumbnail: ![[' + image + ']]', '');
    expect(parse(raw).board.items[0].thumbnailAsset).toBe(image);
  });
});

describe('P2-15 R2-12 · YAML scalars, anchors, comments and escaped keys', () => {
  const escapedTitle = '"storyboard-\\u0074itle": "OLD_ESCAPED"';

  it('keeps the exact trailing blank lines of a |+ scalar separate from later spacing', async () => {
    const raw = edit(original, 'schema-version: 1', 'memo: |+\n  Keep me\n\n\nschema-version: 1\n');
    const yaml = header(await saveMarkdown(raw));
    expect(/^memo: \|\+\n  Keep me(\n+)/m.exec(yaml)?.[1]).toBe('\n\n\n');
  });

  it('keeps a managed field anchor before the custom alias that references it', async () => {
    const raw = edit(appendYaml('memo: *bid'), 'storyboard-id: b', 'storyboard-id: &bid b');
    const yaml = header(await saveMarkdown(raw));
    expect(yaml).toMatch(/^storyboard-id: &bid (?:b|"b"|'b')\n[\s\S]*?^memo: \*bid$/m);
  });

  it('keeps a standalone indented comment after a managed field', async () => {
    const raw = edit(original, 'storyboard-id: b', 'storyboard-id: b\n  # KEEP INDENTED');
    expect(header(await saveMarkdown(raw))).toMatch(/^  # KEEP INDENTED$/m);
  });

  it('rejects an escaped duplicate of storyboard-title', () => {
    expect(parseBoardFromMarkdown(appendYaml(escapedTitle)).ok).toBe(false);
  });

  it('updates a single escaped title without creating a second key', async () => {
    const raw = edit(original, 'storyboard-title: "B"', escapedTitle);
    const yaml = header(await saveMarkdown(raw)).replaceAll('\\u0074', 't');
    const titles = yaml.match(/^(?:storyboard-title|"storyboard-title"|'storyboard-title'):.*$/gm);
    expect(titles).toEqual([expect.stringMatching(/: (?:Next|"Next"|'Next')$/)]);
  });
});

describe('Wave 4 · YAML mapping boundaries', () => {
  it.each([
    '"label": work', "'label': work", '[a, b]: work', '&key "label": work', '? "label"\n  : work',
  ])('keeps a nested mapping starting with %s', async child => {
    const mapping = 'memo:\n  ' + child + '\n  other: 1';
    expect(header(await saveMarkdown(appendYaml(mapping)))).toContain(mapping);
  });

  it.each([
    'meta: &m\n  "a": 1',
    "aliases: [the '90s]",
    'aliases: [&tag "a]b"]',
    '? solo_key\nother: 1',
    '? client\n# note\n: val',
    '? "storyboard-titlex # 1"\n: custom',
    '? "a # 1"\n: one\n? "a # 2"\n: two',
  ])('preserves %s on save', async yaml => {
    expect(header(await saveMarkdown(appendYaml(yaml)))).toContain(yaml);
  });

  it('rejects trailing data after a quoted explicit key', () => {
    expect(parseBoardFromMarkdown(appendYaml('? "a # 1" garbage\n: val')).ok).toBe(false);
  });

  it.each(['[a, b]', '{a: b}', '"word"', "'word'"])('allows only comments and blanks after %s', async value => {
    const yaml = 'memo: ' + value + '\n\n  # note';
    expect(header(await saveMarkdown(appendYaml(yaml)))).toContain(yaml);
    expect(parseBoardFromMarkdown(appendYaml(yaml + '\n  extra')).ok).toBe(false);
  });

  it('rejects a non-mapping line with 50,000 trailing spaces in under 5 ms at the median', () => {
    const raw = appendYaml('a' + ' '.repeat(50_000));
    parseBoardFromMarkdown(appendYaml('a' + ' '.repeat(500)));
    const samples: number[] = [];
    for (let i = 0; i < 3; i++) {
      const start = performance.now();
      const result = parseBoardFromMarkdown(raw);
      const elapsed = performance.now() - start;
      expect(result.ok).toBe(false);
      expect(elapsed).toBeLessThan(250);
      samples.push(elapsed);
    }
    expect(samples.sort((a, b) => a - b)[1]).toBeLessThan(5);
  });

  it('ignores a tag in a schema comment but rejects a string-typed version', async () => {
    const schema = 'schema-version: # important !check\n  1';
    const raw = edit(original, 'schema-version: 1', schema);
    expect(header(await saveMarkdown(raw))).toContain(schema);
    expect(parseBoardFromMarkdown(edit(original, 'schema-version: 1', 'schema-version: !!str 1')).ok).toBe(false);
  });
});

describe('Wave 4 · tags', () => {
  const defaults = 'tags:\n  - storyboard';

  it.each([
    ['tags: |\n  work', defaults + '\n  - |\n    work'],
    ['tags: foo\n  bar', defaults + '\n  - foo\n    bar'],
    ['tags: "null"', 'tags: [storyboard, "null"]'],
    ['tags: [[storyboard]]', 'tags: [storyboard, [storyboard]]'],
    ['tags: [["storyboard"]]', 'tags: [storyboard, ["storyboard"]]'],
    ['tags:\n  - "storyboardx # 1"', defaults + '\n  - "storyboardx # 1"'],
  ])('adds storyboard once and keeps the original value of %s', async (tags, expected) => {
    const saved = await saveMarkdown(edit(original, defaults, tags));
    const field = header(saved).match(/^tags:[\s\S]*/m)?.[0];
    expect(field).toBe(expected + '\n');
    expect(header(await saveMarkdown(saved))).toBe(header(saved));
  });

  it('keeps a plain tag containing flow punctuation or quotes as one block item', async () => {
    for (const value of ['item[1]', 'foo]bar', 'a{b}', 'a,b', 'a, "b', 'a"b', "it's"]) {
      const saved = await saveMarkdown(edit(original, defaults, 'tags: ' + value));
      expect(header(saved)).toContain(defaults + '\n  - ' + value + '\n');
      expect(header(await saveMarkdown(saved))).toBe(header(saved));
    }
  });

  it('keeps the author mapping as a separate tag list item', async () => {
    const saved = await saveMarkdown(edit(original, defaults, 'tags:\n  "author": "Alice"'));
    const field = header(saved).match(/^tags:[\s\S]*/m)?.[0];
    expect(field).toMatch(/^tags:\n  - storyboard\n  -(?: |\n    )"author": "Alice"\n$/);
    expect(header(await saveMarkdown(saved))).toBe(header(saved));
  });

  it.each(['null', 'Null', 'NULL', '~'])('treats unquoted %s as an empty tag list', async value => {
    const saved = await saveMarkdown(edit(original, defaults, 'tags: ' + value));
    expect(header(saved)).toContain('tags: [storyboard]\n');
  });

  it('refuses to overwrite a quoted tag with trailing garbage', async () => {
    await expectRefusedSave(original, edit(original, defaults, 'tags:\n  - "storyboardx # 1" garbage'));
  });
});

describe('Wave 4 · Markdown section boundaries', () => {
  it('keeps a handwritten todo after a fenced code block in Clipped Cards', async () => {
    const cards = '## Clipped Cards\n- c';
    const note = '```text\nexample\n```\n- my handwritten todo';
    const raw = edit(original, cards, cards + '\n\n' + note);
    expect(await saveMarkdown(raw)).toContain(note);
  });

  it.each(['', '  \t'])('regenerates each card once across blank lines %j and keeps a handwritten list', async gap => {
    const raw = serializeBoardToMarkdown(boardWithIds('first', 'second'));
    const diary = 'MY_DIARY_ENTRY\n- my todo';
    const spaced = ['## Clipped Cards', gap, '- first', gap, '- second', '', diary].join('\n');
    const saved = await saveMarkdown(edit(raw, '## Clipped Cards\n- first\n- second', spaced));
    expect(saved.match(/^- .+$/gm)).toEqual(['- first', '- second', '- my todo']);
    expect(saved).toContain(diary);
  });

  it.each(['```', '~~~'])('requires a closing %s fence before the generated index', fence => {
    const userNotes = fence + 'md\nExample';
    expect(() => serializeAndValidateBoardToMarkdown(board, { userNotes })).toThrow();
    const closed = userNotes + '\n' + fence;
    expect(parse(serializeAndValidateBoardToMarkdown(board, { userNotes: closed })).userNotes).toBe(closed);
  });
});
