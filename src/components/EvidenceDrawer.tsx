import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_INSPECTOR_ZOOM } from '../core/noteInspector';
import {
  INITIAL_DECK_ORDER,
  bringDeckCardToFront,
  getDeckPosition,
  resolveDeckShortcut,
  stepDeckCard,
  type DeckCardId,
  type DeckOrder,
} from '../core/indexDeck';
import {
  buildCardPaperGeometry,
  clampStarRating,
  defaultCardRating,
  getChorusCaption,
  seedFromItemId,
} from '../core/risoPaper';
import type { HoseRatingElement } from '../core/rubberHoseBridge';
import { createInkBurst } from '../core/tactileEngine';
import { useAssetResolver } from '../api/AssetResolverContext';
import {
  isHttpUrl,
  normalizeAssetPath,
  type BoardDocument,
  type CanvasItem,
  type StarRating,
  type Verdict,
} from '../core/types';
import { formatCompactCount, formatShortDate } from './SourceCard';
import { AINoteView } from './NoteCard';
import { InspectorClose, useInspectorKeys, ZoomControls } from './InspectorControls';
import { isEditingTarget, isEventOwnedByShell } from './workspaceEvents';

type ClipCategory = 'PRINCIPLE' | 'ANTI-PATTERN' | 'TEST-NEXT';

interface SessionClip {
  id: string;
  cat: ClipCategory;
  who: string;
  text: string;
}

interface ActiveInkBurst {
  seq: number;
  x: number;
  y: number;
  seed: number;
}

function parseStampedNote(text: string) {
  const m = /^\[(PRINCIPLE|ANTI-PATTERN|TEST-NEXT)\]\s*([\s\S]*)$/.exec(text.trim());
  if (!m) return { cat: 'MY TAKE', body: text, quote: null };
  const quoted = /^“([\s\S]*)”$/.exec(m[2]);
  return { cat: m[1], body: m[2], quote: quoted ? quoted[1] : null };
}

interface StarChorusRatingProps {
  rating: StarRating;
  editable: boolean;
  compact?: boolean;
  label: string;
  onChange?: (next: StarRating) => void;
}

const StarChorusRating: React.FC<StarChorusRatingProps> = ({
  rating,
  editable,
  compact = false,
  label,
  onChange,
}) => {
  const ref = useRef<HoseRatingElement | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const hoseKey = `${editable ? 'edit' : 'ro'}:${label}`;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const syncValue = () => {
      if (el.ready && el.set) {
        el.set(rating, true);
      } else {
        // Never assign el.value before customElements.define() upgrades the element,
        // or the own data property would permanently shadow HoseRating.prototype.value.
        el.setAttribute('value', String(rating));
      }
    };
    syncValue();
    let cancelled = false;
    if (typeof customElements !== 'undefined' && !customElements.get('hose-rating')) {
      void customElements.whenDefined('hose-rating').then(() => {
        if (!cancelled) syncValue();
      });
    }
    return () => {
      cancelled = true;
    };
  }, [rating, hoseKey]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !editable) return;
    const handleChange = () => {
      const next = clampStarRating(Number(el.value));
      onChangeRef.current?.(next);
    };
    el.addEventListener('change', handleChange);
    return () => el.removeEventListener('change', handleChange);
  }, [editable, hoseKey]);

  const caption = !editable && rating === 0 ? 'All 5 asleep' : getChorusCaption(rating);

  return (
    <div
      className={`sb-star-chorus ${compact ? 'is-compact' : 'is-pad'}`}
      data-star-chorus={compact ? 'compact' : 'pad'}
      data-rating={rating}
    >
      <div className="sb-star-chorus-stage">
        <hose-rating
          key={hoseKey}
          ref={ref}
          value={String(rating)}
          label={label}
          aria-label={editable ? label : `${label} (read-only)`}
          disabled={!editable || undefined}
        />
      </div>
      <span className="sb-star-chorus-caption">{caption}</span>
    </div>
  );
};

const BURST_COLORS = ['#b8255f', '#f0b02c', '#251d16', '#24227a'] as const;

function ImageLightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const [zoom, setZoom] = useState(DEFAULT_INSPECTOR_ZOOM);
  const [aspect, setAspect] = useState(1);
  const enlarged = zoom > DEFAULT_INSPECTOR_ZOOM;
  const toggleLabel = enlarged ? 'Reset image zoom to 100%' : 'Zoom image to 175%';

  useInspectorKeys(dialog, setZoom, { onEscape: onClose });
  useLayoutEffect(() => {
    dialog.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  }, [zoom, aspect]);

  return (
    <div
      ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={labelId}
      className="sb-image-lightbox" data-image-lightbox
      style={{ '--sb-image-zoom': zoom, '--sb-image-aspect': aspect } as React.CSSProperties}
      onClick={e => {
        if (e.target === e.currentTarget || e.target === viewport.current) onClose();
      }}
    >
      <span className="sb-sr-only" id={labelId}>Image viewer · {alt}</span>
      <div ref={viewport} className="sb-image-viewport">
        <button
          type="button" className="sb-image-toggle" aria-label={toggleLabel} title={toggleLabel}
          aria-pressed={enlarged}
          onClick={() => setZoom(enlarged ? DEFAULT_INSPECTOR_ZOOM : 1.75)}
        >
          <img
            src={src} alt={alt} draggable={false}
            onLoad={({ currentTarget: image }) => {
              if (image.naturalHeight) setAspect(image.naturalWidth / image.naturalHeight);
            }}
          />
        </button>
      </div>
      <div className="sb-image-dock">
        <ZoomControls zoom={zoom} setZoom={setZoom} />
        <InspectorClose label="Close image lightbox" onClose={onClose} />
      </div>
    </div>
  );
}

const VERDICT_STOPS: ReadonlyArray<{
  value: Verdict;
  pos: 0 | 1 | 2;
  label: string;
  glyph: string;
  hint: string;
}> = [
  { value: 'reject', pos: 0, label: 'Reject', glyph: '✕', hint: 'Reject: cross out this card' },
  { value: 'none', pos: 1, label: 'Board', glyph: '○', hint: 'Board: standard card on board' },
  { value: 'keep', pos: 2, label: 'Highlight', glyph: '✦', hint: 'Highlight: circle this card as a key takeaway' },
];

interface EvidenceDrawerProps {
  item: CanvasItem | null;
  board: BoardDocument | null;
  editable: boolean;
  onClose: () => void;
  onSetVerdict?: (verdict: Verdict) => void;
  onSetRating?: (rating: StarRating) => void;
  onUpdateNotes?: (notes: string) => void;
  onUpdateTags?: (tags: string[]) => void;
  onDeleteItem?: () => void;
  onAddLinkedJudgment?: () => void;
  onClipQuote?: (quoteText: string, category: ClipCategory) => void;
  onUpdateNote?: (noteId: string, text: string) => void;
  onDeleteNote?: (noteId: string) => void;
}

export const EvidenceDrawer: React.FC<EvidenceDrawerProps> = ({
  item,
  board,
  editable,
  onClose,
  onSetVerdict,
  onSetRating,
  onUpdateNotes,
  onUpdateTags,
  onDeleteItem,
  onAddLinkedJudgment,
  onClipQuote,
  onUpdateNote,
  onDeleteNote,
}) => {
  const [deckOrder, setDeckOrder] = useState<DeckOrder>(INITIAL_DECK_ORDER);
  const [tagDraft, setTagDraft] = useState(item ? item.tags.join(', ') : '');
  const tagDirtyRef = useRef(false);
  const tagComposingRef = useRef(false);
  const drawerRef = useRef<HTMLElement | null>(null);
  const [zoom, setZoom] = useState(DEFAULT_INSPECTOR_ZOOM);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
  const galleryTrigger = useRef<HTMLElement | null>(null);
  const drawerLabelId = useId();
  const dockLabelId = useId();
  const tabsLabelId = useId();
  const catLabelId = useId();
  const verdictLabelId = useId();
  const [activeEditNoteId, setActiveEditNoteId] = useState<string | null>(null);
  const verdictRailRef = useRef<HTMLDivElement | null>(null);
  const [verdictDragRatio, setVerdictDragRatio] = useState<number | null>(null);
  const verdictDragMovedRef = useRef(false);
  const verdictDragOriginXRef = useRef(0);
  const resolveAsset = useAssetResolver();
  const noteInputRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map());
  const prevNoteIdsRef = useRef<Set<string>>(new Set());
  const focusNewestNoteRef = useRef(false);
  const [activeCat, setActiveCat] = useState<ClipCategory>('PRINCIPLE');
  const [sessionClips, setSessionClips] = useState<SessionClip[]>([]);
  const [snipFlash, setSnipFlash] = useState<{ idx: number; seq: number; dock: boolean } | null>(null);
  const [inkBurst, setInkBurst] = useState<ActiveInkBurst | null>(null);
  const snipTimerRef = useRef<number | null>(null);
  const burstTimerRef = useRef<number | null>(null);
  const snipSeqRef = useRef(0);
  const clipSeqRef = useRef(0);
  const burstSeqRef = useRef(0);
  const tagsSyncKey = item ? `${board?.id ?? ''}:${item.id}:${item.tags.join('\u0000')}` : '';

  useEffect(() => {
    setTagDraft(item ? item.tags.join(', ') : '');
    tagDirtyRef.current = false;
    tagComposingRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tagsSyncKey]);

  useEffect(() => {
    setDeckOrder(INITIAL_DECK_ORDER);
    setZoom(DEFAULT_INSPECTOR_ZOOM);
    setLightbox(null);
    galleryTrigger.current = null;
    setSessionClips([]);
    setSnipFlash(null);
    setInkBurst(null);
    if (snipTimerRef.current !== null) {
      window.clearTimeout(snipTimerRef.current);
      snipTimerRef.current = null;
    }
    if (burstTimerRef.current !== null) {
      window.clearTimeout(burstTimerRef.current);
      burstTimerRef.current = null;
    }
  }, [board?.id, item?.id]);

  useEffect(() => {
    return () => {
      if (snipTimerRef.current !== null) {
        window.clearTimeout(snipTimerRef.current);
        snipTimerRef.current = null;
      }
      if (burstTimerRef.current !== null) {
        window.clearTimeout(burstTimerRef.current);
        burstTimerRef.current = null;
      }
    };
  }, []);

  // Keyboard riffle shortcuts (1 / 2 / 3 / [ / ]) while the Index Fan deck is open
  const isOpen = Boolean(item && board);
  useInspectorKeys(drawerRef, setZoom, { active: isOpen && !lightbox });
  useLayoutEffect(() => {
    if (!lightbox && galleryTrigger.current) {
      galleryTrigger.current.focus({ preventScroll: true });
      galleryTrigger.current = null;
    }
  }, [lightbox]);
  useEffect(() => {
    if (!isOpen) return;
    drawerRef.current?.focus?.({ preventScroll: true });
  }, [isOpen]);

  const { linkedAI, linkedJudgments } = useMemo(() => {
    if (!item || !board) return { linkedAI: [], linkedJudgments: [] };
    const connectedIds = new Set<string>();
    for (const { fromId, toId } of board.connections) {
      if (fromId === item.id) connectedIds.add(toId);
      else if (toId === item.id) connectedIds.add(fromId);
    }
    const linked = (note: { id: string; sourceItemId?: string }) =>
      note.sourceItemId === item.id || connectedIds.has(note.id);
    return {
      linkedAI: board.aiNotes.filter(linked),
      linkedJudgments: board.judgmentNotes.filter(linked)
        .map(({ id, text }) => ({ id, text, ...parseStampedNote(text) })),
    };
  }, [item?.id, board?.connections, board?.aiNotes, board?.judgmentNotes]);

  const clippedTexts = useMemo(() => {
    const texts = new Set<string>();
    for (const clip of sessionClips) texts.add(clip.text);
    for (const { quote } of linkedJudgments) {
      if (quote !== null) texts.add(quote);
    }
    return texts;
  }, [sessionClips, linkedJudgments]);

  useEffect(() => {
    if (!isOpen) {
      prevNoteIdsRef.current = new Set();
      focusNewestNoteRef.current = false;
      return;
    }
    if (focusNewestNoteRef.current) {
      const added = linkedJudgments.find(n => !prevNoteIdsRef.current.has(n.id));
      if (added) {
        focusNewestNoteRef.current = false;
        const el = noteInputRefs.current.get(added.id);
        if (el) {
          el.focus?.();
          const end = el.value.length;
          el.setSelectionRange?.(end, end);
          el.scrollIntoView?.({ block: 'nearest' });
        }
      }
    }
    prevNoteIdsRef.current = new Set(linkedJudgments.map(n => n.id));
  }, [isOpen, board?.id, linkedJudgments]);

  useEffect(() => {
    if (!isOpen || lightbox || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const root = drawerRef.current;
      if (!isEventOwnedByShell(root?.closest<HTMLElement>('.sb-app-shell') ?? root, e)) return;
      const cmd = resolveDeckShortcut(e, isEditingTarget(e.target));
      if (cmd === null) return;
      e.preventDefault();
      if (cmd === 1 || cmd === -1) {
        setDeckOrder(prev => stepDeckCard(prev, cmd));
      } else {
        setDeckOrder(prev => bringDeckCardToFront(prev, cmd));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, lightbox]);

  const rawBody = useMemo(() => {
    if (!item) return '';
    const firstNonBlank = (...vals: Array<string | undefined>) =>
      vals.find(v => typeof v === 'string' && v.trim().length > 0) ?? '';
    if (item.xData) return firstNonBlank(item.xData.text, item.xData.article?.previewText, item.description);
    if (item.githubData) return firstNonBlank(item.githubData.description, item.description);
    return firstNonBlank(item.description, item.pinterestData?.description);
  }, [item]);

  const paragraphs = useMemo(() => {
    if (!rawBody) return [];
    const chunks = rawBody
      .split(/\r?\n[ \t]*\r?\n/)
      .map(s => s.replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, ''))
      .filter(s => s.trim().length > 0);
    return chunks.length > 0 ? chunks : [rawBody];
  }, [rawBody]);

  const sourceGeom = useMemo(
    () => (item ? buildCardPaperGeometry(item.id, 'source', 780, 590) : null),
    [item?.id],
  );
  const cutsGeom = useMemo(() => {
    if (!item) return null;
    // Cuts uses only the two seeded angles from buildCardPaperGeometry.
    const seed = seedFromItemId(`${item.id}:cuts`);
    return {
      stickerTiltDeg: (seed % 65 - 32) / 10,
      tabTiltDeg: (Math.floor(seed / 65) % 37 - 18) / 10,
    };
  }, [item?.id]);

  const burstParticles = useMemo(
    () => (inkBurst ? createInkBurst(inkBurst.x, inkBurst.y, inkBurst.seed, 10) : []),
    [inkBurst],
  );

  if (!item || !board || !sourceGeom || !cutsGeom) return null;

  const frontCard: DeckCardId = deckOrder[0];
  const sourcePos = getDeckPosition(deckOrder, 'source');
  const aiPos = getDeckPosition(deckOrder, 'ai');
  const cutsPos = getDeckPosition(deckOrder, 'cuts');
  const effectiveRating = defaultCardRating(item.verdict, item.rating);

  const bringToFront = (card: DeckCardId) => {
    setDeckOrder(prev => bringDeckCardToFront(prev, card));
  };

  const commitTags = (raw: string) => {
    onUpdateTags?.(
      raw
        .split(',')
        .map(s => s.trim())
        .filter(Boolean),
    );
  };

  const triggerInkBurst = (clientX?: number, clientY?: number) => {
    if (burstTimerRef.current !== null) {
      window.clearTimeout(burstTimerRef.current);
      burstTimerRef.current = null;
    }
    burstSeqRef.current += 1;
    const seq = burstSeqRef.current;
    const x =
      typeof clientX === 'number' && clientX > 0
        ? clientX
        : typeof window !== 'undefined'
          ? window.innerWidth * 0.54
          : 520;
    const y =
      typeof clientY === 'number' && clientY > 0
        ? clientY
        : typeof window !== 'undefined'
          ? window.innerHeight * 0.45
          : 320;
    setInkBurst({ seq, x, y, seed: sourceGeom.seed + seq * 37 });
    burstTimerRef.current = window.setTimeout(() => {
      burstTimerRef.current = null;
      setInkBurst(cur => (cur?.seq === seq ? null : cur));
    }, 620);
  };

  const totalClips = linkedJudgments.length + sessionClips.length;

  const images = [
    ...(item.xData?.article?.coverAsset ? [item.xData.article.coverAsset] : []),
    ...(item.xData?.mediaAssets ?? []),
    ...(item.pinterestData?.imageAsset ? [item.pinterestData.imageAsset] : []),
    ...(item.githubData?.ogAsset ? [item.githubData.ogAsset] : []),
    ...(item.screenshotData?.imageAsset ? [item.screenshotData.imageAsset] : []),
    ...(item.thumbnailAsset ? [item.thumbnailAsset] : []),
  ]
    .map(src => resolveAsset(src) ?? src)
    .filter((v, i, arr) => Boolean(v) && arr.indexOf(v) === i);

  const whoLabel = item.xData
    ? `@${item.xData.handle}`
    : item.githubData
      ? `${item.githubData.owner}/${item.githubData.repo}`
      : item.sourceKind.toUpperCase();

  const screenshotCaption =
    item.screenshotData?.caption &&
    item.screenshotData.caption.trim().length > 0 &&
    item.screenshotData.caption.trim() !== item.title.trim() &&
    item.screenshotData.caption.trim() !== rawBody.trim()
      ? item.screenshotData.caption
      : null;

  const handleClipParagraph = (
    text: string,
    idx: number,
    flipToCuts = false,
    coords?: { x?: number; y?: number },
  ) => {
    if (snipTimerRef.current !== null) {
      window.clearTimeout(snipTimerRef.current);
      snipTimerRef.current = null;
    }
    snipSeqRef.current += 1;
    const nextSeq = snipSeqRef.current;
    setSnipFlash({ idx, seq: nextSeq, dock: flipToCuts });
    triggerInkBurst(coords?.x, coords?.y);
    snipTimerRef.current = window.setTimeout(() => {
      snipTimerRef.current = null;
      setSnipFlash(cur => (cur?.seq === nextSeq ? null : cur));
    }, 650);
    if (editable && onClipQuote) {
      onClipQuote(text, activeCat);
    } else {
      clipSeqRef.current += 1;
      setSessionClips(prev => [
        { id: `clip-${Date.now()}-${clipSeqRef.current}-${idx}`, cat: activeCat, who: `${whoLabel} ¶${idx + 1}`, text },
        ...prev,
      ]);
    }
    if (flipToCuts) {
      bringToFront('cuts');
    }
  };

  const backCardCapture = (card: DeckCardId, pos: 0 | 1 | 2) =>
    pos !== 0
      ? (e: React.MouseEvent<HTMLElement>) => {
          e.preventDefault();
          e.stopPropagation();
          bringToFront(card);
        }
      : undefined;

  return (
    <aside
      ref={drawerRef}
      tabIndex={-1}
      className="sb-drawer sb-index-fan sb-riso-deck"
      role="dialog"
      aria-modal="true"
      aria-labelledby={drawerLabelId}
      data-evidence-drawer
      style={{ '--sb-drawer-zoom': zoom } as React.CSSProperties}
    >
      <span id={drawerLabelId} className="sb-sr-only">Source detail and clipped notes</span>
      <span id={dockLabelId} className="sb-sr-only">Index deck controls</span>
      <span id={tabsLabelId} className="sb-sr-only">Switch index card</span>
      <span id={catLabelId} className="sb-sr-only">Clip stamp category</span>
      <span id={verdictLabelId} className="sb-sr-only">Card verdict</span>
      {/* Physical 3-Card Excalidraw Riso Zine Index Deck */}
      <div className="sb-fan-deck" inert={Boolean(lightbox) || undefined}>
        <button
          type="button"
          className="sb-icon-close sb-fan-close-pin"
          onClick={onClose}
          aria-label="Close detail deck"
          title="Close (Esc)"
        >
          <span className="sb-close-esc" aria-hidden="true">esc</span>
          <svg
            className="sb-close-glyph"
            viewBox="0 0 14 14"
            width="13"
            height="13"
            aria-hidden="true"
          >
            <path d="M3 3l8 8M11 3l-8 8" />
          </svg>
        </button>

        {/* CARD 01 / 03 · RISO TORN-EDGE PRIMARY SOURCE */}
        <section
          className={`sb-fan-card card-source is-torn-sheet ${item.verdict === 'keep' ? 'is-keep' : ''} ${item.verdict === 'reject' ? 'is-reject' : ''}`}
          data-deck-card="source"
          data-pos={sourcePos}
          onClickCapture={backCardCapture('source', sourcePos)}
          onClick={sourcePos !== 0 ? () => bringToFront('source') : undefined}
        >
          {/* Deterministic hand-torn paper silhouette casting Direction 04 stepped + warm ambient shadow */}
          <svg
            className="sb-riso-paper-svg"
            viewBox="0 0 780 590"
            preserveAspectRatio="none"
            aria-hidden="true"
            data-torn-edge-svg
          >
            {item.verdict === 'keep' && (
              <path
                d={sourceGeom.tornPath}
                className="sb-riso-keep-halo"
              />
            )}
            <path
              d={sourceGeom.tornPath}
              className={`sb-riso-paper-fill ${item.verdict === 'reject' ? 'is-reject' : ''}`}
            />
          </svg>

          <header
            className="sb-fan-tabbar"
            inert={sourcePos !== 0 || undefined}
            aria-hidden={sourcePos !== 0 || undefined}
          >
            <div className="sb-fan-tab-left">
              <span className="sb-fan-who">{whoLabel}</span>
              {item.xData?.createdAt && (
                <span className="sb-fan-meta">· {formatShortDate(item.xData.createdAt)}</span>
              )}
              {item.verdict === 'keep' && (
                <span
                  className="sb-tear-verdict sb-diecut-tag is-keep"
                  style={{ ['--st-rot' as string]: `${sourceGeom.stickerTiltDeg}deg` }}
                >
                  ✦ Highlight
                </span>
              )}
              {item.verdict === 'reject' && (
                <span
                  className="sb-tear-verdict sb-diecut-tag is-reject"
                  style={{ ['--st-rot' as string]: `${-sourceGeom.stickerTiltDeg}deg` }}
                >
                  ✕ Reject
                </span>
              )}
              {item.url && (
                <a
                  className="sb-tear-orig-link"
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Open original post in browser"
                  title="Open original post in browser"
                  onClick={e => e.stopPropagation()}
                >
                  Original ↗
                </a>
              )}
            </div>
            {editable && onDeleteItem && (
              <button
                type="button"
                className="sb-source-remove-btn"
                data-source-remove
                aria-label="Remove from board (⌘Z to undo)"
                title="Remove from board (⌘Z to undo)"
                onClick={e => {
                  e.stopPropagation();
                  onDeleteItem();
                }}
              >
                <span className="sb-source-remove-glyph" aria-hidden="true">×</span>
                <span>Remove from Board</span>
              </button>
            )}
          </header>

          <div
            className="sb-fan-body"
            inert={sourcePos !== 0 || undefined}
            aria-hidden={sourcePos !== 0 || undefined}
          >
            <div className="sb-fan-source-head">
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
                    <span>★ {formatCompactCount(item.githubData.stars)}</span>
                    {item.githubData.language && <span>{item.githubData.language}</span>}
                    {item.githubData.forks !== undefined && <span>Forks {item.githubData.forks}</span>}
                  </div>
                )}
              </div>

              {sourcePos === 0 && (
                <StarChorusRating
                  rating={effectiveRating}
                  editable={editable && Boolean(onSetRating)}
                  compact
                  label={`Star rating for ${item.title}`}
                  onChange={next => onSetRating?.(next)}
                />
              )}
            </div>

            {images.length > 0 && (
              <div className={`sb-tear-gallery count-${Math.min(images.length, 2)}`}>
                {images.map((src, idx) => {
                  const alt = `${item.title} ${idx + 1}`;
                  const label = `Open image ${idx + 1} for ${item.title}`;
                  const trigger = {
                    className: 'sb-tear-plate',
                    'aria-label': label,
                    title: label,
                    onClick: (e: React.MouseEvent<HTMLElement>) => {
                      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                      e.preventDefault();
                      galleryTrigger.current = e.currentTarget;
                      setLightbox({ src, alt });
                    },
                  };
                  const image = <img src={src} alt={alt} />;
                  // Preserve native link actions for web images. Vault resource
                  // URLs must stay inside the viewer, never become navigation targets.
                  return normalizeAssetPath(src) === src || isHttpUrl(src)
                    ? <a key={src} {...trigger} href={src} target="_blank" rel="noopener noreferrer">{image}</a>
                    : <button key={src} {...trigger} type="button">{image}</button>;
                })}
              </div>
            )}

            {screenshotCaption && <p className="sb-tear-caption">{screenshotCaption}</p>}

            {paragraphs.length > 0 && (
              <div className="sb-drawer-fulltext sb-tear-prose">
                {paragraphs.map((para, idx) => {
                  const isClipped = clippedTexts.has(para);
                  return (
                    <div
                      key={idx}
                      className="sb-clip-para"
                      data-clipped={isClipped ? 'true' : undefined}
                      onClick={e => {
                        const sel = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
                        if (sel && sel.length > 0) return;
                        if ((e?.target as HTMLElement | null)?.closest?.('button, a')) return;
                        handleClipParagraph(para, idx, false, { x: e?.clientX, y: e?.clientY });
                      }}
                    >
                      <p className="sb-riso-highlight">{para}</p>
                      <button
                        type="button"
                        className="sb-snip-btn"
                        data-clip-para={idx}
                        aria-label={`Clip verbatim as ${activeCat}`}
                        title={`Clip verbatim as ${activeCat}`}
                        onClick={e => handleClipParagraph(para, idx, false, { x: e?.clientX, y: e?.clientY })}
                      >
                        CLIP ✂
                      </button>
                      {snipFlash && !snipFlash.dock && snipFlash.idx === idx && (
                        <span key={`snip-${snipFlash.seq}`} className="sb-sfx-pop" aria-hidden="true">SNIP!</span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* CARD 02 / 03 · COLLABORATOR READ (Lavender Riso Proof Sheet) */}
        <section
          className="sb-fan-card card-ai"
          data-deck-card="ai"
          data-pos={aiPos}
          onClickCapture={backCardCapture('ai', aiPos)}
          onClick={aiPos !== 0 ? () => bringToFront('ai') : undefined}
        >
          <header
            className="sb-fan-tabbar"
            inert={aiPos !== 0 || undefined}
            aria-hidden={aiPos !== 0 || undefined}
          >
            <div className="sb-fan-tab-left">
              <span className="sb-fan-who">Collaborator read</span>
              {linkedAI.length > 0 && (
                <span className="sb-fan-meta">· {linkedAI.length}</span>
              )}
            </div>
          </header>

          <div
            className="sb-fan-body"
            inert={aiPos !== 0 || undefined}
            aria-hidden={aiPos !== 0 || undefined}
          >
            {linkedAI.length > 0 ? (
              <div className="sb-drawer-stack">
                {linkedAI.map(note => (
                  <AINoteView key={note.id} note={note} />
                ))}
              </div>
            ) : (
              <div className="sb-fan-empty">
                No collaborator read attached to this card yet. Ask your local coding agent to annotate this item in{' '}
                <code>content/boards/{board.slug}.json</code>.
              </div>
            )}
          </div>
        </section>

        {/* CARD 03 / 03 · BUTTER-YELLOW RULED LEGAL PAD (Margin Cuts + Live Star Chorus) */}
        <section
          className="sb-fan-card card-cuts"
          data-deck-card="cuts"
          data-pos={cutsPos}
          onClickCapture={backCardCapture('cuts', cutsPos)}
          onClick={cutsPos !== 0 ? () => bringToFront('cuts') : undefined}
        >
          <header
            className="sb-fan-tabbar"
            inert={cutsPos !== 0 || undefined}
            aria-hidden={cutsPos !== 0 || undefined}
          >
            <div className="sb-fan-tab-left">
              <span className="sb-fan-who is-pad-ink">Margin cuts</span>
              {totalClips > 0 && <span className="sb-fan-meta">· {totalClips}</span>}
            </div>
          </header>

          <div
            className="sb-fan-body"
            inert={cutsPos !== 0 || undefined}
            aria-hidden={cutsPos !== 0 || undefined}
          >
            <div className="sb-cutouts-stack">
              {sessionClips.map(clip => (
                <article key={clip.id} className="sb-cutout" data-cutout-card>
                  <div className="sb-cutout-top">
                    <span
                      className={`sb-cutout-stamp st-${clip.cat}`}
                      style={{ ['--st-rot' as string]: `${cutsGeom.stickerTiltDeg}deg` }}
                    >
                      {clip.cat}
                    </span>
                    <span>
                      {clip.who}
                      <button
                        type="button"
                        className="sb-cutout-rm"
                        aria-label="Remove clipped note"
                        title="Remove clipped note"
                        onClick={() => setSessionClips(prev => prev.filter(c => c.id !== clip.id))}
                      >
                        ×
                      </button>
                    </span>
                  </div>
                  <p className="sb-cutout-text">“{clip.text}”</p>
                </article>
              ))}

              {linkedJudgments.map(note => {
                const { cat, body } = note;
                const isVerbatimClip = note.quote !== null;
                const isEditableTake =
                  editable && Boolean(onUpdateNote) && (!isVerbatimClip || activeEditNoteId === note.id);
                const noteRows = Math.max(
                  2,
                  Math.min(8, Math.ceil(Math.max(body.length, 1) / 46) + (body.match(/\n/g)?.length ?? 0)),
                );
                return (
                  <article key={note.id} className="sb-cutout" data-cutout-card>
                    <div className="sb-cutout-top">
                      <span
                        className={`sb-cutout-stamp st-${cat.replace(/\s+/g, '-')}`}
                        style={{ ['--st-rot' as string]: `${cutsGeom.tabTiltDeg}deg` }}
                      >
                        {cat}
                      </span>
                      <span>
                        On canvas
                        {editable && onDeleteNote && (
                          <button
                            type="button"
                            className="sb-cutout-rm"
                            aria-label="Remove clipped note from board"
                            title="Remove clipped note from board"
                            onClick={() => onDeleteNote(note.id)}
                          >
                            ×
                          </button>
                        )}
                      </span>
                    </div>
                    {isEditableTake ? (
                      <textarea
                        ref={el => {
                          if (el) noteInputRefs.current.set(note.id, el);
                          else noteInputRefs.current.delete(note.id);
                        }}
                        className="sb-cutout-input"
                        data-cutout-note-input={note.id}
                        aria-label="Edit margin note"
                        rows={noteRows}
                        value={note.text}
                        placeholder="Write your take or next experiment..."
                        onFocus={() => setActiveEditNoteId(note.id)}
                        onBlur={() => setActiveEditNoteId(cur => (cur === note.id ? null : cur))}
                        onChange={e => onUpdateNote?.(note.id, e.target.value)}
                      />
                    ) : (
                      <p className="sb-cutout-text">{body}</p>
                    )}
                  </article>
                );
              })}

              {totalClips === 0 && (
                <div className="sb-pin-empty">
                  {paragraphs.length > 0 ? (
                    <>
                      Click any paragraph or <strong>CLIP ✂</strong> on the source — or bop the red button below — to
                      highlight & save a quote{editable ? ' onto the board' : ' here'}.
                    </>
                  ) : (
                    <>
                      No text paragraphs to clip{editable ? '. Use + Margin Note below to jot your take.' : '.'}
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Live Animated Rubber Hose Star Chorus dancing directly on the ruled butter-yellow pad */}
            {cutsPos === 0 && (
              <div className="sb-pad-chorus-row">
                <StarChorusRating
                  rating={effectiveRating}
                  editable={editable && Boolean(onSetRating)}
                  label={`Conviction rating for ${item.title}`}
                  onChange={next => onSetRating?.(next)}
                />
              </div>
            )}

            {(editable || item.tags.length > 0 || Boolean(item.notes)) && (
              <div className="sb-paper-filing">
                {editable ? (
                  <>
                    <input
                      type="text"
                      className="sb-field-input sb-paper-line-input"
                      aria-label="Tags"
                      value={tagDraft}
                      placeholder="#tags, comma-separated"
                      onCompositionStart={() => {
                        tagComposingRef.current = true;
                      }}
                      onCompositionEnd={() => {
                        tagComposingRef.current = false;
                      }}
                      onChange={e => {
                        tagDirtyRef.current = true;
                        setTagDraft(e.target.value);
                      }}
                      onBlur={e => {
                        tagComposingRef.current = false;
                        if (!tagDirtyRef.current) return;
                        tagDirtyRef.current = false;
                        commitTags(e.target.value);
                      }}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          const isComposing =
                            tagComposingRef.current ||
                            Boolean(e.nativeEvent?.isComposing) ||
                            e.keyCode === 229 ||
                            (e.nativeEvent as KeyboardEvent | undefined)?.keyCode === 229;
                          if (isComposing) return;
                          e.preventDefault();
                          if (!tagDirtyRef.current) return;
                          tagDirtyRef.current = false;
                          commitTags(tagDraft);
                        }
                      }}
                    />
                    <textarea
                      className="sb-field-textarea sb-paper-note-input"
                      aria-label="Margin thoughts"
                      rows={3}
                      value={item.notes ?? ''}
                      placeholder="Write a margin thought directly on the pad..."
                      onChange={e => onUpdateNotes?.(e.target.value)}
                    />
                  </>
                ) : (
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

                {editable && (
                  <div className="sb-drawer-actions">
                    {onAddLinkedJudgment && (
                      <button
                        type="button"
                        className="sb-paper-action"
                        aria-label="+ Margin Note"
                        title="Add margin note on canvas (⌘N)"
                        onClick={() => {
                          focusNewestNoteRef.current = true;
                          bringToFront('cuts');
                          onAddLinkedJudgment();
                        }}
                      >
                        + Margin Note
                      </button>
                    )}
                    {onDeleteItem && (
                      <button
                        type="button"
                        className="sb-paper-action is-danger"
                        aria-label="Remove from board (⌘Z to undo)"
                        title="Remove from board (⌘Z to undo)"
                        onClick={onDeleteItem}
                      >
                        Remove from Board
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Bottom Tactile Studio Dock: Deck Riffle Tabs + Die-Cut Stamp Category + Smiling Rubber Hose Snip + Verdict */}
      <div className="sb-fan-dock" role="toolbar" aria-labelledby={dockLabelId} inert={Boolean(lightbox) || undefined}>
        <div className="sb-fan-deck-tabs" role="group" aria-labelledby={tabsLabelId}>
          <button
            type="button"
            data-deck-tab="source"
            aria-pressed={frontCard === 'source'}
            aria-label="Source: view original post (1)"
            title="Source: view original post (1)"
            className={`sb-fan-tab-btn ${frontCard === 'source' ? 'is-front' : ''}`}
            onClick={() => bringToFront('source')}
          >
            Source
          </button>
          <button
            type="button"
            data-deck-tab="ai"
            aria-pressed={frontCard === 'ai'}
            aria-label="AI Read: collaborator notes (2)"
            title="AI Read: collaborator notes (2)"
            className={`sb-fan-tab-btn ${frontCard === 'ai' ? 'is-front' : ''}`}
            onClick={() => bringToFront('ai')}
          >
            AI Read{linkedAI.length > 0 ? ` (${linkedAI.length})` : ''}
          </button>
          <button
            type="button"
            data-deck-tab="cuts"
            aria-pressed={frontCard === 'cuts'}
            aria-label="Cuts: clipped quotes and notes (3)"
            title="Cuts: clipped quotes and notes (3)"
            className={`sb-fan-tab-btn ${frontCard === 'cuts' ? 'is-front' : ''}`}
            onClick={() => bringToFront('cuts')}
          >
            Cuts ({totalClips})
          </button>
        </div>

        <span className="sb-fan-dock-sep" aria-hidden="true" />

        <ZoomControls zoom={zoom} setZoom={setZoom} />
        <span className="sb-fan-dock-sep" aria-hidden="true" />

        <div className="sb-cat-picker" role="group" aria-labelledby={catLabelId}>
          {(['PRINCIPLE', 'ANTI-PATTERN', 'TEST-NEXT'] as const).map(cat => (
            <button
              key={cat}
              type="button"
              aria-pressed={activeCat === cat}
              aria-label={`Stamp next clip as ${cat}`}
              title={`Stamp next clip as ${cat}`}
              className={`sb-cat-btn cat-${cat} ${activeCat === cat ? 'is-active' : ''}`}
              onClick={() => setActiveCat(cat)}
            >
              {cat}
            </button>
          ))}
        </div>

        {paragraphs.length > 0 && (
          <>
            <span className="sb-fan-dock-sep" aria-hidden="true" />
            <div className="sb-fan-hose-slot">
              {snipFlash?.dock && (
                <span
                  key={`dock-snip-${snipFlash.seq}`}
                  className="sb-sfx-pop sb-dock-snip-pop"
                  aria-hidden="true"
                >
                  SNIP!
                </span>
              )}
              <hose-button
                type="button"
                aria-label={`Quick-clip lead paragraph as ${activeCat}`}
                title={`Quick-clip lead paragraph as ${activeCat}`}
                onClick={e => {
                  if (paragraphs[0]) {
                    handleClipParagraph(paragraphs[0], 0, true, { x: e?.clientX, y: e?.clientY });
                  }
                }}
              >
                Clip lead paragraph
              </hose-button>
            </div>
          </>
        )}

        {editable && onSetVerdict && (() => {
          const activeStop = VERDICT_STOPS.find(s => s.value === item.verdict) ?? VERDICT_STOPS[1];
          const displayPos = verdictDragRatio !== null ? verdictDragRatio * 2 : activeStop.pos;
          const previewVerdict: Verdict =
            verdictDragRatio === null
              ? item.verdict
              : verdictDragRatio < 0.33
                ? 'reject'
                : verdictDragRatio > 0.67
                  ? 'keep'
                  : 'none';
          const ratioFromClientX = (clientX: number): number => {
            const rail = verdictRailRef.current;
            if (!rail) return activeStop.pos / 2;
            const rect = rail.getBoundingClientRect();
            if (rect.width <= 0) return activeStop.pos / 2;
            return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
          };
          const handleVerdictPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
            if (e.button !== 0 || e.isPrimary === false) return;
            verdictDragOriginXRef.current = e.clientX;
            verdictDragMovedRef.current = false;
            if (!verdictRailRef.current) return;
            const onMove = (me: PointerEvent) => {
              if (!verdictDragMovedRef.current && Math.abs(me.clientX - verdictDragOriginXRef.current) > 5) {
                verdictDragMovedRef.current = true;
              }
              if (verdictDragMovedRef.current) setVerdictDragRatio(ratioFromClientX(me.clientX));
            };
            const onUp = (ue: PointerEvent) => {
              window.removeEventListener('pointermove', onMove);
              window.removeEventListener('pointerup', onUp);
              window.removeEventListener('pointercancel', onUp);
              if (verdictDragMovedRef.current) {
                const finalRatio = ratioFromClientX(ue.clientX);
                const snapped: Verdict = finalRatio < 0.33 ? 'reject' : finalRatio > 0.67 ? 'keep' : 'none';
                setVerdictDragRatio(null);
                if (snapped !== item.verdict) onSetVerdict(snapped);
              } else {
                setVerdictDragRatio(null);
              }
            };
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
            window.addEventListener('pointercancel', onUp);
          };
          return (
            <>
              <span className="sb-fan-dock-sep" aria-hidden="true" />
              <div
                ref={verdictRailRef}
                className={`sb-fan-verdict-group sb-hose-verdict-slider mode-${previewVerdict} ${verdictDragRatio !== null ? 'is-dragging' : ''}`}
                role="group"
                aria-labelledby={verdictLabelId}
                data-verdict-pos={activeStop.pos}
                onPointerDown={handleVerdictPointerDown}
              >
                <div className="sb-hose-track-ticks" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </div>
                <div
                  className={`sb-hose-verdict-puck mode-${previewVerdict}`}
                  aria-hidden="true"
                  style={{ transform: `translateX(${(displayPos * 100).toFixed(2)}%)` }}
                >
                  <svg className="sb-hose-glove" viewBox="0 0 22 22" width="15" height="15">
                    <path
                      d="M7 13V6.8a1.5 1.5 0 1 1 3 0V10m0-3.8a1.5 1.5 0 1 1 3 0V10m0-2.7a1.5 1.5 0 1 1 3 0v5.2c0 3.2-2.1 5.3-5.2 5.3H9.5c-2.6 0-4.7-1.9-5.3-4.3l-.9-3.1a1.5 1.5 0 0 1 2.7-1.1L7 11"
                      fill="#fffdf9"
                      stroke="#251d16"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path d="M9.5 13.8v1.9M12.2 13.8v1.9" stroke="#251d16" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                  {previewVerdict === 'keep' && (
                    <svg className="sb-hose-spark" viewBox="0 0 28 12" width="24" height="10">
                      <path d="M14 1v5M5 4l3 3M23 4l-3 3" stroke="#d99214" strokeWidth="2.1" strokeLinecap="round" />
                    </svg>
                  )}
                </div>
                {VERDICT_STOPS.map(stop => (
                  <button
                    key={stop.value}
                    type="button"
                    aria-pressed={item.verdict === stop.value}
                    aria-label={stop.hint}
                    title={stop.hint}
                    className={`sb-verdict-btn ${item.verdict === stop.value ? 'is-active' : ''} v-${stop.value}`}
                    data-glyph={stop.glyph}
                    onClick={() => {
                      if (verdictDragMovedRef.current) {
                        verdictDragMovedRef.current = false;
                        return;
                      }
                      onSetVerdict(stop.value);
                    }}
                  >
                    {stop.label}
                  </button>
                ))}
              </div>
            </>
          );
        })()}
      </div>

      {lightbox && <ImageLightbox {...lightbox} onClose={() => setLightbox(null)} />}

      {/* Deterministic ink-burst particles when snipping verbatim quotes */}
      {inkBurst && (
        <div className="sb-ink-burst-layer" aria-hidden="true" key={inkBurst.seq}>
          {burstParticles.map((p, i) => (
            <span
              key={i}
              className={p.type === 'star' ? 'sb-burst-star' : 'sb-burst-dot'}
              style={{
                left: `${p.x}px`,
                top: `${p.y}px`,
                ['--bx' as string]: `${Math.round(p.vx * 0.22)}px`,
                ['--by' as string]: `${Math.round(p.vy * 0.22)}px`,
                ['--br' as string]: `${Math.round((p.rotation * 180) / Math.PI)}deg`,
                ['--dur' as string]: `${Math.round(p.lifetime * 900)}ms`,
                ...(p.type === 'star'
                  ? { color: BURST_COLORS[i % BURST_COLORS.length] }
                  : {
                      width: `${Math.max(4, Math.round(p.radius * 2.4))}px`,
                      height: `${Math.max(4, Math.round(p.radius * 2.4))}px`,
                      backgroundColor: BURST_COLORS[i % BURST_COLORS.length],
                    }),
              }}
            >
              {p.type === 'star' ? '✦' : null}
            </span>
          ))}
        </div>
      )}
    </aside>
  );
};
