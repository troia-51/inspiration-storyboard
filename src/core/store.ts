import { roundCoordinate } from './canvasCoordinates.ts';
import { isGranolaNoteUrl } from './granolaExtractor.ts';
import { GITHUB_RATE_LIMIT_NOTE_PREFIX, IMAGE_CAPTURE_FAILURE_NOTE, PAGE_CAPTURE_FAILURE_NOTE } from './sourceFetchCore.ts';
import type {
  AINoteCard, BoardDocument, CanvasItem, CanvasNode, Connection, InboxItem,
  JudgmentNoteCard, RedlineStroke, SourceKind, StarRating, Verdict,
} from './types.ts';
import { isCanvasItem, isHttpUrl, isRecord, isRedlineStroke, isStarRating, isValidBoardSlug, isValidId, isVerdict } from './types.ts';
import { INBOX_CARD_WIDTH } from './inboxDrag.ts';
import { fileTitleFromVaultPath, normalizeVaultLinkPath } from './projects.ts';

type Position = Pick<CanvasNode, 'x' | 'y'>;
type NoteInput<T extends CanvasNode> = Omit<T, 'id' | 'width'> & Partial<Pick<T, 'id' | 'width'>>;
type Patch<T> = Partial<Omit<T, 'id'>>;

// Clocks belong to persistence. Replaying the same operation on a board is deterministic.
export function createBoard(input: Pick<BoardDocument, 'slug' | 'title' | 'updatedAt'> &
  Partial<Pick<BoardDocument, 'id' | 'description' | 'published'>>): BoardDocument {
  const { slug, id = slug, title, updatedAt, description = '', published = false } = input;
  if (!isValidBoardSlug(slug) || !isValidId(id)) throw new Error('Invalid board identifier');
  if (!title.trim()) throw new Error('Invalid board title');
  return { id, slug, title, description, updatedAt, published, items: [], aiNotes: [], judgmentNotes: [], connections: [] };
}

export function renameBoard(board: BoardDocument, title: string): BoardDocument {
  return title.trim() ? { ...board, title } : board;
}

export function setBoardPublished(board: BoardDocument, published: boolean): BoardDocument {
  return { ...board, published };
}

export function nodeIds(board: BoardDocument) {
  return new Set([...board.items, ...board.aiNotes, ...board.judgmentNotes].map(node => node.id));
}

// IDs are unique across the canvas. Only nodes can be connection endpoints.
export function reservedCanvasIds(board: BoardDocument) {
  const ids = nodeIds(board);
  for (const stroke of board.strokes ?? []) ids.add(stroke.id);
  for (const text of board.texts ?? []) ids.add(text.id);
  for (const edge of board.connections) ids.add(edge.id);
  return ids;
}

function containsId(rows: readonly { id: string }[] | undefined, id: string) {
  if (!rows) return false;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].id === id) return true;
  }
  return false;
}

export function hasReservedCanvasId(board: BoardDocument, id: string) {
  return containsId(board.items, id) || containsId(board.aiNotes, id) || containsId(board.judgmentNotes, id) ||
    containsId(board.connections, id) || containsId(board.strokes, id) || containsId(board.texts, id);
}

let fallbackSequence = 0;

export function nextId(prefix: string, ids: ReadonlySet<string> | ((id: string) => boolean)) {
  let candidate: string;
  do {
    const suffix = globalThis.crypto?.randomUUID?.() ??
      `${Date.now().toString(36)}-${(++fallbackSequence).toString(36)}-${Math.random().toString(36).slice(2)}`;
    candidate = isValidId(prefix + suffix) ? prefix + suffix : suffix;
  } while (typeof ids === 'function' ? ids(candidate) : ids.has(candidate));
  return candidate;
}

function patchById<T extends { id: string }>(list: T[], id: string, patch: Patch<T>, valid?: (entry: T) => boolean): T[] {
  const index = list.findIndex(entry => entry.id === id);
  if (index < 0) return list;
  const updated = { ...list[index], ...patch, id };
  if (valid && !valid(updated)) return list;
  const copy = list.slice();
  copy[index] = updated;
  return copy;
}

export function moveNode(board: BoardDocument, nodeId: string, x: number, y: number): BoardDocument {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return board;
  for (const key of ['items', 'aiNotes', 'judgmentNotes'] as const) {
    const nodes = patchById<CanvasNode>(board[key], nodeId, { x, y });
    if (nodes !== board[key]) return { ...board, [key]: nodes };
  }
  return board;
}

export function updateItem(board: BoardDocument, itemId: string, patch: Patch<CanvasItem>): BoardDocument {
  const normalized = patch.url === '' ? { ...patch, url: undefined } : patch;
  const items = patchById(board.items, itemId, normalized, isCanvasItem);
  return items === board.items ? board : { ...board, items };
}

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function shouldSilentRefreshItem(item: CanvasItem): boolean {
  if (item.vaultLink || !isHttpUrl(item.url) || item.sourceKind === 'screenshot') return false;
  if (isGranolaNoteUrl(item.url)) return true;
  switch (item.sourceKind) {
    case 'other': return !hasText(item.articleData?.content);
    case 'github': return !hasText(item.githubData?.body);
    case 'x': return !hasText(item.xData?.text);
    default: return false;
  }
}

// Capture transports can reorder fields or omit undefined values during serialization.
function sameCardValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((value, i) => sameCardValue(value, b[i]));
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  for (const key of Object.keys(a)) {
    if (!sameCardValue(a[key], Object.hasOwn(b, key) ? b[key] : undefined)) return false;
  }
  return Object.keys(b).every(key => b[key] === undefined || Object.hasOwn(a, key));
}

export function applyRecapturedItem(board: BoardDocument, itemId: string, captured: InboxItem): BoardDocument {
  const index = board.items.findIndex(entry => entry.id === itemId);
  const item = board.items[index];
  if (!item || item.vaultLink || !item.url || captured.notes === PAGE_CAPTURE_FAILURE_NOTE) return board;
  const url = item.url.trim();
  if (captured.url !== undefined && (typeof captured.url !== 'string' || captured.url.trim() !== url)) return board;

  const { articleData, githubData, xData, pinterestData } = captured;
  const githubRateLimited = Boolean(captured.notes?.startsWith(GITHUB_RATE_LIMIT_NOTE_PREFIX));
  const preservedGitHub = githubRateLimited ? item.githubData : undefined;
  if (preservedGitHub && !hasText(githubData?.body)) return board;
  if ((hasText(item.articleData?.content) && !hasText(articleData?.content)) ||
    (hasText(item.githubData?.body) && !hasText(githubData?.body)) ||
    (hasText(item.xData?.text) && !hasText(xData?.text)) ||
    (item.sourceKind === 'github' && item.githubData && !githubData) ||
    (item.sourceKind === 'x' && item.xData && !xData)) return board;

  // Start with the live card so edits made during the request survive.
  const merged = { ...item };
  if (!item.tags.length && captured.tags?.length) merged.tags = [...captured.tags];
  if (item.sourceKind === 'other' && !item.screenshotData && captured.sourceKind !== 'screenshot') {
    merged.sourceKind = captured.sourceKind;
  }
  const hasNonUrlTitle = hasText(item.title) && !isHttpUrl(item.title.trim());
  const keepGitHubTitle = preservedGitHub && hasNonUrlTitle;
  if (!keepGitHubTitle && hasText(captured.title) && (!isHttpUrl(captured.title.trim()) || !hasNonUrlTitle)) {
    merged.title = captured.title;
  }
  if (hasText(captured.description) && (!preservedGitHub || !hasText(item.description))) {
    merged.description = captured.description;
  }

  const imageFailed = captured.notes === IMAGE_CAPTURE_FAILURE_NOTE;
  if (articleData && hasText(articleData.content)) {
    // Optional inline image failures leave no capture note.
    merged.articleData = articleData.mediaAssets?.length === 0 && item.articleData?.mediaAssets.length &&
      (imageFailed || articleData.content === item.articleData.content)
      ? { ...articleData, mediaAssets: item.articleData.mediaAssets }
      : articleData;
  }
  if (githubData) {
    const ogAsset = githubData.ogAsset ?? item.githubData?.ogAsset;
    merged.githubData = preservedGitHub ? {
      ...preservedGitHub, body: githubData.body, truncated: githubData.truncated, ogAsset,
      description: hasText(preservedGitHub.description) ? preservedGitHub.description : githubData.description,
    } : { ...githubData, ogAsset };
  }
  let thumbnailAsset = captured.thumbnailAsset;
  if (xData) {
    merged.xData = { ...xData };
    if (imageFailed && item.xData) {
      if (!hasText(xData.avatarAsset)) merged.xData.avatarAsset = item.xData.avatarAsset;
      if ((xData.mediaAssets?.length ?? 0) < item.xData.mediaAssets.length) {
        merged.xData.mediaAssets = item.xData.mediaAssets;
      }
      const coverAsset = item.xData.article?.coverAsset;
      if (xData.article && !hasText(xData.article.coverAsset) && hasText(coverAsset)) {
        merged.xData.article = { ...xData.article, coverAsset };
      }
      if (thumbnailAsset && thumbnailAsset === xData.mediaAssets?.[0] && !hasText(xData.article?.coverAsset)) {
        thumbnailAsset = merged.xData.article?.coverAsset ?? merged.xData.mediaAssets[0];
      }
    }
  }
  if (!item.screenshotData || item.thumbnailAsset !== item.screenshotData.imageAsset) {
    merged.thumbnailAsset = thumbnailAsset ?? item.thumbnailAsset;
  }
  if (pinterestData) {
    const { imageAsset, description } = pinterestData;
    merged.pinterestData = {
      ...pinterestData,
      imageAsset: hasText(imageAsset) ? imageAsset : item.pinterestData?.imageAsset,
      description: hasText(description) ? description : item.pinterestData?.description,
    };
  }

  if (!isCanvasItem(merged) || sameCardValue(item, merged)) return board;
  const items = board.items.slice();
  items[index] = merged;
  return { ...board, items };
}

export function setItemVerdict(board: BoardDocument, itemId: string, verdict: Verdict): BoardDocument {
  return updateItem(board, itemId, { verdict });
}

export function setNodeVerdict(board: BoardDocument, nodeId: string, verdict: Verdict): BoardDocument {
  if (!isVerdict(verdict)) return board;
  const updated = setItemVerdict(board, nodeId, verdict);
  if (updated !== board) return updated;

  for (const key of ['judgmentNotes', 'aiNotes'] as const) {
    const index = board[key].findIndex(note => note.id === nodeId);
    if (index < 0) continue;
    const note = board[key][index];
    if (verdict === 'none' ? !Object.hasOwn(note, 'verdict') : note.verdict === verdict) return board;
    const notes = board[key].slice();
    notes[index] = { ...note, verdict };
    if (verdict === 'none') delete notes[index].verdict;
    return { ...board, [key]: notes };
  }
  return board;
}

export function setItemRating(board: BoardDocument, itemId: string, rating: StarRating): BoardDocument {
  if (!isStarRating(rating)) return board;
  const item = board.items.find(entry => entry.id === itemId);
  if (!item || item.rating === rating) return board;
  return updateItem(board, itemId, { rating });
}

// Retain separately authored notes when their source is removed.
export function detachNotesFromSources(board: BoardDocument, removed: ReadonlySet<string>): BoardDocument {
  if (!removed.size) return board;
  function detach<T extends AINoteCard | JudgmentNoteCard>(notes: T[]) {
    let result = notes;
    for (const [index, note] of notes.entries()) {
      if (!note.sourceItemId || !removed.has(note.sourceItemId)) continue;
      if (result === notes) result = notes.slice();
      result[index] = { ...note, sourceItemId: undefined };
    }
    return result;
  }
  const aiNotes = detach(board.aiNotes);
  const judgmentNotes = detach(board.judgmentNotes);
  return aiNotes === board.aiNotes && judgmentNotes === board.judgmentNotes
    ? board : { ...board, aiNotes, judgmentNotes };
}

export function deleteNode(board: BoardDocument, nodeId: string): BoardDocument {
  function withoutNode<T extends CanvasNode>(rows: T[]) {
    return rows.some(row => row.id === nodeId) ? rows.filter(row => row.id !== nodeId) : rows;
  }
  const items = withoutNode(board.items);
  const aiNotes = withoutNode(board.aiNotes);
  const judgmentNotes = withoutNode(board.judgmentNotes);
  if (items === board.items && aiNotes === board.aiNotes && judgmentNotes === board.judgmentNotes) return board;
  const connections = board.connections.filter(edge => edge.fromId !== nodeId && edge.toId !== nodeId);
  return detachNotesFromSources({
    ...board, items, aiNotes, judgmentNotes,
    connections: connections.length === board.connections.length ? board.connections : connections,
  }, new Set([nodeId]));
}

export function addConnection(board: BoardDocument, fromId: string, toId: string,
  label?: string, style?: Connection['style']): BoardDocument {
  const ids = nodeIds(board);
  if (fromId === toId || !ids.has(fromId) || !ids.has(toId) ||
    board.connections.some(edge => edge.fromId === fromId && edge.toId === toId)) return board;
  const id = nextId('edge-', reservedCanvasIds(board));
  const edge = { id, fromId, toId, label, style };
  return { ...board, connections: [...board.connections, edge] };
}

export function updateConnectionLabel(board: BoardDocument, connId: string, label: string): BoardDocument {
  const connections = patchById(board.connections, connId, { label });
  return connections === board.connections ? board : { ...board, connections };
}

export function updateConnectionStyle(
  board: BoardDocument,
  connId: string,
  style: 'curved' | 'dashed',
): BoardDocument {
  if (style !== 'curved' && style !== 'dashed') return board;
  const index = board.connections.findIndex(edge => edge.id === connId);
  if (index < 0) return board;
  const edge = board.connections[index];
  if (edge.style === style || (edge.style === undefined && style === 'curved')) return board;
  const connections = board.connections.slice();
  connections[index] = { ...edge, style };
  return { ...board, connections };
}

export function updateConnectionBend(
  board: BoardDocument,
  connId: string,
  bend?: [number, number],
): BoardDocument {
  const normalized: [number, number] | undefined =
    bend && Number.isFinite(bend[0]) && Number.isFinite(bend[1]) && (Math.abs(bend[0]) > 1 || Math.abs(bend[1]) > 1)
      ? [roundCoordinate(bend[0]), roundCoordinate(bend[1])]
      : undefined;
  let changed = false;
  const connections = board.connections.map(edge => {
    if (edge.id !== connId) return edge;
    changed = true;
    if (!normalized) {
      const { bend: _dropped, ...rest } = edge;
      return rest;
    }
    return { ...edge, bend: normalized };
  });
  return changed ? { ...board, connections } : board;
}

export function deleteConnection(board: BoardDocument, connId: string): BoardDocument {
  const connections = board.connections.filter(edge => edge.id !== connId);
  return connections.length === board.connections.length ? board : { ...board, connections };
}

function copyStroke({ points, kind, seed, ...fields }: RedlineStroke): RedlineStroke {
  // A pointer handler may reuse its point buffer for the next gesture.
  const copy: RedlineStroke = { ...fields, points: points.map(([x, y]) => [x, y]) };
  if (kind !== undefined) copy.kind = kind;
  if (seed !== undefined) copy.seed = seed;
  return copy;
}

export function addStroke(board: BoardDocument, input: Omit<RedlineStroke, 'id'> & { id?: string }): BoardDocument {
  const ids = reservedCanvasIds(board);
  const id = input?.id === undefined ? nextId('stroke-', ids) : input.id;
  const stroke = { ...input, id };
  if (ids.has(id) || !isRedlineStroke(stroke)) return board;
  return { ...board, strokes: [...(board.strokes ?? []), copyStroke(stroke)] };
}

export function updateStroke(
  board: BoardDocument,
  strokeId: string,
  patch: { points?: Array<[number, number]>; label?: string },
): BoardDocument {
  if (!board.strokes?.length) return board;
  let changed = false;
  const strokes = board.strokes.map(stroke => {
    if (stroke.id !== strokeId) return stroke;
    const next: RedlineStroke = {
      ...stroke,
      points: patch.points ? patch.points.map(([x, y]) => [x, y] as [number, number]) : stroke.points,
    };
    if (patch.label !== undefined) {
      const trimmed = patch.label.trim();
      if (trimmed) next.label = trimmed;
      else delete next.label;
    }
    if (!isRedlineStroke(next)) return stroke;
    changed = true;
    return next;
  });
  return changed ? { ...board, strokes } : board;
}

export function deleteStroke(board: BoardDocument, strokeId: string): BoardDocument {
  return deleteStrokes(board, [strokeId]);
}

export function deleteStrokes(board: BoardDocument, strokeIds: ReadonlySet<string> | readonly string[]): BoardDocument {
  if (!board.strokes?.length) return board;
  const ids = 'has' in strokeIds ? strokeIds : new Set(strokeIds);
  if (!ids.size) return board;
  const strokes = board.strokes.filter(stroke => !ids.has(stroke.id));
  return strokes.length === board.strokes.length ? board : { ...board, strokes };
}

export function restoreStrokes(board: BoardDocument, strokesToRestore: readonly RedlineStroke[]): BoardDocument {
  if (!strokesToRestore.length) return board;
  const ids = reservedCanvasIds(board);
  const restored: RedlineStroke[] = [];
  for (const stroke of strokesToRestore) {
    if (!isRedlineStroke(stroke) || ids.has(stroke.id)) continue;
    ids.add(stroke.id);
    restored.push(copyStroke(stroke));
  }
  return restored.length ? { ...board, strokes: [...(board.strokes ?? []), ...restored] } : board;
}

type StrokeInsertion = { index: number; stroke: RedlineStroke };

// A NaN compares equal during sort but splices at zero, so indices can go
// backwards. Compose the two halves: each later insertion shifts the earlier
// positions at or after it by one. Only the new strokes need reordering.
function finalInsertionSlots(entries: StrokeInsertion[]): StrokeInsertion[] {
  if (entries.length < 2) return entries;
  const mid = Math.floor(entries.length / 2);
  const earlier = finalInsertionSlots(entries.slice(0, mid));
  const later = finalInsertionSlots(entries.slice(mid));
  const slots: StrokeInsertion[] = [];
  let j = 0;
  for (const entry of earlier) {
    while (j < later.length && later[j].index <= entry.index + j) slots.push(later[j++]);
    entry.index += j;
    slots.push(entry);
  }
  while (j < later.length) slots.push(later[j++]);
  return slots;
}

export function restoreStrokesAt(board: BoardDocument, entries: readonly StrokeInsertion[]): BoardDocument {
  if (!entries.length) return board;
  const ids = reservedCanvasIds(board);
  let valid: StrokeInsertion[] = [];
  for (const entry of entries) {
    if (!isRedlineStroke(entry.stroke) || ids.has(entry.stroke.id)) continue;
    ids.add(entry.stroke.id);
    valid.push({ index: Math.max(0, Math.floor(entry.index)), stroke: copyStroke(entry.stroke) });
  }
  if (!valid.length) return board;
  valid.sort((a, b) => a.index - b.index);
  const current = board.strokes ?? [];
  if (valid.some(entry => Number.isNaN(entry.index))) {
    for (let i = 0; i < valid.length; i++) valid[i].index = Math.min(valid[i].index || 0, current.length + i);
    valid = finalInsertionSlots(valid);
  }

  const next: RedlineStroke[] = [];
  const pending: RedlineStroke[] = [];
  let cursor = 0;
  // Only the prefix before the next index is final. Equal indices stack
  // newest-first, while a gap past the end drains everything before appending.
  function emitUntil(index: number) {
    while (next.length < index && pending.length) next.push(pending.pop()!);
    while (next.length < index && cursor < current.length) next.push(current[cursor++]);
  }
  for (const { index, stroke } of valid) {
    emitUntil(index);
    pending.push(stroke);
  }
  emitUntil(Infinity);
  return { ...board, strokes: next };
}

export function undoLastStroke(board: BoardDocument): BoardDocument {
  return board.strokes?.length ? { ...board, strokes: board.strokes.slice(0, -1) } : board;
}

export function clearStrokes(board: BoardDocument): BoardDocument {
  return board.strokes?.length ? { ...board, strokes: [] } : board;
}

function validNote(board: BoardDocument, note: AINoteCard | JudgmentNoteCard) {
  return isValidId(note.id) && Number.isFinite(note.x) && Number.isFinite(note.y) &&
    Number.isFinite(note.width) && note.width > 0 &&
    (note.verdict === undefined || isVerdict(note.verdict)) &&
    (note.sourceItemId === undefined || board.items.some(item => item.id === note.sourceItemId));
}

export function addJudgmentNote(board: BoardDocument, input: NoteInput<JudgmentNoteCard>): BoardDocument {
  const ids = reservedCanvasIds(board);
  const note = { ...input, id: input.id ?? nextId('judgment-', ids), width: input.width ?? 260 };
  if (ids.has(note.id) || !validNote(board, note)) return board;
  return { ...board, judgmentNotes: [...board.judgmentNotes, note] };
}

export function updateJudgmentNote(board: BoardDocument, noteId: string, text: string): BoardDocument {
  const judgmentNotes = patchById(board.judgmentNotes, noteId, { text });
  return judgmentNotes === board.judgmentNotes ? board : { ...board, judgmentNotes };
}

export function addAINote(board: BoardDocument, input: NoteInput<AINoteCard>): BoardDocument {
  const ids = reservedCanvasIds(board);
  const note = { ...input, id: input.id ?? nextId('ai-', ids), width: input.width ?? 320 };
  if (ids.has(note.id) || !validNote(board, note)) return board;
  return { ...board, aiNotes: [...board.aiNotes, note] };
}

export function updateAINote(board: BoardDocument, noteId: string, patch: Patch<AINoteCard>): BoardDocument {
  const aiNotes = patchById(board.aiNotes, noteId, patch);
  return aiNotes === board.aiNotes || !aiNotes.every(note => validNote(board, note)) ? board : { ...board, aiNotes };
}

export function promoteInboxItemToBoard(inbox: InboxItem[], board: BoardDocument, inboxItemId: string, pos: Position) {
  const index = inbox.findIndex(entry => entry.id === inboxItemId);
  const source = inbox[index];
  if (!source || reservedCanvasIds(board).has(source.id) || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
    return { inbox, board };
  }
  const item: CanvasItem = { ...source, x: pos.x, y: pos.y, width: INBOX_CARD_WIDTH, verdict: 'none' };
  return {
    inbox: [...inbox.slice(0, index), ...inbox.slice(index + 1)],
    board: { ...board, items: [...board.items, item] },
  };
}

export function canvasItemToInboxItem(item: CanvasItem): InboxItem {
  const {
    id, sourceKind, title, url, description, notes, tags, createdAt,
    thumbnailAsset, xData, articleData, pinterestData, githubData, screenshotData,
  } = item;
  return {
    id,
    sourceKind,
    title,
    ...(url !== undefined ? { url } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(notes !== undefined ? { notes } : {}),
    tags: [...tags],
    createdAt,
    ...(thumbnailAsset !== undefined ? { thumbnailAsset } : {}),
    ...(xData !== undefined ? { xData } : {}),
    ...(articleData !== undefined ? { articleData } : {}),
    ...(pinterestData !== undefined ? { pinterestData } : {}),
    ...(githubData !== undefined ? { githubData } : {}),
    ...(screenshotData !== undefined ? { screenshotData } : {}),
  };
}

export function addVaultLinkItem(
  board: BoardDocument,
  rawVaultPath: string,
  pos: Position,
  createdAt = new Date().toISOString(),
  snapshot?: Partial<Pick<CanvasItem, 'title' | 'description' | 'tags'>>,
): { board: BoardDocument; item: CanvasItem | null } {
  const cleanPath = normalizeVaultLinkPath(rawVaultPath);
  if (!cleanPath || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
    return { board, item: null };
  }
  const id = nextId('file-', reservedCanvasIds(board));
  const item: CanvasItem = {
    id,
    sourceKind: 'other',
    title: snapshot?.title?.trim() ? snapshot.title : fileTitleFromVaultPath(cleanPath),
    ...(snapshot?.description && { description: snapshot.description }),
    vaultLink: { path: cleanPath },
    tags: snapshot?.tags?.slice() ?? [],
    createdAt,
    verdict: 'none',
    x: pos.x,
    y: pos.y,
    width: 310,
  };
  return {
    board: { ...board, items: [...board.items, item] },
    item,
  };
}

export function rewriteVaultLinkPath(board: BoardDocument, oldPath: string, newPath: string,
  itemIds?: ReadonlySet<string>): BoardDocument {
  const cleanOld = normalizeVaultLinkPath(oldPath);
  const cleanNew = normalizeVaultLinkPath(newPath);
  if (!cleanOld || !cleanNew || cleanOld === cleanNew) return board;
  let changed = false;
  const prefix = cleanOld + '/';
  const items = board.items.map(item => {
    if (!item.vaultLink || (itemIds && !itemIds.has(item.id))) return item;
    const current = item.vaultLink.path;
    let nextPath: string | null = null;
    if (current === cleanOld) {
      nextPath = cleanNew;
    } else if (current.startsWith(prefix)) {
      nextPath = cleanNew + current.slice(cleanOld.length);
    }
    if (!nextPath || normalizeVaultLinkPath(nextPath) !== nextPath) return item;
    changed = true;
    const oldAutoTitle = fileTitleFromVaultPath(current);
    const nextTitle = item.title === oldAutoTitle ? fileTitleFromVaultPath(nextPath) : item.title;
    return { ...item, title: nextTitle, vaultLink: { path: nextPath } };
  });
  return changed ? { ...board, items } : board;
}

export function demoteBoardItemToInbox(inbox: InboxItem[], board: BoardDocument, itemId: string) {
  const source = board.items.find(entry => entry.id === itemId);
  if (!source || source.vaultLink) return { inbox, board, returnedItem: null as InboxItem | null };
  const returnedItem = canvasItemToInboxItem(source);
  const nextBoard = deleteNode(board, itemId);
  const index = inbox.findIndex(entry => entry.id === itemId);
  const existing = inbox[index];
  if (existing) {
    // A retry may already have persisted this exact copy. Never replace a different capture.
    if (JSON.stringify(existing) === JSON.stringify(returnedItem)) {
      const ordered = index === 0 ? inbox : [existing, ...inbox.slice(0, index), ...inbox.slice(index + 1)];
      return { inbox: ordered, board: nextBoard, returnedItem: existing };
    }
    const taken = reservedCanvasIds(board);
    for (const item of inbox) taken.add(item.id);
    returnedItem.id = nextId('copy-', taken);
  }
  return { inbox: [returnedItem, ...inbox], board: nextBoard, returnedItem };
}

export interface StreamFilters {
  boardId?: string;
  sourceKind?: SourceKind | 'all';
  verdict?: Verdict | 'all';
  query?: string;
}

function matchingNotes(board: BoardDocument, query: string) {
  const matches = new Set<string>();
  const sources = new Set<string>();
  const contains = (field: unknown) => typeof field === 'string' && field.toLowerCase().includes(query);
  for (const note of [...board.aiNotes, ...board.judgmentNotes]) {
    const matched = 'text' in note ? contains(note.text) : contains(note.title) || contains(note.commentary) ||
      Object.entries(note.breakdown).some(([key, value]) => key !== 'sourceKind' && contains(value));
    if (!matched) continue;
    matches.add(note.id);
    if (note.sourceItemId) sources.add(note.sourceItemId);
  }
  if (!matches.size) return sources;
  for (const { fromId, toId } of board.connections) {
    if (matches.has(fromId)) sources.add(toId);
    if (matches.has(toId)) sources.add(fromId);
  }
  return sources;
}

export function filterItemsForStream(boards: BoardDocument[], filters: StreamFilters = {}) {
  const { boardId, sourceKind, verdict } = filters;
  const query = filters.query?.trim().toLowerCase() ?? '';
  const contains = (value?: string) => value?.toLowerCase().includes(query);
  const result: { board: BoardDocument; item: CanvasItem }[] = [];
  for (const board of boards) {
    if (boardId && boardId !== 'all' && board.id !== boardId) continue;
    let linked: Set<string> | undefined;
    for (const item of board.items) {
      if (sourceKind && sourceKind !== 'all' && item.sourceKind !== sourceKind) continue;
      if (verdict && verdict !== 'all' && item.verdict !== verdict) continue;
      if (query) {
        const { xData, articleData, githubData } = item;
        const hitsCard = contains(item.title) || contains(item.description) || contains(item.notes) ||
          item.tags.some(contains) || contains(item.screenshotData?.caption) || contains(xData?.text) ||
          contains(xData?.authorName) || (xData && contains('@' + xData.handle)) || contains(xData?.article?.title) ||
          contains(xData?.article?.previewText) || contains(githubData?.description) || contains(githubData?.owner) ||
          contains(githubData?.repo) || contains(githubData?.language) || githubData?.topics?.some(contains) ||
          contains(item.pinterestData?.description) || contains(articleData?.author) || contains(articleData?.siteName) ||
          contains(githubData?.filePath) || contains(githubData?.author) ||
          contains(articleData?.content) || contains(githubData?.body);
        if (!hitsCard) {
          linked ??= matchingNotes(board, query);
          if (!linked.has(item.id)) continue;
        }
      }
      result.push({ board, item });
    }
  }
  return result;
}
