// @vitest-environment happy-dom
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, vi } from 'vitest';
import { WavyHoseNav } from '../src/components/WavyHoseNav';
import { isEditingTarget, isEventOwnedByShell } from '../src/components/workspaceEvents';
import { uniqueBoardSlug } from '../src/App';
import { orderBoards, reorderBoards } from '../src/core/boardOrder';
import { HeightCache, resolveEagerProjectIndex, shouldCommitHeightPatch, ViewportCache } from '../src/core/boardSwitchCache';
import { computeRoutedEdges, updateRoutedEdgesForMovedNodes } from '../src/core/edgeRouting';
import { computeDropWorldPosition, isPointInsideRect, shouldStartInboxDrag } from '../src/core/inboxDrag';
import { isValidProjectKey, normalizeProjectName, normalizeVaultLinkPath, projectFolderPath, projectKeyFromBoardPath, projectKeyFromName,
  type ProjectGroup, type ProjectKey } from '../src/core/projects';
import { buildPublicSnapshot } from '../src/core/publishFilter';
import { attachChildToParent, wouldCreateCycle } from '../src/core/reparenting';
import { defaultCardRating } from '../src/core/risoPaper';
import { captureSource, imageExtension } from '../src/core/sourceFetchCore';
import { detectSourceKind, parseGitHubUrl, parseXUrl } from '../src/core/sourceUrlParsers';
import { addVaultLinkItem, canvasItemToInboxItem, deleteNode, demoteBoardItemToInbox, moveNode, promoteInboxItemToBoard, setItemRating, updateItem } from '../src/core/store';
import { extractBoardAssetPaths, hasStoryboardFrontmatter, parseBoardFromMarkdown, rewriteBoardAssetPaths,
  serializeAndValidateBoardToMarkdown as serialize, serializeBoardToMarkdown } from '../src/core/storyboardMarkdown';
import { isBoardOrder, isValidBoardSlug, isValidId, isVaultAssetPath, normalizeAssetPath, validateBoardDocument,
  type CanvasItem, type Connection } from '../src/core/types';
import { popUndoForBoard, pushUndoEntry, reconcileDeletedPositions, type WorkspaceUndoEntry } from '../src/core/undoHistory';
import { getEvidenceTarget, getNoteTarget, INITIAL_INTERACTION_STATE, resolveCanvasShortcut,
  workspaceInteractionReducer as reduce, type OverlaySurface, type WorkspaceInteractionAction } from '../src/core/workspaceOverlay';
import { boardBoxes, boardWithIds, generatedBoard, memoryVault, property, site } from './propertyFixtures';

property('slug collisions and distinct path grammars', 0x25213ba, r => {
  const word = 'take-' + r.int(1000000), count = 2 + r.int(30);
  const taken = [word, ...Array.from({ length: count - 2 }, (_, i) => word + '-' + (i + 2))];
  const slug = uniqueBoardSlug('../' + word.toUpperCase() + '[]', r.shuffle(taken));
  expect(slug).toBe(word + '-' + count);
  expect(isValidId(slug) && isValidBoardSlug(slug)).toBe(true);
  const bad = r.pick(['../', '%25', '[', ']', '#', '\\', '|']);
  expect(normalizeVaultLinkPath('Folder/' + bad + word + '.md')).toBeNull();
  expect(isVaultAssetPath('Folder/' + bad + word + '.png')).toBe(false);
  expect(normalizeAssetPath('Folder/' + word + '.png')).toBeNull();
  const name = 'Cut' + ' '.repeat(2 + r.int(4)) + word;
  expect(projectKeyFromName(name)).toBe('./' + name);
  expect(normalizeProjectName(name)).toBe('Cut ' + word);
  const reserved = r.pick(['CON', 'pRn', 'AUX', 'nul', 'COM' + (1 + r.int(9)), 'lPt' + (1 + r.int(9))]);
  for (const part of [reserved + '.' + word, '.' + word, word + '[v2]', '../' + word]) {
    expect(normalizeProjectName(part)).toBeNull();
    expect(isValidProjectKey('./' + part)).toBe(false);
  }
  const base = 'Boards/' + word, filename = `Cut [%25${r.int(90)}].storyboard.md`;
  expect(projectKeyFromBoardPath(`${base}/${name}/${filename}`, base)).toBe('./' + name);
  expect(projectKeyFromBoardPath(`${base}-copy/${name}/${filename}`, base)).toBeNull();
  expect(projectFolderPath(projectKeyFromName(name)!, base)).toBe(base + '/' + name);
});

property('lossless Markdown with user sections, editable vault targets and variable fences', 0x51ced, r => {
  const board = generatedBoard(r);
  const local = addVaultLinkItem(board, `Notes/${r.word()}.md`, { x: r.pos(), y: r.pos() }, board.updatedAt);
  const ticks = '`'.repeat(4 + r.int(12));
  local.board.items[0].notes = `${ticks}json\n<<<<<<< clip\n%%\n## Board Data\n${r.word()}`;
  const folder = '附件 ' + r.word() + '/';
  const withAssets = rewriteBoardAssetPaths(local.board, path => folder + path);
  const userNotes = `# ${r.word()}\n${ticks}\n%%\n## Board Data\n\`\`\`json\n{}\n\`\`\`\n%%\n${ticks}\n# Storyboard Data`;
  const customFrontmatterLines = [`review-${r.int(60)}:`, `  title: '${r.word()}'`, '  lines: |', '    storyboard-plugin: draft'];
  const raw = serialize(withAssets, { userNotes, customFrontmatterLines });
  const eol = r.pick(['\n', '\r\n']);
  const disk = (r.int(2) ? '\uFEFF' : '') + raw.replaceAll('\n', eol);
  expect(hasStoryboardFrontmatter(disk)).toBe(true);
  const parsed = parseBoardFromMarkdown(disk);
  if (!parsed.ok) throw Error(parsed.error);
  expect(parsed.board).toStrictEqual(withAssets);
  expect(parsed.userNotes).toBe(userNotes);
  expect(parsed.customFrontmatter).toEqual(customFrontmatterLines);
  expect(parsed.warnings).toEqual([]);
  expect(Object.values(parsed.embeddedFiles).sort()).toEqual(extractBoardAssetPaths(withAssets));
  expect(serialize(parsed.board, { userNotes: parsed.userNotes, customFrontmatterLines: parsed.customFrontmatter })).toBe(raw);
  const newPath = `Notes/${r.word()} revised.md`;
  const renamed = parseBoardFromMarkdown(raw.replace(`[[${local.item!.vaultLink!.path}]]`, `[[${newPath}]]`));
  expect(renamed.ok && renamed.board.items.at(-1)?.vaultLink?.path).toBe(newPath);
});

property('portable board filenames preserve existing files and distinct projects', 0xf11e, async r => {
  const { pane, files } = memoryVault('Storyboard/Desk.storyboard.md', boardWithIds());
  const adapter = pane();
  const stem = r.pick(['Con', 'LPT' + (1 + r.int(9)), 'Com' + (1 + r.int(9)), 'nUl', 'aux', 'prn']);
  const title = stem + '.' + r.int(90), project = 'Film  ' + r.int(55);
  const base = `Storyboard/${project}/_${title}`;
  files.set(base + '.storyboard.md', 'user-authored file');
  const created = await adapter.createBoard({ slug: 'film-' + r.int(10000), title, projectKey: `./${project}` });
  expect(adapter.getBoardFilePath(created.id)).toBe(base + ' 2.storyboard.md');
  expect(files.get(base + '.storyboard.md')).toBe('user-authored file');
  expect(adapter.getBoardProjectKey(created.id)).toBe('./' + project);
});

property('Inbox drag threshold, drop rectangle and promotion anchor use the same coordinates', 0xd809, r => {
  const x = r.pos(), y = r.pos(), dx = r.int(13) - 6, dy = r.int(13) - 6;
  expect(shouldStartInboxDrag(x, y, x + dx, y + dy)).toBe(Math.hypot((x + dx) - x, (y + dy) - y) >= 6);
  const right = x + 10 + r.int(490), bottom = y + 10 + r.int(320);
  const rect = { left: x, top: y, right, bottom };
  for (const [px, py] of [[x,y], [right,bottom], [right+0.1,y], [x,bottom+0.1], [x-1,y], [right,y-1]]) {
    expect(isPointInsideRect(px, py, rect)).toBe(px >= x && px <= right && py >= y && py <= bottom);
  }
  const kind = r.pick(['x','github','pinterest','other','screenshot'] as const);
  expect(computeDropWorldPosition({ x, y }, kind)).toEqual({ x: Math.round(x - 190), y: Math.round(y - 110) });
});

property('conflict and truncation recovery preserves the exact input', 0x4df11, r => {
  const board = generatedBoard(r), marker = r.pick(['<<<<<<< branch', '=======', '>>>>>>> other']);
  const raw = serialize(board, { userNotes: serializeBoardToMarkdown(boardWithIds()) });
  const lines = raw.split('\n');
  lines.splice(r.int(lines.length), 0, marker);
  const broken = '\uFEFF' + lines.join(r.pick(['\n', '\r\n']));
  expect(parseBoardFromMarkdown(broken)).toMatchObject({ ok: false, raw: broken, conflictDetected: true });
  expect(() => serialize(board, { userNotes: r.word() + '\n\n' + marker })).toThrow(/conflict/);
  const fence = raw.lastIndexOf('\n%%\n## Board Data');
  const truncated = raw.slice(0, r.int(2) ? fence : fence + 4 + r.int(12));
  expect(parseBoardFromMarkdown(truncated)).toMatchObject({ ok: false, raw: truncated });
});

function itemAssets(item: CanvasItem) {
  return [item.thumbnailAsset, item.xData?.avatarAsset, ...(item.xData?.mediaAssets ?? []), item.xData?.article?.coverAsset,
    item.pinterestData?.imageAsset, item.githubData?.ogAsset, item.screenshotData?.imageAsset].filter((p): p is string => !!p);
}
property('public snapshot is the published induced graph with exactly its referenced assets', 0x501d, r => {
  const board = generatedBoard(r), draft = generatedBoard(r, 'draft'), other = generatedBoard(r, 'other');
  draft.published = false;
  const secret = `private-${r.int(100000)}`;
  draft.title = secret;
  draft.items[0].thumbnailAsset = secret + '.png';
  const { board: local, item } = addVaultLinkItem(structuredClone(board), `Notes/${secret}.md`, { x: 10, y: 11 }, 'today');
  local.aiNotes.push({ ...local.aiNotes[0], id: 'local-ai', sourceItemId: item!.id, commentary: secret });
  local.judgmentNotes.push({ ...local.judgmentNotes[0], id: 'local-pink', sourceItemId: item!.id, text: secret });
  for (const id of [item!.id, 'local-pink', 'local-ai']) {
    local.connections.push({ id: 'to-' + id, fromId: r.pick(board.items).id, toId: id, label: secret });
  }
  local.aiNotes.push({ ...local.aiNotes[0], id: 'edge-ai', sourceItemId: undefined, commentary: r.word() });
  local.judgmentNotes.push({ ...local.judgmentNotes[0], id: 'edge-pink', sourceItemId: undefined, text: r.word() });
  for (const id of ['edge-pink', 'edge-ai']) {
    const [fromId, toId] = r.shuffle([item!.id, id]);
    local.connections.push({ id: 'private-' + id, fromId, toId, label: secret });
  }
  const prefs = r.shuffle([draft.slug, other.slug, board.slug, other.slug, 'missing']);
  const original = structuredClone(local);
  const result = buildPublicSnapshot({ ...site, boardOrder: prefs }, r.shuffle([draft, local, other]));
  const wanted = [...new Set(prefs.filter(slug => slug === other.slug || slug === board.slug))];
  expect(result.snapshot.boards.map(b => b.slug)).toEqual(wanted);
  expect(result.snapshot.site.boardOrder).toEqual(wanted);
  expect(result.snapshot.inbox).toEqual([]);
  expect(JSON.stringify(result)).not.toContain(secret);
  const pub = result.snapshot.boards.find(b => b.id === board.id)!;
  expect(validateBoardDocument(pub)).toBe(true);
  expect(pub.items.map(i => [i.id, i.rating])).toEqual(board.items.map(i => [i.id, i.rating]));
  expect(pub.aiNotes.map(n => n.id)).toEqual([...board.aiNotes.map(n => n.id), 'edge-ai']);
  expect(pub.judgmentNotes.map(n => n.id)).toEqual([...board.judgmentNotes.map(n => n.id), 'edge-pink']);
  expect(pub.connections).toEqual(board.connections);
  expect(pub.strokes).toStrictEqual(board.strokes);
  const assets = [...board.items, ...other.items].flatMap(itemAssets).map(p => '/content/assets/' + p);
  expect(result.referencedAssets).toEqual([...new Set(assets)].sort());
  pub.strokes![0].points[0][0]++; pub.items[0].tags.push('after export');
  expect(local).toStrictEqual(original);
});

property('board order is a stable permutation and drag reorder moves just one board', 0x1504, r => {
  const boards = Array.from({ length: 3 + r.int(30) }, (_, i) => ({ slug: 'cut-' + i }));
  const prefs = r.shuffle(boards).slice(r.int(boards.length)).map(b => b.slug);
  const messy = r.shuffle([...prefs, ...prefs, 'missing']);
  const wanted = [...new Set(messy)].flatMap(slug => boards.filter(b => b.slug === slug));
  const result = orderBoards(boards, messy);
  expect(result).toEqual([...wanted, ...boards.filter(b => !wanted.includes(b))]);
  const target = r.pick(result), index = r.int(boards.length);
  const reordered = reorderBoards(result, target.slug, index);
  expect(reordered[index]).toBe(target);
  expect(reordered.filter(b => b !== target)).toEqual(result.filter(b => b !== target));
  expect(isBoardOrder(prefs)).toBe(true);
  expect(isBoardOrder([...prefs, ...prefs])).toBe(false);
});

property('two stale panes merge disjoint edits by ID and reject conflicting edits atomically', 0x3ee, async r => {
  const base = generatedBoard(r), [remove, edit, sibling] = r.shuffle(base.items);
  const path = `Storyboard/Film/${base.slug}.storyboard.md`, vault = memoryVault(path, base);
  const left = vault.pane(), right = vault.pane();
  const [[l], [d]] = await Promise.all([left, right].map(async pane => (await pane.loadWorkspace()).boards));
  const title = r.word(), x = r.pos(), y = r.pos();
  const without = updateItem(deleteNode(l, remove.id), edit.id, { title });
  const moved = moveNode(moveNode(d, edit.id, x, y), sibling.id, y, x);
  const localFirst = r.int(2);
  await (localFirst ? left.saveBoard(without) : right.saveBoard(moved));
  const merged = await (localFirst ? right.saveBoard(moved) : left.saveBoard(without));
  const expected = moveNode(moveNode(without, edit.id, x, y), sibling.id, y, x);
  expect(merged).toEqual({ ...expected, updatedAt: merged.updatedAt });
  expect(validateBoardDocument(merged)).toBe(true);
  await left.loadWorkspace(); await right.loadWorkspace();
  await left.saveBoard({ ...merged, title: 'A-' + title });
  const raw = vault.files.get(path);
  await expect(right.saveBoard({ ...merged, title: 'B-' + title })).rejects.toThrow(/conflict/i);
  expect(vault.files.get(path)).toBe(raw);
});

property('append undo restores only identical deleted rows relative to surviving neighbours', 0x63ef, r => {
  const base = generatedBoard(r), shuffled = r.shuffle(base.items);
  const gone = new Set(shuffled.slice(0, 1 + r.int(shuffled.length - 2)));
  const originalRemoved = base.items.filter(item => gone.has(item));
  const del = reconcileDeletedPositions(base, { ...base, items: base.items.filter(item => !gone.has(item)) });
  const another = r.pick(del.board.items);
  const partial = reconcileDeletedPositions(del.board, { ...del.board, items: del.board.items.filter(i => i !== another) }, del.positions);
  const live = partial.board.items.map(i => ({ ...i, title: 'edited-' + i.title }));
  const undo = reconcileDeletedPositions(partial.board, { ...partial.board, items: [...live, ...originalRemoved] }, partial.positions);
  expect(undo.board.items).toEqual(base.items.filter(i => i !== another).map(i => live.find(n => n.id === i.id) ?? i));
  const different = originalRemoved.map(i => ({ ...i, title: 'new' }));
  const appended = [...live, ...different];
  expect(reconcileDeletedPositions(partial.board, { ...partial.board, items: appended }, partial.positions).board.items).toBe(appended);
});

property('vault trash and restore keep the original folder and every occupied file', 0xd351, async r => {
  const board = generatedBoard(r), folder = `Storyboard/Cut  ${r.int(50)}/Deep`;
  const path = `${folder}/Cut [v2] %25.storyboard.md`;
  const { files, pane } = memoryVault(path, board);
  const adapter = pane(); await adapter.loadWorkspace(); await adapter.deleteBoard(board.id);
  const occupied = r.int(2) > 0;
  if (occupied) files.set(path, 'user markdown ' + r.word());
  const keep = new Map(files);
  await adapter.restoreBoard(board);
  const restored = adapter.getBoardFilePath(board.id)!;
  expect(restored.split('/').slice(0, -1).join('/')).toBe(folder);
  expect(restored === path).toBe(!occupied);
  for (const [path, text] of keep) expect(files.get(path)).toBe(text);
  expect(parseBoardFromMarkdown(files.get(restored)!)).toMatchObject({ ok: true, board });
});

property('reparenting a DAG adds exactly the cycle-safe edge', 0xac1c, r => {
  let board = generatedBoard(r);
  const ids = board.items.map(i => i.id);
  for (let n = 0; n < 12; n++) {
    const parent = r.pick(ids), child = r.pick(ids);
    // Transitive closure by repeated relaxation, independent of production BFS.
    const reachable = new Set([child]);
    for (let i = 0; i < ids.length; i++) for (const e of board.connections) if (reachable.has(e.fromId)) reachable.add(e.toId);
    expect(wouldCreateCycle(board, parent, child)).toBe(reachable.has(parent));
    const next = attachChildToParent(board, parent, child, boardBoxes(board, r));
    if (reachable.has(parent)) expect(next).toBe(board);
    else {
      expect(next.connections.filter(e => e.fromId === parent && e.toId === child)).toHaveLength(1);
      expect(next.connections.filter(e => !(e.fromId === parent && e.toId === child)))
        .toEqual(board.connections.filter(e => !(e.fromId === parent && e.toId === child)));
    }
    board = next;
  }
});

property('incremental routes equal a full frame across moves, bends, fan-in/out and missing boxes', 0xed629, r => {
  const board = generatedBoard(r), ids = board.items.map(i => i.id);
  const edges: Connection[] = Array.from({ length: 8 + r.int(32) }, (_, i) => ({ id: 'edge-' + i,
    fromId: r.pick(ids), toId: r.pick(ids), ...(r.int(3) === 0 ? { bend: [r.pos(), r.pos()] } : {}) }));
  let boxes = boardBoxes(board, r), previous = computeRoutedEdges(edges, boxes);
  for (let frame = 0; frame < 8; frame++) {
    const unreported = frame === 2 ? r.pick(edges).toId : undefined;
    const candidates = r.shuffle(ids).filter(id => id !== unreported);
    const moved = candidates.slice(0, 1 + r.int(candidates.length));
    boxes = { ...boxes };
    for (const id of moved) boxes[id] = { id, kind: r.pick(['item', 'ai', 'judgment']), width: 90 + r.int(200),
      height: 60 + r.int(300), x: r.pos(), y: r.pos() };
    if (unreported !== undefined) delete boxes[unreported];
    if (frame === 4) delete boxes[moved[0]];
    const frozenFrame = JSON.stringify(previous);
    const next = updateRoutedEdgesForMovedNodes(previous, edges, boxes, moved);
    expect(next).toStrictEqual(computeRoutedEdges(edges, boxes));
    expect(next.map(e => e.id)).toEqual(edges.filter(e => Object.hasOwn(boxes, e.fromId) && Object.hasOwn(boxes, e.toId)).map(e => e.id));
    expect(next.every(e => !/NaN|Infinity/.test(e.d + e.arrowHeadD) && Number.isFinite(e.labelX) && Number.isFinite(e.labelY))).toBe(true);
    expect(JSON.stringify(previous)).toBe(frozenFrame);
    previous = next;
  }
});

property('height and viewport snapshots are board-scoped through patches, deletion and LRU eviction', 0xca43, r => {
  const h = new HeightCache(), v = new ViewportCache();
  const a = 'a' + r.int(1000), b = 'b' + r.int(1000), id = r.pick(['0', 'constructor', '__proto__', 'post']);
  const aHeight = 50 + r.int(900), bHeight = 1000 + r.int(1200);
  h.set(a, { [id]: aHeight, old: 30 }); h.set(b, { [id]: bHeight });
  const saved = h.get(a, [id]);
  expect(Object.keys(saved)).toEqual([id]);
  expect(saved[id]).toBe(aHeight);
  h.merge(b, { [id]: bHeight + 20, dead: 5 }, [id]);
  expect(h.get(a, [id])).toBe(saved);
  expect(h.get(b, [id])[id]).toBe(bHeight + 20);
  expect(h.get(b, [])).toEqual({});
  const camera = { x: r.pos(), y: r.pos(), scale: 0.1 + r.int(40) / 10, userTouched: !!r.int(2),
    stageWidth: 300 + r.int(1000), stageHeight: 350 + r.int(800) };
  v.set(a, camera); v.set(b, { ...camera, x: camera.x + 100 });
  const delta = r.pick([0, 24, -24, 25, -25, r.int(99)]);
  expect(v.get(a, camera.stageWidth + delta, camera.stageHeight)).toEqual(Math.abs(delta) <= 24 ? camera : undefined);
  v.delete(b); expect(v.get(b, camera.stageWidth, camera.stageHeight)).toBeUndefined();
  for (let i = 0; i < 32; i++) { h.set('new-' + i, { [id]: i }); v.set('new-' + i, camera); }
  expect(h.get(a, [id])).toEqual({}); expect(v.get(a, camera.stageWidth, camera.stageHeight)).toBeUndefined();
});

property('height commit thresholds and eager paging hysteresis in both directions', 0x511d, r => {
  const prev = { a: 30 + r.int(300), b: r.int(40) }, d = r.int(15) - 7, tol = 1 + r.int(6);
  expect(shouldCommitHeightPatch(prev, { a: prev.a + d }, true, tol)).toBe(Math.abs(d) >= tol);
  expect(shouldCommitHeightPatch(prev, { a: prev.a, c: 1 }, false, tol)).toBe(true);
  const count = 2 + r.int(15), low = r.int(count - 1), width = 100 + r.int(1000), h = (1 + r.int(24)) / 100;
  for (const current of [low, low + 1]) {
    for (const side of [-1, 1]) {
      const center = low + 0.5;
      expect(resolveEagerProjectIndex((center + side * h / 2) * width, width, count, current, h)).toBe(current);
      expect(resolveEagerProjectIndex((center + side * (h + 0.01)) * width, width, count, current, h)).toBe(side < 0 ? low : low + 1);
    }
  }
  expect(resolveEagerProjectIndex(-width, width, count, low)).toBe(0);
  expect(resolveEagerProjectIndex((count + 3) * width, width, count, low)).toBe(count - 1);
});

property('overlay, tool and connection ownership through arbitrary action sequences', 0x57a7e, r => {
  let state = INITIAL_INTERACTION_STATE;
  for (let step = 0; step < 40; step++) {
    const id = 'id-' + r.int(5), editable = !!r.int(2), boardId = 'desk-' + r.int(2);
    const action = r.pick<WorkspaceInteractionAction>([
      { type: 'OPEN_NOTE', boardId, noteKind: 'judgment', noteId: id }, { type: 'OPEN_EVIDENCE', boardId, itemId: id },
      { type: 'TOGGLE_INBOX', editable }, { type: 'TOGGLE_NEW_BOARD', editable }, { type: 'BACKDROP_CLICK' },
      { type: 'ESCAPE', isEditingText: !!r.int(2) }, { type: 'SET_TOOL', tool: r.pick(['pen', 'connect', 'pan','select']), editable },
      { type: 'SET_CONNECT_FROM', nodeId: id }, { type: 'SWITCH_BOARD', boardId, keepDrawer: !!r.int(2) },
      { type: 'DELETE_NODE', boardId, nodeId: id }, { type: 'PROMOTE_INBOX_ITEM', focusOnCanvas: !!r.int(2) },
    ]);
    const next = reduce(state, action);
    if (action.type === 'OPEN_NOTE') expect(getNoteTarget(next)).toEqual({ boardId, noteKind: 'judgment', noteId: id });
    if (action.type === 'OPEN_EVIDENCE') expect(getEvidenceTarget(next)).toEqual({ boardId, itemId: id });
    if ((action.type === 'TOGGLE_INBOX' || action.type === 'TOGGLE_NEW_BOARD') && !editable) expect(next).toBe(state);
    if (action.type === 'ESCAPE' && action.isEditingText && state.overlay.kind !== 'new-board') expect(next).toBe(state);
    if (action.type === 'SWITCH_BOARD') expect(next.overlay.kind).toBe(action.keepDrawer && state.overlay.kind === 'inbox' ? 'inbox' : 'none');
    if (next.overlay.kind !== 'none') expect(['pan','select']).toContain(next.tool);
    if (next.connectFromId !== null) expect([next.tool, next.overlay.kind]).toEqual(['connect','none']);
    expect(Number(!!getEvidenceTarget(next)) + Number(!!getNoteTarget(next))).toBeLessThanOrEqual(1);
    state = next;
  }
});

property('a pip jump keeps the next mouse drag or native swipe under user control', 0x23a11, async r => {
  const width = 100 + r.int(200), count = 3 + r.int(4), start = 1 + r.int(count - 2);
  const direction = r.pick([-1, 1]), distance = Math.round(width * (0.62 + r.int(14) / 100));
  const projects: ProjectGroup[] = Array.from({ length: count }, (_, i) => ({
    key: `./p${i}`, name: 'p' + i, folderPath: 'Storyboard/p' + i, boards: [],
  }));
  const noop = () => {};
  function Nav() {
    const [active, select] = useState<ProjectKey>(projects[0].key);
    return createElement(WavyHoseNav, {
      projects, activeProjectKey: active, activeBoardId: null, totalBoardCount: 0, editable: true,
      tabsLabelId: 'pages', showPublishState: false, newBoardOpen: false, workspaceTitle: 'Desk',
      editingTitle: false, titleDraft: '', titleInputRef: { current: null }, titleComposingRef: { current: false },
      pendingTitleBlurRef: { current: false }, cancelTitleRef: { current: false }, onSelectProject: select,
      onStartEditTitle: noop, onTitleDraftChange: noop, onCommitSiteTitle: noop, onCancelEditTitle: noop,
      onSelectBoard: noop, onToggleNewBoard: noop, onReorderBoard: noop,
    });
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] });
  const host = document.body.appendChild(document.createElement('div')), root = createRoot(host);
  try {
    await act(async () => root.render(createElement(Nav)));
    const port = host.querySelector<HTMLElement>('.sb-hose-carousel')!;
    Object.defineProperty(port, 'clientWidth', { value: width });
    vi.spyOn(port, 'scrollTo').mockImplementation((arg: ScrollToOptions | number) => {
      port.scrollLeft = typeof arg === 'number' ? arg : arg.left ?? port.scrollLeft;
    });
    const pips = host.querySelectorAll<HTMLButtonElement>('.sb-arc-pip-btn');
    await act(async () => pips[start].click());
    expect(port.scrollLeft).toBe(start * width);
    const mouse = { bubbles: true, pointerType: 'mouse', button: 0, buttons: 1, pointerId: 7 };
    const useMouse = !!r.int(2);
    await act(async () => {
      if (useMouse) {
        port.dispatchEvent(new PointerEvent('pointerdown', { ...mouse, clientX: width }));
        window.dispatchEvent(new PointerEvent('pointermove', { ...mouse, clientX: width - direction * distance }));
      } else {
        port.dispatchEvent(new Event('touchstart', { bubbles: true }));
        port.scrollLeft += direction * distance;
      }
      port.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(20);
    });
    expect(pips[start + direction].getAttribute('aria-current')).toBe('true');
    expect(port.scrollLeft).toBe(start * width + direction * distance);
    if (useMouse) window.dispatchEvent(new PointerEvent('pointercancel', { ...mouse, buttons: 0 }));
  } finally {
    await act(async () => root.unmount());
    host.remove(); vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals();
  }
});

property('shortcut permissions, modifiers, editing focus and IME precedence', 0x1ae, r => {
  const key = r.pick(['p','i','k','a','o','r','l','e','t','s','f','=','-','v','h','Escape','z','n','0']);
  const overlayKind = r.pick<OverlaySurface['kind']>(['none','inbox','note','evidence','new-board']);
  const editable = !!r.int(2), ctx = { editable, overlayKind, isEditingText: false };
  expect(resolveCanvasShortcut({ key, isComposing: true }, ctx)).toBeNull();
  expect(resolveCanvasShortcut({ key, keyCode: 229 }, ctx)).toBeNull();
  if (key !== 'Escape') expect(resolveCanvasShortcut({ key }, { ...ctx, isEditingText: true })).toBeNull();
  expect(resolveCanvasShortcut({ key: r.pick(['p','k','i','a','o','r','l','e','t','n','s']) }, { ...ctx, editable: false })).toBeNull();
  const modifier = r.pick(['ctrlKey', 'metaKey']);
  expect(resolveCanvasShortcut({ key: 'z', [modifier]: true }, ctx)).toEqual(editable && overlayKind === 'none' ? { kind: 'undo-stroke' } : null);
  expect(resolveCanvasShortcut({ key: 'p', altKey: true }, ctx)).toBeNull();
  expect(resolveCanvasShortcut({ key: r.pick(['o','r','l','e','t','n','s']), shiftKey: true }, ctx)).toBeNull();
});

property('URL parsers enforce exact hosts, handle and decimal ID bounds and repository stems', 0x839b0b7, r => {
  const alphabet = 'aB09_z', handle = Array.from({ length: 1 + r.int(15) }, () => alphabet[r.int(alphabet.length)]).join('');
  const id = Array.from({ length: 1 + r.int(20) }, () => r.int(10)).join('');
  const host = r.pick(['x.com','www.x.com','twitter.com','mobile.twitter.com','mobile.x.com']);
  const suffix = r.pick(['', '/photo/1', '/video/2', '/?s=20']);
  const route = r.pick(['status', 'statuses', 'article']);
  const url = `https://${host}/${handle}/${route}/${id}${suffix}`;
  expect(parseXUrl(url)).toEqual({ handle, tweetId: id }); expect(detectSourceKind(url)).toBe('x');
  for (const invalid of [url.replace(host, host + '.invalid'), url.replace('/' + handle + '/', '/' + handle.padEnd(16 + r.int(10), '_') + '/'),
    url.replace('/' + route + '/' + id, '/' + route + '/' + id.padEnd(21 + r.int(10), '0'))]) expect(parseXUrl(invalid)).toBeNull();
  const owner = 'o' + r.int(10000), repo = r.pick(['.github', 'a..b','cut-']) + r.int(90);
  expect(parseGitHubUrl(`https://github.com/${owner}/${repo}.git/tree/main`)).toEqual({ owner, repo });
  for (const dots of ['.', '..', '...']) expect(parseGitHubUrl(`https://github.com/${owner}/${dots}git`)).toBeNull();
  expect(detectSourceKind(`https://${r.pick(['uk.pinterest.com','pinterest.co.uk','pin.it'])}/${id}`)).toBe('pinterest');
  expect(detectSourceKind(`https://pinterest.com.invalid/${id}`)).toBe('other');
});

property('capture profiles preserve media quotas, text priority, OG fallbacks and image byte offsets', 0x5f0ce, async r => {
  const title = r.word(), long = 'full ' + title, n = 5 + r.int(39);
  const photos = Array.from({ length: n }, (_, i) => `https://cdn.example/${i}.jpg`);
  const html = `<meta name="twitter:title" content="${long}"><title>${title}</title>`;
  const bytes = new Uint8Array(20 + r.int(20)), offset = r.int(5);
  const avif = bytes.subarray(offset, offset + 16);
  avif.set([0,0,0,16,102,116,121,112,97,118,105,102]);
  for (const host of ['server','vault'] as const) {
    const seen: string[] = [];
    const io = { metadata: async () => ({ tweet: { id: '1', text: title, full_text: long, media: { photos: [photos[0], ...photos] } } }),
      page: async (url: string) => ({ html, url }), cacheImage: async (url: string) => { if (url) seen.push(url); return url || undefined; } };
    const card = await captureSource('https://x.com/a/status/1', 'x', host, io);
    expect(card.title).toBe(host === 'vault' ? long : title);
    expect(seen).toEqual(photos.slice(0, host === 'vault' ? 4 : 32));
    expect(card.xData?.mediaAssets).toEqual(seen);
    const pin = await captureSource('https://pin.it/p', 'pinterest', host, io);
    expect(pin.title).toBe(host === 'vault' ? long : title);
    expect(pin.pinterestData).toEqual({ description: undefined, imageAsset: undefined });
    expect(imageExtension(avif, 'image/avif', host)).toBe(host === 'server' ? 'avif' : undefined);
    expect(imageExtension(avif, 'image/gif', host)).toBeUndefined();
  }
});

property('Inbox moves, ratings and bounded per-board undo preserve the active board and unrelated rows', 0x1816, r => {
  const before = generatedBoard(r), source = r.pick(before.items), other = generatedBoard(r, 'other');
  const incoming = canvasItemToInboxItem(source), inbox = [incoming];
  expect(promoteInboxItemToBoard(inbox, before, source.id, { x: 0, y: 0 }).board).toBe(before);
  const out = demoteBoardItemToInbox(inbox, before, source.id);
  expect(out.inbox).toEqual(inbox); expect(out.board.connections.every(e => e.fromId !== source.id && e.toId !== source.id)).toBe(true);
  const pos = { x: r.pos(), y: r.pos() }, pinned = promoteInboxItemToBoard(out.inbox, out.board, source.id, pos);
  expect(pinned.inbox).toEqual([]); expect(pinned.board.items.at(-1)).toMatchObject({ ...incoming, ...pos, verdict: 'none' });
  const rating = r.pick([0,1,2,3,4,5] as const), rated = setItemRating(pinned.board, source.id, rating);
  expect(defaultCardRating('reject', rated.items.at(-1)?.rating)).toBe(rating);
  const limit = 2 + r.int(20);
  let stack: WorkspaceUndoEntry[] = [];
  for (let i = 0; i < 32; i++) stack = pushUndoEntry(stack, { kind: 'stroke-op', boardId: r.pick([before.id, other.id]) }, limit);
  const selected = [...stack].reverse().find(e => e.kind === 'stroke-op' && e.boardId === before.id) ?? null;
  expect(stack).toHaveLength(limit);
  const undo = popUndoForBoard(stack, before.id);
  expect(undo.entry).toBe(selected); expect(undo.nextStack).toEqual(stack.filter(e => e !== selected));
});

property('a failed settings write rolls back a promotion before a queued retry', 0xdab1e, async r => {
  const board = generatedBoard(r), item = { ...canvasItemToInboxItem(r.pick(board.items)), id: 'new-slip' };
  const path = `Storyboard/${board.slug}.storyboard.md`, { pane, host, files } = memoryVault(path, board, [item]);
  const adapter = pane(); await adapter.loadWorkspace();
  const original = files.get(path), write = host.saveSettings;
  host.saveSettings = async () => { throw Error('write failed'); };
  await expect(adapter.promoteInbox(item.id, board.id, r.pos(), r.pos())).rejects.toThrow(/write failed/);
  expect(files.get(path)).toBe(original); expect(host.getSettings().inbox).toEqual([item]);
  host.saveSettings = write;
  const pinned = await adapter.promoteInbox(item.id, board.id, r.pos(), r.pos());
  expect(pinned.inbox).toEqual([]); expect(pinned.board.items.filter(i => i.id === item.id)).toHaveLength(1);
  expect(parseBoardFromMarkdown(files.get(path)!)).toMatchObject({ ok: true, board: pinned.board });
});

property('keyboard events belong to the focused Obsidian pane and respect consumed events', 0xca73, r => {
  const shell = document.createElement('div'), sibling = document.createElement('div');
  const tag = r.pick(['input','textarea','select','button'] as const);
  const inside = document.createElement(tag), outside = document.createElement('input');
  shell.append(inside); sibling.append(outside); document.body.append(shell, sibling);
  try {
    const active = r.int(2) ? inside : outside; active.focus();
    const event = new KeyboardEvent('keydown', { key: r.pick(['Escape','p','i','Enter','a']), bubbles: true, cancelable: true });
    const target = r.pick([inside, outside, document.body]); target.dispatchEvent(event);
    const owner = target === document.body ? active.parentElement : target.parentElement;
    expect(isEventOwnedByShell(shell, event)).toBe(owner === shell);
    expect(isEventOwnedByShell(sibling, event)).toBe(owner === sibling);
    expect(isEditingTarget(inside)).toBe(tag !== 'button'); event.preventDefault();
    expect(isEventOwnedByShell(shell, event) || isEventOwnedByShell(sibling, event)).toBe(false);
  } finally { shell.remove(); sibling.remove(); }
});
