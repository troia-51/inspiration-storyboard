import React, { useEffect, useId, useMemo, useState } from 'react';
import { filterItemsForStream } from '../core/store';
import type { BoardDocument, CanvasItem, SiteConfig, SourceKind, Verdict } from '../core/types';
import { SourceCard } from './SourceCard';
import { AINoteView, JudgmentNoteView } from './NoteCard';

interface MobileStreamProps {
  site: SiteConfig;
  boards: BoardDocument[];
  linkedBoardId?: string | null;
  linkedBoardSeq?: number;
  onSelectItem: (board: BoardDocument, item: CanvasItem) => void;
  onOpenNote?: (board: BoardDocument, kind: 'ai' | 'judgment', id: string) => void;
}

export const MobileStream: React.FC<MobileStreamProps> = ({
  site,
  boards,
  linkedBoardId = null,
  linkedBoardSeq = 0,
  onSelectItem,
  onOpenNote,
}) => {
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(linkedBoardId);
  const [sourceKind, setSourceKind] = useState<SourceKind | 'all'>('all');
  const [verdict, setVerdict] = useState<Verdict | 'all'>('all');
  const [query, setQuery] = useState('');
  const boardFilterId = useId();

  useEffect(() => {
    setSelectedBoardId(linkedBoardId);
  }, [linkedBoardId, linkedBoardSeq]);

  const rows = useMemo(() => {
    const targetBoards = selectedBoardId === null ? boards : boards.filter(b => b.id === selectedBoardId);
    return filterItemsForStream(targetBoards, { sourceKind, verdict, query });
  }, [boards, selectedBoardId, sourceKind, verdict, query]);

  return (
    <div className="sb-mobile-root sb-mobile-stream" data-mobile-stream>
      <header className="sb-mobile-head">
        <div className="sb-mobile-kicker">VISUAL LIBRARY · STREAM VIEW</div>
        <h1 className="sb-mobile-title">{site.title}</h1>
        {site.bio && <p className="sb-mobile-bio">{site.bio}</p>}

        <input
          type="search"
          className="sb-mobile-search"
          aria-label="Search cards and notes"
          placeholder="Search posts, authors, collaborator reads, or margin notes..."
          value={query}
          onChange={e => setQuery(e.target.value)}
        />

        <span className="sb-sr-only" id={boardFilterId}>Filter by board</span>
        <div className="sb-mobile-chips" role="group" aria-labelledby={boardFilterId}>
          <button
            type="button"
            aria-label="Show all boards"
            aria-pressed={selectedBoardId === null}
            className={`sb-chip ${selectedBoardId === null ? 'is-active' : ''}`}
            onClick={() => setSelectedBoardId(null)}
          >
            All Boards
          </button>
          {boards.map(b => (
            <button
              key={b.id}
              type="button"
              aria-label={`Show cards from ${b.title}`}
              aria-pressed={selectedBoardId === b.id}
              className={`sb-chip ${selectedBoardId === b.id ? 'is-active' : ''}`}
              onClick={() => setSelectedBoardId(b.id)}
            >
              {b.title}
            </button>
          ))}
        </div>

        <div className="sb-mobile-chips">
          {(['all', 'x', 'pinterest', 'github', 'screenshot'] as const).map(k => (
            <button
              key={k}
              type="button"
              aria-label={k === 'all' ? 'Show all sources' : `Show ${k.toUpperCase()} cards`}
              aria-pressed={sourceKind === k}
              className={`sb-chip subtle ${sourceKind === k ? 'is-active' : ''}`}
              onClick={() => setSourceKind(k)}
            >
              {k === 'all' ? 'All Sources' : k.toUpperCase()}
            </button>
          ))}
          <button
            type="button"
            aria-label="Show kept cards only"
            aria-pressed={verdict === 'keep'}
            className={`sb-chip keep-chip ${verdict === 'keep' ? 'is-active' : ''}`}
            onClick={() => setVerdict(v => (v === 'keep' ? 'all' : 'keep'))}
          >
            Keep Only
          </button>
        </div>
      </header>

      <section className="sb-mobile-list">
        {rows.length === 0 ? (
          <div className="sb-empty-state">No matching cards found.</div>
        ) : (
          rows.map(({ board, item }) => {
            const linkedIds = new Set(
              board.connections
                .filter(c => c.fromId === item.id || c.toId === item.id)
                .map(c => (c.fromId === item.id ? c.toId : c.fromId)),
            );
            const ai = board.aiNotes.find(n => n.sourceItemId === item.id || linkedIds.has(n.id));
            const pink = board.judgmentNotes.find(n => n.sourceItemId === item.id || linkedIds.has(n.id));
            const openAI = ai && onOpenNote ? () => onOpenNote(board, 'ai', ai.id) : undefined;
            const openPink = pink && onOpenNote ? () => onOpenNote(board, 'judgment', pink.id) : undefined;
            return (
              <div key={`${board.id}-${item.id}`} className="sb-mobile-entry">
                <div className="sb-mobile-entry-board">{board.title}</div>
                <SourceCard item={item} compact onClick={() => onSelectItem(board, item)} />
                {ai && <AINoteView note={ai} onOpen={openAI} onClick={openAI} />}
                {pink && <JudgmentNoteView note={pink} editable={false} onOpen={openPink} onClick={openPink} />}
              </div>
            );
          })
        )}
      </section>
    </div>
  );
};
