import React from 'react';
import { buildTooltipProps, type TooltipHostMode } from '../../api/TooltipHostContext';
import type { ProjectGroup, ProjectKey } from '../../core/projects';
import type { BoardDocument } from '../../core/types';

export interface BoardContextMenuState {
  board: BoardDocument;
  projectKey: ProjectKey;
  x: number;
  y: number;
  armedDelete: boolean;
  renaming: boolean;
  renameDraft: string;
  showMoveList: boolean;
}

export interface BoardContextMenuProps {
  ctxMenu: BoardContextMenuState;
  projects: readonly ProjectGroup[];
  totalBoardCount: number;
  showPublishState: boolean;
  tooltipMode: TooltipHostMode;
  onUpdateCtxMenu: React.Dispatch<React.SetStateAction<BoardContextMenuState | null>>;
  onRenameBoard?: (boardId: string, nextTitle: string) => Promise<void> | void;
  onOpenAsMarkdown?: (boardId: string) => void;
  onRevealBoard?: (boardId: string) => Promise<void> | void;
  onMoveBoardToProject?: (boardId: string, targetProject: ProjectKey) => Promise<void> | void;
  onTogglePublished?: (board: BoardDocument) => void;
  onDeleteBoard?: (boardId: string) => Promise<void> | void;
  getBoardFilePath?: (boardId: string) => string | null;
}

export const BoardContextMenu: React.FC<BoardContextMenuProps> = ({
  ctxMenu,
  projects,
  totalBoardCount,
  showPublishState,
  tooltipMode,
  onUpdateCtxMenu,
  onRenameBoard,
  onOpenAsMarkdown,
  onRevealBoard,
  onMoveBoardToProject,
  onTogglePublished,
  onDeleteBoard,
  getBoardFilePath,
}) => (
  <div
    className="sb-hose-ctx-menu"
    role="menu"
    aria-label={`Actions for ${ctxMenu.board.title}`}
    style={{ left: ctxMenu.x, top: ctxMenu.y }}
  >
    <div className="sb-hose-ctx-head">
      {getBoardFilePath?.(ctxMenu.board.id) ?? `${ctxMenu.board.title}.storyboard.md`}
    </div>

    {ctxMenu.renaming ? (
      <form
        className="sb-hose-ctx-rename"
        onSubmit={e => {
          e.preventDefault();
          const next = ctxMenu.renameDraft.trim();
          if (!next) return;
          const targetId = ctxMenu.board.id;
          onUpdateCtxMenu(null);
          void onRenameBoard?.(targetId, next);
        }}
      >
        <input
          type="text"
          value={ctxMenu.renameDraft}
          aria-label="Rename board title"
          autoFocus
          onChange={e => onUpdateCtxMenu(prev => (prev ? { ...prev, renameDraft: e.target.value } : null))}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              onUpdateCtxMenu(prev => (prev ? { ...prev, renaming: false } : null));
            }
          }}
        />
        <div className="sb-hose-ctx-rename-row">
          <button type="submit" className="sb-btn-primary" {...buildTooltipProps(tooltipMode, { ariaLabel: 'Save' })}>
            Save
          </button>
          <button
            type="button"
            className="sb-btn-ghost"
            {...buildTooltipProps(tooltipMode, { ariaLabel: 'Cancel' })}
            onClick={() => onUpdateCtxMenu(prev => (prev ? { ...prev, renaming: false } : null))}
          >
            Cancel
          </button>
        </div>
      </form>
    ) : (
      <>
        {onRenameBoard && (
          <button
            type="button"
            role="menuitem"
            {...buildTooltipProps(tooltipMode, { ariaLabel: 'Rename board' })}
            className="sb-hose-ctx-btn"
            onClick={() => onUpdateCtxMenu(prev => (prev ? { ...prev, renaming: true } : null))}
          >
            Rename board…
          </button>
        )}

        {onOpenAsMarkdown && (
          <button
            type="button"
            role="menuitem"
            {...buildTooltipProps(tooltipMode, { ariaLabel: 'Open as Markdown' })}
            className="sb-hose-ctx-btn"
            onClick={() => {
              const id = ctxMenu.board.id;
              onUpdateCtxMenu(null);
              onOpenAsMarkdown(id);
            }}
          >
            Open as Markdown
          </button>
        )}

        {onRevealBoard && (
          <button
            type="button"
            role="menuitem"
            {...buildTooltipProps(tooltipMode, { ariaLabel: 'Reveal in Vault' })}
            className="sb-hose-ctx-btn"
            onClick={() => {
              const id = ctxMenu.board.id;
              onUpdateCtxMenu(null);
              void onRevealBoard(id);
            }}
          >
            Reveal in Vault
          </button>
        )}

        {onMoveBoardToProject && projects.length > 1 && (
          <>
            <button
              type="button"
              role="menuitem"
              {...buildTooltipProps(tooltipMode, { ariaLabel: 'Move to Project' })}
              className="sb-hose-ctx-btn"
              onClick={() => onUpdateCtxMenu(prev => (prev ? { ...prev, showMoveList: !prev.showMoveList } : null))}
            >
              Move to Project… {ctxMenu.showMoveList ? '▾' : '▸'}
            </button>
            {ctxMenu.showMoveList && (
              <div className="sb-hose-ctx-sublist">
                {projects
                  .filter(p => p.key !== ctxMenu.projectKey)
                  .map(dest => (
                    <button
                      key={dest.key}
                      type="button"
                      role="menuitem"
                      {...buildTooltipProps(tooltipMode, { ariaLabel: `Move board to ${dest.name}` })}
                      className="sb-hose-ctx-subbtn"
                      onClick={() => {
                        const id = ctxMenu.board.id;
                        onUpdateCtxMenu(null);
                        void onMoveBoardToProject(id, dest.key);
                      }}
                    >
                      → {dest.name}
                    </button>
                  ))}
              </div>
            )}
          </>
        )}

        {showPublishState && onTogglePublished && (
          <button
            type="button"
            role="menuitem"
            {...buildTooltipProps(tooltipMode, {
              ariaLabel: ctxMenu.board.published ? 'Move to Draft' : 'Mark Public',
            })}
            className="sb-hose-ctx-btn"
            onClick={() => {
              const target = ctxMenu.board;
              onUpdateCtxMenu(null);
              onTogglePublished(target);
            }}
          >
            {ctxMenu.board.published ? 'Move to Draft' : 'Mark Public'}
          </button>
        )}

        {onDeleteBoard && (
          <>
            <div className="sb-hose-ctx-sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              {...buildTooltipProps(tooltipMode, {
                ariaLabel: totalBoardCount <= 1
                  ? 'Keep at least one board'
                  : ctxMenu.armedDelete
                    ? `Confirm delete ${ctxMenu.board.title}`
                    : 'Move board to Trash',
                title: totalBoardCount <= 1 ? 'Keep at least 1 board in the workspace' : undefined,
              })}
              className={`sb-hose-ctx-btn is-danger ${ctxMenu.armedDelete ? 'is-armed' : ''}`}
              disabled={totalBoardCount <= 1}
              onClick={() => {
                if (totalBoardCount <= 1) return;
                if (!ctxMenu.armedDelete) {
                  onUpdateCtxMenu(prev => (prev ? { ...prev, armedDelete: true } : null));
                  return;
                }
                const id = ctxMenu.board.id;
                onUpdateCtxMenu(null);
                void onDeleteBoard(id);
              }}
            >
              {totalBoardCount <= 1
                ? 'Last board cannot be deleted'
                : ctxMenu.armedDelete
                  ? 'Click again to confirm Trash'
                  : 'Move board to Trash'}
            </button>
          </>
        )}
      </>
    )}
  </div>
);
