import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { buildTooltipProps, useTooltipHostMode } from '../api/TooltipHostContext';
import { DEFAULT_INSPECTOR_ZOOM } from '../core/noteInspector';
import type { AINoteCard, CanvasItem, JudgmentNoteCard, Verdict } from '../core/types';
import { InspectorClose, useInspectorKeys, ZoomControls } from './InspectorControls';
import { breakdownRows, commentaryParagraphs } from './NoteCard';
import { VerdictPlunger } from './VerdictPlunger';

interface NoteInspectorProps {
  note: AINoteCard | JudgmentNoteCard;
  editable: boolean;
  linkedSource: CanvasItem | null;
  onJumpToSource: (item: CanvasItem) => void;
  onClose: () => void;
  onLocateOnBoard?: () => void;
  onChangeText?: (value: string) => void;
  onSetVerdict?: (verdict: Verdict) => void;
  onUpdateAINoteCommentary?: (value: string) => void;
}

export function NoteInspector({
  note, editable, linkedSource, onJumpToSource, onClose, onLocateOnBoard,
  onChangeText, onSetVerdict, onUpdateAINoteCommentary,
}: NoteInspectorProps) {
  const tooltipMode = useTooltipHostMode();
  const dialog = useRef<HTMLElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const labelId = useId();
  const dockId = useId();
  const editorLabelId = useId();
  const [zoom, setZoom] = useState(DEFAULT_INSPECTOR_ZOOM);
  const [draft, setDraft] = useState<string | null>(null);
  const isJudgment = 'text' in note;
  const noteKind = isJudgment ? 'judgment' : 'ai';
  const verdict = note.verdict ?? 'none';
  const editingAI = editable && Boolean(onUpdateAINoteCommentary) && draft !== null;

  useEffect(() => {
    const target = input.current ?? dialog.current;
    if (target && target.ownerDocument.activeElement !== target) target.focus({ preventScroll: true });
  }, [editingAI, editable]);

  useInspectorKeys(dialog, setZoom, {
    composing,
    onEscape: () => {
      input.current?.blur();
      onClose();
    },
  });

  const editor = (value: string, label: string, onChange: (text: string) => void) => (
    <>
      <span id={editorLabelId} className="sb-sr-only">{label}</span>
      <textarea
        ref={input}
        className="sb-note-inspector-input"
        aria-labelledby={editorLabelId}
        placeholder={noteKind === 'judgment' ? 'Write your take, trade-off, or next test...' : 'Add commentary...'}
        value={value}
        onChange={e => onChange(e.target.value)}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onBlur={() => { composing.current = false; }}
      />
    </>
  );

  return (
    <aside
      ref={dialog}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelId}
      className="sb-note-inspector"
      data-note-inspector
      data-note-kind={noteKind}
      data-verdict={verdict}
      style={{ '--sb-inspector-zoom': zoom } as CSSProperties}
    >
      <span id={labelId} className="sb-sr-only">
        {noteKind === 'judgment' ? 'My note' : 'Collaborator read'}
      </span>
      {editable && onSetVerdict && (
        <VerdictPlunger
          itemId={note.id}
          verdict={verdict}
          onSetVerdict={onSetVerdict}
          scope="note"
          className="sb-modal-plunger"
          alwaysVisible
        />
      )}
      <header className="sb-note-inspector-head">
        <div className="sb-fan-tab-left">
          <span className="sb-note-badge">{noteKind === 'judgment' ? 'MY NOTE' : 'COLLABORATOR READ'}</span>
          {linkedSource && (
            <button
              type="button" className="sb-note-link"
              {...buildTooltipProps(tooltipMode, { ariaLabel: 'Open linked card', title: 'Open linked card' })}
              onClick={() => onJumpToSource(linkedSource)}
            >Linked card →</button>
          )}
        </div>
        <div className="sb-note-head-actions">
          <InspectorClose label="Close note inspector" onClose={onClose} />
        </div>
      </header>
      <div className="sb-note-inspector-body">
        {'text' in note ? (
          editable && onChangeText
            ? editor(note.text, 'Edit note text', onChangeText)
            : <p className="sb-note-inspector-prose">{note.text}</p>
        ) : (
          <>
            <div className="sb-note-ai-heading">
              {note.title && <h2>{note.title}</h2>}
              {editable && onUpdateAINoteCommentary && (
                draft === null ? (
                  <button
                    type="button" className="sb-fan-tab-btn"
                    {...buildTooltipProps(tooltipMode, { ariaLabel: 'Edit AI commentary', title: 'Edit AI commentary' })}
                    onClick={() => setDraft(note.commentary ?? '')}
                  >Edit</button>
                ) : (
                  <>
                    <button
                      type="button" className="sb-fan-tab-btn"
                      {...buildTooltipProps(tooltipMode, { ariaLabel: 'Cancel editing', title: 'Cancel editing' })}
                      onClick={() => setDraft(null)}
                    >Cancel</button>
                    <button
                      type="button" className="sb-fan-tab-btn is-front"
                      {...buildTooltipProps(tooltipMode, { ariaLabel: 'Save AI commentary', title: 'Save AI commentary' })}
                      onClick={() => {
                        onUpdateAINoteCommentary(draft);
                        setDraft(null);
                      }}
                    >Save</button>
                  </>
                )
              )}
            </div>
            {editingAI ? editor(draft, 'Edit AI commentary', setDraft) : (
              <>
                {commentaryParagraphs(note.commentary).map((p, i) => (
                  <p className="sb-note-inspector-prose" key={i}>{p}</p>
                ))}
                <dl className="sb-note-breakdown">
                  {breakdownRows(note.breakdown).filter(row => row.value.trim()).map(row => (
                    <div key={row.label}>
                      <dt>{row.label}</dt>
                      <dd>{row.value}</dd>
                    </div>
                  ))}
                </dl>
              </>
            )}
          </>
        )}
      </div>
      <div className="sb-note-inspector-dock" role="toolbar" aria-labelledby={dockId}>
        <span className="sb-sr-only" id={dockId}>Note controls</span>
        <ZoomControls zoom={zoom} setZoom={setZoom} />
        {onLocateOnBoard && (
          <button
            type="button" className="sb-note-locate"
            {...buildTooltipProps(tooltipMode, {
              ariaLabel: 'Locate on board', title: 'Locate on board', position: 'top',
            })}
            onClick={onLocateOnBoard}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="8" r="5" />
              <path d="M8 1v3m0 8v3M1 8h3m8 0h3" />
            </svg>
            Locate on board
          </button>
        )}
      </div>
    </aside>
  );
}
