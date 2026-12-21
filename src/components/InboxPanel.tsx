import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { defaultAssetResolver, useAssetResolver } from '../api/AssetResolverContext';
import { buildTooltipProps, useTooltipHostMode, type TooltipHostMode } from '../api/TooltipHostContext';
import { normalizeAssetPath, type BoardDocument, type InboxItem } from '../core/types';

interface InboxPanelProps {
  open: boolean;
  embedded?: boolean;
  inbox: InboxItem[];
  activeBoard: BoardDocument | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onCaptureUrl: (url: string) => Promise<boolean>;
  onPasteImageFile: (file: File, caption?: string, onSuccess?: () => void) => Promise<void>;
  onPromote: (inboxItemId: string) => Promise<void>;
  onDelete: (inboxItemId: string) => Promise<void>;
  onStartDragItem?: (item: InboxItem, e: React.PointerEvent, panelRect: DOMRect | null) => void;
  draggingItemId?: string | null;
  freshCapturedId?: string | null;
}

const SOURCE_LABELS: Record<InboxItem['sourceKind'], string> = {
  x: 'X',
  github: 'GitHub',
  pinterest: 'Pinterest',
  screenshot: 'Image',
  other: 'Link',
};

const uploadLabel = 'Upload screenshot or image (or press ⌘V anywhere)';

function inboxThumbnail(item: InboxItem, resolve: ReturnType<typeof useAssetResolver>) {
  const path = item.thumbnailAsset ?? item.screenshotData?.imageAsset ?? item.pinterestData?.imageAsset;
  return resolve === defaultAssetResolver ? normalizeAssetPath(path) : resolve(path);
}

export function InboxDragGhost({ item, ref }: { item: InboxItem; ref: React.Ref<HTMLDivElement> }) {
  const thumb = inboxThumbnail(item, useAssetResolver());
  return (
    <div ref={ref} className="sb-inbox-drag-ghost" data-inbox-drag-ghost aria-hidden="true">
      {thumb && <img className="sb-pocket-thumb" src={thumb} alt="" draggable={false} />}
      <div className="sb-pocket-body">
        <span className="sb-pocket-kind-tag">{SOURCE_LABELS[item.sourceKind]}</span>
        <span className="sb-pocket-item-title">{item.title}</span>
      </div>
      <span className="sb-inbox-drag-hint">Drop on canvas to place</span>
    </div>
  );
}

export const InboxPanel: React.FC<InboxPanelProps> = ({
  open,
  embedded = false,
  inbox,
  activeBoard,
  busy,
  error,
  onClose,
  onCaptureUrl,
  onPasteImageFile,
  onPromote,
  onDelete,
  onStartDragItem,
  draggingItemId,
  freshCapturedId,
}) => {
  const contextTooltipMode = useTooltipHostMode();
  const tooltipMode: TooltipHostMode = embedded ? 'obsidian' : contextTooltipMode;
  const [urlInput, setUrlInput] = useState('');
  const [captionInput, setCaptionInput] = useState('');
  const [showCaption, setShowCaption] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const resolveAsset = useAssetResolver();
  const headingId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const focusPending = useRef(false);

  useLayoutEffect(() => {
    focusPending.current = open;
    composingRef.current = false;
    if (!open) setConfirmDeleteId(null);
  }, [open]);

  // React can still have the input disabled when the capture promise resolves.
  useLayoutEffect(() => {
    if (!open || busy || !focusPending.current) return;
    focusPending.current = false;
    const input = urlInputRef.current;
    if (!input?.focus) return;
    const doc = input.ownerDocument;
    const previous = doc.activeElement;
    input.focus({ preventScroll: true });
    const view = doc.defaultView;
    if (!view?.requestAnimationFrame) return;
    const frame = view.requestAnimationFrame(() => {
      const active = doc.activeElement;
      if (input !== urlInputRef.current || active === input) return;
      // Retry if the opener kept focus, but respect a new focus target chosen by the user.
      if (!active || active === doc.body || active === previous) input.focus({ preventScroll: true });
    });
    return () => view.cancelAnimationFrame(frame);
  }, [open, busy, urlInput]);

  if (!open) return null;

  const canDrag = Boolean(activeBoard && !busy);
  const inputEvents: React.InputHTMLAttributes<HTMLInputElement> = {
    onCompositionStart: () => { composingRef.current = true; },
    onCompositionEnd: () => { composingRef.current = false; },
    onBlur: () => { composingRef.current = false; },
    onKeyDown: e => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (composingRef.current || e.nativeEvent?.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.currentTarget.blur();
      onClose();
    },
  };

  async function handleUrlSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    const ok = await onCaptureUrl(trimmed);
    if (ok) {
      focusPending.current = true;
      setUrlInput('');
    }
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    await onPasteImageFile(file, captionInput.trim() || undefined, () => {
      setCaptionInput('');
      setShowCaption(false);
    });
    e.target.value = '';
  }

  return (
    <aside
      ref={panelRef}
      className="sb-inbox-panel sb-manila-folder"
      aria-label={embedded ? undefined : 'Private Inbox'}
      aria-labelledby={embedded ? headingId : undefined}
      data-inbox-panel
    >
      <div className="sb-folder-tab" aria-hidden="true">
        <span>Desk Folder</span>
        {inbox.length > 0 && <span className="sb-folder-tab-count">· {inbox.length}</span>}
      </div>

      <div className="sb-folder-sheet">
        <header className="sb-pocket-head">
          <div className="sb-pocket-title-row">
            <h2 className="sb-pocket-title" id={headingId}>Inbox</h2>
            {inbox.length > 0 && <span className="sb-pocket-count">{inbox.length} waiting</span>}
          </div>
          <button
            type="button"
            className="sb-pocket-close"
            onClick={onClose}
            {...buildTooltipProps(tooltipMode, { ariaLabel: 'Close inbox', title: 'Close (Esc)' })}
          >
            <span className="sb-close-esc" aria-hidden="true">esc</span>
            <svg className="sb-close-glyph" viewBox="0 0 14 14" width="13" height="13" aria-hidden="true">
              <path d="M3 3l8 8M11 3l-8 8" />
            </svg>
          </button>
        </header>

        <form className="sb-pocket-capture" onSubmit={handleUrlSubmit}>
          <input
            ref={urlInputRef}
            {...inputEvents}
            id="sb-url-input"
            type="text"
            inputMode="url"
            className="sb-pocket-input"
            aria-label="Paste an X, GitHub, Pinterest or Obsidian link"
            placeholder="X, GitHub, Pinterest or Obsidian link…"
            value={urlInput}
            onChange={e => setUrlInput(e.target.value)}
            disabled={busy}
          />
          <div className="sb-pocket-capture-actions">
            <button
              type="submit"
              className="sb-pocket-add"
              {...buildTooltipProps(tooltipMode, { ariaLabel: 'Capture URL into Inbox', title: 'Capture URL into Inbox' })}
              disabled={busy || !urlInput.trim()}
            >
              {busy ? 'Saving...' : 'Drop'}
            </button>
            <label
              className="sb-pocket-upload"
              data-disabled={busy ? 'true' : undefined}
              {...buildTooltipProps(tooltipMode, { ariaLabel: uploadLabel, title: uploadLabel })}
              onClick={() => {
                if (!busy) setShowCaption(true);
              }}
            >
              <svg viewBox="0 0 18 18" width="14" height="14" aria-hidden="true">
                <rect x="2.5" y="3.5" width="13" height="11" rx="2" />
                <circle cx="6.3" cy="7.2" r="1.1" />
                <path d="M3.2 12.6l3.3-3.1 2.4 2.3 1.9-1.8 3.9 3.6" />
              </svg>
              <span>Image</span>
              <input
                type="file"
                className="sb-sr-only"
                aria-label={uploadLabel}
                accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                disabled={busy}
                onChange={handleFileChange}
              />
            </label>
          </div>
        </form>

        {showCaption && (
          <div className="sb-pocket-caption-row">
            <input
              {...inputEvents}
              type="text"
              className="sb-pocket-caption-input"
              aria-label="Optional image caption"
              placeholder="Optional image caption..."
              value={captionInput}
              onChange={e => setCaptionInput(e.target.value)}
              disabled={busy}
            />
          </div>
        )}

        {error && <div className="sb-pocket-error" role="alert" aria-live="assertive">{error}</div>}

        <div className="sb-pocket-list">
          {inbox.length === 0 ? (
            <div className="sb-pocket-empty">
              Folder is clear. Drop a link above or press ⌘V anywhere to tuck a screenshot inside.
            </div>
          ) : (
            inbox.map(item => {
              const thumb = inboxThumbnail(item, resolveAsset);
              const fresh = freshCapturedId === item.id;
              return (
                <div
                  key={item.id}
                  className={`sb-pocket-row${canDrag ? ' is-draggable' : ''}${draggingItemId === item.id ? ' is-drag-source' : ''}${fresh ? ' is-just-captured' : ''}`}
                  data-inbox-item={item.id}
                  data-inbox-fresh={fresh ? 'true' : undefined}
                  onPointerDown={e => {
                    if (
                      !canDrag ||
                      e.button !== 0 ||
                      (e.target as Element).closest('.sb-pocket-rm, .sb-pocket-confirm-group')
                    ) return;
                    onStartDragItem?.(item, e, panelRef.current?.getBoundingClientRect() ?? null);
                  }}
                >
                  {canDrag && (
                    <svg className="sb-pocket-grip" viewBox="0 0 10 16" aria-hidden="true">
                      <circle cx="2.5" cy="3" r="1.4" />
                      <circle cx="7.5" cy="3" r="1.4" />
                      <circle cx="2.5" cy="8" r="1.4" />
                      <circle cx="7.5" cy="8" r="1.4" />
                      <circle cx="2.5" cy="13" r="1.4" />
                      <circle cx="7.5" cy="13" r="1.4" />
                    </svg>
                  )}
                  {thumb && <img className="sb-pocket-thumb" src={thumb} alt={item.title} draggable={false} />}
                  <div className="sb-pocket-body">
                    <div className="sb-pocket-item-title">{item.title}</div>
                    <div className="sb-pocket-item-meta">
                      <span className="sb-pocket-kind-tag">{SOURCE_LABELS[item.sourceKind]}</span>
                      {item.notes && <span className="sb-pocket-item-note">· {item.notes}</span>}
                    </div>
                  </div>
                  <div className="sb-pocket-row-actions">
                    {confirmDeleteId === item.id ? (
                      <div className="sb-pocket-confirm-group" data-inbox-confirm={item.id}>
                        <button
                          type="button"
                          className="sb-pocket-confirm-yes"
                          data-inbox-confirm-delete={item.id}
                          disabled={busy}
                          {...buildTooltipProps(tooltipMode, {
                            ariaLabel: `Confirm delete ${item.title}`, title: 'Confirm permanent delete',
                          })}
                          onClick={async () => {
                            setConfirmDeleteId(null);
                            await onDelete(item.id);
                          }}
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          className="sb-pocket-confirm-no"
                          data-inbox-cancel-delete={item.id}
                          disabled={busy}
                          {...buildTooltipProps(tooltipMode, { ariaLabel: 'Cancel delete', title: 'Cancel' })}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="sb-pocket-pin"
                          {...buildTooltipProps(tooltipMode, {
                            ariaLabel: `Pin ${item.title} onto current board`, title: 'Pin onto current board',
                          })}
                          disabled={!activeBoard || busy}
                          onClick={() => onPromote(item.id)}
                        >
                          Pin
                        </button>
                        <button
                          type="button"
                          className="sb-pocket-rm"
                          disabled={busy}
                          {...buildTooltipProps(tooltipMode, { ariaLabel: `Delete ${item.title}`, title: 'Delete' })}
                          onClick={() => setConfirmDeleteId(item.id)}
                        >
                          ×
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <footer className="sb-pocket-foot">
          <span>Drag card onto canvas · ⌘V paste image</span>
        </footer>
      </div>
    </aside>
  );
};
