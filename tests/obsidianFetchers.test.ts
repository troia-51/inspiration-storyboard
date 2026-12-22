import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultWebAdapter, getActiveAssetResolver } from '../src/api/storageAdapter';
import { isInboxItem } from '../src/core/types';
import {
  captureImageInObsidian, captureUrlInObsidian, decodeDataUrlImage, detectSourceKind, parseGitHubUrl, parseXUrl,
  type ObsidianFetcherDeps,
} from '../src/obsidian/obsidianFetchers';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const gif = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAkQBADs=';
const webp = 'UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==';
const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z';
const pngHash = '5e3d382db4dd83d59aa5742793ad6b7903409e865c83bcbc54835049f043bc15';
const vault = 'Attachment transfer🚒/Storyboard/';
const localPng = vault + pngHash + '.png';
const limit = 12 * 1024 * 1024;
const postId = '2073100352921215386';
const postUrl = 'https://x.com/trq212/status/' + postId + '?s=20';
const fx = 'https://api.fxtwitter.com/trq212/status/' + postId;
const avatar = 'https://cdn.test/avatar?size=128';
const photo = 'https://cdn.test/photo';
const blog = 'https://example.org/blog/post';
const repo = 'https://github.com/Foo-Bar/a.b_c';
const api = 'https://api.github.com/repos/Foo-Bar/a.b_c';
const og = 'https://opengraph.githubassets.com/1/Foo-Bar/a.b_c';
const raw = 'https://raw.githubusercontent.com/Foo-Bar/a.b_c';
const headReadme = raw + '/HEAD/README.md';

type Reply = Awaited<ReturnType<ObsidianFetcherDeps['requestUrl']>>;

function bytes(base64: string) {
  return Uint8Array.from(atob(base64), c => c.charCodeAt(0));
}

function reply(text = '', status = 200, headers: Record<string, string> = {}): Reply {
  return { status, headers, text, arrayBuffer: new TextEncoder().encode(text).buffer };
}

function image(base64: string, mime: string): Reply {
  return { ...reply('', 200, { 'Content-Type': mime }), arrayBuffer: bytes(base64).buffer };
}

function json(data: unknown): Reply {
  return { ...reply(JSON.stringify(data)), json: data };
}

function fixtures(routes: Record<string, Reply> = {}) {
  const requestUrl = vi.fn<ObsidianFetcherDeps['requestUrl']>(async ({ url }) => {
    if (!routes[url]) throw new Error('Unexpected request ' + url);
    return routes[url];
  });
  const saveBinaryAsset = vi.fn<ObsidianFetcherDeps['saveBinaryAsset']>(
    async (_bytes, ext, hash) => vault + hash + '.' + ext,
  );
  return { requestUrl, saveBinaryAsset, urls: () => requestUrl.mock.calls.map(([req]) => req.url) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('workspace adapter', () => {
  it('normalizes web assets and binds the injected resolver to its own workspace', () => {
    const resolveWeb = getActiveAssetResolver();
    const adapter = {
      root: 'app://vault/',
      resolveAssetUrl(path: string) { return this.root + encodeURIComponent(path); },
    };
    const resolveVault = getActiveAssetResolver(adapter);
    expect(resolveVault(localPng)).toBe('app://vault/' + encodeURIComponent(localPng));
    expect(resolveWeb('pic.png')).toBe('/content/assets/pic.png');
    expect(resolveWeb('app://vault/image.jpg')).toBe('app://vault/image.jpg');
    expect(getActiveAssetResolver({})('content/assets/pic.png')).toBe('/content/assets/pic.png');
    expect(defaultWebAdapter.openAsMarkdown).toBeUndefined();
  });

  it('forwards web capture and promotion arguments through the existing HTTP client', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ id: 'clip' }))
      .mockResolvedValueOnce(Response.json({ board: { id: 'art' }, inbox: [] }));
    vi.stubGlobal('fetch', fetch);
    await expect(defaultWebAdapter.captureUrl(blog)).resolves.toEqual({ id: 'clip' });
    await expect(defaultWebAdapter.promoteInbox('clip', 'art', 10, 20)).resolves.toEqual({ board: { id: 'art' }, inbox: [] });
    expect(fetch).toHaveBeenCalledWith('/__local/inbox/capture-url', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ url: blog }),
    }));
    expect(fetch).toHaveBeenCalledWith('/__local/inbox/clip/promote', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ boardId: 'art', x: 10, y: 20 }),
    }));
  });
});

describe('Obsidian X captures', () => {
  it.each([
    ['x.com', 'trq212/status', 'trq212'],
    ['twitter.com', 'trq212/statuses', 'trq212'],
    ['mobile.twitter.com', 'trq212/status', 'trq212'],
    ['mobile.x.com', 'trq212/article', 'trq212'],
    ['www.x.com', 'i/web/status', 'i'],
  ])('recognizes %s/%s and preserves the full ID', async (host, path, handle) => {
    const url = 'https://' + host + '/' + path + '/' + postId + '/photo/2?s=20#media';
    const endpoint = 'https://api.fxtwitter.com/' + handle + '/status/' + postId;
    const deps = fixtures({ [endpoint]: reply(JSON.stringify({ tweet: { id: postId, text: 'Post' } })) });
    expect(parseXUrl(url)).toEqual({ handle, tweetId: postId });
    const item = await captureUrlInObsidian('  ' + url + '  ', deps);
    expect(item).toMatchObject({ sourceKind: 'x', title: 'Post', url, xData: { tweetId: postId, handle } });
    expect(isInboxItem(item)).toBe(true);
    expect(deps.urls()).toEqual([endpoint]);
  });

  it.each([
    'bad url', 'ftp://x.com/a/status/2', 'https://x.com/a/status/42bad', 'https://x.com.example.org/a/status/3',
    'https://x.com@elsewhere.test/a/status/1', 'https://github.com/user', 'https://github.com/a/%2f',
    'https://notgithub.com/org/repo', 'https://pinterest.com.example.org/pin/3',
  ])('does not misclassify %s', url => {
    expect(parseXUrl(url)).toBeNull();
    expect(parseGitHubUrl(url)).toBeNull();
    expect(detectSourceKind(url)).toBe('other');
  });

  it('keeps the full text and metrics, caches the avatar and at most four photos, and omits remote images', async () => {
    const urls = [1, 2, 3, 4, 5].map(n => photo + n);
    const tweet = {
      id: postId, text: 'First line\nFull post', created_at: 'Fri Jul 03 17:43:00 +0000 2026',
      author: { name: 'Thariq', screen_name: 'thariq', avatar_url: avatar, verification: { verified: true } },
      replies: 6, retweets: 19, likes: 87, views: '720',
      media: { photos: urls.map(url => ({ url })), all: [{ url: urls[0] }] },
    };
    const deps = fixtures({
      [fx]: json({ tweet }), [avatar]: image(png, 'image/png'),
      [urls[0]]: image(webp, 'image/webp'), [urls[1]]: image(gif, 'image/gif'),
      [urls[2]]: image(jpeg, 'image/pjpeg'), [urls[3]]: image(png, 'application/octet-stream'),
    });
    const item = await captureUrlInObsidian(postUrl, deps);
    expect(item).toMatchObject({
      title: 'First line', tags: [], url: postUrl, sourceKind: 'x',
      xData: {
        tweetId: postId, text: tweet.text, createdAt: tweet.created_at, avatarAsset: localPng,
        authorName: 'Thariq', handle: 'thariq', verified: true, metrics: { replies: 6, reposts: 19, likes: 87, views: 720 },
      },
    });
    expect(item.xData?.mediaAssets).toEqual([
      expect.stringMatching(/\.webp$/), expect.stringMatching(/\.gif$/), expect.stringMatching(/\.jpg$/), localPng,
    ]);
    expect(item.thumbnailAsset).toBe(item.xData?.mediaAssets[0]);
    expect(deps.urls()).toHaveLength(6);
    expect(deps.urls()).not.toContain(urls[4]);
    expect(deps.saveBinaryAsset).toHaveBeenCalledTimes(4);
    expect(deps.saveBinaryAsset).toHaveBeenCalledWith(bytes(png), 'png', pngHash);
    expect(JSON.stringify(item)).not.toContain('cdn.test');
  });

  it('reuses repeated image URLs and equal bytes, and only downloads video posters', async () => {
    const poster = 'https://cdn.test/poster';
    const tweet = {
      created_timestamp: 1700000000, author: { avatar_url: avatar, verified: true }, views: -1, likes: 1.5,
      media: {
        photos: [avatar, { url: photo }], all: [{ url: photo }, { type: 'gif', url: 'https://cdn.test/clip.mp4' }],
        videos: [{ type: 'video', url: 'https://cdn.test/file.mp4', thumbnail_url: poster }],
      },
    };
    const deps = fixtures({
      [fx]: json({ tweet }), [avatar]: image(png, 'image/png'), [photo]: image(png, 'image/png'),
      [poster]: image(jpeg, 'image/jpg'),
    });
    const item = await captureUrlInObsidian(postUrl, deps);
    expect(deps.urls().sort()).toEqual([fx, avatar, photo, poster].sort());
    expect(deps.saveBinaryAsset).toHaveBeenCalledTimes(2);
    expect(item.xData).toMatchObject({
      avatarAsset: localPng, mediaAssets: [localPng, expect.stringMatching(/\.jpg$/)], verified: true,
      createdAt: '2023-11-14T22:13:20.000Z', metrics: { replies: 0, reposts: 0, likes: 0, views: 0 },
    });
  });

  it('separates the article preview, ordered full text, cover and inline images', async () => {
    const cover = { media_info: { original_img_url: photo } };
    const inline = 'https://cdn.test/inline';
    const article = {
      title: 'Guide', preview_text: 'First…', cover_media: cover, media_entities: [cover, { media_url_https: inline }],
      content: { blocks: [{ text: ' First ' }, { type: 'atomic', text: '' }, null, { text: 123 }, { text: 'Beyond\npreview' }] },
    };
    const deps = fixtures({
      [fx]: json({ tweet: { id: postId, text: 'https://t.co/abc', article } }),
      [photo]: image(png, 'image/png'), [inline]: image(webp, 'image/webp'),
    });
    const item = await captureUrlInObsidian('https://x.com/trq212/article/' + postId, deps);
    expect(item).toMatchObject({
      title: 'Guide', thumbnailAsset: localPng,
      xData: {
        article: { title: 'Guide', previewText: 'First…', coverAsset: localPng },
        text: 'First\n\nBeyond\npreview', mediaAssets: [expect.stringMatching(/\.webp$/)],
      },
    });
    expect(deps.urls()).toHaveLength(3);
  });

  it.each([
    { caption: 'Read this', content: { blocks: [] } },
    { caption: 'https://t.co/123', content: undefined },
  ])('uses the preview when the article body is unavailable ($caption)', async ({ caption, content }) => {
    const tweet = { text: caption, article: { preview_text: 'Only preview', content } };
    const item = await captureUrlInObsidian(postUrl, fixtures({ [fx]: json({ tweet }) }));
    expect(item.xData?.text).toBe('Only preview');
  });

  it('retains explicit article text when the response has no content blocks', async () => {
    const tweet = {
      text: 'Read this', article: { preview_text: 'Excerpt', fullText: 'Full article\nSecond line' },
      created_timestamp: Number.MAX_SAFE_INTEGER,
    };
    const item = await captureUrlInObsidian(postUrl, fixtures({ [fx]: json({ tweet }) }));
    expect(item.xData).toMatchObject({
      text: 'Full article\nSecond line', article: { previewText: 'Excerpt' }, createdAt: '',
    });
  });

  it.each([null, {}, { id: '12', text: 'Wrong post', author: { avatar_url: avatar } }])(
    'rejects absent, empty or mismatched posts before writing any assets', async tweet => {
      const deps = fixtures({ [fx]: json({ tweet }) });
      await expect(captureUrlInObsidian(postUrl, deps)).rejects.toThrow(/X post/);
      expect(deps.urls()).toEqual([fx]);
      expect(deps.saveBinaryAsset).not.toHaveBeenCalled();
    });
});

describe('GitHub and Open Graph', () => {
  it.each(['.git', '/tree/main/src', '/?ref=feed'])('captures repository details and the local preview for %s', async suffix => {
    const deps = fixtures({
      [api]: json({
        full_name: 'Foo-Bar/a.b_c', stargazers_count: '120', forks_count: 8, language: 'TypeScript',
        description: 'A plugin', topics: ['vite', 42, '  ', 'obsidian'],
      }),
      [og]: image(png, 'image/png; charset=binary'),
      [headReadme]: reply('# Plugin\n\nA complete README.\n'),
    });
    const item = await captureUrlInObsidian(repo + suffix, deps);
    expect(item).toMatchObject({
      sourceKind: 'github', url: repo + suffix, title: 'Foo-Bar/a.b_c', thumbnailAsset: localPng,
      tags: ['vite', 'obsidian'], description: 'A plugin',
      githubData: {
        owner: 'Foo-Bar', repo: 'a.b_c', description: 'A plugin', stars: 120, forks: 8, language: 'TypeScript',
        topics: ['vite', 'obsidian'], ogAsset: localPng, entityKind: 'repo', body: '# Plugin\n\nA complete README.\n',
      },
    });
    expect(deps.urls()).toEqual([api, og, headReadme]);
    expect(deps.saveBinaryAsset).toHaveBeenCalledWith(bytes(png), 'png', pngHash);
  });

  it.each([403, 429])('uses repository HTML when GitHub limits the API (HTTP %i)', async status => {
    const deps = fixtures({
      [api]: reply('rate limit', status),
      [repo]: reply('<meta property="og:title" content="A &amp; B"><meta name=og:description content="Plugin">' +
        '<meta property="og:image" content="/preview.png">' +
        '<article><p>README from HTML.</p><p>Installation instructions.</p><img src="/inline.png"></article>'),
      'https://github.com/preview.png': image(png, 'image/png'),
      [headReadme]: reply('', 503),
    });
    const item = await captureUrlInObsidian(repo + '/tree/main', deps);
    expect(deps.requestUrl).toHaveBeenCalledWith(expect.objectContaining({ url: api, throw: false }));
    expect(item).toMatchObject({
      sourceKind: 'github', title: 'A & B', description: 'Plugin', thumbnailAsset: localPng,
      githubData: { entityKind: 'repo', owner: 'Foo-Bar', repo: 'a.b_c', ogAsset: localPng, description: 'Plugin' },
      notes: expect.stringMatching(/statistics/i),
    });
    expect(item.articleData).toBeUndefined();
    expect(deps.urls()).toEqual([api, repo, 'https://github.com/preview.png', headReadme]);
  });

  it('decodes UTF-8 base64 on a raw README 404 and leaves an unavailable README out', async () => {
    const body = '# 簡介\n\n保留換行 ✨\n';
    const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(body)));
    for (const [fallback, expected] of [
      [json({ encoding: 'base64', content: encoded }), body],
      [reply('', 404), undefined],
      [json({ encoding: 'base64', content: '!' }), undefined],
    ] as const) {
      const deps = fixtures({
        [api]: json({ name: 'a.b_c', default_branch: 'develop' }), [og]: image(png, 'image/png'),
        [raw + '/develop/README.md']: reply('', 404), [api + '/readme']: fallback,
      });
      const item = await captureUrlInObsidian(repo, deps);
      expect(item.githubData?.entityKind).toBe('repo');
      expect(item.githubData?.body).toBe(expected);
      expect(deps.urls()).toEqual([api, og, raw + '/develop/README.md', api + '/readme']);
    }
  });

  it('reads a Markdown blob without relying on the metadata API or image host', async () => {
    const body = '# Guide\n\nGetting started.\n\n## Step 1\n\nMore details.\n';
    const path = '/release/docs/guide.md';
    const deps = fixtures({
      [raw + path]: reply(body, 200, { 'Content-Type': 'text/plain; charset=utf-8' }),
      [api]: reply('', 429), [og]: reply('', 503),
    });
    const item = await captureUrlInObsidian(repo + '/blob' + path, deps);
    expect(item).toMatchObject({
      sourceKind: 'github', title: 'Guide', description: 'Getting started.',
      githubData: { entityKind: 'blob', filePath: 'docs/guide.md', ref: 'release', body },
    });
    expect(deps.urls()).toEqual([raw + path, api, og]);
  });

  it('keeps an oversized TypeScript blob inside a balanced fence and attaches available repository details', async () => {
    const path = '/main/src/app.ts';
    const deps = fixtures({
      [raw + path]: reply('  ```\n' + '  run();\n'.repeat(14_000)),
      [api]: json({ full_name: 'Foo-Bar/a.b_c', stargazers_count: 50, topics: ['obsidian'] }),
      [og]: image(png, 'image/png'),
    });
    const item = await captureUrlInObsidian(repo + '/blob' + path + '#L2', deps);
    expect(item).toMatchObject({
      title: 'app.ts · Foo-Bar/a.b_c', tags: ['obsidian'], thumbnailAsset: localPng,
      githubData: { entityKind: 'blob', stars: 50, ogAsset: localPng, ref: 'main', filePath: 'src/app.ts', truncated: true },
    });
    expect(item.githubData?.body).toMatch(/^````ts\n  ```\n[\s\S]+run\(\);\n````$/);
    expect(item.githubData!.body!.length).toBeLessThanOrEqual(120_000);
  });

  it('refuses traversal before the request, then rejects binary files and unsafe raw redirects', async () => {
    const deps = fixtures({
      [raw + '/main/binary.ts']: reply('a\0b'),
      [raw + '/main/img.png']: image(png, 'image/png'),
      [raw + '/main/bad.ts']: reply('', 302, { location: 'http://169.254.169.254/latest/' }),
    });
    for (const path of ['main/../file', 'main/%2e%2e/file', 'main/a%2fb', 'main/a\\b', 'main//b']) {
      await expect(captureUrlInObsidian(repo + '/blob/' + path, deps)).rejects.toThrow(TypeError);
    }
    expect(deps.urls()).toEqual([]);
    for (const name of ['binary.ts', 'img.png']) {
      await expect(captureUrlInObsidian(repo + '/blob/main/' + name, deps)).rejects.toThrow(/binary/i);
    }
    await expect(captureUrlInObsidian(repo + '/blob/main/bad.ts', deps)).rejects.toThrow(TypeError);
    expect(deps.urls()).toEqual([raw + '/main/binary.ts', raw + '/main/img.png', raw + '/main/bad.ts']);
  });

  it.each([
    ['issues', 'issues', 'open'], ['issues', 'issues', 'closed'], ['pull', 'pulls', 'merged'], ['pull', 'pulls', 'draft'],
  ])('captures the %s entity from %s with state %s and its own preview', async (route, endpoint, state) => {
    const body = 'A clear description.\r\n\r\n```ts\r\n  test();\r\n```\r\n';
    const deps = fixtures({
      [api + '/' + endpoint + '/7']: json({
        title: 'New idea', labels: [{ name: 'feature' }], body, user: { login: 'mona' },
        state: state === 'merged' || state === 'closed' ? 'closed' : 'open',
        merged_at: state === 'merged' ? '2026-12-20' : null, draft: state === 'draft',
      }),
      [og + '/' + route + '/7']: image(png, 'image/png'),
    });
    const item = await captureUrlInObsidian(repo + '/' + route + '/7', deps);
    expect(item).toMatchObject({
      title: 'New idea', description: 'A clear description.', thumbnailAsset: localPng, tags: ['feature'],
      githubData: { entityKind: route === 'issues' ? 'issue' : 'pr', number: 7, author: 'mona', state, body, ogAsset: localPng },
    });
    expect(deps.urls()).toEqual([api + '/' + endpoint + '/7', og + '/' + route + '/7']);
  });

  it('keeps a closed draft PR closed and uses the repository preview without a warning', async () => {
    const deps = fixtures({
      [api + '/pulls/8']: json({ title: 'Abandoned change', state: 'closed', draft: true, merged: false }),
      [og + '/pull/8']: reply('', 404), [og]: image(png, 'image/png'),
    });
    const item = await captureUrlInObsidian(repo + '/pull/8', deps);
    expect(item.githubData).toMatchObject({ entityKind: 'pr', state: 'closed', ogAsset: localPng });
    expect(item.notes).toBeUndefined();
    expect(deps.urls()).toEqual([api + '/pulls/8', og + '/pull/8', og]);
  });

  it.each([403, 429])('falls back to the original PR view on HTTP %i', async status => {
    const url = repo + '/pull/15/checks';
    const deps = fixtures({
      [api + '/pulls/15']: reply('', status),
      [url]: reply('<title>Check results</title><meta name="og:description" content="Preview">' +
        '<article><p>Review changes.</p><p>Checks completed.</p><img src="/inline.png"></article>'),
    });
    const item = await captureUrlInObsidian(url, deps);
    expect(item).toMatchObject({
      title: 'Check results', description: 'Preview', githubData: { entityKind: 'pr', number: 15 },
    });
    expect(item.articleData).toBeUndefined();
    expect(deps.urls()).toEqual([api + '/pulls/15', url]);
  });

  it('skips blocked and broken illustrations while resolving good lazy images against the final URL', async () => {
    const final = 'https://blog.test/new/path';
    const deps = fixtures({
      [blog]: reply('', 301, { location: final }),
      [final]: reply([
        '<meta property="og:image" content="../cover"><meta name="author" content="Ada">',
        '<meta name="article:published_time" content="2026-11-30"><meta name="og:site_name" content="Blog">',
        '<main><h1>Notes</h1><p>First paragraph of the essay.</p><p>Additional details.</p>',
        '<img src="../cover"><img src="http://127.0.0.1/photo"><img src="//169.254.169.254/meta">',
        '<img src="file:///private/photo"><img src="broken"><img src="missing"><img src="redirect"><img data-src="good"></main>',
      ].join('')),
      'https://blog.test/cover': image(png, 'image/png'),
      'https://blog.test/new/broken': reply('', 503),
      'https://blog.test/new/missing': reply('', 404),
      'https://blog.test/new/redirect': reply('', 302, { location: 'http://127.0.0.1/' }),
      'https://blog.test/new/good': image(webp, 'image/webp'),
    });
    const item = await captureUrlInObsidian(blog, deps);
    expect(item).toMatchObject({
      title: 'Notes', description: 'First paragraph of the essay.', thumbnailAsset: localPng,
      articleData: {
        content: 'First paragraph of the essay.\n\nAdditional details.', author: 'Ada', siteName: 'Blog',
        publishedAt: '2026-11-30', mediaAssets: [expect.stringMatching(/\.webp$/)],
      },
    });
    expect(item.notes).toBeUndefined();
    expect(deps.urls()).toEqual([blog, final, 'https://blog.test/cover', 'https://blog.test/new/broken',
      'https://blog.test/new/missing', 'https://blog.test/new/redirect', 'https://blog.test/new/good']);
    expect(deps.saveBinaryAsset).toHaveBeenCalledTimes(2);
  });

  it('limits vault inline downloads to four distinct URLs and deduplicates equal assets', async () => {
    const urls = [1, 2, 3, 4, 5, 6].map(n => photo + n);
    const html = '<article><h1>Photos</h1><p>First paragraph.</p><p>Next paragraph.</p>' +
      urls.map(url => '<img src="' + url + '">').join('') + '</article>';
    const deps = fixtures({
      [blog]: reply(html), [urls[0]]: image(png, 'image/png'), [urls[1]]: image(png, 'image/png'),
      [urls[2]]: image(gif, 'image/gif'), [urls[3]]: image(jpeg, 'image/jpeg'),
    });
    const item = await captureUrlInObsidian(blog, deps);
    expect(item.articleData?.mediaAssets).toEqual([localPng, expect.stringMatching(/\.gif$/), expect.stringMatching(/\.jpg$/)]);
    expect(deps.urls()).toEqual([blog, ...urls.slice(0, 4)]);
  });

  it('keeps previews for SPA and Pinterest pages without trying to cache inline assets', async () => {
    for (const [url, content] of [[blog, '<div id="root"></div>'],
      ['https://pin.it/abc', '<article><p>' + 'Long text. '.repeat(20) + '</p><img src="/ignored"></article>']]) {
      const deps = fixtures({ [url]: reply('<meta property="og:title" content="Preview">' + content) });
      const item = await captureUrlInObsidian(url, deps);
      expect(item.title).toBe('Preview');
      expect(item.articleData).toBeUndefined();
      expect(deps.urls()).toEqual([url]);
    }
  });

  it('resolves Pinterest previews against the final page and decodes decimal, hex and named entities', async () => {
    const short = 'https://pin.it/abc';
    const final = 'https://www.pinterest.com/pin/123/';
    const deps = fixtures({
      [short]: reply('', 302, { Location: final }),
      [final]: reply([
        '<META content="Grid &amp; Type &#x2764; &mdash; &#127912;" PROPERTY="og:title">',
        "<meta property='og:description' content='It&#39;s an 8 > 4 grid'>",
        '<meta content="../x?size=1&amp;type=img" property="og:image" />',
        '<meta name="twitter:image" content="https://cdn.test/lower-priority">',
      ].join('\n')),
      'https://www.pinterest.com/pin/x?size=1&type=img': image(jpeg, 'image/jpeg'),
    });
    const item = await captureUrlInObsidian(short, deps);
    expect(item).toMatchObject({
      url: short, sourceKind: 'pinterest', title: 'Grid & Type ❤ — 🎨', description: "It's an 8 > 4 grid",
      thumbnailAsset: expect.stringMatching(/\.jpg$/),
      pinterestData: { description: "It's an 8 > 4 grid", imageAsset: item.thumbnailAsset },
    });
    expect(detectSourceKind('https://hk.pinterest.com/pin/42')).toBe('pinterest');
    expect(detectSourceKind('https://pinterest.co.uk/pin/42')).toBe('pinterest');
  });

  it('uses a title, name=description and twitter:image without fetching script or comment lookalikes', async () => {
    const deps = fixtures({
      [blog]: reply([
        '<!-- <meta property="og:title" content="Hidden"> -->',
        '<script>const demo = \'<meta property="og:image" content="http://localhost/">\'</script>',
        '<title>Notes &amp; &quot;Ideas&quot; &unknown; &#x110000;</title>',
        '<meta name=description content="&lt;Example&gt;&nbsp;&apos;1&apos;">',
        '<meta name="twitter:image" content="//cdn.test/photo">',
      ].join('')),
      [photo]: image(png, 'image/png'),
    });
    const item = await captureUrlInObsidian(blog, deps);
    expect(item).toMatchObject({
      sourceKind: 'other', title: 'Notes & "Ideas" &unknown; &#x110000;', description: "<Example> '1'",
      thumbnailAsset: localPng,
    });
    expect(item.pinterestData).toBeUndefined();
    expect(deps.urls()).toEqual([blog, photo]);
  });
});

describe('clipboard and vault assets', () => {
  it.each([
    ['png', png, 'png'], ['jpeg', jpeg, 'jpg'], ['jpg', jpeg, 'jpg'], ['pjpeg', jpeg, 'jpg'],
    ['gif', gif, 'gif'], ['webp', webp, 'webp'],
  ])('validates image/%s, returns the original bytes and derives the extension', (mime, data, ext) => {
    expect(decodeDataUrlImage('data:image/' + mime + ';base64,' + data)).toEqual({ bytes: bytes(data), ext });
  });

  it('preserves the caption, trims the original link and title, and never requests the source page', async () => {
    const deps = fixtures();
    const dataUrl = 'data:image/png;base64,' + png;
    const item = await captureImageInObsidian({
      dataUrl, caption: '  Example  ', url: ' ' + postUrl + ' ', sourceKind: 'x',
    }, deps);
    expect(item).toMatchObject({
      title: 'Example', url: postUrl, tags: [], sourceKind: 'x', thumbnailAsset: localPng,
      screenshotData: { imageAsset: localPng, caption: '  Example  ' },
    });
    expect(deps.saveBinaryAsset).toHaveBeenCalledWith(bytes(png), 'png', pngHash);
    expect(Number.isFinite(Date.parse(item.createdAt))).toBe(true);
    const again = await captureImageInObsidian({ dataUrl, url: '  ' }, deps);
    expect(again).toMatchObject({ title: 'Screenshot', sourceKind: 'screenshot', thumbnailAsset: localPng });
    expect(again.url).toBeUndefined();
    expect(again.id).not.toBe(item.id);
    expect(deps.requestUrl).not.toHaveBeenCalled();
  });

  it('uses the same full SHA-256 for downloads and pastes with or without WebCrypto', async () => {
    const deps = fixtures({
      [blog]: reply('<meta property="og:image" content="' + photo + '">'), [photo]: image(png, 'image/png'),
    });
    const item = await captureUrlInObsidian(blog, deps);
    expect(item.thumbnailAsset).toBe(localPng);
    vi.stubGlobal('crypto', undefined);
    const pasted = await captureImageInObsidian({ dataUrl: 'data:image/png;base64,' + png }, deps);
    expect(pasted.thumbnailAsset).toBe(localPng);
    expect(pasted.id).toMatch(/^[\w-]+$/);
    expect(deps.saveBinaryAsset).toHaveBeenLastCalledWith(bytes(png), 'png', pngHash);
  });

  it('keeps the same vault key when the WebView exposes but denies SubtleCrypto', async () => {
    vi.stubGlobal('crypto', { subtle: { digest: async () => { throw new Error('Not supported'); } } });
    const item = await captureImageInObsidian({ dataUrl: 'data:image/png;base64,' + png }, fixtures());
    expect(item.thumbnailAsset).toBe(localPng);
  });

  it.each([55, 56, 63, 64, 65, 128, 1025])('matches WebCrypto around SHA-256 padding boundaries (%i bytes)', async length => {
    const binary = atob(jpeg).padEnd(128 + length, '\0');
    const dataUrl = 'data:image/jpeg;base64,' + btoa(binary);
    const deps = fixtures();
    const web = await captureImageInObsidian({ dataUrl }, deps);
    vi.stubGlobal('crypto', { subtle: undefined });
    const fallback = await captureImageInObsidian({ dataUrl }, deps);
    expect(fallback.thumbnailAsset).toBe(web.thumbnailAsset);
    expect(fallback.thumbnailAsset).toMatch(/[a-f0-9]{64}\.jpg$/);
  });

  it('accepts only the optional odd WebP pad byte and JPEG padding after the scan', () => {
    const binary = atob(webp);
    const omittedFromSize = binary.slice(0, 4) + String.fromCharCode(binary.length - 9) + binary.slice(5);
    for (const data of [omittedFromSize, binary.slice(0, -1)]) {
      expect(decodeDataUrlImage('data:image/webp;base64,' + btoa(data)).ext).toBe('webp');
    }
    expect(decodeDataUrlImage('data:image/jpeg;base64,' + btoa(atob(jpeg) + '\0\xff')).ext).toBe('jpg');
  });

  it.each([
    '', 'data:image/svg+xml;base64,' + png, 'data:image/png;base64,', 'data:image/png;base64,***',
    'data:image/png;base64,' + png + '\n', 'data:image/png;base64,' + png.slice(0, -1),
    'data:image/png;base64,' + png.slice(0, -2) + 'J=', 'data:image/jpeg;base64,' + png,
    'data:image/png;base64,' + btoa(atob(png).slice(0, -1)),
    'data:image/jpeg;base64,' + btoa(atob(jpeg).replace('JF', '\xff\xd9').slice(0, -2)),
    'data:image/webp;base64,' + btoa(atob(webp).slice(0, -2)),
    'data:image/gif;base64,' + btoa(atob(gif).slice(0, -1)),
    'data:image/png;base64,' + btoa('<script>bad</script>'),
  ])('rejects malformed data, wrong types and truncated images without writing (#%#)', async dataUrl => {
    const deps = fixtures();
    await expect(captureImageInObsidian({ dataUrl }, deps)).rejects.toThrow(TypeError);
    expect(deps.saveBinaryAsset).not.toHaveBeenCalled();
  });

  it('accepts exactly 12 MiB and rejects one extra byte before storing the clipboard data', async () => {
    const binary = atob(jpeg).padEnd(limit, '\0');
    expect(decodeDataUrlImage('data:image/jpeg;base64,' + btoa(binary)).bytes.byteLength).toBe(limit);
    const deps = fixtures();
    await expect(captureImageInObsidian({
      dataUrl: 'data:image/jpeg;base64,' + btoa(binary + '\0'),
    }, deps)).rejects.toThrow(RangeError);
    expect(deps.saveBinaryAsset).not.toHaveBeenCalled();
  });
});

describe('URL guards and download limits', () => {
  it.each([
    'file:///private/pic.png', 'ftp://example.org/file', 'javascript:alert(1)', 'data:image/png;base64,' + png,
    'https://name:pass@example.org/', 'https://name@example.org/', 'https://localhost:5174/', 'http://app.LOCALHOST./',
    'https://printer.local', 'http://0.0.0.0/', 'http://127.0.0.1/', 'http://127.1/', 'http://0x7f000001/',
    'http://2130706433/', 'http://10.23.45.67/', 'http://100.64.0.1/', 'http://169.254.169.254/',
    'https://172.16.0.1', 'https://172.31.255.255', 'https://192.168.1.1/', 'https://198.18.1.139/',
    'http://224.0.0.1/', 'http://[::]/', 'http://[::1]/', 'http://[fc00::1]/', 'https://[fd12::4]/',
    'http://[fe80::1]/', 'http://[ff02::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:c0a8:1]/',
  ])('blocks %s before requesting or saving', async url => {
    const deps = fixtures();
    await expect(captureUrlInObsidian(url, deps)).rejects.toThrow(TypeError);
    await expect(captureImageInObsidian({ url, dataUrl: 'data:image/png;base64,' + png }, deps)).rejects.toThrow(TypeError);
    expect(deps.requestUrl).not.toHaveBeenCalled();
    expect(deps.saveBinaryAsset).not.toHaveBeenCalled();
  });

  it.each(['http://172.15.255.255/', 'https://172.32.0.1/', 'https://[2606:4700:4700::1111]/'])(
    'accepts public addresses such as %s', async url => {
      const deps = fixtures({ [url]: reply('<title>Public</title>') });
      await expect(captureUrlInObsidian(url, deps)).resolves.toMatchObject({ title: 'Public' });
    });

  it.each(['//localhost:3000/private', 'http://[::ffff:10.0.0.1]/', 'file:///private/a', 'https://user:pw@cdn.test/img'])(
    'checks visible redirects, HTML previews and X images before requesting %s', async target => {
      for (const response of [
        reply('', 307, { LOCATION: target }), reply('<meta property="og:image" content="' + target + '">'),
      ]) {
        const deps = fixtures({ [blog]: response });
        await expect(captureUrlInObsidian(blog, deps)).rejects.toThrow(TypeError);
        expect(deps.urls()).toEqual([blog]);
        expect(deps.saveBinaryAsset).not.toHaveBeenCalled();
      }
      const deps = fixtures({ [fx]: json({ tweet: { text: 'Post', author: { avatar_url: target } } }) });
      await expect(captureUrlInObsidian(postUrl, deps)).rejects.toThrow(TypeError);
      expect(deps.urls()).toEqual([fx]);
      expect(deps.saveBinaryAsset).not.toHaveBeenCalled();
    });

  it('guards image redirects and stops redirect loops', async () => {
    const deps = fixtures({
      [blog]: reply('<meta name="twitter:image" content="' + photo + '">'),
      [photo]: reply('', 301, { location: 'http://169.254.169.254/latest/' }),
    });
    await expect(captureUrlInObsidian(blog, deps)).rejects.toThrow(TypeError);
    expect(deps.urls()).toEqual([blog, photo]);
    const loop = fixtures({ [blog]: reply('', 308, { location: '/blog/post' }) });
    await expect(captureUrlInObsidian(blog, loop)).rejects.toThrow(/redirect/i);
    expect(loop.urls()).toHaveLength(6);
  });

  it('rejects an unsafe photo before downloading or writing a valid avatar from the same post', async () => {
    const tweet = { text: 'Post', author: { avatar_url: avatar }, media: { photos: [photo, 'http://10.0.0.2/'] } };
    const deps = fixtures({ [fx]: json({ tweet }), [avatar]: image(png, 'image/png'), [photo]: image(jpeg, 'image/jpeg') });
    await expect(captureUrlInObsidian(postUrl, deps)).rejects.toThrow(TypeError);
    expect(deps.urls()).toEqual([fx]);
    expect(deps.saveBinaryAsset).not.toHaveBeenCalled();
  });

  it('checks declared and actual sizes of pages and images before parsing or saving', async () => {
    for (const response of [
      reply('<title>Large</title>', 200, { 'CONTENT-Length': String(limit + 1) }),
      { ...reply('<title>Large</title>', 200, { 'content-length': '10' }), arrayBuffer: new ArrayBuffer(limit + 1) },
    ]) {
      const deps = fixtures({
        [blog]: response, [fx]: json({ tweet: { text: 'Post', media: { photos: [photo] } } }), [photo]: response,
      });
      await expect(captureUrlInObsidian(blog, deps)).rejects.toThrow(RangeError);
      await expect(captureUrlInObsidian(postUrl, deps)).rejects.toThrow(RangeError);
      expect(deps.saveBinaryAsset).not.toHaveBeenCalled();
    }
  });

  it('applies the limit in UTF-8 bytes even if a transport supplies only decoded text', async () => {
    const deps = fixtures({ [blog]: { ...reply(), text: '<title>' + '圖'.repeat(limit / 3) + '</title>' } });
    await expect(captureUrlInObsidian(blog, deps)).rejects.toThrow(RangeError);
  });
});

describe('graceful failure', () => {
  it.each([blog, repo, postUrl])('reports offline requests without leaking local details for %s', async url => {
    const deps = fixtures();
    deps.requestUrl.mockRejectedValue(new Error('/Users/me/private/network-secret'));
    await expect(captureUrlInObsidian(url, deps)).rejects.toThrow(/internet connection/i);
    expect(deps.saveBinaryAsset).not.toHaveBeenCalled();
  });

  it('times out a stalled request without continuing to save assets', async () => {
    vi.useFakeTimers();
    const deps = fixtures();
    deps.requestUrl.mockReturnValue(new Promise(() => {}));
    const capture = expect(captureUrlInObsidian(blog, deps)).rejects.toThrow(/connection/i);
    await vi.advanceTimersByTimeAsync(15_000);
    await capture;
    expect(deps.saveBinaryAsset).not.toHaveBeenCalled();
  });

  it('reports blocked requests, malformed metadata and empty pages', async () => {
    const deps = fixtures({ [blog]: reply('private message', 403), [fx]: reply('{'), [api]: json({}) });
    await expect(captureUrlInObsidian(blog, deps)).rejects.toThrow(/HTTP 403/);
    await expect(captureUrlInObsidian(postUrl, deps)).rejects.toThrow(/metadata/);
    await expect(captureUrlInObsidian(repo, deps)).rejects.toThrow(/repository/);
    await expect(captureUrlInObsidian(blog, fixtures({ [blog]: reply('<html></html>') }))).rejects.toThrow(/page/i);
    expect(deps.saveBinaryAsset).not.toHaveBeenCalled();
  });

  it('preserves readable X text for missing and disguised images without storing invalid bytes', async () => {
    const tweet = { text: 'Post', author: { avatar_url: avatar }, media: { photos: [photo, photo + '2'] } };
    const deps = fixtures({
      [fx]: json({ tweet }), [avatar]: reply('', 404),
      [photo]: reply('<html>Login</html>', 200, { 'content-type': 'image/png' }),
      [photo + '2']: image(png, 'image/jpeg'),
    });
    const item = await captureUrlInObsidian(postUrl, deps);
    expect(item).toMatchObject({ xData: { text: 'Post', mediaAssets: [] }, notes: expect.stringMatching(/images/i) });
    expect(item.xData?.avatarAsset).toBeUndefined();
    expect(item.thumbnailAsset).toBeUndefined();
    expect(deps.saveBinaryAsset).not.toHaveBeenCalled();
    expect(isInboxItem(item)).toBe(true);
  });

  it('reports vault failures and permits a later retry with the same asset', async () => {
    const deps = fixtures({ [blog]: reply('<meta property="og:image" content="' + photo + '">'), [photo]: image(png, 'image/png') });
    deps.saveBinaryAsset.mockRejectedValueOnce(new Error('private folder')).mockResolvedValueOnce('');
    await expect(captureUrlInObsidian(blog, deps)).rejects.toThrow(/vault/i);
    await expect(captureImageInObsidian({ dataUrl: 'data:image/png;base64,' + png }, deps)).rejects.toThrow(/vault/i);
    await expect(captureUrlInObsidian(blog, deps)).resolves.toMatchObject({ thumbnailAsset: localPng });
  });
});
