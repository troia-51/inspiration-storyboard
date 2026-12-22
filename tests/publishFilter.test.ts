import { describe, expect, it } from 'vitest';
import { buildPublicSnapshot } from '../src/core/publishFilter';
import type { AIBreakdown, BoardDocument, CanvasItem, SiteConfig } from '../src/core/types';
import { validateBoardDocument } from '../src/core/types';

const site: SiteConfig = { title: 'Studio', subtitle: 'Notes', author: 'A', handle: 'a', bio: 'Hello' };
const createdAt = '2026-12-13T12:30:00Z';
const base = '/content/assets/';

function sample(): BoardDocument {
  const common = { x: 10, y: 20, width: 400, createdAt, verdict: 'none' } as const;
  const items: CanvasItem[] = [
    {
      ...common, tags: ['thread'], id: 'one', sourceKind: 'x', title: 'Spec', thumbnailAsset: 'content/assets/cover.jpg',
      xData: {
        tweetId: '10', handle: 'abc', authorName: 'ABC', avatarAsset: base + 'avatar.png', text: 'Test', createdAt,
        metrics: { likes: 10, replies: 1, reposts: 2, views: 100 },
        article: { title: 'Spec', previewText: 'When to plan', coverAsset: base + 'cover.jpg' },
        mediaAssets: [base + 'first.png', 'second.webp', base + 'first.png'],
      },
    },
    {
      ...common, tags: [], id: 'two', sourceKind: 'pinterest', title: 'Grid',
      pinterestData: { imageAsset: base + 'pin.jpeg', description: '12 columns' },
    },
    {
      ...common, tags: [], id: 'three', sourceKind: 'github', title: 'Example',
      githubData: { owner: 'abc', repo: 'def', description: 'example', stars: 17, ogAsset: base + 'repo.png' },
    },
    {
      ...common, tags: [], id: 'four', sourceKind: 'screenshot', title: 'Image',
      screenshotData: { imageAsset: base + 'paste.gif', caption: 'Test' },
    },
    { ...common, tags: [], id: 'five', sourceKind: 'other', title: 'Other', thumbnailAsset: base + 'other.png' },
  ];
  return {
    id: 'alpha', slug: 'alpha', published: true, title: 'Public board', description: '', updatedAt: createdAt,
    items, connections: [{ id: 'c', fromId: 'two', toId: 'analysis', style: 'curved', label: 'details' }],
    judgmentNotes: [{ id: 'why', x: 1, y: 2, width: 200, text: 'Keep the columns' }],
    aiNotes: [{
      id: 'analysis', x: 3, y: 4, width: 300, sourceItemId: 'two',
      breakdown: { sourceKind: 'pinterest', layout: 'Grid', palette: 'Warm', typography: 'Serif', whyItWorks: 'Contrast' },
    }],
  };
}

describe('buildPublicSnapshot', () => {
  it('preserves article and GitHub details while publishing only normalized referenced assets and known fields', () => {
    const board = sample();
    const article = { content: 'A long essay\n\n```md\n%%\n```', author: 'Ada', siteName: 'Blog',
      excerpt: 'Essay', publishedAt: createdAt, truncated: false };
    board.items[4].articleData = { ...article, mediaAssets: ['diagram.jpg', base + 'second.webp', 'Vault/SECRET.png'] };
    const repo = board.items[2];
    const github = [
      { ...repo.githubData!, entityKind: 'repo', body: '# A README' },
      { ...repo.githubData!, entityKind: 'blob', body: '```ts\nrun();\n```', ref: 'my-branch', filePath: 'src/main.ts' },
      { ...repo.githubData!, entityKind: 'issue', body: 'Steps', number: 122, state: 'closed', author: 'mona' },
      { ...repo.githubData!, entityKind: 'pr', body: 'Details\n\n=======', number: 123, state: 'merged', author: 'octo', truncated: true },
    ] as const;
    repo.githubData = { ...github[0] };
    for (const details of github.slice(1)) board.items.push({ ...repo, id: details.entityKind, githubData: { ...details } });
    Object.assign(board.items[4].articleData, { privateInfo: 'SECRET' });
    Object.assign(repo.githubData, { localPath: 'SECRET' });
    const result = buildPublicSnapshot(site, [board]);
    const published = result.snapshot.boards[0];
    expect(published.items[4].articleData).toEqual({ ...article, mediaAssets: [base + 'diagram.jpg', base + 'second.webp'] });
    expect(published.items.map(item => item.githubData).filter(Boolean)).toEqual(github);
    expect(result.referencedAssets).toContain(base + 'diagram.jpg');
    expect(result.referencedAssets.filter(asset => asset === base + 'second.webp')).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(validateBoardDocument(published)).toBe(true);
  });

  it.each([0, 1, 2, 3, 4, 5] as const)('publishes %i stars and leaves unrated cards untouched', rating => {
    const board = sample();
    board.items[0].rating = rating;
    const { snapshot } = buildPublicSnapshot(site, [board]);
    const published = snapshot.boards[0];
    expect(published.items[0].rating).toBe(rating);
    expect(published.items[1]).not.toHaveProperty('rating');
    expect(validateBoardDocument(published)).toBe(true);
  });

  it.each([-1, 6, 3.5, NaN, Infinity, '4', null, undefined, { note: 'private' }])(
    'omits malformed or absent rating %o without dropping the card', rating => {
      const board = sample();
      Object.assign(board.items[0], { rating });
      const { snapshot } = buildPublicSnapshot(site, [board]);
      const published = snapshot.boards[0];
      expect(published.items[0].id).toBe('one');
      expect(published.items[0]).not.toHaveProperty('rating');
      expect(validateBoardDocument(published)).toBe(true);
    });

  it('keeps the distinction between an older board and one with cleared redlines', () => {
    const { snapshot } = buildPublicSnapshot(site, [sample(), { ...sample(), id: 'empty', slug: 'empty', strokes: [] }]);
    expect(snapshot.boards[0]).not.toHaveProperty('strokes');
    expect(snapshot.boards[1].strokes).toEqual([]);
  });

  it('publishes only stroke fields and clean point tuples without sharing editable arrays', () => {
    const board = sample();
    board.strokes = [
      { id: 'circle', points: [[-1, 0.25], [5, 10]], color: '#e62e12', width: 2 },
      { id: 'line', points: [[4, 9], [6, 23]] },
    ];
    const expected = structuredClone(board.strokes);
    Object.assign(board.strokes[0], { privateNote: 'SECRET', thumbnailAsset: base + 'SECRET.png' });
    Object.assign(board.strokes[0].points[0], { pressureLog: 'SECRET' });
    const result = buildPublicSnapshot(site, [board]);
    const published = result.snapshot.boards[0];
    expect(published.strokes).toEqual(expected);
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(validateBoardDocument(published)).toBe(true);
    board.strokes[0].points[0][1] = 100;
    board.strokes[1].points.push([9, 10]);
    board.strokes.reverse();
    expect(published.strokes).toEqual(expected);
  });

  it('preserves multiline commentary with the breakdown and excludes private notes and draft strokes', () => {
    const board = sample();
    const commentary = 'My read: This works.\n\nQuestions:\n1. What happens on a narrow screen?';
    Object.assign(board.aiNotes[0], { commentary, prompt: 'SECRET' });
    const draft = { ...sample(), published: false, id: 'draft', slug: 'draft' };
    draft.aiNotes[0].commentary = 'SECRET';
    draft.strokes = [{ id: 'SECRET', points: [[1, 1], [2, 2]] }];
    const { snapshot } = buildPublicSnapshot(site, [board, draft]);
    expect(snapshot.boards[0].aiNotes[0]).toEqual({ ...sample().aiNotes[0], commentary });
    expect(validateBoardDocument(snapshot.boards[0])).toBe(true);
    expect(JSON.stringify(snapshot)).not.toContain('SECRET');
  });

  it('collects all seven asset fields once across boards, preserving every public layer', () => {
    const board = sample();
    const second = { ...sample(), id: 'beta', slug: 'beta' };
    const draft = { ...sample(), id: 'private', slug: 'private', published: false, title: 'Draft only' };
    draft.items[0].thumbnailAsset = base + 'private.png';
    const { snapshot, referencedAssets } = buildPublicSnapshot(site, [board, draft, second]);
    expect(snapshot).toMatchObject({ mode: 'public', site, inbox: [] });
    expect(snapshot.boards.map(b => b.id)).toEqual(['alpha', 'beta']);
    expect(snapshot.boards.every(validateBoardDocument)).toBe(true);
    expect(snapshot.boards[0].aiNotes).toEqual(board.aiNotes);
    expect(snapshot.boards[0].connections).toEqual(board.connections);
    expect(snapshot.boards[0].judgmentNotes).toEqual(board.judgmentNotes);
    expect(snapshot.boards[0].items[0].thumbnailAsset).toBe(base + 'cover.jpg');
    expect(snapshot.boards[0].items[0].xData?.mediaAssets[1]).toBe(base + 'second.webp');
    expect(referencedAssets).toEqual([
      'avatar.png', 'cover.jpg', 'first.png', 'other.png', 'paste.gif', 'pin.jpeg', 'repo.png', 'second.webp',
    ].map(name => base + name));
    expect(JSON.stringify(snapshot)).not.toMatch(/private|Draft only/);
    snapshot.boards[0].items[0].tags.push('changed');
    expect(board).toEqual(sample());
  });

  it('requires the boolean true and strips extra local fields at every nesting level', () => {
    const board = sample();
    const hidden = Object.assign(sample(), { published: 'true', title: 'SECRET' });
    const extras = { draft: 'SECRET', scratch: base + 'SECRET.png', inbox: [{ title: 'SECRET' }] };
    Object.assign(board, extras);
    Object.assign(board.items[0], extras);
    Object.assign(board.items[0].xData ?? {}, extras);
    Object.assign(board.aiNotes[0].breakdown, extras);
    Object.assign(board.connections[0], extras);
    const result = buildPublicSnapshot({ ...site, ...extras }, [hidden, board]);
    expect(result.snapshot.boards).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(buildPublicSnapshot(site, [{ ...sample(), published: false }])).toEqual({
      snapshot: { mode: 'public', site, boards: [], inbox: [] }, referencedAssets: [],
    });
  });

  it('preserves the exact fields of all four breakdown schemas without publishing authoring context', () => {
    const board = sample();
    const breakdowns: AIBreakdown[] = [
      { sourceKind: 'x', problem: 'Scope', tradeoff: 'Cost', agentPattern: 'Review', boundary: 'Small', openQuestion: 'Why?' },
      board.aiNotes[0].breakdown,
      { sourceKind: 'github', purpose: 'Resize', replaces: 'Scripts', whenToUse: 'Batch', friction: 'Setup' },
      { sourceKind: 'other', keyTakeaway: 'Measure', tradeoff: 'Slower', whenToUse: 'Before release' },
    ];
    board.aiNotes = breakdowns.map((data, i) => ({
      id: 'note-' + i, x: 100 * i, y: 0, width: 90, breakdown: { ...data, privatePrompt: 'Do not publish' },
    }));
    board.connections = [];
    const { snapshot } = buildPublicSnapshot(site, [board]);
    expect(snapshot.boards[0].aiNotes.map(note => note.breakdown)).toEqual(breakdowns);
    expect(validateBoardDocument(snapshot.boards[0])).toBe(true);
  });

  it('removes unsafe paths from the public cards themselves as well as the file list', () => {
    const board = sample();
    const post = board.items[0].xData;
    if (!post?.article) throw new Error('Expected an article');
    post.avatarAsset = 'https://private.test/a.jpg';
    post.article.coverAsset = '/Users/private/a.jpg';
    post.mediaAssets.push('/content/assets/../private/b.jpg', 'content/assets/%2Fprivate.jpg');
    board.items[0].thumbnailAsset = '../private/a.jpg';
    board.items[3].screenshotData = { imageAsset: 'file:///private/cat.jpg' };
    const result = buildPublicSnapshot(site, [board]);
    expect(JSON.stringify(result)).not.toContain('private');
    expect(result.referencedAssets).not.toContain(base + 'cover.jpg');
    expect(result.snapshot.boards[0].items[3].screenshotData).toBeUndefined();
    expect(validateBoardDocument(result.snapshot.boards[0])).toBe(true);
  });
});
