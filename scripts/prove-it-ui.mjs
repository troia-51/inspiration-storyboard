import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const URL = process.argv[2] || 'http://127.0.0.1:5174/';
const OUT_DIR = process.argv[3] || path.resolve(import.meta.dirname, '../proof/round23');
fs.mkdirSync(OUT_DIR, { recursive: true });

const VIEWPORTS = [
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'laptop-1024', width: 1024, height: 760 },
  { name: 'narrow-820', width: 820, height: 700 },
];

async function checkNote(page, viewport, note, kind) {
  const label = kind === 'ai' ? 'Collaborator note actions' : 'Margin note actions';
  const suffix = kind === 'ai' ? 'ai-note' : 'note';
  await note.waitFor();
  assert.equal(await note.locator('[data-note-open]').count(), 0);
  assert.equal(await note.locator('[data-note-peel]').count(), 1);
  assert.equal(await note.locator('[data-note-plunger]').count(), 1);
  await note.click();
  const inspector = page.locator(`[data-note-inspector][data-note-kind="${kind}"]`);
  await inspector.waitFor();
  assert.equal(await inspector.locator('[data-note-remove]').count(), 0);
  assert.equal(await inspector.locator('[data-note-plunger]').count(), 1);
  assert.equal(await inspector.getAttribute('data-verdict'), await note.getAttribute('data-verdict'));
  await page.screenshot({ path: path.join(OUT_DIR, `${viewport}-05-${suffix}-inspector.png`) });
  await inspector.getByRole('button', { name: 'Close note inspector' }).click();
  await inspector.waitFor({ state: 'detached' });
  assert.ok(await note.evaluate(el => el === document.activeElement), `Focus did not return to the ${kind} note`);

  await note.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: label });
  await menu.waitFor();
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['Copy', 'Paste', 'Delete']);
  const fits = await menu.evaluate(el => {
    const stage = el.closest('.sb-canvas-stage').getBoundingClientRect();
    const box = el.getBoundingClientRect();
    if (box.left < stage.left || box.top < stage.top || box.right > stage.right || box.bottom > stage.bottom) return false;
    let bottom = box.top;
    for (const item of el.querySelectorAll('[role="menuitem"]')) {
      const row = item.getBoundingClientRect();
      if (row.top < bottom || row.bottom > box.bottom || item.scrollWidth > item.clientWidth) return false;
      bottom = row.bottom;
    }
    return true;
  });
  assert.ok(fits, `Clipped or overlapping ${label} at ${viewport}`);
  await page.screenshot({ path: path.join(OUT_DIR, `${viewport}-06-${suffix}-menu.png`) });
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  assert.ok(await note.evaluate(el => el === document.activeElement), `Escape did not return focus to the ${kind} note`);
}

async function measureNavText(page) {
  return page.evaluate(() => {
    const nav = document.querySelector('.sb-hose-nav-overlay');
    if (!nav) return { error: 'Missing .sb-hose-nav-overlay', count: 0, issues: [] };
    const navRect = nav.getBoundingClientRect();
    const textEls = Array.from(
      nav.querySelectorAll('.sb-title-text, .sb-station-title, .sb-arc-pip-hint, .sb-arc-add-proj'),
    ).filter(el => (typeof el.checkVisibility === 'function' ? el.checkVisibility() : el.getBoundingClientRect().width > 0));

    const boxes = textEls.map(el => {
      const r = el.getBoundingClientRect();
      return {
        text: (el.textContent || '').trim(),
        cls: el.className,
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      };
    });

    const issues = [];
    for (const b of boxes) {
      if (b.left < navRect.left - 2 || b.right > navRect.right + 4) {
        issues.push(`Overflow X: "${b.text}" [${b.left.toFixed(1)}, ${b.right.toFixed(1)}] outside nav [${navRect.left.toFixed(1)}, ${navRect.right.toFixed(1)}]`);
      }
      if (b.scrollWidth > b.clientWidth + 4) {
        issues.push(`Clipped text: "${b.text}" scrollWidth=${b.scrollWidth} > clientWidth=${b.clientWidth}`);
      }
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (overlapX > 1 && overlapY > 1) {
          issues.push(`Overlap: "${a.text}" and "${b.text}" (${overlapX.toFixed(1)}x${overlapY.toFixed(1)}px)`);
        }
      }
    }

    return {
      navWidth: Math.round(navRect.width),
      count: boxes.length,
      boxes: boxes.map(b => ({ text: b.text, h: Math.round(b.height), w: Math.round(b.width) })),
      issues,
    };
  });
}

(async () => {
  const browser = await chromium
    .launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' })
    .catch(() => chromium.launch());

  let failed = false;
  const report = [];

  for (const vp of VIEWPORTS) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', err => consoleErrors.push(String(err)));

    await page.goto(URL, { waitUntil: 'networkidle' });
    await page.waitForSelector('.sb-hose-nav-overlay');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);

    const measure = await measureNavText(page);
    if (measure.count < 3) {
      failed = true;
      measure.issues.push(`Expected >= 3 visible nav text elements, measured ${measure.count}`);
    }
    if (measure.issues.length > 0) failed = true;

    const shot1 = path.join(OUT_DIR, `${vp.name}-01-slim-hose.png`);
    await page.screenshot({ path: shot1 });

    // Benchmark board switching latency (Spec First -> Build Log -> Spec First)
    const tabs = page.locator('.sb-board-tab[data-board-tab-slug]');
    const tabCount = await tabs.count();
    let switch1Ms = null;
    let switch2Ms = null;
    if (tabCount >= 2) {
      const t0 = performance.now();
      await tabs.nth(1).click();
      await page.waitForFunction(() => {
        const active = document.querySelector('.sb-board-tab[aria-current="page"]');
        return active && active.getAttribute('data-board-tab-slug') !== 'agent-spec-debate';
      });
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      switch1Ms = Math.round(performance.now() - t0);

      if (vp.name === 'desktop-1440') {
        await page.waitForTimeout(220);
        await page.screenshot({ path: path.join(OUT_DIR, 'desktop-1440-02-build-log.png') });
      }

      const t1 = performance.now();
      await tabs.nth(0).click();
      await page.waitForFunction(() => {
        const active = document.querySelector('.sb-board-tab[aria-current="page"]');
        return active && active.getAttribute('data-board-tab-slug') === 'agent-spec-debate';
      });
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      switch2Ms = Math.round(performance.now() - t1);
    }

    // Verify Inbox opens cleanly without colliding with left-center wavy hose on desktop/laptop
    let inboxOverlap = null;
    if (vp.width >= 1024) {
      await page.locator('.sb-tool-inbox').click();
      await page.waitForSelector('.sb-inbox-panel');
      await page.waitForTimeout(160);
      inboxOverlap = await page.evaluate(() => {
        const nav = document.querySelector('.sb-hose-nav-overlay')?.getBoundingClientRect();
        const inbox = document.querySelector('.sb-inbox-panel')?.getBoundingClientRect();
        if (!nav || !inbox) return null;
        const ox = Math.min(nav.right, inbox.right) - Math.max(nav.left, inbox.left);
        const oy = Math.min(nav.bottom, inbox.bottom) - Math.max(nav.top, inbox.top);
        return ox > 0 && oy > 0 ? { ox: Math.round(ox), oy: Math.round(oy) } : { ox: 0, oy: 0 };
      });
      if (vp.name === 'desktop-1440') {
        await page.screenshot({ path: path.join(OUT_DIR, 'desktop-1440-03-inbox-clear.png') });
      }
      if (inboxOverlap && (inboxOverlap.ox > 0 || inboxOverlap.oy > 0)) {
        failed = true;
        measure.issues.push(`Inbox overlaps wavy hose by ${inboxOverlap.ox}x${inboxOverlap.oy}px`);
      }
      await page.keyboard.press('Escape');
    }

    // Verify right-click menu appears adjacent to node (never displaced to bottom edge)
    if (vp.name === 'desktop-1440') {
      await tabs.nth(0).click({ button: 'right' });
      await page.waitForSelector('.sb-hose-ctx-menu');
      const menuCheck = await page.evaluate(() => {
        const tab = document.querySelector('.sb-board-tab[data-board-tab-slug]')?.getBoundingClientRect();
        const menu = document.querySelector('.sb-hose-ctx-menu')?.getBoundingClientRect();
        if (!tab || !menu) return { ok: false };
        return { ok: Math.abs(menu.top - tab.top) < 160, menuTop: Math.round(menu.top), tabTop: Math.round(tab.top) };
      });
      if (!menuCheck.ok) {
        failed = true;
        measure.issues.push(`Right-click menu displaced: menuTop=${menuCheck.menuTop}, tabTop=${menuCheck.tabTop}`);
      }
      await page.screenshot({ path: path.join(OUT_DIR, 'desktop-1440-04-right-click.png') });
      await page.keyboard.press('Escape');
    }

    await page.locator('.sb-zoom-val').click();
    await checkNote(page, vp.name, page.locator('[data-node-id="pink-poteto"]'), 'judgment');
    const aiNotes = page.locator('[data-card-kind="ai-note"]');
    const aiNoteCount = await aiNotes.count();
    if (aiNoteCount) {
      assert.equal(await aiNotes.locator('[data-note-open]').count(), 0);
      await checkNote(page, vp.name, aiNotes.first(), 'ai');
    }
    if (consoleErrors.length > 0) {
      failed = true;
      measure.issues.push(`Console errors: ${consoleErrors.join('; ')}`);
    }

    report.push({
      viewport: vp.name,
      navWidth: measure.navWidth,
      measuredTextCount: measure.count,
      aiNoteCount,
      switch1Ms,
      switch2Ms,
      inboxOverlap,
      consoleErrorsCount: consoleErrors.length,
      issues: measure.issues,
    });

    await context.close();
  }

  await browser.close();
  console.log(JSON.stringify(report, null, 2));
  if (failed) process.exit(1);
})();
