import { createRoot, type Root } from 'react-dom/client';
import { FileView, TFile, normalizePath, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import { App } from '../App';
import type { WorkspaceState } from '../core/types';
import {
  createObsidianVaultAdapter,
  type CorruptBoardNotice,
  type ObsidianVaultHost,
} from './vaultAdapter';

export const VIEW_TYPE_STORYBOARD = 'inspiration-storyboard-view';

export interface StoryboardViewState extends Record<string, unknown> {
  file?: string;
  filePath?: string;
  boardId?: string;
}

export class StoryboardView extends FileView {
  public allowNoFile = true;
  private root: Root | null = null;
  private filePath: string | undefined;
  private boardId: string | undefined;
  private corruptNotice: string | null = null;
  private requestedFileCorrupt: CorruptBoardNotice | null = null;
  private readonly host: ObsidianVaultHost;
  private readonly rubberHoseBasePath: string;
  private readonly resolveRubberHoseUrl?: (name: string) => string;
  private adapter: ReturnType<typeof createObsidianVaultAdapter> | null = null;
  private flushAll?: () => Promise<void>;
  private refreshWorkspace?: () => void;
  private unsubscribeVaultChange?: () => void;
  private readonly pendingFlushes = new Set<Promise<void>>();
  private readonly pendingFlushByPath = new Map<string, Promise<void>>();
  private initialLoad?: Promise<WorkspaceState>;
  private openingSize?: { width: number; height: number };
  private mountedKey: string | null = null;
  private mountedFile: TFile | null = null;
  private mountId = 0;
  private setStateGen = 0;
  private closed = false;

  constructor(
    leaf: WorkspaceLeaf,
    host: ObsidianVaultHost,
    rubberHoseBasePath: string,
    resolveRubberHoseUrl?: (name: string) => string,
  ) {
    super(leaf);
    this.allowNoFile = true;
    this.host = host;
    this.rubberHoseBasePath = rubberHoseBasePath;
    this.resolveRubberHoseUrl = resolveRubberHoseUrl;
  }

  getViewType(): string {
    return VIEW_TYPE_STORYBOARD;
  }

  canAcceptExtension(_extension: string): boolean {
    // `.md` is shared with MarkdownView; main.ts routes `.storyboard.md` files explicitly.
    return false;
  }

  getDisplayText(): string {
    const activePath = this.file?.path ?? this.filePath;
    if (activePath) {
      const base = activePath.split('/').pop() ?? 'Storyboard';
      return base.replace(/(?:\.storyboard\.md|\.md)$/i, '') || 'Storyboard';
    }
    return this.host.getSettings().site.title || 'Storyboard';
  }

  getIcon(): string {
    return 'layout-grid';
  }

  getState(): Record<string, unknown> {
    const activePath = this.file?.path ?? this.filePath;
    return {
      ...(activePath ? { file: activePath, filePath: activePath } : {}),
      ...(this.boardId ? { boardId: this.boardId } : {}),
    };
  }

  async setState(state: StoryboardViewState, result: ViewStateResult): Promise<void> {
    if (this.closed) return;
    const gen = ++this.setStateGen;
    const explicitFile =
      typeof state?.file === 'string' && state.file.trim()
        ? (typeof normalizePath === 'function' ? normalizePath(state.file.trim()) : state.file.trim())
        : undefined;
    const legacyFilePath =
      typeof state?.filePath === 'string' && state.filePath.trim()
        ? (typeof normalizePath === 'function' ? normalizePath(state.filePath.trim()) : state.filePath.trim())
        : undefined;
    const nextFilePath = explicitFile ?? legacyFilePath;
    const nativeFileReplaced = Boolean(
      explicitFile && legacyFilePath && explicitFile !== legacyFilePath,
    );
    let nextBoardId =
      !nativeFileReplaced && typeof state?.boardId === 'string'
        ? state.boardId
        : undefined;
    if (nextFilePath && nextFilePath === this.filePath && nextBoardId === undefined) {
      nextBoardId = this.boardId;
    }
    const changed = nextFilePath !== this.filePath || nextBoardId !== this.boardId;
    this.filePath = nextFilePath;
    this.boardId = nextBoardId;

    // Let Obsidian's native FileView.setState run BEFORE touching `this.file` so Obsidian
    // detects file transitions, triggers onUnloadFile/onLoadFile, updates File Explorer highlight,
    // backlinks, history, and tab title.
    const normalizedState = nextFilePath ? { ...state, file: nextFilePath } : state;
    await super.setState(normalizedState, result);
    if (this.closed || this.setStateGen !== gen || this.filePath !== nextFilePath) return;

    if (!nextFilePath) {
      this.file = null;
    } else if (this.file?.path !== nextFilePath && this.app?.vault?.getAbstractFileByPath) {
      const found = this.app.vault.getAbstractFileByPath(nextFilePath);
      this.file = found instanceof TFile ? found : null;
    }

    if (!this.closed && this.setStateGen === gen && (changed || !this.adapter)) {
      this.mountApp();
    }
  }

  async onLoadFile(file: TFile): Promise<void> {
    if (this.closed) return;
    const gen = this.setStateGen;
    const replaced = this.mountedKey === file.path && this.mountedFile !== file;
    const switchingFile = replaced || (this.filePath && this.filePath !== file.path);
    this.file = file;
    this.filePath = file.path;
    if (switchingFile) {
      this.boardId = undefined;
    }
    const pending = this.pendingFlushByPath.get(file.path);
    if (pending) await pending;
    if (this.closed || this.setStateGen !== gen || this.file !== file) return;
    // A replacement can inherit the previous file's exact stat before
    // the Vault delivers its create/delete notifications.
    if (replaced) {
      const id = this.host.boardCache?.invalidatePath(file.path);
      if (id) this.host.layoutCache?.evict(id);
    }
    this.mountApp();
  }

  // A different file can open immediately. Reopening this path and closing the leaf must wait.
  private startFlush(path: string | undefined): void {
    const flush = this.flushAll?.();
    this.flushAll = undefined;
    if (!flush) return;

    this.pendingFlushes.add(flush);
    if (path) this.pendingFlushByPath.set(path, flush);
    void flush.finally(() => {
      this.pendingFlushes.delete(flush);
      if (path && this.pendingFlushByPath.get(path) === flush) {
        this.pendingFlushByPath.delete(path);
      }
    }).catch(() => {});
  }

  async onUnloadFile(file: TFile): Promise<void> {
    this.startFlush(file.path);
    this.requestedFileCorrupt = null;
    this.corruptNotice = null;
  }

  async onRename(file: TFile): Promise<void> {
    const gen = this.setStateGen;
    const previousFile = this.file;
    const adapter = this.adapter;
    if (typeof super.onRename === 'function') {
      await super.onRename(file);
    }
    if (this.closed || this.setStateGen !== gen || this.adapter !== adapter ||
        (previousFile && previousFile !== file) || (this.file !== previousFile && this.file !== file)) return;
    this.file = file;
    this.filePath = file.path;
    this.adapter?.setSingleFilePath?.(file.path);
    if (this.mountedKey !== null) {
      this.mountedKey = file.path;
    }
    if (this.requestedFileCorrupt) {
      this.requestedFileCorrupt = { ...this.requestedFileCorrupt, filePath: file.path };
      this.corruptNotice = this.formatCorruptNotice([this.requestedFileCorrupt]);
      this.renderRoot();
    }
    const leafWithHeader = this.leaf as WorkspaceLeaf & { updateHeader?: () => void };
    leafWithHeader?.updateHeader?.();
  }

  private openTargetAsMarkdown(filePath: string): void {
    if (this.host.onOpenLeafAsMarkdown) {
      this.host.onOpenLeafAsMarkdown(filePath, this.leaf);
    } else {
      this.host.onOpenAsMarkdown?.(filePath);
    }
  }

  async onOpen(): Promise<void> {
    this.closed = false;
    this.unsubscribeVaultChange?.();
    this.unsubscribeVaultChange = this.host.subscribeVaultChange?.((path, kind) => {
      if (kind === 'modify' && this.file && path === normalizePath(this.file.path)) this.refresh();
    });
    this.contentEl.empty();
    this.contentEl.style.padding = '0';
    this.contentEl.style.overflow = 'hidden';
  }

  async onClose(): Promise<void> {
    this.closed = true;
    this.setStateGen += 1;
    this.unsubscribeVaultChange?.();
    this.unsubscribeVaultChange = undefined;
    this.refreshWorkspace = undefined;
    this.startFlush(this.getCurrentFilePath());
    await Promise.allSettled([...this.pendingFlushes]);
    if (this.root) {
      this.root.unmount();
      this.root = null;
    }
    this.adapter?.dispose();
    this.adapter = null;
    this.initialLoad = undefined;
    this.openingSize = undefined;
    this.mountedKey = null;
    this.mountedFile = null;
    this.requestedFileCorrupt = null;
    this.corruptNotice = null;
    this.file = null;
    this.contentEl.empty();
  }

  public getCurrentFilePath(): string | undefined {
    return this.file?.path ?? this.filePath;
  }

  public refresh(): void {
    if (this.closed) return;
    const adapter = this.adapter;
    const file = this.file;
    if (!adapter || !file) {
      this.mountApp();
      return;
    }
    if (file !== this.mountedFile) return;
    if (!this.requestedFileCorrupt) {
      this.refreshWorkspace?.();
      return;
    }
    // Recovery has no mounted App. When commit clears the notice, render
    // from this verified read, never from the original broken preload.
    const gen = this.setStateGen;
    const current = () => {
      if (this.closed || this.setStateGen !== gen || this.adapter !== adapter ||
          this.file !== file || !this.requestedFileCorrupt) return false;
      const found = this.host.getFileByPath(file.path);
      return !!found && this.host.isSameFile?.(file, found) !== false;
    };
    if (!current()) return;
    void adapter.revalidateWorkspace(current).then(fresh => {
      if (!fresh || !current()) return;
      this.initialLoad = Promise.resolve(fresh.workspace);
      if (fresh.commit?.() === false) this.initialLoad = undefined;
    }).catch(error => {
      if (!current()) return;
      this.corruptNotice = error instanceof Error ? error.message : 'Failed to refresh storyboard';
      this.renderRoot();
    });
  }

  private subscribeRefresh = (refresh: () => void) => {
    this.refreshWorkspace = refresh;
    return () => {
      if (this.refreshWorkspace === refresh) this.refreshWorkspace = undefined;
    };
  };

  private formatCorruptNotice(notices: CorruptBoardNotice[]): string | null {
    if (notices.length === 0) return null;
    const first = notices[0];
    if (first.conflictDetected) {
      return `Sync conflict detected in ${first.filePath} (opened read-only to protect your data).`;
    }
    return `Could not parse ${first.filePath}: ${first.error}`;
  }

  private handleActiveBoardChange = (nextBoardId: string) => {
    if (this.closed || this.file !== this.mountedFile) return;
    this.initialLoad = undefined;
    this.boardId = nextBoardId;
    const nextPath = this.adapter?.getBoardFilePath(nextBoardId);
    if (nextPath) {
      this.filePath = nextPath;
    }
  };

  private mountApp(): void {
    if (!this.contentEl || this.closed) return;

    const requestedPath = this.file?.path ?? this.filePath;
    const isSingleFile = Boolean(requestedPath);
    const mountKey = requestedPath || `\0${this.boardId ?? ''}`;
    if (this.adapter && this.mountedKey === mountKey && this.mountedFile === this.file) {
      this.renderRoot();
      return;
    }
    this.mountedKey = mountKey;
    this.mountedFile = this.file;
    this.mountId += 1;
    this.refreshWorkspace = undefined;
    this.corruptNotice = null;
    this.requestedFileCorrupt = null;

    const adapter = createObsidianVaultAdapter(this.host, {
      ...(isSingleFile ? { singleFilePath: requestedPath } : {}),
      onCorruptBoards: notices => {
        if (this.closed || this.adapter !== adapter || this.file !== this.mountedFile) return;
        const currentPath = this.getCurrentFilePath();
        const matchedRequested = currentPath
          ? notices.find(n => n.filePath === currentPath) ?? null
          : null;
        this.requestedFileCorrupt = matchedRequested;
        const nextNotice = this.formatCorruptNotice(matchedRequested ? [matchedRequested] : notices);
        if (nextNotice !== this.corruptNotice || matchedRequested) {
          this.corruptNotice = nextNotice;
          this.renderRoot();
        }
      },
    });
    this.adapter?.dispose();
    this.adapter = adapter;
    this.initialLoad = undefined;
    if (isSingleFile && !adapter.peekCachedWorkspace()) {
      // React may start *after* even an unstamped read has settled. Hand the same
      // promise to this mount only, keeping subsequent explicit reloads fresh.
      this.initialLoad = adapter.preloadWorkspace();
      void this.initialLoad.catch(() => {});
    }
    // Read the leaf while it is still empty. Measuring it after mounting every
    // card would synchronously lay out the entire board during React's commit.
    const { clientWidth: width, clientHeight: height } = this.contentEl;
    this.openingSize = isSingleFile && width > 0 && height > 0 ? { width, height } : undefined;

    let mountEl = this.contentEl.querySelector<HTMLElement>('.sb-obsidian-root');
    if (!mountEl) {
      this.contentEl.empty();
      mountEl = this.contentEl.createDiv({ cls: 'sb-obsidian-root' });
    }
    if (!this.root) {
      this.root = createRoot(mountEl);
    }

    this.renderRoot();
  }

  private renderRoot(): void {
    if (!this.root || !this.adapter || this.closed) return;

    const requestedPath = this.file?.path ?? this.filePath;
    const isSingleFile = Boolean(requestedPath);

    if (this.requestedFileCorrupt) {
      const target = this.requestedFileCorrupt;
      this.root.render(
        <div className="sb-app-shell" data-overlay="none">
          <div className="sb-toast-error" role="alert" aria-live="assertive">
            {this.corruptNotice ?? `Sync conflict or corrupt storyboard in ${target.filePath}`}
          </div>
          <div className="sb-boot-screen">
            <h1>Read-only recovery mode</h1>
            <p>{target.filePath} contains unresolved conflict markers or invalid board data.</p>
            <p>Open it as Markdown to resolve the conflict safely without losing your notes.</p>
            {(this.host.onOpenLeafAsMarkdown || this.host.onOpenAsMarkdown) && (
              <button
                type="button"
                className="sb-btn-primary"
                aria-label="Open as Markdown"
                onClick={() => this.openTargetAsMarkdown(target.filePath)}
              >
                Open as Markdown
              </button>
            )}
          </div>
        </div>,
      );
      return;
    }

    const resolveInitialBoardId = () => {
      if (this.boardId) return this.boardId;
      if (requestedPath) {
        const adapterWithLookup = this.adapter as ReturnType<typeof createObsidianVaultAdapter> & {
          getBoardIdForFilePath?: (filePath: string) => string | null;
        };
        const byPath = adapterWithLookup.getBoardIdForFilePath?.(requestedPath);
        if (byPath) return byPath;
      }
      return undefined;
    };

    this.root.render(
      <App
        key={this.mountId}
        adapter={this.adapter}
        initialLoad={this.initialLoad}
        openingSize={this.openingSize}
        initialBoardId={this.boardId}
        initialFilePath={requestedPath}
        resolveInitialBoardId={resolveInitialBoardId}
        onActiveBoardChange={this.handleActiveBoardChange}
        onRegisterFlush={flush => { this.flushAll = flush; }}
        subscribeRefresh={this.subscribeRefresh}
        rubberHoseBasePath={this.rubberHoseBasePath}
        resolveRubberHoseUrl={this.resolveRubberHoseUrl}
        disableHashSync
        externalNotice={this.corruptNotice}
        singleFileMode={isSingleFile}
      />,
    );
  }
}
