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

export interface WorkspaceAdapter {
  loadWorkspace(): Promise<WorkspaceState>;
  peekCachedWorkspace?(): WorkspaceState | null;
  revalidateWorkspace?(canApply?: () => boolean): Promise<{ changed: boolean; workspace: WorkspaceState } | null>;
  preloadWorkspace?(): Promise<WorkspaceState>;
  getLayoutCache?(): BoardLayoutCache | null;
  saveBoard(board: BoardDocument): Promise<BoardDocument>;
  /** The pane kept editing the submitted snapshot without adopting the save result. */
  onSaveSuperseded?(submitted: BoardDocument): void;
  createBoard(input: {
    slug: string;
    title: string;
    description?: string;
    published?: boolean;
    projectKey?: ProjectKey;
  }): Promise<BoardDocument>;
  deleteBoard(id: string): Promise<void>;
  getLastDeletedBoard?(boardId: string): BoardDocument | null;
  restoreBoard(board: BoardDocument): Promise<BoardDocument>;
  saveSite(patch: SitePatch): Promise<SiteConfig>;
  captureUrl(url: string): Promise<InboxItem>;
  pasteImage(input: PasteImageInput): Promise<InboxItem>;
  deleteInboxItem(id: string): Promise<void>;
  promoteInbox(id: string, boardId: string, x: number, y: number): Promise<{ board: BoardDocument; inbox: InboxItem[] }>;
  demoteToInbox?(itemId: string, boardId: string): Promise<{ board: BoardDocument; inbox: InboxItem[] }>;
  resolveAssetUrl?(assetPath: string): string;
  openAsMarkdown?(boardId: string): void;
  /** Whether to show public/draft publishing controls (web static export only; false in local Obsidian vaults). */
  supportsPublishToggle?: boolean;
  /** Optional Obsidian / Project folder capabilities */
  getBoardProjectKey?(boardId: string): ProjectKey | null;
  getBoardFilePath?(boardId: string): string | null;
  listProjects?(): ProjectKey[];
  createProject?(name: string): Promise<ProjectKey>;
  renameBoardFile?(boardId: string, nextTitle: string): Promise<BoardDocument>;
  moveBoardToProject?(boardId: string, targetProject: ProjectKey): Promise<string>;
  revealBoardInVault?(boardId: string): Promise<boolean>;
  pickVaultFile?(): Promise<string | null>;
  resolveDroppedVaultFiles?(dataTransfer: DataTransfer | null, activeBoardId?: string): string[];
  resolveVaultNoteLink?(rawInput: string, activeBoardId?: string): Promise<VaultNoteCaptureResult>;
  openVaultFile?(vaultPath: string): Promise<void>;
  vaultFileExists?(vaultPath: string): boolean;
  subscribeVaultRename?(listener: (oldPath: string, newPath: string) => void): () => void;
}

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
  pasteImage: (...args) => client.pasteImageRemote(...args),
  deleteInboxItem: (...args) => client.deleteInboxItemRemote(...args),
  promoteInbox: (...args) => client.promoteInboxRemote(...args),
  demoteToInbox: (...args) => client.demoteToInboxRemote(...args),
  resolveAssetUrl: webAssetUrl,
};

export function getActiveAssetResolver(adapter: Pick<WorkspaceAdapter, 'resolveAssetUrl'> = defaultWebAdapter) {
  return adapter.resolveAssetUrl?.bind(adapter) ?? webAssetUrl;
}
