import { extractGranolaNote, isGranolaNoteUrl, MAX_RSC_PAYLOAD_CHARS } from './granolaExtractor.ts';
import { isPublicHttpUrl } from './sourceUrlParsers.ts';
import { isRecord } from './types.ts';

export const MAX_EXTRACTED_CHARS = 120_000;
export const MAX_ARTICLE_IMAGES = 6;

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

export function parseReadableBlocks(markdown: string): ArticleBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ArticleBlock[] = [];
  let paragraph: string[] = [];
  function flush() {
    if (paragraph.length) blocks.push({ kind: 'paragraph', text: paragraph.join('\n') });
    paragraph = [];
  }
  const quote = /^ {0,3}>[ \t]?(.*)$/;
  const list = /^\s*(?:([-*+])|\d+[.)])\s+(.+)$/;
  for (let i = 0; i < lines.length;) {
    const line = lines[i++];
    if (!line.trim()) {
      flush();
      continue;
    }
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(line);
    const quoted = quote.exec(line);
    const item = list.exec(line);
    if (fence && (fence[1][0] !== '`' || !fence[2].includes('`'))) {
      flush();
      const language = fence[2].trim().split(/\s+/, 1)[0];
      const start = i;
      while (i < lines.length) {
        const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[i]);
        if (close?.[1].startsWith(fence[1])) break;
        i++;
      }
      blocks.push({ kind: 'code', ...(language && { language }), code: lines.slice(start, i).join('\n') });
      i++;
    } else if (heading) {
      flush();
      const level = Math.min(heading[1].length, 4) as 1 | 2 | 3 | 4;
      blocks.push({ kind: 'heading', level, text: heading[2].trim().replace(/[ \t]#+$/, '').trimEnd() });
    } else if (quoted) {
      flush();
      const parts = [quoted[1]];
      while (i < lines.length) {
        const next = quote.exec(lines[i]);
        if (!next) break;
        parts.push(next[1]);
        i++;
      }
      blocks.push({ kind: 'quote', text: parts.join('\n') });
    } else if (item) {
      flush();
      const ordered = !item[1];
      const items = [item[2].trim()];
      while (i < lines.length) {
        const next = list.exec(lines[i]);
        if (!next || Boolean(next[1]) === ordered) break;
        items.push(next[2].trim());
        i++;
      }
      blocks.push({ kind: 'list', ordered, items });
    } else {
      paragraph.push(line.trim());
    }
  }
  flush();
  return blocks;
}

const entities = new Map(Object.entries({
  amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  copy: '©', reg: '®', trade: '™', laquo: '«', raquo: '»', bull: '•', middot: '·',
  euro: '€', pound: '£', yen: '¥', times: '×', divide: '÷', rarr: '→', larr: '←',
  eacute: 'é', Eacute: 'É', ouml: 'ö', uuml: 'ü', auml: 'ä', agrave: 'à', ntilde: 'ñ',
}));

function decode(value: string) {
  return value.replace(/&(#[0-9]+|#x[\da-f]+|[a-z]\w*);/gi, (whole, key: string) => {
    if (key[0] !== '#') return entities.get(key) ?? entities.get(key.toLowerCase()) ?? whole;
    const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : whole;
  });
}

type Metadata = Pick<ExtractedArticle, 'title' | 'description' | 'coverImage' | 'author' | 'siteName' | 'publishedAt'>;

function jsonArticle(source: string): Metadata | undefined {
  if (source.length > 512_000) return;
  function field(value: unknown, key = 'name'): string | undefined {
    if (Array.isArray(value)) value = value[0];
    if (isRecord(value)) value = value[key];
    return typeof value === 'string' ? value.trim() || undefined : undefined;
  }
  function find(value: unknown, depth: number): Metadata | undefined {
    if (depth > 8) return;
    if (Array.isArray(value)) {
      for (const child of value) {
        const result = find(child, depth + 1);
        if (result) return result;
      }
    } else if (isRecord(value)) {
      const type = value['@type'];
      const types = Array.isArray(type) ? type : [type];
      if (types.some(name => typeof name === 'string' && /(?:^|\/)(?:Article|NewsArticle|BlogPosting)$/i.test(name))) {
        return {
          title: field(value.headline) || field(value.name), description: field(value.description),
          coverImage: field(value.image, 'url') || field(value.image, 'contentUrl'), author: field(value.author),
          siteName: field(value.publisher) || field(value.isPartOf), publishedAt: field(value.datePublished),
        };
      }
      return find(value['@graph'], depth + 1) ?? find(value.mainEntity, depth + 1);
    }
  }
  try {
    return find(JSON.parse(source), 0);
  } catch {
    return;
  }
}

interface HtmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: (HtmlNode | string)[];
}

const voidTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const blocks = new Set('p div section article main header h1 h2 h3 h4 h5 h6 figure figcaption hr table tr td th li dl dt dd address'.split(' '));
const closesParagraph = new Set([
  ...blocks, 'ul', 'ol', 'blockquote', 'pre', 'aside', 'details', 'dialog', 'fieldset', 'footer', 'form', 'hgroup', 'menu', 'nav', 'search',
]);
const optionalEnds = new Set(['p', 'li', 'td', 'th', 'tr', 'dt', 'dd']);
const ignoredTags = new Set('noscript template svg iframe nav footer aside form button dialog'.split(' '));
const inertTags = new Set(['template', 'noscript']);
const rawTextTags = new Set(['script', 'style', 'title', 'textarea']);
const attributes = new Set('class id role hidden aria-hidden property name content type datetime src data-src data-original srcset width height'.split(' '));
const noise = /(?:^|[^a-z])(?:nav(?:igation|bar)?|sidebar|footer|comments?|share|sharing|subscribe|related|cookie|banner|menu|toc)(?:[^a-z]|$)/i;
const MAX_NODES = 40_000;
const MAX_DEPTH = 96;

// Advance a single cursor through text, tag, attribute and raw-text states. Ignored
// subtrees keep a stack frame so nested end tags cannot re-enable their contents.
function readHtml(html: string, scripts?: string[]) {
  const root: HtmlNode = { tag: '#root', attrs: {}, children: [] };
  const stack: { tag: string; node?: HtmlNode; inCode?: boolean }[] = [{ tag: root.tag, node: root }];
  const skipped: string[] = [];
  let tailInertTags: string[] | undefined;
  const meta = new Map<string, string>();
  let title: string | undefined, time: string | undefined, linked: Metadata | undefined;
  let i = 0, count = 0;
  const tagName = /<(\/?)([a-z][\w:-]*)/iy;
  const attribute = /[^\s"'<>/=]+/y;
  const unquoted = /[^\s>]+/y;
  function space() {
    while (i < html.length && /\s/.test(html[i])) i++;
  }
  function closeSibling(siblings: string[], containers: string[]) {
    if (skipped.length) {
      if (siblings.includes(skipped[skipped.length - 1])) skipped.pop();
      return;
    }
    for (let j = stack.length - 1; j > 0; j--) {
      const { tag, node } = stack[j];
      if (siblings.includes(tag)) {
        stack.length = j;
        return;
      }
      // An implied end tag cannot escape a nested container or an ignored subtree.
      if (containers.includes(tag) || (!node && stack[j - 1].node && !optionalEnds.has(tag))) return;
    }
  }
  function scriptsEnabled() {
    if (tailInertTags) return tailInertTags.length === 0;
    return !stack.some(frame => inertTags.has(frame.tag)) && !skipped.includes('template') && !skipped.includes('noscript');
  }
  function readRawText(tag: string, attrs: Record<string, string>, visible: boolean) {
    const endTag = new RegExp('</' + tag + '\\s*>', 'ig');
    endTag.lastIndex = i;
    const end = endTag.exec(html);
    if (visible && tag === 'title') title ||= decode(html.slice(i, end?.index)).trim();
    if (tag === 'script') {
      const type = attrs.type?.split(';', 1)[0].trim().toLowerCase();
      if (visible && type === 'application/ld+json') linked ??= jsonArticle(html.slice(i, end?.index));
      // Next can stream inline scripts in hidden containers.
      if (scripts && end && attrs.src === undefined &&
        (!type || type === 'module' || /^(?:text|application)\/(?:java|ecma)script$/.test(type)) && scriptsEnabled()) {
        scripts.push(html.slice(i, end.index));
      }
    }
    i = end ? endTag.lastIndex : html.length;
  }
  while (i < html.length) {
    if (count++ === MAX_NODES) {
      if (!scripts) break;
      // Only size-bounded Granola pages request scripts. Keep tokenizing their
      // tail without extending the article tree or losing inert ancestors.
      tailInertTags = stack.map(frame => frame.tag).concat(skipped).filter(tag => inertTags.has(tag));
    }
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith('<!', i) || html.startsWith('<?', i)) {
      const end = html.indexOf('>', i + 2);
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    tagName.lastIndex = i;
    const match = tagName.exec(html);
    if (!match) {
      const next = html.indexOf('<', i + 1);
      const end = next < 0 ? html.length : next;
      if (!tailInertTags && !skipped.length) stack[stack.length - 1].node?.children.push(decode(html.slice(i, end)));
      i = end;
      continue;
    }
    i = tagName.lastIndex;
    const tag = match[2].toLowerCase();
    const attrs: Record<string, string> = Object.create(null);
    space();
    while (i < html.length && html[i] !== '>' && !html.startsWith('/>', i)) {
      attribute.lastIndex = i;
      const key = attribute.exec(html)?.[0].toLowerCase();
      if (!key) {
        i++;
        continue;
      }
      i = attribute.lastIndex;
      space();
      let value = '';
      if (html[i] === '=') {
        i++;
        space();
        const quote = html[i];
        if (quote === '"' || quote === "'") {
          const end = html.indexOf(quote, ++i);
          value = html.slice(i, end < 0 ? html.length : end);
          i = end < 0 ? html.length : end + 1;
        } else {
          unquoted.lastIndex = i;
          value = unquoted.exec(html)?.[0] ?? '';
          i += value.length;
        }
        space();
      }
      if ((!tailInertTags || tag === 'script') && attributes.has(key)) attrs[key] ??= decode(value).trim();
    }
    const closed = html[i] === '/';
    i += closed ? 2 : 1;
    if (tailInertTags) {
      if (match[1]) {
        if (tailInertTags.at(-1) === tag) tailInertTags.pop();
      } else if (!closed && inertTags.has(tag)) {
        tailInertTags.push(tag);
      } else if (rawTextTags.has(tag)) {
        readRawText(tag, attrs, false);
      }
      continue;
    }
    if (match[1]) {
      // A skipped descendant takes precedence over an identically named ancestor.
      const index = skipped.lastIndexOf(tag);
      if (index !== -1) {
        skipped.length = index;
        continue;
      }
      for (let j = stack.length - 1; j > 0; j--) {
        if (stack[j].tag !== tag) continue;
        skipped.length = 0;
        stack.length = j;
        break;
      }
      continue;
    }
    const opens = !closed && !voidTags.has(tag);
    if (!skipped.length || opens) {
      if (!skipped.length && stack[stack.length - 1].tag === 'p' && closesParagraph.has(tag)) stack.pop();
      if (skipped.at(-1) === 'p' && closesParagraph.has(tag)) skipped.pop();
      else if (tag === 'li') closeSibling(['li'], ['ul', 'ol']);
      else if (tag === 'td' || tag === 'th') closeSibling(['td', 'th'], ['tr', 'table']);
      else if (tag === 'tr') closeSibling(['tr'], ['table', 'thead', 'tbody', 'tfoot']);
      else if (tag === 'dt' || tag === 'dd') closeSibling(['dt', 'dd'], ['dl']);
    }
    // Still consume raw-text elements at the depth limit so markup in a script
    // cannot change the skipped depth or expose its contents.
    const frame = stack[stack.length - 1];
    const atLimit = stack.length >= MAX_DEPTH;
    const parent = atLimit ? undefined : frame.node;
    const labels = ((attrs.class ?? '') + ' ' + (attrs.id ?? '')).replace(/\b(?:no|has|with|without)[_-][\w-]+/gi, '');
    const inCode = frame.inCode || tag === 'pre' || tag === 'code';
    const visible = parent && !ignoredTags.has(tag) && attrs.hidden === undefined &&
      attrs['aria-hidden']?.toLowerCase() !== 'true' && (inCode || tag === 'body' || tag === 'html' || !noise.test(labels));
    if (rawTextTags.has(tag)) {
      readRawText(tag, attrs, !!visible);
      continue;
    }
    if (visible && tag === 'meta') {
      const key = (attrs.property || attrs.name)?.toLowerCase();
      if (key && attrs.content && !meta.has(key)) meta.set(key, attrs.content);
    }
    if (visible && tag === 'time') time ||= attrs.datetime;
    const node: HtmlNode | undefined = visible ? { tag, attrs, children: [] } : undefined;
    if (node) parent?.children.push(node);
    if (opens) {
      if (atLimit) skipped.push(tag);
      else stack.push({ tag, node, inCode });
    }
  }
  return { root, meta, title, time, linked, limited: count > MAX_NODES || skipped.length > 0 };
}

function preview({ meta, title }: ReturnType<typeof readHtml>, twitter: boolean) {
  const card = (key: string) => twitter ? meta.get('twitter:' + key) : undefined;
  return {
    title: meta.get('og:title') || card('title') || title,
    description: meta.get('og:description') || meta.get('description') || card('description'),
    coverImage: meta.get('og:image') || meta.get('og:image:secure_url') || card('image') || card('image:src'),
  };
}

export function extractPagePreview(html: string, twitter: boolean) {
  return preview(readHtml(html), twitter);
}

function plainText(node: HtmlNode): string {
  if (node.tag === 'br') return '\n';
  return node.children.map(child => typeof child === 'string' ? child : plainText(child)).join('');
}

function contentRoot(root: HtmlNode) {
  let best: HtmlNode | undefined, bestScore = 0, bestHeading: string | undefined;
  function measure(node: HtmlNode) {
    let chars = 0, links = 0, punctuation = 0, paragraphs = 0, elements = 1;
    const { tag, attrs } = node;
    let heading = tag === 'h1' ? plainText(node).replace(/\s+/g, ' ').trim() : undefined;
    for (const child of node.children) {
      if (typeof child === 'string') {
        chars += child.trim().length;
        for (let i = 0; i < child.length; i++) {
          if ('.,;:!?。，；：！？'.includes(child[i])) punctuation++;
        }
      } else {
        const stats = measure(child);
        heading ||= stats.heading;
        chars += stats.chars;
        links += stats.links;
        punctuation += stats.punctuation;
        paragraphs += stats.paragraphs;
        elements += stats.elements;
      }
    }
    if (tag === 'a') links = chars;
    if (chars >= 10 && (tag === 'p' || tag === 'pre' || tag === 'li')) paragraphs++;
    const semantic = tag === 'article' ? 2 : tag === 'main' || attrs.role === 'main' ? 1.5 : node === root ? 0.6 : 1;
    if (chars && links < chars * 0.85 && (semantic !== 1 || tag === 'div' || tag === 'section' || tag === 'td')) {
      const density = Math.min(1, chars / (elements * 40));
      const prose = Math.min(1, punctuation * 35 / chars);
      const score = semantic * (1 - links / chars) ** 2 *
        (Math.sqrt(chars) * (1 + density + prose) + 5 * Math.min(40, paragraphs));
      if (score > bestScore) {
        best = node;
        bestHeading = heading;
        bestScore = score;
      }
    }
    return { chars, links, punctuation, paragraphs, elements, heading };
  }
  const page = measure(root);
  return { best, heading: bestHeading || page.heading };
}

function resolveImage(value: string, base: string) {
  try {
    const url = new URL(value, base);
    url.hash = '';
    return url;
  } catch {
    return undefined;
  }
}

function* imageSources(attrs: HtmlNode['attrs']) {
  yield attrs.src;
  yield attrs['data-src'];
  yield attrs['data-original'];
  if (!attrs.srcset) return;
  // Keep a data URI and its payload together so the latter never becomes a relative URL.
  for (const [, src] of attrs.srcset.matchAll(/(?:^|,)\s*(data:[^,\s]*,[^\s,]*|[^\s,]+)[^,]*/gi)) yield src;
}

function articleImages(root: HtmlNode, base: string, cover: string | undefined, limit: number) {
  const urls = new Set<string>();
  function add(attrs: HtmlNode['attrs']) {
    if ([attrs.width, attrs.height].some(size => /^\d+(?:\.\d+)?(?:px)?$/i.test(size) && parseFloat(size) <= 48)) return;
    for (const candidate of imageSources(attrs)) {
      if (!candidate || candidate.length > 8192) continue;
      const url = resolveImage(candidate, base);
      if (!url || !isPublicHttpUrl(url) || /\.svg$/i.test(url.pathname)) continue;
      if (url.href !== cover) urls.add(url.href);
      break;
    }
  }
  function visit(node: HtmlNode) {
    if (node.tag === 'img') add(node.attrs);
    for (const child of node.children) {
      if (urls.size >= limit) break;
      if (typeof child !== 'string') visit(child);
    }
  }
  visit(root);
  return [...urls];
}

function codeSpan(code: string) {
  if (!code) return '';
  const marker = ticks(code, 1);
  const padding = code.startsWith('`') || code.endsWith('`') ? ' ' : '';
  return marker + padding + code + padding + marker;
}

function inlineCode(node: HtmlNode) {
  return codeSpan(plainText(node).replace(/\s+/g, ' ').trim());
}

function inlineText(node: HtmlNode): string {
  if (node.tag === 'br') return '\n';
  if (node.tag === 'code') return inlineCode(node);
  const value = node.children.map(child => typeof child === 'string' ? child.replace(/\s+/g, ' ') : inlineText(child)).join('');
  return blocks.has(node.tag) ? '\n' + value + '\n' : value;
}

function toMarkdown(root: HtmlNode, title: string | undefined, limit: number, note = false) {
  const parts: string[] = [];
  const inline: string[] = [];
  let size = 0, substantive = 0, truncated = false, excerpt: string | undefined;
  function append(value: string, prose = false, itemCount = 1) {
    if (!value) return;
    if (value.length >= 8 && !value.startsWith('#')) substantive += itemCount;
    if (prose && (note || value.length >= 8)) excerpt ||= conciseText(value);
    size += value.length + (parts.length ? 2 : 0);
    parts.push(value);
  }
  function flush() {
    if (!inline.length) return;
    const lines = inline.join('').split('\n').map(line => line.replace(/[ \t]+/g, ' ').trim());
    // Old table-based essays use two breaks between paragraphs, often inside a font tag.
    for (const part of lines.join('\n').split(/\n{2,}/)) append(part.trim(), true);
    inline.length = 0;
  }
  function walk(node: HtmlNode) {
    const { tag, attrs, children } = node;
    if (tag === 'br') {
      inline.push('\n');
    } else if (tag === 'code') {
      inline.push(inlineCode(node));
    } else if (/^h[1-6]$/.test(tag)) {
      flush();
      const text = plainText(node).replace(/\s+/g, ' ').trim();
      if (text && !(tag === 'h1' && !parts.length && text === title)) {
        append('#'.repeat(Math.min(4, Math.max(2, Number(tag[1])))) + ' ' + text);
      }
    } else if (tag === 'pre') {
      flush();
      const code = children.find((child): child is HtmlNode => typeof child !== 'string' && child.tag === 'code');
      const classes = (code?.attrs.class ?? '') + ' ' + (attrs.class ?? '');
      const language = /(?:^|\s)lang(?:uage)?-([\w+.-]+)/i.exec(classes)?.[1];
      const source = plainText(node);
      const formatted = fencedCode(source, language, limit - size - (size ? 2 : 0));
      append(formatted.text);
      if (formatted.truncated) size += Math.max(0, source.length - formatted.text.length);
      truncated ||= formatted.truncated;
    } else if (tag === 'blockquote') {
      flush();
      const lines = inlineText(node).split('\n').map(line => line.trim()).filter(Boolean);
      append(lines.map(line => '> ' + line).join('\n'));
    } else if (tag === 'ul' || tag === 'ol') {
      flush();
      const lines: string[] = [];
      for (const child of children) {
        if (typeof child === 'string' || child.tag !== 'li') continue;
        const inner = inlineText(child).trim().replace(/\s+/g, ' ');
        if (note && inner) excerpt ||= conciseText(inner);
        if (inner) lines.push((tag === 'ul' ? '- ' : '1. ') + inner);
      }
      // A short list can stand alone even though it is serialized as one block.
      append(lines.join('\n'), false, lines.length);
    } else {
      const block = blocks.has(tag);
      if (block) flush();
      for (const child of children) {
        if (truncated || (size > limit && (size >= 120 || substantive >= 2))) break;
        if (typeof child === 'string') inline.push(child.replace(/\s+/g, ' '));
        else walk(child);
      }
      if (block) flush();
    }
  }
  walk(root);
  flush();
  const body = truncateBody(parts.join('\n\n'), limit);
  return { content: body.text, excerpt, substantive, size, truncated: truncated || body.truncated };
}

function extractHtmlArticle(html: string, pageUrl: string, { maxChars, maxImages, scripts, note }: {
  maxChars: number; maxImages: number; scripts?: string[]; note?: Pick<ExtractedArticle, 'title' | 'coverImage'>;
}): ExtractedArticle {
  const page = readHtml(html, scripts);
  const { linked, meta, time } = page;
  const { best, heading } = contentRoot(page.root);
  const card = preview(page, true);
  const image = card.coverImage || linked?.coverImage;
  const article: ExtractedArticle = {
    title: note?.title || card.title || linked?.title || heading,
    description: card.description || linked?.description,
    coverImage: image && (resolveImage(image, pageUrl)?.href ?? image),
    author: meta.get('author') || meta.get('article:author') || linked?.author,
    siteName: meta.get('og:site_name') || linked?.siteName,
    publishedAt: meta.get('article:published_time') || linked?.publishedAt || time,
    imageUrls: [],
  };
  // A short or link-only note can lack a scored content root.
  const root = best ?? (note ? page.root : undefined);
  if (!root || maxChars <= 0) return article;
  const title = note ? article.title?.replace(/\s+/g, ' ').trim() : article.title;
  const body = toMarkdown(root, title, maxChars, !!note);
  if (!body.content || (!note && body.size < 120 && body.substantive < 2)) return article;
  article.content = body.content;
  article.excerpt = body.excerpt;
  if (body.truncated || page.limited) article.truncated = true;
  article.imageUrls = articleImages(root, pageUrl, note?.coverImage ?? article.coverImage, maxImages);
  return article;
}

export function extractArticleFromHtml(html: string, pageUrl: string,
  options: { maxChars?: number; maxImages?: number; sourceUrl?: string } = {}): ExtractedArticle {
  const maxChars = Math.min(MAX_EXTRACTED_CHARS, options.maxChars ?? MAX_EXTRACTED_CHARS);
  const maxImages = options.maxImages ?? MAX_ARTICLE_IMAGES;
  const scripts: string[] | undefined = maxChars > 0 && html.length <= MAX_RSC_PAYLOAD_CHARS &&
    (isGranolaNoteUrl(pageUrl) || isGranolaNoteUrl(options.sourceUrl ?? '')) ? [] : undefined;
  const base = extractHtmlArticle(html, pageUrl, { maxChars, maxImages, scripts });
  if (!scripts?.length) return base;
  return extractGranolaNote(scripts, base, {
    pageUrl, maxChars, maxImages, codeSpan, fencedCode, conciseText, truncateBody,
    extractHtml: (source, title) => extractHtmlArticle(source, pageUrl, {
      maxChars, maxImages, note: { title, coverImage: base.coverImage },
    }),
  }) ?? base;
}
