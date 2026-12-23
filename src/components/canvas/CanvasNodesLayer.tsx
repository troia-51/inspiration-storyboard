import React from 'react';
import type { CardNode } from '../../core/canvasSketchHelpers';
import type { EdgeNodeBox } from '../../core/edgeRouting';
import { isNodePinned } from '../../core/reparenting';
import type { BoardDocument, CanvasItem, Verdict } from '../../core/types';
import type { NoteTarget, ToolMode } from '../../core/workspaceOverlay';
import { AINoteView, JudgmentNoteView } from '../NoteCard';
import { SourceCard } from '../SourceCard';

export interface CanvasNodesLayerProps {
  board: BoardDocument;
  nodeBoxes: Readonly<Record<string, EdgeNodeBox>>;
  openingBottom: number;
  editable: boolean;
  canQuickEdit: boolean;
  overlayOpen: boolean;
  effectiveTool: ToolMode;
  selectedItemId: string | null;
  connectFrom: string | null;
  draggingNodeId: string | null;
  dropTargetId: string | null;
  pinnedHintNodeId: string | null;
  selectedNodeIds: ReadonlySet<string>;
  hasNoteContextMenu: boolean;
  isNodeDragging: () => boolean;
  didDragNodeMove: () => boolean;
  consumeSuppressedClick: () => boolean;
  onStartNodeDrag: (node: CardNode, e: React.PointerEvent, onTap?: () => void) => void;
  onOpenNoteContextMenu: (noteKind: NoteTarget['noteKind'], noteId: string, e: React.MouseEvent) => void;
  onSelectItem: (item: CanvasItem | null) => void;
  onOpenNote?: (noteKind: NoteTarget['noteKind'], noteId: string) => void;
  onCycleVerdict?: (nodeId: string, next: Verdict) => void;
  onDeleteNode: (nodeId: string) => void;
  onDemoteItem?: (itemId: string) => void;
  onUpdateJudgmentNote: (noteId: string, text: string) => void;
  onOpenVaultFile?: (vaultPath: string) => void;
  vaultFileExists?: (vaultPath: string) => boolean;
}

export const CanvasNodesLayer: React.FC<CanvasNodesLayerProps> = ({
  board,
  nodeBoxes,
  openingBottom,
  editable,
  canQuickEdit,
  overlayOpen,
  effectiveTool,
  selectedItemId,
  connectFrom,
  draggingNodeId,
  dropTargetId,
  pinnedHintNodeId,
  selectedNodeIds,
  hasNoteContextMenu,
  isNodeDragging,
  didDragNodeMove,
  consumeSuppressedClick,
  onStartNodeDrag,
  onOpenNoteContextMenu,
  onSelectItem,
  onOpenNote,
  onCycleVerdict,
  onDeleteNode,
  onDemoteItem,
  onUpdateJudgmentNote,
  onOpenVaultFile,
  vaultFileExists,
}) => {
  const nodeWrapperProps = (node: CardNode, layer: 'source' | 'ai' | 'pink') => {
    const { id, width } = node;
    const { x, y } = nodeBoxes[id];
    const selected = selectedNodeIds.has(id);
    return {
      className: [
        'sb-node-pos', `layer-${layer}`, draggingNodeId === id && 'is-dragging',
        dropTargetId === id && 'is-drop-target', selected && 'is-lasso-selected',
      ].filter(Boolean).join(' '),
      'data-node-wrapper': id,
      'data-pinned': isNodePinned(node) ? 'true' : undefined,
      'data-lasso-selected': selected ? 'true' : undefined,
      style: { left: x, top: y, width },
    };
  };

  const renderPinnedHint = (node: CardNode) => pinnedHintNodeId === node.id && isNodePinned(node) && (
    <span className="sb-pinned-hint" role="status" aria-live="polite" data-pinned-hint={node.id}>
      Pinned — hold Option/Alt to move
    </span>
  );

  const noteInteractions = (noteKind: NoteTarget['noteKind'], note: CardNode) => {
    const onOpen = onOpenNote && effectiveTool === 'select' && !draggingNodeId && !overlayOpen
      ? () => { if (!isNodeDragging()) onOpenNote(noteKind, note.id); }
      : undefined;
    return {
      editable,
      connectingFrom: connectFrom === note.id,
      onPointerDown: (e: React.PointerEvent, onTap?: () => void) => onStartNodeDrag(note, e, onTap),
      onContextMenu: canQuickEdit && !overlayOpen
        ? (e: React.MouseEvent) => onOpenNoteContextMenu(noteKind, note.id, e)
        : undefined,
      onSetVerdict: canQuickEdit && onCycleVerdict ? (next: Verdict) => onCycleVerdict(note.id, next) : undefined,
      onDelete: canQuickEdit ? () => onDeleteNode(note.id) : undefined,
      onOpen,
      onClick: onOpen ? (e: React.MouseEvent) => {
        e.stopPropagation();
        const suppressed = consumeSuppressedClick();
        if (e.ctrlKey || hasNoteContextMenu || suppressed) return;
        onOpen();
      } : undefined,
    };
  };

  return (
    <>
      {board.items.map(item => item.y > openingBottom ? null : (
        <div
          key={`${board.id}:${item.id}`}
          {...nodeWrapperProps(item, 'source')}
        >
          {dropTargetId === item.id && (
            <span className="sb-drop-badge" aria-hidden="true">Drop to connect as child ↓</span>
          )}
          <SourceCard
            item={item}
            showCaption
            selected={selectedItemId === item.id}
            connectingFrom={connectFrom === item.id}
            onSetVerdict={canQuickEdit && onCycleVerdict ? next => onCycleVerdict(item.id, next) : undefined}
            onDelete={canQuickEdit ? () => onDeleteNode(item.id) : undefined}
            onPeelToInbox={
              canQuickEdit && !item.vaultLink
                ? () => (onDemoteItem ? onDemoteItem(item.id) : onDeleteNode(item.id))
                : undefined
            }
            onOpenVaultFile={onOpenVaultFile}
            vaultFileMissing={Boolean(item.vaultLink && vaultFileExists && !vaultFileExists(item.vaultLink.path))}
            onPointerDown={e => onStartNodeDrag(item, e)}
            onClick={e => {
              e.stopPropagation();
              if (consumeSuppressedClick()) return;
              if (effectiveTool !== 'select' || didDragNodeMove()) return;
              onSelectItem(item);
            }}
          />
          {renderPinnedHint(item)}
        </div>
      ))}

      {board.aiNotes.map(note => note.y > openingBottom ? null : (
        <div
          key={`${board.id}:${note.id}`}
          {...nodeWrapperProps(note, 'ai')}
        >
          {dropTargetId === note.id && (
            <span className="sb-drop-badge" aria-hidden="true">Drop to connect as child ↓</span>
          )}
          <AINoteView note={note} {...noteInteractions('ai', note)} />
          {renderPinnedHint(note)}
        </div>
      ))}

      {board.judgmentNotes.map(note => note.y > openingBottom ? null : (
        <div
          key={`${board.id}:${note.id}`}
          {...nodeWrapperProps(note, 'pink')}
        >
          {dropTargetId === note.id && (
            <span className="sb-drop-badge" aria-hidden="true">Drop to connect as child ↓</span>
          )}
          <JudgmentNoteView
            note={note}
            {...noteInteractions('judgment', note)}
            onChangeText={text => onUpdateJudgmentNote(note.id, text)}
          />
          {renderPinnedHint(note)}
        </div>
      ))}
    </>
  );
};
