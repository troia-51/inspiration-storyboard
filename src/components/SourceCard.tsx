import React from 'react';
import { useAssetResolver } from '../api/AssetResolverContext';
import type { CanvasItem, Verdict } from '../core/types';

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
  onPeelToInbox?: () => void;
  onSetVerdict?: (verdict: Verdict) => void;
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
  onPeelToInbox,
  onSetVerdict,
}) => {
  const assetSrc = useAssetResolver();
  const createdAt = item.xData?.createdAt;
  const shortDate = React.useMemo(() => formatShortDate(createdAt ?? ''), [createdAt]);
  const cardRef = React.useRef<HTMLElement | null>(null);
  const peelAction = onPeelToInbox ?? onDelete;
  const [peelState, setPeelState] = React.useState<{ progress: number; arcY: number; releasing?: boolean } | null>(null);
  const [plungerHold, setPlungerHold] = React.useState<number | null>(null);
  const plungerRafRef = React.useRef<number | null>(null);
  const peelTimerRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    return () => {
      if (plungerRafRef.current !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(plungerRafRef.current);
      }
      if (peelTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(peelTimerRef.current);
      }
    };
  }, []);

  const handlePlungerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!onSetVerdict || e.button !== 0 || e.isPrimary === false) return;
    e.stopPropagation();
    e.preventDefault();
    const t0 = performance.now();
    let heldRejected = false;
    setPlungerHold(0);

    const tick = (now: number) => {
      const elapsed = now - t0;
      const frac = Math.min(1, elapsed / 440);
      setPlungerHold(frac);
      if (elapsed >= 440) {
        heldRejected = true;
        plungerRafRef.current = null;
        setPlungerHold(null);
        onSetVerdict('reject');
        return;
      }
      plungerRafRef.current = requestAnimationFrame(tick);
    };
    if (typeof requestAnimationFrame !== 'undefined') {
      plungerRafRef.current = requestAnimationFrame(tick);
    }

    const finish = (cancelled: boolean) => {
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (plungerRafRef.current !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(plungerRafRef.current);
        plungerRafRef.current = null;
      }
      setPlungerHold(null);
      if (cancelled || heldRejected) return;
      const elapsed = performance.now() - t0;
      if (elapsed >= 440) {
        onSetVerdict('reject');
      } else {
        // Tap: Normal -> Highlight, Highlight -> Normal, Reject -> Normal
        onSetVerdict(item.verdict === 'none' ? 'keep' : 'none');
      }
    };
    const onUp = () => finish(false);
    const onCancel = () => finish(true);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const handlePeelPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!peelAction || e.button !== 0 || e.isPrimary === false) return;
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const width = Math.max(200, cardRef.current?.getBoundingClientRect().width ?? item.width ?? 340);
    let latestP = 0;
    let latestArcY = 0;

    const onMove = (me: PointerEvent) => {
      const dx = me.clientX - startX;
      const dy = me.clientY - startY;
      // Only peels right-to-left (dx < 0)
      const p = Math.max(0, Math.min(1, -dx / (width * 0.65)));
      const arcY = Math.max(-0.28, Math.min(0.28, dy / 180));
      latestP = p;
      latestArcY = arcY;
      if (p > 0.02) {
        setPeelState({ progress: p, arcY });
      } else {
        setPeelState(null);
      }
    };

    const onEnd = (cancelled: boolean) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (!cancelled && latestP >= 0.52) {
        setPeelState({ progress: 1, arcY: latestArcY, releasing: true });
        peelTimerRef.current = window.setTimeout(() => {
          peelTimerRef.current = null;
          setPeelState(null);
          peelAction();
        }, 170);
      } else {
        setPeelState(null);
      }
    };
    const onUp = () => onEnd(false);
    const onCancel = () => onEnd(true);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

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

  const peelP = peelState?.progress ?? 0;
  const peelArcY = peelState?.arcY ?? 0;
  const isPeeling = peelP > 0.01;
  const peelReady = peelP >= 0.52;
  const peelTx = Math.max(0, 100 - peelP * 96);
  const peelBx = Math.max(0, Math.min(100, 100 - Math.max(0, peelP * 96 - 14 + peelArcY * 26)));
  const peelMx = Math.max(0, (peelTx + peelBx) / 2 - peelP * 4.5);
  const peelFlapW = Math.min(48, peelP * 54);
  const peelClip = isPeeling
    ? `polygon(0% 0%, ${peelTx.toFixed(1)}% 0%, ${peelMx.toFixed(1)}% 50%, ${peelBx.toFixed(1)}% 100%, 0% 100%)`
    : undefined;
  const peelGradId = React.useId();

  const unitClass = [
    'sb-source-unit',
    isPeeling ? 'is-peeling' : '',
    peelState?.releasing ? 'is-peeling-out' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const cardClass = [rootClass, isPeeling ? 'is-peeling' : ''].filter(Boolean).join(' ');

  return (
    <div className={unitClass} onPointerDown={onPointerDown} onClick={onClick}>
      <article
        ref={cardRef}
        className={cardClass}
        data-node-id={item.id}
        data-card-kind="source"
        data-verdict={item.verdict}
      >
        {isPeeling && (
          <div className={`sb-peel-underlay ${peelReady ? 'is-ready' : ''}`} aria-hidden="true">
            <span>{peelReady ? 'RELEASE -> INBOX' : 'PEEL LEFT -> INBOX'}</span>
          </div>
        )}
        {onSetVerdict && (
          <button
            type="button"
            className={`sb-card-plunger ${item.verdict === 'keep' ? 'is-lit' : ''} ${item.verdict === 'reject' ? 'is-rejected' : ''} ${plungerHold !== null ? 'is-holding' : ''}`}
            data-source-plunger={item.id}
            aria-label="Tap to highlight, hold to cross out"
            title="Tap: Highlight / Board · Hold: Red Cross"
            onPointerDown={handlePlungerDown}
            onClick={e => {
              e.stopPropagation();
              // Keyboard activation (detail === 0) cycles cleanly
              if (e.detail === 0) onSetVerdict(item.verdict === 'none' ? 'keep' : 'none');
            }}
          >
            {plungerHold !== null && (
              <span
                className="sb-plunger-charge"
                style={{ transform: `scaleY(${plungerHold.toFixed(3)})` }}
                aria-hidden="true"
              />
            )}
            <span className="sb-plunger-icon" aria-hidden="true">
              {item.verdict === 'keep' ? '☀' : item.verdict === 'reject' ? '✕' : '●'}
            </span>
          </button>
        )}
        {peelAction && (
          <button
            type="button"
            className="sb-peel-corner"
            data-source-peel={item.id}
            aria-label={`Peel ${item.title} left to return to Inbox`}
            title="Drag left to peel back to Inbox (⌘Z to undo)"
            onPointerDown={handlePeelPointerDown}
            onClick={e => {
              e.stopPropagation();
              // Single mouse click NEVER deletes — only keyboard activation triggers directly
              if (e.detail === 0) peelAction();
            }}
          >
            <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
              <path className="sb-peel-corner-bg" d="M2 0 L32 0 L32 30 Q20 12 2 0 Z" />
              <path className="sb-peel-corner-fold" d="M2 0 Q10 14 2 22 Q16 14 32 30 Q20 12 2 0 Z" />
            </svg>
          </button>
        )}
        <div className="sb-source-peel-body" style={peelClip ? { clipPath: peelClip } : undefined}>
          {content}
        </div>
        {isPeeling && (
          <svg
            className="sb-peel-flap-svg"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={peelGradId} x1="0%" y1="50%" x2="100%" y2="50%">
                <stop offset="0%" stopColor="#dfd6c3" />
                <stop offset="48%" stopColor="#fffdf9" />
                <stop offset="86%" stopColor="#efe7d6" />
                <stop offset="100%" stopColor="#d4cab5" />
              </linearGradient>
            </defs>
            {/* Soft curved cast shadow falling leftward onto the stuck portion */}
            <path
              className="sb-peel-shadow"
              d={`M ${peelTx.toFixed(1)} 0 Q ${(peelMx - 6).toFixed(1)} 50 ${peelBx.toFixed(1)} 100 L ${Math.max(0, peelBx - peelFlapW * 0.92).toFixed(1)} 100 Q ${Math.max(0, peelMx - peelFlapW * 1.15).toFixed(1)} 50 ${Math.max(0, peelTx - peelFlapW * 1.08).toFixed(1)} 0 Z`}
            />
            {/* Curved paper underside folding back from right to left */}
            <path
              className="sb-peel-flap"
              fill={`url(#${peelGradId})`}
              d={`M ${peelTx.toFixed(1)} 0 Q ${peelMx.toFixed(1)} 50 ${peelBx.toFixed(1)} 100 Q ${Math.max(0, peelBx - peelFlapW * 0.42).toFixed(1)} ${(100 - peelP * 3).toFixed(1)} ${Math.max(0, peelBx - peelFlapW * 0.72).toFixed(1)} ${(98 - peelP * 6).toFixed(1)} C ${Math.max(0, peelMx - peelFlapW * 1.06).toFixed(1)} 66 ${Math.max(0, peelTx - peelFlapW * 1.14).toFixed(1)} 32 ${Math.max(0, peelTx - peelFlapW).toFixed(1)} ${(peelP * 5).toFixed(1)} Q ${Math.max(0, peelTx - peelFlapW * 0.48).toFixed(1)} ${(-peelP * 6).toFixed(1)} ${peelTx.toFixed(1)} 0 Z`}
            />
          </svg>
        )}
      </article>
      {caption}
    </div>
  );
};
