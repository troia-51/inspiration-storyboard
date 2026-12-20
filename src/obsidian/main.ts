import {
  FileView,
  FuzzySuggestModal,
  MarkdownView,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  TFolder,
  WorkspaceLeaf,
  normalizePath,
  requestUrl,
} from 'obsidian';
import { createBoard } from '../core/store';
import {
  STORYBOARD_MD_SUFFIX,
  hasStoryboardFrontmatter,
  isStoryboardMarkdownPath,
  parseBoardFromMarkdown,
  serializeBoardToMarkdown,
} from '../core/storyboardMarkdown';
import { StoryboardView, VIEW_TYPE_STORYBOARD } from './StoryboardView';
import {
  DEFAULT_OBSIDIAN_SETTINGS,
  type ObsidianStoryboardSettings,
  type ObsidianVaultHost,
  type VaultFileLike,
} from './vaultAdapter';
import { resolveDroppedVaultFilesFromObsidian } from './vaultDrop';

function openVaultFilePicker(app: Plugin['app']): Promise<string | null> {
  if (typeof FuzzySuggestModal !== 'function') return Promise.resolve(null);
  return new Promise(resolve => {
    class VaultFilePickerModal extends FuzzySuggestModal<TFile> {
      private readonly files: TFile[];
      private resolved = false;

      constructor() {
        super(app);
        const configPrefix = normalizePath(app.vault.configDir || '.obsidian') + '/';
        this.files = app.vault
          .getFiles()
          .filter(file => !file.path.startsWith(configPrefix) && !isStoryboardMarkdownPath(file.path))
          .sort((a, b) => (b.stat?.mtime ?? 0) - (a.stat?.mtime ?? 0));
        this.setPlaceholder('Link a local Vault note or file (.md, .pdf, image)…');
      }

      getItems(): TFile[] {
        return this.files;
      }

      getItemText(file: TFile): string {
        return file.path;
      }

      renderSuggestion(match: { item: TFile }, el: HTMLElement): void {
        const file = match.item;
        el.createDiv({ text: file.basename + (file.extension === 'md' ? '' : `.${file.extension}`) });
        el.createEl('small', { text: file.path, cls: 'sb-picker-subpath' });
      }

      onChooseItem(file: TFile): void {
        this.resolved = true;
        resolve(normalizePath(file.path));
      }

      onClose(): void {
        super.onClose();
        window.setTimeout(() => {
          if (!this.resolved) resolve(null);
        }, 0);
      }
    }

    new VaultFilePickerModal().open();
  });
}

function mergeSettings(raw: unknown): ObsidianStoryboardSettings {
  if (!raw || typeof raw !== 'object') {
    return structuredClone(DEFAULT_OBSIDIAN_SETTINGS);
  }
  const obj = raw as Partial<ObsidianStoryboardSettings>;
  return {
    boardsFolder:
      typeof obj.boardsFolder === 'string' && obj.boardsFolder.trim()
        ? normalizePath(obj.boardsFolder.trim())
        : DEFAULT_OBSIDIAN_SETTINGS.boardsFolder,
    attachmentsFolder:
      typeof obj.attachmentsFolder === 'string' && obj.attachmentsFolder.trim()
        ? normalizePath(obj.attachmentsFolder.trim())
        : DEFAULT_OBSIDIAN_SETTINGS.attachmentsFolder,
    autoOpenStoryboardMarkdown:
      typeof obj.autoOpenStoryboardMarkdown === 'boolean'
        ? obj.autoOpenStoryboardMarkdown
        : DEFAULT_OBSIDIAN_SETTINGS.autoOpenStoryboardMarkdown,
    site: {
      ...DEFAULT_OBSIDIAN_SETTINGS.site,
      ...(obj.site && typeof obj.site === 'object' ? obj.site : {}),
    },
    inbox: Array.isArray(obj.inbox) ? obj.inbox : [],
  };
}

export default class InspirationStoryboardPlugin extends Plugin {
  public settings: ObsidianStoryboardSettings = structuredClone(DEFAULT_OBSIDIAN_SETTINGS);
  private readonly markdownOverrideByLeaf = new WeakMap<WorkspaceLeaf, string>();
  private readonly leafInterceptGen = new WeakMap<WorkspaceLeaf, number>();
  private readonly leafInFlightFile = new WeakMap<WorkspaceLeaf, string>();
  private readonly vaultRenameListeners = new Set<(oldPath: string, newPath: string) => void>();
  private unloaded = false;

  async onload(): Promise<void> {
    this.unloaded = false;
    this.settings = mergeSettings(await this.loadData());

    const pluginDir = normalizePath(`${this.app.vault.configDir}/plugins/${this.manifest.id}`);
    const rubberHoseBasePath = this.app.vault.adapter.getResourcePath(
      normalizePath(`${pluginDir}/rubber-hose-ui`),
    );
    const resolveRubberHoseUrl = (name: string) =>
      this.app.vault.adapter.getResourcePath(normalizePath(`${pluginDir}/rubber-hose-ui/${name}.js`));

    const host = this.createVaultHost();

    this.registerView(
      VIEW_TYPE_STORYBOARD,
      (leaf: WorkspaceLeaf) =>
        new StoryboardView(leaf, host, rubberHoseBasePath, resolveRubberHoseUrl),
    );

    this.addRibbonIcon('layout-grid', 'Open Inspiration Storyboard', () => {
      void this.openWorkspaceLeaf();
    });

    this.addCommand({
      id: 'open-storyboard-workspace',
      name: 'Open Inspiration Storyboard',
      callback: () => {
        void this.openWorkspaceLeaf();
      },
    });

    this.addCommand({
      id: 'create-new-storyboard',
      name: 'Create new storyboard (.storyboard.md)',
      callback: () => {
        void this.createAndOpenNewStoryboard();
      },
    });

    this.addCommand({
      id: 'toggle-storyboard-markdown-view',
      name: 'Switch between Storyboard View and Markdown View',
      callback: () => {
        void this.toggleActiveLeafView();
      },
    });

    this.addSettingTab(new InspirationStoryboardSettingTab(this.app, this));

    this.registerEvent(
      this.app.workspace.on('file-open', file => {
        const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
        const leaf = activeView?.leaf;
        if (leaf) {
          this.attachMarkdownToggleAction(leaf);
        }
        if (!file || !(file instanceof TFile)) return;
        if (!leaf || activeView.file?.path !== file.path) return;
        void this.maybeInterceptStoryboardFile(file, leaf);
      }),
    );

    this.registerEvent(
      this.app.workspace.on('active-leaf-change', leaf => {
        if (!leaf) return;
        this.attachMarkdownToggleAction(leaf);
      }),
    );

    if (typeof this.app.vault.on === 'function') {
      this.registerEvent(
        this.app.vault.on('rename', (file, oldPath) => {
          const nextPath = normalizePath(file.path);
          const prevPath = normalizePath(oldPath);
          for (const listener of this.vaultRenameListeners) {
            try {
              listener(prevPath, nextPath);
            } catch {
              // Isolate listener errors
            }
          }
        }),
      );
    }
  }

  onunload(): void {
    this.unloaded = true;
    this.vaultRenameListeners.clear();
  }

  public async persistSettings(next: ObsidianStoryboardSettings): Promise<void> {
    await this.saveData(next);
    this.settings = next;
  }

  private createVaultHost(): ObsidianVaultHost {
    return {
      getMarkdownFiles: () => this.app.vault.getMarkdownFiles(),
      getFileByPath: (path: string): VaultFileLike | null => {
        const clean = normalizePath(path);
        const found = this.app.vault.getAbstractFileByPath(clean);
        return found instanceof TFile ? found : null;
      },
      readFile: async (file: VaultFileLike): Promise<string> => {
        const found = this.app.vault.getAbstractFileByPath(normalizePath(file.path));
        if (!(found instanceof TFile)) throw new Error(`File not found: ${file.path}`);
        return this.app.vault.read(found);
      },
      createFile: async (path: string, content: string): Promise<VaultFileLike> => {
        const clean = normalizePath(path);
        return this.app.vault.create(clean, content);
      },
      processFile: async (
        file: VaultFileLike,
        updater: (current: string) => string,
      ): Promise<string> => {
        const found = this.app.vault.getAbstractFileByPath(normalizePath(file.path));
        if (!(found instanceof TFile)) throw new Error(`File not found: ${file.path}`);
        return this.app.vault.process(found, updater);
      },
      trashFile: async (file: VaultFileLike): Promise<void> => {
        const found = this.app.vault.getAbstractFileByPath(normalizePath(file.path));
        if (!(found instanceof TFile)) return;
        const fm = this.app.fileManager as unknown as { trashFile?: (f: TFile) => Promise<void> };
        if (typeof fm.trashFile === 'function') {
          await fm.trashFile(found);
        } else {
          await this.app.vault.trash(found, false);
        }
      },
      renameFile: async (file: VaultFileLike, newPath: string): Promise<VaultFileLike> => {
        const found = this.app.vault.getAbstractFileByPath(normalizePath(file.path));
        if (!(found instanceof TFile)) throw new Error(`File not found: ${file.path}`);
        const cleanDest = normalizePath(newPath);
        await this.app.fileManager.renameFile(found, cleanDest);
        return found;
      },
      listProjectFolders: (boardsFolder: string): string[] => {
        const clean = normalizePath(boardsFolder || 'Storyboard');
        const root = clean === '/' || clean === '.'
          ? this.app.vault.getRoot()
          : this.app.vault.getAbstractFileByPath(clean);
        if (!(root instanceof TFolder)) return [];
        const configDir = normalizePath(this.app.vault.configDir || '.obsidian');
        return root.children
          .filter((child): child is TFolder => child instanceof TFolder && !child.name.startsWith('.') && child.path !== configDir)
          .map(child => child.name);
      },
      revealFile: async (filePath: string): Promise<boolean> => {
        const found = this.app.vault.getAbstractFileByPath(normalizePath(filePath));
        if (!(found instanceof TFile)) return false;
        const leaves = this.app.workspace.getLeavesOfType('file-explorer');
        const explorer = leaves[0]?.view as unknown as { revealInFolder?: (f: TFile) => void } | undefined;
        if (explorer && typeof explorer.revealInFolder === 'function') {
          this.app.workspace.revealLeaf(leaves[0]);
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
      pickVaultFile: (): Promise<string | null> => openVaultFilePicker(this.app),
      resolveDroppedVaultFiles: (dataTransfer, currentBoardPath) =>
        resolveDroppedVaultFilesFromObsidian(this.app, dataTransfer, currentBoardPath),
      openVaultFile: async (vaultPath: string): Promise<void> => {
        const clean = normalizePath(vaultPath);
        const found = this.app.vault.getAbstractFileByPath(clean);
        if (!(found instanceof TFile)) {
          new Notice(`Linked Vault file not found: ${clean}`);
          return;
        }
        // Reuse an already-open leaf showing this file if present (markdown, PDF, image, canvas)
        let existingLeaf: WorkspaceLeaf | null = null;
        this.app.workspace.iterateAllLeaves(leaf => {
          if (existingLeaf) return;
          if (leaf.view instanceof FileView && leaf.view.file?.path === found.path) {
            existingLeaf = leaf;
          }
        });
        if (existingLeaf) {
          this.app.workspace.revealLeaf(existingLeaf);
          this.app.workspace.setActiveLeaf(existingLeaf, { focus: true });
          return;
        }
        const activeLeaf = this.app.workspace.getMostRecentLeaf();
        const splitLeaf = activeLeaf
          ? this.app.workspace.createLeafBySplit(activeLeaf, 'vertical')
          : this.app.workspace.getLeaf('split');
        await splitLeaf.openFile(found, { active: true });
      },
      subscribeVaultRename: listener => {
        this.vaultRenameListeners.add(listener);
        return () => {
          this.vaultRenameListeners.delete(listener);
        };
      },
      ensureFolder: async (folderPath: string): Promise<void> => {
        const clean = normalizePath(folderPath);
        if (!clean || clean === '.') return;
        const segments = clean.split('/').filter(Boolean);
        let acc = '';
        for (const seg of segments) {
          acc = acc ? `${acc}/${seg}` : seg;
          const existing = this.app.vault.getAbstractFileByPath(acc);
          if (existing instanceof TFolder) continue;
          if (!existing && !(await this.app.vault.adapter.exists(acc))) {
            try {
              await this.app.vault.createFolder(acc);
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              if (!/already exists/i.test(msg)) throw err;
            }
          }
        }
      },
      exists: async (path: string): Promise<boolean> => {
        return this.app.vault.adapter.exists(normalizePath(path));
      },
      createBinary: async (path: string, data: ArrayBuffer): Promise<VaultFileLike> => {
        return this.app.vault.createBinary(normalizePath(path), data);
      },
      getResourcePath: (path: string): string => {
        const clean = normalizePath(path);
        const found = this.app.vault.getAbstractFileByPath(clean);
        if (found instanceof TFile) {
          return this.app.vault.getResourcePath(found);
        }
        return this.app.vault.adapter.getResourcePath(clean);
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
      getSettings: () => this.settings,
      saveSettings: async next => {
        await this.persistSettings(next);
      },
      onOpenAsMarkdown: (filePath: string) => {
        void this.openFileAsMarkdown(filePath);
      },
    };
  }

  private async isStoryboardFile(file: TFile): Promise<boolean> {
    if (isStoryboardMarkdownPath(file.path)) return true;
    const cache = this.app.metadataCache.getFileCache(file);
    if (cache?.frontmatter?.['storyboard-plugin'] === 'parsed') return true;
    if (file.extension !== 'md') return false;
    const head = (await this.app.vault.cachedRead(file)).slice(0, 8192);
    return hasStoryboardFrontmatter(head);
  }

  private async maybeInterceptStoryboardFile(file: TFile, leaf: WorkspaceLeaf): Promise<void> {
    if (this.unloaded || !this.settings.autoOpenStoryboardMarkdown) return;
    if (this.markdownOverrideByLeaf.get(leaf) === file.path) return;
    if (this.leafInFlightFile.get(leaf) === file.path) return;

    const gen = (this.leafInterceptGen.get(leaf) ?? 0) + 1;
    this.leafInterceptGen.set(leaf, gen);
    this.leafInFlightFile.set(leaf, file.path);

    try {
      if (!(await this.isStoryboardFile(file))) return;
      if (this.unloaded || this.leafInterceptGen.get(leaf) !== gen) return;
      if (!(leaf.view instanceof MarkdownView) || leaf.view.file?.path !== file.path) return;

      const raw = await this.app.vault.cachedRead(file);
      if (this.unloaded || this.leafInterceptGen.get(leaf) !== gen) return;
      if (!(leaf.view instanceof MarkdownView) || leaf.view.file?.path !== file.path) return;
      if (this.markdownOverrideByLeaf.get(leaf) === file.path) return;

      const parsed = parseBoardFromMarkdown(raw);
      const boardId = parsed.ok ? parsed.board.id : undefined;
      await leaf.setViewState({
        type: VIEW_TYPE_STORYBOARD,
        active: true,
        state: { filePath: file.path, ...(boardId ? { boardId } : {}) },
      });
    } finally {
      if (this.leafInFlightFile.get(leaf) === file.path) {
        this.leafInFlightFile.delete(leaf);
      }
    }
  }

  private attachMarkdownToggleAction(leaf: WorkspaceLeaf): void {
    const view = leaf.view;
    if (!(view instanceof MarkdownView)) return;
    const file = view.file;
    const existing = view.containerEl.querySelector('[data-sb-open-storyboard]');

    const isSb =
      Boolean(file) &&
      (isStoryboardMarkdownPath(file!.path) ||
        this.app.metadataCache.getFileCache(file!)?.frontmatter?.['storyboard-plugin'] === 'parsed');

    if (!isSb) {
      existing?.remove?.();
      return;
    }

    if (existing) return;
    const btn = view.addAction('layout-grid', 'Open as Storyboard View', () => {
      const currentFile = view.file;
      if (!currentFile) return;
      this.markdownOverrideByLeaf.delete(leaf);
      void this.openFileInStoryboardView(currentFile, leaf);
    });
    btn.setAttribute('data-sb-open-storyboard', 'true');
  }

  public async openWorkspaceLeaf(filePath?: string, boardId?: string): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_STORYBOARD);
    const leaf = existing[0] ?? this.app.workspace.getLeaf('tab');
    await leaf.setViewState({
      type: VIEW_TYPE_STORYBOARD,
      active: true,
      state: {
        ...(filePath ? { filePath } : {}),
        ...(boardId ? { boardId } : {}),
      },
    });
    this.app.workspace.revealLeaf(leaf);
  }

  private async openFileInStoryboardView(file: TFile, leaf?: WorkspaceLeaf): Promise<void> {
    const raw = await this.app.vault.cachedRead(file);
    if (this.unloaded) return;
    const parsed = parseBoardFromMarkdown(raw);
    const boardId = parsed.ok ? parsed.board.id : undefined;
    const targetLeaf = leaf ?? this.app.workspace.getLeaf('tab');
    await targetLeaf.setViewState({
      type: VIEW_TYPE_STORYBOARD,
      active: true,
      state: { filePath: file.path, ...(boardId ? { boardId } : {}) },
    });
    this.app.workspace.revealLeaf(targetLeaf);
  }

  private async openFileAsMarkdown(filePath: string): Promise<void> {
    const found = this.app.vault.getAbstractFileByPath(normalizePath(filePath));
    if (!(found instanceof TFile)) {
      new Notice(`Storyboard file not found: ${filePath}`);
      return;
    }
    const leaf = this.app.workspace.getLeaf(false);
    this.markdownOverrideByLeaf.set(leaf, found.path);
    await leaf.openFile(found, { active: true });
    this.attachMarkdownToggleAction(leaf);
  }

  private async toggleActiveLeafView(): Promise<void> {
    const activeStoryboard = this.app.workspace.getActiveViewOfType(StoryboardView);
    if (activeStoryboard) {
      const fp = activeStoryboard.getCurrentFilePath();
      if (fp) {
        await this.openFileAsMarkdown(fp);
      } else {
        new Notice('Click the MD button in the Storyboard bar to open the current board as Markdown.');
      }
      return;
    }
    const activeMd = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (activeMd?.file && activeMd.leaf) {
      if (await this.isStoryboardFile(activeMd.file)) {
        this.markdownOverrideByLeaf.delete(activeMd.leaf);
        await this.openFileInStoryboardView(activeMd.file, activeMd.leaf);
      }
    }
  }

  private async createAndOpenNewStoryboard(): Promise<void> {
    const folder = normalizePath(this.settings.boardsFolder || 'Storyboard');
    const host = this.createVaultHost();
    await host.ensureFolder(folder);

    const stamp = new Date().toISOString().slice(0, 10);
    let idx = 1;
    let filePath = normalizePath(`${folder}/Storyboard ${stamp}${STORYBOARD_MD_SUFFIX}`);
    while (await this.app.vault.adapter.exists(filePath)) {
      idx += 1;
      filePath = normalizePath(`${folder}/Storyboard ${stamp} ${idx}${STORYBOARD_MD_SUFFIX}`);
    }
    const slug = `storyboard-${stamp}-${idx}-${Date.now().toString(36)}`;
    const board = createBoard({
      id: slug,
      slug,
      title: idx === 1 ? `Storyboard ${stamp}` : `Storyboard ${stamp} (${idx})`,
      published: false,
      updatedAt: new Date().toISOString(),
    });
    const created = await this.app.vault.create(filePath, serializeBoardToMarkdown(board));
    await this.openFileInStoryboardView(created);
  }
}

class InspirationStoryboardSettingTab extends PluginSettingTab {
  private readonly plugin: InspirationStoryboardPlugin;

  constructor(app: Plugin['app'], plugin: InspirationStoryboardPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl('h2', { text: 'Inspiration Storyboard' });

    new Setting(containerEl)
      .setName('Storyboards folder')
      .setDesc('Vault folder where .storyboard.md files are stored (Excalidraw-style 1 file per board).')
      .addText(text =>
        text
          .setPlaceholder('Storyboard')
          .setValue(this.plugin.settings.boardsFolder)
          .onChange(async value => {
            const clean = value.trim() || 'Storyboard';
            await this.plugin.persistSettings({
              ...this.plugin.settings,
              boardsFolder: normalizePath(clean),
            });
          }),
      );

    new Setting(containerEl)
      .setName('Attachments subfolder')
      .setDesc('Vault folder where clipped avatars, tweet photos, and pasted screenshots are cached locally.')
      .addText(text =>
        text
          .setPlaceholder('Attachment transfer🚒/Storyboard')
          .setValue(this.plugin.settings.attachmentsFolder)
          .onChange(async value => {
            const clean = value.trim() || 'Attachment transfer🚒/Storyboard';
            await this.plugin.persistSettings({
              ...this.plugin.settings,
              attachmentsFolder: normalizePath(clean),
            });
          }),
      );

    new Setting(containerEl)
      .setName('Auto-open .storyboard.md files in Storyboard View')
      .setDesc('Automatically render .storyboard.md notes as interactive canvases when opened (just like Excalidraw).')
      .addToggle(toggle =>
        toggle
          .setValue(this.plugin.settings.autoOpenStoryboardMarkdown)
          .onChange(async value => {
            await this.plugin.persistSettings({
              ...this.plugin.settings,
              autoOpenStoryboardMarkdown: value,
            });
          }),
      );
  }
}
