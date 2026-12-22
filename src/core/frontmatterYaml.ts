// Offsets into the original YAML. A field owns whole lines, but an edit only
// replaces the value token, leaving the key, properties and comments in place.
interface Field {
  start: number;
  from: number;
  to: number;
  end: number;
  tag?: string;
}

interface YamlMapping {
  source: string;
  fields: Map<string, Field>;
}

const escapes: Record<string, string> = {
  '0': '\0', a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b',
  ' ': ' ', '\t': '\t', '"': '"', '/': '/', '\\': '\\', N: '\x85', _: '\xa0', L: '\u2028', P: '\u2029',
};

function scalar(raw: string): string {
  if (raw.startsWith("'")) return raw.slice(1, -1).replaceAll("''", "'").replace(/\n[ \t]*/g, ' ');
  if (!raw.startsWith('"')) return raw;
  return raw.slice(1, -1).replace(/\\(?:x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8}|\n[ \t]*|.)|\n[ \t]*/g, token => {
    if (token[0] === '\n') return ' ';
    if (token[1] === '\n') return '';
    if (token.length > 2) return String.fromCodePoint(parseInt(token.slice(2), 16));
    if (!Object.hasOwn(escapes, token[1])) throw new Error('Invalid YAML escape.');
    return escapes[token[1]];
  });
}

function quoteEnd(source: string, start: number): number {
  const quote = source[start];
  for (let i = start + 1; i < source.length; i++) {
    if (quote === '"' && source[i] === '\\') i++;
    else if (source[i] === quote) {
      if (quote === "'" && source[i + 1] === "'") i++;
      else return i + 1;
    }
  }
  throw new Error('Unclosed YAML quote.');
}

function flowEnd(source: string, start: number, items?: string[]): number {
  const stack: string[] = [];
  let tokenStart = true;
  let hasItem = false;
  let item = '';
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (c === '#' && /\s/.test(source[i - 1])) {
      i = source.indexOf('\n', i);
      if (i < 0) break;
    } else if (tokenStart && (c === '&' || c === '!')) {
      const property = /^(?:!<[^>\s]*>|[&!][^\s,[\]{}]*)/.exec(source.slice(i))![0];
      if (stack.length === 1) hasItem = true;
      i += property.length - 1;
    } else if ((c === '"' || c === "'") && tokenStart) {
      const end = quoteEnd(source, i);
      if (items && stack.length === 1) item += source.slice(i, end);
      tokenStart = false;
      i = end - 1;
    } else if (c === '[' || c === '{') {
      if (stack.length === 1) hasItem = true;
      stack.push(c === '[' ? ']' : '}');
      tokenStart = true;
    } else if (c === ']' || c === '}' || c === ',') {
      if (items && stack.length === 1 && (hasItem || item.trim())) {
        items.push(scalar(item.trim()));
        hasItem = false;
        item = '';
      }
      tokenStart = c === ',';
      if (tokenStart) continue;
      if (stack.pop() !== c) throw new Error('Mismatched YAML flow delimiter.');
      if (!stack.length) return i + 1;
    } else {
      if (items && stack.length === 1) item += c;
      if (!/\s/.test(c)) tokenStart = c === ':' && (/\s/.test(source[i + 1]) || /["'}\]]/.test(source[i - 1]));
    }
  }
  throw new Error('Unclosed YAML flow collection.');
}

function plainValue(line: string): string {
  return line.replace(/(?:^|[ \t])#.*/, '').trimEnd();
}

const commentOrBlank = /^[ \t]*(?:#.*)?$/;
const blockHeader = /^[|>](?:[1-9][+-]?|[+-][1-9]?)?$/;

function lineScalar(source: string, from: number) {
  const quoted = source[from] === '"' || source[from] === "'";
  const to = quoted ? quoteEnd(source, from) : from;
  const eol = source.indexOf('\n', to);
  if (quoted && !commentOrBlank.test(source.slice(to, eol))) throw new Error('Unexpected YAML after quote.');
  return { value: quoted ? scalar(source.slice(from, to)) : plainValue(source.slice(from, eol)), next: eol + 1 };
}

function enclosedEnd(source: string, from: number) {
  if (source[from] === '"' || source[from] === "'") return quoteEnd(source, from);
  if (source[from] === '[' || source[from] === '{') return flowEnd(source, from);
}

function mappingColon(source: string, start: number, eol: number): number {
  const end = enclosedEnd(source, start);
  if (end !== undefined) {
    const separator = /^[ \t]*:(?=[ \t]|$)/.exec(source.slice(end, eol));
    return separator ? end + separator[0].length - 1 : -1;
  }
  const offset = source.slice(start, eol).search(/:(?=[ \t]|$)|[ \t]#/);
  return offset >= 0 && source[start + offset] === ':' ? start + offset : -1;
}

function valueStart(source: string, at: number, eol: number) {
  const properties = /^[ \t]*(?:(?:&\S+|!\S*)[ \t]*)*/.exec(source.slice(at, eol))![0];
  return { from: at + properties.length, tag: /(?:^|[ \t])(!\S*)/.exec(properties)?.[1] };
}

export function scanYaml(source: string): YamlMapping {
  if (source && !source.endsWith('\n')) source += '\n';
  const fields = new Map<string, Field>();
  let at = 0;
  while (at < source.length) {
    const start = at;
    let eol = source.indexOf('\n', at);
    const line = source.slice(at, eol);
    at = eol + 1;
    if (commentOrBlank.test(line)) continue;
    let key: string;
    let colon: number;
    const explicit = /^\?(?:[ \t]+|$)/.exec(line);
    if (explicit) {
      const entry = lineScalar(source, start + explicit[0].length);
      key = entry.value;
      at = colon = entry.next;
      while (colon < source.length) {
        eol = source.indexOf('\n', colon);
        if (!commentOrBlank.test(source.slice(colon, eol))) break;
        colon = eol + 1;
      }
      if (source[colon] !== ':' || !/\s/.test(source[colon + 1])) colon = -1;
    } else {
      colon = mappingColon(source, start, eol);
      if (colon <= start || /^(?:\s|-(?:\s|$))/.test(line)) throw new Error('Expected a frontmatter mapping.');
      key = scalar(source.slice(start, colon).trimEnd());
    }
    if (fields.has(key)) throw new Error('Duplicate frontmatter key: ' + key);
    if (colon < 0) {
      fields.set(key, { start, from: at, to: at, end: at });
      continue;
    }
    let { from, tag } = valueStart(source, colon + 1, eol);
    if (from === eol || source[from] === '#') {
      for (let next = eol + 1; next < source.length;) {
        const newline = source.indexOf('\n', next);
        if (!/[ \t]/.test(source[next]) && !commentOrBlank.test(source.slice(next, newline))) break;
        const candidate = valueStart(source, next, newline);
        tag ??= candidate.tag;
        if (candidate.from !== newline && source[candidate.from] !== '#') {
          if (!/^[-?](?:[ \t]|$)/.test(source.slice(candidate.from, newline)) &&
              mappingColon(source, candidate.from, newline) < 0) {
            from = candidate.from;
            eol = newline;
          }
          break;
        }
        if (source.slice(next, candidate.from).trim()) {
          from = candidate.from;
          eol = newline;
        }
        next = newline + 1;
      }
    }
    const closed = enclosedEnd(source, from);
    const to = closed ?? from + plainValue(source.slice(from, eol)).length;
    eol = source.indexOf('\n', to);
    if (!commentOrBlank.test(source.slice(to, eol))) throw new Error('Unexpected YAML after value.');
    const block = blockHeader.test(source.slice(from, to));
    at = eol + 1;
    let end = at;
    while (at < source.length) {
      const next = source.indexOf('\n', at);
      const continuation = source.slice(at, next);
      if (/^[ \t]*$/.test(continuation) || (!block && /^[ \t]*#/.test(continuation))) {
        at = next + 1;
        continue;
      }
      if (!/^[ \t]/.test(continuation) && !(from === to && /^-(?:\s|$)/.test(continuation))) break;
      if (closed !== undefined) throw new Error('Unexpected YAML after value.');
      end = at = next + 1;
    }
    fields.set(key, { start, from, to, end, tag });
  }
  return { source, fields };
}

export function readFrontmatter(markdown: string) {
  const open = /^\uFEFF?---[ \t]*\r?\n/.exec(markdown);
  if (!open) return;
  const delimiter = /\n---[ \t]*(?:\r?\n|$)/g;
  delimiter.lastIndex = open[0].length - 1;
  const close = delimiter.exec(markdown);
  if (!close) throw new Error('Missing closing frontmatter delimiter.');
  const source = markdown.slice(open[0].length, close.index + 1).replaceAll('\r\n', '\n');
  return {
    ...scanYaml(source), bodyStart: delimiter.lastIndex,
    opening: open[0], closing: close[0].slice(1).replace(/\r?\n$/, ''),
  };
}

function scalarToken(yaml: YamlMapping, key: string): string | undefined {
  const field = yaml.fields.get(key);
  if (!field || field.end > yaml.source.indexOf('\n', field.to) + 1) return;
  return yaml.source.slice(field.from, field.to);
}

export function supportsSchema(yaml: YamlMapping, version: number): boolean {
  const field = yaml.fields.get('schema-version');
  if (!field) return true;
  if (field.tag && field.tag !== '!!int' && field.tag !== '!<tag:yaml.org,2002:int>') return false;
  return scalarToken(yaml, 'schema-version') === String(version);
}

export function hasStoryboardFrontmatter(markdown: string): boolean {
  try {
    const yaml = readFrontmatter(markdown);
    return !!yaml && scalar(scalarToken(yaml, 'storyboard-plugin') ?? '') === 'parsed';
  } catch {
    return false;
  }
}

export function customFields(yaml: YamlMapping, managed: object): string[] {
  const pieces: string[] = [];
  let at = 0;
  for (const [key, field] of yaml.fields) {
    if (!Object.hasOwn(managed, key)) continue;
    pieces.push(yaml.source.slice(at, field.start));
    at = field.end;
  }
  pieces.push(yaml.source.slice(at));
  return pieces.join('').split('\n').slice(0, -1);
}

function updateTags(source: string, field: Field): string {
  const { start, from, to, end } = field;
  const head = source.slice(start, from);
  const value = source.slice(from, to);
  const tail = source.slice(to, end);
  if (value.startsWith('[')) {
    const items: string[] = [];
    flowEnd(value, 0, items);
    if (items.includes('storyboard')) return source.slice(start, end);
    return head + '[storyboard' + (items.length ? ', ' : '') + value.slice(1) + tail;
  }
  const plainWithFlowChars = !/^["'{]/.test(value) && /[,\[\]{}"']/.test(value);
  if (value && (plainWithFlowChars || blockHeader.test(value) || tail.indexOf('\n') < tail.length - 1)) {
    const lineStart = head.lastIndexOf('\n') + 1;
    const header = head.slice(lineStart).trim() ? head.trimEnd() + '\n' : head.slice(0, lineStart);
    return header + '  - storyboard\n  - ' + value + tail.replace(/\n(?=.)/g, '\n  ');
  }
  if (/^(?:~|null|Null|NULL)$/.test(value)) return head + '[storyboard]' + tail;
  if (value) return head + (scalar(value) === 'storyboard' ? value : '[storyboard, ' + value + ']') + tail;
  const first = tail.indexOf('\n') + 1;
  let indent: string | undefined;
  let found = false;
  for (let at = first; at < tail.length;) {
    const eol = tail.indexOf('\n', at);
    const line = tail.slice(at, eol);
    const match = /^([ \t]*)-(?:[ \t]+|$)/.exec(line);
    if (!match && indent === undefined && !commentOrBlank.test(line)) {
      return head + tail.slice(0, first) + '  - storyboard\n  -\n' + tail.slice(first).replace(/^(?=.)/gm, '  ');
    }
    if (!match || (indent !== undefined && indent !== match[1])) {
      at = eol + 1;
      continue;
    }
    indent = match[1];
    const item = lineScalar(tail, at + match[0].length);
    if (item.value === 'storyboard') found = true;
    at = item.next;
  }
  if (found) return source.slice(start, end);
  return head + tail.slice(0, first) + (indent ?? '  ') + '- storyboard\n' + tail.slice(first);
}

function newValue(key: string, value: string) {
  return (key === 'tags' ? ':' : ': ') + value + '\n';
}

export function updateYaml(yaml: YamlMapping, values: Record<string, string>): string {
  const { source, fields } = yaml;
  const pieces: string[] = [];
  let at = 0;
  for (const [key, field] of fields) {
    if (!Object.hasOwn(values, key)) continue;
    const { from, to, end } = field;
    if (from === end) {
      pieces.push(source.slice(at, end), newValue(key, values[key]));
    } else if (key === 'tags') {
      pieces.push(source.slice(at, field.start), updateTags(source, field));
    } else {
      pieces.push(source.slice(at, from));
      const eol = source.indexOf('\n', to);
      if (!/\s/.test(source[from - 1])) pieces.push(' ');
      pieces.push(values[key]);
      if (source[to] === '#') pieces.push(' ');
      pieces.push(source.slice(to, eol + 1));
    }
    at = end;
  }
  pieces.push(source.slice(at));
  for (const [key, value] of Object.entries(values)) {
    if (!fields.has(key)) pieces.push(key + newValue(key, value));
  }
  const updated = pieces.join('');
  scanYaml(updated);
  return updated;
}
