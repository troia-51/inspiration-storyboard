import type { BoardDocument } from './types.ts';

export type ToolMode = 'select' | 'pan' | 'lasso' | 'pen' | 'ellipse' | 'rect' | 'arrow' | 'erase' | 'text' | 'connect' | 'connect-dashed';

export interface EvidenceTarget {
  boardId: string;
  itemId: string;
}

export type NoteTarget = { boardId: string; noteKind: 'ai' | 'judgment'; noteId: string };

export type OverlaySurface =
  | { kind: 'none' }
  | { kind: 'evidence'; target: EvidenceTarget }
  | { kind: 'note'; target: NoteTarget }
  | { kind: 'inbox' }
  | { kind: 'new-board' };

export type BackdropVariant = 'none' | 'frosted-paper' | 'soft-scrim' | 'transparent';

export interface WorkspaceInteractionState {
  overlay: OverlaySurface;
  tool: ToolMode;
  connectFromId: string | null;
}

export type WorkspaceInteractionAction =
  | { type: 'OPEN_EVIDENCE'; boardId: string; itemId: string }
  | ({ type: 'OPEN_NOTE' } & NoteTarget)
  | { type: 'JUMP_TO_CARD'; boardId: string; itemId: string }
  | { type: 'OPEN_INBOX'; editable?: boolean }
  | { type: 'TOGGLE_INBOX'; editable?: boolean }
  | { type: 'TOGGLE_NEW_BOARD'; editable?: boolean }
  | { type: 'CLOSE_OVERLAY' }
  | { type: 'BACKDROP_CLICK' }
  | { type: 'ESCAPE'; isEditingText?: boolean }
  | { type: 'SWITCH_BOARD'; boardId: string; keepDrawer?: boolean }
  | { type: 'DELETE_NODE'; boardId: string; nodeId: string }
  | { type: 'SET_TOOL'; tool: ToolMode; editable?: boolean }
  | { type: 'TOGGLE_TOOL'; tool: Exclude<ToolMode, 'select'>; editable?: boolean }
  | { type: 'SET_CONNECT_FROM'; nodeId: string | null }
  | { type: 'COMPLETE_CONNECTION' }
  | { type: 'PROMOTE_INBOX_ITEM'; focusOnCanvas?: boolean };

export const INITIAL_INTERACTION_STATE: WorkspaceInteractionState = {
  overlay: { kind: 'none' },
  tool: 'select',
  connectFromId: null,
};

export function getEvidenceTarget(state: WorkspaceInteractionState): EvidenceTarget | null {
  return state.overlay.kind === 'evidence' ? state.overlay.target : null;
}

export function getNoteTarget(state: WorkspaceInteractionState): NoteTarget | null {
  return state.overlay.kind === 'note' ? state.overlay.target : null;
}

export function hasActiveOverlay(state: WorkspaceInteractionState): boolean {
  return state.overlay.kind !== 'none';
}

export function getBackdropVariant(overlay: OverlaySurface): BackdropVariant {
  switch (overlay.kind) {
    case 'none': return 'none';
    case 'note':
    case 'evidence': return 'frosted-paper';
    case 'inbox': return 'soft-scrim';
    case 'new-board': return 'transparent';
  }
}

export function isEditOnlyTool(tool: ToolMode): boolean {
  return tool !== 'select' && tool !== 'pan';
}

export function isConnectTool(tool: ToolMode): tool is 'connect' | 'connect-dashed' {
  return tool === 'connect' || tool === 'connect-dashed';
}

function showOverlay(state: WorkspaceInteractionState, overlay: OverlaySurface,
  toggle = false): WorkspaceInteractionState {
  return {
    overlay: toggle && state.overlay.kind === overlay.kind ? { kind: 'none' } : overlay,
    tool: isEditOnlyTool(state.tool) ? 'select' : state.tool,
    connectFromId: null,
  };
}

function closeOverlay(state: WorkspaceInteractionState): WorkspaceInteractionState {
  return hasActiveOverlay(state) ? { ...state, overlay: { kind: 'none' } } : state;
}

function clearConnection(state: WorkspaceInteractionState): WorkspaceInteractionState {
  return state.connectFromId === null ? state : { ...state, connectFromId: null };
}

export function workspaceInteractionReducer(state: WorkspaceInteractionState,
  action: WorkspaceInteractionAction): WorkspaceInteractionState {
  const { overlay, tool, connectFromId } = state;
  switch (action.type) {
    case 'OPEN_NOTE': {
      const { boardId, noteKind, noteId } = action;
      return showOverlay(state, { kind: 'note', target: { boardId, noteKind, noteId } });
    }
    case 'OPEN_EVIDENCE':
    case 'JUMP_TO_CARD':
      return showOverlay(state, {
        kind: 'evidence', target: { boardId: action.boardId, itemId: action.itemId },
      });
    case 'OPEN_INBOX':
    case 'TOGGLE_INBOX':
      if (action.editable === false) return state;
      return showOverlay(state, { kind: 'inbox' }, action.type === 'TOGGLE_INBOX');
    case 'TOGGLE_NEW_BOARD':
      if (action.editable === false) return state;
      return showOverlay(state, { kind: 'new-board' }, true);
    case 'CLOSE_OVERLAY':
    case 'BACKDROP_CLICK':
      return closeOverlay(state);
    case 'ESCAPE':
      if (action.isEditingText && overlay.kind !== 'new-board') return state;
      if (hasActiveOverlay(state)) return closeOverlay(state);
      if (connectFromId !== null) return clearConnection(state);
      return tool === 'select' ? state : { ...state, tool: 'select' };
    case 'SWITCH_BOARD': {
      const keep = action.keepDrawer === true && overlay.kind === 'inbox';
      return clearConnection(keep ? state : closeOverlay(state));
    }
    case 'DELETE_NODE': {
      const target = getEvidenceTarget(state);
      const note = getNoteTarget(state);
      const removed = (target?.boardId === action.boardId && target.itemId === action.nodeId)
        || (note?.boardId === action.boardId && note.noteId === action.nodeId);
      const next = removed ? closeOverlay(state) : state;
      return connectFromId === action.nodeId ? clearConnection(next) : next;
    }
    case 'SET_TOOL':
    case 'TOGGLE_TOOL': {
      if (action.editable === false && isEditOnlyTool(action.tool)) return state;
      const next = action.type === 'TOGGLE_TOOL' && action.tool === tool ? 'select' : action.tool;
      return {
        overlay: { kind: 'none' },
        tool: next,
        connectFromId: isConnectTool(next) && next === tool ? connectFromId : null,
      };
    }
    case 'SET_CONNECT_FROM':
      if (action.nodeId !== null && (!isConnectTool(tool) || overlay.kind !== 'none')) return state;
      return connectFromId === action.nodeId ? state : { ...state, connectFromId: action.nodeId };
    case 'COMPLETE_CONNECTION':
      return { ...state, tool: 'select', connectFromId: null };
    case 'PROMOTE_INBOX_ITEM':
      if (action.focusOnCanvas === false || overlay.kind !== 'inbox') return state;
      return INITIAL_INTERACTION_STATE;
  }
}

export function reconcileInteractionState(state: WorkspaceInteractionState, boards: BoardDocument[],
  editable: boolean): WorkspaceInteractionState {
  const target = getEvidenceTarget(state);
  const missingItem = target && !boards.some(board =>
    board.id === target.boardId && board.items.some(item => item.id === target.itemId));
  const note = getNoteTarget(state);
  const missingNote = note && !boards.some(board => board.id === note.boardId &&
    (note.noteKind === 'ai' ? board.aiNotes : board.judgmentNotes).some(n => n.id === note.noteId));
  const { kind } = state.overlay;
  const restricted = !editable && (kind === 'inbox' || kind === 'new-board');
  const next = missingItem || missingNote || restricted ? closeOverlay(state) : state;
  if (editable) return next;
  return isEditOnlyTool(next.tool) ? { ...next, tool: 'select', connectFromId: null } : clearConnection(next);
}

export interface KeyEventLike {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

export type CanvasShortcutCommand =
  | { kind: 'action'; action: WorkspaceInteractionAction }
  | { kind: 'add-pink-note' }
  | { kind: 'undo-stroke' }
  | { kind: 'redo-board' }
  | { kind: 'focus-frame'; direction: 1 | -1 }
  | { kind: 'fit-board' }
  | { kind: 'zoom'; delta: number };

export function resolveCanvasShortcut(ev: KeyEventLike, ctx: {
  editable: boolean;
  isEditingText: boolean;
  overlayKind: OverlaySurface['kind'];
}): CanvasShortcutCommand | null {
  const { editable, isEditingText, overlayKind } = ctx;
  if (ev.isComposing || ev.keyCode === 229) return null;
  if (ev.key === 'Escape') return { kind: 'action', action: { type: 'ESCAPE', isEditingText } };
  if (isEditingText) return null;

  const key = ev.key.toLowerCase();
  const onCanvas = overlayKind === 'none';
  if (ev.metaKey || ev.ctrlKey) {
    if (key === '0') return { kind: 'fit-board' };
    if (key === 'z' && !ev.shiftKey && editable && onCanvas) return { kind: 'undo-stroke' };
    if (((key === 'z' && ev.shiftKey) || (key === 'y' && !ev.shiftKey && !ev.metaKey)) && editable && onCanvas) {
      return { kind: 'redo-board' };
    }
    return null;
  }
  if (ev.altKey) return null;

  switch (key) {
    case 'v': return { kind: 'action', action: { type: 'SET_TOOL', tool: 'select' } };
    case 'h': return { kind: 'action', action: { type: 'SET_TOOL', tool: 'pan' } };
    case 'f': return onCanvas ? { kind: 'focus-frame', direction: ev.shiftKey ? -1 : 1 } : null;
    case '+':
    case '=': return onCanvas ? { kind: 'zoom', delta: 0.1 } : null;
    case '-': return onCanvas ? { kind: 'zoom', delta: -0.1 } : null;
  }

  if (!editable) return null;
  if (!ev.shiftKey) {
    switch (key) {
      case 's': return { kind: 'action', action: { type: 'TOGGLE_TOOL', tool: 'lasso', editable } };
      case 'o': return { kind: 'action', action: { type: 'TOGGLE_TOOL', tool: 'ellipse', editable } };
      case 'r': return { kind: 'action', action: { type: 'TOGGLE_TOOL', tool: 'rect', editable } };
      case 'l': return { kind: 'action', action: { type: 'TOGGLE_TOOL', tool: 'arrow', editable } };
      case 'e': return { kind: 'action', action: { type: 'TOGGLE_TOOL', tool: 'erase', editable } };
      case 't': return { kind: 'action', action: { type: 'TOGGLE_TOOL', tool: 'text', editable } };
      case 'n': return { kind: 'add-pink-note' };
    }
  }
  switch (key) {
    case 'p': return { kind: 'action', action: { type: 'TOGGLE_TOOL', tool: 'pen', editable } };
    case 'a': return { kind: 'action', action: { type: 'TOGGLE_TOOL', tool: ev.shiftKey ? 'connect-dashed' : 'connect', editable } };
    case 'i': return { kind: 'action', action: { type: 'TOGGLE_INBOX', editable } };
    default: return null;
  }
}
