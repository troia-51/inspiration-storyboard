import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveSiteRemote } from '../src/api/client';
import { orderBoards, reorderBoards } from '../src/core/boardOrder';
import { buildPublicSnapshot } from '../src/core/publishFilter';
import { isBoardOrder, isSiteConfig, type BoardDocument, type SiteConfig } from '../src/core/types';
import { ContentRepository } from '../src/server/localApiPlugin';

const site: SiteConfig = { title: 'Library', subtitle: 'References', author: 'A', handle: 'a', bio: 'Notes' };
const limit = Array.from({ length: 200 }, (_, i) => 'board-' + i);

describe('board order validation', () => {
  it('accepts absent site ordering, an explicit reset, and up to 200 unique slugs', () => {
    expect(isSiteConfig(site)).toBe(true);
    for (const boardOrder of [[], ['a', 'b-2', 'x'.repeat(96)], limit]) {
      expect(isBoardOrder(boardOrder)).toBe(true);
      expect(isSiteConfig({ ...site, boardOrder })).toBe(true);
    }
  });

  it('rejects malformed, duplicate and oversized orders even in a full site', () => {
    expect(isBoardOrder(undefined)).toBe(false);
    for (const boardOrder of [null, 'a', {}, ['a', 1], [''], ['A'], ['../a'], ['a--b'], ['x'.repeat(97)],
      ['a', 'b', 'a'], [...limit, 'one-too-many']]) {
      expect(isBoardOrder(boardOrder)).toBe(false);
      expect(isSiteConfig({ ...site, boardOrder })).toBe(false);
    }
  });
});

describe('board tab order', () => {
  const boards = Object.freeze(['d', 'a', 'c', 'b'].map(slug => ({ slug, id: 'id-' + slug })));
  const [d, a, c, b] = boards;

  it('honours the first occurrence of each known slug and preserves the order of unlisted boards', () => {
    const order = Object.freeze(['removed', 'b', 'a', 'b']);
    const ordered = orderBoards(boards, order);
    expect(ordered).toEqual([b, a, d, c]);
    expect(ordered[0]).toBe(b);
    expect(orderBoards(boards)).toEqual(boards);
    expect(orderBoards(boards, [])).toEqual(boards);
    expect(orderBoards([], order)).toEqual([]);
  });

  it('moves to the final index in either direction and clamps out-of-range drops', () => {
    expect(reorderBoards(boards, 'd', 2)).toEqual([a, c, d, b]);
    expect(reorderBoards(boards, 'b', 1)).toEqual([d, b, a, c]);
    expect(reorderBoards(boards, 'c', -8)).toEqual([c, d, a, b]);
    expect(reorderBoards(boards, 'a', 99)).toEqual([d, c, b, a]);
    expect(boards).toEqual([d, a, c, b]);
  });

  it('keeps the original reference for missing slugs and no-op moves after clamping', () => {
    expect(reorderBoards(boards, 'missing', 1)).toBe(boards);
    expect(reorderBoards(boards, 'a', 1)).toBe(boards);
    expect(reorderBoards(boards, 'd', -1)).toBe(boards);
    expect(reorderBoards(boards, 'b', 100)).toBe(boards);
  });
});

function board(slug: string, published = true): BoardDocument {
  return {
    id: 'id-' + slug, slug, title: slug, description: '', updatedAt: '2026-01-01', published,
    items: [], aiNotes: [], judgmentNotes: [], connections: [],
  };
}

describe('public board order', () => {
  const boards = [board('z'), board('private-draft', false), board('a'), board('b'), board('c')];

  it('opens the first ranked public board and never serializes draft or stale slugs', () => {
    const boardOrder = ['private-draft', 'deleted-board', 'c', 'a'];
    const { snapshot } = buildPublicSnapshot({ ...site, boardOrder }, boards);
    expect(snapshot.boards.map(b => b.slug)).toEqual(['c', 'a', 'z', 'b']);
    expect(snapshot.site.boardOrder).toEqual(['c', 'a']);
    expect(JSON.stringify(snapshot)).not.toMatch(/private-draft|deleted-board/);
    expect(boardOrder).toEqual(['private-draft', 'deleted-board', 'c', 'a']);
  });

  it('omits an unset order and keeps an explicitly empty public order', () => {
    const { snapshot } = buildPublicSnapshot(site, boards);
    expect(snapshot.site).not.toHaveProperty('boardOrder');
    expect(snapshot.boards.map(b => b.slug)).toEqual(['z', 'a', 'b', 'c']);
    for (const boardOrder of [[], ['private-draft']]) {
      expect(buildPublicSnapshot({ ...site, boardOrder }, boards).snapshot.site.boardOrder).toEqual([]);
    }
  });
});

describe('persisted board order', () => {
  let root: string;
  let repo: ContentRepository;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'storyboard-order-'));
    repo = new ContentRepository(root);
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it('persists an order-only patch, preserves local fields and restores tabs after reopening', async () => {
    const original = { ...site, localNotes: 'Private' };
    await repo.saveSite(original);
    for (const slug of ['b', 'draft', 'a', 'c']) await repo.createBoard(board(slug, slug !== 'draft'));
    const boardOrder = ['draft', 'missing', 'c'];
    const saved = await repo.saveSite({ boardOrder });
    expect(saved).toEqual({ ...original, boardOrder });
    expect(JSON.parse(await readFile(join(repo.contentDir, 'site.json'), 'utf8'))).toEqual(saved);
    const reopened = new ContentRepository(root);
    const workspace = await reopened.readWorkspace();
    expect(workspace.site).toEqual(saved);
    expect(workspace.boards.map(b => b.slug)).toEqual(['draft', 'c', 'a', 'b']);
    const { snapshot } = await reopened.publicSnapshot();
    expect(snapshot.boards.map(b => b.slug)).toEqual(['c', 'a', 'b']);
    expect(snapshot.site).toEqual({ ...site, boardOrder: ['c'] });
  });

  it('merges full, title-only and combined updates, including clearing the order', async () => {
    expect(await repo.saveSite({ ...site, boardOrder: undefined })).toEqual(site);
    const original = { ...site, boardOrder: ['b', 'a'] };
    expect(await repo.saveSite(original)).toEqual(original);
    expect(await repo.saveSite(site)).toEqual(original);
    expect(await repo.saveSite({ title: ' Revised ' })).toEqual({ ...original, title: 'Revised' });
    const cleared = { ...site, title: 'Reset', boardOrder: [] };
    expect(await repo.saveSite({ title: ' Reset ', boardOrder: [] })).toEqual(cleared);
    expect((await repo.readWorkspace()).site).toEqual(cleared);
  });

  it('rejects invalid updates with 400 without partially changing either field', async () => {
    const saved = await repo.saveSite({ title: 'Initial', boardOrder: ['a'] });
    for (const input of [null, {}, { boardOrder: undefined }, { boardOrder: null }, { boardOrder: ['bad/slug'] },
      { boardOrder: ['a', 'a'] }, { boardOrder: [...limit, 'extra'] }, { boardOrder: [], author: 'Partial' },
      { boardOrder: [], title: 'New', unknown: true }, { title: ' ', boardOrder: [] },
      { title: 'New', boardOrder: 'a' }, { ...site, boardOrder: ['duplicate', 'duplicate'] }]) {
      await expect(repo.saveSite(input)).rejects.toMatchObject({ status: 400 });
    }
    expect((await repo.readWorkspace()).site).toEqual(saved);
  });
});

it('sends only the supplied editable fields to the local site endpoint', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(site));
  try {
    const boardOrder = ['b', 'a'];
    await saveSiteRemote({ boardOrder });
    await saveSiteRemote({ ...site, boardOrder });
    await saveSiteRemote({ title: site.title });
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.method, JSON.parse(String(init?.body))])).toEqual([
      ['/__local/site', 'PUT', { boardOrder }],
      ['/__local/site', 'PUT', { title: site.title, boardOrder }],
      ['/__local/site', 'PUT', { title: site.title }],
    ]);
  } finally {
    fetch.mockRestore();
  }
});
