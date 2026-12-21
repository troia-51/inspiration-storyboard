import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AIBreakdown, AINoteCard, JudgmentNoteCard, Verdict } from '../core/types';
import { breakdownRows } from './NoteCard';
import { isEventOwnedByShell } from './workspaceEvents';

export type CopiedJudgmentNote = { kind: 'judgment'; text: string; verdict?: Verdict; width?: number };
export type CopiedAINote = {
  kind: 'ai';
  title?: string;
  commentary?: string;
  breakdown: AIBreakdown;
  verdict?: Verdict;
  width?: number;
};
export type CopiedNote = CopiedJudgmentNote | CopiedAINote;

function copyNote(note: AINoteCard | JudgmentNoteCard): CopiedNote {
  const { verdict, width } = note;
  if ('text' in note) return { kind: 'judgment', text: note.text, verdict, width };
  return {
    kind: 'ai', title: note.title, commentary: note.commentary,
    breakdown: structuredClone(note.breakdown), verdict, width,
  };
}

function copiedNotePlainText(note: CopiedNote): string {
  if (note.kind === 'judgment') return note.text;
  const commentary = note.commentary?.trim();
  if (commentary) return commentary;
  const rows = breakdownRows(note.breakdown)
    .filter(row => row.value.trim())
    .map(row => `${row.label}: ${row.value}`);
  return [note.title, ...rows].filter(Boolean).join('\n');
}

interface NoteContextMenuProps {
  note: AINoteCard | JudgmentNoteCard;
  x: number;
  y: number;
  copiedNote: CopiedNote | null;
  onCopy: (note: CopiedNote) => void;
  onPaste: (x: number, y: number, payload: CopiedNote) => void;
  canPasteAI: boolean;
  onDelete: (id: string) => void;
  onClose: () => void;
}

export function NoteContextMenu({
  note, x, y, copiedNote, onCopy, onPaste, canPasteAI, onDelete, onClose,
}: NoteContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const closedRef = useRef(false);
  const pastingRef = useRef(false);
  const [pasting, setPasting] = useState(false);
  const [position, setPosition] = useState({ left: x, top: y });
  const canPasteCopy = copiedNote && (copiedNote.kind === 'judgment' || canPasteAI);
  const canPasteText = ('text' in note || canPasteAI) && typeof navigator.clipboard?.readText === 'function';

  const restoreFocus = useCallback(() => {
    const shell = menuRef.current?.closest<HTMLElement>('.sb-app-shell');
    if (!shell) return;
    const card = shell.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(note.id)}"]`);
    (card ?? shell).focus({ preventScroll: true });
  }, [note.id]);

  // Measure the rendered menu so host fonts and narrow Obsidian leaves use the same bounds.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const stage = menu?.parentElement;
    if (!menu || !stage) return;
    const fit = () => {
      const bounds = stage.getBoundingClientRect();
      const size = menu.getBoundingClientRect();
      const left = Math.max(0, Math.min(x, bounds.width - size.width));
      const top = Math.max(0, Math.min(y, bounds.height - size.height));
      setPosition(prev => prev.left === left && prev.top === top ? prev : { left, top });
    };
    fit();
    menu.querySelector('button')?.focus({ preventScroll: true });
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(fit);
    observer.observe(stage);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [x, y]);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    // StrictMode replays setup after cleanup on mount.
    closedRef.current = false;
    const host = menu.ownerDocument.defaultView ?? window;
    const shell = menu.closest<HTMLElement>('.sb-app-shell') ?? menu.parentElement;
    const outside = (event: PointerEvent) => {
      if (event.composedPath().includes(menu)) return;
      closedRef.current = true;
      onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      if (!isEventOwnedByShell(shell, event)) return;
      closedRef.current = true;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      restoreFocus();
      onClose();
    };
    host.addEventListener('pointerdown', outside, true);
    host.addEventListener('keydown', escape, true);
    return () => {
      closedRef.current = true;
      host.removeEventListener('pointerdown', outside, true);
      host.removeEventListener('keydown', escape, true);
    };
  }, [onClose, restoreFocus]);

  async function copy() {
    closedRef.current = true;
    const payload = copyNote(note);
    onCopy(payload);
    restoreFocus();
    onClose();
    try {
      await navigator.clipboard?.writeText?.(copiedNotePlainText(payload));
    } catch {
      // The in-memory copy is still available in this canvas.
    }
  }

  async function paste() {
    if (closedRef.current || pastingRef.current) return;
    pastingRef.current = true;
    // Disabling a focused button would send the next key to the document body.
    menuRef.current?.focus({ preventScroll: true });
    setPasting(true);
    let text: string | undefined;
    try {
      text = await navigator.clipboard?.readText?.();
    } catch {
      // A denied read can use the copy buffer. A successful empty read cannot.
    }
    if (closedRef.current || !menuRef.current) return;
    closedRef.current = true;
    let payload: CopiedNote | undefined;
    if (text === undefined || (copiedNote && text === copiedNotePlainText(copiedNote))) {
      if (canPasteCopy) payload = structuredClone(copiedNote);
    } else if (text.trim()) {
      if ('text' in note) payload = { kind: 'judgment', text };
      else if (canPasteAI) {
        payload = {
          kind: 'ai', commentary: text,
          breakdown: { sourceKind: 'other', keyTakeaway: '', tradeoff: '', whenToUse: '' },
        };
      }
    }
    if (payload) onPaste(note.x + 28, note.y + 28, payload);
    restoreFocus();
    onClose();
  }

  function deleteNote() {
    closedRef.current = true;
    onDelete(note.id);
    onClose();
  }

  return (
    <div
      ref={menuRef}
      className="sb-hose-ctx-menu sb-note-ctx-menu"
      role="menu"
      tabIndex={-1}
      aria-label={'text' in note ? 'Margin note actions' : 'Collaborator note actions'}
      data-note-ctx-menu={note.id}
      style={position}
      onPointerDown={event => event.stopPropagation()}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}
    >
      <button type="button" className="sb-hose-ctx-btn" role="menuitem" data-note-ctx-action="copy" onClick={copy}>
        Copy
      </button>
      <button
        type="button" className="sb-hose-ctx-btn" role="menuitem" data-note-ctx-action="paste"
        disabled={pasting || (!canPasteCopy && !canPasteText)}
        onClick={paste}
      >
        Paste
      </button>
      <div className="sb-hose-ctx-sep" role="separator" />
      <button
        type="button" className="sb-hose-ctx-btn is-danger" role="menuitem" data-note-ctx-action="delete"
        onClick={deleteNote}
      >
        Delete
      </button>
    </div>
  );
}
