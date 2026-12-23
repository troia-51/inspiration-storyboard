#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { hash, randomUUID } from 'node:crypto';
import fs, { readFileSync as bytes } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs, stripVTControlCharacters } from 'node:util';
const string = { type: 'string' };
const { values: args } = parseArgs({ options: {
  mode: { ...string, default: 'all' }, 'out-dir': string, help: { type: 'boolean' },
  'local-port': { ...string, default: '5174' }, 'public-port': { ...string, default: '4173' },
} });
if (args.help) {
  console.log('Usage: verify-live.mjs [--mode=all|local|public|obsidian|bench] [--out-dir=<path>]\n' +
    '  [--local-port=5174] [--public-port=4173]\nDefaults to all modes and a new temporary directory.');
  process.exit(0);
}
const root = fs.realpathSync.native(resolve(import.meta.dirname, '../../../..')), content = join(root, 'content');
const read = file => bytes(file).toString(), json = file => JSON.parse(read(file));
const report = { mode: args.mode, checks: {}, errors: [], ok: false };
const controller = new AbortController(), { signal } = controller;
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => controller.abort(new Error(sig)));
async function check(name, run) {
  report.checks[name] = { ok: false };
  const details = await run();
  report.checks[name] = { ok: true, details }; return details;
}
function safeDir(path, allowLink = true) {
  const dir = resolve(path), parent = dirname(dir);
  const target = parent === dir ? dir : join(safeDir(parent), basename(dir));
  assert.notEqual(target.toLowerCase(), content.toLowerCase(), 'Output inside content/');
  assert.notEqual(basename(target).toLowerCase(), '.obsidian', 'Unsafe output directory');
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (allowLink && stat?.isSymbolicLink()) return safeDir(fs.realpathSync.native(target));
  if (stat) assert(stat.isDirectory(), 'Expected directory: ' + target);
  else fs.mkdirSync(target);
  assert(!fs.lstatSync(join(target, '.obsidian'), { throwIfNoEntry: false }), 'Output inside Obsidian vault');
  return target;
}
function entries(dir, map = name => name) {
  assert(fs.lstatSync(dir).isDirectory(), dir);
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map(e => {
    const file = join(e.parentPath, e.name), stat = fs.lstatSync(file);
    assert(stat.isDirectory() || (stat.isFile() && stat.nlink === 1), 'Unsafe entry ' + file);
    return map(relative(dir, file), file, stat);
  });
}
const snapshot = dir => new Map(entries(dir, (name, file, stat) =>
  [name, stat.isDirectory() ? null : stat.mode + ':' + hash('sha256', bytes(file))]));
assert(fs.lstatSync(content).isDirectory());
assert(args['out-dir'] === undefined || args['out-dir'].trim(), '--out-dir must not be empty');
const tmp = safeDir(tmpdir()), temp = name => fs.mkdtempSync(join(tmp, 'storyboard-' + name + '-'));
const out = args['out-dir'] === undefined ? temp('results') : safeDir(args['out-dir']);
const removeTemp = dir => fs.rmSync(dir, { recursive: true, force: true });
async function localMode() {
  const before = snapshot(content), backup = report.backup = temp('backup');
  const copy = { recursive: true, preserveTimestamps: true };
  fs.cpSync(content, backup, copy); assert.deepEqual(snapshot(backup), before);
  try { await serve('local', local); } finally {
    await check('local.restore', () => {
      assert.deepEqual(snapshot(backup), before);
      const after = snapshot(content);
      for (const name of [...after.keys()].sort().reverse()) {
        const directory = after.get(name) === null;
        if (!before.has(name) || directory !== (before.get(name) === null))
          (directory ? fs.rmdirSync : fs.unlinkSync)(join(content, name));
      }
      for (const [name, digest] of before) if (after.get(name) !== digest)
        fs.cpSync(join(backup, name), join(content, name), copy);
      assert.deepEqual(snapshot(content), before);
      removeTemp(backup); delete report.backup; return { differences: 0 };
    });
  }
}
// Never probe a port until our own strict-port Vite process announces it.
async function node(args, url, task) {
  signal.throwIfAborted();
  const ready = Promise.withResolvers(), closed = Promise.withResolvers();
  let output = '', serving = false, stopping = false, kill;
  const child = execFile(process.execPath, args, { cwd: root, env: { ...process.env, TMPDIR: tmp } }, (error, stdout) => {
    clearTimeout(kill); closed.resolve();
    const failure = error || Error('Unexpected exit of ' + args[0]);
    if (serving && !stopping) controller.abort(failure);
    if (error || url || stopping) ready.reject(failure); else ready.resolve(stdout);
  });
  if (url) child.stdout.on('data', chunk => {
    output += chunk;
    serving = stripVTControlCharacters(output).replace(/\s+/g, ' ').includes('Local: ' + url);
    if (serving && !stopping) ready.resolve();
  });
  function stop() {
    if (stopping || !child.pid || child.exitCode !== null || child.signalCode !== null) return;
    stopping = true; child.kill('SIGTERM');
    kill = setTimeout(() => child.kill('SIGKILL'), 2500);
  }
  signal.addEventListener('abort', stop);
  const timer = setTimeout(stop, url ? 30000 : 180000);
  try {
    const result = await ready.promise;
    clearTimeout(timer); signal.throwIfAborted();
    return url ? await task(url) : result;
  } finally {
    clearTimeout(timer); signal.removeEventListener('abort', stop);
    stop(); await closed.promise;
  }
}
function serve(mode, run) {
  const port = String(Number(args[mode + '-port']));
  return node(['node_modules/vite/bin/vite.js', ...(mode === 'public' ? ['preview'] : []),
    '--host', '127.0.0.1', '--port', port, '--strictPort'], 'http://127.0.0.1:' + port + '/', run);
}
const stage = '.sb-canvas-stage', keys = '.sb-toolbar .sb-tool-btn.has-shortcut .sb-tool-key';
const drawer = '[data-evidence-drawer]', inspector = '[data-note-inspector]', board = 'agent-spec-debate';
const boards = '/__local/boards', inbox = '/__local/inbox/', capture = inbox + 'capture-url';
let page, expectedCapture400 = 0;
const $ = s => page.locator(s), click = s => $(s).click(), key = k => page.keyboard.press(k);
const show = s => $(s).waitFor(), gone = s => $(s).waitFor({ state: 'detached' });
const count = async (s, n = 0) => assert.equal(await $(s).count(), n, s);
const attr = (s, name) => $(s).getAttribute(name), focus = () => $('.sb-app-shell').focus();
const escape = async s => { await key('Escape'); await gone(s); };
const tool = async (k, name) => { await key(k); await show(stage + '.tool-' + name); };
const card = id => '[data-node-id="' + id + '"]', named = name => click('[aria-label="' + name + '"]');
const badRequest = 'Failed to load resource: the server responded with a status of 400 (Bad Request)';
async function visit(url, run, mobile = false) {
  signal.throwIfAborted();
  const { chromium } = await import('playwright-core');
  const opts = { headless: true, handleSIGINT: false, handleSIGTERM: false };
  const executablePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const browser = await chromium.launch({ ...opts, executablePath }).catch(() => chromium.launch(opts));
  let closing;
  const close = () => closing ??= browser.close().catch(e => report.errors.push(String(e)));
  signal.addEventListener('abort', close);
  try {
    signal.throwIfAborted();
    const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
    page = await browser.newPage({ viewport, hasTouch: mobile });
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => report.errors.push(String(e)));
    page.on('console', msg => {
      if (msg.type() !== 'error') return;
      if (expectedCapture400 && !msg.args().length && msg.location().url === new URL(capture, url).href &&
          msg.text() === badRequest) {
        expectedCapture400--; return;
      }
      report.errors.push(msg.text() + ' ' + msg.location().url);
    });
    await page.goto(url, { waitUntil: 'networkidle' });
    await run(); await page.waitForLoadState('networkidle');
  } finally {
    signal.removeEventListener('abort', close); await close();
    expectedCapture400 = 0;
  }
  assert.deepEqual(report.errors, []);
}
async function response(method, path, status, action, match = () => true) {
  const target = new URL(path, page.url()).href;
  const [res] = await Promise.all([page.waitForResponse(r => r.url() === target &&
    r.request().method() === method && match(r.request())), action()]);
  assert.equal(res.status(), status, path);
  if (status !== 204) return res.json();
}
const center = s => $(s).boundingBox().then(({ x, y, width, height }) => [x + width / 2, y + height / 2]);
async function drag(start, points, pending) {
  await page.mouse.move(...start); await page.mouse.down();
  for (const point of points) await page.mouse.move(...point, { steps: 12 });
  if (pending) await show(pending);
  await page.mouse.up();
}
const move = (s, dx, dy) => center(s).then(([x, y]) => drag([x, y], [[x + dx, y + dy]]));
const labelled = async s => assert(await $(s).evaluateAll(els => els.length > 0 && els.every(el =>
  !el.matches('[aria-label],[title],[data-tip]') && el.getAttribute('aria-labelledby')?.trim()
    .split(/\s+/).every(id => document.getElementById(id)?.textContent.trim()))), s);
const clickPath = async s => page.mouse.click(...await $(s).evaluate(path => {
  for (const fraction of [0.5, 0.46, 0.54, 0.4, 0.6]) {
    const p = path.getPointAtLength(path.getTotalLength() * fraction).matrixTransform(path.getScreenCTM());
    if (document.elementFromPoint(p.x, p.y) === path) return [p.x, p.y];
  }
  throw Error('Path midpoint obscured');
}));
async function fit() {
  const tab = '[data-board-tab-slug="' + board + '"]';
  await click(tab); await show(tab + '[aria-current="page"]');
  await page.evaluate(() => document.fonts.ready);
  await click('.sb-zoom-val'); await focus();
}
const flows = {};
flows['wavy-hose-nav'] = async () => {
  const heading = $('.sb-title-trigger .sb-title-text');
  for (const title of ['Live ' + process.pid, await heading.textContent()]) {
    await named('Rename workspace'); await $('.sb-title-input').fill(title);
    await response('PUT', '/__local/site', 200, () => key('Enter'));
    await page.reload({ waitUntil: 'networkidle' });
    assert.deepEqual(await Promise.all([heading.textContent(), page.title()]), [title, title]);
  }
  await named('New board'); await $('[aria-label="New board title"]').fill('Verify ' + process.pid);
  const draft = await response('POST', boards, 201, () => named('Create draft board'));
  const tab = '[data-board-tab-slug="' + draft.slug + '"]', endpoint = boards + '/' + draft.id;
  const menu = name => $(tab).click({ button: 'right' }).then(() => click(`.sb-hose-ctx-menu [aria-label="${name}"]`));
  const trash = async () => {
    await menu('Move board to Trash');
    await response('DELETE', endpoint, 204, () => click('.sb-hose-ctx-btn.is-danger.is-armed')); await gone(tab);
  };
  await show(tab + ' .sb-draft-tag');
  assert.equal((await response('PUT', endpoint, 200, () => menu('Mark Public'))).published, true);
  await gone(tab + ' .sb-draft-tag');
  await menu('Rename board'); await $('[aria-label="Rename board title"]').fill('Renamed');
  await response('PUT', endpoint, 200, () => click('.sb-hose-ctx-rename [type=submit]'));
  await trash(); await response('POST', boards, 201, () => key('Meta+z'));
  assert.equal(await $(tab + ' .sb-station-title').textContent(), 'Renamed');
  await trash();
};
flows['canvas-dashed-peel'] = async () => {
  await fit(); await count(keys, 14);
  assert.equal(await $('.sb-tool-connect-dashed .sb-tool-key').textContent(), '⇧A');
  await count('.sb-minimap-box,.sb-corner-orb,.sb-studio-drawer');
  await labelled('[data-source-peel]'); await labelled('[data-note-peel]');
  const oldCount = await $('[data-edge-id]').count();
  await tool('Shift+A', 'connect-dashed'); await click(card('guide')); await click(card('reply'));
  const group = $('[data-edge-id]').nth(oldCount); await group.locator('.sb-edge-path.is-dashed').waitFor();
  await count('[data-edge-id]', oldCount + 1);
  const edge = '[data-edge-id="' + await group.getAttribute('data-edge-id') + '"]';
  await count('marker'); await tool('Escape', 'select');
  await clickPath(edge + ' [data-edge-hit]');
  for (const style of [':not(.is-dashed)', '.is-dashed']) {
    await click(edge + ' [data-edge-style-toggle]'); await show(edge + ' .sb-edge-path' + style);
  }
  await focus(); await key('Enter'); await $('.sb-edge-input').fill('Live'); await key('Enter');
  assert.equal(await $(edge + ' .sb-edge-pill').evaluate(el => getComputedStyle(el).fontSize), '28.5px');
  await focus(); await key('Backspace'); await gone(edge);
};
flows['sketch-rect-resize-eraser'] = async () => {
  const { x: left, y: top, width } = await $(stage).boundingBox(), x = left + width - 235, y = top + 140;
  await tool('r', 'rect'); await click('[data-ink="navy"]'); await drag([x, y], [[x + 125, y + 84]]);
  await show(stage + '.tool-select'); await show('[data-stroke-selection-box]');
  const id = await attr('[data-stroke-selection-box]', 'data-stroke-selection-box');
  const rect = '[data-stroke-kind="rect"][data-stroke-id="' + id + '"]', original = await attr(rect, 'd');
  assert.match(original, /C/); assert.equal(await attr(rect, 'stroke'), '#26246e');
  await count('[data-stroke-resize-handle]', 8); await move('[data-stroke-resize-handle="se"]', 40, 38);
  assert.notEqual(await attr(rect, 'd'), original);
  const box = await $(rect).boundingBox(), mid = box.x + box.width / 2;
  assert(box.width > 145 && box.height > 100);
  for (const [key, name, dimmed] of [['p', 'pen', 0], ['t', 'text', 1], ['e', 'erase', 1]]) {
    await tool(key, name); await count('.sb-ink-group.is-dimmed', dimmed);
  }
  await drag([mid, box.y - 25], [[mid, box.y + 30]], rect + '.is-pending-erase');
  await gone(rect); await key('Meta+z'); await show(rect);
  await tool('Escape', 'select');
  await clickPath(`[data-stroke-hit="${id}"]`); await show(`[data-stroke-selection-box="${id}"]`);
  await key('Backspace'); await gone(rect);
};
flows['canvas-free-text'] = async () => {
  const editor = '[data-free-text-editor="true"]', selected = '[data-free-text-id][data-selected="true"]';
  const { width } = await $(stage).boundingBox(), text = 'Verify\nLive';
  await tool('t', 'text'); await $(stage).click({ position: { x: width - 235, y: 180 } });
  await show(stage + '.tool-select'); await show(editor); await labelled(editor);
  await $(editor).fill(text); await $(stage).click({ position: { x: width - 80, y: 350 } });
  await show(selected); await count(selected + ' [data-resize-corner]', 4);
  const id = await attr(selected, 'data-free-text-id'), size = Number(await attr(selected, 'data-font-size'));
  const item = '[data-free-text-id="' + id + '"]';
  const saved = await response('PUT', boards + '/' + board, 200,
    () => move(selected + ' [data-resize-corner="se"]', 52, 32),
    req => req.postDataJSON().texts?.some(t => t.id === id && t.text === text && t.fontSize > size));
  const next = Number(await attr(item, 'data-font-size'));
  assert(next > size); assert.equal(saved.texts.find(t => t.id === id).fontSize, next);
  await page.reload({ waitUntil: 'networkidle' }); await fit();
  assert.equal(Number(await attr(item, 'data-font-size')), next);
  assert.equal(await $(item + ' .sb-free-text-content').textContent(), text);
  await click(item); await focus(); await key('Backspace'); await gone(item);
  await key('Meta+z'); await show(item); await key('Meta+Shift+z'); await gone(item);
};
flows['canvas-lasso'] = async () => {
  await fit();
  const nav = await $('.sb-hose-nav-overlay').boundingBox(), frame = '[data-lasso-selection-box="true"]';
  const id = await $('[data-node-wrapper]:not([data-pinned])').evaluateAll((nodes, right) => nodes.find(el => {
    const r = el.getBoundingClientRect();
    return r.left > Math.max(right + 16, innerWidth / 2) && r.right < innerWidth - 16 &&
      r.top > 20 && r.bottom < innerHeight - 110;
  })?.dataset.nodeWrapper, nav.x + nav.width);
  assert(id, 'No unobstructed lasso target');
  const node = '[data-node-wrapper="' + id + '"]', position = () => $(node).evaluate(el => el.style.left);
  const start = await position(), { x, y, width, height } = await $(node).boundingBox();
  const a = x - 7, b = y - 7, c = x + width + 7, d = y + height + 7;
  await tool('s', 'lasso'); await drag([a, b], [[c, b], [c, d], [a, d], [a, b]]);
  await show(frame); await show(node + '[data-lasso-selected="true"]');
  await count(frame + '[title],' + frame + '[aria-label]');
  await move(frame, 38, 22); assert.notEqual(await position(), start);
  await escape(frame); await show(stage + '.tool-lasso');
  await tool('Escape', 'select');
  await key('Meta+z'); assert.equal(await position(), start);
};
flows['evidence-drawer'] = async () => {
  const source = $('.sb-source-card').first(), old = await source.getAttribute('data-verdict');
  const front = name => show('[data-deck-card="' + name + '"][data-pos="0"]');
  await source.click(); await show(drawer); await count('[data-deck-card]', 3); await front('source');
  await count('.sb-fan-dock.is-minimal', 1);
  await count('.sb-fan-deck-tabs,.sb-fan-verdict-group,.sb-cat-picker');
  await key('2'); await front('ai'); await count('hose-rating');
  await key('3'); await front('cuts'); await key('1'); await front('source');
  const image = $('.sb-tear-plate').first();
  if (await image.count()) {
    await image.click(); await show('[data-image-lightbox]'); await escape('[data-image-lightbox]'); await show(drawer);
  }
  const cuts = '[data-deck-card="cuts"] [data-cutout-card]', before = await $(cuts).count();
  await $('[data-clip-para]').first().click(); await key('3'); await front('cuts'); await count(cuts, before + 1);
  await click(drawer + ' .sb-modal-plunger'); await escape(drawer);
  const verdict = await source.getAttribute('data-verdict');
  assert.equal(verdict, old === 'none' ? 'keep' : 'none');
  if (verdict === 'keep') assert.equal(await source.getAttribute('data-pinned'), 'true');
};
flows['note-inspector'] = async () => {
  await click(card('pink-poteto')); await show(inspector + '[data-note-kind="judgment"]');
  await show('.sb-note-inspector-input:focus'); await key('Meta+=');
  assert.equal(await $(inspector + ' .sb-zoom-reset').textContent(), '115%');
  const old = await attr(inspector, 'data-verdict'); await click(inspector + ' [data-note-plunger]');
  assert.notEqual(await attr(inspector, 'data-verdict'), old); await escape(inspector);
  await $('[data-card-kind="ai-note"]').first().click(); await show(inspector + ' dl.sb-note-breakdown');
  await count(inspector + ' textarea'); await named('Edit AI commentary'); await show(inspector + ' textarea');
  await named('Cancel editing'); await gone(inspector + ' textarea');
  await named('Open linked card'); await gone(inspector); await show(drawer); await escape(drawer);
};
async function workspace(url) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
  const res = await fetch(new URL('/__local/workspace', url), { redirect: 'error', signal: deadline });
  assert.equal(res.status, 200);
  const state = await res.json(); assert.equal(state.mode, 'local'); return state;
}
flows['inbox-capture-and-silent-refresh'] = async () => {
  const panel = '[data-inbox-panel]', input = $('#sb-url-input'), invalid = 'not-a-valid-url';
  const row = id => '[data-inbox-item="' + id + '"]';
  await key('i'); await show(panel); await show('#sb-url-input:focus');
  await input.fill(invalid);
  const failure = await response('POST', capture, 400, () => {
    expectedCapture400 = 1; return key('Enter');
  }, req => isDeepStrictEqual(req.postDataJSON(), { url: invalid }));
  await show('.sb-pocket-error[role="alert"]'); assert.equal(failure.error, 'Invalid HTTP URL');
  assert.equal(await input.inputValue(), invalid); await input.fill('');
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const { id } = await response('POST', inbox + 'paste-image', 201, () =>
    $(panel + ' input[type=file]').setInputFiles({ name: 'verify.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }));
  await $(row(id)).hover();
  const { x, y, width } = await $(stage).boundingBox(), start = await center(row(id));
  await response('POST', inbox + id + '/promote', 200, () =>
    drag(start, [[x + width - 225, y + 245]], '[data-inbox-drag-ghost]'));
  await gone(panel); await $(card(id)).hover();
  const distance = Math.max(200, (await $(card(id)).boundingBox()).width);
  await response('POST', boards + '/' + board + '/demote', 200,
    () => move(card(id) + ' [data-source-peel]', -0.8 * distance, 5));
  await gone(card(id)); await key('i'); await click(row(id) + ' .sb-pocket-rm');
  await response('DELETE', inbox + id, 204, () => click(row(id) + ' [data-inbox-confirm-delete]'));
  await gone(row(id));
  const item = { id: randomUUID(), url: 'https://notes.granola.ai/d/verify-smoke', sourceKind: 'other',
    title: 'Granola Initial', notes: '', tags: [], createdAt: new Date().toISOString() };
  const state = await workspace(page.url()), promote = inbox + item.id + '/promote';
  const content = 'Granola refreshed paragraph', calls = [];
  const routes = [
    ['**' + capture, route => route.fulfill({ status: 201, json: item })],
    ['**' + promote, route => {
      const { x, y, boardId } = route.request().postDataJSON(), b = state.boards.find(b => b.id === boardId);
      const pin = { ...item, x, y, width: 380, verdict: 'none' };
      return route.fulfill({ json: { board: { ...b, items: [...b.items, pin] }, inbox: state.inbox } });
    }],
    ['**/__local/refetch-url', route => {
      calls.push(route.request().postDataJSON().url);
      return route.fulfill({ json: { ...item, title: 'Granola Updated', articleData: { content, mediaAssets: [] } } });
    }],
  ];
  try {
    for (const [pattern, handler] of routes) await page.route(pattern, handler);
    await input.fill(item.url); await response('POST', capture, 201, () => key('Enter'));
    await response('POST', promote, 200, () => click(row(item.id) + ' .sb-pocket-pin')); await gone(panel);
    for (let n = 0; n < 2; n++) {
      await click(card(item.id)); await show(drawer);
      await $(drawer + ' .sb-tear-prose').getByText(content, { exact: true }).waitFor();
      assert.equal(await $('.sb-tear-title').textContent(), 'Granola Updated');
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.deepEqual(calls, [item.url]); await escape(drawer);
    }
    return { refetches: calls.length };
  } finally {
    for (const [pattern, handler] of routes) {
      try { await page.unroute(pattern, handler); } catch (e) { report.errors.push(String(e)); }
    }
  }
};
async function local(url) {
  await check('local.doctor', async () => ({ mode: (await workspace(url)).mode }));
  await check('local.prove-it-ui', async () => {
    const proof = safeDir(join(out, 'prove-it-ui'), false); entries(proof);
    const rows = JSON.parse(await node(['scripts/prove-it-ui.mjs', url, proof]));
    assert.deepEqual(rows.map(r => r.viewport), ['desktop-1440', 'laptop-1024', 'narrow-820']);
    for (const r of rows) {
      assert.deepEqual(r.issues, []); assert.equal(r.consoleErrorsCount, 0);
      if (r.viewport !== 'narrow-820') assert.deepEqual(r.inboxOverlap, { ox: 0, oy: 0 });
    }
    return rows;
  });
  await visit(url, async () => { for (const [name, run] of Object.entries(flows)) await check('local.' + name, run); });
}
async function artifacts() {
  const dist = join(root, 'dist'), file = join(dist, 'public-data.json'), assets = join(dist, 'content/assets');
  const hint = 'Missing or stale public build. Run npm run build first.';
  if (!fs.existsSync(file)) throw Error(hint);
  if (!fs.existsSync(assets) || !fs.existsSync(join(dist, 'index.html'))) throw Error(hint);
  const { buildPublicSnapshot } = await import('../../../../src/core/publishFilter.ts');
  class PublicBuildError extends Error {}
  function check(ok, reason) { if (!ok) throw new PublicBuildError(reason); }
  try {
    const stamp = fs.statSync(file).mtimeMs, refs = new Set();
    for (const name of fs.globSync(['index.html', 'vite.config.ts', 'package*.json', 'src/**/*', 'public/**/*'], { cwd: root })) {
      const stat = fs.statSync(join(root, name));
      if (stat.isFile()) check(stat.mtimeMs <= stamp, 'A source file is newer than public-data.json. ' + hint);
    }
    const docs = fs.globSync('boards/*.json', { cwd: content }).sort().map(name => json(join(content, name)));
    const { snapshot: expected, referencedAssets } = buildPublicSnapshot(json(join(content, 'site.json')), docs);
    const data = JSON.parse(read(file), (_, v) => {
      if (typeof v === 'string' && /^\/?content\/assets\/[^/]+$/.test(v)) refs.add(basename(v));
      return v;
    });
    check(data.mode === 'public', 'Expected public mode.');
    check(isDeepStrictEqual(data.inbox, []), 'Public inbox must be empty.');
    check(data.boards.length && data.boards.every(b => b.published === true), 'Public boards are empty or contain unpublished boards.');
    const items = data.boards.flatMap(b => b.items);
    check(items.every(i => !('vaultLink' in i)), 'Public items contain vaultLink.');
    check(isDeepStrictEqual(data, JSON.parse(JSON.stringify(expected))), 'Public snapshot mismatch.');
    const names = referencedAssets.map(path => basename(path));
    check(isDeepStrictEqual([...refs].sort(), names), 'Public asset references mismatch.');
    check(isDeepStrictEqual(entries(assets).sort(), names), 'Public asset list mismatch.');
    for (const name of refs) check(bytes(join(assets, name)).equals(bytes(join(content, 'assets', name))), 'Public asset bytes mismatch.');
    return { total: items.length, query: items[0].title.slice(0, 36), keptCount: items.filter(i => i.verdict === 'keep').length };
  } catch (error) {
    if (error instanceof PublicBuildError) throw error;
    throw Error('Could not verify public build data.'); // Never log JSON parse errors or diffs containing private content.
  }
}
async function mobile({ total, query, keptCount: n }) {
  await show('[data-mobile-stream]');
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const cards = $('.sb-source-card'), search = $('.sb-mobile-search'), kept = $('[aria-label="Show kept cards only"]');
  await count('.sb-source-card', total); await search.fill(query);
  assert(await cards.count() > 0 && await cards.count() < total);
  await search.fill(''); await count('.sb-source-card', total);
  await kept.tap(); assert(n > 0 && n < total); await count('.sb-source-card', n);
  await count('.sb-source-card:not([data-verdict="keep"])'); await kept.tap();
  for (const [target, overlay] of [[cards, drawer], [$('[data-card-kind="ai-note"]'), inspector]]) {
    await target.first().tap(); await show(overlay);
    assert.equal(await $(overlay).locator('[data-verdict-plunger],[data-source-remove],[data-note-remove],textarea').count(), 0);
    await escape(overlay);
  }
}
async function publicMode() {
  const items = await check('public.artifact-isolation', artifacts);
  await serve('public', async url => {
    await check('public.desktop-readonly', () => visit(url, async () => {
      await show('.sb-toolbar'); await count('.sb-station-more,.sb-board-tab.add-tab,.sb-draft-tag,.sb-tool-inbox,.sb-ink-group');
      assert.deepEqual(await $(keys).allTextContents(), ['V', 'H', 'F']);
    }));
    await check('public.mobile-stream-390', () => visit(url, () => mobile(items), true));
  });
}
async function obsidian() {
  const dist = join(root, 'dist-obsidian'), id = 'inspiration-storyboard';
  const hint = 'Missing dist-obsidian build. Run npm run build:obsidian first.';
  assert(fs.statSync(dist, { throwIfNoEntry: false })?.isDirectory(), hint);
  for (const name of ['main.js', 'styles.css', 'manifest.json']) assert(fs.statSync(join(dist, name), { throwIfNoEntry: false })?.isFile(), hint);
  const ui = join(dist, 'rubber-hose-ui');
  assert(fs.lstatSync(ui, { throwIfNoEntry: false })?.isDirectory() && entries(ui).length, hint);
  const vault = temp('vault'), config = join(vault, '.obsidian');
  try {
    fs.mkdirSync(config);
    const data = join(config, 'plugins', id, 'data.json'), install = () => node(['scripts/install-obsidian-vault.mjs', vault]);
    await install(); fs.writeFileSync(data, JSON.stringify({ ...json(data), verifyCustom: 'preserved' }));
    await install(); assert.equal(json(data).verifyCustom, 'preserved');
    assert.equal(json(join(config, 'community-plugins.json')).filter(x => x === id).length, 1);
    const files = fs.globSync('Storyboard/*.storyboard.md', { cwd: vault }); assert(files.length);
    for (const file of files) {
      const md = read(join(vault, file));
      assert.match(md, /^storyboard-plugin: parsed$/m); assert.match(md, /^schema-version: 1$/m);
      assert(md.includes('%%\n## Board Data'));
    }
    return { boards: files.length };
  } finally { removeTemp(vault); }
}
async function bench() {
  const { build } = await import('esbuild'), file = join(out, randomUUID() + '.mjs');
  try {
    await build({ entryPoints: [join(root, 'tests/core-performance.bench.ts')], bundle: true, platform: 'node',
      format: 'esm', outfile: file });
    const rows = (await node([file])).trim().split(/\r?\n/).map(line => JSON.parse(line));
    return ['making-of-storyboard', 'stress'].map(board => {
      const row = rows.find(r => r.board === board && r.name === 'openBoardCore');
      assert(row && [row.us, row.operations, row.check].every(Number.isFinite), board);
      return row;
    });
  } finally { fs.rmSync(file, { force: true }); }
}
try {
  for (const port of [args['local-port'], args['public-port']]) assert(/^\d+$/.test(port) && +port > 0 && +port <= 65535);
  const modes = { public: publicMode, local: localMode,
    obsidian: () => check('obsidian.install', obsidian), bench: () => check('bench.openBoardCore', bench) };
  assert(args.mode === 'all' || Object.hasOwn(modes, args.mode), 'Unknown mode');
  for (const run of args.mode === 'all' ? Object.values(modes) : [modes[args.mode]]) {
    await run(); signal.throwIfAborted();
  }
  report.ok = true;
} catch (error) {
  report.error = (signal.reason ?? error).stack || String(error); console.error(report.error);
} finally {
  const file = join(out, 'report.json'), draft = join(out, randomUUID() + '.tmp');
  fs.writeFileSync(draft, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  fs.renameSync(draft, file); console.log(file);
  process.exitCode = report.ok ? 0 : 1;
}
