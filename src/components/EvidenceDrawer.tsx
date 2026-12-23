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
  defaultCardRating,
  seedFromItemId,
} from '../core/risoPaper';
import { pauseRubberHose } from '../core/rubberHoseBridge';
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
import { formatShortDate } from './SourceCard';
import { useInspectorKeys, ZoomControls } from './InspectorControls';
import { useDeckSwipe } from './useDeckSwipe';
import { VerdictPlunger } from './VerdictPlunger';
import {
  CollaboratorRead,
  Cutouts,
  PaperFiling,
  SourceGallery,
  SourcePaper,
  SourceProse,
  SourceTitleContent,
} from './evidence/EvidenceDeckSheets';
import { ImageLightbox } from './evidence/ImageLightbox';
import { StarChorusRating } from './evidence/StarChorusRating';
import { isComposingEvent, isEditingTarget, isEventOwnedByShell } from './workspaceEvents';

type ClipCategory = 'PRINCIPLE' | 'ANTI-PATTERN' | 'TEST-NEXT';

interface SessionClip {
  id: string;
  cat: ClipCategory;
  who: string;
  text: string;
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
  const clipSeqRef = useRef(0);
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
  }, [board?.id, item?.id]);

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

  const handleClipParagraph = useCallback((text: string, idx: number, flipToCuts = false) => {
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
  }, [editable, onClipQuote, whoLabel, flipDeck]);

  const sourceTitle = useMemo(() => item && (
    <SourceTitleContent item={item} whoLabel={whoLabel} resolveAsset={resolveAsset} />
  ), [item, whoLabel, resolveAsset]);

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
                  onClick={() => handleClipParagraph(clipText, idx)}
                >
                  CLIP ✂
                </button>
              </div>
              <pre className="sb-doc-code" data-scroll-x-contain="true" tabIndex={0}>
                <code>{block.code}</code>
              </pre>
            </div>
          );
        }

        const onBlockClick = (e: React.MouseEvent<HTMLDivElement>) => {
          const sel = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
          if (sel && sel.length > 0) return;
          if ((e?.target as HTMLElement | null)?.closest?.('button, a')) return;
          handleClipParagraph(clipText, idx);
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
              onClick={() => handleClipParagraph(clipText, idx)}
            >
              CLIP ✂
            </button>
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
            handleClipParagraph(para, idx);
          }}
        >
          <p className="sb-riso-highlight">{para}</p>
          <button
            type="button"
            className="sb-snip-btn"
            data-clip-para={idx}
            {...buildTooltipProps(tooltipMode, { ariaLabel: 'Clip verbatim quote', title: 'Clip verbatim quote' })}
            onClick={() => handleClipParagraph(para, idx)}
          >
            CLIP ✂
          </button>
        </div>
      );
    });
  }, [structuredBlocks, paragraphs, clippedTexts, handleClipParagraph, tooltipMode]);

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
              if (tagComposingRef.current || isComposingEvent(e)) return;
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
    </aside>
  );
};
