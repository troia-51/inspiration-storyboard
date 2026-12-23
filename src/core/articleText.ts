export const MAX_EXTRACTED_CHARS = 120_000;

export interface ExtractedArticle {
  title?: string;
  description?: string;
  coverImage?: string;
  author?: string;
  siteName?: string;
  publishedAt?: string;
  content?: string;
  excerpt?: string;
  imageUrls: string[];
  truncated?: boolean;
}

export type ArticleBlock =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'code'; language?: string; code: string }
  | { kind: 'list'; ordered: boolean; items: string[] };

export function truncateBody(text: string, maxChars = MAX_EXTRACTED_CHARS) {
  if (text.length <= maxChars) return { text, truncated: false };
  let end = Math.max(0, Math.floor(maxChars));
  const paragraph = text.lastIndexOf('\n\n', end);
  const line = text.lastIndexOf('\n', end);
  if (paragraph >= end * 0.8) end = paragraph;
  else if (line > 0 && line >= end * 0.5) end = line;
  if (end && /[\ud800-\udbff]/.test(text[end - 1])) end--;
  return { text: text.slice(0, end).trimEnd(), truncated: true };
}

export function conciseText(text: string) {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length <= 240 ? normalized : truncateBody(normalized, 239).text + '…';
}

function ticks(value: string, minimum: number) {
  let length = minimum;
  for (const [run] of value.matchAll(/`+/g)) length = Math.max(length, run.length + 1);
  return '`'.repeat(length);
}

export function fencedCode(code: string, language = '', maxChars = MAX_EXTRACTED_CHARS) {
  if (maxChars < 8 + language.length) return { text: '', truncated: true };
  let fence = ticks(code.slice(0, maxChars), 3);
  if (3 * fence.length + language.length + 2 > maxChars) {
    // Even a file made entirely of backticks must fit its two delimiters.
    fence = '`'.repeat(Math.floor((maxChars - language.length - 2) / 3) + 1);
  }
  const start = fence + language + '\n';
  const available = maxChars - start.length - fence.length;
  if (code.endsWith('\n') && code.length <= available) return { text: start + code + fence, truncated: false };
  const body = truncateBody(code, available - 1);
  return { text: start + body.text + '\n' + fence, truncated: body.truncated };
}

export function codeSpan(code: string) {
  if (!code) return '';
  const marker = ticks(code, 1);
  const padding = code.startsWith('`') || code.endsWith('`') ? ' ' : '';
  return marker + padding + code + padding + marker;
}
