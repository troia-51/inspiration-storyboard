import React, { useCallback, useId, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { roundCoordinate } from '../core/canvasCoordinates';
import type { FreeTextInteraction } from '../core/freeText';
import { DEFAULT_FREE_TEXT_COLOR, MAX_FREE_TEXT_LENGTH, type CanvasTextItem } from '../core/types';
import {
  useFreeTextController, type FreeTextControllerHandle, type FreeTextControllerOptions,
} from './useFreeTextController';

export type CanvasTextLayerProps = FreeTextControllerOptions & {
  batchOffset?: { ids: ReadonlySet<string>; dx: number; dy: number } | null;
  lassoSelectedIds?: ReadonlySet<string>;
};

const corners = ['nw', 'ne', 'sw', 'se'] as const;

type Controller = ReturnType<typeof useFreeTextController>;
type FreeTextItemProps = {
  item: CanvasTextItem;
  active: Exclude<FreeTextInteraction, { mode: 'idle' | 'editing' }> | null;
  showHandles: boolean;
  lassoSelected: boolean;
  inBatch: boolean;
  offsetX: number;
  offsetY: number;
  onPointerDown: Controller['handleItemPointerDown'];
  onDoubleClick: Controller['handleItemDoubleClick'];
  onCornerPointerDown: Controller['handleCornerPointerDown'];
};

const FreeTextItemView = React.memo(function FreeTextItemView({
  item, active, showHandles, lassoSelected, inBatch, offsetX, offsetY,
  onPointerDown, onDoubleClick, onCornerPointerDown,
}: FreeTextItemProps) {
  const isDragging = active?.mode === 'dragging' && active.moved;
  const isResizing = active?.mode === 'resizing';
  const { x, y, fontSize } = isResizing ? active.preview : item;
  const [left, top] = inBatch
    ? [roundCoordinate(x + offsetX), roundCoordinate(y + offsetY)]
    : active?.mode === 'dragging' ? active.previewPos : [x, y];
  const itemClass = [
    'sb-free-text-item',
    active ? 'is-selected' : '',
    lassoSelected ? 'is-lasso-selected' : '',
    isDragging ? 'is-dragging' : '',
    isResizing ? 'is-resizing' : '',
  ].filter(Boolean).join(' ');
  return (
    <div
      className={itemClass}
      data-free-text-id={item.id}
      data-font-size={fontSize}
      data-selected={active ? 'true' : undefined}
      data-lasso-selected={lassoSelected ? 'true' : undefined}
      style={{ left, top, fontSize, color: item.color ?? DEFAULT_FREE_TEXT_COLOR }}
      onPointerDown={e => onPointerDown(item, e)}
      onDoubleClick={e => onDoubleClick(item, e)}
    >
      <div className="sb-free-text-content">{item.text}</div>
      {showHandles && corners.map(corner => (
        <div
          key={corner}
          className={`sb-free-text-handle corner-${corner}`}
          data-resize-corner={corner}
          onPointerDown={e => onCornerPointerDown(item, corner, e.currentTarget.parentElement, e)}
          onDoubleClick={e => e.stopPropagation()}
        />
      ))}
    </div>
  );
});

export const CanvasTextLayer = React.forwardRef<FreeTextControllerHandle, CanvasTextLayerProps>(
  function CanvasTextLayer(props, ref) {
    const { texts, effectiveTool, editable, batchOffset, lassoSelectedIds } = props;
    const editorLabelId = useId();
    const controller = useFreeTextController(props);
    const { interaction, textareaRef, handle } = controller;
    const controllerRef = useRef(controller);
    useLayoutEffect(() => { controllerRef.current = controller; });
    const onPointerDown = useCallback<Controller['handleItemPointerDown']>(
      (item, e) => controllerRef.current.handleItemPointerDown(item, e), []);
    const onDoubleClick = useCallback<Controller['handleItemDoubleClick']>(
      (item, e) => controllerRef.current.handleItemDoubleClick(item, e), []);
    const onCornerPointerDown = useCallback<Controller['handleCornerPointerDown']>(
      (item, corner, el, e) => controllerRef.current.handleCornerPointerDown(item, corner, el, e), []);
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
          const active = interaction.mode !== 'idle' && interaction.mode !== 'editing' && interaction.id === item.id
            ? interaction : null;
          const batch = batchOffset?.ids.has(item.id) ? batchOffset : null;
          return (
            <FreeTextItemView
              key={item.id}
              item={item}
              active={active}
              showHandles={!!active && editable && effectiveTool === 'select'}
              lassoSelected={lassoSelectedIds?.has(item.id) ?? false}
              inBatch={batch !== null}
              offsetX={batch?.dx ?? 0}
              offsetY={batch?.dy ?? 0}
              onPointerDown={onPointerDown}
              onDoubleClick={onDoubleClick}
              onCornerPointerDown={onCornerPointerDown}
            />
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
