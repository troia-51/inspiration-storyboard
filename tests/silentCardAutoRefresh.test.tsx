// @vitest-environment happy-dom
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { duplexPair } from 'node:stream';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { defaultWebAdapter, type WorkspaceAdapter } from '../src/api/storageAdapter';
import { DEFAULT_SILENT_REFRESH_COOLDOWN_MS } from '../src/components/useSilentCardRefresh';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { IMAGE_CAPTURE_FAILURE_NOTE, PAGE_CAPTURE_FAILURE_NOTE } from '../src/core/sourceFetchCore';
import { applyRecapturedItem, demoteBoardItemToInbox, shouldSilentRefreshItem } from '../src/core/store';
import { parseBoardFromMarkdown } from '../src/core/storyboardMarkdown';
import {
  isInboxItem, type ArticleData, type BoardDocument, type CanvasItem, type InboxItem, type WorkspaceState,
} from '../src/core/types';
import { createObsidianVaultAdapter } from '../src/obsidian/vaultAdapter';
import { fetchUrlToInboxItem } from '../src/server/fetchers';
import { ContentRepository, createLocalApiHandler } from '../src/server/localApiPlugin';
import { boardWithIds, memoryVault, site } from './propertyFixtures';

const granola = 'https://notes.granola.ai/d/plan';
const blog = 'http://example.org/post';
const github = { sourceKind: 'github' as const, url: 'https://github.com/acme/desk' };
const post = { sourceKind: 'x' as const, url: 'https://x.com/ada/status/123' };
const pin = { sourceKind: 'pinterest' as const, url: 'https://pinterest.com/pin/123' };
const screenshotData = { imageAsset: 'shot.png', caption: 'My screenshot' };
const repoData = { owner: 'acme', repo: 'desk', description: 'Desk', stars: 37 };
const tweet = {
  tweetId: '123', authorName: 'Ada', handle: 'ada', createdAt: '2026-12-01', text: 'First post',
  metrics: { replies: 1, reposts: 2, likes: 3, views: 4 }, mediaAssets: ['photo.png'], avatarAsset: 'ada.png',
};
const article = (content: string, mediaAssets: string[] = []): ArticleData => ({ content, mediaAssets });
const card = (patch: Partial<CanvasItem> = {}): CanvasItem => ({
  id: 'card', x: 30, y: 45, width: 280, verdict: 'none', createdAt: '2026-12-01',
  sourceKind: 'other', url: granola, title: 'Preview', description: 'Short summary', tags: [], ...patch,
});
const capture = (patch: Partial<InboxItem> = {}): InboxItem => ({
  id: 'new-id', createdAt: '2026-12-22', sourceKind: 'other', url: granola, title: 'Weekly plan', tags: [], ...patch,
});
const board = (item = card()): BoardDocument => ({ ...boardWithIds(), items: [item] });

describe('shouldSilentRefreshItem', () => {
  const filled = article('Complete article');
  it.each<[string, Partial<CanvasItem>, boolean]>([
    ['bare Granola preview', {}, true],
    ['filled Granola share', { url: 'https://NOTES.granola.ai/t/abc', articleData: filled }, true],
    ['Granola lookalike', { url: 'https://notes.granola.ai.example.org/d/abc', articleData: filled }, false],
    ['bare HTTP link', { url: blog }, true],
    ['blank article', { url: blog, articleData: article(' \t\n') }, true],
    ['complete article', { url: blog, articleData: filled }, false],
    ['bare GitHub link', github, true],
    ['GitHub metadata only', { ...github, githubData: repoData }, true],
    ['GitHub page preview without README', { ...github, articleData: filled, githubData: repoData }, true],
    ['blank README', { ...github, githubData: { ...repoData, body: '\t ' } }, true],
    ['complete README', { ...github, githubData: { ...repoData, body: ' README ' } }, false],
    ['bare X link', post, true],
    ['X article preview without post text', { ...post, articleData: filled }, true],
    ['blank post', { ...post, xData: { ...tweet, text: ' \n' } }, true],
    ['complete post', { ...post, xData: tweet }, false],
    ['Pinterest', pin, false],
    ['screenshot even with Granola URL', { sourceKind: 'screenshot', screenshotData }, false],
    ['Vault link even with Granola URL', { vaultLink: { path: 'Plan.md' } }, false],
    ['missing URL', { url: undefined }, false],
    ['blank URL', { url: '  ' }, false],
    ['invalid HTTPS URL', { url: 'https://' }, false],
    ['non-HTTP URL', { url: 'ftp://notes.granola.ai/d/plan' }, false],
  ])('%s', (_, patch, expected) => {
    expect(shouldSilentRefreshItem(card(patch))).toBe(expected);
  });
});

describe('applyRecapturedItem', () => {
  it('fills a bare preview and copies suggested tags without importing capture notes or identity', () => {
    const original = board();
    const fresh = capture({
      description: 'Summary', articleData: article('Ship on Friday'), tags: ['design'], notes: 'Capture diagnostic',
      thumbnailAsset: 'cover.jpg',
    });
    const next = applyRecapturedItem(original, 'card', fresh);
    expect(next.items).toEqual([card({
      title: 'Weekly plan', description: 'Summary', articleData: article('Ship on Friday'),
      tags: ['design'], thumbnailAsset: 'cover.jpg',
    })]);
    expect(next.items[0].tags).not.toBe(fresh.tags);
    expect(original).toEqual(board());
  });

  it('syncs a filled Granola note without touching the rest of the board or user fields', () => {
    const original = boardWithIds('peer');
    original.items.push(card({
      verdict: 'reject', rating: 2, tags: ['mine'], notes: 'Keep my notes', articleData: article('Earlier'),
      screenshotData, thumbnailAsset: screenshotData.imageAsset,
    }));
    const linked = { sourceItemId: 'card', x: 400, y: 20, width: 240 };
    original.aiNotes.push({ ...linked, id: 'ai', breakdown: {
      sourceKind: 'other', keyTakeaway: 'Goal', tradeoff: 'Cost', whenToUse: 'Today',
    } });
    original.judgmentNotes.push({ ...linked, id: 'note', y: 350, text: 'Consider this' });
    original.connections.push({ id: 'edge', fromId: 'card', toId: 'peer', label: 'Link' });
    original.strokes = [{ id: 'ink', points: [[10, 20], [30, 40]] }];
    original.texts = [{ id: 'text', x: 5, y: 10, text: 'Caption', fontSize: 20 }];
    const before = structuredClone(original);
    const next = applyRecapturedItem(original, 'card', capture({
      articleData: article('Revised'), tags: ['theirs'], notes: 'Overwrite', thumbnailAsset: 'remote.jpg',
      screenshotData: { imageAsset: 'remote.jpg' },
    }));
    expect(next).toEqual({ ...before, items: [
      before.items[0], { ...before.items[1], title: 'Weekly plan', articleData: article('Revised') },
    ] });
    expect(original).toEqual(before);
  });

  it('returns the same board for reordered keys, omitted undefined fields and a new capture ID', () => {
    const original = board(card({ articleData: { ...article('Same', ['one.png']), author: undefined } }));
    const fresh = capture({ title: 'Preview', articleData: { mediaAssets: ['one.png'], excerpt: undefined, content: 'Same' } });
    expect(applyRecapturedItem(original, 'card', fresh)).toBe(original);
  });

  it('ignores a missing target', () => {
    const original = board();
    expect(applyRecapturedItem(original, 'missing', capture())).toBe(original);
  });

  const readme = { ...repoData, body: 'Old README' };
  it.each<[string, Partial<CanvasItem>, Partial<InboxItem>]>([
    ['missing card URL', { url: undefined }, {}],
    ['Vault link', { vaultLink: { path: 'Plan.md' } }, {}],
    ['different URL', {}, { url: granola + '-other' }],
    ['invalid asset', {}, { articleData: article('New', ['../bad.jpg']) }],
    ['page capture failure for a bare preview', {}, { notes: PAGE_CAPTURE_FAILURE_NOTE }],
    ['page capture failure for a filled Granola card', { articleData: article('Original') },
      { notes: PAGE_CAPTURE_FAILURE_NOTE, title: 'New title', articleData: article('New article') }],
    ['lost article', { articleData: article('Old') }, {}],
    ['lost article when adding a GitHub README', { ...github, githubData: repoData, articleData: article('Old') },
      { ...github, githubData: { ...repoData, body: 'New README' } }],
    ['lost article when adding X text', { ...post, articleData: article('Old') },
      { ...post, xData: tweet }],
    ['blank article', { articleData: article('Old') }, { articleData: article('  \n') }],
    ['lost GitHub metadata', { ...github, githubData: repoData }, github],
    ['lost README', { ...github, githubData: readme }, { ...github, githubData: repoData }],
    ['blank README', { ...github, githubData: readme }, { ...github, githubData: { ...repoData, body: '\t' } }],
    ['lost X metadata', { ...post, xData: { ...tweet, text: '' } }, post],
    ['lost X text', { ...post, xData: tweet }, post],
    ['blank X text', { ...post, xData: tweet }, { ...post, xData: { ...tweet, text: ' \n' } }],
  ])('rejects the entire change on %s', (_, previous, incoming) => {
    const original = board(card(previous));
    const before = structuredClone(original);
    expect(applyRecapturedItem(original, 'card', capture(incoming))).toBe(original);
    expect(original).toEqual(before);
  });

  const fallback = {
    ...github, title: 'GitHub HTML preview', description: 'Fallback page summary',
    githubData: { ...repoData, stars: 0, description: 'Fallback page summary' },
    notes: 'GitHub API access was limited. Repository statistics are unavailable.',
  };

  it.each([
    ['issue', 'issues', 'open'], ['pr', 'pull', 'merged'],
  ] as const)('ignores a rate-limited %s preview even without a cached body', (entityKind, path, state) => {
    const url = github.url + '/' + path + '/42';
    const old = { ...repoData, entityKind, number: 42, state, author: 'ada' };
    const original = board(card({ ...github, url, title: 'Fix clipping', description: 'API summary', githubData: old }));
    const before = structuredClone(original);
    const fresh = capture({
      ...fallback, url, githubData: { ...fallback.githubData, entityKind, number: 42 },
      notes: 'GitHub API access was limited. Saved the page preview.',
    });
    expect(applyRecapturedItem(original, 'card', fresh)).toBe(original);
    expect(original).toEqual(before);
  });

  it.each([undefined, ' \t'])('ignores a rate-limited repository preview with README %j', body => {
    const original = board(card({ ...github, githubData: repoData }));
    const fresh = capture({ ...fallback, githubData: { ...fallback.githubData, body } });
    expect(applyRecapturedItem(original, 'card', fresh)).toBe(original);
  });

  it('keeps GitHub title, descriptions, statistics and OG image through a rate-limited README update', () => {
    const old = { ...repoData, forks: 9, language: 'TypeScript', topics: ['art'], ogAsset: 'old.png' };
    const previous = card({ ...github, title: 'acme/desk', githubData: old, thumbnailAsset: old.ogAsset });
    const original = board(previous);
    const next = applyRecapturedItem(original, 'card', capture({
      ...fallback, githubData: { ...fallback.githubData, body: 'New README', truncated: true },
    }));
    expect(next.items[0]).toEqual({ ...previous, githubData: { ...old, body: 'New README', truncated: true } });
    expect(next.items[0].notes).toBeUndefined();
  });

  it('fills missing GitHub labels and accepts a new OG image alongside a rate-limited README', () => {
    const original = board(card({
      ...github, title: github.url, description: ' ', githubData: { ...repoData, description: '', ogAsset: 'old.png' },
    }));
    const fresh = capture({
      ...fallback, thumbnailAsset: 'new.png', githubData: { ...fallback.githubData, body: 'README', ogAsset: 'new.png' },
    });
    expect(applyRecapturedItem(original, 'card', fresh).items[0]).toMatchObject({
      title: fresh.title, description: fresh.description, thumbnailAsset: 'new.png',
      githubData: { ...fresh.githubData, stars: repoData.stars },
    });
  });

  it('accepts real changes to GitHub statistics while retaining a missing OG image', () => {
    const original = board(card({ ...github, githubData: { ...repoData, ogAsset: 'old.png' } }));
    const fresh = capture({
      ...github, title: 'New name', description: 'New summary',
      githubData: { ...repoData, description: 'Updated', stars: 0, body: 'README' },
    });
    expect(applyRecapturedItem(original, 'card', fresh).items[0]).toMatchObject({
      title: fresh.title, description: fresh.description, githubData: { ...fresh.githubData, ogAsset: 'old.png' },
    });
  });

  it('retains article media and the cover on image failure while accepting new text', () => {
    const original = board(card({ articleData: article('Old', ['inline.png']), thumbnailAsset: 'cover.png' }));
    const fresh = capture({ articleData: article('New'), notes: IMAGE_CAPTURE_FAILURE_NOTE });
    expect(applyRecapturedItem(original, 'card', fresh).items[0]).toEqual(card({
      title: fresh.title, articleData: article('New', ['inline.png']), thumbnailAsset: 'cover.png',
    }));
  });

  it.each([500, 404])('keeps cached media when an unchanged article silently loses its inline image to HTTP %i', async status => {
    const html = '<title>Weekly plan</title><article><p>Ship the updated plan this week.</p>' +
      '<img src="/inline.png"><p>Review the launch on Friday.</p></article>';
    const fetchImpl = vi.fn(async (url: string) => url === granola
      ? new Response(html, { headers: { 'Content-Type': 'text/html' } })
      : new Response(null, { status }));
    const fresh = await fetchUrlToInboxItem(granola, '', { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledWith('https://notes.granola.ai/inline.png', expect.anything());
    expect(fresh.notes).toBeUndefined();
    const { articleData } = fresh;
    if (!articleData) throw new Error('Expected the article to be extracted');
    expect(articleData.content).toContain('Review the launch on Friday.');
    expect(articleData.mediaAssets).toEqual([]);
    const original = board(card({
      title: fresh.title, description: fresh.description, articleData: { ...articleData, mediaAssets: ['cached.png'] },
    }));
    const next = applyRecapturedItem(original, 'card', fresh);
    expect(next).toBe(original);
    expect(next.items[0].articleData?.mediaAssets).toEqual(['cached.png']);
    expect(articleData.mediaAssets).toEqual([]);
  });

  it('lets a changed article remove old media when there was no image error', () => {
    const original = board(card({ articleData: article('Old', ['inline.png']) }));
    const fresh = capture({ articleData: article('Rewritten without pictures') });
    expect(applyRecapturedItem(original, 'card', fresh).items[0].articleData).toEqual(fresh.articleData);
  });

  it('retains X photos and avatar on image failure while accepting new text', () => {
    const original = board(card({ ...post, xData: tweet }));
    const fresh = capture({
      ...post, notes: IMAGE_CAPTURE_FAILURE_NOTE,
      xData: { ...tweet, text: 'Updated', avatarAsset: undefined, mediaAssets: [] },
    });
    const next = applyRecapturedItem(original, 'card', fresh).items[0];
    expect(next.xData).toEqual({ ...tweet, text: 'Updated' });
    expect(next.thumbnailAsset).toBeUndefined();
  });

  const gallery = { ...tweet, mediaAssets: ['first.png', 'second.png'] };
  const partialPost = {
    ...post, title: tweet.text, notes: IMAGE_CAPTURE_FAILURE_NOTE, thumbnailAsset: 'second.png',
    xData: { ...tweet, mediaAssets: ['second.png'] },
  };

  it('returns the original board when the only change is a fallback to the second X photo', () => {
    const original = board(card({ ...post, title: tweet.text, thumbnailAsset: 'first.png', xData: gallery }));
    expect(applyRecapturedItem(original, 'card', capture(partialPost))).toBe(original);
    expect(original.items[0].thumbnailAsset).toBe('first.png');
  });

  it('retains the complete X gallery on partial image failure without mutating either input', () => {
    const original = board(card({ ...post, thumbnailAsset: 'first.png', xData: gallery }));
    const fresh = capture({
      ...partialPost, title: 'Updated', xData: { ...partialPost.xData, text: 'Updated', avatarAsset: 'new.png' },
    });
    const before = structuredClone({ original, fresh });
    const next = applyRecapturedItem(original, 'card', fresh).items[0];
    expect(next.thumbnailAsset).toBe('first.png');
    expect(next.xData).toEqual({
      ...tweet, text: 'Updated', avatarAsset: 'new.png', mediaAssets: ['first.png', 'second.png'],
    });
    expect({ original, fresh }).toEqual(before);
  });

  it('copies a refreshed X article to restore its missing cover without mutating either input', () => {
    const old = { title: 'Old', previewText: 'Old preview', coverAsset: 'cover.png' };
    const original = board(card({ ...post, title: old.title, thumbnailAsset: old.coverAsset, xData: { ...tweet, article: old } }));
    const incoming = { title: 'New', previewText: 'New preview' };
    const fresh = capture({
      ...post, title: incoming.title, notes: IMAGE_CAPTURE_FAILURE_NOTE, thumbnailAsset: 'new.png',
      xData: { ...tweet, article: incoming, mediaAssets: ['new.png'] },
    });
    const before = structuredClone({ original, fresh });
    const next = applyRecapturedItem(original, 'card', fresh).items[0];
    expect(next.thumbnailAsset).toBe('cover.png');
    expect(next.xData).toEqual({ ...tweet, article: { ...incoming, coverAsset: 'cover.png' }, mediaAssets: ['new.png'] });
    expect(next.xData?.article).not.toBe(incoming);
    expect({ original, fresh }).toEqual(before);
  });

  it('keeps a screenshot ahead of the restored first X photo', () => {
    const original = board(card({ ...post, xData: gallery, screenshotData, thumbnailAsset: screenshotData.imageAsset }));
    const next = applyRecapturedItem(original, 'card', capture(partialPost)).items[0];
    expect(next.thumbnailAsset).toBe(screenshotData.imageAsset);
  });

  it('uses a successfully downloaded X cover even when the gallery is incomplete', () => {
    const original = board(card({ ...post, xData: gallery, thumbnailAsset: 'first.png' }));
    const article = { title: 'New', previewText: 'New preview', coverAsset: 'new-cover.png' };
    const fresh = capture({
      ...partialPost, title: article.title, thumbnailAsset: article.coverAsset, xData: { ...partialPost.xData, article },
    });
    expect(applyRecapturedItem(original, 'card', fresh).items[0]).toMatchObject({
      thumbnailAsset: article.coverAsset, xData: { ...gallery, article },
    });
  });

  it('keeps the Pinterest image and description when the new preview lacks both', () => {
    const pinterestData = { imageAsset: 'pin.jpg', description: 'Inspiration' };
    const original = board(card({ ...pin, pinterestData }));
    const fresh = capture({ ...pin, pinterestData: { description: '  ' } });
    expect(applyRecapturedItem(original, 'card', fresh).items[0]).toMatchObject({ title: fresh.title, pinterestData });
  });

  it.each<[string, Partial<CanvasItem>, Partial<InboxItem>, CanvasItem['sourceKind']]>([
    ['upgrades a bare link', { url: github.url }, { ...github, githubData: readme }, 'github'],
    ['keeps an attributed screenshot', { url: github.url, screenshotData }, { ...github, githubData: readme }, 'other'],
    ['never upgrades to screenshot', {}, { sourceKind: 'screenshot', screenshotData }, 'other'],
    ['keeps an explicit kind', post, { url: post.url, sourceKind: 'other' }, 'x'],
  ])('%s', (_, previous, incoming, expected) => {
    const item = applyRecapturedItem(board(card(previous)), 'card', capture(incoming)).items[0];
    expect(item.sourceKind).toBe(expected);
    expect(item.screenshotData).toEqual(previous.screenshotData);
  });

  it.each<[string, Partial<InboxItem>, Partial<CanvasItem>]>([
    ['keeps both fields when both inputs are blank', { title: ' \n', description: ' \t' }, {}],
    ['updates only the description for a blank title', { title: ' \n', description: 'New summary' },
      { description: 'New summary' }],
    ['updates only the title for a blank description', { title: 'New title', description: ' \t' },
      { title: 'New title' }],
    ['ignores a raw URL title but accepts new text', { title: ` ${granola} `, description: 'New summary' },
      { description: 'New summary' }],
    ['ignores a redirected raw URL title', { title: ' https://notes.granola.ai/t/redirect ' }, {}],
    ['ignores a raw URL title with a trailing slash', { title: granola + '/' }, {}],
    ['ignores a raw URL title but accepts the same URL as a description', { title: granola, description: granola },
      { description: granola }],
  ])('%s', (_, incoming, expected) => {
    const fresh = capture({ ...incoming, articleData: article('Updated') });
    const next = applyRecapturedItem(board(), 'card', fresh);
    expect(next.items[0]).toEqual(card({ ...expected, articleData: article('Updated') }));
  });
});

describe('refetch without Inbox capture', () => {
  const html = '<title>Weekly plan</title>';

  it('uses the Obsidian fetcher without changing settings or saving the Inbox', async () => {
    const existing = capture({ id: 'existing', title: 'Keep me' });
    const { host } = memoryVault('Desk.storyboard.md', board(), [existing]);
    const saveSettings = vi.spyOn(host, 'saveSettings');
    vi.mocked(host.requestUrl).mockResolvedValue({
      status: 200, headers: {}, text: html, arrayBuffer: new TextEncoder().encode(html).buffer,
    });
    const adapter = createObsidianVaultAdapter(host);
    try {
      const item = await adapter.refetchUrl(granola);
      expect(host.requestUrl).toHaveBeenCalledWith(expect.objectContaining({ url: granola }));
      expect(isInboxItem(item)).toBe(true);
      expect(item).toMatchObject({ url: granola, title: 'Weekly plan', sourceKind: 'other' });
      expect(host.getSettings().inbox).toEqual([existing]);
      expect(saveSettings).not.toHaveBeenCalled();
    } finally {
      adapter.dispose();
      saveSettings.mockRestore();
    }
  });

  it('sends web refetches to the dedicated POST endpoint through the client', async () => {
    const item = capture();
    const fetch = vi.fn().mockResolvedValue(Response.json(item));
    vi.stubGlobal('fetch', fetch);
    try {
      await expect(defaultWebAdapter.refetchUrl!(granola)).resolves.toEqual(item);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledWith('/__local/refetch-url', expect.objectContaining({
        method: 'POST', body: JSON.stringify({ url: granola }),
      }));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('validates origin and URL before fetching, then returns 200 with no inbox.json or Inbox addition', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'storyboard-refetch-'));
    const repo = new ContentRepository(dir);
    const fetchImpl = vi.fn(async () => new Response(html, { headers: { 'content-type': 'text/html' } }));
    const server = createServer(createLocalApiHandler(repo, { fetchImpl }));
    // As in localApiPlugin.test.ts, exercise the HTTP parser without opening a port.
    const send = (url: string, origin = 'http://localhost:5174') => new Promise<Response>((resolve, reject) => {
      const req = request({
        method: 'POST', path: '/__local/refetch-url',
        headers: { host: 'localhost:5174', origin, 'content-type': 'application/json', connection: 'close' },
        createConnection() {
          const [client, peer] = duplexPair();
          server.emit('connection', peer);
          return client;
        },
      }, res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode })));
      });
      req.on('error', reject);
      req.end(JSON.stringify({ url }));
    });
    try {
      expect((await send(granola, 'https://elsewhere.test')).status).toBe(403);
      expect((await send('file:///tmp/plan')).status).toBe(400);
      expect(fetchImpl).not.toHaveBeenCalled();
      const response = await send(granola);
      expect(response.status).toBe(200);
      const item = await response.json();
      expect(fetchImpl).toHaveBeenCalledWith(granola, expect.anything());
      expect(isInboxItem(item)).toBe(true);
      expect(item).toMatchObject({ url: granola, title: 'Weekly plan', sourceKind: 'other' });
      expect((await repo.readWorkspace()).inbox).toEqual([]);
      expect(await readdir(repo.contentDir)).not.toContain('inbox.json');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('App · silent refresh on opening the detail deck', () => {
  let host: HTMLElement;
  let root: Root;
  const captureUrl = vi.fn<WorkspaceAdapter['captureUrl']>();
  const updated = capture({ articleData: article('Revised plan') });
  const secondBoard = (): BoardDocument => ({
    ...board(card({ title: 'Other preview' })), id: 'second', slug: 'second', title: 'Second',
  });

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({
      now: new Date('2026-12-23T00:00:00Z'),
      toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
    });
    vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(760);
    captureUrl.mockClear();
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    const captures = captureUrl.mock.calls.length;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    expect(captures, 'refresh must not call captureUrl').toBe(0);
  });

  function one<T extends HTMLElement = HTMLElement>(selector: string) {
    const el = host.querySelector<T>(selector);
    if (!el) throw new Error('Missing ' + selector);
    return el;
  }
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const click = (selector: string) => act(async () => one(selector).click());
  const dispatch = (target: EventTarget, event: Event) => act(async () => { target.dispatchEvent(event); });
  const key = (key: string, shiftKey = false) => dispatch(one('.sb-app-shell'),
    new KeyboardEvent('keydown', { key, shiftKey, metaKey: true, bubbles: true, cancelable: true }));
  const source = () => one('[data-evidence-drawer] [data-deck-card="source"]');
  const open = async () => {
    await click('[data-node-id="card"]');
    source();
  };
  const close = () => click('[aria-label="Close detail deck"]');
  const expectQuiet = () => {
    expect(host.querySelector('.sb-action-status, .sb-toast-error, [role="alert"]')).toBeNull();
    expect(one('.sb-app-shell > [role="status"]').textContent).toBe('');
  };

  async function mount(
    boards = [board()], mode: WorkspaceState['mode'] = 'local', demoteToInbox?: WorkspaceAdapter['demoteToInbox'],
  ) {
    const workspace: WorkspaceState = { boards, mode, inbox: [], site };
    let refresh!: () => void;
    let resolve!: (item: InboxItem) => void;
    const pending = new Promise<InboxItem>(done => { resolve = done; });
    const adapter = {
      ...defaultWebAdapter, captureUrl, demoteToInbox,
      loadWorkspace: async () => workspace,
      revalidateWorkspace: vi.fn<NonNullable<WorkspaceAdapter['revalidateWorkspace']>>(),
      refetchUrl: vi.fn<NonNullable<WorkspaceAdapter['refetchUrl']>>().mockReturnValue(pending),
      saveBoard: vi.fn(async (next: BoardDocument) => next),
      deleteBoard: vi.fn<WorkspaceAdapter['deleteBoard']>().mockResolvedValue(undefined),
      saveSite: vi.fn<WorkspaceAdapter['saveSite']>().mockResolvedValue(site),
    };
    await act(async () => root.render(<App adapter={adapter} disableHashSync
      subscribeRefresh={callback => { refresh = callback; return () => {}; }} />));
    await advance(100);
    one('.sb-canvas-stage');
    async function finish(item = updated) {
      expect(adapter.refetchUrl).toHaveBeenCalledWith(granola);
      await act(async () => resolve(item));
      const completedAt = Date.now();
      await advance(500);
      return completedAt;
    }
    function saved() {
      const last = adapter.saveBoard.mock.calls.at(-1);
      if (!last) throw new Error('Expected a board save');
      return last[0];
    }
    return { ...adapter, finish, refresh, workspace, saved };
  }

  async function reopenAtCooldownBoundary(refetchUrl: NonNullable<WorkspaceAdapter['refetchUrl']>, completedAt: number) {
    await close();
    await advance(completedAt + DEFAULT_SILENT_REFRESH_COOLDOWN_MS - 1 - Date.now());
    await open();
    expect(refetchUrl).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(refetchUrl).toHaveBeenCalledTimes(1);
    await close();
    await open();
    expect(refetchUrl).toHaveBeenCalledTimes(2);
  }

  it('refreshes Granola in the single-file Obsidian drawer and saves the note with its vault attachment', async () => {
    const singleFilePath = 'Storyboard/Desk.storyboard.md';
    const existing = capture({ id: 'existing', title: 'Keep me' });
    const { host, files } = memoryVault(singleFilePath, board(), [existing]);
    const getMarkdownFiles = vi.spyOn(host, 'getMarkdownFiles');
    const saveSettings = vi.spyOn(host, 'saveSettings');
    const processFile = vi.spyOn(host, 'processFile');
    const attachments = new Map<string, ArrayBuffer>();
    vi.mocked(host.createBinary).mockImplementation(async (path, bytes) => {
      attachments.set(path, bytes);
      return { path };
    });
    host.exists = async path => files.has(path) || attachments.has(path);
    host.getResourcePath = path => 'app://vault/' + encodeURI(path);
    const content = 'Ship the revised plan on Friday.';
    const documentPanel = {
      document: { title: 'Weekly plan' },
      panel: { content: [
        { type: 'paragraph', content: [{ type: 'text', text: content }] },
        { type: 'image', attrs: { src: '/plan.png' } },
      ] },
    };
    const flight = '1:' + JSON.stringify({ documentPanel }) + '\n';
    const html = '<title>Loading</title><script>self.__next_f.push([1,' + JSON.stringify(flight) + '])</script>';
    const png = Uint8Array.from(atob(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
    ), c => c.charCodeAt(0));
    const imageUrl = 'https://notes.granola.ai/plan.png';
    vi.mocked(host.requestUrl).mockImplementation(async ({ url }) => {
      if (url === granola) return {
        status: 200, headers: { 'Content-Type': 'text/html' }, text: html, arrayBuffer: new TextEncoder().encode(html).buffer,
      };
      if (url === imageUrl) return {
        status: 200, headers: { 'Content-Type': 'image/png' }, text: '', arrayBuffer: png.buffer,
      };
      throw new Error('Unexpected request ' + url);
    });
    const adapter = createObsidianVaultAdapter(host, { singleFilePath });
    const refetch = vi.spyOn(adapter, 'refetchUrl');
    try {
      await act(async () => root.render(<App adapter={adapter} disableHashSync singleFileMode />));
      await advance(100);
      expect(refetch).not.toHaveBeenCalled();
      expect(host.requestUrl).not.toHaveBeenCalled();
      expect(processFile).not.toHaveBeenCalled();
      await open();
      expect(refetch).toHaveBeenCalledWith(granola);
      await act(async () => { await refetch.mock.results[0].value; });
      expect(vi.mocked(host.requestUrl).mock.calls.map(([req]) => req.url)).toEqual([granola, imageUrl]);
      expect(host.createBinary).toHaveBeenCalledTimes(1);
      const [asset] = attachments.keys();
      expect(asset).toMatch(/^Attachment transfer🚒\/Storyboard\/[a-f0-9]{64}\.png$/);
      expect(attachments.get(asset)).toEqual(png.buffer);
      expect(source().textContent).toContain(content);
      expect(source().querySelector('img')?.getAttribute('src')).toBe(host.getResourcePath(asset));
      await advance(500);
      expect(processFile).toHaveBeenCalledTimes(1);
      expect(processFile).toHaveBeenCalledWith({ path: singleFilePath }, expect.any(Function));
      const saved = parseBoardFromMarkdown(files.get(singleFilePath) ?? '');
      if (!saved.ok) throw new Error(saved.error);
      expect(saved.board.items[0]).toMatchObject({
        id: 'card', url: granola, title: 'Weekly plan', articleData: { content, siteName: 'Granola', mediaAssets: [asset] },
      });
      expectQuiet();
    } finally {
      await act(async () => root.render(null));
      adapter.dispose();
    }
    expect(getMarkdownFiles).not.toHaveBeenCalled();
    expect(saveSettings).not.toHaveBeenCalled();
    expect(host.getSettings().inbox).toEqual([existing]);
  });

  it('fills the open Granola preview silently, then syncs again only on a new open after five minutes', async () => {
    expect(DEFAULT_SILENT_REFRESH_COOLDOWN_MS).toBe(5 * 60_000);
    const io = await mount();
    expect(io.refetchUrl).not.toHaveBeenCalled();
    await open();
    expect(source().textContent).toContain('Short summary');
    expect(io.refetchUrl).toHaveBeenCalledTimes(1);
    expect(io.saveBoard).not.toHaveBeenCalled();
    expectQuiet();
    const completedAt = await io.finish();
    expect(source().textContent).toContain('Revised plan');
    expect(io.saveBoard).toHaveBeenCalledTimes(1);
    expect(io.saved().items[0]).toMatchObject({ id: 'card', title: updated.title, articleData: updated.articleData });
    expectQuiet();
    await close();
    await advance(4 * 60_000);
    await open();
    expect(source().textContent).toContain('Revised plan');
    expect(io.refetchUrl).toHaveBeenCalledTimes(1);
    expect(io.saveBoard).toHaveBeenCalledTimes(1);
    io.refetchUrl.mockResolvedValueOnce(capture({ articleData: article('Final plan') }));
    await reopenAtCooldownBoundary(io.refetchUrl, completedAt);
    await advance(500);
    expect(io.refetchUrl).toHaveBeenCalledTimes(2);
    expect(io.saveBoard).toHaveBeenCalledTimes(2);
    expect(source().textContent).toContain('Final plan');
    expect(io.saved().items[0].articleData?.content).toBe('Final plan');
    expectQuiet();
  });

  it('shows the refreshed article immediately and waits 380 ms before saving', async () => {
    const io = await mount();
    io.refetchUrl.mockResolvedValueOnce(updated);
    await open();
    expect(source().textContent).toContain('Revised plan');
    expect(io.saveBoard).not.toHaveBeenCalled();
    await advance(379);
    expect(io.saveBoard).not.toHaveBeenCalled();
    await advance(1);
    expect(io.saveBoard).toHaveBeenCalledTimes(1);
    expect(io.saved().items[0].articleData).toEqual(updated.articleData);
  });

  it('deduplicates a pending request even across a five-minute gap between opens', async () => {
    const io = await mount();
    await open();
    await close();
    await advance(DEFAULT_SILENT_REFRESH_COOLDOWN_MS + 1);
    await open();
    expect(io.refetchUrl).toHaveBeenCalledTimes(1);
    const completedAt = await io.finish();
    expect(source().textContent).toContain('Revised plan');
    expect(io.saveBoard).toHaveBeenCalledTimes(1);
    await close();
    await open();
    expect(io.refetchUrl).toHaveBeenCalledTimes(1);
    await reopenAtCooldownBoundary(io.refetchUrl, completedAt);
    expect(io.saveBoard).toHaveBeenCalledTimes(1);
    expectQuiet();
  });

  it.each([
    ['identical response', capture({ title: 'Preview', description: 'Short summary', articleData: article('Original') })],
    ['failed page preview', capture({ title: granola, notes: PAGE_CAPTURE_FAILURE_NOTE })],
  ] as const)('does not save a returned %s', async (_, response) => {
    const io = await mount([board(card({ articleData: article('Original') }))]);
    await open();
    await io.finish(response);
    expect(io.saveBoard).not.toHaveBeenCalled();
    expect(source().textContent).toContain('Original');
    expectQuiet();
  });

  it('keeps old content, stays quiet and cools down a failed request before retrying', async () => {
    const io = await mount([board(card({ articleData: article('Last good copy') }))]);
    const consoleSpies = (['warn', 'error', 'log', 'info'] as const).map(method =>
      vi.spyOn(console, method).mockImplementation(() => {}));
    io.refetchUrl.mockImplementationOnce(() => new Promise((_, reject) => {
      setTimeout(() => reject(new Error('Offline')), 1_000);
    }));
    await open();
    await advance(1_000);
    const completedAt = Date.now();
    expectQuiet();
    await close();
    await open();
    await advance(500);
    expect(io.refetchUrl).toHaveBeenCalledTimes(1);
    expect(io.saveBoard).not.toHaveBeenCalled();
    expect(source().textContent).toContain('Last good copy');
    expect(host.textContent).not.toContain('Offline');
    expectQuiet();
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    await reopenAtCooldownBoundary(io.refetchUrl, completedAt);
    await io.finish();
    expect(source().textContent).toContain('Revised plan');
  });

  it.each([
    { kind: 'GitHub', link: github, data: { githubData: { ...repoData, body: 'README' } },
      incomplete: { githubData: repoData }, text: 'README' },
    { kind: 'X', link: post, data: { xData: tweet }, incomplete: { xData: { ...tweet, text: '  ' } }, text: tweet.text },
  ])('skips complete $kind cards and fills the incomplete one', async ({ link, data, incomplete, text }) => {
    const original = board(card({ ...link, ...data }));
    original.items.push(card({ ...link, ...incomplete, id: 'empty', x: 400 }));
    const io = await mount([original]);
    io.refetchUrl.mockResolvedValueOnce(capture({ ...link, ...data }));
    await open();
    expect(source().textContent).toContain(text);
    expect(io.refetchUrl).not.toHaveBeenCalled();
    await close();
    await click('[data-node-id="empty"]');
    await advance(500);
    expect(io.refetchUrl).toHaveBeenCalledTimes(1);
    expect(io.refetchUrl).toHaveBeenCalledWith(link.url);
    expect(source().textContent).toContain(text);
    expect(io.saved().items[1]).toMatchObject({ id: 'empty', ...data });
    expectQuiet();
  });

  it('never fetches or saves in public mode', async () => {
    const io = await mount([board()], 'public');
    await open();
    await advance(500);
    expect(source().textContent).toContain('Short summary');
    expect(io.refetchUrl).not.toHaveBeenCalled();
    expect(io.saveBoard).not.toHaveBeenCalled();
    expectQuiet();
  });

  it('never falls back to captureUrl for an adapter without refetchUrl', async () => {
    const workspace: WorkspaceState = { boards: [board()], mode: 'local', inbox: [], site };
    const adapter = {
      ...defaultWebAdapter, loadWorkspace: async () => workspace, captureUrl, refetchUrl: undefined,
      saveBoard: vi.fn<WorkspaceAdapter['saveBoard']>(),
    };
    await act(async () => root.render(<App adapter={adapter} disableHashSync />));
    await advance(100);
    await open();
    await advance(500);
    expect(adapter.saveBoard).not.toHaveBeenCalled();
    expectQuiet();
  });

  async function edit(label: string, value: string) {
    const input = one<HTMLInputElement | HTMLTextAreaElement>('[aria-label="' + label + '"]');
    const prototype = input instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    input.focus();
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
    await dispatch(input, new Event('input', { bubbles: true }));
    await act(async () => input.blur());
  }

  it('merges into the live card after edits to verdict, rating, tags, notes and position during the request', async () => {
    const original = board(card({
      screenshotData, thumbnailAsset: screenshotData.imageAsset, rating: 1, tags: ['before'], notes: 'Before',
    }));
    original.items.push(card({ id: 'peer', x: 500, url: blog }));
    original.connections.push({ id: 'link', fromId: 'peer', toId: 'card', label: 'Related' });
    const io = await mount([original]);
    await open();
    expect(io.refetchUrl).toHaveBeenCalledTimes(1);
    await click('.sb-modal-plunger');
    const rating = one('hose-rating');
    Object.assign(rating, { value: '4' });
    await dispatch(rating, new Event('change', { bubbles: true }));
    await click('[data-deck-card="cuts"]');
    await edit('Tags', 'mine, edited');
    await edit('Margin thoughts', 'My changes');
    await close();
    const scale = Number(one('.sb-world').style.getPropertyValue('--canvas-scale'));
    const pointer = (target: EventTarget, type: string, delta: number) => dispatch(target, new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', isPrimary: true,
      button: 0, buttons: type === 'pointerup' ? 0 : 1, altKey: true,
      clientX: 100 + delta * scale, clientY: 120 + delta * scale,
    }));
    await pointer(one('[data-node-id="card"]'), 'pointerdown', 0);
    await pointer(window, 'pointermove', 60);
    await pointer(window, 'pointerup', 60);
    const edited = {
      ...original.items[0], verdict: 'keep', rating: 4, tags: ['mine', 'edited'], notes: 'My changes', x: 90, y: 105,
    };
    expect(io.saved().items[0]).toEqual(edited);
    await io.finish({ ...updated, tags: ['remote'], notes: 'Remote note', thumbnailAsset: 'other.png' });
    expect(io.refetchUrl).toHaveBeenCalledTimes(1);
    expect(io.saved()).toEqual({ ...original, items: [
      { ...edited, title: updated.title, articleData: updated.articleData }, original.items[1],
    ] });
  });

  it.each(['undo', 'redo'])('preserves the user action for %s across a silent refresh', async direction => {
    const io = await mount();
    await click('[data-source-plunger="card"]');
    expect(io.saved().items[0].verdict).toBe('keep');
    if (direction === 'redo') {
      await key('z');
      expect(io.saved().items[0].verdict).toBe('none');
    }
    await open();
    await io.finish();
    expect(source().textContent).toContain('Revised plan');
    await close();
    if (direction === 'redo') await key('Z', true);
    else await key('z');
    const verdict = direction === 'redo' ? 'keep' : 'none';
    expect(one('[data-node-id="card"]').dataset.verdict).toBe(verdict);
    expect(io.saved().items[0]).toMatchObject({ verdict, articleData: updated.articleData });
  });

  it('saves after closing the drawer without reopening it', async () => {
    const io = await mount();
    await open();
    await close();
    await io.finish();
    expect(host.querySelector('[data-evidence-drawer]')).toBeNull();
    expect(io.saveBoard).toHaveBeenCalledTimes(1);
    expect(io.saved().items[0].articleData).toEqual(updated.articleData);
    expectQuiet();
  });

  it('saves only the original board after switching to a board with the same item ID and URL', async () => {
    const io = await mount([board(), secondBoard()]);
    await open();
    await click('[data-board-tab-slug="second"]');
    one('[data-board-tab-slug="second"][aria-current="page"]');
    await io.finish();
    expect(io.saveBoard).toHaveBeenCalledTimes(1);
    expect(io.saved()).toMatchObject({ id: 'desk', items: [{ id: 'card', articleData: updated.articleData }] });
    expect(one('[data-node-id="card"]').textContent).toContain('Other preview');
    expectQuiet();
  });

  it.each(['delete', 'demote'])('discards the response after card removal via %s', async action => {
    const original = board();
    const demote = vi.fn(async (id: string) => demoteBoardItemToInbox([], original, id));
    const io = await mount([original], 'local', action === 'demote' ? demote : undefined);
    await open();
    await click('[data-deck-card="cuts"]');
    await click('[data-source-remove]');
    expect(host.querySelector('[data-node-id="card"]')).toBeNull();
    if (action === 'demote') {
      expect(demote).toHaveBeenCalledWith('card', 'desk');
      await click('[aria-label="Inbox (1)"]');
      one('[data-inbox-item="card"]');
    } else {
      expect(io.saved().items).toEqual([]);
    }
    await io.finish();
    expect(io.saveBoard).toHaveBeenCalledTimes(action === 'demote' ? 0 : 1);
    expect(host.querySelector('[data-node-id="card"]')).toBeNull();
    if (action === 'demote') expect(one('[data-inbox-item="card"]').textContent).toContain('Preview');
  });

  it('discards the response when the original board has been trashed', async () => {
    const io = await mount([board(), secondBoard()]);
    await open();
    await close();
    await click('[data-active-board-more]');
    await click('[aria-label="Move board to Trash"]');
    await click('[aria-label="Confirm delete Desk"]');
    expect(io.deleteBoard).toHaveBeenCalledWith('desk');
    await io.finish();
    expect(io.saveBoard).not.toHaveBeenCalled();
    expect(host.querySelector('[data-board-tab-slug="desk"]')).toBeNull();
    expect(one('[data-node-id="card"]').textContent).toContain('Other preview');
  });

  it('discards the old response after workspace revalidation changes the card URL', async () => {
    const io = await mount();
    await open();
    const replacement = board(card({ url: blog, title: 'Replacement', articleData: article('New URL content') }));
    io.revalidateWorkspace.mockResolvedValueOnce({ changed: true, workspace: { ...io.workspace, boards: [replacement] } });
    await act(async () => io.refresh());
    await advance(100);
    expect(source().textContent).toContain('New URL content');
    await io.finish();
    expect(io.saveBoard).not.toHaveBeenCalled();
    expect(source().textContent).toContain('New URL content');
    expect(source().textContent).not.toContain('Revised plan');
  });

  it('discards the response after the App unmounts', async () => {
    const io = await mount();
    await open();
    await act(async () => root.render(null));
    await io.finish();
    expect(io.saveBoard).not.toHaveBeenCalled();
  });

  it('ignores an outgoing response even when the replacement adapter has the same IDs and URL', async () => {
    const outgoing = await mount();
    await open();
    await close();
    const incoming = await mount([board(card({ title: 'Replacement' }))]);
    await outgoing.finish();
    expect(outgoing.saveBoard).not.toHaveBeenCalled();
    expect(incoming.saveBoard).not.toHaveBeenCalled();
    await open();
    expect(incoming.refetchUrl).toHaveBeenCalledTimes(1);
    expect(source().textContent).toContain('Replacement');
    await incoming.finish();
    expect(incoming.saved().items[0].articleData).toEqual(updated.articleData);
  });

  it('does not send the outgoing URL to a new adapter when switching with the drawer open', async () => {
    const outgoing = await mount();
    await open();
    const incoming = await mount([board(card({ title: 'New workspace', url: blog, articleData: article('Saved') }))]);
    await outgoing.finish();
    expect(outgoing.saveBoard).not.toHaveBeenCalled();
    expect(incoming.saveBoard).not.toHaveBeenCalled();
    expect(one('[data-node-id="card"]').textContent).toContain('New workspace');
    expect(incoming.refetchUrl).not.toHaveBeenCalled();
  });
});
