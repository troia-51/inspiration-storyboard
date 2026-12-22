import { roundCoordinate } from './canvasCoordinates.ts';
import { hasReservedCanvasId, nextId } from './store.ts';
import {
  DEFAULT_FREE_TEXT_COLOR, DEFAULT_FREE_TEXT_FONT_SIZE, MAX_FREE_TEXT_FONT_SIZE, MIN_FREE_TEXT_FONT_SIZE,
  isCanvasTextItem, type BoardDocument, type CanvasTextItem,
} from './types.ts';

export const FREE_TEXT_LINE_HEIGHT = 1.32;

export type ResizeCorner = 'nw' | 'ne' | 'sw' | 'se';
export type FreeTextBox = { x: number; y: number; width: number; height: number };
export type FreeTextPatch = Partial<Pick<CanvasTextItem, 'x' | 'y' | 'text' | 'fontSize' | 'color'>>;
type ResizePreview = Pick<CanvasTextItem, 'x' | 'y' | 'fontSize'>;

export type FreeTextInteraction =
  | { mode: 'idle' }
  | { mode: 'selected'; id: string }
  | {
      mode: 'editing';
      boardId: string;
      id: string;
      isNew: boolean;
      x: number;
      y: number;
      fontSize: number;
      color: string;
      initialText: string;
      draft: string;
    }
  | {
      mode: 'dragging';
      id: string;
      pointerId: number;
      grabOffset: [number, number];
      startPos: [number, number];
      previewPos: [number, number];
      moved: boolean;
    }
  | {
      mode: 'resizing';
      id: string;
      corner: ResizeCorner;
      pointerId: number;
      grabOffset: [number, number];
      startBox: FreeTextBox;
      startFontSize: number;
      preview: ResizePreview;
      moved: boolean;
    };

export function clampFreeTextFontSize(fontSize: number): number {
  if (Number.isNaN(fontSize)) return DEFAULT_FREE_TEXT_FONT_SIZE;
  return roundCoordinate(Math.min(MAX_FREE_TEXT_FONT_SIZE, Math.max(MIN_FREE_TEXT_FONT_SIZE, fontSize)));
}

export function normalizeFreeTextContent(raw: string): string {
  return raw.trim().length === 0 ? '' : raw.replace(/\r\n?/g, '\n');
}

export function computeCornerResize(
  startBox: FreeTextBox, corner: ResizeCorner, pointerWorld: readonly [number, number], startFontSize: number,
  options?: { fromCenter?: boolean },
): ResizePreview {
  const { x, y, width, height } = startBox;
  const west = corner[1] === 'w';
  const north = corner[0] === 'n';
  const diagonal = Math.hypot(width, height);
  if (!diagonal || !Number.isFinite(startFontSize) || startFontSize <= 0) {
    return { x, y, fontSize: clampFreeTextFontSize(startFontSize) };
  }

  // The center and opposite corner lie on the same diagonal.
  const offsetX = options?.fromCenter ? width / 2 : west ? width : 0;
  const offsetY = options?.fromCenter ? height / 2 : north ? height : 0;
  const anchorX = x + offsetX;
  const anchorY = y + offsetY;
  const startDistance = options?.fromCenter ? diagonal / 2 : diagonal;
  const unitX = (west ? -width : width) / diagonal;
  const unitY = (north ? -height : height) / diagonal;
  const projection = (pointerWorld[0] - anchorX) * unitX + (pointerWorld[1] - anchorY) * unitY;
  const fontSize = clampFreeTextFontSize(startFontSize * (projection / startDistance));
  // Position the box using the size actually applied, including rounding and limits.
  const appliedRatio = fontSize / startFontSize;
  return {
    x: roundCoordinate(anchorX - offsetX * appliedRatio),
    y: roundCoordinate(anchorY - offsetY * appliedRatio),
    fontSize,
  };
}

const wideCharacter = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60]/u;

export function estimateFreeTextBounds({ x, y, text, fontSize }: CanvasTextItem): FreeTextBox {
  const lines = text.split(/\r\n?|\n/);
  let widest = 0;
  for (const line of lines) {
    let width = 0;
    for (const char of line) width += wideCharacter.test(char) ? 1 : 0.6;
    widest = Math.max(widest, width);
  }
  return { x, y, width: widest * fontSize, height: lines.length * fontSize * FREE_TEXT_LINE_HEIGHT };
}

export function addFreeText(
  board: BoardDocument, input: Omit<CanvasTextItem, 'id' | 'fontSize'> & { id?: string; fontSize?: number },
): { board: BoardDocument; item: CanvasTextItem | null } {
  const { id: requestedId, x, y, text,
    fontSize = DEFAULT_FREE_TEXT_FONT_SIZE, color = DEFAULT_FREE_TEXT_COLOR } = input;
  if (requestedId !== undefined && hasReservedCanvasId(board, requestedId)) return { board, item: null };
  const id = requestedId === undefined ? nextId('text-', candidate => hasReservedCanvasId(board, candidate)) : requestedId;
  if (typeof text !== 'string' || !Number.isFinite(fontSize)) return { board, item: null };
  const item = { id, x, y, text: normalizeFreeTextContent(text), fontSize: clampFreeTextFontSize(fontSize), color };
  if (!isCanvasTextItem(item)) return { board, item: null };
  return { board: { ...board, texts: [...(board.texts ?? []), item] }, item };
}

export function updateFreeText(board: BoardDocument, textId: string, patch: FreeTextPatch): BoardDocument {
  if (!board.texts) return board;
  const index = board.texts.findIndex(item => item.id === textId);
  if (index < 0) return board;
  const current = board.texts[index];
  const { x = current.x, y = current.y } = patch;
  const next = { ...current, x, y };
  if (patch.text !== undefined && patch.text !== current.text) {
    if (typeof patch.text !== 'string') return board;
    next.text = normalizeFreeTextContent(patch.text);
  }
  if (patch.fontSize !== undefined && patch.fontSize !== current.fontSize) {
    if (!Number.isFinite(patch.fontSize)) return board;
    next.fontSize = clampFreeTextFontSize(patch.fontSize);
  }
  if ('color' in patch) {
    if (patch.color === undefined) delete next.color;
    else next.color = patch.color;
  }
  if (!isCanvasTextItem(next) || (x === current.x && y === current.y && next.text === current.text &&
      next.fontSize === current.fontSize && next.color === current.color)) return board;
  const texts = board.texts.slice();
  texts[index] = next;
  return { ...board, texts };
}

export function moveFreeText(board: BoardDocument, textId: string, x: number, y: number): BoardDocument {
  return updateFreeText(board, textId, { x, y });
}

export function resizeFreeText(board: BoardDocument, textId: string, { x, y, fontSize }: ResizePreview): BoardDocument {
  return updateFreeText(board, textId, { x, y, fontSize });
}

export function deleteFreeText(board: BoardDocument, textId: string): BoardDocument {
  if (!board.texts) return board;
  const texts = board.texts.filter(item => item.id !== textId);
  return texts.length === board.texts.length ? board : { ...board, texts };
}
