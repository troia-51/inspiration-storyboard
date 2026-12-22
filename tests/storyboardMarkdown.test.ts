import { describe, expect, it } from 'vitest';
import {
  STORYBOARD_MD_SUFFIX, STORYBOARD_SCHEMA_VERSION, extractBoardAssetPaths, hasStoryboardFrontmatter,
  isStoryboardMarkdownPath, parseBoardFromMarkdown, rewriteBoardAssetPaths, serializeBoardToMarkdown,
  serializeAndValidateBoardToMarkdown, type ParseStoryboardResult,
} from '../src/core/storyboardMarkdown';
import { canvasItemToInboxItem, filterItemsForStream } from '../src/core/store';
import { isCanvasItem, isInboxItem, validateBoardDocument, type BoardDocument, type GitHubData } from '../src/core/types';

const date = '2026-12-19T10:30:45.000Z';
const notice = '==Switch to Storyboard View using the top-right toggle or ribbon icon.==';
const dataStart = '%%\n## Board Data\n';
const base = 'content/assets/';

function emptyBoard(): BoardDocument {
  return {
    id: 'board_1', slug: 'board-1', title: 'Design references', description: 'A short description',
    published: false, updatedAt: date, items: [], aiNotes: [], judgmentNotes: [], connections: [],
  };
}

function sample(): BoardDocument {
  const node = { x: -12.5, y: 30, width: 240 };
  const card = { ...node, createdAt: date, tags: ['ideas'], verdict: 'none' as const };
  return {
    ...emptyBoard(), published: true,
    items: [
      {
        ...card, id: 'post', sourceKind: 'x', title: 'A prototype', url: 'https://x.com/ada/status/42',
        verdict: 'keep', rating: 5, tags: ['tools'], notes: 'Try [[Rapid iteration]]',
        thumbnailAsset: base + 'cover.jpg',
        xData: {
          tweetId: '42', handle: 'ada', authorName: 'Ada Chan', verified: true, createdAt: date,
          text: 'Write a small demo.\nThen test it.', metrics: { replies: 1, reposts: 2, likes: 3, views: 4 },
          avatarAsset: '/' + base + 'avatar.png',
          mediaAssets: ['demo.webp', base + 'detail.avif', 'demo.webp'],
          article: { title: 'The full story', previewText: 'First principles', coverAsset: '/' + base + 'cover.jpg' },
        },
      },
      {
        ...card, id: 'pin', sourceKind: 'pinterest', title: 'A poster', verdict: 'reject', rating: 0,
        pinterestData: { description: 'Asymmetric grid', imageAsset: 'pin.jpeg' },
      },
      {
        ...card, id: 'repo', sourceKind: 'github', title: 'A package',
        githubData: { owner: 'ada', repo: 'sketch', description: 'Draw paths', stars: 10, ogAsset: 'og.png' },
      },
      {
        ...card, id: 'shot', sourceKind: 'screenshot', title: 'A capture',
        screenshotData: { caption: 'Save button', imageAsset: 'screenshot.gif' },
      },
      {
        ...card, id: 'link', sourceKind: 'other', title: 'A link',
        description: 'Useful reading', thumbnailAsset: 'thumb.jpg',
      },
    ],
    aiNotes: [
      {
        ...node, id: 'read-post', sourceItemId: 'post', title: 'Read one', commentary: 'Worth testing',
        breakdown: {
          sourceKind: 'x', problem: 'Ambiguity', tradeoff: 'Rework', agentPattern: 'Iterate',
          boundary: 'Low risk', openQuestion: 'Who decides?',
        },
      },
      {
        ...node, id: 'read-pin', breakdown: {
          sourceKind: 'pinterest', layout: 'Columns', palette: 'Neutral', typography: 'Serif', whyItWorks: 'Rhythm',
        },
      },
      {
        ...node, id: 'read-repo', breakdown: {
          sourceKind: 'github', purpose: 'Export', replaces: 'Scripts', whenToUse: 'Batch jobs', friction: 'Setup',
        },
      },
      {
        ...node, id: 'read-link', breakdown: {
          sourceKind: 'other', keyTakeaway: 'Start small', tradeoff: 'Extra work', whenToUse: 'Before release',
        },
      },
    ],
    judgmentNotes: [
      { ...node, id: 'first', sourceItemId: 'post', text: 'Keep the sketch' },
      { ...node, id: 'second', text: 'Follow up\nwith [[Ada]]' },
    ],
    connections: [{ id: 'edge', fromId: 'post', toId: 'first', style: 'dashed', label: 'Why?' }],
    strokes: [{ id: 'redline', points: [[0, 0], [8.5, 3]], color: '#ff0000', width: 2, kind: 'arrow', seed: 5 }],
  };
}

function parse(markdown: string) {
  const result: ParseStoryboardResult = parseBoardFromMarkdown(markdown);
  if (!result.ok) throw new Error(result.error);
  return result;
}

function expectRecovery(markdown: string, conflictDetected = false) {
  const result = parseBoardFromMarkdown(markdown);
  expect(result).toEqual({ ok: false, raw: markdown, conflictDetected, error: expect.stringMatching(/\S/) });
  expect(result).not.toHaveProperty('board');
}

function embeddedSection(markdown: string): string {
  return markdown.split('## Embedded Files\n')[1].split(dataStart)[0].trim();
}

describe('Storyboard Markdown detection', () => {
  it('recognizes only the complete file suffix, including nested vault paths', () => {
    expect(STORYBOARD_MD_SUFFIX).toBe('.storyboard.md');
    expect(STORYBOARD_SCHEMA_VERSION).toBe(1);
    expect(isStoryboardMarkdownPath('📁/看板.storyboard.md')).toBe(true);
    expect(isStoryboardMarkdownPath('Draft.STORYBOARD.MD')).toBe(true);
    for (const path of ['board.md', 'x.storyboard', 'folder.storyboard.md/note.md', 'x.storyboard.md.bak', '']) {
      expect(isStoryboardMarkdownPath(path)).toBe(false);
    }
  });

  it('looks only in a complete top frontmatter block, including BOM and CRLF', () => {
    const marker = 'storyboard-plugin: parsed';
    expect(hasStoryboardFrontmatter('---\n' + marker + '\n---')).toBe(true);
    expect(hasStoryboardFrontmatter('\uFEFF---\r\nfoo: 1\r\nstoryboard-plugin: "parsed" # ok\r\n---\r\n')).toBe(true);
    for (const md of [
      marker, '# Example\n---\n' + marker + '\n---', '---\n' + marker + '\n',
      '---\nfoo: bar\n---\n' + marker + '\n---', '---\n# ' + marker + '\n---',
      '---\nother-' + marker + '\n---', '---\nstoryboard-plugin: parsed-later\n---',
      '---\nexample: |\n  ' + marker + '\n---', '---\nstoryboard-plugin: draft\n---',
    ]) expect(hasStoryboardFrontmatter(md)).toBe(false);
  });
});

describe('readable Markdown and lossless board data', () => {
  it('keeps article prose and all four GitHub bodies in Board Data, and recovers renamed inline images', () => {
    const board = sample();
    const body = '````ts\n  const inner = "```";\n````\n\n%%\n=======\n## Board Data\n末段 🚀\r\n';
    const article = board.items[4];
    const media = 'Attachments/圖 1.png';
    article.articleData = {
      content: 'Full article\n' + body, author: 'Ada Lovelace', siteName: 'Byte Weekly', excerpt: 'An excerpt',
      mediaAssets: [media, 'photo.webp', media], truncated: false, publishedAt: date,
    };
    const repo = board.items[2];
    const github: GitHubData = { ...repo.githubData!, entityKind: 'repo', body: 'Full README\n' + body };
    repo.githubData = github;
    board.items.push(
      { ...repo, id: 'blob', githubData: { ...github, entityKind: 'blob', ref: 'main', filePath: 'src/demo.ts', body } },
      { ...repo, id: 'issue', githubData: { ...github, entityKind: 'issue', number: 17, state: 'open',
        author: 'octocat', body: 'Reproduction\n' + body } },
      { ...repo, id: 'pr', githubData: { ...github, entityKind: 'pr', number: 18, state: 'merged',
        author: 'mona', truncated: true, body: 'Fix details\n' + body } },
    );
    const md = serializeAndValidateBoardToMarkdown(board);
    const summary = md.split(dataStart)[0];
    expect(summary).toContain('Ada Lovelace · Byte Weekly');
    expect(summary).toContain('src/demo.ts');
    expect(summary).toContain('#17 · open');
    expect(summary).toContain('#18 · merged');
    expect(summary).not.toMatch(/Full article|Full README|Reproduction|Fix details|末段/);
    expect(embeddedSection(md)).toContain('asset-link-article-0: ![[' + media + ']]');
    expect(md.split(dataStart)[1]).toContain('storyboard-vault-asset-link-article-0.png');
    expect(extractBoardAssetPaths(board)).toContain(media);
    expect(parse(md).board).toStrictEqual(board);
    expect(serializeAndValidateBoardToMarkdown(parse(md).board, { sourceMarkdown: md })).toBe(md);
    const renamed = 'Edited/圖 2.png';
    const moved = parse(md.replace(media, renamed)).board;
    expect(moved).toEqual(rewriteBoardAssetPaths(board, path => path === media ? renamed : path));
    expect(moved.items[4].articleData?.mediaAssets).toEqual([renamed, 'photo.webp', renamed]);
    expect(canvasItemToInboxItem(article).articleData).toEqual(article.articleData);
    expect(canvasItemToInboxItem(repo).githubData).toEqual(github);
    for (const [query, id] of [['lovelace', 'link'], ['byte weekly', 'link'], ['full article', 'link'],
      ['full readme', 'repo'], ['DEMO.ts', 'blob'], ['octocat', 'issue'], ['fix details', 'pr']]) {
      expect(filterItemsForStream([moved], { query }).map(hit => hit.item.id)).toEqual([id]);
    }
  });

  it('checks nested rich fields and distinguishes stored images from resolved vault attachments', () => {
    const card = sample().items[4];
    const articleData = { content: 'Essay', mediaAssets: ['Attachments/Book cover.jpg'] };
    expect(isCanvasItem({ ...card, articleData })).toBe(true);
    expect(isInboxItem({ ...card, articleData })).toBe(false);
    const link = { ...card, thumbnailAsset: undefined, vaultLink: { path: 'Note.md' } };
    expect(isCanvasItem(link)).toBe(true);
    expect(isCanvasItem({ ...link, articleData })).toBe(false);
    for (const bad of [{ mediaAssets: ['../a.png'] }, { mediaAssets: [undefined] }, { content: 42 },
      { mediaAssets: new Array(2) }, { truncated: 1 }, { author: [] }, { publishedAt: null }]) {
      expect(isCanvasItem({ ...card, articleData: { ...articleData, ...bad } })).toBe(false);
    }
    const repo = sample().items[2];
    for (const bad of [{ state: 'done' }, { entityKind: 'file' }, { body: 0 }, { truncated: 'yes' },
      { ref: null }, { filePath: [] }, { author: false }, ...[0, -1, 1.5, 2 ** 53, '12'].map(number => ({ number }))]) {
      expect(isInboxItem({ ...repo, githubData: { ...repo.githubData, ...bad } })).toBe(false);
    }
  });

  it('writes the exact header, notice, empty sections and a real, valid empty board', () => {
    const board = emptyBoard();
    const md = serializeBoardToMarkdown(board);
    expect(md).toBe([
      '---', 'storyboard-plugin: parsed', 'storyboard-id: board_1', 'storyboard-slug: board-1',
      'storyboard-title: "Design references"', 'schema-version: 1', 'published: false', 'tags:', '  - storyboard',
      '---', '', notice, '', '# Storyboard Data', '', '## Clipped Cards', '', '## AI Reads', '',
      '## Margin Notes', '', '## Embedded Files', '', '%%', '## Board Data', '```json',
      JSON.stringify(board, null, 2), '```', '%%', '',
    ].join('\n'));
    expect(parse(md)).toEqual({ ok: true, board, userNotes: '', warnings: [], embeddedFiles: {} });
  });

  it('protects the YAML header from quotes, newlines and custom field overrides', () => {
    const board = { ...sample(), title: 'He said: "yes" #1\n---\n[[link]]: \\test 🚒' };
    const extraFrontmatter = {
      project: 'Ideas: #1\n---\nother: false', 'a: key': 'false', 'storyboard-plugin': 'ignored',
      'storyboard-id': 'ignored', 'schema-version': 'ignored', tags: 'ignored', published: 'ignored',
    };
    const md = serializeBoardToMarkdown(board, { extraFrontmatter });
    const header = md.split('\n---\n')[0];
    expect(hasStoryboardFrontmatter(md)).toBe(true);
    expect(header).toContain('storyboard-title: ' + JSON.stringify(board.title));
    expect(header).toContain('project: ' + JSON.stringify(extraFrontmatter.project));
    expect(header).toContain('"a: key": "false"');
    expect(header).toContain('published: true');
    expect(header).not.toContain('ignored');
    expect(parse(md).board).toEqual(board);
  });

  it('keeps YAML-shaped identifiers as strings and escapes non-printable characters', () => {
    const board = { ...emptyBoard(), id: '00042', slug: 'false', title: 'One\u0085Two\u2028Three' };
    const md = serializeBoardToMarkdown(board);
    expect(md).toContain('storyboard-id: "00042"\nstoryboard-slug: "false"');
    expect(md).toContain('storyboard-title: "One\\u0085Two\\u2028Three"');
    expect(parse(md).board).toEqual(board);
  });

  it('indexes every source, all four AI schemas and every margin note outside the comment', () => {
    const board = sample();
    expect(validateBoardDocument(board)).toBe(true);
    const md = serializeBoardToMarkdown(board);
    const [cards, readsAndNotes] = md.split('## AI Reads\n');
    const [reads, notes] = readsAndNotes.split('## Margin Notes\n');
    expect(cards.match(/^- /gm)).toHaveLength(board.items.length);
    for (const value of [
      ...board.items.map(item => item.title), 'Ada Chan', '@ada', 'https://x.com/ada/status/42',
      'keep', '5/5', 'reject', '0/5', 'Try [[Rapid iteration]]', 'Write a small demo.', 'Then test it.',
      'The full story', 'First principles', 'Asymmetric grid', 'ada/sketch', 'Draw paths', 'Save button', 'Useful reading',
    ]) expect(cards).toContain(value);
    expect(cards).not.toContain('none');
    expect(reads.match(/^- /gm)).toHaveLength(board.aiNotes.length);
    for (const note of board.aiNotes) {
      const { sourceKind, ...details } = note.breakdown;
      for (const value of Object.values(details)) expect(reads).toContain(value);
    }
    expect(reads).toContain('Read one');
    expect(reads).toContain('Worth testing');
    expect(notes.split('## Embedded Files')[0]).toContain('- Keep the sketch\n- Follow up with [[Ada]]');
    expect(md.endsWith(dataStart + '```json\n' + JSON.stringify(board, null, 2) + '\n```\n%%\n')).toBe(true);
    const result = parse(md);
    expect(result.board).toEqual(board);
    expect(result.warnings).toEqual([]);
    expect(serializeBoardToMarkdown(result.board)).toBe(md);
  });

  it.each([3, 4, 8])('uses a longer JSON fence than a %i-backtick run in a tweet', length => {
    const board = sample();
    const ticks = '`'.repeat(length);
    board.items[0].xData!.text = [
      'A tweet: # heading', ticks + 'json', '{"not":"the board"}', ticks,
      '## Board Data', '%%', '<<<<<<< from the tweet', '# Storyboard Data', '## Embedded Files',
    ].join('\n');
    board.judgmentNotes[0].text = 'A line\n=======\n>>>>>>> example';
    const md = serializeBoardToMarkdown(board);
    const fence = ticks + '`';
    expect(md).toContain(dataStart + fence + 'json\n' + JSON.stringify(board, null, 2) + '\n' + fence + '\n%%');
    expect(parse(md).board).toEqual(board);
    expect(parse(md).userNotes).toBe('');
  });

  it.each(['\n', '\r\n'])('keeps edited prose and fenced examples through a second save (%j)', eol => {
    const board = sample();
    const notes = [
      '# Ideas', '保留 [[連結]]  ', '  hard break', '', '~~~md', '# Storyboard Data', '## Embedded Files',
      'asset-post-avatar: ![[not-the-avatar.png]]', '%%', '## Board Data', '```json',
      JSON.stringify(emptyBoard()), '```', '%%', '~~~', '', 'Final paragraph.',
    ].join('\n');
    const md = serializeBoardToMarkdown(board, { userNotes: '  \nDraft\n\n' });
    expect(md).toContain(notice + '\n\nDraft\n\n# Storyboard Data');
    const edited = md.replace('Draft', notes).replaceAll('\n', eol);
    const result = parse(edited);
    expect(result.userNotes).toBe(notes);
    expect(result.board).toEqual(board);
    expect(result.warnings).toEqual([]);
    const saved = serializeBoardToMarkdown(result.board, { userNotes: result.userNotes });
    expect(saved).toBe(edited.replaceAll('\r\n', '\n'));
    expect(parse(saved).userNotes).toBe(notes);
  });

  it('keeps user prose when the notice has been removed and ignores changes to the searchable index', () => {
    const board = sample();
    const md = serializeBoardToMarkdown(board, { userNotes: 'My note' })
      .replace(notice, '').replace('- A prototype', '- Changed in the index');
    expect(parse(md)).toMatchObject({ userNotes: 'My note', board });
  });

  it('preserves prose on both sides of the view notice through a second save', () => {
    const md = serializeBoardToMarkdown(emptyBoard(), { userNotes: 'After' }).replace(notice, 'Before [[A]]\n\n' + notice);
    const { board, userNotes } = parse(md.replaceAll('\n', '\r\n'));
    expect(userNotes).toBe('Before [[A]]\n\nAfter');
    expect(parse(serializeBoardToMarkdown(board, { userNotes })).userNotes).toBe(userNotes);
  });
});

describe('vault assets', () => {
  const paths = [
    'content/assets/avatar.png', 'content/assets/cover.jpg', 'content/assets/detail.avif',
    'demo.webp', 'og.png', 'pin.jpeg', 'screenshot.gif', 'thumb.jpg',
  ];

  it('writes one sorted native link per image with stable keys across reorderings and insertions', () => {
    const board = sample();
    expect(extractBoardAssetPaths(board)).toEqual(paths);
    const md = serializeBoardToMarkdown(board);
    const links = embeddedSection(md).split('\n');
    expect(links).toHaveLength(paths.length);
    links.forEach((line, i) => {
      expect(line).toMatch(/^[\w-]+: !\[\[.+\]\]$/);
      expect(line.endsWith('![[' + paths[i] + ']]')).toBe(true);
    });
    const files = parse(md).embeddedFiles;
    expect(Object.values(files)).toEqual(paths);
    board.items.reverse();
    board.items.push({ ...board.items[0], id: 'extra', thumbnailAsset: 'aaa.jpg' });
    const changed = serializeBoardToMarkdown(board);
    expect(parse(changed).embeddedFiles).toMatchObject(files);
    expect(embeddedSection(changed).split('\n').slice(1)).toEqual(links);
  });

  it('omits remote, runtime, absolute and traversal paths without touching the JSON', () => {
    const board = sample();
    const invalid = [
      'http://test.example/media.png', 'https://test.example/media.png', 'app://local/cover.png',
      'capacitor://localhost/avatar.png', 'file:///tmp/a.png', '/Users/me/b.webp', '../hidden.png',
    ];
    board.items[0].xData!.mediaAssets.push(...invalid);
    const md = serializeBoardToMarkdown(board);
    expect(extractBoardAssetPaths(board)).toEqual(paths);
    for (const path of invalid) {
      expect(embeddedSection(md)).not.toContain(path);
      expect(md.split(dataStart)[1]).toContain(path);
    }
    expectRecovery(md);
  });

  it('applies changed links by key to all matching references, even when links are reordered', () => {
    const board = sample();
    const md = serializeBoardToMarkdown(board);
    const before = embeddedSection(md);
    const edited = before.replace('![[content/assets/cover.jpg]]', '![[New Folder/renamed-img.jpg]]')
      .replace('![[demo.webp]]', '![[圖像/示範 2.webp|320]]').split('\n').reverse().join('\n');
    const result = parse(md.replace(before, edited));
    const item = result.board.items[0];
    expect(item.thumbnailAsset).toBe('New Folder/renamed-img.jpg');
    expect(item.xData?.article?.coverAsset).toBe('New Folder/renamed-img.jpg');
    expect(item.xData?.mediaAssets).toEqual(['圖像/示範 2.webp', base + 'detail.avif', '圖像/示範 2.webp']);
    expect(item.xData?.avatarAsset).toBe('/content/assets/avatar.png');
    expect(Object.values(result.embeddedFiles)).toContain('New Folder/renamed-img.jpg');
    expect(result.board.items.slice(1)).toEqual(board.items.slice(1));
  });

  it('can save and reopen a renamed vault image repeatedly without weakening JSON validation', () => {
    const md = serializeBoardToMarkdown(sample(), { userNotes: 'Keep this note' });
    const renamed = parse(md.replace('![[content/assets/cover.jpg]]', '![[New Folder/renamed-img.jpg]]'));
    const saved = serializeBoardToMarkdown(renamed.board, { userNotes: renamed.userNotes });
    const payload = JSON.parse(saved.split(dataStart + '```json\n')[1].split('\n```')[0]);
    expect(validateBoardDocument(payload)).toBe(true);
    expect(parse(saved)).toEqual(renamed);
    const again = parse(saved.replace('![[New Folder/renamed-img.jpg]]', '![[Final/版面.jpg]]'));
    expect(again.board.items[0].thumbnailAsset).toBe('Final/版面.jpg');
    expect(again.board.items[0].xData?.article?.coverAsset).toBe('Final/版面.jpg');
    expect(again.userNotes).toBe('Keep this note');
    // A reference without its vault target must not be mistaken for a real file.
    expectRecovery(saved.replace('![[New Folder/renamed-img.jpg]]', '![[../unsafe.jpg]]'));
    expectRecovery(saved.replace('![[New Folder/renamed-img.jpg]]', ''));
  });

  it('keeps distinct migrated images with identical basenames and preserves real files named like references', () => {
    const board = sample();
    board.items[0].xData!.mediaAssets = ['one/demo.webp', 'two/demo.webp', 'one/demo.webp'];
    const md = serializeBoardToMarkdown(board);
    const json = JSON.parse(md.split(dataStart + '```json\n')[1].split('\n```')[0]);
    board.items[4].thumbnailAsset = json.items[0].xData.mediaAssets[0];
    expect(parse(serializeBoardToMarkdown(board)).board).toEqual(board);
  });

  it('handles a simultaneous swap without applying a second rename to an updated path', () => {
    const md = serializeBoardToMarkdown(sample());
    const result = parse(md.replace('![[pin.jpeg]]', '![[og.png]]').replace('![[og.png]]', '![[pin.jpeg]]'));
    expect(result.board.items[1].pinterestData?.imageAsset).toBe('og.png');
    expect(result.board.items[2].githubData?.ogAsset).toBe('pin.jpeg');
  });

  it.each([
    '../private.png', 'sub/../../private.png', 'x..png', '/absolute.png', '/content/assets/other.png',
    '//server/share.png', 'C:\\private.png', 'C:/private.png', 'folder\\private.png',
    'file:///tmp/test.png', 'APP://local/test.png', 'capacitor://local/test.png', 'https://example.org/test.png',
    'http://example.org/test.png', 'data:image/png;base64,test.png', 'javascript:evil.png',
    'a/%2e%2e/private.png', '%2Fprivate.png', 'foo%5cbar.png', 'folder//a.png', 'folder/./a.png',
    ' leading.png', 'unsafe\u0000.png', 'a.png?query', 'malware.html', '',
  ])('ignores an unsafe renamed target %j and retains the old JSON value', path => {
    const board = sample();
    const md = serializeBoardToMarkdown(board).replace('![[thumb.jpg]]', '![[' + path + ']]');
    const result = parse(md);
    expect(result.board).toEqual(board);
    expect(Object.values(result.embeddedFiles)).not.toContain(path);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('ignores ambiguous, unknown and missing links without assigning an unrelated image', () => {
    const board = sample();
    const md = serializeBoardToMarkdown(board);
    const link = embeddedSection(md).split('\n').find(line => line.endsWith('![[thumb.jpg]]'))!;
    const extra = [link, link.replace('thumb.jpg', 'wrong.jpg'), '__proto__: ![[new.png]]'].join('\n');
    const result = parse(md.replace(link, extra));
    expect(result.board).toEqual(board);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(Object.hasOwn(result.embeddedFiles, '__proto__')).toBe(false);
    expect(parse(md.replace(link, '')).board).toEqual(board);
    expect(parse(md.replace('## Embedded Files\n' + embeddedSection(md), '')).board).toEqual(board);
  });

  it('rewrites all seven asset locations immutably, retaining duplicates and unrelated strings', () => {
    const board = sample();
    board.items[0].notes = 'thumb.jpg';
    board.items[0].xData!.text = 'og.png';
    const original = structuredClone(board);
    const folder = 'Attachment transfer🚒/Storyboard/';
    const migrated = rewriteBoardAssetPaths(board, path => folder + path.replace(/^content\/assets\//, ''));
    expect(migrated.items[0].thumbnailAsset).toBe(folder + 'cover.jpg');
    expect(migrated.items[0].xData?.avatarAsset).toBe(folder + 'avatar.png');
    expect(migrated.items[0].xData?.article?.coverAsset).toBe(folder + 'cover.jpg');
    expect(migrated.items[0].xData?.mediaAssets).toEqual(['demo.webp', 'detail.avif', 'demo.webp'].map(p => folder + p));
    expect(migrated.items[1].pinterestData?.imageAsset).toBe(folder + 'pin.jpeg');
    expect(migrated.items[2].githubData?.ogAsset).toBe(folder + 'og.png');
    expect(migrated.items[3].screenshotData?.imageAsset).toBe(folder + 'screenshot.gif');
    expect(migrated.items[4].thumbnailAsset).toBe(folder + 'thumb.jpg');
    expect(migrated.items[0].notes).toBe('thumb.jpg');
    expect(migrated.items[0].xData?.text).toBe('og.png');
    expect(migrated.aiNotes).toEqual(board.aiNotes);
    expect(migrated.strokes).toEqual(board.strokes);
    expect(extractBoardAssetPaths(migrated)).toEqual(paths.map(p => folder + p.split('/').pop()).sort());
    expect(parse(serializeBoardToMarkdown(migrated)).board).toEqual(migrated);
    expect(board).toEqual(original);
    expect(rewriteBoardAssetPaths(board, path => path)).toStrictEqual(original);
  });
});

describe('read-only recovery', () => {
  it('refuses competing Board Data comments after the generated index', () => {
    const md = serializeBoardToMarkdown(sample());
    const second = serializeBoardToMarkdown(emptyBoard());
    expectRecovery(md + second.slice(second.indexOf(dataStart)));
  });

  it.each(['<<<<<<< HEAD', '=======', '>>>>>>> upstream'])('treats a single line-start %s as a conflict', marker => {
    const md = serializeBoardToMarkdown(sample()).replaceAll('\n', '\r\n');
    expectRecovery('\uFEFF' + marker + '\r\n' + md, true);
    expectRecovery(md.replace(notice, notice + '\r\n' + marker), true);
    expectRecovery(md.replace('```json', '```json\r\n' + marker), true);
    expectRecovery(md + marker, true);
    expectRecovery(marker + '\nmalformed board', true);
  });

  it('does not flag inline marker strings in prose or serialized fields', () => {
    const board = { ...sample(), title: '<<<<<<< quoted ======= >>>>>>>' };
    const userNotes = 'Example: <<<<<<< HEAD, ======= and >>>>>>> main';
    expect(parse(serializeBoardToMarkdown(board, { userNotes }))).toMatchObject({ board, userNotes });
  });

  it('never treats prose code or a previous example as a fallback for lost board data', () => {
    const example = serializeBoardToMarkdown(emptyBoard());
    const md = serializeBoardToMarkdown(sample(), { userNotes: '~~~~markdown\n' + example + '~~~~' });
    expect(parse(md).board).toEqual(sample());
    expectRecovery(md.slice(0, md.lastIndexOf(dataStart)));
    expectRecovery(md.slice(0, md.lastIndexOf(dataStart)) + dataStart + '```json\n{');
    expectRecovery('```json\n' + JSON.stringify(emptyBoard()) + '\n```');
    expectRecovery('');
  });

  it('rejects missing or truncated comments, headings, opening fences and closing fences', () => {
    const md = serializeBoardToMarkdown(sample());
    for (const broken of [
      md.replace(dataStart, '## Board Data\n'), md.replace('## Board Data', '## Other'),
      md.replace('```json', ''), md.replace('```json', '``json'), md.replace('```json', '```js'),
      md.replace('```json', '````json'), md.replace('\n```\n%%', '\n%%'),
      md.slice(0, -2), md.slice(0, -4), md.slice(0, -8), md.slice(0, -100),
    ]) expectRecovery(broken);
  });

  it.each(['', '{', '{"id":"one",}', 'not JSON', '[]', 'false', 'null', '{}', '{"items":[]}'])(
    'returns the exact original CRLF file for unusable JSON %j', json => {
      const md = serializeBoardToMarkdown(emptyBoard()).replace(JSON.stringify(emptyBoard(), null, 2), json);
      expectRecovery(md.replaceAll('\n', '\r\n'));
    },
  );

  it('enforces the core document validator before applying even a valid embedded file override', () => {
    const board = sample();
    const md = serializeBoardToMarkdown(board);
    const [post] = board.items;
    const [ai] = board.aiNotes;
    const [edge] = board.connections;
    const [stroke] = board.strokes!;
    for (const patch of [
      { slug: '../bad' }, { id: '' }, { published: 'true' }, { items: [null] }, { items: undefined },
      { items: [...board.items, post] }, { items: [{ ...post, rating: 6 }] },
      { items: [{ ...post, width: 0 }] }, { items: [{ ...post, url: 'javascript:bad' }] },
      { items: [{ ...post, thumbnailAsset: 'file:///tmp/x.jpg' }] },
      { items: [{ ...post, thumbnailAsset: 'New Folder/unvalidated.jpg' }] },
      { items: [{ ...post, xData: { ...post.xData, metrics: {} } }] },
      { aiNotes: [{ ...ai, sourceItemId: 'orphan' }] }, { aiNotes: [{ ...ai, breakdown: {} }] },
      { judgmentNotes: [{ ...board.judgmentNotes[0], id: ai.id }] },
      { connections: [{ ...edge, toId: 'missing' }] }, { connections: [edge, { ...edge, id: 'another' }] },
      { strokes: [{ ...stroke, points: [] }] }, { strokes: [{ ...stroke, color: 'url(#unsafe)' }] },
    ]) {
      const invalid = { ...board, ...patch };
      expect(validateBoardDocument(invalid)).toBe(false);
      expectRecovery(md.replace(JSON.stringify(board, null, 2), JSON.stringify(invalid, null, 2)));
    }
  });
});
