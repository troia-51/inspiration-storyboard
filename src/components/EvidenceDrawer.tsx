import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { parseReadableBlocks, type ArticleBlock } from '../core/articleExtractor';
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
import { paintPausedRating, pauseRubberHose, type HoseRatingElement } from '../core/rubberHoseBridge';
import { createInkBurst } from '../core/tactileEngine';
import { useAssetResolver } from '../api/AssetResolverContext';
import { buildTooltipProps, useTooltipHostMode } from '../api/TooltipHostContext';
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
import { useDeckSwipe } from './useDeckSwipe';
import { VerdictPlunger } from './VerdictPlunger';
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

function domainFromUrl(raw?: string): string {
  if (!raw) return '';
  try {
    return new URL(raw).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function blockClipText(block: ArticleBlock): string {
  switch (block.kind) {
    case 'list':
      return block.items.map((entry, idx) => (block.ordered ? `${idx + 1}. ${entry}` : `- ${entry}`)).join('\n');
    case 'code':
      return block.code;
    default:
      return block.text;
  }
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

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const syncValue = () => {
      if (el.ready && el.set) {
        el.set(rating, true);
        paintPausedRating(el);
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
  const tooltipMode = useTooltipHostMode();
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
          type="button" className="sb-image-toggle"
          {...buildTooltipProps(tooltipMode, { ariaLabel: toggleLabel, title: toggleLabel })}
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
        <InspectorClose label="Close image lightbox" tooltipPosition="top" onClose={onClose} />
      </div>
    </div>
  );
}

const SourcePaper = React.memo(function SourcePaper({ tornPath, verdict }: { tornPath: string; verdict: Verdict }) {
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

const SourceGallery = React.memo(function SourceGallery({ children }: { children: React.ReactElement[] }) {
  if (!children.length) return null;
  return <div className={`sb-tear-gallery count-${Math.min(children.length, 2)}`}>{children}</div>;
});

const SourceProse = React.memo(function SourceProse({ item, rawBody, truncated = false, children }: {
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

const CollaboratorRead = React.memo(function CollaboratorRead({ linkedAI, slug }: {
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

const Cutouts = React.memo(function Cutouts({ editable, hasParagraphs, children }: {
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

const PaperFiling = React.memo(function PaperFiling({ item, children }: { item: CanvasItem; children: React.ReactNode }) {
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

interface EvidenceDrawerProps {
  item: CanvasItem | null;
  board: BoardDocument | null;
  editable: boolean;
  onClose: () => void;
  onSetVerdict?: (verdict: Verdict) => void;
  onSetRating?: (rating: StarRating) => void;
  onUpdateNotes?: (notes: string) => void;
  onUpdateTags?: (tags: string[]) => void;
  onOpenVaultFile?: (vaultPath: string) => void;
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
  onOpenVaultFile,
  onDeleteItem,
  onAddLinkedJudgment,
  onClipQuote,
  onUpdateNote,
  onDeleteNote,
}) => {
  const [deckOrder, setDeckOrder] = useState<DeckOrder>(INITIAL_DECK_ORDER);
  const orderRef = useRef(deckOrder);
  const flipPause = useRef<{ timer: number; resume: () => void } | null>(null);
  const [tagDraft, setTagDraft] = useState(() => item ? item.tags.join(', ') : '');
  const tagDirtyRef = useRef(false);
  const tagComposingRef = useRef(false);
  const drawerRef = useRef<HTMLElement | null>(null);
  const deckRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(DEFAULT_INSPECTOR_ZOOM);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
  const galleryTrigger = useRef<HTMLElement | null>(null);
  const drawerLabelId = useId();
  const dockLabelId = useId();
  const [activeEditNoteId, setActiveEditNoteId] = useState<string | null>(null);
  const resolveAsset = useAssetResolver();
  const tooltipMode = useTooltipHostMode();
  const noteInputRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map());
  const prevNoteIdsRef = useRef<Set<string>>(new Set());
  const focusNewestNoteRef = useRef(false);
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

  const settleFlip = useCallback(() => {
    const pause = flipPause.current;
    if (!pause) return;
    window.clearTimeout(pause.timer);
    pause.resume();
    flipPause.current = null;
  }, []);

  const flipDeck = useCallback((cmd: DeckCardId | 1 | -1) => {
    const order = orderRef.current;
    const next = typeof cmd === 'number' ? stepDeckCard(order, cmd) : bringDeckCardToFront(order, cmd);
    if (next === order) return;

    const pause = flipPause.current;
    if (pause) window.clearTimeout(pause.timer);
    const resume = pause?.resume ?? pauseRubberHose();
    if (resume) flipPause.current = { resume, timer: window.setTimeout(settleFlip, 320) };
    orderRef.current = next;
    setDeckOrder(next);
  }, [settleFlip]);

  useLayoutEffect(() => {
    orderRef.current = INITIAL_DECK_ORDER;
    setDeckOrder(INITIAL_DECK_ORDER);
    return settleFlip;
  }, [board?.id, item?.id, settleFlip]);

  useEffect(() => {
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
  useDeckSwipe(deckRef, { active: isOpen && !lightbox, onStep: flipDeck });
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
      flipDeck(cmd);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, lightbox, flipDeck]);

  const rawBody = useMemo(() => {
    if (!item) return '';
    const firstNonBlank = (...vals: Array<string | undefined>) =>
      vals.find(v => typeof v === 'string' && v.trim().length > 0) ?? '';
    if (item.xData) return firstNonBlank(item.xData.text, item.xData.article?.previewText, item.description);
    if (item.githubData) return firstNonBlank(item.githubData.body, item.githubData.description, item.description);
    if (item.articleData) return firstNonBlank(item.articleData.content, item.articleData.excerpt, item.description);
    return firstNonBlank(item.description, item.pinterestData?.description);
  }, [item]);

  const useStructuredBlocks = Boolean(item?.articleData?.content || item?.githubData?.body);

  const structuredBlocks = useMemo(() => {
    if (!useStructuredBlocks || !rawBody) return null;
    return parseReadableBlocks(rawBody);
  }, [useStructuredBlocks, rawBody]);

  const paragraphs = useMemo(() => {
    if (useStructuredBlocks || !rawBody) return [];
    const chunks = rawBody
      .split(/\r?\n[ \t]*\r?\n/)
      .map(s => s.replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, ''))
      .filter(s => s.trim().length > 0);
    return chunks.length > 0 ? chunks : [rawBody];
  }, [useStructuredBlocks, rawBody]);

  const hasClippableProse = structuredBlocks ? structuredBlocks.length > 0 : paragraphs.length > 0;
  const isTruncatedBody = Boolean(item?.articleData?.truncated || item?.githubData?.truncated);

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

  const triggerInkBurst = useCallback((clientX?: number, clientY?: number) => {
    if (!sourceGeom) return;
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
  }, [sourceGeom]);

  const totalClips = linkedJudgments.length + sessionClips.length;

  const images = useMemo(() => {
    if (!item) return [];
    return [
      ...(item.xData?.article?.coverAsset ? [item.xData.article.coverAsset] : []),
      ...(item.xData?.mediaAssets ?? []),
      ...(item.pinterestData?.imageAsset ? [item.pinterestData.imageAsset] : []),
      ...(item.githubData?.ogAsset ? [item.githubData.ogAsset] : []),
      ...(item.screenshotData?.imageAsset ? [item.screenshotData.imageAsset] : []),
      ...(item.thumbnailAsset ? [item.thumbnailAsset] : []),
      ...(item.articleData?.mediaAssets ?? []),
    ]
      .map(src => resolveAsset(src) ?? src)
      .filter((v, i, arr) => Boolean(v) && arr.indexOf(v) === i);
  }, [item, resolveAsset]);

  const whoLabel = !item
    ? ''
    : item.vaultLink
      ? 'VAULT NOTE'
      : item.xData
        ? `@${item.xData.handle}`
        : item.githubData
          ? (item.githubData.entityKind === 'issue' || item.githubData.entityKind === 'pr') &&
            item.githubData.number !== undefined
            ? `${item.githubData.owner}/${item.githubData.repo}#${item.githubData.number}`
            : `${item.githubData.owner}/${item.githubData.repo}`
          : item.articleData
            ? item.articleData.siteName || domainFromUrl(item.url) || 'ARTICLE'
            : item.sourceKind.toUpperCase();

  const handleClipParagraph = useCallback((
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
      onClipQuote(text, 'PRINCIPLE');
    } else {
      clipSeqRef.current += 1;
      setSessionClips(prev => [
        { id: `clip-${Date.now()}-${clipSeqRef.current}-${idx}`, cat: 'PRINCIPLE', who: `${whoLabel} ¶${idx + 1}`, text },
        ...prev,
      ]);
    }
    if (flipToCuts) {
      flipDeck('cuts');
    }
  }, [editable, onClipQuote, whoLabel, triggerInkBurst, flipDeck]);

  const sourceTitle = useMemo(() => item && (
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
  ), [item, resolveAsset]);

  const gallery = useMemo(() => {
    if (!item) return [];
    return images.map((src, idx) => {
      const alt = `${item.title} ${idx + 1}`;
      const label = `Open image ${idx + 1} for ${item.title}`;
      const trigger = {
        className: 'sb-tear-plate',
        ...buildTooltipProps(tooltipMode, { ariaLabel: label, title: label }),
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
    });
  }, [images, item, tooltipMode]);

  const paragraphNodes = useMemo(() => {
    if (structuredBlocks) {
      return structuredBlocks.map((block, idx) => {
        const clipText = blockClipText(block);
        const isClipped = clippedTexts.has(clipText);
        if (block.kind === 'code') {
          return (
            <div
              key={idx}
              className="sb-doc-code-wrap"
              data-doc-block="code"
              data-clipped={isClipped ? 'true' : undefined}
            >
              <div className="sb-doc-code-head">
                <span className="sb-doc-code-lang">{block.language || 'code'}</span>
                <button
                  type="button"
                  className="sb-snip-btn is-inline"
                  data-clip-para={idx}
                  {...buildTooltipProps(tooltipMode, { ariaLabel: 'Clip code snippet', title: 'Clip code snippet' })}
                  onClick={e => handleClipParagraph(clipText, idx, false, { x: e?.clientX, y: e?.clientY })}
                >
                  CLIP ✂
                </button>
              </div>
              <pre className="sb-doc-code" data-scroll-x-contain="true" tabIndex={0}>
                <code>{block.code}</code>
              </pre>
              {snipFlash && !snipFlash.dock && snipFlash.idx === idx && (
                <span key={`snip-${snipFlash.seq}`} className="sb-sfx-pop" aria-hidden="true">SNIP!</span>
              )}
            </div>
          );
        }

        const onBlockClick = (e: React.MouseEvent<HTMLDivElement>) => {
          const sel = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
          if (sel && sel.length > 0) return;
          if ((e?.target as HTMLElement | null)?.closest?.('button, a')) return;
          handleClipParagraph(clipText, idx, false, { x: e?.clientX, y: e?.clientY });
        };

        let bodyNode: React.ReactNode;
        let blockClass = 'sb-clip-para';
        if (block.kind === 'heading') {
          blockClass = `sb-clip-para sb-doc-block-heading is-h${block.level}`;
          const HeadingTag = block.level <= 2 ? 'h3' : 'h4';
          bodyNode = <HeadingTag className="sb-doc-heading sb-riso-highlight">{block.text}</HeadingTag>;
        } else if (block.kind === 'quote') {
          blockClass = 'sb-clip-para sb-doc-block-quote';
          bodyNode = (
            <blockquote className="sb-doc-quote">
              <span className="sb-riso-highlight">{block.text}</span>
            </blockquote>
          );
        } else if (block.kind === 'list') {
          blockClass = 'sb-clip-para sb-doc-block-list';
          const ListTag = block.ordered ? 'ol' : 'ul';
          bodyNode = (
            <ListTag className="sb-doc-list">
              {block.items.map((entry, itemIdx) => (
                <li key={itemIdx}>
                  <span className="sb-riso-highlight">{entry}</span>
                </li>
              ))}
            </ListTag>
          );
        } else {
          bodyNode = <p className="sb-riso-highlight">{block.text}</p>;
        }

        return (
          <div
            key={idx}
            className={blockClass}
            data-doc-block={block.kind}
            data-clipped={isClipped ? 'true' : undefined}
            onClick={onBlockClick}
          >
            {bodyNode}
            <button
              type="button"
              className="sb-snip-btn"
              data-clip-para={idx}
              {...buildTooltipProps(tooltipMode, { ariaLabel: 'Clip verbatim quote', title: 'Clip verbatim quote' })}
              onClick={e => handleClipParagraph(clipText, idx, false, { x: e?.clientX, y: e?.clientY })}
            >
              CLIP ✂
            </button>
            {snipFlash && !snipFlash.dock && snipFlash.idx === idx && (
              <span key={`snip-${snipFlash.seq}`} className="sb-sfx-pop" aria-hidden="true">SNIP!</span>
            )}
          </div>
        );
      });
    }

    return paragraphs.map((para, idx) => {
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
            {...buildTooltipProps(tooltipMode, { ariaLabel: 'Clip verbatim quote', title: 'Clip verbatim quote' })}
            onClick={e => handleClipParagraph(para, idx, false, { x: e?.clientX, y: e?.clientY })}
          >
            CLIP ✂
          </button>
          {snipFlash && !snipFlash.dock && snipFlash.idx === idx && (
            <span key={`snip-${snipFlash.seq}`} className="sb-sfx-pop" aria-hidden="true">SNIP!</span>
          )}
        </div>
      );
    });
  }, [structuredBlocks, paragraphs, clippedTexts, snipFlash, handleClipParagraph, tooltipMode]);

  const cutouts = useMemo(() => {
    if (!cutsGeom || !totalClips) return null;
    return (
      <>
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
                  {...buildTooltipProps(tooltipMode, { ariaLabel: 'Remove clipped note', title: 'Remove clipped note' })}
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
                      {...buildTooltipProps(tooltipMode, {
                        ariaLabel: 'Remove clipped note from board', title: 'Remove clipped note from board',
                      })}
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
      </>
    );
  }, [cutsGeom, totalClips, sessionClips, linkedJudgments, editable, activeEditNoteId, onUpdateNote, onDeleteNote, tooltipMode]);

  const filingFields = useMemo(() => {
    if (!editable || !item) return null;
    const removeLabel = item.vaultLink ? 'Remove from board (⌘Z to undo)' : 'Return card to Inbox (⌘Z to undo)';
    const commitTags = (raw: string) => {
      onUpdateTags?.(
        raw
          .split(',')
          .map(s => s.trim())
          .filter(Boolean),
      );
    };

    return (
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
        <div className="sb-drawer-actions">
          {onAddLinkedJudgment && (
            <button
              type="button"
              className="sb-paper-action"
              {...buildTooltipProps(tooltipMode, {
                ariaLabel: '+ Margin Note', title: 'Add margin note on canvas (N)',
              })}
              onClick={() => {
                focusNewestNoteRef.current = true;
                flipDeck('cuts');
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
              data-source-remove
              {...buildTooltipProps(tooltipMode, { ariaLabel: removeLabel, title: removeLabel })}
              onClick={onDeleteItem}
            >
              {item.vaultLink ? 'Remove from board' : 'Return to Inbox'}
            </button>
          )}
        </div>
      </>
    );
  }, [editable, item, tagDraft, onUpdateTags, onUpdateNotes, onAddLinkedJudgment, flipDeck, onDeleteItem, tooltipMode]);

  const deckControls = useMemo(() => item && (
    <>
      {editable && onSetVerdict && (
        <VerdictPlunger
          itemId={item.id}
          verdict={item.verdict}
          onSetVerdict={onSetVerdict}
          alwaysVisible
          className="sb-modal-plunger"
        />
      )}
      <button
        type="button"
        className="sb-icon-close sb-fan-close-pin"
        onClick={onClose}
        {...buildTooltipProps(tooltipMode, { ariaLabel: 'Close detail deck', title: 'Close (Esc)' })}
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
    </>
  ), [item, editable, onSetVerdict, onClose, tooltipMode]);

  const zoomControls = useMemo(() => <ZoomControls zoom={zoom} setZoom={setZoom} />, [zoom]);

  if (!item || !board || !sourceGeom || !cutsGeom) return null;

  const sourcePos = getDeckPosition(deckOrder, 'source');
  const aiPos = getDeckPosition(deckOrder, 'ai');
  const cutsPos = getDeckPosition(deckOrder, 'cuts');
  const effectiveRating = defaultCardRating(item.verdict, item.rating);

  const changeRating = (next: StarRating) => {
    settleFlip();
    onSetRating?.(next);
  };

  const backCardCapture = (card: DeckCardId, pos: 0 | 1 | 2) =>
    pos !== 0
      ? (e: React.MouseEvent<HTMLElement>) => {
          e.preventDefault();
          e.stopPropagation();
          flipDeck(card);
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
      {/* Physical 3-Card Excalidraw Riso Zine Index Deck */}
      <div ref={deckRef} className="sb-fan-deck" inert={Boolean(lightbox) || undefined}>
        {deckControls}

        {/* CARD 01 / 03 · RISO TORN-EDGE PRIMARY SOURCE */}
        <section
          className={`sb-fan-card card-source is-torn-sheet ${item.verdict === 'keep' ? 'is-keep' : ''} ${item.verdict === 'reject' ? 'is-reject' : ''}`}
          data-deck-card="source"
          data-pos={sourcePos}
          onClickCapture={backCardCapture('source', sourcePos)}
          onClick={sourcePos !== 0 ? () => flipDeck('source') : undefined}
        >
          <SourcePaper tornPath={sourceGeom.tornPath} verdict={item.verdict} />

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
              {!item.xData && item.articleData?.publishedAt && (
                <span className="sb-fan-meta">· {formatShortDate(item.articleData.publishedAt)}</span>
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
              {item.vaultLink && onOpenVaultFile && (
                <button
                  type="button"
                  className="sb-tear-orig-link"
                  {...buildTooltipProps(tooltipMode, { ariaLabel: 'Open in Obsidian', title: 'Open in Obsidian' })}
                  onClick={e => {
                    e.stopPropagation();
                    onOpenVaultFile(item.vaultLink!.path);
                  }}
                >
                  Open in Obsidian ↗
                </button>
              )}
              {item.url && (
                <a
                  className="sb-tear-orig-link"
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  {...buildTooltipProps(tooltipMode, {
                    ariaLabel: 'Open original post in browser', title: 'Open original post in browser',
                  })}
                  onClick={e => e.stopPropagation()}
                >
                  Original ↗
                </a>
              )}
            </div>
          </header>

          <div
            className="sb-fan-body"
            inert={sourcePos !== 0 || undefined}
            aria-hidden={sourcePos !== 0 || undefined}
          >
            <div className="sb-fan-source-head">
              {sourceTitle}
              {sourcePos === 0 && (
                <StarChorusRating
                  rating={effectiveRating}
                  editable={editable && Boolean(onSetRating)}
                  compact
                  label={`Star rating for ${item.title}`}
                  onChange={changeRating}
                />
              )}
            </div>

            <SourceGallery>{gallery}</SourceGallery>
            <SourceProse item={item} rawBody={rawBody} truncated={isTruncatedBody}>{paragraphNodes}</SourceProse>
          </div>
        </section>

        {/* CARD 02 / 03 · COLLABORATOR READ (Lavender Riso Proof Sheet) */}
        <section
          className="sb-fan-card card-ai"
          data-deck-card="ai"
          data-pos={aiPos}
          onClickCapture={backCardCapture('ai', aiPos)}
          onClick={aiPos !== 0 ? () => flipDeck('ai') : undefined}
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
            <CollaboratorRead linkedAI={linkedAI} slug={board.slug} />
          </div>
        </section>

        {/* CARD 03 / 03 · BUTTER-YELLOW RULED LEGAL PAD (Margin Cuts + Live Star Chorus) */}
        <section
          className="sb-fan-card card-cuts"
          data-deck-card="cuts"
          data-pos={cutsPos}
          onClickCapture={backCardCapture('cuts', cutsPos)}
          onClick={cutsPos !== 0 ? () => flipDeck('cuts') : undefined}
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
            <Cutouts editable={editable} hasParagraphs={hasClippableProse}>{cutouts}</Cutouts>

            {/* Live Animated Rubber Hose Star Chorus dancing directly on the ruled butter-yellow pad */}
            {cutsPos === 0 && (
              <div className="sb-pad-chorus-row">
                <StarChorusRating
                  rating={effectiveRating}
                  editable={editable && Boolean(onSetRating)}
                  label={`Conviction rating for ${item.title}`}
                  onChange={changeRating}
                />
              </div>
            )}

            <PaperFiling item={item}>{filingFields}</PaperFiling>
          </div>
        </section>
      </div>

      {/* Minimal floating zoom pill — cards flip directly by clicking their fanned edges (or 1/2/3) */}
      <div className="sb-fan-dock is-minimal" role="toolbar" aria-labelledby={dockLabelId} inert={Boolean(lightbox) || undefined}>
        {zoomControls}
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
