import React from 'react';
import { useAssetResolver } from '../api/AssetResolverContext';
import type { CanvasItem } from '../core/types';

const shortDateFormatter = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

export function formatCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, '')}K`;
  return String(n);
}

export function formatShortDate(isoOrRaw: string): string {
  if (!isoOrRaw) return '';
  const d = new Date(isoOrRaw);
  if (Number.isNaN(d.getTime())) return isoOrRaw.slice(0, 12);
  return shortDateFormatter.format(d);
}

function renderTextWithLinks(text: string): React.ReactNode[] {
  const parts = text.split(/(https?:\/\/[^\s]+|@[A-Za-z0-9_]{1,15})/g);
  return parts.map((part, idx) => {
    if (/^https?:\/\//.test(part)) {
      const display = part.replace(/^https?:\/\//, '').slice(0, 32) + (part.length > 40 ? '…' : '');
      return (
        <span key={idx} className="x-link-text">
          {display}
        </span>
      );
    }
    if (/^@[A-Za-z0-9_]{1,15}$/.test(part)) {
      return (
        <span key={idx} className="x-mention-text">
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function InitialAvatar({ name }: { name: string }) {
  const letter = (name || '?').trim().charAt(0).toUpperCase();
  return <div className="x-avatar x-avatar-fallback" aria-hidden="true">{letter}</div>;
}

function captionFor(item: CanvasItem, shortDate: string): string {
  if (item.xData?.article?.title) {
    return `${item.xData.article.title} (@${item.xData.handle})`;
  }
  if (item.xData) {
    return `@${item.xData.handle} · ${shortDate || 'X Post'}`;
  }
  if (item.githubData) {
    return `${item.githubData.owner}/${item.githubData.repo}`;
  }
  return item.screenshotData?.caption || item.title;
}

interface SourceCardProps {
  item: CanvasItem;
  selected?: boolean;
  connectingFrom?: boolean;
  compact?: boolean;
  showCaption?: boolean;
  onClick?: (e: React.MouseEvent) => void;
  onPointerDown?: (e: React.PointerEvent) => void;
  onDelete?: () => void;
}

export const SourceCard: React.FC<SourceCardProps> = ({
  item,
  selected = false,
  connectingFrom = false,
  compact = false,
  showCaption = false,
  onClick,
  onPointerDown,
  onDelete,
}) => {
  const assetSrc = useAssetResolver();
  const createdAt = item.xData?.createdAt;
  const shortDate = React.useMemo(() => formatShortDate(createdAt ?? ''), [createdAt]);

  // A move replaces only the dragged item. Keep interaction props on the live wrapper.
  const content = React.useMemo(
    () => (
      <>
        {item.verdict === 'keep' && (
          <>
            <svg className="sb-highlight-ring" viewBox="0 0 360 270" preserveAspectRatio="none" aria-hidden="true">
              <path
                className="sb-highlight-ring-main"
                d="M22,16 C115,4 252,7 338,15 C354,20 356,132 348,250 C340,263 202,266 22,256 C6,250 4,132 13,22 C15,12 46,10 98,12"
              />
              <path
                className="sb-highlight-ring-echo"
                d="M32,11 C146,8 264,11 335,20 C350,29 351,142 343,252 C324,262 168,264 19,252 C9,239 10,114 16,20"
              />
            </svg>
            <span className="sb-highlight-sticker" aria-hidden="true">✦ KEY</span>
          </>
        )}
        {item.verdict === 'reject' && (
          <svg className="sb-reject-cross" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <path className="sb-reject-stroke-halo" d="M6,7 Q48,51 94,93 M93,6 Q52,49 7,94" />
            <path className="sb-reject-stroke-main" d="M6,7 Q48,51 94,93 M93,6 Q52,49 7,94" />
            <path className="sb-reject-stroke-echo" d="M8,5 Q51,48 95,91 M95,9 Q50,52 5,92" />
          </svg>
        )}

        {item.sourceKind === 'x' && item.xData ? (
          <div className="x-card-shell">
            <header className="x-card-head">
              <div className="x-author-group">
                {assetSrc(item.xData.avatarAsset) ? (
                  <img
                    className="x-avatar"
                    src={assetSrc(item.xData.avatarAsset)}
                    alt={item.xData.authorName}
                    draggable={false}
                  />
                ) : (
                  <InitialAvatar name={item.xData.authorName} />
                )}
                <div className="x-author-meta">
                  <div className="x-name-row">
                    <span className="x-author-name">{item.xData.authorName}</span>
                    {item.xData.verified && (
                      <svg className="x-verified-icon" viewBox="0 0 22 22" aria-label="Verified">
                        <path
                          fill="#1D9BF0"
                          d="M20.396 11c-.018-.646-.215-1.275-.57-1.816-.354-.54-.852-.972-1.438-1.246.223-.607.27-1.264.14-1.897-.131-.634-.437-1.218-.882-1.687-.47-.445-1.053-.75-1.687-.882-.633-.13-1.29-.083-1.897.14-.273-.587-.704-1.086-1.245-1.44S11.647 1.62 11 1.604c-.646.017-1.273.213-1.813.568s-.969.854-1.24 1.44c-.608-.223-1.267-.272-1.902-.14-.635.13-1.22.436-1.69.882-.445.47-.749 1.055-.878 1.688-.13.633-.08 1.29.144 1.896-.587.274-1.087.705-1.443 1.245-.356.54-.555 1.17-.574 1.817.02.647.218 1.276.574 1.817.356.54.856.972 1.443 1.245-.224.606-.274 1.263-.144 1.896.13.634.433 1.218.877 1.688.47.443 1.054.747 1.687.878.633.132 1.29.084 1.897-.136.274.586.705 1.084 1.246 1.439.54.354 1.17.551 1.816.569.647-.016 1.276-.213 1.817-.567s.972-.854 1.245-1.44c.604.239 1.266.296 1.903.164.636-.132 1.22-.447 1.68-.907.46-.46.776-1.044.908-1.681s.075-1.299-.165-1.903c.586-.274 1.084-.705 1.439-1.246.354-.54.551-1.17.569-1.816zM9.662 14.85l-3.429-3.428 1.293-1.302 2.072 2.072 4.4-4.794 1.347 1.246z"
                        />
                      </svg>
                    )}
                  </div>
                  <div className="x-handle-row">
                    <span>@{item.xData.handle}</span>
                    {item.xData.createdAt && (
                      <>
                        <span>·</span>
                        <span>{shortDate}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>
              <span className="x-logo-mark" aria-hidden="true">𝕏</span>
            </header>

            {item.xData.article ? (
              <div className="x-article-block">
                {assetSrc(item.xData.article.coverAsset) && (
                  <img
                    className="x-article-cover"
                    src={assetSrc(item.xData.article.coverAsset)}
                    alt={item.xData.article.title}
                    draggable={false}
                  />
                )}
                <div className="x-article-body">
                  <div className="x-article-badge">X ARTICLE</div>
                  <h3 className="x-article-title">{item.xData.article.title}</h3>
                  {item.xData.article.previewText && (
                    <p className="x-article-preview">{item.xData.article.previewText}</p>
                  )}
                </div>
              </div>
            ) : (
              <p className="x-card-text">{renderTextWithLinks(item.xData.text)}</p>
            )}

            {item.xData.mediaAssets.length > 0 && (
              <div className={`x-media-grid count-${Math.min(item.xData.mediaAssets.length, 2)}`}>
                {item.xData.mediaAssets.slice(0, 2).map((asset, i) => (
                  <img key={i} className="x-media-img" src={assetSrc(asset)} alt="" draggable={false} />
                ))}
              </div>
            )}

            <footer className="x-metrics-bar">
              <span title="Replies">
                <svg viewBox="0 0 24 24"><path d="M1.751 10c0-4.42 3.584-8 8.005-8h4.366c4.49 0 8.129 3.64 8.129 8.13 0 2.96-1.607 5.68-4.196 7.11l-8.054 4.46v-3.69h-.067c-4.49.1-8.183-3.51-8.183-8.01zm8.005-6c-3.317 0-6.005 2.69-6.005 6 0 3.37 2.77 6.08 6.138 6.01l.351-.01h1.761v2.3l5.087-2.81c1.951-1.08 3.163-3.13 3.163-5.36 0-3.39-2.744-6.13-6.129-6.13H9.756z" /></svg>
                {formatCompactCount(item.xData.metrics.replies)}
              </span>
              <span title="Reposts">
                <svg viewBox="0 0 24 24"><path d="M4.5 3.88l4.432 4.14-1.364 1.46L5.5 7.55V16c0 1.1.896 2 2 2H13v2H7.5c-2.209 0-4-1.79-4-4V7.55L1.432 9.48.068 8.02 4.5 3.88zM16.5 6H11V4h5.5c2.209 0 4 1.79 4 4v8.45l2.068-1.93 1.364 1.46-4.432 4.14-4.432-4.14 1.364-1.46 2.068 1.93V8c0-1.1-.896-2-2-2z" /></svg>
                {formatCompactCount(item.xData.metrics.reposts)}
              </span>
              <span title="Likes">
                <svg viewBox="0 0 24 24"><path d="M16.697 5.5c-1.222-.06-2.679.51-3.89 2.16l-.805 1.09-.806-1.09C9.984 6.01 8.526 5.44 7.304 5.5c-1.243.07-2.349.78-2.91 1.91-.552 1.12-.633 2.78.479 4.82 1.074 1.97 3.257 4.27 7.129 6.61 3.87-2.34 6.052-4.64 7.126-6.61 1.111-2.04 1.03-3.7.477-4.82-.561-1.13-1.666-1.84-2.908-1.91zm4.187 7.69c-1.351 2.48-4.001 5.12-8.379 7.67l-.503.3-.504-.3c-4.379-2.55-7.029-5.19-8.382-7.67-1.36-2.5-1.41-4.86-.514-6.67.887-1.79 2.647-2.91 4.601-3.01 1.651-.09 3.368.56 4.798 2.01 1.429-1.45 3.146-2.1 4.796-2.01 1.954.1 3.714 1.22 4.601 3.01.896 1.81.846 4.17-.514 6.67z" /></svg>
                {formatCompactCount(item.xData.metrics.likes)}
              </span>
              <span title="Views">
                <svg viewBox="0 0 24 24"><path d="M8.75 21V3h2v18h-2zM18 21V8.5h2V21h-2zM4 21l.004-10h2L6 21H4zm9.248 0v-7h2v7h-2z" /></svg>
                {formatCompactCount(item.xData.metrics.views)}
              </span>
            </footer>
          </div>
        ) : item.sourceKind === 'github' && item.githubData ? (
          <div className="gh-card-shell">
            {assetSrc(item.githubData.ogAsset) && (
              <img className="gh-og-img" src={assetSrc(item.githubData.ogAsset)} alt={item.title} draggable={false} />
            )}
            <div className="gh-card-body">
              <div className="gh-card-kicker">GITHUB · {item.githubData.language || 'REPO'}</div>
              <h3 className="gh-card-title">{item.githubData.owner}/{item.githubData.repo}</h3>
              {item.githubData.description && <p className="gh-card-desc">{item.githubData.description}</p>}
              <div className="gh-card-foot">
                <span>★ {formatCompactCount(item.githubData.stars)}</span>
                {item.githubData.topics?.slice(0, 3).map(t => (
                  <span key={t} className="gh-topic">{t}</span>
                ))}
              </div>
            </div>
          </div>
        ) : item.sourceKind === 'pinterest' || item.sourceKind === 'screenshot' ? (
          <div className="visual-card-shell">
            {assetSrc(item.thumbnailAsset || item.pinterestData?.imageAsset || item.screenshotData?.imageAsset) ? (
              <img
                className="visual-card-img"
                src={assetSrc(item.thumbnailAsset || item.pinterestData?.imageAsset || item.screenshotData?.imageAsset)}
                alt={item.title}
                draggable={false}
              />
            ) : (
              <div className="visual-card-empty">NO IMAGE CAPTURED</div>
            )}
          </div>
        ) : (
          <div className="generic-card-shell">
            {assetSrc(item.thumbnailAsset) && (
              <img className="generic-card-img" src={assetSrc(item.thumbnailAsset)} alt={item.title} draggable={false} />
            )}
            <div className="generic-card-body">
              <div className="gh-card-kicker">{item.sourceKind.toUpperCase()}</div>
              <h3 className="gh-card-title">{item.title}</h3>
              {item.description && <p className="gh-card-desc">{item.description}</p>}
              {item.notes && <p className="generic-card-note">{item.notes}</p>}
            </div>
          </div>
        )}
      </>
    ),
    [item, assetSrc, compact, shortDate],
  );

  const caption = React.useMemo(() => showCaption && (
    <div className="sb-outer-caption">
      <span className="sb-caption-star" aria-hidden="true">✦</span>{' '}
      <span>{captionFor(item, shortDate)}</span>
    </div>
  ), [showCaption, item, shortDate]);

  const verdictClass =
    item.verdict === 'keep'
      ? 'is-keep'
      : item.verdict === 'reject'
        ? 'is-reject'
        : '';

  const rootClass = [
    'sb-source-card',
    `kind-${item.sourceKind}`,
    verdictClass,
    selected ? 'is-selected' : '',
    connectingFrom ? 'is-connect-source' : '',
    compact ? 'is-compact' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="sb-source-unit" onPointerDown={onPointerDown} onClick={onClick}>
      <article
        className={rootClass}
        data-node-id={item.id}
        data-card-kind="source"
        data-verdict={item.verdict}
      >
        {onDelete && (
          <button
            type="button"
            className="sb-source-del"
            data-source-del={item.id}
            aria-label={`Remove ${item.title} from board`}
            title="Remove from board (⌘Z to undo)"
            onPointerDown={e => e.stopPropagation()}
            onClick={e => {
              e.stopPropagation();
              onDelete();
            }}
          >
            ×
          </button>
        )}
        {content}
      </article>
      {caption}
    </div>
  );
};
