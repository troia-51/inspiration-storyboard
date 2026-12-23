import React from 'react';
import type { CardNode } from '../../core/canvasSketchHelpers';
import type { EdgeNodeBox } from '../../core/edgeRouting';
import { isNodePinned } from '../../core/reparenting';
import type { AINoteCard, BoardDocument, CanvasItem, JudgmentNoteCard, Verdict } from '../../core/types';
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

interface NodeProps<T extends CardNode> extends Pick<CanvasNodesLayerProps,
  'onStartNodeDrag' | 'consumeSuppressedClick' | 'onCycleVerdict' | 'onDeleteNode' | 'canQuickEdit'
> {
  node: T;
  x: number;
  y: number;
  dragging: boolean;
  drop: boolean;
  lasso: boolean;
  hint: boolean;
  connecting: boolean;
}

interface SourceNodeProps extends NodeProps<CanvasItem>, Pick<CanvasNodesLayerProps,
  'onSelectItem' | 'onDemoteItem' | 'onOpenVaultFile' | 'effectiveTool' | 'didDragNodeMove'
> {
  selected: boolean;
  vaultFileMissing: boolean;
}

interface NoteNodeProps<T extends AINoteCard | JudgmentNoteCard> extends NodeProps<T>, Pick<CanvasNodesLayerProps,
  'editable' | 'onOpenNote' | 'isNodeDragging' | 'hasNoteContextMenu' | 'onOpenNoteContextMenu' | 'overlayOpen'
> {}

function renderNode(
  { node, x, y, dragging, drop, lasso, hint }: NodeProps<CardNode>,
  layer: 'source' | 'ai' | 'pink',
  card: React.ReactElement,
) {
  const pinned = isNodePinned(node);
  return (
    <div
      className={[
        'sb-node-pos', `layer-${layer}`, dragging && 'is-dragging',
        drop && 'is-drop-target', lasso && 'is-lasso-selected',
      ].filter(Boolean).join(' ')}
      data-node-wrapper={node.id}
      data-pinned={pinned ? 'true' : undefined}
      data-lasso-selected={lasso ? 'true' : undefined}
      style={{ left: x, top: y, width: node.width }}
    >
      {drop && (
        <span className="sb-drop-badge" aria-hidden="true">Drop to connect as child ↓</span>
      )}
      {card}
      {hint && pinned && (
        <span className="sb-pinned-hint" role="status" aria-live="polite" data-pinned-hint={node.id}>
          Pinned — hold Option/Alt to move
        </span>
      )}
    </div>
  );
}

function useCardActions({ node, canQuickEdit, onStartNodeDrag, onCycleVerdict, onDeleteNode }: NodeProps<CardNode>) {
  return React.useMemo(() => ({
    onPointerDown: (e: React.PointerEvent, onTap?: () => void) => onStartNodeDrag(node, e, onTap),
    onSetVerdict: canQuickEdit && onCycleVerdict ? (next: Verdict) => onCycleVerdict(node.id, next) : undefined,
    onDelete: canQuickEdit ? () => onDeleteNode(node.id) : undefined,
  }), [node, canQuickEdit, onStartNodeDrag, onCycleVerdict, onDeleteNode]);
}

export const MemoSourceNode = React.memo(function MemoSourceNode(props: SourceNodeProps) {
  const {
    node: item, selected, connecting, canQuickEdit, onDemoteItem, onDeleteNode, onOpenVaultFile,
    vaultFileMissing, consumeSuppressedClick, effectiveTool, didDragNodeMove, onSelectItem,
  } = props;
  const actions = useCardActions(props);
  const peel = React.useCallback(() => (onDemoteItem ?? onDeleteNode)(item.id), [onDemoteItem, onDeleteNode, item.id]);
  const onClick = React.useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (consumeSuppressedClick()) return;
    if (effectiveTool !== 'select' || didDragNodeMove()) return;
    onSelectItem(item);
  }, [consumeSuppressedClick, effectiveTool, didDragNodeMove, onSelectItem, item]);

  return renderNode(props, 'source', (
    <SourceCard
      item={item}
      showCaption
      selected={selected}
      connectingFrom={connecting}
      {...actions}
      onPeelToInbox={canQuickEdit && !item.vaultLink ? peel : undefined}
      onOpenVaultFile={onOpenVaultFile}
      vaultFileMissing={vaultFileMissing}
      onClick={onClick}
    />
  ));
});

function useNoteInteractions<T extends AINoteCard | JudgmentNoteCard>(
  noteKind: NoteTarget['noteKind'],
  props: NoteNodeProps<T>,
) {
  const {
    node, x, y, dragging, editable, connecting, canQuickEdit, overlayOpen, onOpenNote, isNodeDragging,
    onOpenNoteContextMenu, consumeSuppressedClick, hasNoteContextMenu,
  } = props;
  const actions = useCardActions(props);
  const open = React.useCallback(() => {
    if (!isNodeDragging()) onOpenNote?.(noteKind, node.id);
  }, [isNodeDragging, onOpenNote, noteKind, node.id]);
  const onClick = React.useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    const suppressed = consumeSuppressedClick();
    if (e.ctrlKey || hasNoteContextMenu || suppressed) return;
    open();
  }, [consumeSuppressedClick, hasNoteContextMenu, open]);
  const onContextMenu = React.useCallback((e: React.MouseEvent) => {
    onOpenNoteContextMenu(noteKind, node.id, e);
  }, [onOpenNoteContextMenu, noteKind, node.id]);

  return {
    ...actions,
    note: dragging && (x !== node.x || y !== node.y) ? { ...node, x, y } : node,
    editable,
    connectingFrom: connecting,
    onOpen: onOpenNote ? open : undefined,
    onClick: onOpenNote ? onClick : undefined,
    onContextMenu: canQuickEdit && !overlayOpen ? onContextMenu : undefined,
  };
}

export const MemoAINoteNode = React.memo(function MemoAINoteNode(props: NoteNodeProps<AINoteCard>) {
  const interactions = useNoteInteractions('ai', props);
  return renderNode(props, 'ai', <AINoteView {...interactions} />);
});

type JudgmentNodeProps = NoteNodeProps<JudgmentNoteCard> & Pick<CanvasNodesLayerProps, 'onUpdateJudgmentNote'>;

export const MemoJudgmentNoteNode = React.memo(function MemoJudgmentNoteNode(props: JudgmentNodeProps) {
  const { node, onUpdateJudgmentNote } = props;
  const interactions = useNoteInteractions('judgment', props);
  const changeText = React.useCallback((text: string) => onUpdateJudgmentNote(node.id, text), [onUpdateJudgmentNote, node.id]);
  return renderNode(props, 'pink', <JudgmentNoteView {...interactions} onChangeText={changeText} />);
});

export const CanvasNodesLayer = React.memo(function CanvasNodesLayer({
  board, nodeBoxes, openingBottom, editable, canQuickEdit, overlayOpen, effectiveTool, selectedItemId,
  connectFrom, draggingNodeId, dropTargetId, pinnedHintNodeId, selectedNodeIds, hasNoteContextMenu,
  isNodeDragging, didDragNodeMove, consumeSuppressedClick, onStartNodeDrag, onOpenNoteContextMenu,
  onSelectItem, onOpenNote, onCycleVerdict, onDeleteNode, onDemoteItem, onUpdateJudgmentNote,
  onOpenVaultFile, vaultFileExists,
}: CanvasNodesLayerProps) {
  function nodeProps<T extends CardNode>(node: T): NodeProps<T> {
    const { id } = node;
    const { x, y } = nodeBoxes[id];
    return {
      node, x, y, dragging: draggingNodeId === id, drop: dropTargetId === id,
      lasso: selectedNodeIds.has(id), hint: pinnedHintNodeId === id, connecting: connectFrom === id,
      canQuickEdit, onStartNodeDrag, consumeSuppressedClick, onCycleVerdict, onDeleteNode,
    };
  }

  const noteProps = {
    editable, overlayOpen, isNodeDragging, hasNoteContextMenu, onOpenNoteContextMenu,
    onOpenNote: effectiveTool === 'select' && !overlayOpen ? onOpenNote : undefined,
  };

  return (
    <>
      {board.items.map(item => item.y > openingBottom ? null : (
        <MemoSourceNode
          key={`${board.id}:${item.id}`}
          {...nodeProps(item)}
          selected={selectedItemId === item.id}
          effectiveTool={effectiveTool}
          didDragNodeMove={didDragNodeMove}
          onSelectItem={onSelectItem}
          onDemoteItem={onDemoteItem}
          onOpenVaultFile={onOpenVaultFile}
          vaultFileMissing={Boolean(item.vaultLink && vaultFileExists && !vaultFileExists(item.vaultLink.path))}
        />
      ))}

      {board.aiNotes.map(note => note.y > openingBottom ? null : (
        <MemoAINoteNode key={`${board.id}:${note.id}`} {...nodeProps(note)} {...noteProps} />
      ))}

      {board.judgmentNotes.map(note => note.y > openingBottom ? null : (
        <MemoJudgmentNoteNode
          key={`${board.id}:${note.id}`}
          {...nodeProps(note)}
          {...noteProps}
          onUpdateJudgmentNote={onUpdateJudgmentNote}
        />
      ))}
    </>
  );
});
