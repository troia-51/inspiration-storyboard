import { normalizeAssetPath } from '../core/types';
import type { BoardDocument, InboxItem, SiteConfig, SitePatch, SourceKind, WorkspaceState } from '../core/types';
import * as client from './client';

export interface PasteImageInput {
  dataUrl: string;
  caption?: string;
  url?: string;
  sourceKind?: SourceKind;
}

export interface WorkspaceAdapter {
  loadWorkspace(): Promise<WorkspaceState>;
  saveBoard(board: BoardDocument): Promise<BoardDocument>;
  /** The pane kept editing the submitted snapshot without adopting the save result. */
  onSaveSuperseded?(submitted: BoardDocument): void;
  createBoard(input: {
    slug: string;
    title: string;
    description?: string;
    published?: boolean;
  }): Promise<BoardDocument>;
  deleteBoard(id: string): Promise<void>;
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
}

function webAssetUrl(path: string) {
  return normalizeAssetPath(path) ?? path;
}

export const defaultWebAdapter: WorkspaceAdapter = {
  loadWorkspace: client.loadWorkspace,
  saveBoard: client.saveBoardRemote,
  createBoard: client.createBoardRemote,
  deleteBoard: client.deleteBoardRemote,
  restoreBoard: client.restoreBoardRemote,
  saveSite: client.saveSiteRemote,
  captureUrl: client.captureUrlRemote,
  pasteImage: client.pasteImageRemote,
  deleteInboxItem: client.deleteInboxItemRemote,
  promoteInbox: client.promoteInboxRemote,
  demoteToInbox: client.demoteToInboxRemote,
  resolveAssetUrl: webAssetUrl,
};

export function getActiveAssetResolver(adapter: Pick<WorkspaceAdapter, 'resolveAssetUrl'> = defaultWebAdapter) {
  return adapter.resolveAssetUrl?.bind(adapter) ?? webAssetUrl;
}
