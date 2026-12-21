import { useEffect, useEffectEvent, useRef, type RefObject } from 'react';
import { isObsidianLocalLink } from '../core/obsidianLinkParser';
import type { OverlaySurface } from '../core/workspaceOverlay';
import { isEditingTarget, isEventOwnedByShell } from './workspaceEvents';

export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read image'));
    reader.readAsDataURL(file);
  });
}

interface CanvasPasteOptions {
  editable: boolean;
  overlayKind: OverlaySurface['kind'];
  onPasteImageFile: (file: File) => Promise<void>;
  onPasteObsidianLink?: (text: string) => Promise<boolean>;
}

export function useCanvasPaste(
  shellRef: RefObject<HTMLElement | null>,
  { editable, overlayKind, onPasteImageFile, onPasteObsidianLink }: CanvasPasteOptions,
) {
  const inFlightRef = useRef(false);
  const onPaste = useEffectEvent(async (e: ClipboardEvent) => {
    if (!isEventOwnedByShell(shellRef.current, e) || !e.clipboardData) return;
    const doc = shellRef.current?.ownerDocument;
    const target = e.target === window || e.target === doc || e.target === doc?.body || e.target === doc?.documentElement
      ? doc?.activeElement ?? null : e.target;
    const text = e.clipboardData.getData?.('text/plain') ?? '';
    const editing = isEditingTarget(target);
    // The focused Inbox URL field still accepts a screenshot when there is no text to insert.
    if (editing && ((target as HTMLElement).id !== 'sb-url-input' || text)) return;
    if (!editing && overlayKind === 'none' && onPasteObsidianLink && isObsidianLocalLink(text)) {
      e.preventDefault();
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      try {
        await onPasteObsidianLink(text);
      } finally {
        inFlightRef.current = false;
      }
      return;
    }
    const image = Array.from(e.clipboardData.files ?? []).find(file => file.type.startsWith('image/'));
    if (image) {
      e.preventDefault();
      await onPasteImageFile(image);
    }
  });

  useEffect(() => {
    if (!editable) return;
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [editable]);
}
