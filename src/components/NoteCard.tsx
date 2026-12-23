import React, { useRef } from 'react';
import type { AIBreakdown, AINoteCard, JudgmentNoteCard, Verdict } from '../core/types';
import { CardActionShell } from './CardActionShell';

export function breakdownRows(breakdown: AIBreakdown): Array<{ label: string; value: string }> {
  switch (breakdown.sourceKind) {
    case 'x': {
      const rows = [
        { label: 'Core Problem', value: breakdown.problem },
        { label: 'Key Trade-off', value: breakdown.tradeoff },
        { label: 'Agent Pattern', value: breakdown.agentPattern },
        { label: 'Boundary', value: breakdown.boundary },
      ];
      if (breakdown.openQuestion) rows.push({ label: 'Open Question', value: breakdown.openQuestion });
      return rows;
    }
    case 'pinterest':
      return [
        { label: 'Layout', value: breakdown.layout },
        { label: 'Palette', value: breakdown.palette },
        { label: 'Typography', value: breakdown.typography },
        { label: 'Why It Works', value: breakdown.whyItWorks },
      ];
    case 'github':
      return [
        { label: 'Purpose', value: breakdown.purpose },
        { label: 'Replaces', value: breakdown.replaces },
        { label: 'When to Use', value: breakdown.whenToUse },
        { label: 'Friction', value: breakdown.friction },
      ];
    case 'other':
      return [
        { label: 'Key Takeaway', value: breakdown.keyTakeaway },
        { label: 'Trade-off', value: breakdown.tradeoff },
        { label: 'When to Use', value: breakdown.whenToUse },
      ];
  }
}

export function commentaryParagraphs(commentary?: string) {
  return commentary?.split(/\r?\n[ \t]*\r?\n/).map(p => p.trim()).filter(Boolean) ?? [];
}

interface NoteActionProps {
  selected?: boolean;
  connectingFrom?: boolean;
  onPointerDown?: (e: React.PointerEvent, onTap?: () => void) => void;
  onClick?: (e: React.MouseEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onOpen?: () => void;
  onSetVerdict?: (verdict: Verdict) => void;
  onDelete?: () => void;
}

interface AINoteProps extends NoteActionProps {
  note: AINoteCard;
  editable?: boolean;
}

export const AINoteView = React.memo(function AINoteView({
  note,
  editable = false,
  selected = false,
  connectingFrom = false,
  onPointerDown,
  onClick,
  onContextMenu,
  onOpen,
  onSetVerdict,
  onDelete,
}: AINoteProps) {
  const paragraphs = commentaryParagraphs(note.commentary);
  const hasCommentary = paragraphs.length > 0;
  const rows = hasCommentary ? [] : breakdownRows(note.breakdown);

  return (
    <CardActionShell
      as="aside"
      nodeId={note.id}
      cardKind="ai-note"
      cardWidth={note.width}
      verdict={note.verdict ?? 'none'}
      className={`sb-ai-note ${selected ? 'is-selected' : ''} ${connectingFrom ? 'is-connect-source' : ''}`}
      unitClassName="sb-note-unit"
      peelAttr="note"
      plungerScope="note"
      peelClassName="sb-ai-del"
      peelAriaLabel="Delete collaborator note"
      peelTitle="Drag left to peel away collaborator note (⌘Z to undo)"
      onPeel={editable ? onDelete : undefined}
      onSetVerdict={editable ? onSetVerdict : undefined}
      onContextMenu={editable ? onContextMenu : undefined}
      onPointerDown={e => onPointerDown?.(e, onOpen)}
      onClick={onClick ?? onOpen}
    >
      <span className="sb-ai-star" aria-hidden="true">✦</span>
      {hasCommentary ? (
        <div className="sb-ai-prose">
          {paragraphs.map((p, idx) => (
            <p key={idx}>{p}</p>
          ))}
        </div>
      ) : (
        <>
          {note.title && <div className="sb-ai-note-title">{note.title}</div>}
          <dl className="sb-ai-list">
            {rows.map(row => (
              <div key={row.label} className="sb-ai-row">
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </CardActionShell>
  );
});

interface JudgmentNoteProps extends NoteActionProps {
  note: JudgmentNoteCard;
  editable: boolean;
  onChangeText?: (text: string) => void;
}

export const JudgmentNoteView = React.memo(function JudgmentNoteView({
  note,
  editable,
  selected = false,
  connectingFrom = false,
  onPointerDown,
  onClick,
  onContextMenu,
  onOpen,
  onChangeText,
  onSetVerdict,
  onDelete,
}: JudgmentNoteProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef(false);

  return (
    <CardActionShell
      as="aside"
      nodeId={note.id}
      cardKind="judgment-note"
      cardWidth={note.width}
      verdict={note.verdict ?? 'none'}
      className={`sb-judgment-note ${selected ? 'is-selected' : ''} ${connectingFrom ? 'is-connect-source' : ''}`}
      unitClassName="sb-note-unit"
      peelAttr="note"
      plungerScope="note"
      peelClassName="sb-judgment-del"
      peelAriaLabel="Delete margin note"
      peelTitle="Drag left to peel away margin note (⌘Z to undo)"
      onPeel={editable ? onDelete : undefined}
      onSetVerdict={editable ? onSetVerdict : undefined}
      onContextMenu={editable ? onContextMenu : undefined}
      onPointerDown={e => onPointerDown?.(e, () =>
        onOpen ? onOpen() : textareaRef.current?.focus({ preventScroll: true }),
      )}
      onClick={onClick ?? onOpen}
    >
      {editable && onChangeText ? (
        <div className="sb-judgment-grow">
          {/* Give a trailing newline its own line without adding characters to the mirror. */}
          <div className="sb-judgment-mirror" aria-hidden="true">{note.text}<br /></div>
          <textarea
            ref={textareaRef}
            className="sb-judgment-input"
            aria-label="Edit margin note"
            readOnly={Boolean(onOpen)}
            tabIndex={onOpen ? -1 : undefined}
            value={note.text}
            rows={2}
            placeholder="Write your take, trade-off, or next test..."
            onPointerDown={onOpen ? undefined : e => e.stopPropagation()}
            onClick={onOpen ? undefined : e => e.stopPropagation()}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onBlur={() => {
              composingRef.current = false;
            }}
            onKeyDown={e => {
              if (e.key === 'Escape') {
                const isComposing =
                  composingRef.current || Boolean(e.nativeEvent?.isComposing) || e.keyCode === 229;
                e.stopPropagation();
                e.nativeEvent?.stopPropagation?.();
                if (isComposing) return;
                e.preventDefault?.();
                e.currentTarget.blur();
              }
            }}
            onChange={e => onChangeText(e.target.value)}
          />
        </div>
      ) : (
        <p className="sb-judgment-text">{note.text}</p>
      )}
    </CardActionShell>
  );
});
