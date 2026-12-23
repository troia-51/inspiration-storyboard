import React, { useEffect, useRef, useState } from 'react';
import { buildTooltipProps, useTooltipHostMode, type TooltipHostMode } from '../api/TooltipHostContext';
import {
  normalizeProjectName,
  projectKeyFromName,
  type ProjectGroup,
  type ProjectKey,
} from '../core/projects';
import type { BoardDocument } from '../core/types';
import { BoardContextMenu, type BoardContextMenuState } from './nav/BoardContextMenu';
import { useProjectCarouselScroll } from './nav/useProjectCarouselScroll';
import { WorkspaceTitleEditor } from './nav/WorkspaceTitleEditor';
import { isComposingEvent, isEventOwnedByShell } from './workspaceEvents';

// Deterministic slim Rubber Hose horizontal sway ("length-for-width" compact footprint)
const HOSE_OFFSETS = [10, 17, 6, 15, 8, 14];
const ROW_H = 60;
const ADD_H = 40;

function buildWavyHosePaths(countWithAdd: number): {
  main: string;
  echo: string;
  pts: Array<[number, number]>;
} {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < countWithAdd; i++) {
    const x = HOSE_OFFSETS[i % HOSE_OFFSETS.length];
    const isAdd = i === countWithAdd - 1;
    const y = 6 + i * ROW_H + (isAdd ? ADD_H / 2 : ROW_H / 2);
    pts.push([x, y]);
  }
  if (pts.length < 2) return { main: '', echo: '', pts };

  let main = `M ${pts[0][0]} ${pts[0][1]}`;
  let echo = `M ${pts[0][0] + 1.2} ${pts[0][1] + 0.7}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[i + 1];
    const dy = y2 - y1;
    const dir = i % 2 === 0 ? 1 : -1;
    const c1x = x1 + dir * 10;
    const c1y = y1 + dy * 0.36;
    const c2x = x2 - dir * 9;
    const c2y = y2 - dy * 0.36;
    main += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${x2} ${y2}`;
    echo += ` C ${(c1x + 1.4).toFixed(1)} ${(c1y + 0.8).toFixed(1)}, ${(c2x - 1.1).toFixed(1)} ${(c2y + 0.6).toFixed(1)}, ${(x2 + 0.9).toFixed(1)} ${(y2 + 0.5).toFixed(1)}`;
  }
  return { main, echo, pts };
}

export interface WavyHoseNavProps {
  projects: readonly ProjectGroup[];
  activeProjectKey: ProjectKey;
  activeBoardId: string | null;
  totalBoardCount: number;
  editable: boolean;
  embedded?: boolean;
  tabsLabelId: string;
  showPublishState: boolean;
  newBoardOpen: boolean;
  workspaceTitle: string;
  onCommitSiteTitle: (value: string) => void;
  onSelectProject: (projectKey: ProjectKey) => void;
  onSelectBoard: (board: BoardDocument, e: React.MouseEvent<HTMLButtonElement>) => void;
  onToggleNewBoard: (projectKey: ProjectKey) => void;
  onReorderBoard: (slug: string, direction: -1 | 1) => void;
  boardTabsRef?: React.RefObject<HTMLElement | null>;
  tabDrag?: { slug: string; overSlug: string | null; side: 'before' | 'after' | null } | null;
  onStartTabDrag?: (slug: string, index: number, e: React.PointerEvent<HTMLButtonElement>) => void;
  onCreateProject?: (name: string) => Promise<void> | void;
  onRenameBoard?: (boardId: string, nextTitle: string) => Promise<void> | void;
  onMoveBoardToProject?: (boardId: string, targetProject: ProjectKey) => Promise<void> | void;
  onRevealBoard?: (boardId: string) => Promise<void> | void;
  onOpenAsMarkdown?: (boardId: string) => void;
  onTogglePublished?: (board: BoardDocument) => void;
  onDeleteBoard?: (boardId: string) => Promise<void> | void;
  getBoardFilePath?: (boardId: string) => string | null;
}

export const WavyHoseNav: React.FC<WavyHoseNavProps> = ({
  projects,
  activeProjectKey,
  activeBoardId,
  totalBoardCount,
  editable,
  embedded = false,
  tabsLabelId,
  showPublishState,
  newBoardOpen,
  workspaceTitle,
  onCommitSiteTitle,
  onSelectProject,
  onSelectBoard,
  onToggleNewBoard,
  onReorderBoard,
  boardTabsRef,
  tabDrag,
  onStartTabDrag,
  onCreateProject,
  onRenameBoard,
  onMoveBoardToProject,
  onRevealBoard,
  onOpenAsMarkdown,
  onTogglePublished,
  onDeleteBoard,
  getBoardFilePath,
}) => {
  const contextTooltipMode = useTooltipHostMode();
  const tooltipMode: TooltipHostMode = embedded ? 'obsidian' : contextTooltipMode;
  const overlayRef = useRef<HTMLElement | null>(null);
  const { carouselRef, registerPip, handleCarouselPointerDown, jumpToProject } =
    useProjectCarouselScroll(projects, activeProjectKey, onSelectProject);

  const [ctxMenu, setCtxMenu] = useState<BoardContextMenuState | null>(null);
  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjectDraft, setNewProjectDraft] = useState('');
  const [newProjectError, setNewProjectError] = useState<string | null>(null);

  // Disarm / dismiss any open board context menu whenever active board, project, or edit mode changes
  useEffect(() => {
    setCtxMenu(null);
  }, [activeBoardId, activeProjectKey, editable]);

  // Also dismiss context menu if its target board was deleted
  useEffect(() => {
    if (!ctxMenu) return;
    const exists = projects.some(p => p.boards.some(b => b.id === ctxMenu.board.id));
    if (!exists) setCtxMenu(null);
  }, [ctxMenu, projects]);

  // Close context menu on outside click or Escape (only for events owned by this pane!)
  useEffect(() => {
    if (!ctxMenu) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.sb-hose-ctx-menu')) return;
      setCtxMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (isComposingEvent(e)) return;
      if (e.key !== 'Escape') return;
      const shell = overlayRef.current?.closest<HTMLElement>('.sb-app-shell') ?? overlayRef.current;
      if (!isEventOwnedByShell(shell, e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation?.();
      if (ctxMenu.renaming) {
        setCtxMenu(prev => (prev ? { ...prev, renaming: false } : null));
      } else {
        setCtxMenu(null);
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [ctxMenu]);

  const openContextMenu = (
    e: React.MouseEvent | React.KeyboardEvent,
    board: BoardDocument,
    projectKey: ProjectKey,
  ) => {
    if (!editable) return;
    e.preventDefault?.();
    e.stopPropagation?.();
    let x = 220;
    let y = 260;
    if ('clientX' in e && (e.clientX || e.clientY)) {
      x = e.clientX;
      y = e.clientY;
    } else {
      const rect = (e.currentTarget as HTMLElement | undefined)?.getBoundingClientRect?.();
      if (rect) {
        x = rect.right + 6;
        y = rect.top;
      }
    }
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const clampedX = Math.max(12, Math.min(vw - 252, x));
    const clampedY = Math.max(12, Math.min(vh - 240, y));
    // `.sb-hose-nav-overlay` uses `transform: translateY(-50%)`, which makes fixed children
    // offset from the overlay box rather than the viewport; convert to overlay-local coords.
    const overlayRect = overlayRef.current?.getBoundingClientRect?.();
    const localX = overlayRect ? clampedX - overlayRect.left : clampedX;
    const localY = overlayRect ? clampedY - overlayRect.top : clampedY;
    setCtxMenu({
      board,
      projectKey,
      x: localX,
      y: localY,
      armedDelete: false,
      renaming: false,
      renameDraft: board.title,
      showMoveList: false,
    });
  };

  const submitNewProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onCreateProject) return;
    const clean = normalizeProjectName(newProjectDraft);
    if (!clean) {
      setNewProjectError('Use a simple folder name (no / \\ : * ? " < > |)');
      return;
    }
    const nextKey = projectKeyFromName(clean);
    if (nextKey && projects.some(p => p.key.toLowerCase() === nextKey.toLowerCase())) {
      setNewProjectError('A project with that name already exists');
      return;
    }
    setNewProjectError(null);
    await onCreateProject(clean);
    setNewProjectDraft('');
    setCreatingProject(false);
  };

  return (
    <aside
      ref={overlayRef}
      className={ctxMenu ? 'sb-hose-nav-overlay has-ctx-menu' : 'sb-hose-nav-overlay'}
      aria-label={embedded ? undefined : 'Projects and Storyboards'}
      onPointerDown={e => e.stopPropagation()}
    >
      {embedded && <span className="sb-sr-only" id={tabsLabelId}>Switch board</span>}

      <div
        ref={carouselRef}
        className={`sb-hose-carousel ${projects.length > 1 ? 'is-swipeable' : ''}`}
        onPointerDown={handleCarouselPointerDown}
      >
        {projects.map(project => {
          const isCurrentProject = project.key === activeProjectKey;
          const isDefault = project.key === '.';
          const countWithAdd = project.boards.length + (editable ? 1 : 0);
          const { main, echo, pts } = buildWavyHosePaths(countWithAdd);
          const canReorder = editable && project.boards.length > 1;

          return (
            <section
              key={project.key}
              className="sb-hose-project-page"
              data-project-key={project.key}
            >
              <div className="sb-hose-proj-head">
                {isDefault && editable ? (
                  <WorkspaceTitleEditor
                    workspaceTitle={workspaceTitle}
                    editable={editable}
                    tooltipMode={tooltipMode}
                    onCommitSiteTitle={onCommitSiteTitle}
                  />
                ) : (
                  <span className="sb-title-text">{project.name}</span>
                )}
              </div>

              <div className="sb-wavy-track">
                {pts.length >= 2 && (
                  <svg className="sb-wavy-svg" aria-hidden="true">
                    <path className="sb-wavy-path-echo" d={echo} />
                    <path className="sb-wavy-path-main" d={main} />
                  </svg>
                )}

                <nav
                  ref={isCurrentProject ? (boardTabsRef as React.RefObject<HTMLElement>) : undefined}
                  className={isCurrentProject ? 'sb-board-tabs sb-wavy-tabs' : 'sb-wavy-tabs'}
                  aria-label={isCurrentProject ? (embedded ? undefined : 'Switch board') : `${project.name} boards`}
                  aria-labelledby={isCurrentProject && embedded ? tabsLabelId : undefined}
                >
                  {project.boards.map((b, bi) => {
                    const isActive = activeBoardId === b.id;
                    const isDraggingThis = tabDrag?.slug === b.slug;
                    const dropSide = tabDrag && tabDrag.overSlug === b.slug ? tabDrag.side : null;
                    const dotX = pts[bi]?.[0] ?? HOSE_OFFSETS[bi % HOSE_OFFSETS.length];
                    return (
                      <button
                        key={b.id}
                        type="button"
                        data-board-tab-slug={b.slug}
                        data-drop-side={dropSide ?? undefined}
                        aria-current={isActive ? 'page' : undefined}
                        className={`sb-board-tab sb-wavy-station ${isActive ? 'is-active' : ''} ${canReorder ? 'is-draggable' : ''} ${isDraggingThis ? 'is-dragging-tab' : ''}`}
                        {...buildTooltipProps(tooltipMode, {
                          ariaLabel: canReorder
                            ? bi === 0
                              ? `${b.title}: default opening board (drag to reorder)`
                              : `${b.title}: click to open (drag to reorder)`
                            : `Open ${b.title}`,
                          title: canReorder
                            ? bi === 0
                              ? 'Default opening board · Drag to reorder (or Alt+← / Alt+→) · Right-click for options'
                              : 'Click to open · Drag to reorder (or Alt+← / Alt+→) · Right-click for options'
                            : editable
                              ? 'Click to open · Right-click for options'
                              : undefined,
                        })}
                        onContextMenu={e => openContextMenu(e, b, project.key)}
                        onPointerDown={e => {
                          if (canReorder && onStartTabDrag) onStartTabDrag(b.slug, bi, e);
                        }}
                        onKeyDown={e => {
                          if (e.shiftKey && e.key === 'F10') {
                            openContextMenu(e, b, project.key);
                            return;
                          }
                          if (!canReorder || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
                          if (e.key === 'ArrowLeft') {
                            e.preventDefault();
                            if (bi > 0) onReorderBoard(b.slug, -1);
                          } else if (e.key === 'ArrowRight') {
                            e.preventDefault();
                            if (bi < project.boards.length - 1) onReorderBoard(b.slug, 1);
                          }
                        }}
                        onClick={e => onSelectBoard(b, e)}
                      >
                        <i className="sb-hose-dot" style={{ left: `${dotX}px` }} aria-hidden="true" />
                        {canReorder && (
                          <svg className="sb-tab-grip sb-hose-grip" viewBox="0 0 8 12" aria-hidden="true">
                            <circle cx="2" cy="2.5" r="1" />
                            <circle cx="6" cy="2.5" r="1" />
                            <circle cx="2" cy="6" r="1" />
                            <circle cx="6" cy="6" r="1" />
                            <circle cx="2" cy="9.5" r="1" />
                            <circle cx="6" cy="9.5" r="1" />
                          </svg>
                        )}
                        <span className="sb-station-title">{b.title}</span>
                        {editable && showPublishState && !b.published && (
                          <em className="sb-draft-tag">draft</em>
                        )}
                      </button>
                    );
                  })}
                </nav>

                {editable && (
                  <div className="sb-wavy-more-col" aria-hidden={false}>
                    {project.boards.map(b => (
                      <div key={b.id} className="sb-wavy-more-slot">
                        <button
                          type="button"
                          className={`sb-station-more ${activeBoardId === b.id ? 'is-active' : ''}`}
                          data-active-board-more={activeBoardId === b.id ? 'true' : undefined}
                          {...buildTooltipProps(tooltipMode, {
                            ariaLabel: `Board options for ${b.title}`,
                            title: 'Board actions (Rename, Reveal, Move, Trash)',
                          })}
                          onClick={e => openContextMenu(e, b, project.key)}
                        >
                          ⋯
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {editable && (
                  <button
                    type="button"
                    className={`sb-board-tab add-tab sb-wavy-station is-add ${newBoardOpen && isCurrentProject ? 'is-active' : ''}`}
                    {...buildTooltipProps(tooltipMode, {
                      ariaLabel: isCurrentProject ? 'New board' : `New board in ${project.name}`,
                      title: `New board in ${project.name}`,
                    })}
                    onClick={() => onToggleNewBoard(project.key)}
                  >
                    <i
                      className="sb-hose-dot"
                      style={{ left: `${pts[project.boards.length]?.[0] ?? HOSE_OFFSETS[0]}px` }}
                      aria-hidden="true"
                    />
                    <span className="sb-station-title">+ New board</span>
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>

      {/* Arc-style Continuous Pips + Optional + Project Folder creator */}
      {(projects.length > 1 || (editable && onCreateProject)) && (
        <div className="sb-arc-pips-row">
          {projects.map((pr, idx) => (
            <button
              key={pr.key}
              type="button"
              className="sb-arc-pip-btn"
              {...buildTooltipProps(tooltipMode, { ariaLabel: `Switch to project ${pr.name}`, title: pr.name })}
              aria-current={pr.key === activeProjectKey ? 'true' : undefined}
              onClick={() => jumpToProject(idx)}
            >
              <span
                className="sb-arc-pip"
                ref={node => registerPip(idx, node)}
              />
            </button>
          ))}
          {projects.length > 1 && <span className="sb-arc-pip-hint">swipe ↔</span>}
          {editable && onCreateProject && (
            <button
              type="button"
              className="sb-arc-add-proj"
              {...buildTooltipProps(tooltipMode, {
                ariaLabel: 'New project folder', title: 'Create a new Project folder',
              })}
              onClick={() => {
                setCreatingProject(v => !v);
                setNewProjectError(null);
              }}
            >
              + project
            </button>
          )}
        </div>
      )}

      {creatingProject && editable && onCreateProject && (
        <form className="sb-new-project-form" onSubmit={e => void submitNewProject(e)}>
          <input
            type="text"
            value={newProjectDraft}
            onChange={e => setNewProjectDraft(e.target.value)}
            placeholder="Project folder name…"
            aria-label="New project folder name"
            autoFocus
            onKeyDown={e => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setCreatingProject(false);
              }
            }}
          />
          {newProjectError && <div className="sb-new-project-err">{newProjectError}</div>}
          <div className="sb-new-project-actions">
            <button type="submit" className="sb-btn-primary">Create</button>
            <button type="button" className="sb-btn-ghost" onClick={() => setCreatingProject(false)}>Cancel</button>
          </div>
        </form>
      )}

      {/* Right-click Board Context Menu */}
      {ctxMenu && (
        <BoardContextMenu
          ctxMenu={ctxMenu}
          projects={projects}
          totalBoardCount={totalBoardCount}
          showPublishState={showPublishState}
          tooltipMode={tooltipMode}
          onUpdateCtxMenu={setCtxMenu}
          onRenameBoard={onRenameBoard}
          onOpenAsMarkdown={onOpenAsMarkdown}
          onRevealBoard={onRevealBoard}
          onMoveBoardToProject={onMoveBoardToProject}
          onTogglePublished={onTogglePublished}
          onDeleteBoard={onDeleteBoard}
          getBoardFilePath={getBoardFilePath}
        />
      )}
    </aside>
  );
};
