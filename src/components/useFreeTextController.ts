import { useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { roundCoordinate } from '../core/canvasCoordinates';
import {
  computeCornerResize, estimateFreeTextBounds, FREE_TEXT_LINE_HEIGHT, normalizeFreeTextContent,
  type FreeTextInteraction, type ResizeCorner,
} from '../core/freeText';
import { DEFAULT_FREE_TEXT_COLOR, DEFAULT_FREE_TEXT_FONT_SIZE, type CanvasTextItem } from '../core/types';
import type { ToolMode } from '../core/workspaceOverlay';
import { isEventOwnedByShell, isInteractiveKeyTarget } from './workspaceEvents';

export interface FreeTextControllerHandle {
  beginCreateAt: (worldPt: readonly [number, number], color?: string) => void;
  finishEditing: () => boolean;
  clearSelection: () => void;
  abortGesture: () => void;
  isEditing: () => boolean;
  isComposing: () => boolean;
}

export interface FreeTextControllerOptions {
  boardId: string;
  texts: readonly CanvasTextItem[];
  editable: boolean;
  effectiveTool: ToolMode;
  overlayOpen: boolean;
  getShellElement: () => HTMLElement | null;
  clientToWorldExact: (clientX: number, clientY: number) => [number, number];
  getLiveText?: (boardId: string, id: string) => CanvasTextItem | undefined;
  onAddText: (input: Omit<CanvasTextItem, 'id'>, boardIdOverride?: string) => CanvasTextItem | null;
  onUpdateText: (id: string, patch: { text?: string; color?: string }, label?: string, boardIdOverride?: string) => void;
  onMoveText: (id: string, x: number, y: number) => void;
  onResizeText: (id: string, next: Pick<CanvasTextItem, 'x' | 'y' | 'fontSize'>) => void;
  onDeleteText: (id: string, boardIdOverride?: string) => void;
  onStartCreate?: () => void;
  onSelectFreeText?: () => void;
}

type Gesture = Extract<FreeTextInteraction, { mode: 'dragging' | 'resizing' }>;
const idle: FreeTextInteraction = { mode: 'idle' };

export function useFreeTextController({
  boardId, texts, editable, effectiveTool, overlayOpen, getShellElement, clientToWorldExact,
  getLiveText, onAddText, onUpdateText, onMoveText, onResizeText, onDeleteText, onStartCreate, onSelectFreeText,
}: FreeTextControllerOptions) {
  const [interaction, renderInteraction] = useState<FreeTextInteraction>(idle);
  const interactionRef = useRef<FreeTextInteraction>(idle);
  const boardTextsRef = useRef(texts);
  const effectiveToolRef = useRef(effectiveTool);
  effectiveToolRef.current = effectiveTool;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const draftSeqRef = useRef(0);
  const cleanupGestureRef = useRef<(() => void) | null>(null);
  const isComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);
  const pendingBlurRef = useRef(false);
  const callbacksRef = useRef({ getShellElement, onDeleteText, onSelectFreeText });
  const enabled = editable && !overlayOpen;

  useLayoutEffect(() => {
    callbacksRef.current = { getShellElement, onDeleteText, onSelectFreeText };
  }, [getShellElement, onDeleteText, onSelectFreeText]);

  // A blur or pointerup can arrive before React renders the last keystroke or preview.
  function setInteraction(next: FreeTextInteraction) {
    interactionRef.current = next;
    renderInteraction(next);
    if (next.mode !== 'editing') {
      isComposingRef.current = false;
      lastCompositionEndAtRef.current = 0;
      pendingBlurRef.current = false;
    }
  }

  function abortGesture() {
    const current = interactionRef.current;
    cleanupGestureRef.current?.();
    if (current.mode === 'dragging' || current.mode === 'resizing') {
      setInteraction({ mode: 'selected', id: current.id });
    }
  }

  function commitEdit(latestRawValue?: string) {
    const current = interactionRef.current;
    if (current.mode !== 'editing') return;
    const { id, x, y, fontSize, color, initialText, draft, isNew } = current;
    const text = normalizeFreeTextContent(latestRawValue ?? textareaRef.current?.value ?? draft);
    setInteraction(idle);
    const switching = current.boardId !== boardId;
    const live = isNew ? undefined : getLiveText
      ? getLiveText(current.boardId, id)
      : boardTextsRef.current.find(item => item.id === id);
    const liveText = live && normalizeFreeTextContent(live.text);
    let selectedId = live?.id;
    if (text !== initialText && text !== liveText) {
      if (isNew || liveText !== initialText) {
        // A peer changed or removed the original. Keep an edited draft as a separate item.
        if (text) {
          const top = live ? roundCoordinate(live.y + estimateFreeTextBounds(live).height + 8) : y;
          selectedId = onAddText({ x, y: top, fontSize, color, text }, current.boardId)?.id;
        }
      } else if (!text) {
        onDeleteText(id, current.boardId);
        selectedId = undefined;
      } else if (switching) {
        onUpdateText(id, { text }, 'Edited canvas text', current.boardId);
      } else {
        onUpdateText(id, { text }, 'Edited canvas text');
      }
    }
    if (!switching && selectedId && effectiveToolRef.current === 'select') {
      setInteraction({ mode: 'selected', id: selectedId });
    }
  }

  function finishEditing(latestRawValue?: string): boolean {
    if (interactionRef.current.mode !== 'editing') return false;
    if (isComposingRef.current) {
      pendingBlurRef.current = true;
      return true;
    }
    commitEdit(latestRawValue);
    // Keep the next shortcut in this pane after the editor disappears.
    getShellElement()?.focus({ preventScroll: true });
    return true;
  }

  function clearSelection() {
    if (isComposingRef.current) return;
    const editor = textareaRef.current;
    const restoreFocus = editor && editor.ownerDocument.activeElement === editor;
    commitEdit();
    cleanupGestureRef.current?.();
    if (interactionRef.current.mode !== 'idle') setInteraction(idle);
    if (restoreFocus) getShellElement()?.focus({ preventScroll: true });
  }

  function beginCreateAt([x, y]: readonly [number, number], color = DEFAULT_FREE_TEXT_COLOR) {
    if (!enabled || isComposingRef.current) return;
    abortGesture();
    commitEdit();
    onSelectFreeText?.();
    onStartCreate?.();
    setInteraction({
      mode: 'editing', boardId, id: `__draft__-${++draftSeqRef.current}`, isNew: true,
      x: roundCoordinate(x), y: roundCoordinate(y - (DEFAULT_FREE_TEXT_FONT_SIZE * FREE_TEXT_LINE_HEIGHT) / 2),
      fontSize: DEFAULT_FREE_TEXT_FONT_SIZE, color, initialText: '', draft: '',
    });
  }

  function editItem(item: CanvasTextItem) {
    abortGesture();
    commitEdit();
    callbacksRef.current.onSelectFreeText?.();
    const text = normalizeFreeTextContent(item.text);
    setInteraction({
      mode: 'editing', boardId, id: item.id, isNew: false, x: item.x, y: item.y, fontSize: item.fontSize,
      color: item.color ?? DEFAULT_FREE_TEXT_COLOR, initialText: text, draft: text,
    });
  }

  function setDraft(draft: string) {
    const current = interactionRef.current;
    if (current.mode === 'editing') setInteraction({ ...current, draft });
  }

  function handleCompositionStart() {
    isComposingRef.current = true;
  }

  function handleCompositionEnd(e: React.CompositionEvent<HTMLTextAreaElement>) {
    isComposingRef.current = false;
    lastCompositionEndAtRef.current = performance.now();
    setDraft(e.currentTarget.value);
    if (pendingBlurRef.current) commitEdit(e.currentTarget.value);
  }

  function handleEditorKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (isComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229 || e.nativeEvent.keyCode === 229) {
      e.stopPropagation();
      e.nativeEvent.stopPropagation?.();
      return;
    }
    // WebKit can deliver the key that accepted or dismissed an IME candidate after compositionend.
    if ((e.key === 'Enter' || e.key === 'Escape') && lastCompositionEndAtRef.current > 0 &&
        performance.now() - lastCompositionEndAtRef.current < 40) {
      e.stopPropagation();
      e.nativeEvent.stopPropagation?.();
      return;
    }
    if ((e.key === 'Enter' && (e.metaKey || e.ctrlKey)) || e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopPropagation?.();
      finishEditing(e.currentTarget.value);
    }
  }

  function handleEditorBlur(e: FocusEvent<HTMLTextAreaElement>) {
    if (isComposingRef.current) pendingBlurRef.current = true;
    else commitEdit(e.currentTarget.value);
  }

  function startGesture(initial: Gesture, e: PointerEvent) {
    const { pointerId, id } = initial;
    const { currentTarget, clientX, clientY } = e;
    const shell = getShellElement();
    const onMove = (event: globalThis.PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      const current = interactionRef.current;
      const dx = event.clientX - clientX;
      const dy = event.clientY - clientY;
      if (current.mode === 'dragging') {
        if (!current.moved && Math.hypot(dx, dy) <= 4) return;
        if (!current.moved) shell?.setAttribute('data-free-text-gesture-cursor', 'grabbing');
        const world = clientToWorldExact(event.clientX, event.clientY);
        setInteraction({ ...current, moved: true, previewPos: [
          roundCoordinate(world[0] - current.grabOffset[0]), roundCoordinate(world[1] - current.grabOffset[1]),
        ] });
      } else if (current.mode === 'resizing') {
        if (!current.moved && Math.hypot(dx, dy) <= 2) return;
        const world = clientToWorldExact(event.clientX, event.clientY);
        const preview = computeCornerResize(current.startBox, current.corner, [
          world[0] + current.grabOffset[0], world[1] + current.grabOffset[1],
        ], current.startFontSize, { fromCenter: event.altKey });
        setInteraction({ ...current, moved: true, preview });
      }
    };
    const onEnd = (event: globalThis.PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      onMove(event);
      const current = interactionRef.current;
      abortGesture();
      if (current.mode === 'dragging' && current.moved) {
        const [x, y] = current.previewPos;
        if (x !== current.startPos[0] || y !== current.startPos[1]) onMoveText(id, x, y);
      } else if (current.mode === 'resizing' && current.moved) {
        const { preview, startBox, startFontSize } = current;
        if (preview.fontSize !== startFontSize || preview.x !== startBox.x || preview.y !== startBox.y) {
          onResizeText(id, preview);
        }
      }
    };
    const onCancel = (event: Event) => {
      if ('pointerId' in event && event.pointerId !== pointerId) return;
      abortGesture();
    };
    cleanupGestureRef.current?.();
    setInteraction(initial);
    if (initial.mode === 'resizing') {
      const cursor = initial.corner === 'nw' || initial.corner === 'se' ? 'nwse-resize' : 'nesw-resize';
      shell?.setAttribute('data-free-text-gesture-cursor', cursor);
    }
    try {
      currentTarget.setPointerCapture?.(pointerId);
    } catch {
      // Window listeners can still finish a gesture without capture.
    }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onCancel);
    currentTarget.addEventListener?.('lostpointercapture', onCancel);
    cleanupGestureRef.current = () => {
      cleanupGestureRef.current = null;
      shell?.removeAttribute('data-free-text-gesture-cursor');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onCancel);
      currentTarget.removeEventListener?.('lostpointercapture', onCancel);
      try {
        if (currentTarget.hasPointerCapture?.(pointerId)) currentTarget.releasePointerCapture(pointerId);
      } catch {
        // The pointer may already have been released.
      }
    };
  }

  function canGrab(e: PointerEvent) {
    return enabled && !isComposingRef.current && effectiveTool === 'select' && e.button === 0 && e.isPrimary !== false;
  }

  function handleItemPointerDown(item: CanvasTextItem, e: PointerEvent) {
    if (!canGrab(e)) return;
    e.stopPropagation();
    e.preventDefault();
    commitEdit();
    onSelectFreeText?.();
    getShellElement()?.focus({ preventScroll: true });
    const [downX, downY] = clientToWorldExact(e.clientX, e.clientY);
    startGesture({
      mode: 'dragging', id: item.id, pointerId: e.pointerId, grabOffset: [downX - item.x, downY - item.y],
      startPos: [item.x, item.y], previewPos: [item.x, item.y], moved: false,
    }, e);
  }

  function handleItemDoubleClick(item: CanvasTextItem, e: React.MouseEvent) {
    if (!enabled || isComposingRef.current || (effectiveTool !== 'select' && effectiveTool !== 'text')) return;
    e.stopPropagation();
    if (effectiveTool === 'text') onStartCreate?.();
    editItem(item);
  }

  function handleCornerPointerDown(item: CanvasTextItem, corner: ResizeCorner, itemEl: HTMLElement | null, e: PointerEvent) {
    if (!canGrab(e)) return;
    e.stopPropagation();
    e.preventDefault();
    getShellElement()?.focus({ preventScroll: true });
    const startBox = itemEl && itemEl.offsetWidth > 0 && itemEl.offsetHeight > 0
      ? { x: item.x, y: item.y, width: itemEl.offsetWidth, height: itemEl.offsetHeight }
      : estimateFreeTextBounds(item);
    const exactCornerX = corner[1] === 'w' ? startBox.x : startBox.x + startBox.width;
    const exactCornerY = corner[0] === 'n' ? startBox.y : startBox.y + startBox.height;
    const downWorld = clientToWorldExact(e.clientX, e.clientY);
    startGesture({
      mode: 'resizing', id: item.id, corner, pointerId: e.pointerId, startBox, startFontSize: item.fontSize,
      grabOffset: [exactCornerX - downWorld[0], exactCornerY - downWorld[1]],
      preview: { x: item.x, y: item.y, fontSize: item.fontSize }, moved: false,
    }, e);
  }

  useLayoutEffect(() => {
    const current = interactionRef.current;
    if (current.mode === 'editing' && current.boardId !== boardId) commitEdit();
    setInteraction(idle);
    return () => cleanupGestureRef.current?.();
  }, [boardId, enabled]);

  useLayoutEffect(() => {
    boardTextsRef.current = texts;
  }, [texts]);

  useLayoutEffect(() => {
    if (effectiveTool !== 'select' && interaction.mode !== 'editing' && interaction.mode !== 'idle') {
      cleanupGestureRef.current?.();
      setInteraction(idle);
    }
  }, [effectiveTool, interaction.mode]);

  useLayoutEffect(() => {
    if (!enabled || effectiveTool !== 'select' || interaction.mode !== 'selected') return;
    const item = texts.find(text => text.id === interaction.id);
    if (!item) {
      setInteraction(idle);
      return;
    }
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      const shell = callbacksRef.current.getShellElement();
      if (!isEventOwnedByShell(shell, e) || isInteractiveKeyTarget(e.target, shell) || shell?.querySelector('.sb-hose-ctx-menu') ||
          e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        setInteraction(idle);
        callbacksRef.current.onDeleteText(item.id);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        editItem(item);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setInteraction(idle);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [interaction, texts, enabled, effectiveTool]);

  return {
    handle: {
      beginCreateAt, finishEditing, clearSelection, abortGesture,
      isEditing: () => interactionRef.current.mode === 'editing',
      isComposing: () => isComposingRef.current,
    },
    interaction, textareaRef, setDraft, handleCompositionStart, handleCompositionEnd, handleEditorKeyDown,
    handleEditorBlur, handleItemPointerDown, handleItemDoubleClick, handleCornerPointerDown,
  };
}
