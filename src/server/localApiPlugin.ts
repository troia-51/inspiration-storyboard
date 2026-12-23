import { constants } from 'node:fs';
import { open, readdir, realpath, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, resolve, sep } from 'node:path';
import type { Plugin, UserConfig } from 'vite';
import type { ViteUserConfig } from 'vitest/config';
import type { BoardDocument, InboxItem, SiteConfig, WorkspaceState } from '../core/types.ts';
import {
  isBoardOrder, isHttpUrl, isInboxItem, isRecord, isSiteConfig, isSourceKind, isValidBoardSlug, isValidId,
  normalizeAssetPath, normalizeSiteTitle, validateBoardDocument,
} from '../core/types.ts';
import { orderBoards } from '../core/boardOrder.ts';
import { demoteBoardItemToInbox, promoteInboxItemToBoard } from '../core/store.ts';
import { buildPublicSnapshot } from '../core/publishFilter.ts';
import {
  atomicWriteFile, ensureDirectory, fetchUrlToInboxItem, MAX_IMAGE_BYTES, saveBase64ImageAsset,
} from './fetchers.ts';
import type { FetchOptions } from './fetchers.ts';

// Vitest 2's defineConfig is an identity function typed against its nested Vite 5.
// The project uses Vite 6 plugins. Keep Vite 6's config and Vitest's test options checked.
type StoryboardConfig = UserConfig & Pick<ViteUserConfig, 'test'>;
declare module 'vitest/config' {
  function defineConfig(config: StoryboardConfig): StoryboardConfig;
}

class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const defaultSite: SiteConfig = { title: 'Storyboard', subtitle: '', author: '', handle: '', bio: '' };

function missing(error: unknown) {
  return isRecord(error) && error.code === 'ENOENT';
}

async function readRegularFile(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new ApiError(404, 'File not found');
    return await file.readFile();
  } finally {
    await file.close();
  }
}

async function readJson(path: string, fallback?: unknown): Promise<unknown> {
  try {
    return JSON.parse((await readRegularFile(path)).toString('utf8'));
  } catch (error) {
    if (fallback !== undefined && missing(error)) return fallback;
    throw error;
  }
}

function writeJson(path: string, data: unknown) {
  return atomicWriteFile(path, JSON.stringify(data, null, 2) + '\n');
}

function checkFilename(name: string) {
  if (normalizeAssetPath(name) !== '/content/assets/' + name) throw new ApiError(400, 'Invalid asset filename');
}

function findBoard(boards: BoardDocument[], id: string) {
  const board = boards.find(entry => entry.id === id);
  if (!board) throw new ApiError(404, 'Board not found');
  return board;
}

export class ContentRepository {
  readonly contentDir: string;
  readonly assetsDir: string;
  private readonly boardsDir: string;
  private readonly sitePath: string;
  private readonly inboxPath: string;
  private pending = Promise.resolve();

  constructor(rootDir: string) {
    this.contentDir = resolve(rootDir, 'content');
    this.assetsDir = join(this.contentDir, 'assets');
    this.boardsDir = join(this.contentDir, 'boards');
    this.sitePath = join(this.contentDir, 'site.json');
    this.inboxPath = join(this.contentDir, 'inbox.json');
  }

  async initialize() {
    await ensureDirectory(this.contentDir);
    await ensureDirectory(this.boardsDir);
    await ensureDirectory(this.assetsDir);
  }

  // Serialize read/modify/write operations, including reads during a two-file promotion.
  // Network captures happen outside this queue.
  private run<T>(operation: () => Promise<T>) {
    const result = this.pending.then(() => this.initialize()).then(operation);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }

  private boardPath(slug: string) {
    if (!isValidBoardSlug(slug)) throw new ApiError(400, 'Invalid board slug');
    return join(this.boardsDir, slug + '.json');
  }

  private async readBoards() {
    const files = (await readdir(this.boardsDir)).filter(name => name.endsWith('.json')).sort();
    const boards: BoardDocument[] = [];
    const ids = new Set<string>();
    for (const file of files) {
      const slug = file.slice(0, -5);
      if (!isValidBoardSlug(slug)) throw new Error('Invalid board filename: ' + file);
      const board = await readJson(this.boardPath(slug));
      if (!validateBoardDocument(board) || board.slug !== slug || ids.has(board.id)) {
        throw new Error('Invalid or duplicate board in ' + file);
      }
      boards.push(board);
      ids.add(board.id);
    }
    return boards;
  }

  private async readSite() {
    const site = await readJson(this.sitePath, { ...defaultSite });
    if (!isSiteConfig(site)) throw new Error('Invalid site.json');
    return site;
  }

  private async readInbox(): Promise<InboxItem[]> {
    const data = await readJson(this.inboxPath, { items: [] });
    if (!isRecord(data) || !Array.isArray(data.items) || !data.items.every(isInboxItem) ||
      new Set(data.items.map(item => item.id)).size !== data.items.length) throw new Error('Invalid inbox.json');
    return data.items;
  }

  readWorkspace(): Promise<WorkspaceState> {
    return this.run(async () => {
      const site = await this.readSite();
      const boards = await this.readBoards();
      return { mode: 'local', site, boards: orderBoards(boards, site.boardOrder), inbox: await this.readInbox() };
    });
  }

  publicSnapshot() {
    return this.run(async () => buildPublicSnapshot(await this.readSite(), await this.readBoards()));
  }

  saveSite(input: unknown): Promise<SiteConfig> {
    return this.run(async () => {
      if (!isRecord(input)) throw new ApiError(400, 'Invalid site configuration');
      const keys = Object.keys(input);
      const isPatch = keys.length > 0 && keys.every(key => key === 'title' || key === 'boardOrder');
      if (isPatch) {
        if (Object.hasOwn(input, 'boardOrder') && !isBoardOrder(input.boardOrder)) {
          throw new ApiError(400, 'Invalid board order');
        }
      } else if (!isSiteConfig(input)) {
        throw new ApiError(400, 'Invalid site configuration');
      }
      const title = Object.hasOwn(input, 'title') ? normalizeSiteTitle(input.title) : undefined;
      if (title === null) throw new ApiError(400, 'Invalid site title');

      const current = await this.readSite();
      const saved = { ...current, ...input };
      if (title !== undefined) saved.title = title;
      if (!isSiteConfig(saved)) throw new ApiError(400, 'Invalid site configuration');
      await writeJson(this.sitePath, saved);
      return saved;
    });
  }

  createBoard(input: unknown) {
    return this.run(async () => {
      if (!isRecord(input)) throw new ApiError(400, 'Expected a board');
      const board = {
        id: input.slug, description: '', published: false, items: [], aiNotes: [], judgmentNotes: [], connections: [],
        ...input, updatedAt: new Date().toISOString(),
      };
      if (!validateBoardDocument(board) || !board.title.trim()) throw new ApiError(400, 'Invalid board');
      if ((await this.readBoards()).some(b => b.id === board.id || b.slug === board.slug)) {
        throw new ApiError(409, 'Board ID or slug already exists');
      }
      await writeJson(this.boardPath(board.slug), board);
      return board;
    });
  }

  saveBoard(id: string, input: unknown) {
    return this.run(async () => {
      if (!validateBoardDocument(input) || !input.title.trim() || input.id !== id) {
        throw new ApiError(400, 'Invalid board or ID mismatch');
      }
      const boards = await this.readBoards();
      const current = findBoard(boards, id);
      if (boards.some(board => board.id !== id && board.slug === input.slug)) {
        throw new ApiError(409, 'Board slug already exists');
      }
      const board = { ...input, updatedAt: new Date().toISOString() };
      await writeJson(this.boardPath(board.slug), board);
      if (current.slug !== board.slug) {
        try {
          await unlink(this.boardPath(current.slug));
        } catch (error) {
          await unlink(this.boardPath(board.slug)).catch(() => undefined);
          throw error;
        }
      }
      return board;
    });
  }

  deleteBoard(id: string) {
    return this.run(async () => {
      const board = findBoard(await this.readBoards(), id);
      await unlink(this.boardPath(board.slug));
    });
  }

  addInboxItem(item: InboxItem) {
    return this.run(async () => {
      if (!isInboxItem(item)) throw new ApiError(400, 'Invalid inbox item');
      const items = await this.readInbox();
      if (items.some(entry => entry.id === item.id)) throw new ApiError(409, 'Duplicate inbox item');
      await writeJson(this.inboxPath, { items: [item, ...items] });
      return item;
    });
  }

  deleteInboxItem(id: string) {
    return this.run(async () => {
      const inbox = await this.readInbox();
      const items = inbox.filter(item => item.id !== id);
      if (items.length === inbox.length) throw new ApiError(404, 'Inbox item not found');
      await writeJson(this.inboxPath, { items });
    });
  }

  promote(id: string, boardId: string, x: number, y: number) {
    return this.run(async () => {
      const current = findBoard(await this.readBoards(), boardId);
      const inbox = await this.readInbox();
      if (!inbox.some(item => item.id === id)) throw new ApiError(404, 'Inbox item not found');
      const result = promoteInboxItemToBoard(inbox, current, id, { x, y });
      if (result.board === current) throw new ApiError(409, 'Cannot promote this item');
      const board = { ...result.board, updatedAt: new Date().toISOString() };
      const path = this.boardPath(board.slug);
      await writeJson(path, board);
      try {
        await writeJson(this.inboxPath, { items: result.inbox });
      } catch (error) {
        await writeJson(path, current).catch(() => undefined);
        throw error;
      }
      return { board, inbox: result.inbox };
    });
  }

  demote(boardId: string, itemId: string) {
    return this.run(async () => {
      const current = findBoard(await this.readBoards(), boardId);
      const inbox = await this.readInbox();
      if (!current.items.some(item => item.id === itemId)) throw new ApiError(404, 'Board item not found');
      const result = demoteBoardItemToInbox(inbox, current, itemId);
      if (!result.returnedItem) throw new ApiError(409, 'Cannot return this item');
      const board = { ...result.board, updatedAt: new Date().toISOString() };
      const path = this.boardPath(board.slug);
      await writeJson(path, board);
      try {
        await writeJson(this.inboxPath, { items: result.inbox });
      } catch (error) {
        await writeJson(path, current).catch(() => undefined);
        throw error;
      }
      return { board, inbox: result.inbox };
    });
  }

  async readAsset(filename: string) {
    checkFilename(filename);
    await this.initialize();
    try {
      return await readRegularFile(join(this.assetsDir, filename));
    } catch (error) {
      if (missing(error) || (isRecord(error) && error.code === 'ELOOP')) throw new ApiError(404, 'Asset not found');
      throw error;
    }
  }
}

async function jsonBody(req: IncomingMessage) {
  const max = 4 * Math.ceil(MAX_IMAGE_BYTES / 3) + 64 * 1024;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new ApiError(413, 'Request body too large');
    chunks.push(chunk);
  }
  try {
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (isRecord(data)) return data;
  } catch {
    // Treat empty, malformed, and non-object JSON alike.
  }
  throw new ApiError(400, 'Expected a JSON object');
}

function send(res: ServerResponse, status: number, value?: unknown) {
  res.statusCode = status;
  if (value !== undefined) res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(value));
}

function checkOrigin(req: IncomingMessage) {
  const { origin, host } = req.headers;
  const address = req.socket.remoteAddress;
  const protocol = 'encrypted' in req.socket && req.socket.encrypted ? 'https' : 'http';
  if ((address && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address)) ||
    (host && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) ||
    (origin !== undefined && (!host || origin !== protocol + '://' + host)) ||
    req.headers['sec-fetch-site'] === 'cross-site') throw new ApiError(403, 'Local access only');
}

async function pasteImage(repo: ContentRepository, data: Record<string, unknown>) {
  const { dataUrl, caption, sourceKind = 'screenshot' } = data;
  const url = typeof data.url === 'string' ? data.url.trim() : data.url;
  if (typeof dataUrl !== 'string' || (caption !== undefined && typeof caption !== 'string') ||
    (url !== undefined && url !== '' && !isHttpUrl(url)) || !isSourceKind(sourceKind)) {
    throw new ApiError(400, 'Invalid screenshot');
  }
  await repo.initialize();
  let imageAsset: string;
  try {
    imageAsset = await saveBase64ImageAsset(dataUrl, repo.assetsDir);
  } catch (error) {
    if (error instanceof TypeError) throw new ApiError(400, 'Invalid screenshot image');
    throw error;
  }
  return repo.addInboxItem({
    id: randomUUID(), sourceKind, title: caption?.trim() || 'Screenshot', url: url || undefined,
    tags: [], createdAt: new Date().toISOString(), thumbnailAsset: imageAsset,
    screenshotData: { imageAsset, caption },
  });
}

// Normalize only for deciding ownership. Route and validate the original path below.
function isLocalPath(path: string) {
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // Recognize an encoded ASCII prefix even if a later escape is malformed.
    decoded = path.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }
  const normalized = decoded.replace(/^\/+/, '/').toLowerCase();
  return normalized.startsWith('/__local') || normalized.startsWith('/content');
}

export function createLocalApiHandler(repo: ContentRepository, options: FetchOptions = {}) {
  return async (req: IncomingMessage, res: ServerResponse, next?: () => void) => {
    // Inspect the raw path. URL parsing would silently collapse dot segments.
    const path = (req.url ?? '').split('?')[0];
    if (!isLocalPath(path)) {
      if (next) return next();
      return send(res, 404, { error: 'Not found' });
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    try {
      checkOrigin(req);
      if (path.includes('..') || /[%\\]/.test(path)) throw new ApiError(400, 'Invalid path');
      const method = req.method;
      if (method === 'GET' && path.startsWith('/content/assets/')) {
        const name = path.slice('/content/assets/'.length);
        const bytes = await repo.readAsset(name);
        const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
        res.setHeader('Content-Type', 'image/' + (ext === 'jpg' ? 'jpeg' : ext));
        res.end(bytes);
        return;
      }
      if (method === 'GET' && path === '/__local/workspace') {
        return send(res, 200, await repo.readWorkspace());
      }
      if (method === 'PUT' && path === '/__local/site') {
        const mediaType = req.headers['content-type'] ?? '';
        if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:"[\w.-]+"|[\w.-]+))?$/i.test(mediaType)) {
          throw new ApiError(415, 'Expected application/json');
        }
        const input = await jsonBody(req);
        // Only direct repository callers can supply additional local metadata.
        if (Object.keys(input).some(key => key !== 'boardOrder' && !Object.hasOwn(defaultSite, key))) {
          throw new ApiError(400, 'Unknown site field');
        }
        return send(res, 200, await repo.saveSite(input));
      }
      if (method === 'POST' && path === '/__local/boards') {
        return send(res, 201, await repo.createBoard(await jsonBody(req)));
      }
      const board = /^\/__local\/boards\/([\w-]+)$/.exec(path);
      if (board && method === 'PUT') {
        return send(res, 200, await repo.saveBoard(board[1], await jsonBody(req)));
      }
      if (board && method === 'DELETE') {
        await repo.deleteBoard(board[1]);
        return send(res, 204);
      }
      if (method === 'POST' && (path === '/__local/inbox/capture-url' || path === '/__local/refetch-url')) {
        const data = await jsonBody(req);
        const url = typeof data.url === 'string' ? data.url.trim() : data.url;
        if (!isHttpUrl(url)) throw new ApiError(400, 'Invalid HTTP URL');
        await repo.initialize();
        const item = await fetchUrlToInboxItem(url, repo.assetsDir, options);
        if (path === '/__local/refetch-url') return send(res, 200, item);
        return send(res, 201, await repo.addInboxItem(item));
      }
      if (method === 'POST' && path === '/__local/inbox/paste-image') {
        return send(res, 201, await pasteImage(repo, await jsonBody(req)));
      }
      const inbox = /^\/__local\/inbox\/([\w-]+)(\/promote)?$/.exec(path);
      if (inbox && !inbox[2] && method === 'DELETE') {
        await repo.deleteInboxItem(inbox[1]);
        return send(res, 204);
      }
      if (inbox?.[2] && method === 'POST') {
        const { boardId, x, y } = await jsonBody(req);
        if (!isValidId(boardId) || typeof x !== 'number' || typeof y !== 'number' ||
          !Number.isFinite(x) || !Number.isFinite(y)) throw new ApiError(400, 'Invalid board or position');
        return send(res, 200, await repo.promote(inbox[1], boardId, x, y));
      }
      const demote = /^\/__local\/boards\/([^/]+)\/demote$/.exec(path);
      if (demote && method === 'POST') {
        const { itemId } = await jsonBody(req);
        if (typeof itemId !== 'string' || !isValidId(itemId)) throw new ApiError(400, 'Invalid item');
        return send(res, 200, await repo.demote(demote[1], itemId));
      }
      return send(res, 404, { error: 'Not found' });
    } catch (error) {
      if (error instanceof ApiError) return send(res, error.status, { error: error.message });
      return send(res, 500, { error: 'Cannot read or write local content' });
    }
  };
}

async function publish(repo: ContentRepository, outDir: string) {
  const { snapshot, referencedAssets } = await repo.publicSnapshot();
  await ensureDirectory(outDir);
  const source = await realpath(repo.contentDir);
  const output = await realpath(outDir);
  if (output === source || output.startsWith(source + sep) || source.startsWith(output + sep)) {
    throw new Error('Build output must be separate from local content');
  }
  const content = join(output, 'content');
  const assets = join(content, 'assets');
  await ensureDirectory(content);
  await ensureDirectory(assets);
  if ((await readdir(content)).some(entry => entry !== 'assets')) {
    throw new Error('Unexpected files in the public content directory');
  }

  // Vite can retain old files in watch builds or when emptyOutDir is false.
  const keep = new Set(referencedAssets.map(path => path.slice('/content/assets/'.length)));
  for (const file of await readdir(assets)) {
    if (!keep.has(file)) await unlink(join(assets, file));
  }
  for (const file of keep) {
    await atomicWriteFile(join(assets, file), await repo.readAsset(file));
  }
  await writeJson(join(output, 'public-data.json'), snapshot);
}

export interface LocalStoryboardOptions extends FetchOptions {
  rootDir?: string;
  outDir?: string;
}

export function localStoryboardPlugin(options: LocalStoryboardOptions = {}): Plugin {
  let repo: ContentRepository;
  let output: string | undefined;
  return {
    name: 'local-storyboard',
    config(config) {
      const content = resolve(options.rootDir ?? config.root ?? process.cwd(), 'content').replaceAll('\\', '/');
      // Setting fs.deny replaces Vite's defaults. Vite merges any user-supplied rules.
      const deny = ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', 'content', content, content + '/**'];
      return { server: { fs: { deny } } };
    },
    configResolved(config) {
      const root = options.rootDir ?? config.root;
      repo = new ContentRepository(root);
      output = config.command === 'build' && config.build.write !== false
        ? resolve(root, options.outDir ?? config.build.outDir) : undefined;
    },
    configureServer(server) {
      server.middlewares.use(createLocalApiHandler(repo, options));
    },
    async closeBundle() {
      if (output) await publish(repo, output);
    },
  };
}
