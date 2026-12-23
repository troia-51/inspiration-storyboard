import type { VaultNoteCaptureResult } from '../core/obsidianLinkParser';
import type { BoardLayoutCache } from '../core/storyboardBoardCache';
import { normalizeAssetPath } from '../core/types';
import type { BoardDocument, InboxItem, SiteConfig, SitePatch, SourceKind, WorkspaceState } from '../core/types';
import type { ProjectKey } from '../core/projects';
import * as client from './client';

export interface PasteImageInput {
  dataUrl: string;
  caption?: string;
  url?: string;
  sourceKind?: SourceKind;
}

export interface CoreWorkspaceAdapter {
  loadWorkspace(): Promise<WorkspaceState>;
  saveBoard(board: BoardDocument): Promise<BoardDocument>;
  createBoard(input: {
    slug: string;
    title: string;
    description?: string;
    published?: boolean;
    projectKey?: ProjectKey;
  }): Promise<BoardDocument>;
  deleteBoard(id: string): Promise<void>;
  restoreBoard(board: BoardDocument): Promise<BoardDocument>;
  saveSite(patch: SitePatch): Promise<SiteConfig>;
  captureUrl(url: string): Promise<InboxItem>;
  refetchUrl?(url: string): Promise<InboxItem>;
  pasteImage(input: PasteImageInput): Promise<InboxItem>;
  deleteInboxItem(id: string): Promise<void>;
  promoteInbox(id: string, boardId: string, x: number, y: number, restore?: {
    before: BoardDocument; itemId: string; restored: BoardDocument; inbox: InboxItem[];
  }): Promise<{ board: BoardDocument; inbox: InboxItem[]; inboxRetained?: boolean }>;
  demoteToInbox?(itemId: string, boardId: string): Promise<{
    board: BoardDocument; inbox: InboxItem[]; before?: BoardDocument; inboxItemId?: string;
  }>;
  resolveAssetUrl?(assetPath: string): string;
  /** Whether to show public/draft publishing controls (web static export only; false in local Obsidian vaults). */
  supportsPublishToggle?: boolean;
}

export interface WorkspaceCacheCapabilities {
  peekCachedWorkspace(): WorkspaceState | null;
  revalidateWorkspace(canApply?: () => boolean): Promise<{
    changed: boolean;
    workspace: WorkspaceState;
    /** Adopt a verified disk baseline only when the pane adopts its workspace. */
    commit?: () => boolean;
  } | null>;
  getPendingBoard(board: BoardDocument): { board: BoardDocument; recovered: boolean } | undefined;
  keepPendingDraft(board: BoardDocument): void;
  preloadWorkspace(): Promise<WorkspaceState>;
  getLayoutCache(): BoardLayoutCache | null;
  /** The pane kept editing the submitted snapshot without adopting the save result. */
  onSaveSuperseded(submitted: BoardDocument): void;
  getLastDeletedBoard(boardId: string): BoardDocument | null;
}

export interface VaultProjectCapabilities {
  openAsMarkdown(boardId: string): void;
  getBoardProjectKey(boardId: string): ProjectKey | null;
  getBoardFilePath(boardId: string): string | null;
  listProjects(): ProjectKey[];
  createProject(name: string): Promise<ProjectKey>;
  renameBoardFile(boardId: string, nextTitle: string): Promise<BoardDocument>;
  moveBoardToProject(boardId: string, targetProject: ProjectKey): Promise<string>;
  revealBoardInVault(boardId: string): Promise<boolean>;
}

export interface VaultLinkCapabilities {
  pickVaultFile(): Promise<string | null>;
  resolveDroppedVaultFiles(dataTransfer: DataTransfer | null, activeBoardId?: string): string[];
  resolveVaultNoteLink(rawInput: string, activeBoardId?: string): Promise<VaultNoteCaptureResult>;
  openVaultFile(vaultPath: string): Promise<void>;
  vaultFileExists(vaultPath: string): boolean;
  subscribeVaultRename(listener: (oldPath: string, newPath: string) => void): () => void;
}

export interface WorkspaceAdapter extends
  CoreWorkspaceAdapter,
  Partial<WorkspaceCacheCapabilities>,
  Partial<VaultProjectCapabilities>,
  Partial<VaultLinkCapabilities> {}

function webAssetUrl(path: string) {
  return normalizeAssetPath(path) ?? path;
}

export const defaultWebAdapter: WorkspaceAdapter = {
  loadWorkspace: (...args) => client.loadWorkspace(...args),
  saveBoard: (...args) => client.saveBoardRemote(...args),
  createBoard: (...args) => client.createBoardRemote(...args),
  deleteBoard: (...args) => client.deleteBoardRemote(...args),
  restoreBoard: (...args) => client.restoreBoardRemote(...args),
  saveSite: (...args) => client.saveSiteRemote(...args),
  captureUrl: (...args) => client.captureUrlRemote(...args),
  refetchUrl: (...args) => client.refetchUrlRemote(...args),
  pasteImage: (...args) => client.pasteImageRemote(...args),
  deleteInboxItem: (...args) => client.deleteInboxItemRemote(...args),
  async promoteInbox(id, boardId, x, y, restore) {
    if (!restore) return client.promoteInboxRemote(id, boardId, x, y);
    // The web pin endpoint creates a new layout. Write the exact restoration
    // first, then remove its source only when the Inbox ID is unambiguous.
    const { inbox } = restore;
    const index = inbox.findIndex(item => item.id === id);
    if (index === -1 || inbox.some((item, i) => i !== index && item.id === id)) {
      throw new Error('Cannot identify the Inbox item');
    }
    const board = await client.saveBoardRemote(restore.restored);
    try {
      await client.deleteInboxItemRemote(id);
      return { board, inbox: [...inbox.slice(0, index), ...inbox.slice(index + 1)] };
    } catch {
      return { board, inbox, inboxRetained: true };
    }
  },
  demoteToInbox: (...args) => client.demoteToInboxRemote(...args),
  resolveAssetUrl: webAssetUrl,
};

export function getActiveAssetResolver(adapter: Pick<WorkspaceAdapter, 'resolveAssetUrl'> = defaultWebAdapter) {
  return adapter.resolveAssetUrl?.bind(adapter) ?? webAssetUrl;
}
