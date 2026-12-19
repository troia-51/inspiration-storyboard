import { createRoot, type Root } from 'react-dom/client';
import { ItemView, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import { App } from '../App';
import {
  createObsidianVaultAdapter,
  type CorruptBoardNotice,
  type ObsidianVaultHost,
} from './vaultAdapter';

export const VIEW_TYPE_STORYBOARD = 'inspiration-storyboard-view';

export interface StoryboardViewState extends Record<string, unknown> {
  filePath?: string;
  boardId?: string;
}

export class StoryboardView extends ItemView {
  private root: Root | null = null;
  private filePath: string | undefined;
  private boardId: string | undefined;
  private corruptNotice: string | null = null;
  private requestedFileCorrupt: CorruptBoardNotice | null = null;
  private readonly host: ObsidianVaultHost;
  private readonly rubberHoseBasePath: string;
  private readonly resolveRubberHoseUrl?: (name: string) => string;
  private adapter: ReturnType<typeof createObsidianVaultAdapter> | null = null;
  private mountedKey: string | null = null;
  private closed = false;

  constructor(
    leaf: WorkspaceLeaf,
    host: ObsidianVaultHost,
    rubberHoseBasePath: string,
    resolveRubberHoseUrl?: (name: string) => string,
  ) {
    super(leaf);
    this.host = host;
    this.rubberHoseBasePath = rubberHoseBasePath;
    this.resolveRubberHoseUrl = resolveRubberHoseUrl;
  }

  getViewType(): string {
    return VIEW_TYPE_STORYBOARD;
  }

  getDisplayText(): string {
    if (this.filePath) {
      const base = this.filePath.split('/').pop() ?? 'Storyboard';
      return base.replace(/\.storyboard\.md$/i, '') || 'Storyboard';
    }
    return this.host.getSettings().site.title || 'Inspiration Storyboard';
  }

  getIcon(): string {
    return 'layout-grid';
  }

  getState(): Record<string, unknown> {
    return {
      ...(this.filePath ? { filePath: this.filePath } : {}),
      ...(this.boardId ? { boardId: this.boardId } : {}),
    };
  }

  async setState(state: StoryboardViewState, result: ViewStateResult): Promise<void> {
    const nextFilePath = typeof state?.filePath === 'string' ? state.filePath : undefined;
    const nextBoardId = typeof state?.boardId === 'string' ? state.boardId : undefined;
    const changed = nextFilePath !== this.filePath || nextBoardId !== this.boardId;
    this.filePath = nextFilePath;
    this.boardId = nextBoardId;
    await super.setState(state, result);
    if (!this.closed && (changed || !this.adapter)) {
      this.mountApp();
    }
  }

  async onOpen(): Promise<void> {
    this.closed = false;
    this.contentEl.empty();
    this.contentEl.style.padding = '0';
    this.contentEl.style.overflow = 'hidden';
    this.mountApp();
  }

  async onClose(): Promise<void> {
    this.closed = true;
    if (this.root) {
      this.root.unmount();
      this.root = null;
    }
    this.adapter = null;
    this.mountedKey = null;
    this.requestedFileCorrupt = null;
    this.corruptNotice = null;
    this.contentEl.empty();
  }

  public getCurrentFilePath(): string | undefined {
    return this.filePath;
  }

  public refresh(): void {
    if (!this.closed) this.mountApp();
  }

  private formatCorruptNotice(notices: CorruptBoardNotice[]): string | null {
    if (notices.length === 0) return null;
    const first = notices[0];
    if (first.conflictDetected) {
      return `Sync conflict detected in ${first.filePath} (opened read-only to protect your data).`;
    }
    return `Could not parse ${first.filePath}: ${first.error}`;
  }

  private handleActiveBoardChange = (nextBoardId: string) => {
    this.boardId = nextBoardId;
    const nextPath = this.adapter?.getBoardFilePath(nextBoardId);
    if (nextPath) {
      this.filePath = nextPath;
    }
  };

  private mountApp(): void {
    if (!this.contentEl || this.closed) return;

    const mountKey = `${this.filePath ?? ''}\0${this.boardId ?? ''}`;
    if (this.adapter && this.mountedKey === mountKey) {
      this.renderRoot();
      return;
    }
    this.mountedKey = mountKey;
    this.corruptNotice = null;
    this.requestedFileCorrupt = null;

    const requestedPath = this.filePath;
    const adapter = createObsidianVaultAdapter(this.host, {
      extraFilePath: requestedPath,
      onCorruptBoards: notices => {
        const matchedRequested = requestedPath
          ? notices.find(n => n.filePath === requestedPath) ?? null
          : null;
        this.requestedFileCorrupt = matchedRequested;
        const nextNotice = this.formatCorruptNotice(matchedRequested ? [matchedRequested] : notices);
        if (nextNotice !== this.corruptNotice || matchedRequested) {
          this.corruptNotice = nextNotice;
          this.renderRoot();
        }
      },
    });
    this.adapter = adapter;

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
            {this.host.onOpenAsMarkdown && (
              <button
                type="button"
                className="sb-btn-primary"
                aria-label="Open as Markdown"
                onClick={() => this.host.onOpenAsMarkdown?.(target.filePath)}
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
      if (this.filePath) {
        const adapterWithLookup = this.adapter as ReturnType<typeof createObsidianVaultAdapter> & {
          getBoardIdForFilePath?: (filePath: string) => string | null;
        };
        const byPath = adapterWithLookup.getBoardIdForFilePath?.(this.filePath);
        if (byPath) return byPath;
      }
      return undefined;
    };

    this.root.render(
      <App
        key={this.mountedKey ?? 'workspace'}
        adapter={this.adapter}
        initialBoardId={resolveInitialBoardId()}
        initialFilePath={this.filePath}
        resolveInitialBoardId={resolveInitialBoardId}
        onActiveBoardChange={this.handleActiveBoardChange}
        rubberHoseBasePath={this.rubberHoseBasePath}
        resolveRubberHoseUrl={this.resolveRubberHoseUrl}
        disableHashSync
        externalNotice={this.corruptNotice}
      />,
    );
  }
}
