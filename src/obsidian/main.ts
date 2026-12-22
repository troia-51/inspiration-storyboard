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
  type ViewState,
  WorkspaceLeaf,
  normalizePath,
  requestUrl,
} from 'obsidian';
import {
  allocateUniqueStoryboardPath,
  formatStoryboardTimestampName,
  normalizeVaultFolder,
} from '../core/projects';
import { createBoard } from '../core/store';
import { BoardLayoutCache, StoryboardBoardCache, fileStampFromStat, stampsEqual } from '../core/storyboardBoardCache';
import {
  hasStoryboardFrontmatter,
  isStoryboardMarkdownPath,
  parseBoardFromMarkdown,
  serializeBoardToMarkdown,
} from '../core/storyboardMarkdown';
import { StoryboardView, VIEW_TYPE_STORYBOARD } from './StoryboardView';
import {
  DEFAULT_OBSIDIAN_SETTINGS,
  deepEqual,
  type ObsidianStoryboardSettings,
  type ObsidianVaultHost,
  type VaultChangeListener,
  type VaultFileLike,
} from './vaultAdapter';
import { resolveDroppedVaultFilesFromObsidian } from './vaultDrop';
import { captureVaultNoteSnapshotFromObsidian } from './vaultNoteCapture';

function normalizeVaultFilePath(raw: string): string {
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  if (!cleaned) return '';
  const path = normalizePath(cleaned);
  return !path || path === '.' ? '' : path;
}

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
  private readonly interceptions = new WeakMap<WorkspaceLeaf, { file: TFile }>();
  private readonly pendingOpens = new Map<TFile | null, Promise<void>>();
  private readonly vaultRenameListeners = new Set<(oldPath: string, newPath: string) => void>();
  private readonly vaultChangeListeners = new Set<VaultChangeListener>();
  private readonly layoutCache = new BoardLayoutCache();
  private readonly boardCache = new StoryboardBoardCache(24, id => this.layoutCache.evict(id));
  private readonly internalWrites = new Map<string, { file: TFile; size: number }>();
  private readonly pendingDrafts: NonNullable<ObsidianVaultHost['pendingDrafts']> = new Map();
  private settingsQueue = Promise.resolve();
  private createStoryboardQueue: Promise<void> = Promise.resolve();
  private creationSequence = 0;
  private unloaded = false;
  private unpatchSetViewState?: () => void;

  async onload(): Promise<void> {
    this.unloaded = false;
    this.settings = mergeSettings(await this.loadData());
    if (this.unloaded) return;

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
    this.patchSetViewState();

    this.addRibbonIcon('layout-grid', 'Create new Storyboard', () => {
      void this.createAndOpenNewStoryboard();
    });

    this.addCommand({
      id: 'create-new-storyboard',
      name: 'Create new storyboard (.storyboard.md)',
      callback: () => {
        void this.createAndOpenNewStoryboard();
      },
    });

    this.addCommand({
      id: 'create-new-storyboard-in-current-folder',
      name: 'Create new storyboard in current folder',
      callback: () => {
        const activeFile = this.app.workspace.getActiveFile?.();
        const folder = activeFile?.parent?.path ?? this.settings.boardsFolder;
        void this.createAndOpenNewStoryboard(folder);
      },
    });

    this.addCommand({
      id: 'open-storyboard-workspace',
      name: 'Open Inspiration Storyboard',
      callback: () => {
        void this.openLatestOrCreateStoryboard();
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

    // Excalidraw-style File Explorer context menu: right-click any folder -> New Storyboard
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file) => {
        if (file instanceof TFolder) {
          menu.addItem(item =>
            item
              .setTitle('New Storyboard')
              .setIcon('layout-grid')
              .onClick(() => {
                void this.createAndOpenNewStoryboard(file.path);
              }),
          );
        } else if (file instanceof TFile && isStoryboardMarkdownPath(file.path)) {
          menu.addItem(item =>
            item
              .setTitle('Open as Storyboard')
              .setIcon('layout-grid')
              .onClick(() => {
                void this.openFileInStoryboardView(file);
              }),
          );
          menu.addItem(item =>
            item
              .setTitle('Open as Markdown')
              .setIcon('file-text')
              .onClick(() => {
                void this.openFileAsMarkdown(file.path);
              }),
          );
        }
      }),
    );

    this.registerEvent(
      this.app.workspace.on('file-open', file => {
        if (this.unloaded || !(file instanceof TFile)) return;
        const workspace = this.app.workspace;
        const activeView = workspace.getActiveViewOfType(MarkdownView);
        if (activeView?.file?.path === file.path) {
          // An explicit Markdown open in this tab must leave its siblings alone.
          this.attachMarkdownToggleAction(activeView.leaf);
          void this.maybeInterceptStoryboardFile(file, activeView.leaf);
          return;
        }

        // The explorer can own focus, or a background tab can open behind another note.
        const leaves = new Set([workspace.getMostRecentLeaf?.(), ...workspace.getLeavesOfType('markdown')]);
        for (const leaf of leaves) {
          if (!leaf || leaf.isDeferred || !(leaf.view instanceof MarkdownView) ||
              leaf.view.file?.path !== file.path || this.markdownOverrideByLeaf.get(leaf) === file.path) continue;
          this.attachMarkdownToggleAction(leaf);
          void this.maybeInterceptStoryboardFile(file, leaf);
        }
      }),
    );

    this.registerEvent(
      this.app.workspace.on('active-leaf-change', leaf => {
        if (!leaf) return;
        this.attachMarkdownToggleAction(leaf);
      }),
    );

    if (typeof this.app.vault.on === 'function') {
      const changed: VaultChangeListener = (path, kind, file) => {
        const token = this.internalWrites.get(path);
        if (kind === 'modify' && token && token.file === file && token.size === file.stat?.size) {
          this.internalWrites.delete(path);
        } else {
          this.invalidateBoard(path);
        }
        for (const listener of this.vaultChangeListeners) {
          try {
            listener(path, kind, file);
          } catch {
            // A closing pane must not block notifications to its siblings.
          }
        }
      };
      this.registerEvent(this.app.vault.on('modify', file => {
        if (file instanceof TFile) changed(normalizePath(file.path), 'modify', file);
      }));
      this.registerEvent(this.app.vault.on('create', file => changed(normalizePath(file.path), 'create', file)));
      this.registerEvent(this.app.vault.on('delete', file => changed(normalizePath(file.path), 'delete', file)));
      this.registerEvent(
        this.app.vault.on('rename', (file, oldPath) => {
          const nextPath = normalizePath(file.path);
          const prevPath = normalizePath(oldPath);
          for (const path of this.internalWrites.keys()) {
            if (path === prevPath || path.startsWith(prevPath + '/') ||
                path === nextPath || path.startsWith(nextPath + '/')) this.internalWrites.delete(path);
          }
          for (const id of this.boardCache.renamePath(prevPath, nextPath)) this.layoutCache.evict(id);
          for (const [path, draft] of [...this.pendingDrafts]) {
            if (path === prevPath || path.startsWith(prevPath + '/')) {
              this.pendingDrafts.delete(path);
              this.pendingDrafts.set(nextPath + path.slice(prevPath.length), draft);
            }
          }
          this.app.workspace.iterateAllLeaves?.(leaf => {
            const override = this.markdownOverrideByLeaf.get(leaf);
            if (override === prevPath) {
              this.markdownOverrideByLeaf.set(leaf, nextPath);
            } else if (override && override.startsWith(prevPath + '/')) {
              this.markdownOverrideByLeaf.set(leaf, nextPath + override.slice(prevPath.length));
            }
          });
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

    if (typeof this.app.workspace.onLayoutReady === 'function') {
      this.app.workspace.onLayoutReady(() => {
        if (this.unloaded || !this.settings.autoOpenStoryboardMarkdown) return;
        this.app.workspace.iterateAllLeaves?.(leaf => {
          void this.restoreMarkdownLeaf(leaf).catch(error => this.reportError('open storyboard', error));
        });
      });
    }
  }

  onunload(): void {
    this.unloaded = true;
    this.unpatchSetViewState?.();
    this.unpatchSetViewState = undefined;
    this.vaultRenameListeners.clear();
    this.vaultChangeListeners.clear();
    this.internalWrites.clear();
    this.boardCache.clear();
    this.layoutCache.clear();
  }

  private invalidateBoard(path: string): void {
    this.internalWrites.delete(path);
    const id = this.boardCache.invalidatePath(path);
    if (id) this.layoutCache.evict(id);
  }

  private patchSetViewState(): void {
    this.unpatchSetViewState?.();
    this.unpatchSetViewState = undefined;
    const prototype = WorkspaceLeaf?.prototype;
    if (typeof prototype?.setViewState !== 'function') return;
    const original = prototype.setViewState;
    let activePlugin: InspirationStoryboardPlugin | undefined = this;
    const wrapped: WorkspaceLeaf['setViewState'] = function (this: WorkspaceLeaf, viewState, ...rest) {
      try {
        if (activePlugin && !activePlugin.unloaded) {
          const leafApp = (this as { app?: unknown; view?: { app?: unknown } }).app ?? this.view?.app;
          if (!leafApp || leafApp === activePlugin.app) {
            viewState = activePlugin.storyboardViewState(this, viewState) ?? viewState;
          }
        }
      } catch {
        // Detection must never block Obsidian's native navigation.
      }
      return original.call(this, viewState, ...rest);
    };
    prototype.setViewState = wrapped;
    this.unpatchSetViewState = () => {
      // Another plugin may still call this wrapper after we unload.
      activePlugin = undefined;
      if (prototype.setViewState === wrapped) prototype.setViewState = original;
    };
  }

  private storyboardViewState(
    leaf: WorkspaceLeaf,
    viewState: ViewState,
    source: 'navigation' | 'restore' = 'navigation',
  ): ViewState | undefined {
    if (typeof viewState?.type !== 'string') return;
    if (viewState.type !== 'markdown') {
      if (source === 'navigation') this.markdownOverrideByLeaf.delete(leaf);
      return;
    }
    const file = viewState.state?.file;
    if (typeof file !== 'string') return;
    const filePath = normalizeVaultFilePath(file);
    if (!filePath) return;
    const override = this.markdownOverrideByLeaf.get(leaf);
    if (override === filePath) return;
    if (source === 'navigation' && override !== undefined) this.markdownOverrideByLeaf.delete(leaf);
    if (!this.settings.autoOpenStoryboardMarkdown || !this.isStoryboardFileSync(filePath)) return;
    return { ...viewState, type: VIEW_TYPE_STORYBOARD, state: { file: filePath, filePath } };
  }

  private async restoreMarkdownLeaf(leaf: WorkspaceLeaf): Promise<void> {
    if (leaf.isDeferred) {
      const state = this.storyboardViewState(leaf, leaf.getViewState?.(), 'restore');
      if (state) {
        state.active = leaf === this.app.workspace.activeLeaf;
        await leaf.setViewState(state);
      }
      return;
    }
    if (!(leaf.view instanceof MarkdownView)) return;
    const file = leaf.view.file;
    if (!file || this.markdownOverrideByLeaf.get(leaf) === file.path || !this.isStoryboardFileSync(file)) return;
    this.attachMarkdownToggleAction(leaf);
    await this.maybeInterceptStoryboardFile(file, leaf);
  }

  public updateSettings(
    updater: (latest: ObsidianStoryboardSettings) => ObsidianStoryboardSettings,
  ): Promise<void> {
    const write = this.settingsQueue.then(async () => {
      const merged = updater(structuredClone(this.settings));
      await this.saveData(merged);
      this.settings = merged;
    });
    this.settingsQueue = write.catch(() => {});
    return write;
  }

  public persistSettings(next: ObsidianStoryboardSettings): Promise<void> {
    const base = structuredClone(this.settings);
    const changes = Object.fromEntries(Object.entries(structuredClone(next)).filter(
      ([key, value]) => !deepEqual(base[key as keyof ObsidianStoryboardSettings], value),
    ));
    return this.updateSettings(latest => ({ ...latest, ...changes }));
  }

  private createVaultHost(): ObsidianVaultHost {
    const plugin = this;
    const requireCurrentFile = (file: VaultFileLike) => {
      const found = this.app.vault.getAbstractFileByPath(normalizePath(file.path));
      if (!(found instanceof TFile)) throw new Error(`File not found: ${file.path}`);
      if (file instanceof TFile && found !== file) throw new Error(`File was replaced: ${file.path}`);
      return found;
    };
    type ProcessUpdate = { file: TFile; release?: () => void };
    let updating: ProcessUpdate | undefined;
    return {
      pendingDrafts: this.pendingDrafts,
      isSameFile: (a, b) => a === b,
      // An in-flight read or create can finish after the plugin has unloaded.
      get boardCache() { return plugin.unloaded ? undefined : plugin.boardCache; },
      get layoutCache() { return plugin.unloaded ? undefined : plugin.layoutCache; },
      markInternalWrite: (filePath, raw, expectedSize) => {
        if (this.unloaded || !updating || updating.file.path !== filePath) return;
        const path = normalizePath(filePath);
        const token = { file: updating.file, size: expectedSize ?? new TextEncoder().encode(raw).byteLength };
        this.internalWrites.set(path, token);
        // The echo can arrive after asynchronous I/O, but never suppress a peer edit after process settles.
        updating.release = () => {
          if (this.internalWrites.get(path) === token) this.internalWrites.delete(path);
        };
      },
      getMarkdownFiles: () => this.app.vault.getMarkdownFiles(),
      getFileByPath: (path: string): VaultFileLike | null => {
        const clean = normalizePath(path);
        const found = this.app.vault.getAbstractFileByPath(clean);
        return found instanceof TFile ? found : null;
      },
      readFile: async file => this.app.vault.read(requireCurrentFile(file)),
      createFile: async (path: string, content: string): Promise<VaultFileLike> => {
        const clean = normalizePath(path);
        return this.app.vault.create(clean, content);
      },
      processFile: async (
        file: VaultFileLike,
        updater: (current: string) => string,
      ): Promise<string> => {
        const found = requireCurrentFile(file);
        const active: ProcessUpdate = { file: found };
        try {
          return await this.app.vault.process(found, raw => {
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
        const fm = this.app.fileManager as unknown as { trashFile?: (f: TFile) => Promise<void> };
        if (typeof fm.trashFile === 'function') {
          await fm.trashFile(found);
        } else {
          await this.app.vault.trash(found, false);
        }
      },
      renameFile: async (file: VaultFileLike, newPath: string): Promise<VaultFileLike> => {
        const found = requireCurrentFile(file);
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
      resolveVaultNoteLink: (rawInput, currentBoardPath) =>
        captureVaultNoteSnapshotFromObsidian(this.app, rawInput, currentBoardPath),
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
      subscribeVaultChange: listener => {
        this.vaultChangeListeners.add(listener);
        return () => { this.vaultChangeListeners.delete(listener); };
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
      saveSettings: next => this.persistSettings(next),
      updateSettings: updater => this.updateSettings(updater),
      onOpenAsMarkdown: (filePath: string) => {
        void this.openFileAsMarkdown(filePath);
      },
      onOpenLeafAsMarkdown: (filePath: string, leaf: unknown) => {
        void this.openFileAsMarkdown(filePath, leaf as WorkspaceLeaf);
      },
    };
  }

  private isStoryboardFileSync(target: string | TFile): boolean {
    const path = normalizeVaultFilePath(typeof target === 'string' ? target : target.path);
    if (!path) return false;
    if (isStoryboardMarkdownPath(path)) return true;
    const file = typeof target === 'string' ? this.app?.vault?.getAbstractFileByPath?.(path) : target;
    return file instanceof TFile &&
      this.app?.metadataCache?.getFileCache?.(file)?.frontmatter?.['storyboard-plugin'] === 'parsed';
  }

  private async prepareStoryboard(file: TFile, detect: boolean): Promise<{ boardId?: string } | null> {
    const path = normalizePath(file.path);
    const stamp = fileStampFromStat(file.stat);
    const cached = this.boardCache.get(path, stamp);
    if (cached) return { boardId: cached.board.id };
    const checkFrontmatter = detect && !this.isStoryboardFileSync(file);
    if (checkFrontmatter && file.extension !== 'md') return null;

    const finish = this.boardCache.track(path);
    let raw: string;
    let current: boolean;
    try {
      raw = await this.app.vault.cachedRead(file);
    } finally {
      current = finish();
    }
    if (this.unloaded) return null;
    if (checkFrontmatter && !hasStoryboardFrontmatter(raw)) return null;
    // If the note changed during cachedRead, let the view read the new file directly.
    if (!current || path !== normalizePath(file.path) || (stamp && !stampsEqual(stamp, fileStampFromStat(file.stat)))) return {};
    const parsed = parseBoardFromMarkdown(raw);
    if (!parsed.ok) {
      this.invalidateBoard(path);
      return {};
    }
    if (stamp && !parsed.warnings.length) {
      const { board, userNotes, customFrontmatter } = parsed;
      this.boardCache.set({ filePath: path, stamp, raw, board, userNotes, customFrontmatter });
    }
    return { boardId: parsed.board.id };
  }

  private async maybeInterceptStoryboardFile(file: TFile, leaf: WorkspaceLeaf): Promise<void> {
    if (this.unloaded || !this.settings.autoOpenStoryboardMarkdown) return;
    if (this.markdownOverrideByLeaf.get(leaf) === file.path) return;
    if (this.interceptions.get(leaf)?.file === file) return;

    // A rename mutates TFile.path. Track the operation and the TFile by identity.
    const request = { file };
    this.interceptions.set(leaf, request);
    const current = () => !this.unloaded && this.settings.autoOpenStoryboardMarkdown &&
      this.interceptions.get(leaf) === request && this.markdownOverrideByLeaf.get(leaf) !== file.path &&
      leaf.view instanceof MarkdownView && leaf.view.file === file;

    try {
      const prepared = await this.prepareStoryboard(file, true);
      if (!prepared || !current()) return;
      await leaf.setViewState({
        type: VIEW_TYPE_STORYBOARD,
        active: this.app.workspace.getActiveViewOfType(MarkdownView)?.leaf === leaf,
        state: { file: file.path, filePath: file.path, ...prepared },
      });
    } catch (error) {
      if (current()) this.reportError('open storyboard', error);
    } finally {
      if (this.interceptions.get(leaf) === request) this.interceptions.delete(leaf);
    }
  }

  private attachMarkdownToggleAction(leaf: WorkspaceLeaf): void {
    const view = leaf.view;
    if (!(view instanceof MarkdownView)) return;
    const file = view.file;
    const existing = view.containerEl.querySelector('[data-sb-open-storyboard]');

    if (!file || !this.isStoryboardFileSync(file)) {
      existing?.remove?.();
      return;
    }

    if (existing) return;
    const btn = view.addAction('layout-grid', 'Open as Storyboard View', () => {
      const currentFile = view.file;
      if (!currentFile) return;
      void this.openFileInStoryboardView(currentFile, leaf);
    });
    btn.setAttribute('data-sb-open-storyboard', 'true');
  }

  public async openWorkspaceLeaf(filePath?: string, boardId?: string): Promise<void> {
    if (filePath) {
      const found = this.app.vault.getAbstractFileByPath(normalizePath(filePath));
      if (found instanceof TFile) return this.openFileInStoryboardView(found);
      new Notice(`Storyboard file not found: ${filePath}`);
      return;
    }
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_STORYBOARD);
    const leaf = existing[0] ?? this.app.workspace.getLeaf('tab');
    await leaf.setViewState({
      type: VIEW_TYPE_STORYBOARD,
      active: true,
      state: boardId ? { boardId } : {},
    });
    this.app.workspace.revealLeaf(leaf);
  }

  private reportError(action: string, error: unknown): void {
    if (!this.unloaded) new Notice(`Could not ${action}: ${error instanceof Error ? error.message : String(error)}`);
  }

  // A null key represents the workspace command, including its empty-Vault fallback.
  // Explicit creation requests still queue independently, one file per click.
  private openOnce(key: TFile | null, open: () => Promise<void>): Promise<void> {
    const pending = this.pendingOpens.get(key);
    if (pending) return pending;
    const next = open()
      .catch(error => this.reportError('open storyboard', error))
      .finally(() => this.pendingOpens.delete(key));
    this.pendingOpens.set(key, next);
    return next;
  }

  private async focusStoryboard(leaf: WorkspaceLeaf): Promise<void> {
    await this.app.workspace.revealLeaf(leaf);
    if (!this.unloaded) this.app.workspace.setActiveLeaf(leaf, { focus: true });
  }

  private openLatestOrCreateStoryboard(): Promise<void> {
    return this.openOnce(null, async () => {
      const [existing] = this.app.workspace.getLeavesOfType(VIEW_TYPE_STORYBOARD);
      if (existing) return this.focusStoryboard(existing);
      const [latest] = this.app.vault.getMarkdownFiles()
        .filter(f => isStoryboardMarkdownPath(f.path))
        .sort((a, b) => (b.stat?.mtime ?? 0) - (a.stat?.mtime ?? 0));
      if (latest) return this.openFileInStoryboardView(latest);
      await this.createAndOpenNewStoryboard();
    });
  }

  private findStoryboardLeaf(file: TFile): WorkspaceLeaf | undefined {
    return this.app.workspace.getLeavesOfType(VIEW_TYPE_STORYBOARD).find(candidate => {
      if (candidate.view instanceof StoryboardView) return candidate.view.getCurrentFilePath() === file.path;
      if (!candidate.isDeferred) return false;
      const state = candidate.getViewState().state;
      return (state?.file ?? state?.filePath) === file.path;
    });
  }

  private openFileInStoryboardView(file: TFile, leaf?: WorkspaceLeaf): Promise<void> {
    return this.openOnce(file, async () => {
      const existing = this.findStoryboardLeaf(file);
      if (existing) return this.focusStoryboard(existing);
      const prepared = await this.prepareStoryboard(file, !!leaf);
      if (!prepared || this.unloaded) return;
      const openedDuringRead = this.findStoryboardLeaf(file);
      if (openedDuringRead) return this.focusStoryboard(openedDuringRead);
      if (leaf) {
        if (!(leaf.view instanceof MarkdownView) || leaf.view.file !== file) return;
        this.markdownOverrideByLeaf.delete(leaf);
        this.interceptions.delete(leaf);
      }
      const targetLeaf = leaf ?? this.app.workspace.getLeaf('tab');
      await targetLeaf.setViewState({
        type: VIEW_TYPE_STORYBOARD,
        active: true,
        state: { file: file.path, filePath: file.path, ...prepared },
      });
      if (!this.unloaded) await this.app.workspace.revealLeaf(targetLeaf);
    });
  }

  private async openFileAsMarkdown(filePath: string, preferredLeaf?: WorkspaceLeaf): Promise<void> {
    const found = this.app.vault.getAbstractFileByPath(normalizePath(filePath));
    if (!(found instanceof TFile)) {
      new Notice(`Storyboard file not found: ${filePath}`);
      return;
    }
    const workspace = this.app.workspace;
    // getLeaf(false) may return an unrelated split when the active leaf is pinned.
    const source = preferredLeaf ?? workspace.getMostRecentLeaf?.() ?? workspace.activeLeaf;
    const leaf = source?.getViewState?.().pinned
      ? workspace.getLeaf('tab')
      : preferredLeaf ?? workspace.getLeaf(false);
    const previous = this.markdownOverrideByLeaf.get(leaf);
    this.markdownOverrideByLeaf.set(leaf, found.path);
    try {
      await leaf.openFile(found, { active: true });
    } catch (error) {
      if (this.markdownOverrideByLeaf.get(leaf) === found.path) {
        if (previous) this.markdownOverrideByLeaf.set(leaf, previous);
        else this.markdownOverrideByLeaf.delete(leaf);
      }
      this.reportError('open as Markdown', error);
      return;
    }
    if (!this.unloaded) this.attachMarkdownToggleAction(leaf);
  }

  private async toggleActiveLeafView(): Promise<void> {
    const activeStoryboard = this.app.workspace.getActiveViewOfType(StoryboardView);
    if (activeStoryboard) {
      const fp = activeStoryboard.getCurrentFilePath();
      if (fp) {
        await this.openFileAsMarkdown(fp, activeStoryboard.leaf);
      } else {
        new Notice('Click the MD button in the Storyboard bar to open the current board as Markdown.');
      }
      return;
    }
    const activeMd = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (activeMd?.file && activeMd.leaf) {
      await this.openFileInStoryboardView(activeMd.file, activeMd.leaf);
    }
  }

  private async createTimestampedStoryboard(folder: string, now: Date): Promise<TFile | undefined> {
    const baseName = formatStoryboardTimestampName(now);
    const suffix = Math.random().toString(36).slice(2, 10) || '0';
    const slug = `storyboard-${now.getTime().toString(36)}-${++this.creationSequence}-${suffix}`;
    const vault = this.app.vault;
    const occupied = (path: string) => Boolean(vault.getAbstractFileByPath(path)) || vault.adapter.exists(path);
    while (!this.unloaded) {
      const path = await allocateUniqueStoryboardPath(folder, baseName, occupied);
      if (this.unloaded) return;
      const title = (path.split('/').pop() ?? baseName).replace(/\.storyboard\.md$/i, '');
      const board = createBoard({ id: slug, slug, title, published: false, updatedAt: now.toISOString() });
      try {
        return await vault.create(normalizePath(path), serializeBoardToMarkdown(board));
      } catch (error) {
        // Another writer can claim the path between exists and create. Only retry a confirmed collision.
        if (!/already exists|EEXIST/i.test(String(error)) || !await occupied(path)) throw error;
      }
    }
  }

  private async createAndOpenNewStoryboard(targetFolder = this.settings.boardsFolder): Promise<void> {
    const clickedAt = new Date();
    const run = async () => {
      if (this.unloaded) return;
      let created: TFile | undefined;
      try {
        const folder = normalizeVaultFolder(targetFolder);
        if (folder === null) throw new Error('Invalid storyboard folder');
        const host = this.createVaultHost();
        if (folder) await host.ensureFolder(folder);
        created = await this.createTimestampedStoryboard(folder, clickedAt);
      } catch (error) {
        this.reportError('create storyboard', error);
        return;
      }
      if (!created || this.unloaded) return;
      await this.openFileInStoryboardView(created);
      if (this.unloaded) return;
      try {
        const [explorerLeaf] = this.app.workspace.getLeavesOfType('file-explorer');
        if (explorerLeaf?.isDeferred) await explorerLeaf.loadIfDeferred();
        if (this.unloaded) return;
        const explorer = explorerLeaf?.view as unknown as { revealInFolder?: (f: TFile) => void } | undefined;
        await explorer?.revealInFolder?.(created);
      } catch (error) {
        this.reportError('reveal storyboard in File Explorer', error);
      }
    };
    const next = this.createStoryboardQueue.then(run, run);
    this.createStoryboardQueue = next.catch(() => {});
    return next;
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
            await this.plugin.updateSettings(latest => ({
              ...latest,
              boardsFolder: normalizePath(clean),
            }));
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
            await this.plugin.updateSettings(latest => ({
              ...latest,
              attachmentsFolder: normalizePath(clean),
            }));
          }),
      );

    new Setting(containerEl)
      .setName('Auto-open .storyboard.md files in Storyboard View')
      .setDesc('Automatically render .storyboard.md notes as interactive canvases when opened (just like Excalidraw).')
      .addToggle(toggle =>
        toggle
          .setValue(this.plugin.settings.autoOpenStoryboardMarkdown)
          .onChange(async value => {
            await this.plugin.updateSettings(latest => ({
              ...latest,
              autoOpenStoryboardMarkdown: value,
            }));
          }),
      );
  }
}
