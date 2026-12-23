import React from 'react';
import { roundCoordinate } from '../../core/canvasCoordinates';
import { buildSketchPath, getNormalizedShapeBounds, type ShapeResizeHandle } from '../../core/sketchGeometry';
import type { RedlineStroke } from '../../core/types';
import { isComposingEvent } from '../workspaceEvents';

export interface RenderedStrokeEntry {
  raw: RedlineStroke;
  st: RedlineStroke;
  d: string;
  mid: [number, number] | null;
}

export type LiveStrokePreview = Required<Pick<RedlineStroke, 'kind' | 'points' | 'seed' | 'color'>>;

export interface CanvasStrokesLayerProps {
  strokesLabelId: string;
  renderedStrokes: readonly RenderedStrokeEntry[];
  liveStroke: LiveStrokePreview | null;
  pendingEraseIds: ReadonlySet<string>;
  editable: boolean;
  canQuickEdit: boolean;
  overlayOpen: boolean;
  cameraScale: number;
  selectedStrokeId: string | null;
  editingStrokeId: string | null;
  strokeLabelDraft: string;
  draggingStrokeMove: Pick<RedlineStroke, 'id' | 'points'> | null;
  draggingStrokeBend: { id: string; mid: [number, number] } | null;
  draggingStrokeResize: {
    id: string;
    handle: ShapeResizeHandle;
    points: [[number, number], [number, number]];
  } | null;
  onChangeStrokeLabelDraft: (draft: string) => void;
  onBeginStrokeLabelEdit: (stroke: RedlineStroke, source: 'pointer' | 'keyboard') => void;
  onCommitStrokeLabelEdit: (strokeId: string, trigger: 'blur' | 'enter') => void;
  onCancelStrokeLabelEdit: () => void;
  onStartStrokeMoveDrag: (stroke: RedlineStroke, e: React.PointerEvent<SVGElement>) => void;
  onStartStrokeBendDrag: (stroke: RedlineStroke, e: React.PointerEvent<SVGElement>) => void;
  onStartStrokeResizeDrag: (
    stroke: RedlineStroke,
    handle: ShapeResizeHandle,
    e: React.PointerEvent<SVGElement>,
  ) => void;
  onUpdateStroke?: (strokeId: string, patch: { points?: Array<[number, number]>; label?: string }, undoLabel?: string) => void;
}

export const CanvasStrokesLayer: React.FC<CanvasStrokesLayerProps> = ({
  strokesLabelId,
  renderedStrokes,
  liveStroke,
  pendingEraseIds,
  editable,
  canQuickEdit,
  overlayOpen,
  cameraScale,
  selectedStrokeId,
  editingStrokeId,
  strokeLabelDraft,
  draggingStrokeMove,
  draggingStrokeBend,
  draggingStrokeResize,
  onChangeStrokeLabelDraft,
  onBeginStrokeLabelEdit,
  onCommitStrokeLabelEdit,
  onCancelStrokeLabelEdit,
  onStartStrokeMoveDrag,
  onStartStrokeBendDrag,
  onStartStrokeResizeDrag,
  onUpdateStroke,
}) => (
  <svg className="sb-strokes-svg" aria-labelledby={strokesLabelId}>
    {renderedStrokes.map(({ raw, st, d, mid }) => {
      const isArrow = st.kind === 'arrow' && mid !== null;
      const isSelected = selectedStrokeId === st.id;
      const isEditing = editingStrokeId === st.id;
      const isBending = draggingStrokeBend?.id === st.id;
      const isMoving = draggingStrokeMove?.id === st.id;
      const isResizing = draggingStrokeResize?.id === st.id;
      const bendY = isArrow && (st.label || isEditing) ? mid[1] - 32 : (mid?.[1] ?? 0);
      return (
        <g
          key={st.id}
          className={[
            'sb-stroke-group',
            (isSelected || isBending || isResizing) && 'is-selected',
            isMoving && 'is-dragging',
            isResizing && 'is-resizing',
          ].filter(Boolean).join(' ')}
        >
          {canQuickEdit && (
            <path
              d={d}
              className={isMoving ? 'sb-stroke-hit is-dragging' : 'sb-stroke-hit'}
              data-stroke-hit={st.id}
              onPointerDown={e => onStartStrokeMoveDrag(raw, e)}
              onDoubleClick={isArrow ? e => {
                e.stopPropagation();
                onBeginStrokeLabelEdit(st, 'pointer');
              } : undefined}
            />
          )}
          <path
            data-stroke-id={st.id}
            data-stroke-kind={st.kind ?? 'freehand'}
            className={pendingEraseIds.has(st.id) ? 'is-pending-erase' : undefined}
            d={d}
            fill="none"
            stroke={st.color ?? '#b8255f'}
            strokeWidth={st.width ?? 2.6}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {isArrow && canQuickEdit && onUpdateStroke && (isSelected || isBending) && (
            <>
              <circle
                cx={st.points[0][0]}
                cy={st.points[0][1]}
                r={3.5}
                className="sb-arrow-end-dot"
                aria-hidden="true"
              />
              <circle
                cx={st.points[st.points.length - 1][0]}
                cy={st.points[st.points.length - 1][1]}
                r={3.5}
                className="sb-arrow-end-dot"
                aria-hidden="true"
              />
              <circle
                cx={mid[0]}
                cy={bendY}
                r={5.5}
                className={`sb-arrow-bend-handle ${isBending ? 'is-dragging' : ''}`}
                data-stroke-bend-handle={st.id}
                onPointerDown={e => onStartStrokeBendDrag(raw, e)}
                onDoubleClick={e => {
                  e.stopPropagation();
                  onUpdateStroke(st.id, { points: [st.points[0], st.points[st.points.length - 1]] });
                }}
              >
                <title>Drag to bend arrow · Double-click to straighten</title>
              </circle>
            </>
          )}
          {isArrow && (st.label || isEditing) && (
            <foreignObject x={mid[0] - 220} y={mid[1] - 28} width={440} height={56} className="sb-edge-fo">
              <div className="sb-edge-label-wrap">
                {isEditing && editable ? (
                  <input
                    type="text"
                    aria-label="Edit arrow label"
                    className="sb-edge-input sb-stroke-label-input"
                    value={strokeLabelDraft}
                    placeholder="Type label..."
                    autoFocus
                    onClick={e => e.stopPropagation()}
                    onPointerDown={e => e.stopPropagation()}
                    onChange={e => onChangeStrokeLabelDraft(e.target.value)}
                    onBlur={() => onCommitStrokeLabelEdit(st.id, 'blur')}
                    onKeyDown={e => {
                      if (isComposingEvent(e)) return;
                      if (e.key === 'Enter') {
                        onCommitStrokeLabelEdit(st.id, 'enter');
                      } else if (e.key === 'Escape') {
                        e.stopPropagation();
                        onCancelStrokeLabelEdit();
                      }
                    }}
                  />
                ) : (
                  <div
                    className="sb-edge-pill sb-stroke-label-pill"
                    data-stroke-label={st.id}
                    style={{ color: st.color ?? '#26246e' }}
                    onPointerDown={e => e.stopPropagation()}
                    onClick={e => {
                      if (!canQuickEdit) return;
                      e.stopPropagation();
                      onBeginStrokeLabelEdit(st, 'pointer');
                    }}
                  >
                    <span>{st.label}</span>
                  </div>
                )}
              </div>
            </foreignObject>
          )}
        </g>
      );
    })}
    {canQuickEdit && !overlayOpen && onUpdateStroke && (() => {
      const targetId = draggingStrokeResize?.id ?? selectedStrokeId;
      if (!targetId) return null;
      const entry = renderedStrokes.find(
        item => item.st.id === targetId && (item.st.kind === 'rect' || item.st.kind === 'ellipse') && item.st.points.length >= 2,
      );
      if (!entry) return null;
      const shapeBounds = getNormalizedShapeBounds(entry.st.points);
      if (!shapeBounds) return null;
      const invScale = 1 / Math.max(0.05, cameraScale);
      const framePad = 6 * invScale;
      const handleSize = 8 * invScale;
      const hitSize = 18 * invScale;
      const handleRadius = 2 * invScale;
      const frameRect = {
        x: shapeBounds.minX - framePad,
        y: shapeBounds.minY - framePad,
        width: shapeBounds.width + framePad * 2,
        height: shapeBounds.height + framePad * 2,
      };
      const isResizing = draggingStrokeResize?.id === entry.st.id;
      // Render edge handles before corner handles so corners win pointer hit-testing on tiny shapes.
      const resizeHandles: Array<{ handle: ShapeResizeHandle; cx: number; cy: number }> = [
        { handle: 'n', cx: frameRect.x + frameRect.width / 2, cy: frameRect.y },
        { handle: 'e', cx: frameRect.x + frameRect.width, cy: frameRect.y + frameRect.height / 2 },
        { handle: 's', cx: frameRect.x + frameRect.width / 2, cy: frameRect.y + frameRect.height },
        { handle: 'w', cx: frameRect.x, cy: frameRect.y + frameRect.height / 2 },
        { handle: 'nw', cx: frameRect.x, cy: frameRect.y },
        { handle: 'ne', cx: frameRect.x + frameRect.width, cy: frameRect.y },
        { handle: 'se', cx: frameRect.x + frameRect.width, cy: frameRect.y + frameRect.height },
        { handle: 'sw', cx: frameRect.x, cy: frameRect.y + frameRect.height },
      ];
      return (
        <g className="sb-stroke-selection-layer" data-stroke-selection-layer={entry.st.id}>
          <rect
            x={roundCoordinate(frameRect.x)}
            y={roundCoordinate(frameRect.y)}
            width={roundCoordinate(frameRect.width)}
            height={roundCoordinate(frameRect.height)}
            rx={roundCoordinate(2 * invScale)}
            ry={roundCoordinate(2 * invScale)}
            className="sb-stroke-selection-box"
            data-stroke-selection-box={entry.st.id}
            aria-hidden="true"
          />
          {resizeHandles.map(({ handle, cx, cy }) => {
            const activeHandle = isResizing && draggingStrokeResize?.handle === handle;
            return (
              <g key={handle} className="sb-stroke-resize-handle-group">
                <rect
                  x={roundCoordinate(cx - hitSize / 2)}
                  y={roundCoordinate(cy - hitSize / 2)}
                  width={roundCoordinate(hitSize)}
                  height={roundCoordinate(hitSize)}
                  className={`sb-stroke-resize-hit handle-${handle}`}
                  data-stroke-resize-hit={handle}
                  onPointerDown={e => onStartStrokeResizeDrag(entry.raw, handle, e)}
                />
                <rect
                  x={roundCoordinate(cx - handleSize / 2)}
                  y={roundCoordinate(cy - handleSize / 2)}
                  width={roundCoordinate(handleSize)}
                  height={roundCoordinate(handleSize)}
                  rx={roundCoordinate(handleRadius)}
                  ry={roundCoordinate(handleRadius)}
                  className={[
                    'sb-stroke-resize-handle',
                    `handle-${handle}`,
                    activeHandle && 'is-dragging',
                  ].filter(Boolean).join(' ')}
                  data-stroke-resize-handle={handle}
                  data-stroke-resize-stroke={entry.st.id}
                  onPointerDown={e => onStartStrokeResizeDrag(entry.raw, handle, e)}
                />
              </g>
            );
          })}
        </g>
      );
    })()}
    {liveStroke && liveStroke.points.length >= 2 && (() => {
      const d = buildSketchPath({
        id: 'live-sketch',
        kind: liveStroke.kind,
        seed: liveStroke.seed,
        points: liveStroke.points,
      });
      return d ? (
        <path
          className={liveStroke.kind !== 'freehand' ? 'is-live-shape' : undefined}
          d={d}
          fill="none"
          stroke={liveStroke.color}
          strokeWidth={liveStroke.kind === 'freehand' ? 2.6 : 2.4}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null;
    })()}
  </svg>
);
