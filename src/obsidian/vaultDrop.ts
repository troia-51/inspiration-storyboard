import type { App } from 'obsidian';
import { TFile, normalizePath } from 'obsidian';
import { normalizeVaultLinkPath } from '../core/projects';
import { isStoryboardMarkdownPath } from '../core/storyboardMarkdown';

interface InternalDragManager {
  draggable?: {
    type?: string;
    file?: unknown;
    files?: unknown[];
  } | null;
}

/**
 * Safely resolve local Vault files dropped onto a Storyboard canvas from Obsidian's File Explorer.
 * Uses feature detection for Obsidian's internal dragManager and falls back to same-vault
 * `obsidian://open` URIs. Rejects folders, hidden config dirs, external paths, and the active board itself.
 */
export function resolveDroppedVaultFilesFromObsidian(
  app: App,
  dataTransfer: DataTransfer | null | undefined,
  currentBoardPath?: string | null,
): string[] {
  const candidates: TFile[] = [];
  const seen = new Set<string>();
  const configPrefix = normalizePath(app.vault.configDir || '.obsidian') + '/';
  const currentClean = currentBoardPath ? normalizePath(currentBoardPath) : null;

  const pushFile = (maybeFile: unknown) => {
    if (!(maybeFile instanceof TFile)) return;
    const clean = normalizeVaultLinkPath(normalizePath(maybeFile.path));
    if (!clean) return;
    if (clean.startsWith(configPrefix)) return;
    if (currentClean && clean === currentClean) return;
    if (isStoryboardMarkdownPath(clean)) return;
    if (seen.has(clean)) return;
    seen.add(clean);
    candidates.push(maybeFile);
  };

  // 1. Feature-detected Obsidian dragManager (most reliable inside desktop Electron)
  const dm = (app as unknown as { dragManager?: InternalDragManager }).dragManager;
  if (dm?.draggable) {
    if (dm.draggable.file) pushFile(dm.draggable.file);
    if (Array.isArray(dm.draggable.files)) {
      for (const f of dm.draggable.files) pushFile(f);
    }
  }

  // 2. Fallback: parse same-vault obsidian://open?vault=...&file=... URIs
  if (candidates.length === 0 && dataTransfer) {
    const rawParts = [dataTransfer.getData('text/plain'), dataTransfer.getData('text/uri-list')].filter(Boolean);
    const vaultName = app.vault.getName();
    for (const rawText of rawParts) {
      for (const line of rawText.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.toLowerCase().startsWith('obsidian://open')) continue;
        try {
          const url = new URL(trimmed);
          const targetVault = url.searchParams.get('vault');
          const targetFile = url.searchParams.get('file');
          if (targetVault && vaultName && targetVault !== vaultName) continue;
          if (!targetFile) continue;
          const decoded = normalizePath(targetFile);
          const direct = app.vault.getAbstractFileByPath(decoded);
          if (direct instanceof TFile) {
            pushFile(direct);
            continue;
          }
          if (!decoded.toLowerCase().endsWith('.md')) {
            const withMd = app.vault.getAbstractFileByPath(decoded + '.md');
            if (withMd instanceof TFile) pushFile(withMd);
          }
        } catch {
          // Ignore malformed URI lines
        }
      }
    }
  }

  return candidates.map(file => normalizePath(file.path));
}
