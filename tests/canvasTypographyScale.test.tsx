// @vitest-environment happy-dom
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { URL as NodeURL } from 'node:url';
import postcss, { type AtRule, type Rule } from 'postcss';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StoryboardCanvas } from '../src/components/StoryboardCanvas';
import { createBoard } from '../src/core/store';
import type { BoardDocument, RedlineStroke } from '../src/core/types';

const build = new NodeURL('../scripts/build-obsidian-plugin.mjs', import.meta.url);
const { writeObsidianStyles }: { writeObsidianStyles(outDir: string): void } = await import(build.href);

function builtStyles() {
  const dist = mkdtempSync(join(tmpdir(), 'storyboard-typography-'));
  try {
    writeObsidianStyles(dist);
    return postcss.parse(readFileSync(join(dist, 'styles.css'), 'utf8'));
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
}

function declarations(rule: Rule | AtRule) {
  const props: Record<string, string> = {};
  rule.walkDecls(decl => { props[decl.prop] = decl.value; });
  return props;
}

function normalizeSelector(selector: string) {
  return selector.trim().replace(/\s*([>+~])\s*/g, '$1').replace(/\s+/g, ' ');
}

describe('Obsidian canvas typography', () => {
  const styles = builtStyles();
  const rules = styles.nodes.filter(node => node.type === 'rule');
  const faces = styles.nodes.flatMap(node =>
    node.type === 'atrule' && node.name === 'font-face' ? [declarations(node)] : [],
  );
  const judgments = ['.sb-judgment-text', '.sb-judgment-input', '.sb-judgment-mirror'];

  function properties(selector: string) {
    const expected = normalizeSelector('.sb-obsidian-root ' + selector);
    const matches = rules.filter(rule => rule.selectors.some(candidate => normalizeSelector(candidate) === expected));
    expect(matches.length, selector).toBeGreaterThan(0);
    return Object.assign({}, ...matches.map(declarations));
  }

  it.each([
    ['Shantell Sans', 'normal'], ['Shantell Sans', 'italic'], ['IBM Plex Mono', 'normal'],
  ])('embeds an offline WOFF2 face for %s 700 %s', (family, style) => {
    const face = faces.find(font =>
      font['font-family'].replace(/['"]/g, '') === family && font['font-weight'] === '700' && font['font-style'] === style,
    );
    const name = family.toLowerCase().replaceAll(' ', '-');
    const file = `${name}-latin-700-${style}.woff2`;
    const font = new NodeURL(`../node_modules/@fontsource/${name}/files/${file}`, import.meta.url);
    const data = readFileSync(font, 'base64');
    expect(face?.src.includes('data:font/woff2;base64,' + data), file).toBe(true);
  });

  it('separates arrow headings, connection labels, notes, captions and stickers', () => {
    expect(properties('.sb-stroke-label-pill')).toMatchObject({ 'font-size': '28.5px', 'font-weight': '700' });
    expect(properties('.sb-edge-pill')).toMatchObject({ 'font-size': '28.5px', 'font-weight': '700', 'line-height': '1.22' });
    expect(properties('.sb-ai-prose p')).toMatchObject({ 'font-size': '20px', 'line-height': '1.46' });
    for (const selector of [...judgments, '.sb-judgment-grow > .sb-judgment-input']) {
      expect(properties(selector), selector).toMatchObject({ 'font-size': '24px', 'line-height': '1.29' });
    }
    expect(properties('.sb-outer-caption')).toMatchObject({ 'font-size': '20px', 'line-height': '1.38' });
    expect(properties('.sb-highlight-sticker')).toMatchObject({ 'font-size': '15.5px', padding: '3.5px 14px' });
  });

  it('uses automatic heights for connection and arrow label inputs in Obsidian', () => {
    expect(properties('.sb-edge-input')).toMatchObject({
      height: 'auto', 'font-size': '26px', 'font-weight': '700', 'line-height': '1.22',
    });
    expect(properties('.sb-stroke-label-input')).toMatchObject({
      height: 'auto', 'font-size': '26px', 'font-weight': '700', 'line-height': '1.22',
    });
  });

  it('keeps drawer text relative to drawer zoom and mobile cards compact', () => {
    expect(properties('.sb-fan-body')['font-size']).toBe('calc(16px * var(--sb-drawer-zoom, 1))');
    expect(properties('.sb-fan-body .sb-ai-prose p')['font-size']).toBe('1em');
    expect(properties('.sb-fan-body .sb-ai-row dd')['font-size']).toBe('1em');
    expect(properties('.sb-fan-body .sb-ai-note-title')['font-size']).toBe('1.15em');
    expect(properties('.sb-fan-body .sb-highlight-sticker')).toMatchObject({
      top: '-14px', 'font-size': '11px', padding: '2px 10px',
    });
    expect(properties('.sb-mobile-entry .sb-ai-prose p')['font-size']).toBe('15px');
    expect(properties('.sb-mobile-entry .sb-ai-note-title')['font-size']).toBe('16px');
    expect(properties('.sb-mobile-entry .sb-ai-row dd')['font-size']).toBe('14.5px');
    for (const selector of judgments) {
      expect(properties('.sb-mobile-entry ' + selector)['font-size'], selector).toBe('18px');
    }
    expect(properties('.sb-mobile-entry .sb-outer-caption')['font-size']).toBe('14.5px');
    expect(properties('.sb-mobile-entry .sb-caption-star')['font-size']).toBe('12px');
    expect(properties('.sb-mobile-entry .sb-highlight-sticker')['font-size']).toBe('11.5px');
  });
});

describe('canvas label geometry', () => {
  let root: Root;
  let host: HTMLElement;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(760);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function renderCanvas(data: Partial<BoardDocument>) {
    const board = { ...createBoard({ slug: 'alpha', title: 'Alpha', updatedAt: '2026-12-21T01:00:00Z' }), ...data };
    const noop = () => {};
    await act(async () => root.render(
      <div className="sb-app-shell" tabIndex={-1}>
        <StoryboardCanvas
          board={board} editable selectedItemId={null} inboxCount={0} viewportCenterRef={{ current: { x: 0, y: 0 } }}
          onSelectItem={noop} onMoveNode={noop} onAddConnection={noop} onUpdateConnectionLabel={noop}
          onDeleteConnection={noop} onAddJudgmentNote={noop} onUpdateJudgmentNote={noop} onDeleteNode={noop}
          onToggleInbox={noop} onUpdateStroke={noop} onUpdateConnectionBend={noop}
        />
      </div>,
    ));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  }

  function one<T extends Element = HTMLElement>(selector: string) {
    const el = host.querySelector<T>(selector);
    expect(el, 'Missing ' + selector).not.toBeNull();
    return el!;
  }

  async function select(selector: string) {
    const init = { bubbles: true, button: 0, pointerId: 7, pointerType: 'mouse', isPrimary: true };
    await act(async () => {
      one<SVGPathElement>(selector).dispatchEvent(new PointerEvent('pointerdown', { ...init, buttons: 1 }));
      window.dispatchEvent(new PointerEvent('pointerup', init));
    });
  }

  it('centers the heading on the arrow bend, clears it with the handle and opens the stroke label editor', async () => {
    const arrow: RedlineStroke = {
      id: 'arrow', kind: 'arrow', seed: 37, points: [[100, 200], [340, 120], [640, 200]], label: 'Cut here',
    };
    const [midX, midY] = arrow.points[1];
    await renderCanvas({ strokes: [arrow] });
    const pill = one('.sb-stroke-label-pill[data-stroke-label="arrow"]');
    expect(pill.textContent).toBe(arrow.label);
    const box = pill.closest('foreignObject')!;
    expect(box.getAttribute('width')).toBe('440');
    expect(box.getAttribute('height')).toBe('56');
    expect(Number(box.getAttribute('x')) + 220).toBe(midX);
    expect(Number(box.getAttribute('y')) + 28).toBe(midY);

    await select('[data-stroke-hit="arrow"]');
    const handle = one<SVGCircleElement>('[data-stroke-bend-handle="arrow"]');
    expect(Number(handle.getAttribute('cy'))).toBe(midY - 32);
    await act(async () => pill.click());
    const input = one<HTMLInputElement>('input.sb-edge-input.sb-stroke-label-input[aria-label="Edit arrow label"]');
    expect(input.value).toBe(arrow.label);
    expect(document.activeElement).toBe(input);
  });

  it('centers the 440×56 connection label box and keeps the bend handle 36px above its center', async () => {
    const height = 140;
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(height);
    const note = { id: 'a', x: 0, y: 80, width: 200, text: 'Note' };
    const labelY = note.y + height / 2;
    await renderCanvas({
      judgmentNotes: [note, { ...note, id: 'b', x: 500 }],
      connections: [{ id: 'link', fromId: 'a', toId: 'b', label: 'Next' }],
    });
    const pill = one('.sb-edge-pill[data-edge-label="link"]');
    expect(pill.classList.contains('sb-stroke-label-pill')).toBe(false);
    const box = pill.closest('foreignObject')!;
    expect(box.getAttribute('width')).toBe('440');
    expect(box.getAttribute('height')).toBe('56');
    expect(Number(box.getAttribute('y')) + 28).toBe(labelY);
    await select('[data-edge-hit="link"]');
    const handle = one<SVGCircleElement>('[data-edge-bend-handle="link"]');
    expect(Number(handle.getAttribute('cy'))).toBe(labelY - 36);
  });
});
