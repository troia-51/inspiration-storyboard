import React, { useEffect, useRef } from 'react';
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

function NoteOpenButton({ id, onOpen }: { id: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      className="sb-mini-open sb-note-open"
      data-note-open={id}
      aria-label="Open and zoom note"
      title="Open and zoom note"
      onPointerDown={e => e.stopPropagation()}
      onClick={e => {
        e.stopPropagation();
        onOpen();
      }}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M9 2.5h4.5V7m0-4.5L9 7M7 13.5H2.5V9m0 4.5L7 9" />
      </svg>
    </button>
  );
}

interface AINoteProps {
  note: AINoteCard;
  selected?: boolean;
  connectingFrom?: boolean;
  onPointerDown?: (e: React.PointerEvent) => void;
  onClick?: (e: React.MouseEvent) => void;
  onOpen?: () => void;
  onDelete?: () => void;
}

export const AINoteView: React.FC<AINoteProps> = ({
  note,
  selected = false,
  connectingFrom = false,
  onPointerDown,
  onClick,
  onOpen,
  onDelete,
}) => {
  const paragraphs = commentaryParagraphs(note.commentary);
  const hasCommentary = paragraphs.length > 0;
  const rows = hasCommentary ? [] : breakdownRows(note.breakdown);

  return (
    <aside
      className={`sb-ai-note ${selected ? 'is-selected' : ''} ${connectingFrom ? 'is-connect-source' : ''}`}
      data-node-id={note.id}
      data-card-kind="ai-note"
      onPointerDown={onPointerDown}
      onClick={onClick}
    >
      <div className="sb-ai-corner-tools">
        <span className="sb-ai-star" aria-hidden="true">✦</span>
        {onOpen && <NoteOpenButton id={note.id} onOpen={onOpen} />}
        {onDelete && (
          <button
            type="button"
            className="sb-mini-x sb-ai-del"
            aria-label="Delete collaborator note"
            title="Delete collaborator note"
            onPointerDown={e => e.stopPropagation()}
            onClick={e => {
              e.stopPropagation();
              onDelete();
            }}
          >
            ×
          </button>
        )}
      </div>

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
    </aside>
  );
};

interface JudgmentNoteProps {
  note: JudgmentNoteCard;
  editable: boolean;
  measureOnLayout?: boolean;
  selected?: boolean;
  connectingFrom?: boolean;
  onPointerDown?: (e: React.PointerEvent, onTap?: () => void) => void;
  onClick?: (e: React.MouseEvent) => void;
  onOpen?: () => void;
  onChangeText?: (text: string) => void;
  onSetVerdict?: (verdict: Verdict) => void;
  onDelete?: () => void;
}

export const JudgmentNoteView: React.FC<JudgmentNoteProps> = ({
  note,
  editable,
  measureOnLayout = false,
  selected = false,
  connectingFrom = false,
  onPointerDown,
  onClick,
  onOpen,
  onChangeText,
  onSetVerdict,
  onDelete,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef(false);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    let cancelled = false;
    let frame: number | undefined;
    const syncHeight = () => {
      el.style.height = `${Math.max(48, el.scrollHeight + 4)}px`;
    };
    const schedule = () => {
      if (cancelled) return;
      frame = requestAnimationFrame(() => {
        if (!el.style.height) return syncHeight();
        // Let layout shrink the textarea before reading its natural content height.
        el.style.height = '';
        frame = requestAnimationFrame(syncHeight);
      });
    };
    const whenReady = () => {
      const fonts = el.ownerDocument?.fonts;
      if (fonts?.status === 'loading') void fonts.ready.then(schedule);
      else schedule();
    };
    const observer = measureOnLayout && !el.style.height && typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((_, obs) => {
          obs.disconnect();
          whenReady();
        })
      : null;
    if (observer) observer.observe(el);
    else whenReady();
    return () => {
      cancelled = true;
      observer?.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [note.text, note.width, editable, measureOnLayout]);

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
      cornerControls={onOpen && <NoteOpenButton id={note.id} onOpen={onOpen} />}
      onPointerDown={e => onPointerDown?.(e, () =>
        onOpen ? onOpen() : textareaRef.current?.focus({ preventScroll: true }),
      )}
      onClick={onClick}
    >
      {editable && onChangeText ? (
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
      ) : (
        <p className="sb-judgment-text">{note.text}</p>
      )}
    </CardActionShell>
  );
};
