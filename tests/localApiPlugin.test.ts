import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import type { RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { duplexPair } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build, createServer as createViteServer } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveSiteRemote } from '../src/api/client';
import { isInboxItem, validateBoardDocument } from '../src/core/types';
import type { SiteConfig } from '../src/core/types';
import type { FetchOptions } from '../src/server/fetchers';
import { ContentRepository, createLocalApiHandler, localStoryboardPlugin } from '../src/server/localApiPlugin';

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rename: vi.fn(fs.rename), unlink: vi.fn(fs.unlink) };
});

const site: SiteConfig = { title: 'Library', subtitle: 'References', author: 'A', handle: 'a', bio: 'Notes' };
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const webp = 'UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==';
const gif = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAkQBADs=';
const dataUrl = 'data:image/png;base64,' + png;
const image = (data: string, type: string) => new Response(Buffer.from(data, 'base64'), { headers: { 'content-type': type } });
const boardsPath = '/__local/boards';
const inboxPath = '/__local/inbox';
const sitePath = '/__local/site';
const workspacePath = '/__local/workspace';
let root: string;
let repo: ContentRepository;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'storyboard-api-'));
  repo = new ContentRepository(root);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function client(repository: ContentRepository, options: FetchOptions = {}) {
  return httpClient(createLocalApiHandler(repository, options));
}

// The HTTP client and server exchange HTTP/1.1 over paired streams without binding a port.
function httpClient(listener: RequestListener) {
  const server = createServer(listener);
  return (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    new Promise<Response>((resolve, reject) => {
      const req = request({
        method, path, headers: { connection: 'close', 'content-type': 'application/json', ...headers },
        createConnection() {
          const [clientSide, serverSide] = duplexPair();
          server.emit('connection', serverSide);
          return clientSide;
        },
      }, res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          const headers = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (typeof value === 'string') headers.set(key, value);
          }
          resolve(new Response(chunks.length ? Buffer.concat(chunks) : null, { status: res.statusCode, headers }));
        });
      });
      req.on('error', reject);
      req.end(typeof body === 'string' ? body : JSON.stringify(body));
    });
}

async function readBoard(res: Response) {
  const board: unknown = await res.json();
  if (!validateBoardDocument(board)) throw new Error('Expected a full board, received ' + JSON.stringify(board));
  return board;
}

async function readItem(res: Response) {
  expect(res.status).toBe(201);
  const item: unknown = await res.json();
  if (!isInboxItem(item)) throw new Error('Expected an inbox item');
  return item;
}

async function fileJson(...parts: string[]): Promise<unknown> {
  return JSON.parse(await readFile(join(root, ...parts), 'utf8'));
}

describe('PUT /__local/site', () => {
  it('trims a title patch and keeps all other fields, including repository-only metadata', async () => {
    const original = { ...site, defaultBoardId: 'ideas', localNotes: 'Private notes' };
    await repo.saveSite(original);
    const send = client(repo);
    const response = await send('PUT', sitePath, { title: ' \t新標題\n ' }, {
      host: 'localhost:5178', origin: 'http://localhost:5178', 'content-type': 'application/json; charset=utf-8',
    });
    const expected = { ...original, title: '新標題' };
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(expected);
    expect(await fileJson('content', 'site.json')).toEqual(expected);

    const full = { ...site, title: ' Full update ', subtitle: 'Revised', author: 'B', handle: 'b', bio: 'New bio' };
    const updated = await send('PUT', sitePath, full);
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual({ ...original, ...full, title: 'Full update' });
    expect((await new ContentRepository(root).readWorkspace()).site).toEqual({ ...original, ...full, title: 'Full update' });
  });

  it('uses the default site for a missing file and accepts 1 to 80 UTF-16 units after trimming', async () => {
    const send = client(repo);
    const defaults = { subtitle: '', author: '', handle: '', bio: '' };
    for (const title of ['A', 'x'.repeat(80), '🌱'.repeat(40)]) {
      const response = await send('PUT', sitePath, { title: '  ' + title + '\n' }, {
        'content-type': 'Application/JSON; Charset="UTF-8"',
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ...defaults, title });
      expect(await fileJson('content', 'site.json')).toEqual({ ...defaults, title });
    }
  });

  it('rejects invalid titles on both patches and full updates without truncating or writing', async () => {
    await repo.saveSite(site);
    const send = client(repo);
    for (const title of ['', ' \t\n ', 'x'.repeat(81), '🌱'.repeat(40) + 'x', 10, false, null, ['text']]) {
      for (const input of [{ title }, { ...site, title }]) {
        expect((await send('PUT', sitePath, input)).status).toBe(400);
      }
    }
    expect(await fileJson('content', 'site.json')).toEqual(site);
  });

  it('rejects malformed, incomplete and unknown fields, even on an otherwise complete HTTP update', async () => {
    const send = client(repo);
    await repo.saveSite(site);
    for (const input of ['{bad', '[]', 'null', {}, { title: 'New', subtitle: 'Partial' },
      { title: 'New', defaultBoardId: 'other' }, { ...site, handle: 1 }, { ...site, localNotes: 'Overwrite' },
      { ...site, constructor: 'Unknown' }]) {
      expect((await send('PUT', sitePath, input)).status).toBe(400);
    }
    await expect(repo.saveSite({ title: 'New', localNotes: 'Partial' })).rejects.toMatchObject({ status: 400 });
    expect(await fileJson('content', 'site.json')).toEqual(site);
  });

  it('requires JSON and a matching origin when supplied, including the scheme and port', async () => {
    const send = client(repo);
    await repo.saveSite(site);
    const patch = { title: 'Must not save' };
    for (const type of ['', 'text/plain', 'application/jsonp', 'application/json; extra=true']) {
      expect((await send('PUT', sitePath, patch, { 'content-type': type })).status).toBe(415);
    }
    for (const origin of ['https://localhost:5178', 'http://localhost:5179', 'http://127.0.0.1:5178', 'null']) {
      expect((await send('PUT', sitePath, patch, { host: 'localhost:5178', origin })).status).toBe(403);
    }
    expect(await fileJson('content', 'site.json')).toEqual(site);
  });

  it.each(['{"title":"unfinished"', JSON.stringify({ ...site, bio: null })])(
    'keeps corrupt or invalid site.json intact for both update shapes (%s)', async contents => {
      await repo.initialize();
      const path = join(repo.contentDir, 'site.json');
      await writeFile(path, contents);
      const send = client(repo);
      for (const input of [{ title: 'Patch' }, site]) {
        const response = await send('PUT', sitePath, input);
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: 'Cannot read or write local content' });
        expect(await readFile(path, 'utf8')).toBe(contents);
      }
    },
  );

  it('leaves the original file in place after a failed atomic rename and accepts the next save', async () => {
    await repo.saveSite(site);
    const send = client(repo);
    const files = await readdir(repo.contentDir);
    vi.mocked(rename).mockRejectedValueOnce(new Error('rename failed'));
    const response = await send('PUT', sitePath, { title: 'Failed' });
    expect(response.status).toBe(500);
    expect(await readdir(repo.contentDir)).toEqual(files);
    expect(await fileJson('content', 'site.json')).toEqual(site);
    expect((await send('PUT', sitePath, { title: 'Retry' })).status).toBe(200);
    expect(await fileJson('content', 'site.json')).toEqual({ ...site, title: 'Retry' });
  });

  it('serializes concurrent updates so each patch sees the preceding write and the last title wins', async () => {
    const send = client(repo);
    const full = { ...site, subtitle: 'New subtitle' };
    const responses = await Promise.all([full, { title: 'Second' }, { title: 'Latest' }].map(input =>
      send('PUT', sitePath, input)));
    expect(responses.map(response => response.status)).toEqual([200, 200, 200]);
    expect(await Promise.all(responses.map(response => response.json()))).toEqual([
      full, { ...full, title: 'Second' }, { ...full, title: 'Latest' },
    ]);
    expect(await fileJson('content', 'site.json')).toEqual({ ...full, title: 'Latest' });
  });
});

describe('saveSiteRemote', () => {
  it('sends only the title and requires a full site in the successful response', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(site))
      .mockResolvedValueOnce(Response.json({ title: site.title }));
    try {
      await expect(saveSiteRemote(site)).resolves.toEqual(site);
      expect(fetch).toHaveBeenCalledWith(sitePath, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: site.title }),
      });
      await expect(saveSiteRemote({ title: site.title })).rejects.toThrow(/invalid site/i);
    } finally {
      fetch.mockRestore();
    }
  });
});

describe('local HTTP editing', () => {
  it('intercepts case, encoded and double-slash variants before Vite can serve private JSON', async () => {
    await repo.initialize();
    await writeFile(join(repo.contentDir, 'inbox.json'), '{"items":[],"marker":"PRIVATE_INBOX"}');
    const vite = await createViteServer({
      root, configFile: false, publicDir: false, logLevel: 'silent', appType: 'custom',
      server: { middlewareMode: true, hmr: false, watch: null },
      optimizeDeps: { noDiscovery: true }, plugins: [localStoryboardPlugin()],
    });
    try {
      const send = httpClient(vite.middlewares);
      for (const path of ['/Content/inbox.json', '/%63ontent/inbox.json', '//content/inbox.json',
        '/%2FContent/inbox.json', '/content/%', '/%63ontent/%', '/__LOCAL/workspace', '//__local/workspace', '/%5f_local/workspace']) {
        const response = await send('GET', path);
        expect.soft([400, 404], path).toContain(response.status);
        expect.soft(response.headers.get('cache-control'), path).toBe('no-store');
        expect.soft(await response.text(), path).not.toContain('PRIVATE_INBOX');
        expect.soft((await send('GET', path, undefined, { origin: 'https://evil.test' })).status, path).toBe(403);
      }
    } finally {
      await vite.close();
    }
  });

  it('denies the content directory and its files through Vite fs while keeping other deny rules', async () => {
    await repo.saveSite(site);
    const vite = await createViteServer({
      root, configFile: false, publicDir: false, logLevel: 'silent', appType: 'custom',
      server: { middlewareMode: true, hmr: false, watch: null, fs: { deny: ['private.txt'] } },
      optimizeDeps: { noDiscovery: true }, plugins: [localStoryboardPlugin({ rootDir: root })],
    });
    try {
      expect(vite.config.server.fs.deny).toEqual(expect.arrayContaining(['content', repo.contentDir, 'private.txt', '.env']));
      const response = await httpClient(vite.middlewares)('GET', '/@fs/' + join(repo.contentDir, 'site.json'));
      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain(site.title);
    } finally {
      await vite.close();
    }
  });

  it('mounts on the real Vite dev server without publishing on shutdown', async () => {
    const vite = await createViteServer({
      root, configFile: false, publicDir: false, logLevel: 'silent', appType: 'custom',
      server: { middlewareMode: true, hmr: false, watch: null },
      optimizeDeps: { noDiscovery: true }, plugins: [localStoryboardPlugin()],
    });
    try {
      const send = httpClient(vite.middlewares);
      expect((await send('PUT', sitePath, site)).status).toBe(200);
      expect(await (await send('GET', workspacePath)).json()).toEqual({ mode: 'local', site, boards: [], inbox: [] });
      const item = await readItem(await send('POST', inboxPath + '/paste-image', { dataUrl }));
      const asset = await send('GET', String(item.thumbnailAsset));
      expect(Buffer.from(await asset.arrayBuffer())).toEqual(Buffer.from(png, 'base64'));
    } finally {
      await vite.close();
    }
    expect(await readdir(root)).not.toContain('dist');
  });

  it('initializes an empty workspace, updates the site, enforces uniqueness and persists board CRUD', async () => {
    const send = client(repo);
    const empty = await send('GET', workspacePath);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toMatchObject({ mode: 'local', boards: [], inbox: [] });
    expect((await send('PUT', sitePath, { title: false })).status).toBe(400);
    expect(await (await send('PUT', sitePath, site)).json()).toEqual(site);
    expect(await fileJson('content', 'site.json')).toEqual(site);

    const input = { id: 'b1', slug: 'ideas', title: 'Ideas' };
    const created = await send('POST', boardsPath, input);
    expect(created.status).toBe(201);
    const board = await readBoard(created);
    expect(board).toMatchObject({ ...input, published: false, items: [], connections: [] });
    expect((await send('POST', boardsPath, { ...input, id: 'b2' })).status).toBe(409);
    expect((await send('POST', boardsPath, { ...input, slug: 'different' })).status).toBe(409);
    const path = boardsPath + '/b1';
    expect((await send('PUT', path, { ...board, id: 'b2' })).status).toBe(400);
    expect((await send('PUT', path, { ...board, connections: [{ id: 'c', fromId: 'a', toId: 'b' }] })).status).toBe(400);
    const saved = await readBoard(await send('PUT', path, { ...board, title: 'Design', published: true, slug: 'design' }));
    expect(saved).toMatchObject({ id: 'b1', title: 'Design', published: true });
    expect(await readdir(join(repo.contentDir, 'boards'))).toEqual(['design.json']);
    expect(await fileJson('content', 'boards', 'design.json')).toEqual(saved);
    expect(await (await client(new ContentRepository(root))('GET', workspacePath)).json())
      .toEqual({ mode: 'local', site, boards: [saved], inbox: [] });
    expect((await send('DELETE', path)).status).toBe(204);
    expect((await send('DELETE', path)).status).toBe(404);
    expect(await readdir(join(repo.contentDir, 'boards'))).toEqual([]);
  });

  it('rejects blank titles on both POST and PUT and keeps the last valid board', async () => {
    const send = client(repo);
    const input = { slug: 'draft', title: '  \n\t' };
    expect((await send('POST', boardsPath, input)).status).toBe(400);
    const board = await repo.createBoard({ ...input, title: 'Valid' });
    expect((await send('PUT', boardsPath + '/' + board.id, { ...board, title: input.title })).status).toBe(400);
    expect((await repo.readWorkspace()).boards).toEqual([board]);
  });

  it('treats a malformed board filename on disk as an internal error', async () => {
    await repo.initialize();
    await writeFile(join(repo.contentDir, 'boards', 'Not a slug.json'), '{}');
    const response = await client(repo)('GET', workspacePath);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Cannot read or write local content' });
  });

  it('trims captured and pasted URLs before validation, fetching and persistence', async () => {
    const fetchImpl = vi.fn(async () => new Response('<title>Page</title>'));
    const send = client(repo, { fetchImpl });
    const url = 'https://example.test/post';
    const padded = ' \t' + url + '\n';
    const capture = await readItem(await send('POST', inboxPath + '/capture-url', { url: padded }));
    expect(fetchImpl).toHaveBeenCalledWith(url, expect.anything());
    const paste = await readItem(await send('POST', inboxPath + '/paste-image', { dataUrl, url: padded }));
    const blank = await readItem(await send('POST', inboxPath + '/paste-image', { dataUrl, url: ' \t' }));
    expect([capture.url, paste.url, blank.url]).toEqual([url, url, undefined]);
    expect((await repo.readWorkspace()).inbox).toEqual([blank, paste, capture]);
  });

  it('captures a URL, promotes once and reloads the evidence from both files after reconnecting', async () => {
    const url = 'https://twitter.com/a/status/99';
    const send = client(repo, {
      async fetchImpl(url) {
        if (url === 'https://api.fxtwitter.com/a/status/99') return Response.json({
          tweet: { id: '99', text: 'Keep the original', author: { screen_name: 'a', name: 'Alex', avatar_url: 'https://cdn.test/photo' } },
        });
        if (url === 'https://cdn.test/photo') return image(png, 'image/png');
        throw new Error('unexpected URL');
      },
    });
    const board = await readBoard(await send('POST', boardsPath, { slug: 'agent', title: 'Agent' }));
    const item = await readItem(await send('POST', inboxPath + '/capture-url', { url }));
    expect(item.xData?.text).toBe('Keep the original');
    expect(item.xData?.avatarAsset).toMatch(/^\/content\/assets\//);
    expect(await fileJson('content', 'inbox.json')).toEqual({ items: [item] });
    const endpoint = inboxPath + '/' + item.id + '/promote';
    const pos = { x: 12.5, y: -33 };
    expect((await send('POST', endpoint, { boardId: 'missing', ...pos })).status).toBe(404);
    expect((await send('POST', endpoint, { boardId: board.id, x: '23', y: 4 })).status).toBe(400);
    expect(await fileJson('content', 'inbox.json')).toEqual({ items: [item] });
    const result = await send('POST', endpoint, { boardId: board.id, ...pos });
    expect(result.status).toBe(200);
    const card = { ...item, ...pos, width: 380, verdict: 'none' };
    expect(await result.json()).toMatchObject({ board: { items: [card] }, inbox: [] });
    expect((await send('POST', endpoint, { boardId: board.id, ...pos })).status).toBe(404);
    expect(await fileJson('content', 'inbox.json')).toEqual({ items: [] });
    const disk = await fileJson('content', 'boards', 'agent.json');
    expect(disk).toMatchObject({ items: [card] });
    const reloaded = client(new ContentRepository(root));
    expect(await (await reloaded('GET', workspacePath)).json()).toMatchObject({ inbox: [], boards: [disk] });
  });

  it('stores pasted screenshots, serves their original bytes with the correct MIME and supports inbox deletion', async () => {
    const send = client(repo);
    const paste = inboxPath + '/paste-image';
    const item = await readItem(await send('POST', paste, { dataUrl, caption: 'Layout' }));
    expect(item).toMatchObject({ sourceKind: 'screenshot', title: 'Layout', screenshotData: { caption: 'Layout' } });
    const url = 'https://x.com/a/status/1';
    const attached = await readItem(await send('POST', paste, { dataUrl, url, sourceKind: 'x' }));
    expect(attached).toMatchObject({ sourceKind: 'x', url, screenshotData: { imageAsset: item.thumbnailAsset } });
    const asset = await send('GET', item.thumbnailAsset + '?v=1');
    expect(asset.headers.get('content-type')).toBe('image/png');
    expect(asset.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await asset.arrayBuffer())).toEqual(Buffer.from(png, 'base64'));
    expect(await readdir(repo.assetsDir)).toHaveLength(1);
    expect((await send('DELETE', inboxPath + '/' + item.id)).status).toBe(204);
    expect((await send('DELETE', inboxPath + '/' + item.id)).status).toBe(404);
    expect(await fileJson('content', 'inbox.json')).toEqual({ items: [attached] });
    expect((await send('GET', '/content/assets/absent.png')).status).toBe(404);
  });

  it('serializes concurrent captures and duplicate board creation without losing writes', async () => {
    const send = client(repo, { fetchImpl: async () => { throw new Error('offline'); } });
    const responses = await Promise.all(Array.from({ length: 6 }, (_, i) =>
      send('POST', inboxPath + '/capture-url', { url: 'https://example.org/' + i })));
    const items = await Promise.all(responses.map(readItem));
    expect(items.every(item => item.notes && item.url === item.title)).toBe(true);
    const attempts = await Promise.all([1, 2].map(() => send('POST', boardsPath, { slug: 'a', title: 'Test' })));
    expect(attempts.map(r => r.status).sort()).toEqual([201, 409]);
    const content = await new ContentRepository(root).readWorkspace();
    expect(content.inbox).toHaveLength(6);
    expect(content.inbox).toEqual(expect.arrayContaining(items));
    expect(await readdir(repo.contentDir)).toEqual(['assets', 'boards', 'inbox.json']);
    expect(await readdir(join(repo.contentDir, 'boards'))).toEqual(['a.json']);
  });

  it('leaves corrupt local data intact, rejects the write and recovers after the file is repaired', async () => {
    const send = client(repo, { fetchImpl: async () => new Response('<title>Example</title>') });
    const board = await repo.createBoard({ slug: 'ideas', title: 'Ideas' });
    const path = join(repo.contentDir, 'inbox.json');
    const partial = '{"items":[{"id":"unfinished"';
    await writeFile(path, partial);
    const endpoint = inboxPath + '/capture-url';
    const body = { url: 'https://example.test/' };
    const failure = await send('POST', endpoint, body);
    expect(failure.status).toBe(500);
    expect(await failure.text()).not.toMatch(/unfinished|inbox\.json/);
    expect(await readFile(path, 'utf8')).toBe(partial);
    expect(await fileJson('content', 'boards', 'ideas.json')).toEqual(board);
    await writeFile(path, '{"items":[]}');
    const item = await readItem(await send('POST', endpoint, body));
    expect(await fileJson('content', 'inbox.json')).toEqual({ items: [item] });
  });

  it('rejects malformed JSON, unsupported URLs, forged images and cross-origin changes', async () => {
    const send = client(repo);
    expect((await send('POST', boardsPath, '{bad')).status).toBe(400);
    expect((await send('POST', inboxPath + '/capture-url', { url: 'file:///etc/passwd' })).status).toBe(400);
    for (const input of [{ dataUrl: 'bad' }, { dataUrl, url: 'javascript:bad' }, { dataUrl, sourceKind: 'invalid' }]) {
      expect((await send('POST', inboxPath + '/paste-image', input)).status).toBe(400);
    }
    expect((await send('PUT', sitePath, site, { origin: 'https://evil.test' })).status).toBe(403);
    expect((await send('GET', workspacePath, undefined, { host: 'evil.test' })).status).toBe(403);
    expect((await repo.readWorkspace()).inbox).toEqual([]);
    expect(await readdir(repo.assetsDir)).toEqual([]);
  });

  it('rejects traversal, encoded separators, content JSON and symlink escapes', async () => {
    const send = client(repo);
    await repo.saveSite(site);
    for (const slug of ['../site', '/tmp/x', 'a/b', '%2E%2E', 'abc..', 'x\\y']) {
      expect((await send('POST', boardsPath, { slug, title: 'No' })).status).toBe(400);
    }
    for (const path of ['../site.json', '..%2fsite.json', '%2e%2e/site.json', 'dir/a.png', 'dir%2fa.png',
      'dir%5ca.jpg', '/abs.png', 'a..png', '.env', 'active.svg']) {
      expect((await send('GET', '/content/assets/' + path)).status).toBe(400);
    }
    expect((await send('DELETE', boardsPath + '/../site')).status).toBe(400);
    expect((await send('GET', '/content/site.json')).status).toBe(404);
    expect((await send('GET', '/content/boards/board.json')).status).toBe(404);
    await symlink(join(repo.contentDir, 'site.json'), join(repo.assetsDir, 'trick.png'));
    expect((await send('GET', '/content/assets/trick.png')).status).toBe(404);
    expect(await fileJson('content', 'site.json')).toEqual(site);
    const elsewhere = join(root, 'elsewhere');
    const redirected = new ContentRepository(elsewhere);
    await mkdir(elsewhere);
    await symlink(repo.contentDir, redirected.contentDir);
    await expect(redirected.saveSite({ ...site, title: 'No' })).rejects.toThrow();
    expect(await fileJson('content', 'site.json')).toEqual(site);
  });
});

describe('failure during cleanup', () => {
  it('preserves the failed atomic rename when temporary file removal also fails', async () => {
    const error = new Error('rename failed');
    vi.mocked(rename).mockRejectedValueOnce(error);
    vi.mocked(unlink).mockRejectedValueOnce(new Error('temp removal failed'));
    await expect(repo.saveSite(site)).rejects.toBe(error);
  });

  it('preserves the old board removal error when undoing a slug change fails', async () => {
    const board = await repo.createBoard({ slug: 'old', title: 'Board' });
    const error = new Error('old board removal failed');
    vi.mocked(unlink).mockRejectedValueOnce(error).mockRejectedValueOnce(new Error('new board removal failed'));
    await expect(repo.saveBoard(board.id, { ...board, slug: 'new' })).rejects.toBe(error);
  });

  it('preserves the inbox write error when rolling back a promotion also fails', async () => {
    const board = await repo.createBoard({ slug: 'draft', title: 'Draft' });
    const item = await readItem(await client(repo)('POST', inboxPath + '/paste-image', { dataUrl }));
    const error = new Error('inbox write failed');
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(rename).mockImplementationOnce(fs.rename)
      .mockRejectedValueOnce(error).mockRejectedValueOnce(new Error('rollback failed'));
    await expect(repo.promote(item.id, board.id, 0, 0)).rejects.toBe(error);
  });
});

async function buildStatic() {
  // Use a virtual JS entry so the test exercises Vite's real hooks without needing an app.
  await build({
    root, configFile: false, publicDir: false, logLevel: 'silent',
    plugins: [
      localStoryboardPlugin(),
      {
        name: 'test-entry',
        resolveId(id) { if (id === 'entry') return '\0entry'; },
        load(id) { if (id === '\0entry') return 'console.info("loaded")'; },
      },
    ],
    build: { emptyOutDir: false, rollupOptions: { input: 'entry' } },
  });
}

describe('real Vite production output', () => {
  it('ships only published JSON and bytes, even after unpublishing on a subsequent build', async () => {
    const send = client(repo);
    await repo.saveSite({ ...site, localNotes: 'PRIVATE_SITE' });
    const live = await repo.createBoard({ slug: 'live', title: 'Live', published: true, draft: 'PRIVATE_FIELD' });
    const hidden = await repo.createBoard({ slug: 'hidden', title: 'PRIVATE_BOARD' });
    async function paste(caption: string, type: string, data: string) {
      const item = await readItem(await send('POST', inboxPath + '/paste-image', {
        dataUrl: 'data:image/' + type + ';base64,' + data, caption,
      }));
      if (!item.thumbnailAsset) throw new Error('Expected a thumbnail');
      return { id: item.id, file: basename(item.thumbnailAsset) };
    }
    const published = await paste('Visible', 'png', png);
    const draft = await paste('PRIVATE_DRAFT', 'gif', gif);
    const untouched = await paste('PRIVATE_INBOX', 'webp', webp);
    const { board } = await repo.promote(published.id, live.id, 1, 2);
    await repo.promote(draft.id, hidden.id, 3, 4);
    await writeFile(join(repo.assetsDir, 'orphan.png'), 'PRIVATE_ORPHAN');
    const dist = join(root, 'dist');
    const assets = join(dist, 'content', 'assets');
    await mkdir(assets, { recursive: true });
    await writeFile(join(assets, draft.file), 'PRIVATE_STALE');
    await buildStatic();

    const snapshot = await fileJson('dist', 'public-data.json');
    expect(snapshot).toMatchObject({ mode: 'public', site, inbox: [], boards: [{ id: 'live', published: true, items: board.items }] });
    expect(await readdir(join(dist, 'content'))).toEqual(['assets']);
    expect(await readdir(assets)).toEqual([published.file]);
    expect(await readFile(join(assets, published.file))).toEqual(Buffer.from(png, 'base64'));
    for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
      expect(entry.isSymbolicLink()).toBe(false);
      if (!entry.isFile()) continue;
      const contents = await readFile(join(entry.parentPath, entry.name));
      expect(entry.name).not.toMatch(/hidden|inbox|orphan|site\.json/);
      expect(contents.toString()).not.toMatch(/PRIVATE_|"hidden"|__local\//);
      for (const secret of [untouched, draft]) {
        expect(contents.toString()).not.toContain(secret.id);
        expect(contents.toString()).not.toContain(secret.file);
      }
      expect(contents.includes(Buffer.from(gif, 'base64'))).toBe(false);
      expect(contents.includes(Buffer.from(webp, 'base64'))).toBe(false);
    }
    await repo.saveBoard(live.id, { ...board, published: false });
    await buildStatic();
    expect(await fileJson('dist', 'public-data.json')).toEqual({ mode: 'public', site, boards: [], inbox: [] });
    expect(await readdir(assets)).toEqual([]);
    expect((await repo.readWorkspace()).inbox.map(item => item.id)).toEqual([untouched.id]);
    expect(await readdir(repo.assetsDir)).toHaveLength(4);
  });

  it('never reads the inbox for a build and fails closed on symlinked assets', async () => {
    const board = await repo.createBoard({ slug: 'first', title: 'Empty', published: true });
    await writeFile(join(repo.contentDir, 'inbox.json'), 'broken private file');
    await buildStatic();
    expect(await fileJson('dist', 'public-data.json')).toMatchObject({ boards: [board], inbox: [] });
    await symlink(join(repo.contentDir, 'inbox.json'), join(repo.assetsDir, 'sneaky.png'));
    await repo.saveBoard(board.id, { ...board, items: [{
      id: 'item', sourceKind: 'other', title: 'No', tags: [], createdAt: board.updatedAt, verdict: 'none',
      width: 10, x: 1, y: 1, thumbnailAsset: '/content/assets/sneaky.png',
    }] });
    await expect(buildStatic()).rejects.toThrow();
    expect(await readdir(join(root, 'dist', 'content', 'assets'))).toEqual([]);
  });
});

const script = new URL('../scripts/seed-real-x.mjs', import.meta.url);
async function seed(options: FetchOptions) {
  const module: { seedRealX(rootDir: string, options: FetchOptions): Promise<void> } = await import(script.href);
  return module.seedRealX(root, options);
}

describe('seed script', () => {
  it('requests the five specified posts, lays out a valid board, publishes and preserves edits across CLI reruns', async () => {
    const calls: string[] = [];
    await seed({
      async fetchImpl(url) {
        if (url === 'https://cdn.test/avatar') return image(png, 'image/png');
        if (url === 'https://cdn.test/cover') return image(webp, 'image/webp');
        if (url === 'https://cdn.test/photo') return image(gif, 'image/gif');
        calls.push(url);
        const [, handle, id] = /^https:\/\/api\.fxtwitter\.com\/(\w+)\/status\/(\d+)$/.exec(url) ?? [];
        const article = id === '2073100352921215386'
          ? { title: 'Guide', preview_text: 'Unknowns', cover_media: { media_info: { original_img_url: 'https://cdn.test/cover' } } }
          : undefined;
        return Response.json({ tweet: {
          id, text: 'Fetched ' + id, article, author: { screen_name: handle, avatar_url: 'https://cdn.test/avatar' },
          media: handle === 'poteto' ? { photos: [{ url: 'https://cdn.test/photo' }] } : undefined,
        } });
      },
    });
    expect(calls).toEqual([
      'trq212/status/2073100352921215386', 'trq212/status/2132202069406994826',
      'poteto/status/2132243920314872156', 'trq212/status/2132248324430610777', 'trq212/status/2132229260370989078',
    ].map(path => 'https://api.fxtwitter.com/' + path));
    const { boards, inbox } = await repo.readWorkspace();
    expect(inbox).toHaveLength(1);
    expect(boards.map(board => board.slug)).toEqual(['agent-spec-debate', 'visual-taste-draft']);
    const [debate, draft] = boards;
    expect(debate.published).toBe(true);
    expect(debate.items.map(item => item.xData?.text)).toEqual(calls.map(url => 'Fetched ' + url.split('/').at(-1)));
    expect(validateBoardDocument(debate)).toBe(true);
    expect(debate.items).toMatchObject([
      { id: 'guide', x: 240, y: 60 },
      { id: 'spec', x: 40, y: 680 },
      { id: 'feedback', x: 500, y: 680, verdict: 'keep', xData: { handle: 'poteto' } },
      { id: 'reply', x: 960, y: 680 },
      { id: 'threads', x: 200, y: 1180 },
    ]);
    expect(debate.aiNotes).toMatchObject([
      { id: 'guide-read', sourceItemId: 'guide', x: 720, y: 80, width: 380,
        commentary: expect.stringContaining('\n\nQuestions:\n1. Which 3 unknowns') },
      { id: 'spec-analysis', x: 680, y: 1180, width: 400, commentary: expect.stringMatching(/\S/) },
    ]);
    expect(debate.judgmentNotes).toMatchObject([
      { id: 'pink-poteto', sourceItemId: 'feedback', x: 690, y: 855, width: 270,
        text: expect.stringContaining("I love Lauren's angle here") },
      { id: 'my-next-test', sourceItemId: 'threads', x: 960, y: 1365, width: 300,
        text: expect.stringContaining('ship one runnable slice immediately') },
    ]);
    expect(debate.connections.map(({ fromId, toId }) => [fromId, toId])).toEqual([
      ['guide', 'spec'], ['guide', 'feedback'], ['spec', 'feedback'],
      ['feedback', 'reply'], ['spec', 'threads'], ['threads', 'spec-analysis'],
    ]);
    expect(debate.connections.every(edge => edge.style === 'curved')).toBe(true);
    const [, spec, feedback, reply] = debate.items;
    const [pink] = debate.judgmentNotes;
    expect(pink.x).toBeGreaterThanOrEqual(spec.x + spec.width);
    expect(pink.x).toBeLessThan(feedback.x + feedback.width);
    expect(pink.x + pink.width).toBeGreaterThan(feedback.x + feedback.width);
    expect(pink.x + pink.width).toBeLessThanOrEqual(reply.x);
    expect(debate.strokes).toMatchObject([{ id: 'feedback-loop', color: '#b8255f', width: 2.6 }]);
    const points = debate.strokes?.[0].points ?? [];
    expect(points.at(-1)).toEqual(points[0]);
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([516, 870]);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([786, 842]);
    expect(draft.published).toBe(false);
    expect(draft.items[0].thumbnailAsset).toBeTruthy();
    await buildStatic();
    expect(await fileJson('dist', 'public-data.json')).toMatchObject({ boards: [debate], inbox: [] });
    expect(await readdir(join(root, 'dist', 'content', 'assets'))).toHaveLength(3);
    expect(await readdir(repo.assetsDir)).toHaveLength(4);

    await repo.saveSite(site);
    await repo.saveBoard(debate.id, { ...debate, title: 'My edits' });
    await repo.deleteInboxItem(inbox[0].id);
    const edited = await repo.readWorkspace();
    await promisify(execFile)(process.execPath, [fileURLToPath(script)], { cwd: root });
    expect(await repo.readWorkspace()).toEqual(edited);
    expect(await readdir(repo.assetsDir)).toHaveLength(4);
  });

  it('does not publish fake evidence or overwrite existing content after an upstream failure', async () => {
    await repo.saveSite(site);
    await expect(seed({ fetchImpl: async () => new Response(null, { status: 503 }) })).rejects.toThrow(/x\.com/);
    expect(await repo.readWorkspace()).toEqual({ mode: 'local', site, boards: [], inbox: [] });
  });
});
