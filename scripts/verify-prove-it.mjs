import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { chromium } from 'playwright-core';

const ROOT = process.cwd();
const PROOF_DIR = join(ROOT, 'proof');
const DEV_PORT = 5178;
const PREVIEW_PORT = 4178;

function startServer(port, ...command) {
  const args = ['vite', ...command, '--host', '127.0.0.1', '--port', String(port), '--strictPort'];
  return new Promise((resolve, reject) => {
    const proc = spawn('npx', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    const timer = setTimeout(() => {
      proc.kill('SIGTERM');
      reject(new Error(`Server timeout (${args.join(' ')}):\n${log}`));
    }, 20_000);

    const onChunk = chunk => {
      log += chunk.toString();
      // A failed bind also logs the port number. Wait for Vite's actual listening URL.
      if (stripVTControlCharacters(log).includes(`http://127.0.0.1:${port}/`)) {
        clearTimeout(timer);
        resolve(proc);
      }
    };
    proc.stdout.on('data', onChunk);
    proc.stderr.on('data', onChunk);
    proc.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    proc.on('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code}):\n${log}`));
    });
  });
}

async function checkRemovedControls(page) {
  for (const selector of ['.sb-minimap-box', '.sb-corner-orb', '.sb-studio-drawer']) {
    assert.equal(await page.locator(selector).count(), 0, `Unexpected ${selector} on ${page.url()}`);
  }
}

const hoseControls = [
  'hose-button', 'hose-toggle', 'hose-tabs', 'hose-toast', 'hose-tooltip',
  'hose-checkbox', 'hose-slider', 'hose-rating', 'hose-progress',
];

async function checkHoseRegistry(page) {
  const missing = await page.evaluate(tags => tags.filter(tag => !customElements.get(tag)), hoseControls);
  assert.deepEqual(missing, [], `Unregistered Rubber Hose controls on ${page.url()}: ${missing.join(', ')}`);
}

async function addMarginNote(page, button) {
  const before = await page.locator('.sb-judgment-note').count();
  await button.click();
  // The toast host is always mounted. Its live message distinguishes this reaction from a previous save.
  const reaction = await page.waitForFunction(({ before, tags }) => {
    if (!document.querySelector('.sb-app-shell')) throw new Error('App unmounted while adding a Margin Note');
    if (document.querySelectorAll('.sb-judgment-note').length !== before + 1) return false;
    const dock = document.querySelector('.sb-hose-toast-dock');
    const toast = dock?.querySelector('hose-toast')?.shadowRoot;
    if (!toast) return false;
    const pops = dock.querySelectorAll('.sb-hose-mascot-pop');
    if (toast.querySelector('button.up')) {
      if (pops.length) throw new Error('Overlapping Margin Note reactions');
      const message = toast.querySelector('[role="status"]')?.textContent;
      return message && { kind: 'toast', message };
    }
    if (pops.length !== 1) return false;
    const kind = pops[0].dataset.mascotKind;
    const actor = pops[0].querySelector('.sb-hose-mascot-actor > :only-child');
    if (!actor?.ready || !actor.checkVisibility({ checkOpacity: true })) return false;
    if (actor.localName !== 'hose-' + kind || !tags.includes(actor.localName) || ['toast', 'tabs'].includes(kind)) {
      throw new Error(`Unexpected Margin Note actor ${actor.localName} for ${kind}`);
    }
    return { kind };
  }, { before, tags: hoseControls }, { timeout: 5000 });
  return reaction.jsonValue();
}

async function center(locator) {
  const box = await locator.boundingBox();
  assert.ok(box && box.width && box.height, `Missing text body: ${locator}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function dragFromText(page, id, selector, { dx = 0, dy = 0, onto }) {
  const wrapper = page.locator(`[data-node-wrapper="${id}"]`);
  // Canvas coordinates distinguish moving the node from panning the whole board.
  const position = () => wrapper.evaluate(el => [el.offsetLeft, el.offsetTop]);
  const before = await position();
  const { x, y } = await center(wrapper.locator(selector));
  const end = onto ? await center(onto) : { x: x + dx, y: y + dy };
  const selection = () => page.evaluate(() => window.getSelection().toString());

  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    await page.mouse.move(end.x, end.y, { steps: 12 });
    assert.equal(await selection(), '', `${id} selected text during drag`);
  } finally {
    await page.mouse.up();
  }
  await page.locator(`[data-node-wrapper="${id}"].is-dragging`).waitFor({ state: 'detached' });
  assert.notDeepEqual(await position(), before, `${id} did not move after release`);
  assert.equal(await selection(), '', `${id} left text selected`);
  assert.equal(await page.locator('[data-evidence-drawer]').count(), 0, `${id} drag opened EvidenceDrawer`);
  assert.equal(await page.locator('[data-note-inspector]').count(), 0, `${id} drag opened NoteInspector`);
}

async function checkCardInteractions(page) {
  const sourceCardId = await page.evaluate(() => {
    const wrappers = Array.from(document.querySelectorAll('[data-node-wrapper]'));
    const preferred = wrappers.find(w => w.getAttribute('data-node-wrapper') === 'spec' && w.querySelector('.x-card-text'));
    if (preferred) return 'spec';
    const fallback = wrappers.find(w => w.querySelector('.x-card-text'));
    return fallback ? fallback.getAttribute('data-node-wrapper') : null;
  });
  assert.ok(sourceCardId, 'Expected at least one source card with .x-card-text');
  await dragFromText(page, sourceCardId, '.x-card-text', { dx: -48, dy: 12 });
  await dragFromText(page, 'guide-read', '.sb-ai-prose', { dx: 48, dy: 12 });
  await page.locator('[data-node-id="guide-read"] .sb-ai-prose').click();
  const inspector = page.locator('[data-note-inspector]');
  await inspector.locator('.sb-note-breakdown').waitFor();
  assert.equal(await inspector.locator('textarea').count(), 0, 'AI notes must open in reading mode');
  await inspector.getByRole('button', { name: 'Zoom in', exact: true }).click();
  assert.equal(await inspector.locator('.sb-zoom-reset').textContent(), '115%');
  await page.keyboard.press('Escape');
  await inspector.waitFor({ state: 'detached' });

  const note = page.locator('[data-node-id="pink-poteto"] .sb-judgment-input');
  const focused = () => note.evaluate(el => document.activeElement === el);
  assert.equal(await focused(), false, 'Expected an unfocused judgment note');
  await dragFromText(page, 'pink-poteto', '.sb-judgment-input', { dx: 120, dy: 0 });
  assert.equal(await focused(), false, 'Dragging focused the judgment note');

  // Unfocused textareas pass pointer events through to the note, so use a real mouse click.
  const { x, y } = await center(note);
  await page.mouse.click(x, y);
  const editor = inspector.locator('.sb-note-inspector-input');
  await editor.waitFor();
  assert.ok(await editor.evaluate(el => document.activeElement === el), 'Expected focus inside NoteInspector');
  const original = await note.inputValue();
  const typed = 'Verified edit';
  await page.keyboard.type(typed);
  await page.keyboard.press('Escape');
  await inspector.waitFor({ state: 'detached' });
  assert.equal(await focused(), false, 'Escape did not blur the judgment note');
  const edited = await note.inputValue();
  assert.ok(edited !== original && edited.includes(typed), 'Judgment note edit was lost on Escape');

  const edges = page.locator('.sb-edge-group');
  const before = await edges.count();
  await dragFromText(page, 'pink-poteto', '.sb-judgment-input', {
    onto: page.locator('[data-node-id="reply"] .x-card-text'),
  });
  assert.equal(await edges.count(), before + 1, 'Dropping the blurred note on a parent did not link it');
  assert.equal(await focused(), false, 'Dropping a note returned it to edit mode');
}

async function checkWorkspaceRename(page) {
  const title = `Storyboard verification ${Date.now()}`;
  await page.getByRole('button', { name: 'Rename workspace', exact: true }).click();
  const input = page.getByRole('textbox', { name: 'Workspace title', exact: true });
  await input.fill(title);
  const [saved] = await Promise.all([
    page.waitForResponse(res => res.request().method() === 'PUT' && new URL(res.url()).pathname === '/__local/site'),
    input.press('Enter'),
  ]);
  assert.equal(saved.status(), 200, 'Workspace rename failed');
  await page.reload({ waitUntil: 'networkidle' });
  const displayed = await page.locator('.sb-ws-title').textContent();
  assert.equal(displayed.trim(), title, 'Workspace title did not survive reload');
  assert.equal(await page.title(), title, 'document.title did not survive reload');
}

async function checkRound12BoardOrderAndArrows(page) {
  // 1. Verify hand-drawn arrowheads (zero rigid SVG markers)
  const arrowAudit = await page.evaluate(() => {
    const markers = document.querySelectorAll('marker, #sb-arrow-head').length;
    const heads = Array.from(document.querySelectorAll('.sb-edge-arrowhead'));
    const paths = Array.from(document.querySelectorAll('.sb-edge-path'));
    const hasMarkerEnd = paths.some(p => p.hasAttribute('marker-end'));
    const validWings = heads.every(h => {
      const d = h.getAttribute('d') || '';
      const cs = getComputedStyle(h);
      return /^M .+ Q .+ M .+ Q .+/.test(d) && cs.fill === 'none' && cs.strokeLinecap === 'round';
    });
    return { markers, headCount: heads.length, pathCount: paths.length, hasMarkerEnd, validWings };
  });
  assert.equal(arrowAudit.markers, 0, 'Found forbidden rigid SVG <marker>');
  assert.equal(arrowAudit.hasMarkerEnd, false, 'Found forbidden marker-end attribute on edge path');
  assert.ok(arrowAudit.headCount > 0 && arrowAudit.headCount === arrowAudit.pathCount, `Expected hand-drawn arrowhead per edge, got ${JSON.stringify(arrowAudit)}`);
  assert.equal(arrowAudit.validWings, true, 'Expected open rounded quadratic wing paths on all arrowheads');

  // 2. Verify top-bar drag-to-reorder persists and changes the default opening board on reload
  const initialSlugs = await page.locator('[data-board-tab-slug]').evaluateAll(els =>
    els.map(el => el.getAttribute('data-board-tab-slug')),
  );
  assert.ok(initialSlugs.length >= 2, 'Expected at least 2 boards to verify tab reordering');
  const firstTab = page.locator('[data-board-tab-slug]').nth(0);
  const secondTab = page.locator('[data-board-tab-slug]').nth(1);
  const firstBox = await firstTab.boundingBox();
  const secondBox = await secondTab.boundingBox();
  assert.ok(firstBox && secondBox, 'Expected visible board tabs');

  const [savedOrder] = await Promise.all([
    page.waitForResponse(res => res.request().method() === 'PUT' && new URL(res.url()).pathname === '/__local/site'),
    (async () => {
      await page.mouse.move(secondBox.x + secondBox.width / 2, secondBox.y + secondBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(firstBox.x + 2, firstBox.y + firstBox.height / 2, { steps: 10 });
      await page.mouse.up();
    })(),
  ]);
  assert.equal(savedOrder.status(), 200, 'Board order PUT failed');

  await page.reload({ waitUntil: 'networkidle' });
  const reloadedSlugs = await page.locator('[data-board-tab-slug]').evaluateAll(els =>
    els.map(el => el.getAttribute('data-board-tab-slug')),
  );
  assert.equal(reloadedSlugs[0], initialSlugs[1], `Expected ${initialSlugs[1]} to stay first after reload, got ${reloadedSlugs[0]}`);
  const activeSlug = await page.locator('[data-board-tab-slug].is-active').getAttribute('data-board-tab-slug');
  assert.equal(activeSlug, initialSlugs[1], `Expected reloaded default board to be ${initialSlugs[1]}, got ${activeSlug}`);
}

async function measureVisibleText(page, scopeLabel) {
  return page.evaluate(scope => {
    const issues = [];
    let measured = 0;

    // 1. Check text elements inside visible cards do not overflow their card container
    const cards = Array.from(document.querySelectorAll('.sb-source-card, .sb-ai-note, .sb-judgment-note'))
      .filter(el => el.checkVisibility?.());
    for (const card of cards) {
      const cardRect = card.getBoundingClientRect();
      const textEls = card.querySelectorAll('h1, h2, h3, p, dt, dd, .x-author-name, .sb-ai-note-title, .visual-card-caption');
      for (const el of textEls) {
        if (!el.checkVisibility?.()) continue;
        measured += 1;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const tol = 3;
        if (
          r.right > cardRect.right + tol ||
          r.left < cardRect.left - tol ||
          r.bottom > cardRect.bottom + tol ||
          r.top < cardRect.top - tol
        ) {
          issues.push({
            kind: 'overflow-card',
            scope,
            text: (el.textContent || '').trim().slice(0, 40),
            detail: `el(${Math.round(r.right)},${Math.round(r.bottom)}) > card(${Math.round(cardRect.right)},${Math.round(cardRect.bottom)})`,
          });
        }
      }
    }

    // 2. Check visible SVG edge pill labels do not overlap each other and stay inside their foreignObject container
    const pills = Array.from(document.querySelectorAll('.sb-edge-pill'))
      .filter(el => el.checkVisibility?.());
    const pillRects = [];
    for (const pill of pills) {
      measured += 1;
      const r = pill.getBoundingClientRect();
      const fo = pill.closest('foreignObject');
      if (fo) {
        const foRect = fo.getBoundingClientRect();
        if (r.right > foRect.right + 4 || r.left < foRect.left - 4 || r.bottom > foRect.bottom + 4 || r.top < foRect.top - 4) {
          issues.push({
            kind: 'out-of-label-box',
            scope,
            text: (pill.textContent || '').trim().slice(0, 32),
            detail: `pill(${Math.round(r.width)}x${Math.round(r.height)}) outside foreignObject`,
          });
        }
      }
      pillRects.push({ text: (pill.textContent || '').trim().slice(0, 32), r });
    }

    for (let i = 0; i < pillRects.length; i++) {
      for (let j = i + 1; j < pillRects.length; j++) {
        const a = pillRects[i].r;
        const b = pillRects[j].r;
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (overlapX > 2 && overlapY > 2) {
          issues.push({
            kind: 'overlap-labels',
            scope,
            text: `${pillRects[i].text} <-> ${pillRects[j].text}`,
            detail: `overlap ${Math.round(overlapX)}x${Math.round(overlapY)}px`,
          });
        }
      }
    }

    // 3. Also check synthetic calibration container if present
    const synthOverflow = document.querySelector('[data-calib-overflow]');
    if (synthOverflow?.checkVisibility?.()) {
      measured += 1;
      const p = synthOverflow.parentElement.getBoundingClientRect();
      const r = synthOverflow.getBoundingClientRect();
      if (r.right > p.right + 2) {
        issues.push({ kind: 'calib-overflow', scope, text: 'synthetic overflow' });
      }
    }

    return { measured, issues };
  }, scopeLabel);
}

async function withContentBackup(check) {
  const boardFile = join(ROOT, 'content/boards/agent-spec-debate.json');
  const siteFile = join(ROOT, 'content/site.json');
  const backupDir = await mkdtemp(join(tmpdir(), 'storyboard-verify-'));
  const backups = [boardFile, siteFile].map(file => ({ file, backup: join(backupDir, basename(file)) }));
  try {
    for (const { file, backup } of backups) await copyFile(file, backup);
  } catch (error) {
    await rm(backupDir, { recursive: true });
    throw error;
  }
  try {
    return await check();
  } finally {
    const restored = await Promise.allSettled(backups.map(({ file, backup }) => copyFile(backup, file)));
    const failure = restored.find(result => result.status === 'rejected');
    if (failure) throw new Error(`Could not restore content. Backups kept in ${backupDir}`, { cause: failure.reason });
    await rm(backupDir, { recursive: true });
  }
}

async function run() {
  await mkdir(PROOF_DIR, { recursive: true });
  let devProc, previewProc, browser;
  const consoleErrors = [];
  const pageErrors = [];

  try {
    devProc = await startServer(DEV_PORT);
    previewProc = await startServer(PREVIEW_PORT, 'preview');
    browser = await chromium.launch({ channel: 'chrome', headless: true });

    // 1. LOCAL EDIT MODE (Desktop 1440x900)
    const devCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await devCtx.newPage();
    page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(`[dev] ${msg.text()}`); });
    page.on('pageerror', err => pageErrors.push(`[dev] ${err.message}`));

    await page.goto(`http://127.0.0.1:${DEV_PORT}/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.sb-source-card');
    await page.waitForTimeout(450);
    await checkRemovedControls(page);
    await checkHoseRegistry(page);
    assert.equal(await page.locator('.sb-topbar .sb-pub-toggle').count(), 1);

    const expectedBoard = JSON.parse(await readFile(join(ROOT, 'content/boards/agent-spec-debate.json'), 'utf8'));
    const cardCount = await page.locator('.sb-source-card').count();
    const aiCount = await page.locator('.sb-ai-note').count();
    const pinkCount = await page.locator('.sb-judgment-note').count();
    const edgeCount = await page.locator('.sb-edge-group').count();
    const strokeCount = await page.locator('[data-stroke-id]').count();
    if (
      cardCount !== expectedBoard.items.length ||
      aiCount !== expectedBoard.aiNotes.length ||
      pinkCount !== expectedBoard.judgmentNotes.length ||
      edgeCount !== expectedBoard.connections.length ||
      strokeCount !== (expectedBoard.strokes?.length ?? 0)
    ) {
      throw new Error(`Unexpected initial counts: cards=${cardCount}, ai=${aiCount}, pink=${pinkCount}, edges=${edgeCount}, strokes=${strokeCount}`);
    }

    const brokenImgs = await page.evaluate(() =>
      Array.from(document.querySelectorAll('img')).filter(img => !img.complete || img.naturalWidth === 0).map(i => i.src)
    );
    if (brokenImgs.length > 0) throw new Error(`Broken images in local mode: ${brokenImgs.join(', ')}`);

    await page.screenshot({ path: join(PROOF_DIR, '01-local-desktop.png') });

    // Calibration test per prove-it/references/measure-text.md: inject 3 known faults, confirm caught, remove, re-measure
    await page.evaluate(() => {
      const host = document.createElement('div');
      host.id = '__calib_root';
      host.style.cssText = 'position:fixed;left:20px;top:120px;width:80px;height:40px;z-index:9999;';
      const overflowEl = document.createElement('div');
      overflowEl.setAttribute('data-calib-overflow', '1');
      overflowEl.style.cssText = 'width:220px;white-space:nowrap;';
      overflowEl.textContent = 'Intentional overflow text for calibration';
      host.appendChild(overflowEl);

      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.style.cssText = 'position:fixed;left:150px;top:120px;width:300px;height:120px;overflow:visible;';
      for (const [idx, w] of [[1, 120], [2, 120], [3, 40]]) {
        const fo = document.createElementNS('http://www.w3.org/2000/svg', 'foreignObject');
        fo.setAttribute('x', idx === 3 ? '180' : '10');
        fo.setAttribute('y', '10');
        fo.setAttribute('width', String(w));
        fo.setAttribute('height', '30');
        const pill = document.createElement('div');
        pill.className = 'sb-edge-pill';
        pill.style.cssText = idx === 3 ? 'width:180px;' : 'width:110px;';
        pill.textContent = idx === 3 ? 'Out of foreignObject box label' : `Overlapping label ${idx}`;
        fo.appendChild(pill);
        svg.appendChild(fo);
      }
      host.appendChild(svg);
      document.body.appendChild(host);
    });

    const calibResult = await measureVisibleText(page, 'calibration');
    const calibKinds = new Set(calibResult.issues.map(i => i.kind));
    if (!calibKinds.has('calib-overflow') || !calibKinds.has('overlap-labels') || !calibKinds.has('out-of-label-box')) {
      throw new Error(`Calibration check failed to catch all 3 injected faults: ${JSON.stringify(calibResult.issues)}`);
    }
    await page.evaluate(() => document.getElementById('__calib_root')?.remove());

    const localMeasure = await measureVisibleText(page, 'local-desktop');
    if (localMeasure.measured < 12) throw new Error(`Too few elements measured: ${localMeasure.measured}`);
    if (localMeasure.issues.length > 0) throw new Error(`Local desktop text measurement failed: ${JSON.stringify(localMeasure.issues)}`);

    // Open Evidence Drawer for the X Article (guide) & verify full text
    await page.locator('[data-node-id="guide"]').click();
    await page.waitForSelector('[data-evidence-drawer]');
    const drawerTextLen = await page.locator('.sb-drawer-fulltext').first().evaluate(el => (el.textContent || '').length);
    if (drawerTextLen < 5000) throw new Error(`Expected full X Article in drawer, got only ${drawerTextLen} chars`);
    await page.screenshot({ path: join(PROOF_DIR, '02-local-drawer.png') });

    // Riffle through the three cards and return to Source before changing the verdict.
    const drawer = page.locator('[data-evidence-drawer]');
    assert.equal(await drawer.locator('[data-deck-card]').count(), 3, 'Expected three reader cards');
    const checkFrontCard = async card => {
      await drawer.locator(`[data-deck-card="${card}"][data-pos="0"]`).waitFor({ state: 'visible' });
      assert.equal(await drawer.locator('[data-deck-card][data-pos="0"]').count(), 1, `Expected only ${card} in front`);
    };
    await checkFrontCard('source');
    for (const card of ['ai', 'cuts', 'source']) {
      await drawer.locator(`[data-deck-tab="${card}"]`).click();
      await checkFrontCard(card);
    }

    // Toggle KEEP verdict & add a pink judgment note, reload to prove persistence
    await page.locator('.sb-verdict-btn.v-keep').click();
    await page.waitForTimeout(250);
    await page.locator('.sb-icon-close').click();
    await page.locator('[data-evidence-drawer]').waitFor({ state: 'detached' });
    await checkCardInteractions(page);
    const toolbarReaction = await addMarginNote(page, page.getByRole('button', { name: 'Add margin note', exact: true }));
    await page.locator('.sb-judgment-note').last().click();
    await page.locator('.sb-note-inspector-input').fill('prove-it persistence passed');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(650);

    await checkWorkspaceRename(page);
    await page.waitForSelector('[data-node-id="guide"]');
    const persistedVerdict = await page.locator('[data-node-id="guide"]').getAttribute('data-verdict');
    const persistedNoteCount = await page.locator('.sb-judgment-note').count();
    const persistedText = await page.locator('.sb-judgment-input').last().inputValue();
    if (persistedVerdict !== 'keep' || persistedNoteCount !== pinkCount + 1 || persistedText !== 'prove-it persistence passed') {
      throw new Error(`Persistence check failed: verdict=${persistedVerdict}, notes=${persistedNoteCount}, text=${persistedText}`);
    }

    await checkRound12BoardOrderAndArrows(page);
    // Switch back to the original first board so remaining card assertions run on Spec First
    await page.locator('[data-board-tab-slug="agent-spec-debate"]').click();
    await page.waitForSelector('[data-node-id="guide"]');

    // Verify Inbox opens and matches content/inbox.json items
    const expectedInbox = JSON.parse(await readFile(join(ROOT, 'content/inbox.json'), 'utf8'));
    await page.getByRole('button', { name: /Inbox/ }).click();
    await page.waitForSelector('[data-inbox-panel]');
    const inboxCount = await page.locator('[data-inbox-item]').count();
    if (inboxCount !== expectedInbox.items.length) {
      throw new Error(`Expected ${expectedInbox.items.length} inbox item(s), got ${inboxCount}`);
    }
    await page.getByRole('button', { name: 'Close inbox' }).click();

    // The linked note on Cuts uses a different callback from the canvas toolbar.
    await page.locator('[data-node-id="guide"]').click();
    await drawer.locator('[data-deck-tab="cuts"]').click();
    await checkFrontCard('cuts');
    const cuts = drawer.locator('[data-deck-card="cuts"]');
    const filingFields = cuts.locator('input.sb-field-input, textarea.sb-field-textarea');
    assert.equal(await filingFields.count(), 2, 'Expected Tags and Margin thoughts on Cuts');
    const boxedFields = await filingFields.evaluateAll(fields =>
      fields.filter(field => {
        const style = getComputedStyle(field);
        const boxed = [style.borderTopWidth, style.borderLeftWidth, style.borderRightWidth]
          .some(width => width !== '0px');
        return boxed || style.backgroundColor !== 'rgba(0, 0, 0, 0)';
      }).map(field => field.className));
    const linkedReaction = await addMarginNote(page, cuts.getByRole('button', { name: '+ Margin Note', exact: true }));
    await devCtx.close();

    // 2. PUBLIC STATIC BUILD (Desktop 1440x900)
    const pubDeskCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pubPage = await pubDeskCtx.newPage();
    pubPage.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(`[pub-desktop] ${msg.text()}`); });
    pubPage.on('pageerror', err => pageErrors.push(`[pub-desktop] ${err.message}`));

    await pubPage.goto(`http://127.0.0.1:${PREVIEW_PORT}/`, { waitUntil: 'networkidle' });
    await pubPage.waitForSelector('.sb-source-card');
    await pubPage.waitForTimeout(450);
    await checkRemovedControls(pubPage);
    await checkHoseRegistry(pubPage);
    assert.equal(await pubPage.locator('.sb-pub-toggle').count(), 0);

    const modeBadge = (await pubPage.locator('.sb-mode-pill').textContent())?.trim();
    const draftTabCount = await pubPage.locator('.sb-board-tab', { hasText: 'Palette Studies' }).count();
    const inboxBtnCount = await pubPage.getByRole('button', { name: /Inbox/ }).count();
    if (modeBadge !== 'PUBLIC' || draftTabCount !== 0 || inboxBtnCount !== 0) {
      throw new Error(`Public mode isolation failed: mode=${modeBadge}, draftTabs=${draftTabCount}, inboxBtns=${inboxBtnCount}`);
    }
    const pubDeskMeasure = await measureVisibleText(pubPage, 'public-desktop');
    if (pubDeskMeasure.issues.length > 0) throw new Error(`Public desktop text issues: ${JSON.stringify(pubDeskMeasure.issues)}`);
    await pubPage.screenshot({ path: join(PROOF_DIR, '03-public-desktop.png') });
    await pubDeskCtx.close();

    // 3. PUBLIC STATIC BUILD (Mobile 390x844)
    const pubMobCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mobPage = await pubMobCtx.newPage();
    mobPage.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(`[pub-mobile] ${msg.text()}`); });
    mobPage.on('pageerror', err => pageErrors.push(`[pub-mobile] ${err.message}`));

    await mobPage.goto(`http://127.0.0.1:${PREVIEW_PORT}/`, { waitUntil: 'networkidle' });
    await mobPage.waitForSelector('[data-mobile-stream]');
    await mobPage.waitForTimeout(300);
    await checkRemovedControls(mobPage);

    const horizOverflow = await mobPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    if (horizOverflow) throw new Error('Mobile stream has horizontal overflow');

    const boardFiles = (await readdir(join(ROOT, 'content/boards'))).filter(f => f.endsWith('.json'));
    let expectedPublicItems = 0;
    for (const file of boardFiles) {
      const doc = JSON.parse(await readFile(join(ROOT, 'content/boards', file), 'utf8'));
      if (doc.published) expectedPublicItems += doc.items.length;
    }

    const mobCardsBefore = await mobPage.locator('.sb-source-card').count();
    await mobPage.locator('.sb-mobile-search').fill('poteto');
    await mobPage.waitForTimeout(150);
    const mobCardsFiltered = await mobPage.locator('.sb-source-card').count();
    if (mobCardsBefore !== expectedPublicItems || mobCardsFiltered < 1 || mobCardsFiltered >= expectedPublicItems) {
      throw new Error(`Mobile stream search failed: before=${mobCardsBefore} (expected ${expectedPublicItems}), after=${mobCardsFiltered}`);
    }
    await mobPage.locator('.sb-mobile-search').fill('');
    await mobPage.waitForTimeout(150);

    const pubMobMeasure = await measureVisibleText(mobPage, 'public-mobile');
    if (pubMobMeasure.issues.length > 0) throw new Error(`Public mobile text issues: ${JSON.stringify(pubMobMeasure.issues)}`);
    await mobPage.screenshot({ path: join(PROOF_DIR, '04-public-mobile.png') });
    await pubMobCtx.close();

    for (const [source, reaction] of Object.entries({ toolbar: toolbarReaction, cuts: linkedReaction })) {
      if (reaction.kind === 'toast' && reaction.message !== 'Margin note!') {
        pageErrors.push(`[${source}] Expected a Margin Note reaction, got toast "${reaction.message}"`);
      }
    }
    if (boxedFields.length) pageErrors.push(`[cuts] Expected borderless paper fields: ${boxedFields.join(', ')}`);
    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(`Browser errors detected:\n${[...consoleErrors, ...pageErrors].join('\n')}`);
    }

    return {
      status: 'PASS',
      hoseControls,
      toolbarReaction,
      linkedReaction,
      calibrationCaught: [...calibKinds],
      measured: {
        localDesktop: localMeasure.measured,
        publicDesktop: pubDeskMeasure.measured,
        publicMobile: pubMobMeasure.measured,
      },
      drawerArticleChars: drawerTextLen,
      screenshots: [
        'proof/01-local-desktop.png',
        'proof/02-local-drawer.png',
        'proof/03-public-desktop.png',
        'proof/04-public-mobile.png',
      ],
    };
  } finally {
    try {
      await browser?.close();
    } finally {
      devProc?.kill('SIGTERM');
      previewProc?.kill('SIGTERM');
    }
  }
}

withContentBackup(run).then(result => {
  console.log(JSON.stringify(result, null, 2));
}).catch(err => {
  console.error(err);
  process.exit(1);
});
