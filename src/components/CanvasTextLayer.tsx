import React, { useId, useImperativeHandle, useLayoutEffect } from 'react';
import { roundCoordinate } from '../core/canvasCoordinates';
import { DEFAULT_FREE_TEXT_COLOR, MAX_FREE_TEXT_LENGTH } from '../core/types';
import {
  useFreeTextController, type FreeTextControllerHandle, type FreeTextControllerOptions,
} from './useFreeTextController';

export type CanvasTextLayerProps = FreeTextControllerOptions & {
  batchOffset?: { ids: ReadonlySet<string>; dx: number; dy: number } | null;
  lassoSelectedIds?: ReadonlySet<string>;
};

const corners = ['nw', 'ne', 'sw', 'se'] as const;

export const CanvasTextLayer = React.forwardRef<FreeTextControllerHandle, CanvasTextLayerProps>(
  function CanvasTextLayer(props, ref) {
    const { texts, effectiveTool, editable, batchOffset, lassoSelectedIds } = props;
    const editorLabelId = useId();
    const controller = useFreeTextController(props);
    const { interaction, textareaRef, handle } = controller;
    useImperativeHandle(ref, () => handle, [handle]);

    const editing = interaction.mode === 'editing' ? interaction : null;
    useLayoutEffect(() => {
      const editor = textareaRef.current;
      if (!editor) return;
      editor.focus({ preventScroll: true });
      editor.setSelectionRange(editor.value.length, editor.value.length);
    }, [editing?.id, textareaRef]);

    return (
      <div className="sb-free-text-layer" data-free-text-layer="true">
        <span id={editorLabelId} className="sb-sr-only">Canvas free text</span>
        {texts.map(item => {
          if (editing && !editing.isNew && editing.id === item.id) return null;
          const active = interaction.mode !== 'idle' && interaction.mode !== 'editing' && interaction.id === item.id;
          const isDragging = active && interaction.mode === 'dragging' && interaction.moved;
          const isResizing = active && interaction.mode === 'resizing';
          const { x, y, fontSize } = isResizing ? interaction.preview : item;
          const [left, top] = batchOffset?.ids.has(item.id)
            ? [roundCoordinate(x + batchOffset.dx), roundCoordinate(y + batchOffset.dy)]
            : active && interaction.mode === 'dragging' ? interaction.previewPos : [x, y];
          const lassoSelected = lassoSelectedIds?.has(item.id);
          const itemClass = [
            'sb-free-text-item',
            active ? 'is-selected' : '',
            lassoSelected ? 'is-lasso-selected' : '',
            isDragging ? 'is-dragging' : '',
            isResizing ? 'is-resizing' : '',
          ].filter(Boolean).join(' ');
          return (
            <div
              key={item.id}
              className={itemClass}
              data-free-text-id={item.id}
              data-font-size={fontSize}
              data-selected={active ? 'true' : undefined}
              data-lasso-selected={lassoSelected ? 'true' : undefined}
              style={{ left, top, fontSize, color: item.color ?? DEFAULT_FREE_TEXT_COLOR }}
              onPointerDown={e => controller.handleItemPointerDown(item, e)}
              onDoubleClick={e => controller.handleItemDoubleClick(item, e)}
            >
              <div className="sb-free-text-content">{item.text}</div>
              {active && editable && effectiveTool === 'select' && corners.map(corner => (
                <div
                  key={corner}
                  className={`sb-free-text-handle corner-${corner}`}
                  data-resize-corner={corner}
                  onPointerDown={e => controller.handleCornerPointerDown(item, corner, e.currentTarget.parentElement, e)}
                  onDoubleClick={e => e.stopPropagation()}
                />
              ))}
            </div>
          );
        })}
        {editing && (
          <div
            className="sb-free-text-editor-wrap"
            style={{ left: editing.x, top: editing.y, fontSize: editing.fontSize, color: editing.color }}
            onPointerDown={e => e.stopPropagation()}
          >
            <span className="sb-free-text-sizer" aria-hidden="true">
              {(editing.draft || ' ') + '\n'}
            </span>
            <textarea
              key={editing.id}
              ref={textareaRef}
              className="sb-free-text-editor"
              data-free-text-editor="true"
              aria-labelledby={editorLabelId}
              rows={1}
              wrap="off"
              spellCheck={false}
              maxLength={MAX_FREE_TEXT_LENGTH}
              value={editing.draft}
              onChange={e => controller.setDraft(e.currentTarget.value)}
              onCompositionStart={controller.handleCompositionStart}
              onCompositionEnd={controller.handleCompositionEnd}
              onKeyDown={controller.handleEditorKeyDown}
              onBlur={controller.handleEditorBlur}
              onPointerDown={e => e.stopPropagation()}
            />
          </div>
        )}
      </div>
    );
  },
);
