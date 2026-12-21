export type ParsedObsidianLink =
  | { kind: 'obsidian-uri'; file: string; targetVault?: string }
  | { kind: 'wikilink'; file: string };

export interface VaultNoteSnapshot {
  path: string;
  title: string;
  description?: string;
  tags: string[];
}

export type VaultNoteCaptureResult =
  | { ok: true; snapshot: VaultNoteSnapshot }
  | { ok: false; reason: 'not-obsidian-link' | 'wrong-vault' | 'not-found' | 'blocked-file'; message: string };

/** Accept one complete link. Display labels and subpaths don't select a different file. */
export function parseObsidianLink(raw: string): ParsedObsidianLink | null {
  const text = raw.trim();
  if (!text || /[\r\n]/.test(text)) return null;
  const wiki = /^\[\[([^\[\]#|]+)(?:#[^\[\]|]*)?(?:\|[^\[\]|]*)?\]\]$/.exec(text);
  if (wiki) {
    const file = wiki[1].trim();
    return file && !/^https?:\/\//i.test(file) ? { kind: 'wikilink', file } : null;
  }

  const wrapped = /^\[[^\[\]]*\]\((obsidian:\/\/[^\[\]]+)\)$/i.exec(text);
  const uri = /^obsidian:\/\/(open|advanced-uri)\/?\?([^#\s]*)(?:#\S*)?$/i.exec(wrapped?.[1] ?? text);
  if (!uri) return null;
  const params = new URLSearchParams(uri[2]);
  const key = uri[1].toLowerCase() === 'open' ? 'file' : 'filepath';
  const file = params.get(key)?.split('#', 1)[0].trim();
  if (!file || /^https?:\/\//i.test(file)) return null;
  const targetVault = params.get('vault');
  return { kind: 'obsidian-uri', file, ...(targetVault ? { targetVault } : {}) };
}

export function isObsidianLocalLink(raw: string): boolean {
  return parseObsidianLink(raw) !== null;
}

// Only read the two top-level properties used on a card. Ignore other YAML, including nested keys.
function propertyText(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('"')) {
    const quoted = /^"(?:\\.|[^"\\])*"/.exec(value);
    if (!quoted) return '';
    try { return (JSON.parse(quoted[0]) as string).trim(); } catch { return ''; }
  }
  if (value.startsWith("'")) return /^'((?:''|[^'])*)'/.exec(value)?.[1].replace(/''/g, "'").trim() ?? '';
  const plain = value.replace(/(?:^|\s)#.*$/, '').trim();
  return /^(?:[\[{|>]|(?:~|null|true|false|[-+]?\d+(?:\.\d+)?)$)/i.test(plain) ? '' : plain;
}

function noteProperties(lines: string[]) {
  let title = '';
  const tags = new Set<string>();
  let inTags = false;
  for (const line of lines) {
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    const entry = inTags && /^\s*-\s+(.+)$/.exec(line);
    if (entry) {
      tags.add(propertyText(entry[1]));
      continue;
    }
    inTags = false;
    const field = /^(title|tags):(?:\s+(.*))?$/.exec(line);
    if (!field) continue;
    const value = field[2]?.trim() ?? '';
    if (field[1] === 'title') {
      title = propertyText(value);
    } else if (!value || value.startsWith('#')) {
      inTags = true;
    } else {
      const list = /^\[(.*?)\](?:\s*#.*)?$/.exec(value)?.[1] ?? value;
      for (const tag of list.match(/"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^,\s][^,]*/g) ?? []) {
        tags.add(propertyText(tag));
      }
    }
  }
  tags.delete('');
  return { title, tags: [...tags] };
}

export function extractVaultNotePreview(
  markdown: string, fallbackTitle: string, maxChars = 4000,
): Omit<VaultNoteSnapshot, 'path'> {
  const lines = markdown.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  const end = /^---[ \t]*$/.test(lines[0]) ? lines.findIndex((line, i) => i > 0 && /^---[ \t]*$/.test(line)) : -1;
  const { title, tags } = noteProperties(end > 0 ? lines.slice(1, end) : []);
  const body = lines.slice(end + 1).join('\n')
    .replace(/%%[\s\S]*?%%|<!--[\s\S]*?-->/g, '')
    .replace(/^ *(?:`{3,}|~{3,}).*$/gm, '')
    .replace(/!\[\[[^\]\n]*\]\]/g, '')
    .replace(/\[\[([^\]#|\n]+)(?:#[^\]|\n]*)?(?:\|([^\]\n]+))?\]\]/g, (_, file, alias) => alias || file)
    .replace(/!?\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, '$1')
    .replace(/^ *(?:> *)+/gm, '')
    .replace(/^ *(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\] +)?/gm, '')
    .replace(/^ *#{1,6} +(.+)$/gm, '\n$1\n')
    .replace(/(\*{1,3}|~~|==|`{1,2})(?=\S)([^\n]+?)(?<=\S)\1/g, '$2')
    .replace(/(?<!\w)(_{1,3})(?=\S)([^\n]+?)(?<=\S)\1(?!\w)/g, '$2')
    .split(/\n[ \t]*\n/)
    .map(paragraph => paragraph.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .join('\n\n');
  const limit = Math.max(0, Math.floor(maxChars));
  const description = body.length <= limit ? body
    : limit ? body.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + '…' : '';
  return { title: title || fallbackTitle, tags, ...(description && { description }) };
}
