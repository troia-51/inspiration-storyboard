import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';

const documentSelectors = [':root', 'html', 'body'];
const whitespace = [' ', '\t', '\r', '\n', '\f'];
const combinators = [...whitespace, '>', '+', '~'];
const keyframes = new Set(['keyframes', '-webkit-keyframes']);

// Decode CSS escapes for comparisons only. Keep the original spelling of local URLs and values.
function cssKeyword(text) {
  if (!text.includes('\\')) return text.toLowerCase();
  let decoded = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '\\') {
      decoded += text[i];
      continue;
    }
    const start = ++i;
    while (i < start + 6 && i < text.length && '0123456789abcdefABCDEF'.includes(text[i])) i++;
    if (i > start) {
      const code = Number.parseInt(text.slice(start, i), 16);
      decoded += String.fromCodePoint(code > 0x10ffff || !code ? 0xfffd : code);
      if (!whitespace.includes(text[i])) i--;
    } else if (!['\r', '\n', '\f'].includes(text[i])) {
      decoded += text[i] ?? '';
    }
    if (text[i] === '\r' && text[i + 1] === '\n') i++;
  }
  return decoded.toLowerCase();
}

function skipTrivia(text) {
  let rest = text.trimStart();
  while (rest.startsWith('/*') && rest.includes('*/')) rest = rest.slice(rest.indexOf('*/') + 2).trimStart();
  return rest;
}

function isRemoteImport({ name, params, raws }) {
  // PostCSS puts the escaped part of an at-keyword at the beginning of params.
  const prelude = cssKeyword(name + (raws.afterName ? ' ' : '') + params);
  if (!prelude.startsWith('import')) return false;
  let url = skipTrivia(prelude.slice('import'.length));
  if (url.startsWith('url(')) url = skipTrivia(url.slice(4));
  if (url.startsWith('"') || url.startsWith("'")) url = url.slice(1).trimStart();
  return ['https:', 'http:', '//', 'fonts.googleapis.com/', 'fonts.gstatic.com/']
    .some(prefix => url.startsWith(prefix));
}

function startsWithSelector(selector, name) {
  if (!selector.startsWith(name)) return false;
  const next = selector[name.length];
  return !next || combinators.includes(next) || '.:#['.includes(next) || selector.startsWith('/*', name.length);
}

function firstCompound(selector) {
  // PostCSS list splitting respects parentheses. Group attribute selectors too, so
  // spaces and ~= inside them cannot hide a sibling combinator after the attribute.
  const grouped = selector.replaceAll('[', '(').replaceAll(']', ')');
  const [first] = postcss.list.split(grouped, combinators, true);
  return selector.slice(0, first.length);
}

function scopeSelector(selector, scope) {
  const lower = selector.toLowerCase();
  const head = documentSelectors.find(name => startsWithSelector(lower, name));
  let scoped = selector;
  if (head) scoped = scope + selector.slice(head.length);
  else if (!startsWithSelector(selector, scope)) scoped = `${scope} ${selector}`;

  // Collapse the document and body onto one element, retaining state classes on both.
  if (head === 'html' || head === ':root') {
    const html = firstCompound(scoped);
    let rest = scoped.slice(html.length).trimStart();
    if (rest.startsWith('>')) rest = rest.slice(1).trimStart();
    if (startsWithSelector(rest.toLowerCase(), 'body')) scoped = html + rest.slice('body'.length);
  }

  // A sibling of the leaf itself is outside the plugin, even with a correct class prefix.
  const tail = skipTrivia(scoped.slice(firstCompound(scoped).length));
  if (tail.startsWith('+') || tail.startsWith('~')) {
    throw new Error(`Selector targets a sibling outside ${scope}: ${selector}`);
  }
  return scoped;
}

function validateScope(scope) {
  const name = scope.slice(1);
  const start = name.startsWith('-') ? name[1] : name[0];
  const digits = '0123456789';
  const allowed = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_-' + digits;
  if (!scope.startsWith('.') || !start || digits.includes(start) || [...name].some(c => !allowed.includes(c))) {
    throw new TypeError('scopeClass must be a single unescaped ASCII class selector');
  }
}

function addLeafStyles(root, scope) {
  // The web app calls its paper colour --canvas-bg. Respect an explicit --paper if supplied.
  const palettes = root.nodes.filter(node => node.type === 'rule' && node.selectors.includes(scope));
  if (!palettes.some(rule => rule.some(node => node.prop === '--paper'))) {
    const palette = palettes.find(rule => rule.some(node => node.prop === '--canvas-bg'));
    palette?.append({ prop: '--paper', value: 'var(--canvas-bg)' });
  }

  const reset = `${scope} button {
  box-shadow: none;
  height: auto;
}`;
  // Keep @charset, local @imports and layer ordering statements before the first style.
  const firstBlock = root.nodes.find(node => node.nodes);
  if (!firstBlock) {
    root.append(reset);
  } else if (firstBlock.toString() !== reset) {
    root.insertBefore(firstBlock, reset);
    firstBlock.raws.before = '\n\n';
  }

  // Reuse the palette and mobile rules so a second pass has the same cascade.
  function setProperties(selector, properties) {
    let rule = root.nodes.find(node => node.type === 'rule' && node.selector === selector);
    if (!rule) {
      rule = postcss.rule({ selector });
      root.append(rule);
    }
    for (const [prop, value] of Object.entries(properties)) {
      const existing = rule.nodes.find(node => node.type === 'decl' && node.prop === prop);
      if (existing) existing.value = value;
      else rule.append({ prop, value });
    }
  }
  setProperties(scope, { 'container-type': 'size' });
  setProperties(`${scope} .sb-app-shell.is-mobile`, {
    height: '100%', 'overflow-y': 'auto', '-webkit-overflow-scrolling': 'touch',
  });

  const leaf = `${scope} {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  box-sizing: border-box;
  background: var(--paper);
  color: var(--ink);
  font-family: var(--font-ui);
}`;
  const shell = `${scope} .sb-app-shell {
  width: 100%;
  height: 100%;
  min-height: 100%;
  position: relative;
}`;
  if (root.nodes.at(-2)?.toString() !== leaf || root.last?.toString() !== shell) {
    root.append(`\n\n${leaf}\n\n${shell}`);
  }
}

/**
 * @param {string} rawCss
 * @param {string} [scopeClass] A single CSS class selector for the Obsidian leaf.
 * @returns {string}
 */
export function scopeCssForObsidian(rawCss, scopeClass = '.sb-obsidian-root') {
  validateScope(scopeClass);
  const root = postcss.parse(rawCss, { map: false });
  root.walkAtRules(atRule => {
    if (isRemoteImport(atRule)) atRule.remove();
  });
  root.walkRules(rule => {
    if (rule.parent.type === 'atrule' && keyframes.has(rule.parent.name.toLowerCase())) return;
    // PostCSS splits only top-level commas, preserving :is(), :not() and quoted attributes.
    const selectors = rule.selectors;
    const scoped = selectors.map(selector => scopeSelector(selector, scopeClass));
    if (scoped.some((selector, i) => selector !== selectors[i])) rule.selectors = [...new Set(scoped)];
  });
  root.walkDecls(decl => {
    const rule = decl.parent;
    if (rule.type !== 'rule' || (rule.parent.type === 'atrule' && keyframes.has(rule.parent.name.toLowerCase()))) return;
    if (cssKeyword(decl.prop) === 'position' && cssKeyword(decl.value).trim() === 'fixed') {
      decl.value = 'absolute';
    } else if (/100v[wh]/i.test(decl.value)) {
      // Leave strings and image URLs intact, including inside calc() and other functions.
      decl.value = decl.value.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|url\([^)]*\)|(?<![\w.])100v([wh])\b/gi,
        (token, axis) => axis ? '100cq' + axis.toLowerCase() : token);
    }
  });
  addLeafStyles(root, scopeClass);
  return root.toString();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [input, output] = process.argv.slice(2);
    if (process.argv.length !== 4) throw new Error('Usage: node scripts/scope-obsidian-css.mjs <in> <out|->');
    const css = scopeCssForObsidian(await readFile(input, 'utf8'));
    if (output === '-') process.stdout.write(css);
    else await writeFile(output, css);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
