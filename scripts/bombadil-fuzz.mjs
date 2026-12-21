// node scripts/bombadil-fuzz.mjs --seeds 6 --steps 100 --artifact-dir proof/bombadil
// Seeds are 1-based. Only generation draws from the monkey's PRNG. A trace is plain JSON.
// The dev server runs in a temporary copy. Reports count generated steps only,
// including the failing step, and exclude all delta-debugging replays.
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs, stripVTControlCharacters } from 'node:util';
import { chromium } from 'playwright-core';

const ROOT = resolve(import.meta.dirname, '..');
const CONTENT = join(ROOT, 'content');
const VIEWPORT = { width: 1440, height: 900 };

function options(args) {
  const { values } = parseArgs({ args, options: {
    seeds: { type: 'string', default: '5' },
    steps: { type: 'string', default: '100' },
    port: { type: 'string', default: '5181' },
    'artifact-dir': { type: 'string', default: 'proof/bombadil' },
  } });
  function integer(name, max = Number.MAX_SAFE_INTEGER) {
    const value = Number(values[name]);
    if (!Number.isSafeInteger(value) || value < 1 || value > max) {
      throw new Error(`--${name} must be an integer from 1 to ${max}`);
    }
    return value;
  }
  return {
    seeds: integer('seeds', 0xffffffff), steps: integer('steps'), port: integer('port', 65535),
    artifactDir: resolve(values['artifact-dir']),
  };
}

async function prepareArtifacts(dir) {
  // Resolve symlinks in the existing prefix before creating anything.
  let parent = dir;
  const content = await realpath(CONTENT);
  while (true) {
    try {
      const path = await realpath(parent);
      if (path === content || path.startsWith(content + sep)) {
        throw new Error('Choose an --artifact-dir outside content/');
      }
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      parent = dirname(parent);
    }
  }
  await mkdir(dir, { recursive: true });
}

async function writeArtifact(path, data) {
  // Replace an existing report atomically, including if it was a symlink.
  const scratch = await mkdtemp(join(dirname(path), '.writing-'));
  try {
    const file = join(scratch, 'artifact');
    await writeFile(file, Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2) + '\n');
    await rename(file, path);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

// Vite's real localStoryboardPlugin resolves content/ relative to its root. Give it
// its own project so even SIGKILL or a second writer cannot damage the user's files.
async function withSnapshot(run) {
  const temp = await mkdtemp(join(await realpath(tmpdir()), 'storyboard-bombadil-'));
  const backup = join(temp, 'clean');
  const root = join(temp, 'app');
  const content = join(root, 'content');
  const copy = { recursive: true, preserveTimestamps: true, verbatimSymlinks: true };
  async function restore() {
    // Overlay copying alone leaves newly created boards, assets and temp files behind.
    await rm(content, { recursive: true, force: true });
    await cp(backup, content, copy);
  }
  try {
    await cp(CONTENT, backup, copy);
    await mkdir(join(root, 'node_modules'), { recursive: true });
    for (const file of ['index.html', 'src', 'public', 'package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.ts']) {
      await cp(join(ROOT, file), join(root, file), copy);
    }
    // Keep Vite's cache private. Font CSS references assets that must be inside the served root.
    for (const name of await readdir(join(ROOT, 'node_modules'))) {
      if (name.startsWith('.') && name !== '.bin') continue;
      const src = join(ROOT, 'node_modules', name);
      const dest = join(root, 'node_modules', name);
      if (name === '@fontsource') await cp(src, dest, copy);
      else await symlink(src, dest, 'dir');
    }
    try {
      return await run({ root, restore });
    } finally {
      await restore();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

// Each replay gets a new repository queue as well as a new browser context.
// Terminate the npx process group, including Vite and any unfinished URL captures,
// before another restore. Never connect to an existing service on a busy port.
async function withVite(root, port, run) {
  const url = `http://127.0.0.1:${port}/`;
  const child = spawn('npx', ['vite', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  let timer;
  try {
    await new Promise((ready, reject) => {
      let log = '';
      timer = setTimeout(() => reject(new Error(`Vite startup timeout\n${log}`)), 30_000);
      child.once('error', reject);
      child.once('exit', code => reject(new Error(`Vite exited (${code})\n${log}`)));
      function read(chunk) {
        log = (log + chunk).slice(-8000);
        if (stripVTControlCharacters(log).includes(url)) ready();
      }
      child.stdout.on('data', read);
      child.stderr.on('data', read);
    });
    clearTimeout(timer);
    return await run(url);
  } finally {
    clearTimeout(timer);
    if (child.pid) {
      const stop = signal => {
        try { process.kill(-child.pid, signal); }
        catch (error) { if (error.code !== 'ESRCH') throw error; }
      };
      stop('SIGTERM');
      const force = setTimeout(() => stop('SIGKILL'), 3000);
      await closed;
      clearTimeout(force);
    }
  }
}

function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Synchronous browser-side checks. Keep variable measurements separate from
// the failure identity used by ddmin.
function checkDom() {
  const one = selector => document.querySelector(selector);
  const all = selector => Array.from(document.querySelectorAll(selector));
  const count = selector => document.querySelectorAll(selector).length;
  const fail = (name, detail, evidence) => ({ name, detail, evidence });
  const shell = one('.sb-app-shell');
  if (!shell) return fail('no-white-screen', 'Missing .sb-app-shell');
  const { width, height } = shell.getBoundingClientRect();
  if (!(width > 200 && height > 200)) {
    return fail('no-white-screen', 'Undersized .sb-app-shell', { width, height });
  }
  if (!one('.sb-hose-nav-overlay')) return fail('no-white-screen', 'Missing .sb-hose-nav-overlay');

  const overlays = {
    evidence: '[data-evidence-drawer]', note: '[data-note-inspector]',
    inbox: '[data-inbox-panel]', 'new-board': '.sb-newboard-popover',
  };
  const mounted = [];
  for (const [kind, selector] of Object.entries({ ...overlays, lightbox: '[data-image-lightbox]' })) {
    const n = count(selector);
    if (n > 1) return fail('no-duplicate-or-overlapping-overlays', 'Duplicate ' + selector, { count: n });
    if (n && kind !== 'lightbox') mounted.push(kind);
  }
  if (mounted.length > 1) return fail('no-duplicate-or-overlapping-overlays', mounted.join(' + '));
  const actual = mounted[0] ?? 'none';
  if (shell.dataset.overlay !== actual) {
    return fail('overlay-attr-matches-dom', `data-overlay=${shell.dataset.overlay}, DOM=${actual}`);
  }
  const stage = one('.sb-canvas-stage');
  if (actual !== 'none' && !(stage?.inert || stage?.hasAttribute('inert'))) {
    return fail('overlay-attr-matches-dom', `Canvas not inert under ${actual}`);
  }

  const seen = new Set();
  const invalid = /NaN|Infinity/i;
  for (const node of all('[data-node-wrapper]')) {
    const id = node.dataset.nodeWrapper;
    if (seen.has(id)) return fail('no-duplicate-node-ids', id);
    seen.add(id);
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    const raw = node.getAttribute('style') ?? '';
    for (const prop of ['left', 'top', 'width']) {
      const inline = raw.match(new RegExp('(?:^|;)\\s*' + prop + '\\s*:([^;]*)', 'i'))?.[1];
      const bad = invalid.exec([inline, node.style[prop], style[prop], rect[prop]].join(' '));
      if (bad || !Number.isFinite(rect[prop])) {
        return fail('no-nan-geometry', `Node ${id} ${prop} = ${bad?.[0] ?? rect[prop]}`, { raw, computed: style[prop] });
      }
    }
  }
  for (const world of all('.sb-world')) {
    const raw = world.getAttribute('style') ?? '';
    const transform = getComputedStyle(world).transform;
    const inline = raw.match(/\btransform\s*:([^;]*)/i)?.[1];
    const bad = invalid.exec([inline, world.style.transform, transform].join(' '));
    if (bad) {
      return fail('no-nan-geometry', '.sb-world transform contains ' + bad[0], { raw, transform });
    }
  }
  for (const selector of ['.sb-edges-svg path[d]', '.sb-strokes-svg path[d]']) {
    for (const path of all(selector)) {
      const d = path.getAttribute('d');
      const bad = invalid.exec(d);
      if (bad) {
        const id = path.closest('[data-edge-id], [data-stroke-id]')?.dataset;
        return fail('no-nan-geometry', `${selector} ${id?.edgeId ?? id?.strokeId ?? ''} contains ${bad[0]}`, { d });
      }
    }
  }

  const dragging = [];
  if (count('[data-inbox-drag-ghost]')) dragging.push('inbox ghost');
  if (shell.dataset.inboxDragging === 'true') dragging.push('inboxDragging');
  if (count('.sb-node-pos.is-dragging')) dragging.push('dragging node');
  if (dragging.length) return fail('no-stuck-drag-state', dragging.join(', '));
  if (window.__xss === 1) return fail('no-xss', 'window.__xss === 1');

  if (actual === 'none') {
    for (const el of all('.sb-hose-nav-overlay, .sb-toolbar')) {
      const { left, top, right, bottom } = el.getBoundingClientRect();
      const sides = [];
      if (left < -2) sides.push('left');
      if (top < -2) sides.push('top');
      if (right > innerWidth + 2) sides.push('right');
      if (bottom > innerHeight + 2) sides.push('bottom');
      if (sides.length) {
        return fail('chrome-in-viewport', `${el.className} outside ${sides.join(', ')}`,
          { left, top, right, bottom, innerWidth, innerHeight });
      }
    }
  }
  return null;
}

// A browser snapshot for the generator. Index the unfiltered DOM so nth(index)
// still identifies the intended element when only part of the board is in view.
function inventory() {
  const one = selector => document.querySelector(selector);
  const all = selector => Array.from(document.querySelectorAll(selector));
  const count = selector => document.querySelectorAll(selector).length;
  const overlay = one('.sb-app-shell')?.dataset.overlay;
  const tabs = all('.sb-board-tab[data-board-tab-slug]').map(el => el.dataset.boardTabSlug);
  const common = { overlay, tabs, activeTab: one('.sb-board-tab[data-board-tab-slug].is-active')?.dataset.boardTabSlug };
  const zoomButtons = scope => all(scope + ' .sb-zoom-dock-group button:enabled')
    .map(button => button.getAttribute('aria-label'));
  if (overlay === 'evidence') return {
    ...common, lightbox: !!one('[data-image-lightbox]'), images: count('.sb-tear-plate'),
    paragraphs: count('[data-clip-para]'), categories: count('.sb-cat-btn'),
    zoomButtons: zoomButtons(one('[data-image-lightbox]') ? '[data-image-lightbox]' : '.sb-fan-dock'),
    editing: document.activeElement?.matches('textarea,input'),
  };
  if (overlay === 'note') return {
    ...common, zoomButtons: zoomButtons('[data-note-inspector]'),
    linked: !!one('.sb-note-link'), ai: !!one('[data-note-kind="ai"]'),
    editor: !!one('[data-note-inspector] textarea'),
  };
  if (overlay === 'inbox') return {
    ...common, items: count('[data-inbox-item].is-draggable'),
    panel: one('[data-inbox-panel]').getBoundingClientRect().toJSON(),
  };
  if (overlay === 'new-board') return common;

  // Use a hit-test instead of Playwright's :visible, which includes cards
  // entirely off screen or obscured by another card. Avoid embedded buttons.
  function targets(selector, card = false) {
    return all(selector).flatMap((el, index) => {
      if (el.matches(':disabled') || el.closest('[inert]') || !el.checkVisibility()) return [];
      const r = el.getBoundingClientRect();
      const left = Math.max(0, r.left), right = Math.min(innerWidth, r.right);
      const top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom);
      if (right - left < 4 || bottom - top < 4) return [];
      for (const [fx, fy] of [[.5, .5], [.25, .25], [.75, .75], [.25, .75], [.75, .25]]) {
        const x = Math.round(left + (right - left) * fx);
        const y = Math.round(top + (bottom - top) * fy);
        const hit = document.elementFromPoint(x, y);
        if (!hit || !el.contains(hit) || (card && hit.closest('button,a,input'))) continue;
        const target = { selector, index, x, y };
        // Prefer stable node identity after earlier deletions are pruned.
        // Promoted captures get a new UUID on every run, so keep their ordinal.
        const id = el.dataset.nodeId;
        if (card && id && !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) target.id = id;
        if (!card) target.label = el.getAttribute('aria-label');
        const del = el.querySelector('[data-source-peel], [data-note-peel]');
        if (del) {
          const box = del.getBoundingClientRect();
          const center = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          target.deletable = !!center && el.contains(center);
        }
        return [target];
      }
      return [];
    });
  }
  const background = [];
  for (let y = 96; y < innerHeight - 104; y += 84) {
    for (let x = 64; x < innerWidth - 48; x += 114) {
      if (document.elementFromPoint(x, y)?.matches('[data-canvas-bg]')) background.push({ x, y });
    }
  }
  return {
    ...common, background,
    cards: ['.sb-source-card', '.sb-ai-note', '.sb-judgment-note'].flatMap(s => targets(s, true)),
    tools: targets('.sb-tool-btn'), zoom: targets('.sb-zoom-pill button'),
    select: !!one('.sb-canvas-stage.tool-select'), confirm: !!one('.sb-board-del-confirm'),
    canDelete: !!one('.sb-board-del-btn:enabled'), renaming: !!one('.sb-title-input'),
  };
}

const WEIRD = ['', '   ', '../../evil', '🔥🚀 <img src=x onerror="window.__xss=1">', 'x'.repeat(100)];
const TEXT = [...WEIRD, '🖍️🧑🏽‍🚀\n第二行', '\u202eمرحبا שלום\u202c', '#a,#a, ,🔥,測試'];
const URLS = ['javascript:alert(1)', 'not-a-url', '   ', 'https://example.invalid/x'];
const KEYS = ['Escape', 'Meta+z', 'Meta+0', '1', '2', '3', '[', ']', 'i', 'f', 'a', 'p', 'o', 'r', 'l', 'e', 'k', 'v', 'h'];
const SKETCH = ['Redline pen', 'Sketch circle', 'Sketch box', 'Sketch arrow', 'Eraser'];
const DELETE = {
  '.sb-source-card': '[data-source-peel]', '.sb-ai-note': '[data-note-peel]', '.sb-judgment-note': '[data-note-peel]',
};
const click = (selector, index = 0) => ({ op: 'click', selector, index });
const press = key => ({ op: 'press', key });
const fill = (selector, text) => ({ op: 'fill', selector, text });
const target = ({ selector, index, id }) => id ? { selector, id } : { selector, index };
const action = (type, ...ops) => ({ type, ops });
const tap = point => ({ op: 'tap', point });

function generate(ui, random) {
  const int = (min, max) => min + Math.floor(random() * (max - min + 1));
  const pick = values => values[int(0, values.length - 1)];
  const choose = choices => pick(choices.filter(Boolean))();
  const chance = probability => random() < probability;
  const burst = values => {
    const result = [];
    const length = int(3, 5);
    for (let i = 0; i < length; i++) {
      const next = pick(values.filter(v => v !== result.at(-1)));
      result.push(next);
    }
    return result;
  };
  const keyboard = () => action('keyboard-storm', ...(chance(.35) ? burst(KEYS) : [pick(KEYS)]).map(press));
  const board = () => {
    const index = int(0, ui.tabs.length - 1);
    const tab = click(`.sb-board-tab[data-board-tab-slug="${ui.tabs[index]}"]`);
    if (ui.tabs.length === 1 || chance(.62)) return action('switch-board-tab', tab);
    const left = index > 0 && (index === ui.tabs.length - 1 || chance(.5));
    return action('switch-board-tab', tab, press(left ? 'Alt+ArrowLeft' : 'Alt+ArrowRight'));
  };
  const newBoard = () => action('new-board-chaos',
    ...(ui.overlay === 'new-board' ? [] : [click('.sb-board-tab.add-tab')]),
    fill('.sb-newboard-popover input', pick(WEIRD)), press(chance(.7) ? 'Enter' : 'Escape'));
  const zoom = scope => click(`${scope} .sb-zoom-dock-group button[aria-label="${pick(ui.zoomButtons)}"]`);

  if (ui.overlay === 'new-board') return chance(.5) ? action('new-board-chaos', press('Escape')) : newBoard();
  if (ui.overlay === 'evidence') {
    const drawer = (...ops) => action('drawer-chaos', ...ops);
    const source = click('[data-deck-tab="source"]');
    const cuts = click('[data-deck-tab="cuts"]');
    if (ui.lightbox) return choose([
      ui.zoomButtons.length && (() => drawer(zoom('[data-image-lightbox]'))), () => drawer(click('.sb-image-toggle')),
      () => drawer(click('[data-image-lightbox] .sb-inspector-close')), () => drawer(press('Escape')),
    ]);
    const rapid = (selector, count) => drawer(...burst(Array.from({ length: count }, (_, i) => i))
      .map(i => ({ ...click(selector, i), rapid: true })));
    return choose([
      () => ui.editing || chance(.5) ? rapid('[data-deck-tab]', 3) : drawer(...burst(['1', '2', '3']).map(press)),
      () => rapid('.sb-verdict-btn', 3),
      ui.categories > 1 && (() => rapid('.sb-cat-btn', ui.categories)),
      ui.paragraphs && (() => drawer(source, click('[data-clip-para]', int(0, ui.paragraphs - 1)))),
      ui.paragraphs && (() => drawer(click('.sb-fan-hose-slot hose-button'))),
      ui.images && (() => drawer(source, click('.sb-tear-plate', int(0, ui.images - 1)))),
      ui.zoomButtons.length && (() => drawer(zoom('.sb-fan-dock'))),
      () => drawer(cuts, fill('input[aria-label="Tags"]', pick(TEXT)), press('Enter')),
      () => drawer(cuts, fill('textarea[aria-label="Margin thoughts"]', pick(TEXT))),
      () => drawer(source, click('[data-source-remove]')),
      () => drawer(click('.sb-icon-close')), () => drawer(press('Escape')), keyboard,
    ]);
  }
  if (ui.overlay === 'note') {
    const note = (...ops) => action('note-inspector-chaos', ...ops);
    const edit = click('button[aria-label="Edit AI commentary"]');
    const save = click('[aria-label="Save AI commentary"]');
    const cancel = click('[aria-label="Cancel editing"]');
    const type = () => fill('[data-note-inspector] textarea', pick(TEXT));
    return choose([
      () => note(...(ui.editor ? [] : [edit]), type()),
      ui.ai && (() => note(...(ui.editor ? [] : [edit]), type(), chance(.65) ? save : cancel)),
      ui.ai && ui.editor && (() => note(pick([save, cancel]))),
      ui.zoomButtons.length && (() => note(zoom('[data-note-inspector]'))),
      ui.linked && (() => note(click('.sb-note-link'))),
      () => note(click('.sb-note-locate')), () => note(click('[data-note-inspector] [data-note-plunger]')),
      () => note(press('Escape')),
    ]);
  }
  if (ui.overlay === 'inbox') {
    const inbox = (...ops) => action('inbox-chaos', ...ops);
    const submit = () => {
      const url = pick(URLS);
      return inbox(fill('#sb-url-input', url), url.trim() ? click('.sb-pocket-add') : press('Enter'));
    };
    const drag = back => {
      const p = ui.panel;
      const to = back
        ? { x: Math.round(p.left + p.width / 2), y: Math.round(p.top + 40) }
        : { x: int(Math.ceil(p.right + 40), VIEWPORT.width - 80), y: int(100, VIEWPORT.height - 110) };
      return inbox({ op: 'drag', from: { selector: '[data-inbox-item] .sb-pocket-body', index: int(0, ui.items - 1) },
        to, back });
    };
    return choose([
      submit, submit, ui.items && (() => drag(false)), ui.items && (() => drag(true)),
      ui.items && (() => inbox(click('[data-inbox-item] .sb-pocket-pin', int(0, ui.items - 1)))),
      () => inbox(press('Escape')), ui.tabs.length && board,
    ]);
  }

  const { cards, tools, background } = ui;
  const clicks = (type, selector) => {
    const list = cards.filter(card => card.selector === selector);
    return list.length && (() => action(type, tap(target(pick(list)))));
  };
  const drag = () => {
    const from = pick(cards);
    const onto = cards.length > 1 && chance(.45);
    const destination = onto
      ? { to: target(pick(cards.filter(c => c !== from))) }
      : { dx: int(45, 250) * pick([-1, 1]), dy: int(-165, 165) };
    return action('drag-card', { op: 'drag', from: target(from), ...destination });
  };
  const deletable = cards.filter(c => c.deletable);
  const remove = () => {
    const card = target(pick(deletable));
    return action('delete-card-and-undo', { op: 'hover', point: card },
      { op: 'activate-peel', selector: DELETE[card.selector], parent: card }, ...(chance(.65) ? [press('Meta+z')] : []));
  };
  const removeBoard = () => {
    const ops = ui.confirm ? [] : [click('.sb-board-del-btn')];
    if (ui.confirm || chance(.65)) ops.push(click(pick(['.sb-board-del-confirm', '.sb-board-del-cancel'])));
    return action('delete-board-chaos', ...ops);
  };
  const controls = [...tools, ...ui.zoom];
  const rapid = () => {
    // Save both screen positions before the first click can mount an overlay.
    const pool = [...cards, ...controls];
    const first = pick(pool);
    return action('double-click-rapid', tap(first), { ...tap(pick(pool.filter(p => p !== first))), afterMs: 20 });
  };
  const storm = () => {
    const points = burst(controls);
    const undo = tools.find(button => button.label?.startsWith('Undo'));
    if (undo && chance(.35)) points.push(undo);
    return action('toolbar-tool-storm', ...points.map(tap));
  };
  const sketch = () => {
    const tool = pick(SKETCH);
    const from = { x: int(90, 1080), y: int(130, 590) };
    const to = { x: from.x + int(60, 245), y: from.y + int(40, 195) };
    const ops = [click('.sb-tool-btn[aria-label="Select and drag"]'),
      click(`.sb-tool-btn[aria-label="${tool}"]`), { op: 'drag', from, to }];
    if (tool !== 'Eraser' && chance(.35)) {
      ops.push(click('.sb-tool-btn[aria-label="Eraser"]'), { op: 'drag', from: to, to: from });
    }
    return action('canvas-sketch-and-erase', ...ops);
  };
  const wheel = () => {
    const point = pick(background);
    const wheels = Array.from({ length: int(3, 6) }, () => ({ op: 'wheel', dy: pick([-100, -32, 32, 100]) }));
    return action('wheel-zoom-storm', tap(point), ...wheels, tap(point));
  };
  const select = () => action('keyboard-storm', press('v'));
  return choose([
    clicks('click-source-card', '.sb-source-card'), clicks('click-ai-note', '.sb-ai-note'),
    clicks('click-pink-note', '.sb-judgment-note'), ui.select && cards.length && drag,
    cards.length + controls.length >= 2 && rapid, deletable.length && remove,
    ui.tabs.length && board, newBoard,
    () => action('rename-workspace-chaos', ...(ui.renaming ? [] : [click('.sb-title-trigger')]),
      fill('.sb-title-input', pick(WEIRD)), press(chance(.7) ? 'Enter' : 'Escape')),
    ui.tabs.length && (() => action('toggle-published', click('.sb-pub-toggle'))),
    (ui.canDelete || ui.confirm) && removeBoard,
    controls.length >= 2 && storm, tools.length && sketch, background.length && wheel,
    tools.length && (() => action('add-margin-note', chance(.5)
      ? click('.sb-tool-btn[aria-label="Add margin note"]') : press('Meta+n'))),
    tools.length && (() => action('keyboard-storm', press('i'))),
    keyboard, keyboard, !ui.select && select, !ui.select && select,
    !cards.length && ui.select && (() => action('keyboard-storm', press('Meta+0'))),
  ]);
}

// Keep application exceptions separate from Playwright failures. Only consume a
// browser-generated resource log paired with the exact invalid-URL response.
function monitor(page, url) {
  const errors = [];
  const validations = [];
  const pending = new Set();
  const capture = new URL('/__local/inbox/capture-url', url).href;
  page.on('request', request => {
    if (request.url().startsWith(url + '__local/') || request.url().startsWith(url + 'content/assets/')) {
      pending.add(request);
    }
  });
  page.on('requestfinished', request => pending.delete(request));
  page.on('requestfailed', request => pending.delete(request));
  page.on('response', response => {
    if (response.url() !== capture || response.status() !== 400) return;
    const request = response.request();
    if (request.method() !== 'POST') return;
    const invalid = URLS.some(input => !input.startsWith('https:') &&
      request.postData() === JSON.stringify({ url: input.trim() }));
    if (invalid) validations.push(response.json().then(body => body?.error === 'Invalid HTTP URL', () => false));
  });
  page.on('pageerror', error => {
    errors.push({ name: 'no-page-error', detail: String(error), stack: error.stack });
  });
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const detail = message.text();
    const location = message.location();
    const network = location.url === capture && message.args().length === 0 &&
      /^Failed to load resource: the server responded with a status of 400(?: \(Bad Request\))?$/.test(detail);
    errors.push({ name: 'no-react-or-console-error', detail, location, network });
  });
  return {
    async check() {
      const dom = await page.evaluate(checkDom);
      while (errors.length) {
        const { network, ...error } = errors.shift();
        if (network && await validations.shift()) continue;
        return error;
      }
      return dom;
    },
    async settle(previousTab) {
      // Catch React updates and queued local writes before choosing the next action.
      // No waiting between members of a rapid burst.
      const deadline = Date.now() + 35_000;
      let currentTab;
      do {
        currentTab = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => {
          resolve(document.querySelector('.sb-board-tab[data-board-tab-slug].is-active')?.dataset.boardTabSlug);
        })));
        if (pending.size && Date.now() > deadline) throw new Error('Local API did not settle');
      } while (pending.size);
      // A new board gets a second opening frame after 70ms. Wait for that
      // and its assets before hit-testing cards for the next descriptor.
      if (previousTab && currentTab && currentTab !== previousTab) {
        await delay(80);
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
      }
      return this.check();
    },
  };
}

function locator(page, op) {
  const scope = op.parent ? locator(page, op.parent) : page;
  if (op.id) return scope.locator(`${op.selector}[data-node-id="${op.id}"]`);
  return scope.locator(op.selector).nth(op.index ?? 0);
}

async function position(page, ui, ref) {
  if (ref.x !== undefined) return ref;
  if (Object.hasOwn(DELETE, ref.selector)) {
    return ui.cards?.find(c => c.selector === ref.selector && (ref.id ? c.id === ref.id : c.index === ref.index));
  }
  const el = locator(page, ref);
  if (!await el.count()) return;
  if (!ref.rapid) await el.scrollIntoViewIfNeeded();
  const box = await el.boundingBox();
  if (box && box.width && box.height) return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// A deleted prerequisite can make a target unavailable. Stop that descriptor
// without substituting a random target or treating a timeout as a product bug.
async function execute(page, ui, op) {
  switch (op.op) {
    case 'press':
      await page.keyboard.press(op.key);
      break;
    case 'activate-peel':
    case 'fill':
    case 'click': {
      const el = locator(page, op);
      if (!await el.count() || !await el.isVisible() || !await el.isEnabled()) return false;
      // A pointer click only grabs the corner. Enter activates the keyboard removal path.
      if (op.op === 'activate-peel') await el.press('Enter');
      else if (op.op === 'fill') await el.fill(op.text);
      else if (op.rapid) {
        const point = await position(page, ui, op);
        if (!point) return false;
        await page.mouse.click(point.x, point.y);
      } else await el.click();
      break;
    }
    case 'hover':
    case 'tap': {
      const point = await position(page, ui, op.point);
      if (!point) return false;
      if (op.op === 'hover') await page.mouse.move(point.x, point.y);
      else await page.mouse.click(point.x, point.y);
      break;
    }
    case 'drag': {
      const from = await position(page, ui, op.from);
      if (!from) return false;
      const to = op.to ? await position(page, ui, op.to) : {
        x: Math.max(2, Math.min(VIEWPORT.width - 2, from.x + op.dx)),
        y: Math.max(2, Math.min(VIEWPORT.height - 2, from.y + op.dy)),
      };
      if (!to) return false;
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      try {
        if (op.back) await page.mouse.move(VIEWPORT.width / 2, from.y, { steps: 6 });
        await page.mouse.move(to.x, to.y, { steps: 10 });
      } finally {
        await page.mouse.up();
      }
      break;
    }
    case 'wheel':
      await page.keyboard.down('Control');
      try {
        await page.mouse.wheel(0, op.dy);
      } finally {
        await page.keyboard.up('Control');
      }
      break;
    default:
      throw new Error('Unknown trace operation ' + op.op);
  }
  return true;
}

async function play(page, url, { seed, steps, replay, signal }) {
  const watch = monitor(page, url);
  const random = replay ? null : mulberry32(seed);
  const trace = [];
  let skipped = 0;
  page.setDefaultTimeout(900);
  // Keep application randomness independent from generation. Wall-clock timers
  // (including debounced saves) still run normally with a fixed Date.
  await page.addInitScript({ content: `Math.random = (${mulberry32.toString()})(${seed});` });
  await page.clock.setFixedTime(new Date('2026-01-01T12:00:00Z'));
  await page.goto(url, { waitUntil: 'networkidle', timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  let violation = await watch.check();
  const length = replay?.length ?? steps;
  for (let i = 0; !violation && i < length; i++) {
    signal.throwIfAborted();
    const ui = await page.evaluate(inventory);
    const step = replay ? replay[i] : generate(ui, random);
    const executed = { ...step, ops: [] };
    trace.push(executed);
    let previous = 0;
    for (const op of step.ops) {
      if (op.afterMs) await delay(Math.max(0, op.afterMs - (performance.now() - previous)));
      executed.ops.push(op);
      let performed;
      try {
        performed = await execute(page, ui, op);
      } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
        performed = false;
      }
      previous = performance.now();
      // Also check intermediate clicks/keys of compound actions. Pointer gestures
      // are indivisible until mouse.up(), so an active drag is never a violation.
      violation = await watch.check();
      if (violation) break;
      if (!performed) {
        skipped++;
        break;
      }
    }
    if (!violation) violation = await watch.settle(ui.activeTab);
  }
  if (!violation) {
    // The last note or tag edit may still have a 380ms board save scheduled.
    await delay(430);
    violation = await watch.settle();
  }
  return { trace, violation, skipped };
}

async function trial(workspace, browser, config) {
  config.signal.throwIfAborted();
  await workspace.restore();
  return withVite(workspace.root, config.port, async url => {
    const context = await browser.newContext({
      viewport: VIEWPORT, reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'UTC',
    });
    try {
      const page = await context.newPage();
      const result = await play(page, url, config);
      if (result.violation && !config.replay) {
        await writeArtifact(config.screenshot, await page.screenshot({ type: 'png', timeout: 10_000 }));
      }
      return result;
    } finally {
      await context.close();
    }
  });
}

function sameViolation(expected, actual) {
  if (!actual || expected.name !== actual.name || expected.detail !== actual.detail) return false;
  if (expected.name === 'no-page-error') return expected.stack?.split('\n')[1] === actual.stack?.split('\n')[1];
  if (expected.name === 'no-react-or-console-error') {
    const a = expected.location, b = actual.location;
    return a.url === b.url && a.lineNumber === b.lineNumber && a.columnNumber === b.columnNumber;
  }
  return true;
}

// Test complements at increasing granularity. Restart the singleton sweep
// whenever it succeeds: a later deletion may make an earlier step dispensable.
async function ddmin(trace, reproduces) {
  let current = trace;
  let n = 2;
  while (current.length > 5 && n < current.length) {
    const size = Math.ceil(current.length / n);
    let reduced = false;
    for (let i = 0; i < current.length; i += size) {
      const candidate = [...current.slice(0, i), ...current.slice(i + size)];
      if (await reproduces(candidate)) {
        current = candidate;
        n = Math.max(2, n - 1);
        reduced = true;
        break;
      }
    }
    if (!reduced) n = Math.min(current.length, 2 * n);
  }
  for (let i = 0; i < current.length;) {
    const candidate = [...current.slice(0, i), ...current.slice(i + 1)];
    if (await reproduces(candidate)) {
      current = candidate;
      i = 0;
    } else i++;
  }
  return current;
}

async function shrink(result, replay) {
  let trials = 0;
  const reproduces = async candidate => {
    trials++;
    return sameViolation(result.violation, (await replay(candidate)).violation);
  };
  const minimal = await ddmin(result.trace, reproduces);
  // A timing-dependent original failure must never be advertised as a verified reproducer.
  const reproduced = await reproduces(minimal);
  return {
    trials, reproduced, minimalSteps: reproduced ? minimal : null,
    // Fraction of original actions eliminated, 0 = unchanged.
    shrinkRatio: reproduced ? (result.trace.length - minimal.length) / Math.max(1, result.trace.length) : null,
  };
}

async function fuzz(config, runTrial) {
  const summary = {
    seedsRun: 0, totalStepsExecuted: 0, totalActionsByType: {}, skippedActions: 0,
    violationsFound: 0, shrunkReproducers: [], failures: [],
  };
  for (let seed = 1; seed <= config.seeds; seed++) {
    const base = join(config.artifactDir, `seed-${seed}-failure`);
    const settings = { ...config, seed, screenshot: base + '.png' };
    const result = await runTrial(settings);
    summary.seedsRun++;
    summary.totalStepsExecuted += result.trace.length;
    summary.skippedActions += result.skipped;
    for (const { type } of result.trace) {
      summary.totalActionsByType[type] = (summary.totalActionsByType[type] ?? 0) + 1;
    }
    if (!result.violation) continue;

    summary.violationsFound++;
    const failure = {
      seed, failedAtStep: result.trace.length, violation: result.violation,
      screenshot: settings.screenshot, report: base + '.json',
    };
    const report = { ...failure, steps: result.trace };
    await writeArtifact(failure.report, report);
    console.error(`Seed ${seed}, step ${failure.failedAtStep}: ${failure.violation.name}. Shrinking...`);
    const reduced = await shrink(result, replay => runTrial({ ...settings, replay }));
    await writeArtifact(failure.report, { ...report, ...reduced });
    summary.failures.push({ ...failure, reproduced: reduced.reproduced });
    if (reduced.reproduced) summary.shrunkReproducers.push({ ...failure, ...reduced });
  }
  summary.exitCode = summary.violationsFound ? 1 : 0;
  await writeArtifact(join(config.artifactDir, 'summary.json'), summary);
  return summary;
}

async function main() {
  const config = options(process.argv.slice(2));
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error('Fuzzing interrupted'));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, interrupt);
  try {
    const summary = await withSnapshot(async workspace => {
      await prepareArtifacts(config.artifactDir);
      controller.signal.throwIfAborted();
      const browser = await chromium.launch({
        channel: 'chrome', headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
      });
      try {
        return await fuzz({ ...config, signal: controller.signal }, settings => trial(workspace, browser, settings));
      } finally {
        await browser.close();
      }
    });
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = summary.exitCode;
  } finally {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(signal, interrupt);
  }
}

export { checkDom, ddmin, fuzz, generate, inventory, monitor, mulberry32, options, play, shrink, withSnapshot, withVite };

if (import.meta.main) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
