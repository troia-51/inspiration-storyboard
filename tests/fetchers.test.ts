import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { isIP, type LookupFunction } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isInboxItem } from '../src/core/types';
import { ContentRepository } from '../src/server/localApiPlugin';
import {
  detectSourceKind, fetchUrlToInboxItem, parseGitHubTarget, parseGitHubUrl, parseXUrl, saveBase64ImageAsset,
} from '../src/server/fetchers';

const net = vi.hoisted(() => ({ lookup: vi.fn(), get: vi.fn() }));
vi.mock('node:dns', () => ({ lookup: net.lookup }));
vi.mock('node:https', () => ({ get: net.get }));

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const gif = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAkQBADs=';
const webp = 'UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==';
const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z';
const bytes = (data: string) => Buffer.from(data, 'base64');
const image = (data: string, mime: string) => new Response(bytes(data), { headers: { 'Content-Type': mime } });
const xUrl = 'https://x.com/trq212/status/2073100352921215386?s=20';
const fx = 'https://api.fxtwitter.com/trq212/status/2073100352921215386';
const avatar = 'https://cdn.test/avatar?size=128';
const media = 'https://cdn.test/picture';
const repo = 'https://github.com/a/b';
const api = 'https://api.github.com/repos/a/b';
const og = 'https://opengraph.githubassets.com/1/a/b';
const raw = 'https://raw.githubusercontent.com/a/b';
const author = { name: 'Thariq', screen_name: 'trq212', avatar_url: avatar, verified: true };
const post = {
  id: '2073100352921215386', text: 'First line\nFull post', author, created_at: 'Fri Jul 03 17:43:00 +0000 2026',
  replies: 6, retweets: 19, likes: 87, views: '720',
};
let dir: string;

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'storyboard-fetch-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

function fixtures(routes: Record<string, Response>) {
  const calls: string[] = [];
  return {
    calls,
    async fetchImpl(url: string) {
      calls.push(url);
      const response = routes[url];
      if (!response) throw new Error('Unexpected request ' + url);
      return response;
    },
  };
}

async function saved(asset: string | undefined) {
  if (!asset) throw new Error('Missing local image');
  expect(asset).toMatch(/^\/content\/assets\/[a-f0-9]{32}\.(png|jpg|gif|webp|avif)$/);
  return readFile(join(dir, basename(asset)));
}

describe('source parsers', () => {
  it.each([
    ['i/web/status', 'i'], ['trq212/statuses', 'trq212'], ['trq212/article', 'trq212'],
  ])('captures /%s through the canonical FxTwitter endpoint', async (path, handle) => {
    const url = 'https://x.com/' + path + '/' + post.id + '?s=20';
    expect(parseXUrl(url)).toEqual({ handle, tweetId: post.id });
    const endpoint = 'https://api.fxtwitter.com/' + handle + '/status/' + post.id;
    const options = fixtures({ [endpoint]: Response.json({ tweet: post }), [avatar]: image(png, 'image/png') });
    const item = await fetchUrlToInboxItem(url, dir, options);
    expect(item.xData?.handle).toBe('trq212');
    expect(options.calls).toEqual([endpoint, avatar]);
  });

  it.each(['x.com', 'twitter.com', 'mobile.twitter.com', 'www.x.com'])('preserves large status IDs on %s', host => {
    const url = 'https://' + host + '/_abc/status/2132243920314872156/photo/2?ref=feed#media';
    expect(detectSourceKind(url)).toBe('x');
    expect(parseXUrl(url)).toEqual({ handle: '_abc', tweetId: '2132243920314872156' });
  });

  it('handles repository subpages, clone URLs and pin short links', () => {
    for (const suffix of ['.git', '/tree/main/src', '/?ref=me']) {
      const url = 'https://github.com/Foo-Bar/a.b_c' + suffix;
      expect(parseGitHubUrl(url)).toEqual({ owner: 'Foo-Bar', repo: 'a.b_c' });
      expect(parseGitHubTarget(url)).toEqual({ kind: 'repo', owner: 'Foo-Bar', repo: 'a.b_c' });
      expect(detectSourceKind(url)).toBe('github');
    }
    expect(detectSourceKind('https://hk.pinterest.com/pin/123')).toBe('pinterest');
    expect(detectSourceKind('https://pin.it/123')).toBe('pinterest');
  });

  it('distinguishes file paths, issues and PR views while preserving the old repository result', () => {
    const base = 'https://github.com/a/b';
    const file = base + '/blob/v1.2/docs/a%20b.md?plain=1#L3';
    expect(parseGitHubUrl(file)).toEqual({ owner: 'a', repo: 'b' });
    expect(parseGitHubTarget(file)).toEqual({ kind: 'blob', owner: 'a', repo: 'b', ref: 'v1.2', path: 'docs/a%20b.md' });
    expect(parseGitHubTarget(base + '/issues/9999999999/')).toEqual({ kind: 'issue', owner: 'a', repo: 'b', number: 9999999999 });
    for (const view of ['', '/files', '/checks/', '/commits']) {
      expect(parseGitHubTarget(base + '/pull/42' + view)).toEqual({ kind: 'pr', owner: 'a', repo: 'b', number: 42 });
    }
  });

  it.each([
    'blob', 'blob/main', 'blob//file', 'blob/main/', 'blob/main//file', 'blob/main/foo/', 'blob/../secret',
    'blob/main/./secret', 'blob/main/../secret', 'blob/main/%2e./secret', 'blob/%2E%2e/file', 'blob/main/a%2Fb',
    'blob/main/a%5cb', 'blob/main/a\\b', 'blob/main/a%00b', 'blob/main/a\nb', 'blob/main/%252e%252e/file',
    'issues/0', 'issues/-1', 'issues/10000000000', 'issues/1/2', 'pull/4.2', 'pull/0', 'pull/2/other',
  ])('rejects malformed GitHub target %s before making a request', async path => {
    const url = 'https://github.com/a/b/' + path;
    expect(parseGitHubTarget(url)).toBeNull();
    const options = fixtures({});
    const item = await fetchUrlToInboxItem(url, dir, options);
    expect(item.githubData).toBeUndefined();
    expect(options.calls).toEqual([]);
  });

  it.each(['bad url', 'ftp://x.com/a/status/1', 'https://x.com/name/status/abc', 'https://x.com/a/status/1bad',
    'https://x.com.test/a/status/1', 'https://x.com@evil.test/a/status/1', 'https://github.com/user',
    'https://notgithub.com/a/b', 'https://github.com/a/%2Ffoo', 'https://pinterest.com.example.org/pin/3',
    // Path-traversal repo stems hidden behind a .git suffix (M19)
    'https://github.com/owner/.git', 'https://github.com/owner/..git', 'https://github.com/owner/...git',
    'https://github.com/owner/...GIT',
    // Overlong X handle (>15 chars) and overlong tweetId (>20 digits) (M25)
    'https://x.com/' + 'a'.repeat(16) + '/status/1234567890',
    'https://x.com/trq212/status/' + '9'.repeat(21)])(
    'does not confuse %s with a supported post', url => {
      expect(parseXUrl(url)).toBeNull();
      expect(parseGitHubUrl(url)).toBeNull();
      expect(detectSourceKind(url)).toBe('other');
    });

  it('accepts exact valid upper bounds for X handles/IDs and dotted GitHub repos', () => {
    const maxHandle = 'a'.repeat(15);
    const maxId = '9'.repeat(20);
    expect(parseXUrl(`https://x.com/${maxHandle}/status/${maxId}`)).toEqual({
      handle: maxHandle,
      tweetId: maxId,
    });
    expect(parseGitHubUrl('https://github.com/owner/.github')).toEqual({ owner: 'owner', repo: '.github' });
    expect(parseGitHubUrl('https://github.com/owner/a..b.git')).toEqual({ owner: 'owner', repo: 'a..b' });
  });
});

describe('socket address policy', () => {
  const privateIPs = ['0.1.2.3', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.31.255.255',
    '192.168.1.2', '224.0.0.1', '::', '::1', 'fc00::1', 'fd00::1', 'fe80::1', 'ff02::1', '::ffff:10.0.0.1'];
  const proxyIPs = ['198.18.1.139', '198.19.255.254'];

  afterEach(() => {
    net.get.mockReset();
    net.lookup.mockReset();
  });

  // Capture the actual lookup callback passed to HTTPS, stopping before any socket opens.
  async function resolve(url: string, addresses: string[], all: boolean) {
    net.get.mockClear().mockImplementation(() => { throw new Error('No real sockets'); });
    await fetchUrlToInboxItem(url, dir);
    expect(net.get).toHaveBeenCalledOnce();
    const [endpoint, options] = net.get.mock.calls[0] as [string, { lookup: LookupFunction }];
    const records = addresses.map(address => ({ address, family: isIP(address) }));
    net.lookup.mockImplementationOnce((_host, _options, done) => done(null, records));
    const done = vi.fn();
    options.lookup(new URL(endpoint).hostname, { all }, done);
    expect(done).toHaveBeenCalledOnce();
    return done.mock.calls[0];
  }

  it('allows proxy DNS answers for public domains in both socket lookup modes', async () => {
    expect(await resolve(xUrl, [...privateIPs, ...proxyIPs], true)).toEqual([
      null, proxyIPs.map(address => ({ address, family: 4 })),
    ]);
    expect(await resolve(xUrl, ['::1', ...proxyIPs], false)).toEqual([null, proxyIPs[0], 4]);
  });

  it('rejects private-only DNS results and excludes proxy addresses for non-domain hosts', async () => {
    expect((await resolve(xUrl, privateIPs, true))[0]).toBeInstanceOf(Error);
    for (const url of ['https://printer/', 'https://bad..label/']) {
      expect((await resolve(url, proxyIPs, false))[0]).toBeInstanceOf(Error);
    }
    expect(await resolve(xUrl, [...privateIPs, '1.1.1.1'], false)).toEqual([null, '1.1.1.1', 4]);
  });

  it('rejects direct IP literals including proxy and IPv4-mapped addresses before transport', async () => {
    const options = fixtures({});
    for (const ip of [...privateIPs, ...proxyIPs, '::ffff:198.18.1.139']) {
      const host = isIP(ip) === 6 ? '[' + ip + ']' : ip;
      await fetchUrlToInboxItem('https://' + host + '/', dir, options);
    }
    expect(options.calls).toEqual([]);
  });

  it('seeds all five posts via proxy DNS and retains article text and cached media in the public snapshot', async () => {
    // Exercise the default transport. Only DNS and the HTTPS socket are simulated.
    net.lookup.mockImplementation((_host, _options, done) => done(null, [{ address: '198.18.1.139', family: 4 }]));
    net.get.mockImplementation((url: string, options: { lookup: LookupFunction }, respond) => {
      const request = new EventEmitter();
      options.lookup(new URL(url).hostname, { all: false }, (error, address) => {
        if (error || address !== '198.18.1.139') {
          queueMicrotask(() => request.emit('error', error ?? new Error('Wrong address')));
          return;
        }
        const article = url === fx ? {
          title: 'Guide', preview_text: 'First…', cover_media: { original_img_url: media },
          content: { blocks: [{ text: 'First paragraph' }, { type: 'atomic', text: '' }, { text: 'Last paragraph' }] },
        } : undefined;
        const tweet = { id: url.split('/').at(-1), author, text: article ? '' : 'Post', article };
        const body = url === avatar ? bytes(png) : url === media ? bytes(jpeg) : Buffer.from(JSON.stringify({ tweet }));
        const mime = url === avatar ? 'image/png' : url === media ? 'image/pjpeg' : 'application/json';
        respond(Object.assign(Readable.from([body]), { statusCode: 200, headers: { 'content-type': mime } }));
      });
      return request;
    });
    const script = new URL('../scripts/seed-real-x.mjs', import.meta.url);
    const { seedRealX } = await import(script.href);
    await seedRealX(dir);
    const { snapshot, referencedAssets } = await new ContentRepository(dir).publicSnapshot();
    const items = snapshot.boards[0].items;
    expect(items).toHaveLength(5);
    expect(items[0].xData).toMatchObject({
      text: 'First paragraph\n\nLast paragraph', article: { previewText: 'First…', coverAsset: expect.stringMatching(/\.jpg$/) },
    });
    expect(referencedAssets).toHaveLength(2);
    for (const asset of referencedAssets) {
      expect(await readFile(join(dir, asset))).toEqual(bytes(asset.endsWith('.jpg') ? jpeg : png));
    }
  });
});

describe('metadata captures', () => {
  it('keeps the full ordered X Article separately from the compact preview', async () => {
    const blocks = [
      { type: 'header-two', text: 'First section' }, { type: 'atomic', text: '' }, { text: ' \n' },
      null, { text: 123 }, { type: 'unstyled', text: 'Beyond the preview.\nStill in this paragraph.' },
    ];
    const article = { title: 'Guide', preview_text: 'First…', content: { blocks } };
    const options = fixtures({ [fx]: Response.json({ tweet: { id: post.id, text: '', article } }) });
    const item = await fetchUrlToInboxItem(xUrl, dir, options);
    expect(item.xData?.text).toBe('First section\n\nBeyond the preview.\nStill in this paragraph.');
    expect(item.xData?.article?.previewText).toBe('First…');
    expect(isInboxItem(item)).toBe(true);
  });

  it('uses the article preview if no block contains text', async () => {
    const article = { preview_text: 'Only preview', content: { blocks: [{ type: 'atomic', text: ' ' }] } };
    const options = fixtures({ [fx]: Response.json({ tweet: { text: '', article } }) });
    expect((await fetchUrlToInboxItem(xUrl, dir, options)).xData?.text).toBe('Only preview');
  });

  it('prefers the preview to a share caption for an empty article block list', async () => {
    const article = { title: 'Guide', preview_text: 'Article excerpt', content: { blocks: [] } };
    const options = fixtures({ [fx]: Response.json({ tweet: { text: 'Read this', article } }) });
    expect((await fetchUrlToInboxItem(xUrl, dir, options)).xData?.text).toBe('Article excerpt');
  });

  it.each(['gif', 'video'])('skips %s without a poster and never requests movie bytes', async type => {
    const all = [
      { type, url: 'https://cdn.test/no-poster.mp4' },
      { type, url: 'https://cdn.test/clip.mp4', original_img_url: 'https://cdn.test/fallback' },
      { type, url: 'https://cdn.test/two.mp4', thumbnail_url: media },
    ];
    const options = fixtures({
      [fx]: Response.json({ tweet: { text: 'Clip', media: { all } } }), [media]: image(jpeg, 'image/jpg'),
    });
    const item = await fetchUrlToInboxItem(xUrl, dir, options);
    expect(options.calls).toEqual([fx, media]);
    expect(item.notes).toBeUndefined();
    expect(await saved(item.thumbnailAsset)).toEqual(bytes(jpeg));
  });

  it('downloads the author, photos and video posters, deduplicates URLs and maps metrics', async () => {
    const poster = 'https://cdn.test/poster';
    const options = fixtures({
      [fx]: Response.json({ tweet: { ...post, media: {
        photos: [{ url: media }], all: [{ url: media }, { type: 'video', url: 'https://cdn.test/file.mp4', thumbnail_url: poster }],
      } } }),
      [avatar]: image(png, 'image/png'), [media]: image(webp, 'image/webp'), [poster]: image(jpeg, 'image/jpeg'),
    });
    const item = await fetchUrlToInboxItem(xUrl, dir, options);
    expect(options.calls).toEqual([fx, avatar, media, poster]);
    expect(item).toMatchObject({
      url: xUrl, sourceKind: 'x', title: 'First line', tags: [],
      xData: {
        tweetId: post.id, text: post.text, handle: 'trq212', authorName: 'Thariq', createdAt: post.created_at,
        verified: true, metrics: { replies: 6, reposts: 19, likes: 87, views: 720 },
      },
    });
    expect(item.notes).toBeUndefined();
    expect(isInboxItem(item)).toBe(true);
    expect(await saved(item.xData?.avatarAsset)).toEqual(bytes(png));
    expect(item.thumbnailAsset).toEqual(item.xData?.mediaAssets[0]);
    expect(await saved(item.thumbnailAsset)).toEqual(bytes(webp));
    expect(await saved(item.xData?.mediaAssets[1])).toEqual(bytes(jpeg));
    expect(JSON.stringify(item)).not.toContain('cdn.test');
  });

  it('extracts X Article title, preview, cover and inline images even when tweet text is a short URL', async () => {
    const article = {
      title: 'Discovering unknowns', preview_text: 'What did the brief miss?',
      cover_media: { media_info: { original_img_url: media } },
      media_entities: [{ media_info: { original_img_url: media } }, { media_info: { original_img_url: 'https://cdn.test/in' } }],
    };
    const options = fixtures({
      [fx]: Response.json({ tweet: { ...post, views: null, text: 'https://t.co/123', article } }),
      [avatar]: image(gif, 'image/gif'), [media]: image(png, 'image/png'), 'https://cdn.test/in': image(webp, 'image/webp'),
    });
    const item = await fetchUrlToInboxItem(xUrl, dir, options);
    expect(item.title).toBe(article.title);
    expect(item.xData?.article).toEqual({ title: article.title, previewText: article.preview_text, coverAsset: item.thumbnailAsset });
    expect(item.xData?.text).toBe(article.preview_text);
    expect(item.xData?.metrics.views).toBe(0);
    expect(await saved(item.thumbnailAsset)).toEqual(bytes(png));
    expect(await saved(item.xData?.mediaAssets[0])).toEqual(bytes(webp));
    expect(await saved(item.xData?.avatarAsset)).toEqual(bytes(gif));
    expect(isInboxItem(item)).toBe(true);
  });

  it('fetches GitHub API metadata and a local copy of the repository preview', async () => {
    const readme = '# Title\r\n\r\nA README with a trailing newline. 🚀\r\n';
    const options = fixtures({
      [api]: Response.json({
        full_name: 'a/b', stargazers_count: 120, forks_count: 8, topics: ['vite'], description: 'Plugin', language: 'TypeScript',
        default_branch: 'trunk',
      }),
      [og]: image(png, 'image/png'),
      [raw + '/trunk/README.md']: new Response(readme),
    });
    const item = await fetchUrlToInboxItem(repo + '/tree/main', dir, options);
    expect(options.calls).toEqual([api, og, raw + '/trunk/README.md']);
    expect(item).toMatchObject({
      title: 'a/b', sourceKind: 'github', tags: ['vite'], githubData: {
        entityKind: 'repo', body: readme, owner: 'a', repo: 'b', description: 'Plugin', language: 'TypeScript',
        stars: 120, forks: 8, topics: ['vite'],
        ogAsset: item.thumbnailAsset,
      },
    });
    expect(await saved(item.thumbnailAsset)).toEqual(bytes(png));
    expect(isInboxItem(item)).toBe(true);
  });

  it('decodes a line-wrapped UTF-8 README via the API only on a raw 404', async () => {
    const body = '# 用法\n\n你好，世界 🚀\n';
    for (const status of [404, 503]) {
      const options = fixtures({
        [api]: Response.json({ name: 'b' }), [og]: image(png, 'image/png'),
        [raw + '/HEAD/README.md']: new Response('', { status }),
        [api + '/readme']: Response.json({
          encoding: 'base64', content: Buffer.from(body).toString('base64').replace(/.{8}/g, '$&\n'),
        }),
      });
      const item = await fetchUrlToInboxItem(repo, dir, options);
      expect(item.githubData?.entityKind).toBe('repo');
      expect(item.githubData?.body).toBe(status === 404 ? body : undefined);
      expect(options.calls.includes(api + '/readme')).toBe(status === 404);
    }
  });

  it('uses repository HTML and the raw HEAD README if the API rate-limits the server', async () => {
    const options = fixtures({
      [api]: new Response('', { status: 429 }),
      [repo]: new Response('<title>Repository</title><article><p>README from HTML.</p>' +
        '<p>Installation instructions.</p><img src="/inline.png"></article>'),
      [raw + '/HEAD/README.md']: new Response('# Overview\n\n' + 'x'.repeat(120_000)),
    });
    const item = await fetchUrlToInboxItem(repo + '.git', dir, options);
    expect(item).toMatchObject({ title: 'Repository', githubData: { entityKind: 'repo', truncated: true, stars: 0 } });
    expect(item.articleData).toBeUndefined();
    expect(item.githubData?.body).toHaveLength(120_000);
    expect(options.calls).toEqual([api, repo, raw + '/HEAD/README.md']);
  });

  it('keeps the raw Markdown or MDX file and finds the first real heading and plain paragraph', async () => {
    for (const ext of ['md', 'mdx']) {
      const path = '/main/docs/a%20b.' + ext;
      const body = '---\ntitle: Frontmatter\n---\n```md\n# In a fence\n```\n\n# Real title\n\n![badge](badge.svg)\n\nRead this\nfirst.\n\n## More\n';
      const options = fixtures({
        [raw + path]: new Response(body), [api]: new Response(null, { status: 403 }),
        [og]: image(webp, 'image/webp'),
      });
      const item = await fetchUrlToInboxItem(repo + '/blob' + path + '?plain=1#L5', dir, options);
      expect(item).toMatchObject({
        title: 'Real title', description: 'Read this first.',
        githubData: { entityKind: 'blob', body, ref: 'main', filePath: 'docs/a%20b.' + ext, ogAsset: item.thumbnailAsset },
      });
      expect(options.calls).toEqual([raw + path, api, og]);
      expect(await saved(item.thumbnailAsset)).toEqual(bytes(webp));
      expect(isInboxItem(item)).toBe(true);
    }
  });

  it('uses a longer language fence for source code even when both optional requests fail', async () => {
    const path = '/v1/src/parser.ts';
    const code = '  const inner = "```";\n    return inner;';
    const options = fixtures({
      [raw + path]: new Response(code), [api]: new Response(null, { status: 404 }), [og]: new Response(null, { status: 404 }),
    });
    const item = await fetchUrlToInboxItem(repo + '/blob' + path, dir, options);
    expect(item).toMatchObject({
      title: 'parser.ts · a/b', githubData: { entityKind: 'blob', ref: 'v1', filePath: 'src/parser.ts',
        body: '````ts\n' + code + '\n````', stars: 0 },
    });
    expect(item.description).not.toContain('\n');
    expect(options.calls).toEqual([raw + path, api, og]);
  });

  it.each([['image/png', 'binary'], ['text/plain', 'a\0b'], ['application/octet-stream', 'bytes']])(
    'refuses binary GitHub files with content type %s before requesting metadata', async (mime, body) => {
      const options = fixtures({ [raw + '/main/file']: new Response(body, { headers: { 'content-type': mime } }) });
      const item = await fetchUrlToInboxItem(repo + '/blob/main/file', dir, options);
      expect(item.githubData).toBeUndefined();
      expect(item.notes).toBeTruthy();
      expect(options.calls).toEqual([raw + '/main/file']);
    });

  it.each([
    ['issues', 'issues', 'issue', 'open'], ['issues', 'issues', 'issue', 'closed'],
    ['pull', 'pulls', 'pr', 'merged'], ['pull', 'pulls', 'pr', 'draft'],
  ])('captures %s/%s as %s with state %s and falls back to the repo preview', async (route, endpoint, kind, state) => {
    const path = '/' + route + '/42';
    const body = 'Short summary.\n\n' + 'x'.repeat(120_000);
    const options = fixtures({
      [api + '/' + endpoint + '/42']: Response.json({
        title: 'Fix the parser', number: 42, user: { login: 'ada' }, labels: [{ name: 'bug' }, 'help wanted'], body,
        state: state === 'closed' || state === 'merged' ? 'closed' : 'open', merged: state === 'merged', draft: state === 'draft',
      }),
      [og + path]: new Response(null, { status: 404 }), [og]: image(jpeg, 'image/jpeg'),
    });
    const item = await fetchUrlToInboxItem(repo + path + (kind === 'pr' ? '/files' : ''), dir, options);
    expect(item).toMatchObject({
      title: 'Fix the parser', description: 'Short summary.', tags: ['bug', 'help wanted'],
      githubData: { entityKind: kind, number: 42, state, author: 'ada', truncated: true, ogAsset: item.thumbnailAsset },
    });
    expect(item.githubData?.body).toBe(body.slice(0, 120_000));
    expect(await saved(item.thumbnailAsset)).toEqual(bytes(jpeg));
    expect(item.notes).toBeUndefined();
    expect(options.calls).toEqual([api + '/' + endpoint + '/42', og + path, og]);
    expect(isInboxItem(item)).toBe(true);
  });

  it('warns about a missing GitHub preview when both candidates fail', async () => {
    const item = await fetchUrlToInboxItem(repo + '/issues/9', dir, fixtures({
      [api + '/issues/9']: Response.json({ title: 'Missing preview', state: 'open' }),
      [og + '/issues/9']: new Response(null, { status: 404 }),
      [og]: new Response(null, { status: 403 }),
    }));
    expect(item.githubData?.entityKind).toBe('issue');
    expect(item.thumbnailAsset).toBeUndefined();
    expect(item.notes).toMatch(/images failed/i);
  });

  it('keeps only the issue preview when GitHub rate-limits the server', async () => {
    const url = repo + '/issues/9';
    const options = fixtures({
      [api + '/issues/9']: new Response(null, { status: 403 }),
      [url]: new Response('<meta property="og:title" content="Issue preview">' +
        '<article><p>Steps to reproduce.</p><p>Expected behaviour.</p><img src="/inline.png"></article>'),
    });
    const item = await fetchUrlToInboxItem(url, dir, options);
    expect(item).toMatchObject({
      sourceKind: 'github', title: 'Issue preview', githubData: { number: 9, entityKind: 'issue' },
    });
    expect(item.articleData).toBeUndefined();
    expect(options.calls).toEqual([api + '/issues/9', url]);
  });

  it.each([403, 404, 500])('keeps an article without warning on inline HTTP %i and skips private addresses', async status => {
    const url = 'https://blog.test/posts/essay';
    const html = [
      '<meta property="og:title" content="An essay"><meta property="og:description" content="Compact">',
      '<meta property="og:image" content="/cover.png"><meta name=author content="Ada">',
      '<article><p>Long introduction to our essay.</p><p>Here is a second paragraph.</p>',
      '<img src="/cover.png#again"><img src="http://127.0.0.1/image"><img src="http://169.254.169.254/meta">',
      '<img src="file:///private/file"><img src="./bad"><img src="./redirect"><img src="./good"><img src="good"></article>',
    ].join('');
    const options = fixtures({
      [url]: new Response(html), 'https://blog.test/cover.png': image(png, 'image/png'),
      'https://blog.test/posts/bad': new Response(null, { status }),
      'https://blog.test/posts/redirect': Response.redirect('http://127.0.0.1/private'),
      'https://blog.test/posts/good': image(webp, 'image/webp'),
    });
    const item = await fetchUrlToInboxItem(url, dir, options);
    expect(options.calls).toEqual([
      url, 'https://blog.test/cover.png', 'https://blog.test/posts/bad',
      'https://blog.test/posts/redirect', 'https://blog.test/posts/good',
    ]);
    expect(item).toMatchObject({
      title: 'An essay', description: 'Compact', sourceKind: 'other', articleData: {
        content: 'Long introduction to our essay.\n\nHere is a second paragraph.',
        excerpt: 'Long introduction to our essay.', author: 'Ada', mediaAssets: [expect.stringMatching(/\.webp$/)],
      },
    });
    expect(await saved(item.articleData?.mediaAssets[0])).toEqual(bytes(webp));
    expect(item.notes).toBeUndefined();
    expect(isInboxItem(item)).toBe(true);
  });

  it('still warns when the article cover is unavailable', async () => {
    const url = 'https://blog.test/story';
    const item = await fetchUrlToInboxItem(url, dir, fixtures({
      [url]: new Response('<meta property="og:image" content="/cover.png">' +
        '<article><p>Introduction.</p><p>Closing thoughts.</p><img src="/inside.png"></article>'),
      'https://blog.test/cover.png': new Response(null, { status: 404 }),
      'https://blog.test/inside.png': image(png, 'image/png'),
    }));
    expect(item.articleData?.mediaAssets).toHaveLength(1);
    expect(item.notes).toMatch(/images failed/i);
  });

  it('keeps a shell with only OG metadata as a preview', async () => {
    const url = 'https://blog.test/app';
    const item = await fetchUrlToInboxItem(url, dir, fixtures({
      [url]: new Response('<meta property="og:title" content="App"><div id="root"></div>'),
    }));
    expect(item.title).toBe('App');
    expect(item.articleData).toBeUndefined();
  });

  it('resolves relative Open Graph images against the final Pinterest page and decodes entities', async () => {
    const options = fixtures({
      'https://pin.it/abc': Response.redirect('https://www.pinterest.com/pin/123/'),
      'https://www.pinterest.com/pin/123/': new Response([
        '<META content="Grid &amp; Type &#x2764;" PROPERTY="og:title">',
        "<meta property='og:description' content='It&#39;s an 8 > 4 grid'>",
        '<meta content="../x?size=1&amp;type=img" property="og:image" />',
      ].join('\n')),
      'https://www.pinterest.com/pin/x?size=1&type=img': image(jpeg, 'image/jpeg'),
    });
    const item = await fetchUrlToInboxItem('https://pin.it/abc', dir, options);
    expect(item.title).toBe('Grid & Type ❤');
    expect(item.pinterestData).toEqual({ imageAsset: item.thumbnailAsset, description: "It's an 8 > 4 grid" });
    expect(await saved(item.thumbnailAsset)).toEqual(bytes(jpeg));
    expect(isInboxItem(item)).toBe(true);
  });

  it('captures ordinary Open Graph pages with a fallback title', async () => {
    const url = 'https://blog.test/a';
    const item = await fetchUrlToInboxItem(url, dir, fixtures({
      [url]: new Response('<title>Other</title><meta name="og:description" content="Ideas"><meta property="og:image" content="//cdn.test/picture">'),
      [media]: image(gif, 'image/gif'),
    }));
    expect(item).toMatchObject({ sourceKind: 'other', title: 'Other', description: 'Ideas' });
    expect(item.pinterestData).toBeUndefined();
    expect(await saved(item.thumbnailAsset)).toEqual(bytes(gif));
  });

  it('retains evidence when an image is missing or disguised HTML', async () => {
    const item = await fetchUrlToInboxItem(xUrl, dir, fixtures({
      [fx]: Response.json({ tweet: { ...post, media: { photos: [{ url: media }] } } }),
      [avatar]: new Response(null, { status: 404 }), [media]: new Response('<script>bad</script>', { headers: { 'Content-Type': 'image/png' } }),
    }));
    expect(item.xData?.text).toBe(post.text);
    expect(item.xData?.mediaAssets).toEqual([]);
    expect(item.xData?.avatarAsset).toBeUndefined();
    expect(item.notes).toBeTruthy();
    expect(await readdir(dir)).toEqual([]);
  });

  it('uses a safe link fallback for network, status, oversized or malformed responses', async () => {
    for (const response of [undefined, new Response('offline', { status: 503 }), new Response('{'),
      Response.json({ tweet: null }), new Response('x', { headers: { 'content-length': '999999999' } })]) {
      const item = await fetchUrlToInboxItem(xUrl, dir, {
        fetchImpl: async () => {
          if (!response) throw new Error('/Users/me/private/network-secret');
          return response;
        },
      });
      expect(item).toMatchObject({ title: xUrl, url: xUrl, sourceKind: 'x' });
      expect(item.notes).toBeTruthy();
      expect(item.xData).toBeUndefined();
      expect(JSON.stringify(item)).not.toMatch(/private|secret/);
      expect(isInboxItem(item)).toBe(true);
    }
  });

  it('blocks non-HTTP schemes and private hosts on links, redirects and images before the transport runs', async () => {
    const options = fixtures({
      'https://blog.test/a': Response.redirect('http://[::ffff:127.0.0.1]:5174/__local/workspace'),
      'https://blog.test/b': new Response('<title>Blog</title><meta property="og:image" content="http://169.254.169.254/pic">'),
    });
    await expect(fetchUrlToInboxItem('file:///tmp/secret', dir, options)).rejects.toThrow();
    for (const url of ['http://localhost', 'http://127.1/', 'http://10.0.0.2', 'http://[::1]', 'https://blog.test/a', 'https://blog.test/b']) {
      expect((await fetchUrlToInboxItem(url, dir, options)).notes).toBeTruthy();
    }
    expect(options.calls).toEqual(['https://blog.test/a', 'https://blog.test/b']);
  });
});

describe('clipboard images', () => {
  it.each(['jpg', 'pjpeg'])('normalizes image/%s and permits padding after the JPEG end marker', async mime => {
    const padded = Buffer.concat([bytes(jpeg), Buffer.from([0, 0xff, 0])]);
    const path = await saveBase64ImageAsset('data:image/' + mime + ';base64,' + padded.toString('base64'), dir);
    expect(path).toMatch(/\.jpg$/);
    expect(await saved(path)).toEqual(padded);
  });

  it('requires a JPEG end marker after the start of scan', async () => {
    const invalid = bytes(jpeg).subarray(0, -2);
    invalid.writeUInt16BE(0xffd9, 12);
    await expect(saveBase64ImageAsset('data:image/jpeg;base64,' + invalid.toString('base64'), dir)).rejects.toThrow();
  });

  it('allows an odd WebP chunk with its padding omitted from the RIFF size or the file', async () => {
    const omittedFromSize = bytes(webp);
    omittedFromSize.writeUInt32LE(omittedFromSize.length - 9, 4);
    for (const data of [omittedFromSize, bytes(webp).subarray(0, -1)]) {
      const path = await saveBase64ImageAsset('data:image/webp;base64,' + data.toString('base64'), dir);
      expect(await saved(path)).toEqual(data);
    }
  });

  it('rejects WebP truncation beyond padding or a size mismatch with an even chunk', async () => {
    const even = bytes(webp);
    even.writeUInt32LE(14, 16);
    even.writeUInt32LE(even.length - 9, 4);
    for (const data of [even, bytes(webp).subarray(0, -2)]) {
      await expect(saveBase64ImageAsset('data:image/webp;base64,' + data.toString('base64'), dir)).rejects.toThrow();
    }
  });

  it.each(['avif', 'avis'])('recognizes the AVIF file type box with brand %s', async brand => {
    const data = Buffer.concat([
      Buffer.from('0000001866747970', 'hex'), Buffer.from(brand + '\0\0\0\0avifmif1'),
      Buffer.from('0000000c6d64617401020304', 'hex'),
    ]);
    const path = await saveBase64ImageAsset('data:image/avif;base64,' + data.toString('base64'), dir);
    expect(path).toMatch(/\.avif$/);
    expect(await saved(path)).toEqual(data);
    data.write('heic', 8);
    await expect(saveBase64ImageAsset('data:image/avif;base64,' + data.toString('base64'), dir)).rejects.toThrow();
  });

  it.each([['png', png, 'png'], ['jpeg', jpeg, 'jpg'], ['webp', webp, 'webp'], ['gif', gif, 'gif']])(
    'stores a %s by its content and ignores unsafe filename hints', async (mime, data, ext) => {
      const url = 'data:image/' + mime + ';base64,' + data;
      const name = createHash('sha256').update(bytes(data)).digest('hex').slice(0, 32) + '.' + ext;
      const asset = await saveBase64ImageAsset(url, dir, '../../host.html');
      expect(asset).toBe('/content/assets/' + name);
      expect(await saved(asset)).toEqual(bytes(data));
      expect(await saveBase64ImageAsset(url, dir, 'different')).toBe(asset);
      expect(await readdir(dir)).toEqual([name]);
    });

  it('rejects unsupported, corrupt, MIME-confused, noncanonical and oversized data without writing files', async () => {
    for (const input of [
      '', 'data:image/svg+xml;base64,' + png, 'data:image/png;base64,', 'data:image/png;base64,***',
      'data:image/jpeg;base64,' + png, 'data:image/png;base64,YWJj', 'data:image/png;base64,' + png + '\n',
      'data:image/png;base64,' + Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64'),
    ]) await expect(saveBase64ImageAsset(input, dir)).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });
});
