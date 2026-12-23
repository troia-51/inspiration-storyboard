import React from 'react';
import { buildTooltipProps, type TooltipHostMode } from '../../api/TooltipHostContext';
import type { RoutedEdge } from '../../core/edgeRouting';
import type { Connection } from '../../core/types';
import { isComposingEvent } from '../workspaceEvents';

export interface EdgeEditState {
  boardId: string;
  edgeId: string;
  draft: string;
}

export interface CanvasEdgesLayerProps {
  boardId: string;
  connections: readonly Connection[];
  routes: readonly RoutedEdge[];
  sparseRoutes: ReadonlyMap<string, RoutedEdge> | null;
  edgesLabelId: string;
  tooltipMode: TooltipHostMode;
  editable: boolean;
  canQuickEdit: boolean;
  openingBottom: number;
  selectedEdgeId: string | null;
  draggingEdgeBend: { id: string; bend: [number, number] } | null;
  edgeEdit: EdgeEditState | null;
  onSelectEdge: (edgeId: string) => void;
  onBeginEdgeEdit: (edge: Connection) => void;
  onChangeEdgeDraft: (next: EdgeEditState) => void;
  onFinishEdgeEdit: (edgeId: string) => void;
  onCancelEdgeEdit: () => void;
  onStartEdgeBendDrag: (edge: Connection, e: React.PointerEvent<SVGElement>) => void;
  onUpdateConnectionStyle?: (connId: string, style: 'curved' | 'dashed', boardId?: string) => void;
  onUpdateConnectionBend?: (connId: string, bend?: [number, number], boardId?: string) => void;
  onDeleteConnection: (connId: string) => void;
}

export const CanvasEdgesLayer: React.FC<CanvasEdgesLayerProps> = ({
  boardId,
  connections,
  routes,
  sparseRoutes,
  edgesLabelId,
  tooltipMode,
  editable,
  canQuickEdit,
  openingBottom,
  selectedEdgeId,
  draggingEdgeBend,
  edgeEdit,
  onSelectEdge,
  onBeginEdgeEdit,
  onChangeEdgeDraft,
  onFinishEdgeEdit,
  onCancelEdgeEdit,
  onStartEdgeBendDrag,
  onUpdateConnectionStyle,
  onUpdateConnectionBend,
  onDeleteConnection,
}) => {
  const deleteConnectionProps = buildTooltipProps(tooltipMode, {
    ariaLabel: 'Delete connection',
    title: 'Delete connection',
    position: 'top',
  });

  const renderEdge = (edge: Connection, index: number) => {
    const routed = sparseRoutes ? sparseRoutes.get(edge.id) : routes[index];
    if (!routed) return null;
    const isEditing = edgeEdit?.boardId === boardId && edgeEdit.edgeId === edge.id;
    const isSelected = selectedEdgeId === edge.id;
    const isBending = draggingEdgeBend?.id === edge.id;
    const isDashed = edge.style === 'dashed';
    const toggleStyleLabel = isDashed ? 'Switch to solid arrow' : 'Switch to dashed arrow';
    const styleToggleProps = buildTooltipProps(tooltipMode, {
      ariaLabel: toggleStyleLabel,
      title: toggleStyleLabel,
      position: 'top',
    });
    const styleToggleButton = canQuickEdit && onUpdateConnectionStyle && isSelected ? (
      <button
        type="button"
        className={`sb-edge-style-toggle ${isDashed ? 'is-dashed' : ''}`}
        data-edge-style-toggle={edge.id}
        data-edge-style={isDashed ? 'dashed' : 'curved'}
        aria-pressed={isDashed}
        {...styleToggleProps}
        onPointerDown={e => e.stopPropagation()}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
        }}
        onClick={e => {
          e.stopPropagation();
          onUpdateConnectionStyle(edge.id, isDashed ? 'curved' : 'dashed', boardId);
        }}
      >
        <svg viewBox="0 0 18 12" aria-hidden="true">
          {isDashed ? (
            <>
              <path d="M2 6h12" />
              <path d="M11 3l3.5 3L11 9" />
            </>
          ) : (
            <>
              <path d="M2 6h11.5" strokeDasharray="2.6 2.2" />
              <path d="M11 3l3.5 3L11 9" />
            </>
          )}
        </svg>
      </button>
    ) : null;
    // Keep all curves (including bends that cross the screen) in the first
    // frame, but avoid laying out offscreen HTML labels inside SVG.
    const showControls = routed.labelY - 28 <= openingBottom && (Boolean(edge.label) || isEditing || canQuickEdit);
    const bendHandleY = edge.label || isEditing ? routed.labelY - 36 : routed.labelY;

    return (
      <g
        key={edge.id}
        className={['sb-edge-group', isSelected || isBending ? 'is-selected' : ''].filter(Boolean).join(' ')}
        data-edge-id={edge.id}
        data-shared-trunk={routed.isSharedTrunk ? 'true' : undefined}
      >
        {canQuickEdit && (
          <path
            d={routed.d}
            className="sb-edge-hit"
            data-edge-hit={edge.id}
            onPointerDown={e => {
              if (e.button !== 0) return;
              e.stopPropagation();
              onSelectEdge(edge.id);
            }}
            onDoubleClick={e => {
              e.stopPropagation();
              onBeginEdgeEdit(edge);
            }}
          />
        )}
        <path
          d={routed.d}
          className={[
            'sb-edge-path',
            edge.style === 'dashed' ? 'is-dashed' : '',
            isSelected || isBending ? 'is-selected' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        />
        {routed.arrowHeadD && (
          <path
            d={routed.arrowHeadD}
            className={['sb-edge-arrowhead', isSelected || isBending ? 'is-selected' : ''].filter(Boolean).join(' ')}
            data-edge-arrowhead={edge.id}
            aria-hidden="true"
          />
        )}
        {canQuickEdit && onUpdateConnectionBend && (isSelected || isBending) && (
          <circle
            cx={routed.labelX}
            cy={bendHandleY}
            r={5.5}
            className={`sb-arrow-bend-handle ${isBending ? 'is-dragging' : ''}`}
            data-edge-bend-handle={edge.id}
            onPointerDown={e => onStartEdgeBendDrag(edge, e)}
            onDoubleClick={e => {
              e.stopPropagation();
              onUpdateConnectionBend(edge.id, undefined);
            }}
          >
            <title>Drag to bend curve · Double-click to reset</title>
          </circle>
        )}
        {showControls && (
          <foreignObject x={routed.labelX - 220} y={routed.labelY - 28} width={440} height={56} className="sb-edge-fo">
            <div className="sb-edge-label-wrap">
              {isEditing && editable ? (
                <input
                  type="text"
                  aria-label="Edit connection label"
                  className="sb-edge-input"
                  value={edgeEdit.draft}
                  placeholder="Type label..."
                  autoFocus
                  onClick={e => e.stopPropagation()}
                  onPointerDown={e => e.stopPropagation()}
                  onChange={e => onChangeEdgeDraft({ ...edgeEdit, draft: e.target.value })}
                  onBlur={() => onFinishEdgeEdit(edge.id)}
                  onKeyDown={e => {
                    if (isComposingEvent(e)) return;
                    if (e.key === 'Enter') {
                      onFinishEdgeEdit(edge.id);
                    } else if (e.key === 'Escape') {
                      e.stopPropagation();
                      onCancelEdgeEdit();
                    }
                  }}
                />
              ) : edge.label ? (
                <div
                  className="sb-edge-pill"
                  data-edge-label={edge.id}
                  onPointerDown={e => e.stopPropagation()}
                  onClick={e => {
                    if (!canQuickEdit) return;
                    e.stopPropagation();
                    onBeginEdgeEdit(edge);
                  }}
                >
                  <span aria-label={canQuickEdit ? 'Edit connection label' : undefined}>{edge.label}</span>
                  {styleToggleButton}
                  {canQuickEdit && (
                    <button
                      type="button"
                      className="sb-edge-del"
                      {...deleteConnectionProps}
                      onPointerDown={e => e.stopPropagation()}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
                      }}
                      onClick={e => {
                        e.stopPropagation();
                        onDeleteConnection(edge.id);
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              ) : !isSelected && !isBending ? (
                <div
                  className="sb-edge-ghost-actions"
                  onPointerDown={e => e.stopPropagation()}
                  onClick={e => {
                    e.stopPropagation();
                    onBeginEdgeEdit(edge);
                  }}
                >
                  <button
                    type="button"
                    className="sb-edge-del"
                    {...deleteConnectionProps}
                    onPointerDown={e => e.stopPropagation()}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
                    }}
                    onClick={e => {
                      e.stopPropagation();
                      onDeleteConnection(edge.id);
                    }}
                  >
                    ×
                  </button>
                </div>
              ) : null}
            </div>
          </foreignObject>
        )}
        {showControls && !isEditing && !edge.label && isSelected && !isBending && canQuickEdit && onUpdateConnectionStyle && (
          <foreignObject x={routed.labelX - 56} y={routed.labelY + 12} width={112} height={28} className="sb-edge-fo">
            <div className="sb-edge-label-wrap">
              <div
                className="sb-edge-selected-capsule"
                data-edge-actions={edge.id}
                onPointerDown={e => e.stopPropagation()}
              >
                {styleToggleButton}
                <button
                  type="button"
                  className="sb-edge-del"
                  {...deleteConnectionProps}
                  onPointerDown={e => e.stopPropagation()}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
                  }}
                  onClick={e => {
                    e.stopPropagation();
                    onDeleteConnection(edge.id);
                  }}
                >
                  ×
                </button>
              </div>
            </div>
          </foreignObject>
        )}
      </g>
    );
  };

  return (
    <svg className="sb-edges-svg" aria-labelledby={edgesLabelId}>
      {connections.map(renderEdge)}
    </svg>
  );
};
