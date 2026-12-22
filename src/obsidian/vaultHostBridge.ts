import { FileView, Notice, TFile, TFolder, normalizePath, requestUrl, type Plugin, type WorkspaceLeaf } from 'obsidian';
import type { ObsidianVaultHost, VaultChangeListener, VaultFileLike } from './vaultAdapter';
import { resolveDroppedVaultFilesFromObsidian } from './vaultDrop';
import { openVaultFilePicker } from './vaultFilePicker';
import { captureVaultNoteSnapshotFromObsidian } from './vaultNoteCapture';

export interface VaultHostBridgeContext extends Required<Pick<ObsidianVaultHost,
  'pendingDrafts' | 'boardCache' | 'layoutCache' | 'getSettings' | 'saveSettings' | 'updateSettings'
>> {
  readonly app: Plugin['app'];
  isUnloaded(): boolean;
  internalWrites: Map<string, { file: TFile; size: number }>;
  vaultChangeListeners: Set<VaultChangeListener>;
  vaultRenameListeners: Set<(oldPath: string, newPath: string) => void>;
  openFileAsMarkdown(filePath: string, preferredLeaf?: WorkspaceLeaf): Promise<void>;
}

export function createVaultHost(ctx: VaultHostBridgeContext): ObsidianVaultHost {
  const requireCurrentFile = (file: VaultFileLike) => {
    const found = ctx.app.vault.getAbstractFileByPath(normalizePath(file.path));
    if (!(found instanceof TFile)) throw new Error(`File not found: ${file.path}`);
    if (file instanceof TFile && found !== file) throw new Error(`File was replaced: ${file.path}`);
    return found;
  };
  type ProcessUpdate = { file: TFile; release?: () => void };
  let updating: ProcessUpdate | undefined;
  return {
    pendingDrafts: ctx.pendingDrafts,
    isSameFile: (a, b) => a === b,
    // An in-flight read or create can finish after the plugin has unloaded.
    get boardCache() { return ctx.isUnloaded() ? undefined : ctx.boardCache; },
    get layoutCache() { return ctx.isUnloaded() ? undefined : ctx.layoutCache; },
    markInternalWrite: (filePath, raw, expectedSize) => {
      if (ctx.isUnloaded() || !updating || updating.file.path !== filePath) return;
      const path = normalizePath(filePath);
      const token = { file: updating.file, size: expectedSize ?? new TextEncoder().encode(raw).byteLength };
      ctx.internalWrites.set(path, token);
      // The echo can arrive after asynchronous I/O, but never suppress a peer edit after process settles.
      updating.release = () => {
        if (ctx.internalWrites.get(path) === token) ctx.internalWrites.delete(path);
      };
    },
    getMarkdownFiles: () => ctx.app.vault.getMarkdownFiles(),
    getFileByPath: (path: string): VaultFileLike | null => {
      const clean = normalizePath(path);
      const found = ctx.app.vault.getAbstractFileByPath(clean);
      return found instanceof TFile ? found : null;
    },
    readFile: async file => ctx.app.vault.read(requireCurrentFile(file)),
    createFile: async (path: string, content: string): Promise<VaultFileLike> => {
      const clean = normalizePath(path);
      return ctx.app.vault.create(clean, content);
    },
    processFile: async (
      file: VaultFileLike,
      updater: (current: string) => string,
    ): Promise<string> => {
      const found = requireCurrentFile(file);
      const active: ProcessUpdate = { file: found };
      try {
        return await ctx.app.vault.process(found, raw => {
          requireCurrentFile(found);
          const previous = updating;
          updating = active;
          try {
            return updater(raw);
          } finally {
            updating = previous;
          }
        });
      } finally {
        active.release?.();
      }
    },
    trashFile: async (file: VaultFileLike): Promise<void> => {
      const found = requireCurrentFile(file);
      const fm = ctx.app.fileManager as unknown as { trashFile?: (f: TFile) => Promise<void> };
      if (typeof fm.trashFile === 'function') {
        await fm.trashFile(found);
      } else {
        await ctx.app.vault.trash(found, false);
      }
    },
    renameFile: async (file: VaultFileLike, newPath: string): Promise<VaultFileLike> => {
      const found = requireCurrentFile(file);
      const cleanDest = normalizePath(newPath);
      await ctx.app.fileManager.renameFile(found, cleanDest);
      return found;
    },
    listProjectFolders: (boardsFolder: string): string[] => {
      const clean = normalizePath(boardsFolder || 'Storyboard');
      const root = clean === '/' || clean === '.'
        ? ctx.app.vault.getRoot()
        : ctx.app.vault.getAbstractFileByPath(clean);
      if (!(root instanceof TFolder)) return [];
      const configDir = normalizePath(ctx.app.vault.configDir || '.obsidian');
      return root.children
        .filter((child): child is TFolder => child instanceof TFolder && !child.name.startsWith('.') && child.path !== configDir)
        .map(child => child.name);
    },
    revealFile: async (filePath: string): Promise<boolean> => {
      const found = ctx.app.vault.getAbstractFileByPath(normalizePath(filePath));
      if (!(found instanceof TFile)) return false;
      const leaves = ctx.app.workspace.getLeavesOfType('file-explorer');
      const explorer = leaves[0]?.view as unknown as { revealInFolder?: (f: TFile) => void } | undefined;
      if (explorer && typeof explorer.revealInFolder === 'function') {
        ctx.app.workspace.revealLeaf(leaves[0]);
        explorer.revealInFolder(found);
        return true;
      }
      try {
        await navigator.clipboard?.writeText?.(found.path);
        new Notice(`Copied path: ${found.path}`);
        return true;
      } catch {
        return false;
      }
    },
    pickVaultFile: (): Promise<string | null> => openVaultFilePicker(ctx.app),
    resolveDroppedVaultFiles: (dataTransfer, currentBoardPath) =>
      resolveDroppedVaultFilesFromObsidian(ctx.app, dataTransfer, currentBoardPath),
    resolveVaultNoteLink: (rawInput, currentBoardPath) =>
      captureVaultNoteSnapshotFromObsidian(ctx.app, rawInput, currentBoardPath),
    openVaultFile: async (vaultPath: string): Promise<void> => {
      const clean = normalizePath(vaultPath);
      const found = ctx.app.vault.getAbstractFileByPath(clean);
      if (!(found instanceof TFile)) {
        new Notice(`Linked Vault file not found: ${clean}`);
        return;
      }
      // Reuse an already-open leaf showing this file if present (markdown, PDF, image, canvas)
      let existingLeaf: WorkspaceLeaf | null = null;
      ctx.app.workspace.iterateAllLeaves(leaf => {
        if (existingLeaf) return;
        if (leaf.view instanceof FileView && leaf.view.file?.path === found.path) {
          existingLeaf = leaf;
        }
      });
      if (existingLeaf) {
        ctx.app.workspace.revealLeaf(existingLeaf);
        ctx.app.workspace.setActiveLeaf(existingLeaf, { focus: true });
        return;
      }
      const activeLeaf = ctx.app.workspace.getMostRecentLeaf();
      const splitLeaf = activeLeaf
        ? ctx.app.workspace.createLeafBySplit(activeLeaf, 'vertical')
        : ctx.app.workspace.getLeaf('split');
      await splitLeaf.openFile(found, { active: true });
    },
    subscribeVaultChange: listener => {
      ctx.vaultChangeListeners.add(listener);
      return () => { ctx.vaultChangeListeners.delete(listener); };
    },
    subscribeVaultRename: listener => {
      ctx.vaultRenameListeners.add(listener);
      return () => {
        ctx.vaultRenameListeners.delete(listener);
      };
    },
    ensureFolder: async (folderPath: string): Promise<void> => {
      const clean = normalizePath(folderPath);
      if (!clean || clean === '.') return;
      const segments = clean.split('/').filter(Boolean);
      let acc = '';
      for (const seg of segments) {
        acc = acc ? `${acc}/${seg}` : seg;
        const existing = ctx.app.vault.getAbstractFileByPath(acc);
        if (existing instanceof TFolder) continue;
        if (!existing && !(await ctx.app.vault.adapter.exists(acc))) {
          try {
            await ctx.app.vault.createFolder(acc);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (!/already exists/i.test(msg)) throw err;
          }
        }
      }
    },
    exists: async (path: string): Promise<boolean> => {
      return ctx.app.vault.adapter.exists(normalizePath(path));
    },
    createBinary: async (path: string, data: ArrayBuffer): Promise<VaultFileLike> => {
      return ctx.app.vault.createBinary(normalizePath(path), data);
    },
    getResourcePath: (path: string): string => {
      const clean = normalizePath(path);
      const found = ctx.app.vault.getAbstractFileByPath(clean);
      if (found instanceof TFile) {
        return ctx.app.vault.getResourcePath(found);
      }
      return ctx.app.vault.adapter.getResourcePath(clean);
    },
    requestUrl: async req => {
      const res = await requestUrl({
        url: req.url,
        method: req.method ?? 'GET',
        headers: req.headers,
        throw: req.throw ?? false,
      });
      return {
        status: res.status,
        headers: res.headers,
        get text() {
          return res.text;
        },
        get json() {
          try {
            return res.json;
          } catch {
            return undefined;
          }
        },
        get arrayBuffer() {
          return res.arrayBuffer;
        },
      };
    },
    getSettings: ctx.getSettings,
    saveSettings: ctx.saveSettings,
    updateSettings: ctx.updateSettings,
    onOpenAsMarkdown: (filePath: string) => {
      void ctx.openFileAsMarkdown(filePath);
    },
    onOpenLeafAsMarkdown: (filePath: string, leaf: unknown) => {
      void ctx.openFileAsMarkdown(filePath, leaf as WorkspaceLeaf);
    },
  };
}
