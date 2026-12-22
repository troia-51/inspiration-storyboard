import type { ExtractedArticle } from './articleExtractor.ts';
import { count, isPublicHttpUrl, list, text } from './sourceUrlParsers.ts';
import { isHttpUrl, isRecord } from './types.ts';

export const MAX_RSC_PAYLOAD_CHARS = 4 * 1024 * 1024;
const MAX_REF_DEPTH = 48;
const MAX_JSON_DEPTH = 256;
const MAX_JSON_NODES = 100_000;
const MAX_PM_DEPTH = 48;
const MAX_PM_NODES = 50_000;

export function isGranolaNoteUrl(url: string): boolean {
  return isHttpUrl(url) && new URL(url).hostname.toLowerCase().replace(/\.+$/, '') === 'notes.granola.ai';
}

// The HTML reader supplies only executable script blocks. Skip other JS strings
// and comments so quoted examples cannot contribute chunks to the stream.
function flightStream(scripts: string[]) {
  const token = /\bself\s*\.\s*__next_f|\(\s*self\s*\.\s*__next_f\s*=\s*self\s*\.\s*__next_f\s*\|\|\s*\[\s*\]\s*\)|["'\x60]|\/\/|\/\*/g;
  const push = /\s*\.\s*push\s*\(\s*\[\s*1\s*,\s*"/y;
  const close = /\s*\]\s*\)/y;
  const chunks: string[] = [];
  let size = 0;
  for (const script of scripts) {
    if (!script.includes('__next_f')) continue;
    token.lastIndex = 0;
    let match;
    while ((match = token.exec(script))) {
      if (match[0][0] === '/') {
        const line = match[0] === '//';
        const end = script.indexOf(line ? '\n' : '*/', token.lastIndex);
        if (end < 0) break;
        token.lastIndex = end + (line ? 1 : 2);
        continue;
      }
      const call = match[0].length > 1;
      push.lastIndex = token.lastIndex;
      if (call && !push.test(script)) continue;
      const start = (call ? push : token).lastIndex - 1;
      let end = start + 1;
      while (end < script.length && script[end] !== script[start]) end += script[end] === '\\' ? 2 : 1;
      token.lastIndex = end + 1;
      if (!call) continue;
      close.lastIndex = end + 1;
      if (!close.test(script)) return null;
      const chunk: string = JSON.parse(script.slice(start, end + 1));
      size += chunk.length;
      if (size > MAX_RSC_PAYLOAD_CHARS) return null;
      chunks.push(chunk);
      token.lastIndex = close.lastIndex;
    }
  }
  return chunks.join('');
}

// T rows have a UTF-8 byte count, not a newline terminator. The next row can
// start immediately after the last code point of this one.
function textEnd(stream: string, i: number, bytes: number) {
  while (bytes > 0 && i < stream.length) {
    const point = stream.codePointAt(i)!;
    bytes -= point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    i += point <= 0xffff ? 1 : 2;
  }
  return bytes === 0 ? i : -1;
}

function readFlight(stream: string) {
  const textChunks = new Map<string, string>();
  const jsonRows = new Map<string, unknown>();
  const header = /([\da-f]*):/iy;
  const length = /T([\da-fA-F]+),/y;
  let i = 0, rows = 0;
  while (i < stream.length) {
    if (stream[i] === '\n' || stream[i] === '\r') {
      i++;
      continue;
    }
    header.lastIndex = i;
    const row = header.exec(stream);
    if (!row || ++rows > MAX_JSON_NODES) return null;
    const id = row[1].toLowerCase();
    i = header.lastIndex;
    if (stream[i] === 'T') {
      length.lastIndex = i;
      const match = length.exec(stream);
      if (!id || !match) return null;
      const end = textEnd(stream, length.lastIndex, parseInt(match[1], 16));
      if (end < 0) return null;
      textChunks.set(id, stream.slice(length.lastIndex, end));
      i = end;
    } else {
      const newline = stream.indexOf('\n', i);
      const end = newline < 0 ? stream.length : newline;
      const body = stream.slice(i, end).trim();
      // Flight tags include lowercase stream markers. Only model rows start
      // with a JSON value, and malformed models must still fail parsing.
      if (/^[\[{"\d-]|^(?:true|false|null)(?:$|\s)/.test(body)) {
        if (!id) return null;
        jsonRows.set(id, JSON.parse(body));
      }
      i = end + 1;
    }
  }

  // Resolve fields on demand. Expanding the whole graph would duplicate shared
  // subtrees and recurse through unrelated React references.
  function resolve(value: unknown): unknown {
    if (typeof value !== 'string' || !value.startsWith('$')) return value;
    const visited = new Set<string>();
    while (typeof value === 'string') {
      if (value === '$undefined') return undefined;
      if (value.startsWith('$$')) return value.slice(1);
      if (/^\$D\d{4}-/.test(value)) return value.slice(2);
      const ref = /^\$@?([\da-f]{1,16})$/i.exec(value);
      if (!ref) break;
      const id = ref[1].toLowerCase();
      if (visited.has(id) || visited.size >= MAX_REF_DEPTH) return undefined;
      visited.add(id);
      // T rows are literal text even when they start with a Flight token.
      if (textChunks.has(id)) return textChunks.get(id);
      value = jsonRows.get(id);
    }
    return value;
  }
  return { jsonRows, resolve };
}

type Resolve = (value: unknown) => unknown;

function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function findNote({ jsonRows, resolve }: NonNullable<ReturnType<typeof readFlight>>) {
  let panel: Record<string, unknown> | undefined, metadata: Record<string, unknown> | undefined;
  let nodes = 0, unauthorized = false;
  function isUnauthorized(value: Record<string, unknown>) {
    return Object.hasOwn(value, 'unauthorized') && resolve(value.unauthorized) === true;
  }

  // Check both the wrapper and its prop even after finding usable note data.
  function noteProp(value: Record<string, unknown>, key: 'documentPanel' | 'documentMetadata') {
    if (!Object.hasOwn(value, key)) return;
    unauthorized ||= isUnauthorized(value);
    const prop = resolve(value[key]);
    if (!isRecord(prop)) return;
    unauthorized ||= isUnauthorized(prop);
    return prop;
  }

  // Every referenced object has its own row. Walk each tree once without
  // following edges, and leave the panel body to its own traversal budget.
  function visit(value: unknown, depth: number) {
    if (++nodes > MAX_JSON_NODES || depth > MAX_JSON_DEPTH) return;
    if (isRecord(value)) {
      const candidate = noteProp(value, 'documentPanel');
      if (!panel && candidate && Object.hasOwn(candidate, 'panel') && isRecord(resolve(candidate.panel))) {
        panel = candidate;
      }
      const info = noteProp(value, 'documentMetadata');
      if (!metadata && info && Object.keys(info).length) metadata = info;
      for (const key of Object.keys(value)) {
        if (nodes > MAX_JSON_NODES || unauthorized) break;
        if (key === 'documentMetadata' || (key === 'panel' && value === panel)) continue;
        if (key === 'content' && value.type === 'doc') continue;
        visit(value[key], depth + 1);
      }
    } else if (Array.isArray(value)) {
      for (const child of value) {
        if (nodes > MAX_JSON_NODES || unauthorized) break;
        visit(child, depth + 1);
      }
    }
  }
  for (const row of jsonRows.values()) {
    visit(row, 0);
    if (nodes > MAX_JSON_NODES || unauthorized) return null;
  }
  if (!panel) return null;
  const body = resolve(panel.panel);
  const document = record(resolve(panel.document));
  if (!isRecord(body) || isUnauthorized(body) || isUnauthorized(document)) return null;
  return { body, document, metadata: metadata ?? {} };
}

type ArticleTools = Pick<typeof import('./articleExtractor.ts'), 'conciseText' | 'truncateBody' | 'fencedCode'> & {
  pageUrl: string;
  maxChars: number;
  maxImages: number;
  codeSpan(code: string): string;
  extractHtml(html: string, title?: string): ExtractedArticle;
};

function imageUrl(src: string, pageUrl: string) {
  if (!src || src.length > 8192) return;
  try {
    const url = new URL(src, pageUrl);
    url.hash = '';
    if (isPublicHttpUrl(url) && !/\.svg$/i.test(url.pathname)) return url.href;
  } catch {
    // Skip malformed images without losing the rest of the note.
  }
}

function linkTarget(href: string) {
  if (href.length > 8192 || /[\s<>\\\x00-\x1f\x7f]/.test(href)) return;
  if (!isHttpUrl(href) && !/^mailto:.+/i.test(href)) return;
  return href.replace(/\(/g, '%28').replace(/\)/g, '%29');
}

function proseMirror(content: unknown, resolve: Resolve, title: string | undefined, cover: string | undefined,
  { pageUrl, maxChars, maxImages, codeSpan, fencedCode, truncateBody, conciseText }: ArticleTools) {
  if (typeof content === 'string') {
    try {
      content = JSON.parse(content);
      // A serialized ProseMirror document is one Flight string. Its inner
      // strings (e.g. currency amounts) are not themselves Flight tokens.
      resolve = value => value;
    } catch {
      return null;
    }
  }
  const images = new Set<string>();
  let nodes = 0, chars = 0, truncated = false, opening = true, excerpt: string | undefined;

  // Charge for each use of shared strings as well as each node. A tiny row
  // referencing the same large text many times must not expand without bound.
  function read(value: unknown) {
    const result = resolve(value);
    if (typeof result === 'string' && (chars += result.length) > MAX_RSC_PAYLOAD_CHARS) {
      truncated = true;
      return undefined;
    }
    return result;
  }

  function marked(source: string, marks: unknown[]) {
    if (!marks.length) return source;
    const trimmed = source.trim();
    if (!trimmed) return source;
    const kinds = new Set<unknown>();
    let href;
    for (const entry of marks) {
      if (truncated || ++nodes > MAX_PM_NODES) {
        truncated = true;
        break;
      }
      const mark = record(read(entry));
      const kind = read(mark.type);
      kinds.add(kind);
      if (kind === 'link') href = linkTarget(text(read(record(read(mark.attrs)).href)));
    }
    let value = trimmed;
    if (kinds.has('code')) {
      value = codeSpan(value);
    } else {
      if (href) value = value.replace(/[\\[\]]/g, '\\$&');
      if (kinds.has('bold') || kinds.has('strong')) value = '**' + value + '**';
      if (kinds.has('italic') || kinds.has('em')) value = '*' + value + '*';
      if (kinds.has('strike')) value = '~~' + value + '~~';
    }
    if (href) value = '[' + value + '](' + href + ')';
    const start = source.length - source.trimStart().length;
    return source.slice(0, start) + value + source.slice(start + trimmed.length);
  }

  // Keep plain inline text alongside markup for title comparison, excerpts
  // and code blocks. Only block boundaries introduce Markdown separators.
  interface Line { plain: string[]; code: boolean }
  function render(input: unknown, depth: number, line?: Line, marker = '- '): string {
    if (depth > MAX_PM_DEPTH || ++nodes > MAX_PM_NODES) {
      truncated = true;
      return '';
    }
    const node = record(read(input));
    const type = read(node.type);
    if (type === 'text' || type === 'hardBreak') {
      const value = type === 'hardBreak' ? '\n' : read(node.text);
      if (typeof value !== 'string') return '';
      line?.plain.push(value);
      return line?.code ? value : marked(value, list(read(node.marks)));
    }
    const attrs = record(read(node.attrs));
    if (type === 'image') {
      if (images.size < maxImages) {
        const url = imageUrl(text(read(attrs.src)), pageUrl);
        if (url && url !== cover) images.add(url);
      }
      return '';
    }
    if (type === 'horizontalRule') {
      opening = false;
      return '---';
    }

    const isList = type === 'orderedList' || type === 'bulletList' || type === 'taskList';
    const item = type === 'listItem' || type === 'taskItem';
    const isLine = type === 'paragraph' || type === 'heading' || type === 'codeBlock';
    const inline = line ?? (isLine ? { plain: [], code: type === 'codeBlock' } : undefined);
    if (isList || item || type === 'blockquote') opening = false;
    const children = list(read(node.content));
    const parts: string[] = [];
    const separator = inline ? '' : isList || item ? '\n' : '\n\n';
    let number = count(read(attrs.start)) || 1;
    let size = 0;
    for (const child of children) {
      if (truncated) break;
      const part = render(child, depth + 1, inline, type === 'orderedList' ? number + '. ' : '- ');
      if (!part) continue;
      if (type === 'orderedList') number++;
      if (parts.length) size += separator.length;
      // Bound intermediate blocks before indenting or quoting their lines.
      // Keep one extra character so truncateBody can choose a clean boundary.
      if (!inline && size + part.length > maxChars) {
        const slice = part.slice(0, Math.max(0, maxChars + 1 - size));
        if (slice) parts.push(slice);
        truncated = true;
        break;
      }
      parts.push(part);
      size += part.length;
    }
    const body = parts.join(separator);
    if (line || !body) return body;
    if (inline) {
      const plain = inline.plain.join('').replace(/\s+/g, ' ').trim();
      if (!plain) return '';
      const first = opening;
      opening = false;
      if (type === 'heading') {
        const level = Math.min(6, count(read(attrs.level)) || 1);
        if (first && level === 1 && plain === title?.replace(/\s+/g, ' ').trim()) return '';
        return '#'.repeat(level) + ' ' + body.replace(/\s*\n+\s*/g, ' ').trim();
      }
      if (type === 'codeBlock') {
        const language = /^[\w+.-]{1,64}(?=\s|$)/.exec(text(read(attrs.language)))?.[0];
        const code = fencedCode(body, language, maxChars);
        truncated ||= code.truncated;
        return code.text;
      }
      excerpt ||= conciseText(plain);
      return body.trim();
    }
    if (item) {
      const check = type === 'taskItem' ? (read(attrs.checked) === true ? '[x] ' : '[ ] ') : '';
      return marker + check + body.replace(/\n(?=.)/g, '\n' + ' '.repeat(marker.length));
    }
    if (type === 'blockquote') return body.split('\n').map(s => s ? '> ' + s : '>').join('\n');
    return body;
  }

  const root = Array.isArray(content) ? { type: 'doc', content } : content;
  const markdown = render(root, 0).trimStart();
  if (!markdown) return null;
  const body = truncateBody(markdown, maxChars);
  return { content: body.text.trimEnd(), imageUrls: [...images], excerpt, truncated: truncated || body.truncated };
}

function originalHtml(source: string, title: string | undefined) {
  if (/^<(?:!doctype\s+html|html|head|body)\b/i.test(source)) return source;
  const escaped = (title ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return '<head><title>' + escaped + '</title></head><article>' + source + '</article>';
}

export function extractGranolaNote(scripts: string[], base: ExtractedArticle, tools: ArticleTools): ExtractedArticle | null {
  try {
    const stream = flightStream(scripts);
    if (!stream) return null;
    const flight = readFlight(stream);
    if (!flight) return null;
    const note = findNote(flight);
    if (!note) return null;
    const { body, document, metadata } = note;
    const { resolve } = flight;
    const field = (value: unknown) => text(resolve(value));
    const title = field(document.title) || field(metadata.title) || base.title;
    const owner = record(resolve(document.owner));
    const creator = record(resolve(record(resolve(document.people)).creator));
    let article: ExtractedArticle | null = proseMirror(resolve(body.content), resolve, title, base.coverImage, tools);
    if (!article?.content) {
      const html = field(body.original_content);
      if (!html || html.length > MAX_RSC_PAYLOAD_CHARS) return null;
      article = tools.extractHtml(originalHtml(html, title), title);
    }
    if (!article.content) return null;
    return {
      title: title || article.title, siteName: 'Granola',
      description: field(metadata.description) || base.description, coverImage: base.coverImage,
      author: field(owner.name) || field(creator.name) || field(metadata.author) || base.author,
      publishedAt: field(document.created_at) || field(metadata.created_at) || field(document.updated_at) || base.publishedAt,
      content: article.content, excerpt: article.excerpt || tools.conciseText(article.content), imageUrls: article.imageUrls,
      ...(article.truncated && { truncated: true }),
    };
  } catch {
    // Broken or partial Flight responses still have a usable HTML preview.
    return null;
  }
}
