import React from 'react';
import type { BoardDocument, CanvasItem, Verdict } from '../../core/types';
import { AINoteView } from '../NoteCard';
import { formatCompactCount, formatShortDate } from '../SourceCard';

export const SourcePaper = React.memo(function SourcePaper({ tornPath, verdict }: { tornPath: string; verdict: Verdict }) {
  return (
    <svg
      className="sb-riso-paper-svg"
      viewBox="0 0 780 590"
      preserveAspectRatio="none"
      aria-hidden="true"
      data-torn-edge-svg
    >
      {verdict === 'keep' && (
        <path
          d={tornPath}
          className="sb-riso-keep-halo"
        />
      )}
      <path
        d={tornPath}
        className={`sb-riso-paper-fill ${verdict === 'reject' ? 'is-reject' : ''}`}
      />
    </svg>
  );
});

export const SourceGallery = React.memo(function SourceGallery({ children }: { children: React.ReactElement[] }) {
  if (!children.length) return null;
  return <div className={`sb-tear-gallery count-${Math.min(children.length, 2)}`}>{children}</div>;
});

export const SourceProse = React.memo(function SourceProse({ item, rawBody, truncated = false, children }: {
  item: CanvasItem;
  rawBody: string;
  truncated?: boolean;
  children: React.ReactElement[];
}) {
  const screenshotCaption =
    item.screenshotData?.caption &&
    item.screenshotData.caption.trim().length > 0 &&
    item.screenshotData.caption.trim() !== item.title.trim() &&
    item.screenshotData.caption.trim() !== rawBody.trim()
      ? item.screenshotData.caption
      : null;

  return (
    <>
      {screenshotCaption && <p className="sb-tear-caption">{screenshotCaption}</p>}
      {children.length > 0 && <div className="sb-drawer-fulltext sb-tear-prose">{children}</div>}
      {truncated && (
        <p className="sb-doc-truncated-note">
          Showing the first 120,000 characters. Open Original ↗ to read the rest.
        </p>
      )}
    </>
  );
});

export const SourceTitleContent: React.FC<{
  item: CanvasItem;
  whoLabel: string;
  resolveAsset: (path: string) => string | undefined;
}> = ({ item, whoLabel, resolveAsset }) => (
  <>
    {item.xData?.avatarAsset && (
      <img
        className="sb-fan-avatar"
        src={resolveAsset(item.xData.avatarAsset) ?? item.xData.avatarAsset}
        alt={item.xData.authorName}
      />
    )}
    <div className="sb-fan-title-col">
      <h2 className="sb-tear-title">{item.xData?.article?.title || item.title}</h2>
      {item.xData && (
        <div className="sb-fan-metrics">
          <span>Replies {formatCompactCount(item.xData.metrics.replies)}</span>
          <span>Reposts {formatCompactCount(item.xData.metrics.reposts)}</span>
          <span>Likes {formatCompactCount(item.xData.metrics.likes)}</span>
          <span>Views {formatCompactCount(item.xData.metrics.views)}</span>
        </div>
      )}
      {item.githubData && (
        <div className="sb-fan-metrics">
          {item.githubData.entityKind === 'issue' && (
            <span className="sb-doc-meta-pill">ISSUE #{item.githubData.number}</span>
          )}
          {item.githubData.entityKind === 'pr' && (
            <span className="sb-doc-meta-pill">PR #{item.githubData.number}</span>
          )}
          {item.githubData.state && (
            <span className={`gh-state-pill is-${item.githubData.state}`}>
              {item.githubData.state.toUpperCase()}
            </span>
          )}
          {item.githubData.entityKind === 'blob' && (
            <>
              <span className="sb-doc-meta-pill">FILE</span>
              {item.githubData.filePath && <span className="sb-doc-meta-path">{item.githubData.filePath}</span>}
              {item.githubData.ref && <span>@{item.githubData.ref}</span>}
            </>
          )}
          {item.githubData.author && <span>@{item.githubData.author}</span>}
          {(item.githubData.entityKind === undefined ||
            item.githubData.entityKind === 'repo' ||
            item.githubData.stars > 0) && (
            <span>★ {formatCompactCount(item.githubData.stars)}</span>
          )}
          {item.githubData.language && <span>{item.githubData.language}</span>}
          {item.githubData.forks !== undefined && item.githubData.forks > 0 && (
            <span>Forks {formatCompactCount(item.githubData.forks)}</span>
          )}
          {(!item.githubData.entityKind || item.githubData.entityKind === 'repo') && item.githubData.body && (
            <span className="sb-doc-meta-pill">README</span>
          )}
        </div>
      )}
      {item.articleData && (item.articleData.author || item.articleData.publishedAt || item.articleData.siteName) && (
        <div className="sb-fan-metrics">
          {item.articleData.author && <span>By {item.articleData.author}</span>}
          {item.articleData.siteName && item.articleData.siteName !== whoLabel && (
            <span>{item.articleData.siteName}</span>
          )}
          {item.articleData.publishedAt && <span>{formatShortDate(item.articleData.publishedAt)}</span>}
        </div>
      )}
    </div>
  </>
);

export const CollaboratorRead = React.memo(function CollaboratorRead({ linkedAI, slug }: {
  linkedAI: BoardDocument['aiNotes'];
  slug: string;
}) {
  return linkedAI.length > 0 ? (
    <div className="sb-drawer-stack">
      {linkedAI.map(note => (
        <AINoteView key={note.id} note={note} />
      ))}
    </div>
  ) : (
    <div className="sb-fan-empty">
      No collaborator read attached to this card yet. Ask your local coding agent to annotate this item in{' '}
      <code>content/boards/{slug}.json</code>.
    </div>
  );
});

export const Cutouts = React.memo(function Cutouts({ editable, hasParagraphs, children }: {
  editable: boolean;
  hasParagraphs: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="sb-cutouts-stack">
      {children ?? (
        <div className="sb-pin-empty">
          {hasParagraphs ? (
            <>
              Click any paragraph or <strong>CLIP ✂</strong> on the source to highlight & save a quote
              {editable ? ' onto the board' : ' here'}.
            </>
          ) : (
            <>
              No text paragraphs to clip{editable ? '. Use + Margin Note below to jot your take.' : '.'}
            </>
          )}
        </div>
      )}
    </div>
  );
});

export const PaperFiling = React.memo(function PaperFiling({ item, children }: { item: CanvasItem; children: React.ReactNode }) {
  if (!children && !item.tags.length && !item.notes) return null;
  return (
    <div className="sb-paper-filing">
      {children ?? (
        <>
          {item.tags.length > 0 && (
            <div className="sb-tag-row">
              {item.tags.map(t => (
                <span key={t} className="sb-tag-plain">#{t}</span>
              ))}
            </div>
          )}
          {item.notes && <p className="sb-filing-note">{item.notes}</p>}
        </>
      )}
    </div>
  );
});
