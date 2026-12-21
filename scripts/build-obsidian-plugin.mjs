import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import postcss from 'postcss';
import { scopeCssForObsidian } from './scope-obsidian-css.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'dist-obsidian');
const leafChromePath = path.join(ROOT, 'src/obsidian/obsidianLeafChrome.css');
const leafPrefix = /^\.workspace-leaf-content\[data-type=(['"])inspiration-storyboard-view\1\](?=$|\s|>|:has\()/;

export function assertScopedLeafChrome(css) {
  const root = postcss.parse(css, { from: leafChromePath });
  root.walkAtRules(atRule => {
    if (!['media', 'container', 'supports'].includes(atRule.name)) {
      throw atRule.error('Only conditional groups are allowed in Obsidian leaf chrome');
    }
  });
  root.walkRules(rule => {
    // Only allow descendants and direct children. A sibling combinator after
    // the leaf (including after :has()) could style a different pane.
    for (const selector of rule.selectors) {
      if (!leafPrefix.test(selector) || /[+~|&\\]/.test(selector)) {
        throw rule.error('Selector must stay inside the inspiration-storyboard-view leaf: ' + selector);
      }
    }
  });
  root.walkDecls(decl => {
    if (decl.parent.type !== 'rule' || decl.prop.includes('\\')) {
      throw decl.error('Use unescaped properties inside scoped leaf rules');
    }
    if (decl.prop.toLowerCase() === 'position' && !/^(absolute|relative|static|sticky)$/i.test(decl.value.trim())) {
      throw decl.error('Use leaf-relative positioning. Fixed or indirect positions are forbidden');
    }
  });
}

function buildOfflineFontFaces() {
  const fontSpecs = [
    {
      family: 'Shantell Sans',
      weight: 400,
      style: 'normal',
      file: 'node_modules/@fontsource/shantell-sans/files/shantell-sans-latin-400-normal.woff2',
    },
    {
      family: 'Shantell Sans',
      weight: 500,
      style: 'normal',
      file: 'node_modules/@fontsource/shantell-sans/files/shantell-sans-latin-500-normal.woff2',
    },
    {
      family: 'Shantell Sans',
      weight: 600,
      style: 'normal',
      file: 'node_modules/@fontsource/shantell-sans/files/shantell-sans-latin-600-normal.woff2',
    },
    {
      family: 'Shantell Sans',
      weight: 700,
      style: 'normal',
      file: 'node_modules/@fontsource/shantell-sans/files/shantell-sans-latin-700-normal.woff2',
    },
    {
      family: 'Shantell Sans',
      weight: 500,
      style: 'italic',
      file: 'node_modules/@fontsource/shantell-sans/files/shantell-sans-latin-500-italic.woff2',
    },
    {
      family: 'Shantell Sans',
      weight: 600,
      style: 'italic',
      file: 'node_modules/@fontsource/shantell-sans/files/shantell-sans-latin-600-italic.woff2',
    },
    {
      family: 'Shantell Sans',
      weight: 700,
      style: 'italic',
      file: 'node_modules/@fontsource/shantell-sans/files/shantell-sans-latin-700-italic.woff2',
    },
    {
      family: 'IBM Plex Mono',
      weight: 400,
      style: 'normal',
      file: 'node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2',
    },
    {
      family: 'IBM Plex Mono',
      weight: 500,
      style: 'normal',
      file: 'node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2',
    },
    {
      family: 'IBM Plex Mono',
      weight: 600,
      style: 'normal',
      file: 'node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-600-normal.woff2',
    },
    {
      family: 'IBM Plex Mono',
      weight: 700,
      style: 'normal',
      file: 'node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-700-normal.woff2',
    },
  ];

  const blocks = [];
  for (const spec of fontSpecs) {
    const abs = path.join(ROOT, spec.file);
    if (!fs.existsSync(abs)) {
      throw new Error(`Missing offline font asset: ${spec.file}`);
    }
    const b64 = fs.readFileSync(abs).toString('base64');
    blocks.push(
      `@font-face {\n` +
        `  font-family: '${spec.family}';\n` +
        `  font-style: ${spec.style};\n` +
        `  font-weight: ${spec.weight};\n` +
        `  font-display: swap;\n` +
        `  src: url('data:font/woff2;base64,${b64}') format('woff2');\n` +
        `}`,
    );
  }
  return blocks.join('\n\n');
}

// Prepare the shared sheet once so writeObsidianStyles stays synchronous.
const rawCss = fs.readFileSync(path.join(ROOT, 'src/styles/app.css'), 'utf8');
const scopedCss = scopeCssForObsidian(rawCss, '.sb-obsidian-root');
const { code: minifiedCss } = await esbuild.transform(scopedCss, { loader: 'css', minify: true });

export function writeObsidianStyles(outDir) {
  const leafChrome = fs.readFileSync(leafChromePath, 'utf8');
  assertScopedLeafChrome(leafChrome);
  const css = [buildOfflineFontFaces(), minifiedCss.trimEnd(), leafChrome].join('\n\n');
  fs.writeFileSync(path.join(outDir, 'styles.css'), css, 'utf8');
}

async function run() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // 1. Bundle src/obsidian/main.ts -> dist-obsidian/main.js (CommonJS, zero Node built-ins)
  const result = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/obsidian/main.ts')],
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    jsx: 'automatic',
    minify: true,
    sourcemap: false,
    metafile: true,
    external: [
      'obsidian',
      'electron',
      '@codemirror/autocomplete',
      '@codemirror/collab',
      '@codemirror/commands',
      '@codemirror/language',
      '@codemirror/lint',
      '@codemirror/search',
      '@codemirror/state',
      '@codemirror/view',
      '@lezer/common',
      '@lezer/highlight',
      '@lezer/lr',
    ],
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.env.DEV': 'false',
    },
    outfile: path.join(OUT_DIR, 'main.js'),
  });

  const mainImports = Object.values(result.metafile.outputs)[0].imports.map(i => i.path);
  const forbiddenNodeImports = mainImports.filter(p => p.startsWith('node:') || ['fs', 'path', 'http', 'https', 'crypto', 'dns'].includes(p));
  if (forbiddenNodeImports.length > 0) {
    throw new Error(`Obsidian bundle contains forbidden Node imports: ${forbiddenNodeImports.join(', ')}`);
  }

  // 2. Keep host chrome outside the shared web-app scoper.
  writeObsidianStyles(OUT_DIR);

  // 3. Copy manifest.json
  fs.copyFileSync(
    path.join(ROOT, 'src/obsidian/manifest.json'),
    path.join(OUT_DIR, 'manifest.json'),
  );

  // 4. Copy offline Rubber Hose UI Web Components
  const hoseSrc = path.join(ROOT, 'public/rubber-hose-ui');
  const hoseDst = path.join(OUT_DIR, 'rubber-hose-ui');
  fs.rmSync(hoseDst, { recursive: true, force: true });
  fs.cpSync(hoseSrc, hoseDst, { recursive: true });

  const mainSizeKB = (fs.statSync(path.join(OUT_DIR, 'main.js')).size / 1024).toFixed(1);
  const cssSizeKB = (fs.statSync(path.join(OUT_DIR, 'styles.css')).size / 1024).toFixed(1);
  console.log(
    JSON.stringify(
      {
        status: 'BUILT',
        outDir: OUT_DIR,
        mainSizeKB: Number(mainSizeKB),
        stylesSizeKB: Number(cssSizeKB),
        externalImports: mainImports,
        rubberHoseFiles: fs.readdirSync(hoseDst).length,
      },
      null,
      2,
    ),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}
