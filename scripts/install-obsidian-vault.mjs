import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractBoardAssetPaths,
  parseBoardFromMarkdown,
  rewriteBoardAssetPaths,
  serializeBoardToMarkdown,
  STORYBOARD_MD_SUFFIX,
} from '../src/core/storyboardMarkdown.ts';
import { normalizeAssetPath, validateBoardDocument } from '../src/core/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST_OBSIDIAN = path.join(ROOT, 'dist-obsidian');
const CONTENT_DIR = path.join(ROOT, 'content');

const vaultPath = process.argv[2];
const forceBoards = process.argv.includes('--force-boards');

if (!vaultPath) {
  console.error('Usage: node scripts/install-obsidian-vault.mjs "<vaultPath>" [--force-boards]');
  process.exit(1);
}

const resolvedVault = path.resolve(vaultPath);
if (!fs.existsSync(path.join(resolvedVault, '.obsidian'))) {
  console.error(`Not an Obsidian Vault (missing .obsidian folder): ${resolvedVault}`);
  process.exit(1);
}
if (!fs.existsSync(path.join(DIST_OBSIDIAN, 'main.js'))) {
  console.error('Run npm run build:obsidian first so dist-obsidian/main.js exists.');
  process.exit(1);
}

const PLUGIN_ID = 'inspiration-storyboard';
const BOARDS_FOLDER = 'Storyboard';
const ATTACHMENTS_FOLDER = 'Attachment transfer🚒/Storyboard';

const pluginDir = path.join(resolvedVault, '.obsidian', 'plugins', PLUGIN_ID);
const boardsDir = path.join(resolvedVault, BOARDS_FOLDER);
const attachmentsDir = path.join(resolvedVault, ATTACHMENTS_FOLDER);
const communityPath = path.join(resolvedVault, '.obsidian', 'community-plugins.json');

function enabledPlugins() {
  if (!fs.existsSync(communityPath)) return [];
  try {
    const list = JSON.parse(fs.readFileSync(communityPath, 'utf8'));
    if (Array.isArray(list) && list.every(id => typeof id === 'string')) return list;
  } catch (error) {
    console.error(`Cannot read ${communityPath}: ${error.message}`);
    process.exit(1);
  }
  console.error(`Expected a JSON array of plugin IDs in ${communityPath}`);
  process.exit(1);
}

function writeCommunityPlugins(list) {
  const text = JSON.stringify(list, null, 2) + '\n';
  // Virtual filesystems may only support replacing a whole value in one write.
  if (!fs.renameSync) return fs.writeFileSync(communityPath, text, 'utf8');
  const temp = `${communityPath}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(temp, 'wx');
  try {
    try {
      fs.writeFileSync(fd, text);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, communityPath);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

// Validate all inputs before changing the installation or writing any wikilinks.
const plugins = enabledPlugins();
const sourceBoardsDir = path.join(CONTENT_DIR, 'boards');
const sources = new Map();
const boards = [];
for (const file of fs.readdirSync(sourceBoardsDir).sort()) {
  if (!file.endsWith('.json')) continue;
  const board = JSON.parse(fs.readFileSync(path.join(sourceBoardsDir, file), 'utf8'));
  if (!validateBoardDocument(board)) throw new Error(`Invalid source board: ${file}`);
  for (const asset of extractBoardAssetPaths(board)) {
    const src = path.join(ROOT, normalizeAssetPath(asset));
    if (!fs.existsSync(src)) throw new Error(`Missing source asset for ${file}: ${src}`);
    sources.set(asset, src);
  }
  boards.push(board);
}

fs.mkdirSync(pluginDir, { recursive: true });
fs.mkdirSync(boardsDir, { recursive: true });
fs.mkdirSync(attachmentsDir, { recursive: true });

// 1. Install plugin bundle files (never overwrite existing data.json)
for (const name of ['manifest.json', 'main.js', 'styles.css']) {
  fs.copyFileSync(path.join(DIST_OBSIDIAN, name), path.join(pluginDir, name));
}
fs.rmSync(path.join(pluginDir, 'rubber-hose-ui'), { recursive: true, force: true });
fs.cpSync(path.join(DIST_OBSIDIAN, 'rubber-hose-ui'), path.join(pluginDir, 'rubber-hose-ui'), {
  recursive: true,
});

// 2. Migrate curated local boards & assets into Storyboard/*.storyboard.md + Attachment transfer🚒/Storyboard/
const migratedBoards = [];
const copiedAssets = new Map();

function copyAsset(asset) {
  const src = sources.get(asset);
  if (copiedAssets.has(src)) return copiedAssets.get(src);
  const { name, ext, base } = path.parse(src);
  let filename = base;
  let bytes;
  let hash;
  for (let i = 1; ; i++) {
    const dest = path.join(attachmentsDir, filename);
    if (!fs.existsSync(dest)) {
      fs.copyFileSync(src, dest, fs.constants?.COPYFILE_EXCL);
      break;
    }
    bytes ??= fs.readFileSync(src);
    if (!Buffer.isBuffer(bytes)) throw new Error(`Cannot compare binary contents of ${base}`);
    if (bytes.equals(fs.readFileSync(dest))) break;
    hash ??= process.getBuiltinModule('node:crypto').hash('sha256', bytes).slice(0, 8);
    filename = `${name}-${hash}${i === 1 ? '' : '-' + i}${ext}`;
  }
  const link = `${ATTACHMENTS_FOLDER}/${filename}`;
  copiedAssets.set(src, link);
  return link;
}

function collectExistingBoardPathsById(dir, out = new Map()) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectExistingBoardPathsById(full, out);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(STORYBOARD_MD_SUFFIX)) {
      const parsed = parseBoardFromMarkdown(fs.readFileSync(full, 'utf8'));
      if (parsed.ok) out.set(parsed.board.id, full);
    }
  }
  return out;
}

const existingBoardsById = collectExistingBoardPathsById(boardsDir);

function boardFilename(board) {
  const safeTitle = board.title
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*#^[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+|[. ]+$/g, '') || board.slug;
  for (let i = 0; ; i++) {
    const suffix = i === 0 ? '' : i === 1 ? ` (${board.slug})` : ` (${board.slug} ${i})`;
    const name = safeTitle + suffix + STORYBOARD_MD_SUFFIX;
    const dest = path.join(boardsDir, name);
    if (!fs.existsSync(dest)) return name;
    const existing = parseBoardFromMarkdown(fs.readFileSync(dest, 'utf8'));
    if (existing.ok && existing.board.id === board.id && existing.board.slug === board.slug) return name;
  }
}

const boardOrder = [];
for (const board of boards) {
  // Never re-create a seed board at root if the user moved it into a Project subfolder!
  const existingLocation = existingBoardsById.get(board.id);
  if (existingLocation && !forceBoards) {
    boardOrder.push(board.slug);
    migratedBoards.push(`${path.relative(resolvedVault, existingLocation)} (kept existing)`);
    continue;
  }
  const mdName = boardFilename(board);
  const mdPath = path.join(boardsDir, mdName);
  if (!fs.existsSync(mdPath) || forceBoards) {
    const migrated = rewriteBoardAssetPaths(board, copyAsset);
    fs.writeFileSync(mdPath, serializeBoardToMarkdown(migrated), { flag: forceBoards ? 'w' : 'wx' });
    migratedBoards.push(mdName);
  }
  boardOrder.push(board.slug);
}

// 3. Seed plugin data.json if absent (preserves user settings/inbox if already installed)
const dataJsonPath = path.join(pluginDir, 'data.json');
if (!fs.existsSync(dataJsonPath)) {
  const siteJson = JSON.parse(fs.readFileSync(path.join(CONTENT_DIR, 'site.json'), 'utf8'));
  const initialData = {
    boardsFolder: BOARDS_FOLDER,
    attachmentsFolder: ATTACHMENTS_FOLDER,
    autoOpenStoryboardMarkdown: true,
    site: {
      ...siteJson,
      boardOrder,
    },
    inbox: [],
  };
  fs.writeFileSync(dataJsonPath, JSON.stringify(initialData, null, 2) + '\n', 'utf8');
}

// 4. Enable plugin in .obsidian/community-plugins.json (idempotent, never drops existing plugins)
if (!plugins.includes(PLUGIN_ID)) writeCommunityPlugins([...plugins, PLUGIN_ID]);

console.log(
  JSON.stringify(
    {
      status: 'INSTALLED',
      vault: resolvedVault,
      pluginDir,
      boardsDir,
      attachmentsDir,
      migratedBoards,
      copiedAssetsCount: copiedAssets.size,
      communityEnabled: true,
    },
    null,
    2,
  ),
);
