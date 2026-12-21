import { normalizePath, type App, type TAbstractFile, type TFile } from 'obsidian';
import { extractVaultNotePreview, parseObsidianLink, type VaultNoteCaptureResult } from '../core/obsidianLinkParser';
import { fileTitleFromVaultPath, normalizeVaultLinkPath } from '../core/projects';
import { isStoryboardMarkdownPath } from '../core/storyboardMarkdown';

function isFile(entry: TAbstractFile): entry is TFile {
  return 'extension' in entry;
}

export async function captureVaultNoteSnapshotFromObsidian(
  app: App, rawInput: string, currentBoardPath?: string | null,
): Promise<VaultNoteCaptureResult> {
  const link = parseObsidianLink(rawInput);
  if (!link) return { ok: false, reason: 'not-obsidian-link', message: 'Paste a single Obsidian link.' };
  const { vault, metadataCache } = app;
  if (link.kind === 'obsidian-uri' && link.targetVault && link.targetVault !== vault.getName()) {
    return { ok: false, reason: 'wrong-vault', message: 'This link belongs to a different Obsidian vault.' };
  }

  const blocked = { ok: false, reason: 'blocked-file', message: 'This vault file cannot be linked.' } as const;
  const boardPath = currentBoardPath ? normalizePath(currentBoardPath) : '';
  const configDir = normalizePath(vault.configDir || '.obsidian').toLowerCase();
  const allowedPath = (path: string) => {
    const clean = normalizeVaultLinkPath(path);
    if (!clean || clean === boardPath || isStoryboardMarkdownPath(clean)) return null;
    const lower = clean.toLowerCase();
    for (const dir of ['.obsidian', configDir]) {
      if (dir && (lower === dir || lower.startsWith(dir + '/'))) return null;
    }
    return clean;
  };

  // Check both the supplied path and the actual destination of a short wikilink.
  const target = allowedPath(link.file);
  if (!target) return blocked;
  // A folder and its sibling Markdown note can share the same link name.
  let matchedFolder = false;
  const asFile = (entry: TAbstractFile | null | undefined) => {
    if (!entry) return null;
    if (isFile(entry)) return entry;
    matchedFolder = true;
    return null;
  };
  const file = asFile(vault.getAbstractFileByPath(target))
    ?? asFile(vault.getAbstractFileByPath(target + '.md'))
    ?? asFile(metadataCache?.getFirstLinkpathDest(target, boardPath));
  if (!file) {
    if (matchedFolder) return blocked;
    return { ok: false, reason: 'not-found', message: 'File not found in this vault.' };
  }
  const path = allowedPath(file.path);
  if (!path) return blocked;
  if (!/\.md$/i.test(path)) {
    return { ok: true, snapshot: { path, title: fileTitleFromVaultPath(path), tags: [] } };
  }

  // TFile.path changes in place on rename. Check again before retrying or using the result.
  let markdown = await vault.cachedRead?.(file).catch(() => undefined);
  if (markdown === undefined) {
    if (!allowedPath(file.path)) return blocked;
    try {
      markdown = await vault.read(file);
    } catch {
      return { ok: false, reason: 'not-found', message: 'Could not read the note in this vault.' };
    }
  }
  const cleanPath = allowedPath(file.path);
  if (!cleanPath) return blocked;
  const preview = extractVaultNotePreview(markdown, fileTitleFromVaultPath(cleanPath));
  return { ok: true, snapshot: { path: cleanPath, ...preview } };
}
