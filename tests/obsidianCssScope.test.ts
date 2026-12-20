import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import postcss, { type AtRule, type Root, type Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

const script = new URL('../scripts/scope-obsidian-css.mjs', import.meta.url);
const { scopeCssForObsidian }: {
  scopeCssForObsidian(rawCss: string, scopeClass?: string): string;
} = await import(script.href);

const scope = '.sb-obsidian-root';
const stylesheet = new URL('../src/styles/app.css', import.meta.url);
const appCss = readFileSync(stylesheet, 'utf8');
const original = postcss.parse(appCss);
const scopedCss = scopeCssForObsidian(appCss);
const scoped = postcss.parse(scopedCss);

function styleRules(root: Root | AtRule) {
  const rules: Rule[] = [];
  root.walkRules(rule => {
    for (let parent = rule.parent; parent && parent.type !== 'root'; parent = parent.parent) {
      if (parent.type === 'atrule' && ['keyframes', '-webkit-keyframes', 'font-face'].includes(parent.name.toLowerCase())) {
        return;
      }
    }
    rules.push(rule);
  });
  return rules;
}

function atRules(root: Root, ...names: string[]) {
  const rules: AtRule[] = [];
  root.walkAtRules(rule => {
    if (names.includes(rule.name.toLowerCase())) rules.push(rule);
  });
  return rules;
}

function declarations(rule: Rule): Record<string, string> {
  return Object.fromEntries(rule.nodes.flatMap(node => node.type === 'decl' ? [[node.prop, node.value]] : []));
}

function positions(root: Root, value: string) {
  const selectors: string[] = [];
  root.walkDecls(decl => {
    if (decl.prop.toLowerCase() === 'position' && decl.value.trim().toLowerCase() === value) {
      if (decl.parent?.type === 'rule') selectors.push(...decl.parent.selectors);
      else selectors.push(decl.toString());
    }
  });
  return selectors;
}

describe('Obsidian stylesheet generated from src/styles/app.css', () => {
  const appRules = styleRules(original);
  const rules = styleRules(scoped);

  it('keeps every style rule and scopes every selector in every list', () => {
    const selectors = rules.flatMap(rule => rule.selectors);
    expect(selectors.filter(s => s !== scope && !s.startsWith(`${scope} `))).toEqual([]);
    expect(rules).toHaveLength(appRules.length + 3);
    const expected = appRules.map(rule => {
      const mapped = rule.selectors.map(s => [':root', 'html', 'body'].includes(s) ? scope : `${scope} ${s}`);
      return [...new Set(mapped)];
    });
    expect(rules.slice(1, -2).map(rule => rule.selectors)).toEqual(expected);
    expect(atRules(scoped, 'import')).toEqual([]);
  });

  it('retains media conditions and scopes their contents in place, including reduced motion', () => {
    const before = atRules(original, 'media');
    const after = atRules(scoped, 'media');
    expect(before.map(rule => rule.params)).toContain('(prefers-reduced-motion: reduce)');
    expect(after.map(rule => rule.params)).toEqual(before.map(rule => rule.params));
    after.forEach((media, index) => {
      expect(styleRules(media).map(rule => rule.selectors)).toEqual(
        styleRules(before[index]).map(rule => rule.selectors.map(selector => `${scope} ${selector}`)),
      );
    });
  });

  it('preserves the full palette on the leaf and supplies paper from the existing canvas colour', () => {
    const palette = appRules.find(rule => rule.selector === ':root')!;
    const leafPalette = rules.find(rule => rule.selector === scope && '--navy' in declarations(rule))!;
    const values = declarations(leafPalette);
    expect(values).toMatchObject(declarations(palette));
    for (const prop of ['--paper', '--navy', '--font-note', '--crimson']) {
      expect(values[prop]).toBeTruthy();
    }
    expect(values['--paper']).toBe(declarations(palette)['--paper'] ?? 'var(--canvas-bg)');
    scoped.walkDecls(decl => {
      if (decl.prop.startsWith('--')) {
        expect(decl.parent?.type === 'rule' && decl.parent.selectors.every(s => s === scope || s.startsWith(`${scope} `)))
          .toBe(true);
      }
    });
  });

  it('converts every fixed overlay and retains existing absolute positions', () => {
    const fixed = positions(original, 'fixed');
    expect(fixed).toEqual(expect.arrayContaining(['.sb-topbar', '.sb-overlay-backdrop', '.sb-toolbar', '.sb-toast-error']));
    expect(positions(scoped, 'fixed')).toEqual([]);
    const expected = [...fixed, ...positions(original, 'absolute')].map(selector => `${scope} ${selector}`);
    expect(positions(scoped, 'absolute').sort()).toEqual(expected.sort());
  });

  it('keeps complete animations byte-for-byte, including names, stops and declarations', () => {
    const animations = (root: Root) => atRules(root, 'keyframes', '-webkit-keyframes').map(rule => rule.toString());
    expect(animations(original).length).toBeGreaterThan(0);
    expect(animations(scoped)).toEqual(animations(original));
  });

  it('puts a non-important button reset before all custom button styles', () => {
    const [reset] = rules;
    expect(reset.selector).toBe(`${scope} button`);
    expect(declarations(reset)).toEqual({ 'box-shadow': 'none', height: 'auto' });
    expect(reset.some(node => node.type === 'decl' && node.important === true)).toBe(false);
    for (const name of ['.sb-btn-primary', '.sb-board-tab', '.sb-tool-btn', '.sb-hose-ctx-btn', '.sb-paper-action']) {
      const before = appRules.filter(rule => rule.selectors.includes(name));
      const after = rules.slice(1).filter(rule => rule.selectors.includes(`${scope} ${name}`));
      expect(before.length).toBeGreaterThan(0);
      expect(after.map(declarations)).toEqual(before.map(declarations));
    }
  });

  it('finishes with the containing block and full-size app shell', () => {
    const [leaf, shell] = rules.slice(-2);
    expect(leaf.parent).toBe(scoped);
    expect(leaf.selector).toBe(scope);
    expect(declarations(leaf)).toEqual({
      position: 'relative', width: '100%', height: '100%', overflow: 'hidden', 'box-sizing': 'border-box',
      background: 'var(--paper)', color: 'var(--ink)', 'font-family': 'var(--font-ui)',
    });
    expect(scoped.last).toBe(shell);
    expect(shell.selector).toBe(`${scope} .sb-app-shell`);
    expect(declarations(shell)).toEqual({ width: '100%', height: '100%', 'min-height': '100%', position: 'relative' });
  });

  it('reparses cleanly and produces byte-identical CSS on a second pass', () => {
    const twice = scopeCssForObsidian(scopedCss);
    const reparsed = postcss.parse(twice);
    expect(styleRules(reparsed).flatMap(rule => rule.selectors).filter(s => s.indexOf(scope, 1) >= 0)).toEqual([]);
    expect(twice).toBe(scopedCss);
  });

  it('produces the same CSS from the CLI and the imported function', () => {
    const args = [fileURLToPath(script), fileURLToPath(stylesheet), '-'];
    expect(execFileSync(process.execPath, args, { encoding: 'utf8' })).toBe(scopedCss);
  });
});

describe('Obsidian scoper edge cases', () => {
  it.each([':root', 'html', 'body', 'html body', 'html > body'])('maps %s to the leaf itself', selector => {
    const root = postcss.parse(scopeCssForObsidian(`${selector} { --paper: ivory; --canvas-bg: white; }`));
    const palette = styleRules(root)[1];
    expect(palette.selector).toBe(scope);
    expect(declarations(palette)['--paper']).toBe('ivory');
  });

  it('handles nested at-rules, root state classes, pseudo-elements and commas inside selectors', () => {
    const css = `@layer storyboard {
      @supports (display: grid) {
        @media (min-width: 20rem) {
          html.dark, body.is-dragging, html.dark body.open > .card,
          *, *::before, *::after, :focus-visible, ::selection,
          :is(.a, .b):not(.c, .d), [data-label="a,b"], .escaped\\,comma,
          bodyguard, html-widget, .pane-extra, .pane.active, .pane > button { position: fixed !important; }
        }
      }
    }`;
    const output = scopeCssForObsidian(css, '.pane');
    const root = postcss.parse(output);
    const [layer, supports, media] = atRules(root, 'layer', 'supports', 'media');
    expect(supports.parent).toBe(layer);
    expect(media.parent).toBe(supports);
    const [rule] = styleRules(media);
    expect(rule.selectors).toEqual([
      '.pane.dark', '.pane.is-dragging', '.pane.dark.open > .card',
      '.pane *', '.pane *::before', '.pane *::after', '.pane :focus-visible', '.pane ::selection',
      '.pane :is(.a, .b):not(.c, .d)', '.pane [data-label="a,b"]', '.pane .escaped\\,comma',
      '.pane bodyguard', '.pane html-widget', '.pane .pane-extra', '.pane.active', '.pane > button',
    ]);
    expect(rule.first).toMatchObject({ prop: 'position', value: 'absolute', important: true });
    expect(output).not.toContain(scope);
    expect(scopeCssForObsidian(output, '.pane')).toBe(output);
  });

  it('strips remote imports, leaving local imports in the prelude and font faces untouched', () => {
    const css = `@charset "UTF-8";
      @import "https://fonts.googleapis.com/css2?family=Inter&display=swap";
      @import url(https://cdn.example.com/a.css) layer(theme);
      @IMPORT url( 'HTTP://example.com/b.css' ) screen;
      @import /* font */ "//fonts.gstatic.com/c.css";
      @import url(//cdn.example.org/theme.css);
      @import url( /* comment */ "https://cdn.example.org/assets.css" );
      @import "\\68 ttps://cdn.example.org/escaped.css";
      @im\\port u\\72l(https://cdn.example.org/other.css);
      @import "./local.css" layer(local);
      @import url("fonts/local.css") print;
      @font-face { font-family: "Local"; src: url("./local.woff2") format("woff2"); }
      .card { font-family: "Local"; }`;
    const root = postcss.parse(scopeCssForObsidian(css));
    expect(root.nodes.flatMap(node => node.type === 'atrule' ? [node.name] : []))
      .toEqual(['charset', 'import', 'import', 'font-face']);
    expect(atRules(root, 'import').map(rule => rule.params)).toEqual(['"./local.css" layer(local)', 'url("fonts/local.css") print']);
    expect(root.nodes.slice(0, 3).map(node => node.type === 'atrule' && node.name)).toEqual(['charset', 'import', 'import']);
    expect(atRules(root, 'font-face')[0].toString()).toBe(atRules(postcss.parse(css), 'font-face')[0].toString());
  });

  it('leaves grouped stops inside nested prefixed and standard animations untouched', () => {
    const css = `@media screen {
      @-webkit-keyframes slide { from, 50% { left: 0; } to { left: 100%; } }
      @keyframes slide { 0%, 50%, 100% { opacity: 1; } }
      .card { animation: slide 1s; }
    }`;
    const root = postcss.parse(scopeCssForObsidian(css));
    const animations = (tree: Root) => atRules(tree, 'keyframes', '-webkit-keyframes').map(rule => rule.toString());
    expect(animations(root)).toEqual(animations(postcss.parse(css)));
    expect(styleRules(atRules(root, 'media')[0])[0].selector).toBe(`${scope} .card`);
  });

  it('only rewrites position declarations, preserving strings, custom properties and priority', () => {
    const css = `.badge { POSITION: FIXED /* overlay */ !important; --position: fixed; content: "position: fixed"; }`;
    const rule = styleRules(postcss.parse(scopeCssForObsidian(css)))[1];
    expect(rule.first).toMatchObject({ prop: 'POSITION', value: 'absolute', important: true });
    expect(declarations(rule)).toMatchObject({ '--position': 'fixed', content: '"position: fixed"' });
  });

  it('recognises escaped position keywords without rewriting unrelated CSS escapes', () => {
    const css = String.raw`.item { pos\69tion: f\69xed; content: "\66 ixed"; }`;
    const rule = styleRules(postcss.parse(scopeCssForObsidian(css)))[1];
    expect(declarations(rule)).toEqual({ 'pos\\69tion': 'absolute', content: '"\\66 ixed"' });
  });

  it('rejects a selector list as the scope and sibling selectors that would escape the leaf', () => {
    expect(() => scopeCssForObsidian('.card {}', '.pane, body')).toThrow(TypeError);
    expect(() => scopeCssForObsidian('+ .outside {}')).toThrow('sibling');
    expect(() => scopeCssForObsidian('body.open + .outside {}')).toThrow('sibling');
    expect(() => scopeCssForObsidian(`${scope} ~ .outside {}`)).toThrow('sibling');
    expect(() => scopeCssForObsidian('body[lang~="en"] + .outside {}')).toThrow('sibling');
    const internal = 'body:has(.a + .b) [data-tags~="card"] ~ .next';
    expect(styleRules(postcss.parse(scopeCssForObsidian(`${internal} {}`)))[1].selector)
      .toBe(`${scope}:has(.a + .b) [data-tags~="card"] ~ .next`);
  });
});
