import { it, vi } from 'vitest';
import type { EdgeNodeBox } from '../src/core/edgeRouting';
import { createBoard } from '../src/core/store';
import { serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import type { BoardDocument, InboxItem, SiteConfig } from '../src/core/types';
import { createObsidianVaultAdapter, DEFAULT_OBSIDIAN_SETTINGS, type ObsidianVaultHost } from '../src/obsidian/vaultAdapter';

export class Random {
  constructor(private state: number) {}
  int(limit: number) {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return Math.floor(this.state * limit / 0x100000000);
  }
  pick<T>(values: readonly T[]): T { return values[this.int(values.length)]; }
  shuffle<T>(values: readonly T[]): T[] {
    const out = [...values];
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.int(i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
  pos() { return (this.int(18001) - 9000) / 10; }
  word() { return this.pick(['cut', 'outline', '分鏡', 'paper', '🖍️', 'frame']) + this.int(1000); }
}

// Each case starts from its own seed. A failure gives a replayable seed even in isolation.
export function property(name: string, seed: number, check: (r: Random, i: number) => void | Promise<void>) {
  it(name, async () => {
    const seeds = new Random(seed);
    for (let i = 0; i < 128; i++) {
      const caseSeed = seeds.int(0x100000000);
      try { await check(new Random(caseSeed), i); }
      catch (cause) { throw new Error(`${name}, case ${i}, seed ${caseSeed}`, { cause }); }
    }
  });
}

export const site: SiteConfig = { title: 'Desk', subtitle: '', author: '', handle: '', bio: '' };
export function boardWithIds(...ids: string[]): BoardDocument {
  const board = createBoard({ slug: 'desk', title: 'Desk', updatedAt: '2026-12-01', published: true });
  board.items = ids.map((id, i) => ({ id, x: i * 120, y: 0, width: 100, title: id, sourceKind: 'other',
    createdAt: board.updatedAt, verdict: 'none', tags: [] }));
  return board;
}

export function generatedBoard(r: Random, prefix = 'paper'): BoardDocument {
  const n = 4 + r.int(9);
  const board = boardWithIds(...r.shuffle(Array.from({ length: n }, (_, i) => ['constructor', '__proto__', '0'][i] ?? 'n' + i)));
  board.id = board.slug = prefix + '-' + r.int(1000000);
  board.title = r.word();
  const file = (i: number) => `image-${i % 3}.png`;
  const kinds = ['screenshot', 'x', 'github', 'pinterest', 'other'] as const;
  board.items.forEach((item, i) => {
    Object.assign(item, { x: r.pos(), y: r.pos(), width: 80 + r.int(420), title: r.word(),
      tags: [r.word(), r.word()], notes: r.word(), verdict: r.pick(['reject', 'none', 'keep']), rating: r.int(6) });
    item.sourceKind = r.pick(kinds);
    const asset = file(i);
    if (item.sourceKind === 'screenshot') item.screenshotData = { imageAsset: asset, caption: r.word() };
    if (item.sourceKind === 'pinterest') item.pinterestData = { imageAsset: asset, description: r.word() };
    if (item.sourceKind === 'github') item.githubData = { owner: 'o', repo: 'r', stars: r.int(200), description: r.word(), ogAsset: asset };
    if (item.sourceKind === 'x') item.xData = { tweetId: String(i), authorName: r.word(), handle: 'paper', text: r.word(),
      createdAt: board.updatedAt, metrics: { likes: i, reposts: i, replies: i, views: i }, mediaAssets: [asset, file(i + 1)],
      avatarAsset: file(i + 2), article: { title: r.word(), previewText: r.word(), coverAsset: asset } };
    item.thumbnailAsset = asset;
    if (i % 2) board.judgmentNotes.push({ id: `j-${i}`, x: r.pos(), y: r.pos(), width: 260, sourceItemId: item.id, text: r.word() });
    else board.aiNotes.push({ id: `a-${i}`, x: r.pos(), y: r.pos(), width: 300, sourceItemId: item.id, commentary: r.word(),
      breakdown: { sourceKind: 'other', keyTakeaway: r.word(), tradeoff: r.word(), whenToUse: r.word() } });
    if (i) board.connections.push({ id: `e-${i}`, fromId: board.items[r.int(i)].id, toId: item.id, label: r.word(),
      ...(r.int(2) ? { bend: [r.pos(), r.pos()] } : {}) });
  });
  board.strokes = Array.from({ length: 1 + r.int(5) }, (_, i) => ({ id: `ink-${i}`, kind: r.pick(['arrow','freehand','rect','ellipse']),
    points: [[r.pos(), r.pos()], [r.pos(), r.pos()]], seed: 1 + r.int(2147483646), label: r.word() }));
  return board;
}

export function boardBoxes(board: BoardDocument, r: Random): Record<string, EdgeNodeBox> {
  const boxes: Record<string, EdgeNodeBox> = Object.create(null);
  for (const [kind, rows] of [['item', board.items], ['ai', board.aiNotes], ['judgment', board.judgmentNotes]] as const) {
    for (const row of rows) boxes[row.id] = { ...row, kind, height: 30 + r.int(300) };
  }
  return boxes;
}

export function memoryVault(path: string, board: BoardDocument, inbox: InboxItem[] = []) {
  const files = new Map([[path, serializeBoardToMarkdown(board)]]);
  let settings = structuredClone({ ...DEFAULT_OBSIDIAN_SETTINGS, inbox });
  function read(path: string) {
    const raw = files.get(path);
    if (raw === undefined) throw Error(`Missing file ${path}`);
    return raw;
  }
  function create(path: string, raw: string) {
    if (files.has(path)) throw Error(`Occupied path ${path}`);
    files.set(path, raw);
    return { path };
  }
  const listeners = new Set<(oldPath: string, newPath: string) => void>();
  const host: ObsidianVaultHost = {
    getMarkdownFiles: () => Array.from(files.keys(), path => ({ path })),
    getFileByPath: path => files.has(path) ? { path } : null,
    readFile: async file => read(file.path), createFile: async (path, raw) => create(path, raw),
    processFile: async (file, update) => { const raw = update(read(file.path)); files.set(file.path, raw); return raw; },
    trashFile: async file => { files.delete(file.path); },
    renameFile: async (file, path) => {
      const next = create(path, read(file.path)); files.delete(file.path);
      for (const listener of listeners) listener(file.path, path);
      return next;
    },
    subscribeVaultRename: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    exists: async path => files.has(path), ensureFolder: async () => {},
    getSettings: () => settings, saveSettings: async next => { settings = next; },
    getResourcePath: path => path, requestUrl: vi.fn(), createBinary: vi.fn(),
  };
  return { files, host, pane: () => createObsidianVaultAdapter(host) };
}
