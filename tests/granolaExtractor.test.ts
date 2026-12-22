import { describe, expect, it } from 'vitest';
import { extractArticleFromHtml, MAX_ARTICLE_IMAGES, MAX_EXTRACTED_CHARS } from '../src/core/articleExtractor';
import { isGranolaNoteUrl } from '../src/core/granolaExtractor';
import { captureUrl } from '../src/core/sourceFetchCore';
import { isInboxItem } from '../src/core/types';
import { captureUrlInObsidian } from '../src/obsidian/obsidianFetchers';

const share = 'https://notes.granola.ai/t/abc';
const page = 'https://notes.granola.ai/d/xyz';
const shell = [
  '<head><title>Page title</title><meta property="og:description" content="Page description">',
  '<meta name="author" content="HTML author"><meta property="article:published_time" content="2025-01-01">',
  '<meta property="og:image" content="/cover.jpg"></head><main><h1>Loading…</h1></main>',
].join('');
const document = { title: '研究 & 設計', owner: { name: 'Ada' }, created_at: '2026-12-20T09:00:00Z' };

function row(id: string, value: unknown) {
  return id + ':' + JSON.stringify(value) + '\n';
}

function textRow(id: string, value: string) {
  return id + ':T' + new TextEncoder().encode(value).length.toString(16) + ',' + value;
}

function push(chunk: string) {
  return 'self.__next_f.push([1,' + JSON.stringify(chunk).replace(/</g, '\\u003c') + '])';
}

function scripts(...chunks: string[]) {
  return chunks.map(chunk => '<script>' + push(chunk) + '</script>').join('');
}

function note(panel: unknown, info: unknown = document, metadata: unknown = {}) {
  return row('a', ['$', '$L1', null, { children: [
    '$', '$L9', null, { documentPanel: { document: info, panel }, documentMetadata: metadata },
  ] }]);
}

function paragraph(...children: unknown[]) {
  return { type: 'paragraph', content: children.map(child => typeof child === 'string' ? { type: 'text', text: child } : child) };
}

function marked(text: string, ...types: string[]) {
  return { type: 'text', text, marks: types.map(type => ({ type })) };
}

function link(text: string, href: string) {
  return { type: 'text', text, marks: [{ type: 'link', attrs: { href } }] };
}

function heading(level: number, text: string) {
  return { type: 'heading', attrs: { level }, content: [{ type: 'text', text }] };
}

function image(src: string) {
  return { type: 'image', attrs: { src } };
}

function item(...content: unknown[]) {
  return { type: 'listItem', content };
}

describe('Granola Flight notes', () => {
  it('joins split rows, preserves escaped strings and serializes the entire note instead of the shell', () => {
    const content = { type: 'doc', content: [
      heading(1, ' 研究   & 設計 '), heading(2, 'Goals'),
      paragraph('試用 "Demo" 🚀 \\ ', marked(' bold ', 'bold'), marked('italic ', 'em'), { type: 'hardBreak' },
        marked('a`b', 'code', 'bold', 'italic'), ' ', link('read', 'https://example.org/a?b=1&c=2'),
        ' ', link('skip', 'javascript:alert(1)')),
      heading(3, 'Steps'),
      { type: 'bulletList', content: [
        item(paragraph('Prepare'), paragraph('Keep this line'), {
          type: 'orderedList', attrs: { start: 3 }, content: [
            item(paragraph('Start'), { type: 'bulletList', content: [item(paragraph('Nested'))] }),
            item(paragraph('Finish')),
          ],
        }),
        item(paragraph('Review')),
      ] },
      heading(4, 'Quote'), { type: 'blockquote', content: [paragraph('Line one'), paragraph('Line two')] },
      { type: 'codeBlock', attrs: { language: 'ts' }, content: [marked('  const s = "```";\n', 'strong')] },
      { type: 'horizontalRule' }, heading(1, '研究 & 設計'), heading(7, 'Afterword'),
      { type: 'customBlock', content: [paragraph(marked('Last', 'strong'), marked(' few ', 'italic'), marked('words', 'strike'))] },
    ] };
    const stream = '0:I[1,"module"]\n1:HL["/styles.css","style"]\n:HL["/font.woff","font"]\n2:E{"message":"ignored"}\n' +
      note({ content, original_content: '<p>Old HTML</p>' }, document, {
        title: 'Other', author: 'Other', created_at: '2020-01-01', description: 'Summary',
      });
    const a = stream.indexOf('documentPanel') + 4;
    const b = stream.indexOf('\\"Demo') + 1;
    const c = stream.indexOf('🚀') + 1;
    const html = shell + '<script nonce="n">( self.__next_f = self.__next_f || [] ).push( [ 1 , ' +
      JSON.stringify(stream.slice(0, a)) + ' ] );</script>' +
      '<script type="text/javascript">self.__next_f.push([0]);' + push(stream.slice(a, b)) + ';' +
      'self.__next_f.push([2,"ignore"]);' + push(stream.slice(b, c)) + ';</script>' + scripts(stream.slice(c));
    const result = extractArticleFromHtml(html, share);
    expect(result).toMatchObject({
      title: document.title, author: 'Ada', publishedAt: document.created_at, siteName: 'Granola',
      description: 'Summary', coverImage: 'https://notes.granola.ai/cover.jpg', imageUrls: [],
      excerpt: '試用 "Demo" 🚀 \\ bold italic a`b read skip',
    });
    expect(result.content).toBe([
      '## Goals', '試用 "Demo" 🚀 \\  **bold** *italic* \n``a`b`` [read](https://example.org/a?b=1&c=2) skip',
      '### Steps', '- Prepare\n  Keep this line\n  3. Start\n     - Nested\n  4. Finish\n- Review',
      '#### Quote', '> Line one\n>\n> Line two', '````ts\n  const s = "```";\n````', '---',
      '# 研究 & 設計', '###### Afterword', '**Last** *few* ~~words~~',
    ].join('\n\n'));
    expect(result.truncated).toBeUndefined();
  });

  it('skips React 19 stream and symbol tags between model rows', () => {
    const stream = row('0', { documentPanel: '$1' }) + '3:r\n4:x\n5:S"react.fragment"\n6:c\n' +
      row('1', { panel: { content: [paragraph('Streamed note')] } });
    expect(extractArticleFromHtml(scripts(stream), page).content).toBe('Streamed note');
  });

  it('finds note props inside a deeply nested App Router element tree', () => {
    let tree: unknown = { documentPanel: { panel: { content: [paragraph('Deep note')] } } };
    for (let i = 0; i < 32; i++) tree = ['$', 'div', null, { children: tree }];
    expect(extractArticleFromHtml(scripts(row('0', tree)), page).content).toBe('Deep note');
  });

  it('resolves promised props and Flight dates', () => {
    const stream = row('1', { documentPanel: '$@B', documentMetadata: '$@c' }) +
      row('b', { panel: '$2', document: { created_at: '$D' + document.created_at } }) +
      row('2', { content: [paragraph('Resolved')] }) + row('c', { title: 'Promised title', author: 'Ada' });
    expect(extractArticleFromHtml(shell + scripts(stream), page)).toMatchObject({
      title: 'Promised title', author: 'Ada', publishedAt: document.created_at, content: 'Resolved',
    });
  });

  it('takes the first populated panel and metadata after empty placeholders', () => {
    const stream = row('0', { documentPanel: {}, documentMetadata: {} }) +
      note({ content: [paragraph('Real note')] }, {}, { title: 'Real title' }) +
      row('1', { documentPanel: { panel: { content: [paragraph('Other')] } }, documentMetadata: { title: 'Other' } });
    expect(extractArticleFromHtml(scripts(stream), page)).toMatchObject({ title: 'Real title', content: 'Real note' });
  });

  it('treats a JSON __proto__ key as ordinary data', () => {
    const stream = row('0', { ['__proto__']: { unauthorized: true }, documentPanel: '$1' }) +
      row('1', { panel: { content: [paragraph('Public note')] } });
    expect(extractArticleFromHtml(scripts(stream), page).content).toBe('Public note');
  });

  it('keeps T rows literal, including zero bytes, a lone surrogate and Flight-like text', () => {
    const stream = textRow('1', '') + textRow('2', '\ud800') + textRow('3', '$10') + textRow('4', '$$10') +
      textRow('5', '$@10') + textRow('6', '$D2026-01-01') + row('10', 'Unrelated') +
      note({ content: [paragraph('A', '$1', 'B', '$2', ' ', '$3', ' ', '$4', ' ', '$5', ' ', '$6')] });
    expect(extractArticleFromHtml(scripts(stream), page).content).toBe('AB\ud800 $10 $$10 $@10 $D2026-01-01');
  });

  it('indents ordered list continuations by marker width and numbers only rendered items', () => {
    const child = { type: 'bulletList', content: [item(paragraph('Child'))] };
    const content = [
      { type: 'orderedList', attrs: { start: 3 }, content: [item(paragraph('Start'), child, paragraph('Continue'))] },
      { type: 'orderedList', attrs: { start: 9 }, content: [
        item(paragraph('Ninth')), item(), item(paragraph('Tenth'), child),
      ] },
    ];
    expect(extractArticleFromHtml(scripts(note({ content })), page).content)
      .toBe('3. Start\n   - Child\n   Continue\n\n9. Ninth\n10. Tenth\n    - Child');
  });

  it('keeps a heading with hard breaks on one line', () => {
    const content = [{ type: 'heading', attrs: { level: 2 }, content: [
      marked('This '), { type: 'hardBreak' }, { type: 'hardBreak' }, marked(' week'),
    ] }, paragraph('Details')];
    expect(extractArticleFromHtml(scripts(note({ content })), page).content).toBe('## This week\n\nDetails');
  });

  it('escapes link destinations and labels and preserves inline code inside links', () => {
    const href = 'https://example.org/Foo_(bar)';
    const code = link('fn[0]', href);
    const content = [paragraph(link('Read [more]', href), ' ', { ...code, marks: [...code.marks, { type: 'code' }] })];
    expect(extractArticleFromHtml(scripts(note({ content })), page).content)
      .toBe('[Read \\[more\\]](https://example.org/Foo_%28bar%29) [`fn[0]`](https://example.org/Foo_%28bar%29)');
  });

  it('keeps an unrelated first H1, code delimiters, safe links and checkboxes in a stringified doc', () => {
    const content = JSON.stringify({ type: 'doc', content: [
      heading(1, 'Different'), { type: 'taskList', content: [
        { type: 'taskItem', attrs: { checked: true }, content: [paragraph('Reply')] },
        { type: 'taskItem', content: [paragraph('Book')] },
      ] },
      paragraph(marked('`value`', 'code'), ' ', link('mail', 'mailto:hello@example.org'), ' ',
        link('example', 'http://example.org/path'), ' ', link('bad', 'data:text/html,foo')),
      { type: 'orderedList', attrs: { start: -1 }, content: [item(paragraph('Default'))] },
      { type: 'codeBlock', attrs: { language: '``bad' }, content: [marked('raw  text', 'italic')] },
    ] });
    expect(extractArticleFromHtml(scripts(note({ content })), page)).toMatchObject({
      content: [
        '# Different', '- [x] Reply\n- [ ] Book',
        '`` `value` `` [mail](mailto:hello@example.org) [example](http://example.org/path) bad',
        '1. Default', '```\nraw  text\n```',
      ].join('\n\n'),
      excerpt: 'Reply',
    });
  });

  it('resolves separate client props, nested references, escaped dollars and metadata fallbacks', () => {
    const rows = row('0', { props: { documentPanel: '$B' } }) + row('1', [{ documentMetadata: '$c' }]) +
      row('b', { panel: '$2', document: { title: '$undefined', people: { creator: '$3' }, updated_at: 'old' } }) +
      row('2', { content: '$4' }) + row('3', { name: 'Creator' }) + row('4', '$5') +
      row('5', { type: 'doc', content: ['$6'] }) + row('6', paragraph('$$10', ' today ', '$7')) +
      textRow('7', '你好 🎉') + row('c', { title: 'Metadata', author: 'Backup', created_at: '2026-10-10' });
    expect(extractArticleFromHtml(shell + scripts(rows), page)).toMatchObject({
      title: 'Metadata', author: 'Creator', publishedAt: '2026-10-10', description: 'Page description',
      content: '$10 today 你好 🎉', excerpt: '$10 today 你好 🎉',
    });
    const panel = { content: [paragraph('Yes')] };
    const updated = note(panel, { updated_at: '$D2026-12-21T00:00:00Z' }, { author: 'Backup' });
    expect(extractArticleFromHtml(shell + scripts(updated), page))
      .toMatchObject({ author: 'Backup', publishedAt: '2026-12-21T00:00:00Z', title: 'Page title' });
    expect(extractArticleFromHtml(shell + scripts(note(panel, {})), page))
      .toMatchObject({ title: 'Page title', author: 'HTML author', publishedAt: '2025-01-01' });
  });

  it('keeps literal currency in a stringified document even when the amount looks like a row ID', () => {
    const content = JSON.stringify({ type: 'doc', content: [paragraph('Budget: ', marked('$10', 'bold'))] });
    const html = scripts(row('10', 'Unrelated data') + note({ content }));
    expect(extractArticleFromHtml(html, page)).toMatchObject({ content: 'Budget: **$10**', excerpt: 'Budget: $10' });
  });

  it('collects public images only, excluding duplicates and the cover before applying limits', () => {
    const content = [
      paragraph('Pictures', image('/cover.jpg#x')), image('http://127.0.0.1/local'), image('data:image/png,abc'),
      image('http://[bad'), image('javascript:evil'), image('/icon.SVG?v=1#icon'), image('a.png#first'), image('./a.png#second'),
      ...Array.from({ length: 9 }, (_, i) => image('/' + i + '.jpg')),
    ];
    const html = shell + scripts(note({ content }));
    expect(extractArticleFromHtml(html, page).imageUrls).toHaveLength(MAX_ARTICLE_IMAGES);
    expect(extractArticleFromHtml(html, page, { maxImages: 2 }).imageUrls).toEqual([
      'https://notes.granola.ai/d/a.png', 'https://notes.granola.ai/0.jpg',
    ]);
    expect(extractArticleFromHtml(html, page, { maxImages: 0 }).imageUrls).toEqual([]);
  });
});

describe('Granola original_content', () => {
  it.each(['', '\n'])('counts UTF-8 bytes and resumes at the next row with separator %j', separator => {
    const fragment = '<h1>研究 &amp; 設計</h1>\n<p>週會 café 🚀</p>\n<p>下一步<br>散步</p><img src="./day.jpg">';
    const stream = textRow('71', fragment) + separator + note({ original_content: '$71' }, document, { description: 'Notes' });
    const split = stream.indexOf('週會') + 1;
    const article = extractArticleFromHtml(shell + scripts(stream.slice(0, split), stream.slice(split)), page);
    expect(article).toMatchObject({
      title: document.title, author: 'Ada', publishedAt: document.created_at, siteName: 'Granola',
      description: 'Notes', coverImage: 'https://notes.granola.ai/cover.jpg',
      content: '週會 café 🚀\n\n下一步\n散步', excerpt: '週會 café 🚀', imageUrls: ['https://notes.granola.ai/d/day.jpg'],
    });
    expect(article.truncated).toBeUndefined();
  });

  it('accepts short fragments directly or via JSON references without relaxing ordinary article checks', () => {
    const fragment = '<h1>A &amp; B &lt;Draft&gt;</h1><p>OK!</p>';
    const info = { title: 'A & B <Draft>' };
    for (const original_content of [fragment, '$71']) {
      const stream = note({ content: { type: 'doc', content: [paragraph(' ')] }, original_content }, info) + row('71', fragment);
      expect(extractArticleFromHtml(shell + scripts(stream), page)).toMatchObject({
        title: info.title, siteName: 'Granola', excerpt: 'OK!', content: 'OK!',
      });
    }
    expect(extractArticleFromHtml(fragment, page).content).toBeUndefined();
    expect(extractArticleFromHtml(scripts(note({ original_content: '<a href="https://example.org/">Agenda</a>' })), page))
      .toMatchObject({ content: 'Agenda', excerpt: 'Agenda' });
  });

  it('uses the complete HTML document without re-entering Flight, and honors the content cap', () => {
    const embedded = scripts(note({ content: [paragraph('Nested document')] }));
    const original_content = '<!DOCTYPE html><html><head><title>Other</title>' + embedded + '</head>' +
      '<body><div>Outside</div><article><h1>研究 &amp; 設計</h1><p>Full note here.</p></article></body></html>';
    const html = scripts(note({ content: '$undefined', original_content }));
    expect(extractArticleFromHtml(html, page, { maxChars: 9 }))
      .toMatchObject({ title: document.title, content: 'Full note', truncated: true });
  });
});

describe('Granola activation and fallback', () => {
  const valid = note({ content: [paragraph('Only the note')] });
  const fallback = shell + '<article><p>First real paragraph.</p><p>Another fallback paragraph.</p></article>';
  const expected = extractArticleFromHtml(fallback, page);

  it('allows the exact HTTP(S) host in the original or final URL', () => {
    const html = shell + scripts(valid);
    for (const url of [share, page, 'http://NOTES.GRANOLA.AI...:8080/t/demo']) {
      expect(isGranolaNoteUrl(url)).toBe(true);
      expect(extractArticleFromHtml(html, url, { sourceUrl: 'https://example.org' }).content).toBe('Only the note');
      expect(extractArticleFromHtml(html, 'https://example.org', { sourceUrl: url }).content).toBe('Only the note');
    }
  });

  it.each([
    'https://example.org/d/123', 'https://granola.ai/d/123', 'https://notes.granola.ai.evil.com/d/123',
    'https://evil-notes.granola.ai/', 'https://www.notes.granola.ai/', 'https://notes.granola.ai@evil.test/',
    'ftp://notes.granola.ai/d/123', '//notes.granola.ai/d/123', 'invalid', 'https://x.com/a/status/1',
    'https://github.com/a/b', 'https://pinterest.com/pin/123',
  ])('does not activate on %s', url => {
    expect(isGranolaNoteUrl(url)).toBe(false);
    expect(extractArticleFromHtml(fallback + scripts(valid), url, { sourceUrl: url }))
      .toEqual(extractArticleFromHtml(fallback, url));
  });

  it('ignores data scripts, comments, quoted calls and non-string or non-type-1 pushes', () => {
    const decoy = push(valid);
    const html = fallback + [
      '<script type="application/ld+json">' + decoy + '</script>',
      '<script type=application/json>' + decoy + '</script>',
      '<script src="/bundle.js">' + decoy + '</script><script src="">' + decoy + '</script>',
      '<template><script>' + decoy + '</script></template><noscript><script>' + decoy + '</script></noscript>',
      '<!-- <script>' + decoy + '</script> -->',
      '<script>const example = \'' + decoy + '\'; /* ' + decoy + ' */ // ' + decoy + '\n</script>',
      '<script>self.__next_f.push([1,{}]);' + decoy.replace('[1,', '[3,') + '</script>',
    ].join('');
    expect(extractArticleFromHtml(html, page)).toEqual(expected);
    expect(extractArticleFromHtml('<div hidden>' + scripts(valid) + '</div>', page).content).toBe('Only the note');
  });

  it('decodes an escaped script end tag in a Flight string', () => {
    const call = push(note({ content: [paragraph('Before </script> after')] })).replace(/>/g, '\\u003e');
    expect(extractArticleFromHtml('<script>' + call + '</script>', page).content).toBe('Before </script> after');
  });

  it('ignores scripts inside template and noscript beyond the HTML depth limit', () => {
    const html = '<div>'.repeat(100) + '<template>' + scripts(valid) + '</template>' +
      '<noscript>' + scripts(valid) + '</noscript>' + '</div>'.repeat(100);
    expect(extractArticleFromHtml(fallback + html, page)).toEqual(expected);
  });

  it('collects only active Flight scripts after a DOM-heavy SSR response', () => {
    const heavy = fallback + '<div>' + '<span></span>'.repeat(40_001) + '</div>';
    const decoy = scripts(row('0', { documentMetadata: {}, unauthorized: true }));
    const tail = [
      '<!--' + decoy + '-->', '<textarea>' + decoy + '</textarea>', '<div title=\'' + decoy + '\'></div>',
      '<template>' + decoy + '</template><noscript>' + decoy + '</noscript>',
      '<script src="/bundle.js">' + push('0:{\n') + '</script>',
      '<script type="application/json">' + push('0:{\n') + '</script>',
      '<meta property="og:site_name" content="Too late"><p>Outside the article budget.</p>',
    ].join('');
    expect(extractArticleFromHtml(heavy + tail, page)).toEqual({ ...expected, truncated: true });
    const result = extractArticleFromHtml(heavy + tail + scripts(valid), page);
    expect(result).toMatchObject({ siteName: 'Granola', content: 'Only the note' });
    expect(result.truncated).toBeUndefined();
  });

  it('remembers template and noscript ancestors across the HTML node limit', () => {
    const decoy = scripts('0:{\n');
    const html = '<template>' + '<div>'.repeat(100) + '<noscript>' + '<br>'.repeat(40_001) +
      decoy + '</noscript>' + decoy + '</div>'.repeat(100) + '</template>' + scripts(valid);
    expect(extractArticleFromHtml(html, page).content).toBe('Only the note');
  });

  const documentPanel = { panel: { content: [paragraph('Never capture')], original_content: '<p>Private</p>' } };
  it.each([
    ['unauthorized container', row('0', { documentPanel, unauthorized: true })],
    ['unauthorized panel', row('0', { documentPanel: { ...documentPanel, unauthorized: true } })],
    ['nested authorization', row('0', { documentPanel: { ...documentPanel, documentMetadata: { unauthorized: true } } })],
    ['unauthorized metadata', row('0', { documentPanel }) + row('1', { documentMetadata: '$2' }) + row('2', { unauthorized: true })],
    ['unauthorized metadata wrapper', row('0', { documentPanel }) + row('1', { documentMetadata: {}, unauthorized: true })],
    ['unauthorized document', row('0', { documentPanel: { ...documentPanel, document: '$@1' } }) + row('1', { unauthorized: true })],
    ['referenced denial', row('0', { documentPanel, unauthorized: '$1' }) + row('1', true)],
    ['missing panel', row('0', { documentMetadata: document })],
    ['null panel', row('0', { documentPanel: null })],
    ['empty panel', note({ content: [], original_content: '  ' })],
    ['empty body', note({ content: 'not JSON', original_content: '<p></p>' })],
    ['cut-off JSON', valid.slice(0, -5)],
    ['corrupt trailing JSON', valid + '3:{"partial":\n'],
    ['invalid T length', '71:Txyz,hello\n' + valid],
    ['truncated T row', note({ original_content: '$71' }) + '71:Tffff,<p>short</p>'],
    ['midpoint of an emoji', '71:T2,🚀\n' + valid],
    ['cycle', note({ content: '$10', original_content: '$11' }) + row('10', '$11') + row('11', '$10')],
  ])('returns exactly the ordinary HTML article for %s', (_reason, stream) => {
    expect(extractArticleFromHtml(fallback + scripts(stream), page)).toEqual(expected);
  });

  it('falls back to metadata for a broken string literal or an oversized page', () => {
    const result = extractArticleFromHtml(shell, page);
    expect(extractArticleFromHtml(shell + '<script>self.__next_f.push([1,"bad\\x"])</script>', page)).toEqual(result);
    const huge = shell + scripts(valid, 'x'.repeat(4 * 1024 * 1024));
    expect(extractArticleFromHtml(huge, page)).toEqual(result);
  });
});

describe('Granola extraction limits', () => {
  it('keeps an exact-length block and reports truncation only when more content follows', () => {
    const exact = paragraph('First');
    const options = { maxChars: 5 };
    const result = extractArticleFromHtml(scripts(note({ content: [exact] })), page, options);
    expect(result.content).toBe('First');
    expect(result.truncated).toBeUndefined();
    expect(extractArticleFromHtml(scripts(note({ content: [exact, paragraph('Next')] })), page, options))
      .toMatchObject({ content: 'First', truncated: true });
  });

  it('caps large notes at the global limit and custom limits without splitting a surrogate pair', () => {
    const value = '123🚀' + 'x'.repeat(MAX_EXTRACTED_CHARS + 100);
    const html = scripts(note({ content: [paragraph(value)] }));
    expect(extractArticleFromHtml(html, page, { maxChars: 999_999 })).toMatchObject({
      content: value.slice(0, MAX_EXTRACTED_CHARS), truncated: true,
    });
    expect(extractArticleFromHtml(html, page, { maxChars: 4 })).toMatchObject({ content: '123', truncated: true });
    expect(extractArticleFromHtml(html, page, { maxChars: 0 }).content).toBeUndefined();
  });

  it('keeps the readable prefix when the depth or node budget is exceeded', () => {
    let nested: unknown = paragraph('Too deep');
    for (let i = 0; i < 100; i++) nested = { type: 'wrapper', content: [nested] };
    for (const excessive of [nested, { type: 'wrapper', content: Array(50_001).fill({ type: 'paragraph' }) }]) {
      const html = scripts(note({ content: [paragraph('Keep'), excessive, paragraph('Past the limit')] }));
      expect(extractArticleFromHtml(html, page)).toMatchObject({ content: 'Keep', truncated: true });
    }
  });

  it('bounds repeated references to long multiline text inside nested quotes', () => {
    const nested = { type: 'blockquote', content: [{ type: 'blockquote', content: Array(500).fill('$1') }] };
    const stream = note({ content: [nested] }) + row('1', paragraph('$2')) + textRow('2', 'line\n'.repeat(30_000));
    const result = extractArticleFromHtml(scripts(stream), page, { maxChars: 100 });
    expect(result.content).toBe(Array(11).fill('> > line').join('\n'));
    expect(result.truncated).toBe(true);
  });

  it('ignores very deep props and abandons an oversized JSON tree', () => {
    const container = { documentPanel: { panel: { content: [paragraph('Unreachable')] } } };
    const deep = '0:' + '['.repeat(257) + JSON.stringify(container) + ']'.repeat(257) + '\n';
    const wide = row('0', Array(100_001).fill(null)) + row('1', container);
    for (const stream of [deep, wide]) {
      expect(extractArticleFromHtml(shell + scripts(stream), page)).toEqual(extractArticleFromHtml(shell, page));
    }
  });

  it('bounds recursive ProseMirror references', () => {
    const loop = note({ content: [paragraph('Before'), '$1'] }) + row('1', { type: 'wrap', content: ['$1', '$1'] });
    expect(extractArticleFromHtml(scripts(loop), page)).toMatchObject({ content: 'Before', truncated: true });
  });

  it('allows 48 Flight references and rejects a 49th even for promised chunks', () => {
    const chain = Array.from({ length: 48 }, (_, i) => row(i.toString(16), '$@' + (i + 1).toString(16))).join('') +
      row('30', [paragraph('At the limit')]);
    const html = (id: string) => shell + scripts(row('ff', { documentPanel: { panel: { content: id } } }) + chain);
    expect(extractArticleFromHtml(html('$1'), page).content).toBe('At the limit');
    expect(extractArticleFromHtml(html('$0'), page)).toEqual(extractArticleFromHtml(shell, page));
  });
});

describe('Granola URL capture', () => {
  const html = scripts(note({ content: [heading(2, 'Plan'), paragraph('Ship this week.'), image('/photo.png')] }));
  const png = Uint8Array.from(atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  ), c => c.charCodeAt(0));
  const asset = '/content/assets/' + 'a'.repeat(32) + '.png';
  const photo = 'https://notes.granola.ai/photo.png';
  const expected = {
    url: share, sourceKind: 'other', title: document.title, description: 'Ship this week.',
    articleData: {
      content: '## Plan\n\nShip this week.', excerpt: 'Ship this week.', author: 'Ada', siteName: 'Granola',
      publishedAt: document.created_at, mediaAssets: [asset],
    },
  };

  it.each(['server', 'vault'] as const)('captures the same complete InboxItem on %s', async host => {
    const requests: string[] = [];
    const saved: string[] = [];
    const result = await captureUrl(share, 'clip', host, {
      async request(target, image) {
        requests.push(target.href);
        if (host === 'server' && target.href === share) {
          return { status: 302, headers: new Headers({ location: '/d/xyz' }), bytes: new Uint8Array(), text: '' };
        }
        return {
          status: 200, headers: new Headers({ 'Content-Type': image ? 'image/png' : 'text/html' }),
          bytes: image ? png : new TextEncoder().encode(html), text: image ? '' : html,
        };
      },
      async saveImage(_bytes, ext) {
        saved.push(ext);
        return asset;
      },
    });
    expect(result).toMatchObject(expected);
    expect(isInboxItem(result)).toBe(true);
    expect(requests).toEqual(host === 'server' ? [share, page, photo] : [share, photo]);
    expect(saved).toEqual(['png']);
  });

  it('keeps the original host for activation and uses the final URL to resolve images', async () => {
    const requests: string[] = [];
    const result = await captureUrl(share, 'clip', 'server', {
      async request(target, image) {
        requests.push(target.href);
        return {
          status: 200, headers: new Headers(), url: 'https://cdn.example.org/shared/xyz',
          bytes: image ? png : new TextEncoder().encode(html), text: image ? '' : html,
        };
      },
      async saveImage() { return asset; },
    });
    expect(result).toMatchObject(expected);
    expect(requests).toEqual([share, 'https://cdn.example.org/photo.png']);
  });

  it('works through the Obsidian adapter when requestUrl follows the redirect without exposing response.url', async () => {
    const requests: string[] = [];
    const result = await captureUrlInObsidian(share, {
      async requestUrl({ url }) {
        requests.push(url);
        const image = url === photo;
        return {
          status: 200, headers: { 'Content-Type': image ? 'image/png' : 'text/html' }, text: image ? '' : html,
          arrayBuffer: image ? png.buffer : new TextEncoder().encode(html).buffer,
        };
      },
      async saveBinaryAsset() { return asset; },
    });
    expect(requests).toEqual([share, photo]);
    expect(result).toMatchObject(expected);
  });
});
