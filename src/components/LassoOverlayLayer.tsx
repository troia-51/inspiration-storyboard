import { buildSmoothLassoPath, type LassoInteraction, type LassoRect } from '../core/lassoSelection';
import type { LassoControllerHandle } from './useLassoController';

interface LassoOverlayLayerProps {
  interaction: LassoInteraction;
  selectionBounds: LassoRect | null;
  onBeginDrag: LassoControllerHandle['beginDragSelection'];
}

export function LassoOverlayLayer({ interaction, selectionBounds, onBeginDrag }: LassoOverlayLayerProps) {
  if (interaction.mode === 'drawing' && interaction.points.length >= 2) {
    const { strokeD, fillD, closingD } = buildSmoothLassoPath(interaction.points);
    return (
      <svg
        className="sb-lasso-svg" aria-hidden="true" width="1" height="1" overflow="visible" pointerEvents="none"
        style={{ position: 'absolute', left: 0, top: 0, zIndex: 22, overflow: 'visible' }}
      >
        {fillD && (
          <path className="sb-lasso-fill" d={fillD} fill="currentColor" fillOpacity="0.065" stroke="none" fillRule="evenodd" />
        )}
        {closingD && (
          <path
            className="sb-lasso-closing" d={closingD} fill="none" stroke="currentColor"
            strokeDasharray="3 5" vectorEffect="non-scaling-stroke"
          />
        )}
        <path
          className="sb-lasso-path" data-lasso-path="true" d={strokeD} fill="none" stroke="currentColor"
          strokeDasharray="6 4" vectorEffect="non-scaling-stroke"
        />
      </svg>
    );
  }
  if ((interaction.mode !== 'selected' && interaction.mode !== 'dragging') || !selectionBounds) return null;
  const { nodeIds, textIds } = interaction.target;
  const { x, y, width, height } = selectionBounds;
  return (
    <div
      className="sb-lasso-frame"
      data-lasso-selection-box="true"
      data-lasso-selected-count={nodeIds.length + textIds.length}
      data-lasso-dragging={interaction.mode === 'dragging' ? 'true' : undefined}
      style={{ position: 'absolute', zIndex: 22, left: x, top: y, width, height }}
      onPointerDown={e => {
        e.stopPropagation();
        onBeginDrag(e);
      }}
    />
  );
}
