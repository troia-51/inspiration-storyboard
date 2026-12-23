import React from 'react';
import { buildTooltipProps, type TooltipHostMode } from '../../api/TooltipHostContext';
import { CURATED_SKETCH_INKS } from '../../core/sketchGeometry';
import { isConnectTool, type ToolMode } from '../../core/workspaceOverlay';

export interface CanvasToolbarProps {
  toolbarLabelId: string;
  inkGroupLabelId: string;
  tooltipMode: TooltipHostMode;
  editable: boolean;
  effectiveTool: ToolMode;
  connectFrom: string | null;
  activeInk: string;
  undoLabel: string;
  undoDisabled: boolean;
  inboxCount: number;
  inboxOpen: boolean;
  cameraScale: number;
  zoomTextRef: React.RefObject<HTMLButtonElement | null>;
  onSetTool: (tool: ToolMode) => void;
  onToggleTool: (tool: Exclude<ToolMode, 'select'>) => void;
  onSetActiveInk: (hex: string) => void;
  onUndoStroke?: () => void;
  onFocusFrame: () => void;
  onAddJudgmentNote: () => void;
  onPickVaultFile?: () => void;
  onToggleInbox: () => void;
  onZoomBy: (delta: number) => void;
  onFitBoard: () => void;
}

export const CanvasToolbar = React.memo(function CanvasToolbar({
  toolbarLabelId,
  inkGroupLabelId,
  tooltipMode,
  editable,
  effectiveTool,
  connectFrom,
  activeInk,
  undoLabel,
  undoDisabled,
  inboxCount,
  inboxOpen,
  cameraScale,
  zoomTextRef,
  onSetTool,
  onToggleTool,
  onSetActiveInk,
  onUndoStroke,
  onFocusFrame,
  onAddJudgmentNote,
  onPickVaultFile,
  onToggleInbox,
  onZoomBy,
  onFitBoard,
}: CanvasToolbarProps) {
  const toolButtonProps = (ariaLabel: string, dataTip: string) =>
    buildTooltipProps(tooltipMode, { ariaLabel, dataTip, position: 'top' });

  return (
    <>
      {isConnectTool(effectiveTool) && (
        <div
          className={`sb-connect-banner ${effectiveTool === 'connect-dashed' ? 'is-dashed-mode' : ''}`}
          onPointerDown={e => e.stopPropagation()}
        >
          {effectiveTool === 'connect-dashed'
            ? (connectFrom
                ? 'Click a target card to connect with dashed arrow (Esc to cancel)'
                : 'Click a source card, then a target card (dashed)')
            : (connectFrom
                ? 'Click a target card to connect (Esc to cancel)'
                : 'Click a source card, then a target card')}
        </div>
      )}
      {effectiveTool === 'pen' && (
        <div className="sb-connect-banner is-red" onPointerDown={e => e.stopPropagation()}>
          Freehand sketch: draw anywhere on canvas (⌘Z undo, E erase, Esc exit)
        </div>
      )}
      {effectiveTool === 'erase' && (
        <div className="sb-connect-banner is-red" onPointerDown={e => e.stopPropagation()}>
          Stroke eraser: drag across sketches to erase (hold Alt to restore, Esc cancel)
        </div>
      )}

      {/* Rock-Steady Centered Excalidraw Studio Bottom Toolbar */}
      <div
        className="sb-toolbar"
        role="toolbar"
        aria-labelledby={toolbarLabelId}
        onPointerDown={e => e.stopPropagation()}
      >
        <button
          type="button"
          className={`sb-tool-btn has-shortcut ${effectiveTool === 'select' ? 'is-active' : ''}`}
          {...toolButtonProps(
            editable ? 'Select and drag' : 'Select card',
            editable ? 'Select & drag [V]' : 'Select card [V]',
          )}
          aria-pressed={effectiveTool === 'select'}
          onClick={() => onSetTool('select')}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5.5 4.2L18.2 11.2L12.5 13L10.2 19L5.5 4.2Z" />
          </svg>
          <span className="sb-tool-key" aria-hidden="true">V</span>
        </button>

        <button
          type="button"
          className={`sb-tool-btn has-shortcut ${effectiveTool === 'pan' ? 'is-active' : ''}`}
          {...toolButtonProps('Pan canvas', 'Pan canvas [H / Space]')}
          aria-pressed={effectiveTool === 'pan'}
          onClick={() => onSetTool('pan')}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M18 11V6a1.5 1.5 0 0 0-3 0v4M15 10V4.5a1.5 1.5 0 0 0-3 0V10M12 10V5.5a1.5 1.5 0 0 0-3 0V12M9 12v-2a1.5 1.5 0 0 0-3 0v4.5A5.5 5.5 0 0 0 11.5 20h1A5.5 5.5 0 0 0 18 14.5V11" />
          </svg>
          <span className="sb-tool-key" aria-hidden="true">H</span>
        </button>

        <span className="sb-tool-divider" aria-hidden="true" />

        {editable && (
          <>
            <button
              type="button"
              className={`sb-tool-btn sb-tool-lasso has-shortcut ${effectiveTool === 'lasso' ? 'is-active' : ''}`}
              {...toolButtonProps('Lasso select', 'Lasso select [S]')}
              aria-pressed={effectiveTool === 'lasso'}
              onClick={() => onToggleTool('lasso')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 15.8C.5 13.1 2 5.6 10.1 3.9C20.8 1.6 25 12.4 16.7 15.8Q13 17.3 9.4 16.5" strokeDasharray="3 2.5" />
                <path d="M9.5 16.6C8.3 13.5 4.8 15.1 6.5 17.4C8 19.2 10 17 9.1 15.9C13.2 17 14.6 23 19 19.7" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">S</span>
            </button>

            <button
              type="button"
              className={`sb-tool-btn pen-nib has-shortcut ${effectiveTool === 'pen' ? 'is-active' : ''}`}
              {...toolButtonProps('Redline pen', 'Freehand pen [P]')}
              aria-pressed={effectiveTool === 'pen'}
              onClick={() => onToggleTool('pen')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M15.8 4.8l3.4 3.4L8.6 18.8 4.5 19.5l.7-4.1L15.8 4.8Z" />
                <path d="M4.5 19.5l2.8-.5-2.3-2.3-.5 2.8Z" fill={activeInk} stroke={activeInk} />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">P</span>
            </button>

            <button
              type="button"
              className={`sb-tool-btn has-shortcut ${effectiveTool === 'ellipse' ? 'is-active' : ''}`}
              {...toolButtonProps('Sketch circle', 'Sketch circle [O]')}
              aria-pressed={effectiveTool === 'ellipse'}
              onClick={() => onToggleTool('ellipse')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12.4 4.6c4.6.2 7.5 3.4 7.3 7.4-.2 4.3-3.7 7.4-8.1 7.3-4.3-.1-7.4-3.3-7.2-7.5.2-4.1 3.7-7.4 8.5-7.1" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">O</span>
            </button>

            <button
              type="button"
              className={`sb-tool-btn has-shortcut ${effectiveTool === 'rect' ? 'is-active' : ''}`}
              {...toolButtonProps('Sketch box', 'Sketch box [R]')}
              aria-pressed={effectiveTool === 'rect'}
              onClick={() => onToggleTool('rect')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5.2 6.1c4.5-.4 9.1-.3 13.7-.1.2 4.1.3 8.1.1 12.1-4.5.3-9.2.2-13.9 0-.2-4-.1-8 .1-12Z" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">R</span>
            </button>

            <button
              type="button"
              className={`sb-tool-btn has-shortcut ${effectiveTool === 'arrow' ? 'is-active' : ''}`}
              {...toolButtonProps('Sketch arrow', 'Sketch arrow [L]')}
              aria-pressed={effectiveTool === 'arrow'}
              onClick={() => onToggleTool('arrow')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5.5 18.2c3.8-4.1 7.9-8 12.6-12.1" />
                <path d="M11.6 6.2l6.6-.2-.6 6.5" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">L</span>
            </button>

            <button
              type="button"
              className={`sb-tool-btn sb-tool-text has-shortcut ${effectiveTool === 'text' ? 'is-active' : ''}`}
              {...toolButtonProps('Text tool', 'Text [T]')}
              aria-pressed={effectiveTool === 'text'}
              onClick={() => onToggleTool('text')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5.5 19L12 4.8L18.5 19" />
                <path d="M7.9 14.2h8.2" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">T</span>
            </button>

            <button
              type="button"
              className={`sb-tool-btn eraser-btn has-shortcut ${effectiveTool === 'erase' ? 'is-active' : ''}`}
              {...toolButtonProps('Eraser', 'Eraser [E]')}
              aria-pressed={effectiveTool === 'erase'}
              onClick={() => onToggleTool('erase')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M15.2 5.4l4.4 4.4a1.6 1.6 0 0 1 0 2.3l-6.7 6.7a1.8 1.8 0 0 1-1.3.5H8.3a1.8 1.8 0 0 1-1.3-.5l-2.6-2.6a1.6 1.6 0 0 1 0-2.3l8.5-8.5a1.6 1.6 0 0 1 2.3 0Z" />
                <path d="M10.2 10.4l4.8 4.8" />
                <path d="M13 19.3h6.5" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">E</span>
            </button>

            <span className="sb-tool-divider" aria-hidden="true" />

            <div
              className={`sb-ink-group ${effectiveTool === 'pan' || effectiveTool === 'erase' || effectiveTool === 'text' ? 'is-dimmed' : ''}`}
              role="group"
              aria-labelledby={inkGroupLabelId}
            >
              {CURATED_SKETCH_INKS.map(ink => (
                <button
                  key={ink.id}
                  type="button"
                  className={`sb-ink-btn ${activeInk === ink.hex ? 'is-active' : ''}`}
                  data-ink={ink.id}
                  {...buildTooltipProps(tooltipMode, {
                    ariaLabel: tooltipMode === 'obsidian' && ink.label.endsWith(' Ink') ? ink.label : `${ink.label} ink`,
                    title: ink.label,
                    position: 'top',
                  })}
                  aria-pressed={activeInk === ink.hex}
                  onClick={() => onSetActiveInk(ink.hex)}
                >
                  <span
                    className="sb-ink-dot"
                    style={{ ['--swatch-color' as string]: ink.hex }}
                    aria-hidden="true"
                  />
                </button>
              ))}
            </div>

            <span className="sb-tool-divider" aria-hidden="true" />

            <button
              type="button"
              className="sb-tool-btn"
              {...toolButtonProps(undoLabel, `${undoLabel} [⌘Z]`)}
              disabled={undoDisabled}
              onClick={() => onUndoStroke?.()}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 14L4 9l5-5" />
                <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
              </svg>
            </button>
          </>
        )}

        <button
          type="button"
          className="sb-tool-btn has-shortcut"
          {...toolButtonProps('Fit board or step through cards', 'Fit / Step focus [F]')}
          onClick={onFocusFrame}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="7.5" strokeDasharray="3.2 2.8" />
          </svg>
          <span className="sb-tool-key" aria-hidden="true">F</span>
        </button>

        {editable && (
          <>
            <button
              type="button"
              className="sb-tool-btn pink-accent has-shortcut"
              {...toolButtonProps('Add margin note', 'Add margin note [N]')}
              onClick={onAddJudgmentNote}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 4.5h14v10.2L14.7 19.5H5V4.5Z" />
                <path d="M14.5 19.5v-5h5" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">N</span>
            </button>

            <button
              type="button"
              className={`sb-tool-btn has-shortcut ${effectiveTool === 'connect' ? 'is-active' : ''}`}
              {...toolButtonProps('Draw curved arrow', 'Connect cards [A]')}
              aria-pressed={effectiveTool === 'connect'}
              onClick={() => onToggleTool('connect')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 18L18 6M10 6h8v8" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">A</span>
            </button>

            <button
              type="button"
              className={`sb-tool-btn sb-tool-connect-dashed has-shortcut ${effectiveTool === 'connect-dashed' ? 'is-active' : ''}`}
              {...toolButtonProps('Draw dashed arrow', 'Connect cards (dashed) [⇧A]')}
              aria-pressed={effectiveTool === 'connect-dashed'}
              onClick={() => onToggleTool('connect-dashed')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5.5 18.5L17.5 6.5" strokeDasharray="3.2 2.8" />
                <path d="M10.5 6h7.5v7.5" />
              </svg>
              <span className="sb-tool-key sb-tool-key-combo" aria-hidden="true">⇧A</span>
            </button>

            {onPickVaultFile && (
              <button
                type="button"
                className="sb-tool-btn sb-tool-vault-link"
                {...toolButtonProps('Link local Vault file', 'Link local Vault note (.md)')}
                onClick={onPickVaultFile}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M10 13a5 5 0 0 0 7.1.4l2.1-2.1a5 5 0 0 0-7.1-7.1L10.8 5.5" />
                  <path d="M14 11a5 5 0 0 0-7.1-.4L4.8 12.7a5 5 0 0 0 7.1 7.1l1.3-1.3" />
                </svg>
              </button>
            )}

            <button
              type="button"
              className={`sb-tool-btn sb-tool-inbox has-shortcut ${inboxOpen ? 'is-active' : ''}`}
              {...toolButtonProps(`Inbox (${inboxCount})`, `Inbox (${inboxCount}) [I]`)}
              aria-expanded={inboxOpen}
              onClick={onToggleInbox}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="4" y="5" width="16" height="14" rx="2.2" />
                <circle cx="9.2" cy="9.8" r="1.3" />
                <path d="M4.8 16.5l4.4-4.2 3.2 3.1 2.4-2.2 4.4 4.3" />
              </svg>
              <span className="sb-tool-key" aria-hidden="true">I</span>
              {inboxCount > 0 && <span className="sb-tool-badge">{inboxCount}</span>}
            </button>
          </>
        )}
      </div>

      {/* Minimal Bottom-Right Zoom Pill Only (Minimap removed) */}
      <div className="sb-hud-right" onPointerDown={e => e.stopPropagation()}>
        <div className="sb-zoom-pill">
          <button
            type="button"
            onClick={() => onZoomBy(-0.1)}
            {...buildTooltipProps(tooltipMode, { ariaLabel: 'Zoom out', title: 'Zoom out', position: 'top' })}
          >
            −
          </button>
          <button
            ref={zoomTextRef}
            type="button"
            className="sb-zoom-val"
            {...buildTooltipProps(tooltipMode, {
              ariaLabel: 'Reset zoom to fit (⌘0)',
              title: 'Reset zoom to fit (⌘0)',
              position: 'top',
            })}
            onClick={onFitBoard}
          >
            {`${Math.round(cameraScale * 100)}%`}
          </button>
          <button
            type="button"
            onClick={() => onZoomBy(0.1)}
            {...buildTooltipProps(tooltipMode, { ariaLabel: 'Zoom in', title: 'Zoom in', position: 'top' })}
          >
            +
          </button>
        </div>
      </div>
    </>
  );
});
