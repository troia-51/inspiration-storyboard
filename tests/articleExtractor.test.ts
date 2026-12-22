import { describe, expect, it } from 'vitest';
import {
  extractArticleFromHtml, MAX_ARTICLE_IMAGES, MAX_EXTRACTED_CHARS, parseReadableBlocks, truncateBody,
} from '../src/core/articleExtractor';

const page = 'https://example.org/posts/42/';
const paragraphs = '<p>One paragraph with a concrete idea.</p><p>Another paragraph about testing it.</p>';

describe('inert article extraction', () => {
  it('keeps all 120 paragraphs of an HTML4 essay with omitted end tags', () => {
    const essay = Array.from({ length: 120 }, (_, i) => 'The idea in paragraph ' + (i + 1) + '.');
    const html = '<table><tr><td><font>' + essay.map(line => '<p>' + line).join('') + '</font></td></tr></table>';
    const article = extractArticleFromHtml(html, page);
    expect(article.content).toBe(essay.join('\n\n'));
    expect(article.truncated).toBeUndefined();
  });

  it('separates list items with omitted end tags', () => {
    const article = extractArticleFromHtml('<ul><li>First<li>Second<li>Third</ul>', page);
    expect(article.content).toBe('- First\n- Second\n- Third');
  });

  it('closes optional tags within the current list, row, row group or definition list', () => {
    const html = [
      '<article><p hidden>Hidden heading<h2>Examples</h2>',
      '<ol><li>Outer<ul><li>First<li>Second</ul><li>Next</ol>',
      '<table><tbody><tr><th hidden>Hidden header<td>First cell<th>Second header',
      '<tr hidden><td>Hidden row<tr><th hidden>Hidden cell<tr><td>Last cell</tbody></table>',
      '<dl><dt hidden>Hidden term<dd>First definition<dt>Next term<dd>Next definition</dl></article>',
    ].join('');
    expect(extractArticleFromHtml(html, page).content).toBe([
      '## Examples', '1. Outer First Second\n1. Next', 'First cell', 'Second header',
      'Last cell', 'First definition', 'Next term', 'Next definition',
    ].join('\n\n'));
  });

  it('resumes extraction after an over-depth subtree without leaking its text or metadata', () => {
    const prefix = '<div>'.repeat(125) +
      '<meta property="og:title" content="Hidden"><br><img src="/noise"><span/>' +
      '<script>const html = "<div>";</script>' + '<p>Buried text'.repeat(120) + '</div>'.repeat(125);
    const article = extractArticleFromHtml(prefix + '<article><h1>Essay</h1>' + paragraphs + '</article>', page);
    expect(article.title).toBe('Essay');
    expect(article.content).toBe('One paragraph with a concrete idea.\n\nAnother paragraph about testing it.');
    expect(article.truncated).toBeUndefined();
  });

  it('recovers when a skipped table cell and its row both omit their end tags at the depth limit', () => {
    const prefix = '<div>'.repeat(93) + '<table><tr><th>Title<tr><td>Label</table>' + '</div>'.repeat(93);
    expect(extractArticleFromHtml(prefix + '<main>' + paragraphs + '</main>', page).content)
      .toBe('One paragraph with a concrete idea.\n\nAnother paragraph about testing it.');
  });

  it('closes a div inside a skipped cell without closing an outer div or exposing metadata', () => {
    const html = '<div>'.repeat(93) +
      '<table><tr><td><div>Deep wrapper</div>Leaked text<meta property="og:title" content="LEAKED"></td></tr></table>' +
      '</div>'.repeat(93) + '<article><h1>Real Title</h1>' + paragraphs + '</article>';
    const article = extractArticleFromHtml(html, page);
    expect(article.title).toBe('Real Title');
    expect(article.content).toBe('One paragraph with a concrete idea.\n\nAnother paragraph about testing it.');
    expect(article.truncated).toBeUndefined();
  });

  it('resumes after a cell closes with an unclosed font beyond the depth limit', () => {
    const html = '<div>'.repeat(94) + '<td><font>unclosed font</td>' +
      '</div>'.repeat(94) + '<article><h1>Real</h1>' + paragraphs + '</article>';
    const article = extractArticleFromHtml(html, page);
    expect(article.title).toBe('Real');
    expect(article.content).toBe('One paragraph with a concrete idea.\n\nAnother paragraph about testing it.');
    expect(article.truncated).toBeUndefined();
  });

  it('still enforces the node budget when processing a skipped subtree', () => {
    const html = '<article>' + paragraphs + '<div>'.repeat(110) + '<br>'.repeat(40_000) +
      '</div>'.repeat(110) + '<p>Beyond the node limit.</p></article>';
    expect(extractArticleFromHtml(html, page)).toMatchObject({
      content: 'One paragraph with a concrete idea.\n\nAnother paragraph about testing it.', truncated: true,
    });
  });

  it('serializes h5 and h6 as level four headings between paragraphs', () => {
    const html = '<article><h5>Details</h5><p>More information.<h6>Example</h6><p>Try this at home.</article>';
    expect(extractArticleFromHtml(html, page).content).toBe(
      '#### Details\n\nMore information.\n\n#### Example\n\nTry this at home.',
    );
  });

  it('finds the essay cell in a legacy table and separates runs of breaks inside font tags', () => {
    const article = extractArticleFromHtml([
      '<html><title>Maker &amp; Manager</title><table><tr>',
      '<td><a href="/">Essays Home Contact Index</a></td>',
      '<td><font face="verdana">December 2009<br><br>',
      'There are two types of schedule. One is for managers, the other for makers.',
      '<BR/> \n <br />  A meeting changes the entire afternoon for a programmer.',
      '<br><br><br>One last thought: try it for yourself.</font></td>',
      '<td><a>Subscribe</a></td></tr></table></html>',
    ].join(''), 'https://paulgraham.com/example.html');
    expect(article.title).toBe('Maker & Manager');
    expect(article.content).toBe([
      'December 2009', 'There are two types of schedule. One is for managers, the other for makers.',
      'A meeting changes the entire afternoon for a programmer.', 'One last thought: try it for yourself.',
    ].join('\n\n'));
  });

  it('selects a technical article, extracts JSON-LD, preserves code and excludes adjacent and nested noise', () => {
    const html = [
      '<head><title>Fallback</title><meta property="og:title" content="Tools &amp; code">',
      '<meta content="An introduction" name="description"><meta property="og:image" content="/cover.jpg">',
      '<script type="application/ld+json">{bad json</script>',
      '<script type="application/ld+json">{"@graph":[{"@type":"WebSite"},{"@type":["BlogPosting","Article"],',
      '"author":[{"name":"Ada"}],"publisher":{"name":"Daily News"},"datePublished":"2026-12-01"}]}</script></head>',
      '<nav>Links</nav><main><div class="sidebar">Side column</div><article>',
      '<h1>Tools &amp; code</h1><p>Start with <code>1 &lt; 2</code> and a short test.</p>',
      '<h2>Examples</h2><blockquote><p>First line.</p><p>Second line.</p></blockquote>',
      '<pre><code class="language-ts">  const fence = "```";\n    if (a &lt; b) go();\n</code></pre>',
      '<h3>Steps</h3><ul><li>Try it</li><li>Check it</li></ul><h4>Result</h4><ol><li>Done</li></ol>',
      '<img src="/cover.jpg#again"><img src="img/a.png"><img data-src="./img/a.png#fragment">',
      '<img src="data:placeholder" data-original="/b.jpg"><img srcset="javascript:bad 1x, /c.webp 2x">',
      '<img src="track.gif" width="1"><img src="icon.png" height="48px"><img src="photo.SVG?x">',
      '<img src="blob:abc"><img src="javascript:bad"><img src="data:image/gif;base64,abcd">',
      '<div id="post-comments"><p>Reply below</p></div><aside>Adverts</aside><footer>Copyright</footer>',
      '</article><img src="/not-part-of-article.jpg"></main>',
    ].join('');
    const result = extractArticleFromHtml(html, page);
    expect(result).toMatchObject({
      title: 'Tools & code', author: 'Ada', siteName: 'Daily News', publishedAt: '2026-12-01',
      description: 'An introduction', coverImage: 'https://example.org/cover.jpg',
      imageUrls: [page + 'img/a.png', 'https://example.org/b.jpg', 'https://example.org/c.webp'],
    });
    expect(result.content).toBe([
      'Start with `1 < 2` and a short test.', '## Examples', '> First line.\n> Second line.',
      '````ts\n  const fence = "```";\n    if (a < b) go();\n````',
      '### Steps', '- Try it\n- Check it', '#### Result', '1. Done',
    ].join('\n\n'));
  });

  it('reads visible metadata only, including mixed attribute syntax, numeric entities and a time fallback', () => {
    const hidden = ['noscript', 'template', 'svg', 'iframe', 'style', 'script', 'form', 'button', 'dialog']
      .map(tag => '<' + tag + '><meta property="og:title" content="no"><p>hidden</p></' + tag + '>').join('');
    const result = extractArticleFromHtml(hidden + [
      '<!-- <meta property=og:title content=comment> --><div hidden><div>noise</div></div>',
      '<meta name=twitter:title content="8 > 3 &mdash; &#x1f680; &#38; &#55296; &#x110000;">',
      '<meta property=article:author content="Jane"><meta property=og:site_name content="Journal">',
      '<time datetime="2025-05-05"></time><div role="main">',
      '<p aria-hidden="TRUE">hidden</p><div class="related-posts">more</div>', paragraphs, '</div>',
    ].join(''), page);
    expect(result).toMatchObject({
      title: '8 > 3 — 🚀 & &#55296; &#x110000;', author: 'Jane', siteName: 'Journal', publishedAt: '2025-05-05',
      content: 'One paragraph with a concrete idea.\n\nAnother paragraph about testing it.',
    });
  });

  it('uses relative lazy images, honors both caps and skips invalid srcset candidates', () => {
    const images = Array.from({ length: 9 }, (_, i) => '<img data-src="../' + i + '.jpg">').join('');
    const html = '<section>' + paragraphs + '<img srcset="data:image/gif;base64,aaa 1x, /first.png 2x">' + images + '</section>';
    expect(extractArticleFromHtml(html, page).imageUrls).toHaveLength(MAX_ARTICLE_IMAGES);
    expect(extractArticleFromHtml(html, page, { maxImages: 2 }).imageUrls).toEqual([
      'https://example.org/first.png', 'https://example.org/posts/0.jpg',
    ]);
    expect(extractArticleFromHtml(html, page, { maxImages: 0 }).imageUrls).toEqual([]);
  });

  it('keeps prose in sidebar layouts, including inline markup inside quotes and lists', () => {
    const html = '<body class="has-sidebar"><h1>Journal</h1><article class="post no-comments">' +
      '<h1>Story</h1><blockquote>It <em>works</em> with <code>npm</code>.<br>More</blockquote>' +
      '<ul><li>Use <code>npm</code></li></ul><img srcset="data:image/png;base64,ABC, /valid.png 2x"></article></body>';
    expect(extractArticleFromHtml(html, page)).toMatchObject({
      title: 'Story', content: '> It works with `npm`.\n> More\n\n- Use `npm`',
      imageUrls: ['https://example.org/valid.png'],
    });
  });

  it('keeps highlighted code comments while removing the actual comments section', () => {
    const code = '<pre class="lang-ts"><code><span class="token comment">// keep this</span>\n  return 1;</code></pre>';
    const html = '<article>' + paragraphs + code + '<div id="comments">Comments</div></article>';
    const result = extractArticleFromHtml(html, page);
    expect(result.content).toContain('```ts\n// keep this\n  return 1;\n```');
    expect(result.content).not.toContain('Comments');
  });

  it('does not use image slots for private URLs or skip safe lazy sources after a blocked src', () => {
    const blocked = Array.from({ length: 10 }, (_, i) => '<img src="http://127.0.0.1/' + i + '">');
    const html = '<article>' + paragraphs + blocked.join('') +
      '<img src="http://169.254.169.254/latest" data-src="/valid.png"></article>';
    expect(extractArticleFromHtml(html, page).imageUrls).toEqual(['https://example.org/valid.png']);
  });

  it('prefers direct body prose over tiny wrappers, rejects link-only menus and checks length before applying a small cap', () => {
    const body = '<body>' + paragraphs + '<div>tiny</div></body>';
    expect(extractArticleFromHtml(body, page).content).toContain('Another paragraph about testing it.');
    const menu = '<div>' + '<a href="/">Link to another page</a>'.repeat(50) + '</div>';
    expect(extractArticleFromHtml(menu, page).content).toBeUndefined();
    expect(extractArticleFromHtml('<article>' + paragraphs + '</article>', page, { maxChars: 13 }))
      .toMatchObject({ content: 'One paragraph', truncated: true });
  });

  it('falls back to metadata for a client-rendered shell without executing its scripts', () => {
    const html = '<meta property="og:title" content="App"><script>document.write("' + paragraphs + '")</script>' +
      '<div id="root"></div><noscript>Please turn on JavaScript</noscript>';
    const result = extractArticleFromHtml(html, page);
    expect(result.title).toBe('App');
    expect(result.content).toBeUndefined();
    expect(result.imageUrls).toEqual([]);
    expect(extractArticleFromHtml('<main><h1>Loading</h1><p>Please wait</p></main>', page).content).toBeUndefined();
  });

  it('bounds deep or malformed trees and keeps any readable prefix', () => {
    const malformed = '<article>' + paragraphs + '<div>'.repeat(10_000) + 'buried';
    expect(extractArticleFromHtml(malformed, page)).toMatchObject({
      content: 'One paragraph with a concrete idea.\n\nAnother paragraph about testing it.', truncated: true,
    });
    expect(extractArticleFromHtml('<title>Metadata</title><img alt="unfinished', page).title).toBe('Metadata');
  });

  it('cuts long articles at the last complete paragraph and does not split surrogate pairs', () => {
    expect(MAX_EXTRACTED_CHARS).toBe(120_000);
    const paragraph = 'a'.repeat(119_970);
    const result = extractArticleFromHtml('<article><p>' + paragraph + '</p>' + paragraphs + '</article>', page);
    expect(result.content).toBe(paragraph);
    expect(result.truncated).toBe(true);
    expect(truncateBody('123🚀456', 4)).toEqual({ text: '123', truncated: true });
    expect(truncateBody('first line\nlast line', 12)).toEqual({ text: 'first line', truncated: true });
    expect(truncateBody(' \ntext\n', 7)).toEqual({ text: ' \ntext\n', truncated: false });
  });
});

describe('reader blocks', () => {
  it('clamps Markdown levels five and six while leaving seven hashes as prose', () => {
    expect(parseReadableBlocks('##### Details\n###### Example ######\n####### Plain text')).toEqual([
      { kind: 'heading', level: 4, text: 'Details' },
      { kind: 'heading', level: 4, text: 'Example' },
      { kind: 'paragraph', text: '####### Plain text' },
    ]);
  });

  it('groups prose, ATX headings, quotes and both list styles while respecting fence character and length', () => {
    const markdown = [
      '# Heading', 'Paragraph one.', '', 'Paragraph two.', '> a', '> b', '>', '> c',
      '- A', '* B', '1. C', '2) D', '````ts title', '  line', '```', '~~~', '`````',
      '#### End ####', '~~~~', '```', '~~~~', 'Tail.',
    ].join('\r\n');
    expect(parseReadableBlocks(markdown)).toEqual([
      { kind: 'heading', level: 1, text: 'Heading' },
      { kind: 'paragraph', text: 'Paragraph one.' }, { kind: 'paragraph', text: 'Paragraph two.' },
      { kind: 'quote', text: 'a\nb\n\nc' }, { kind: 'list', ordered: false, items: ['A', 'B'] },
      { kind: 'list', ordered: true, items: ['C', 'D'] },
      { kind: 'code', language: 'ts', code: '  line\n```\n~~~' },
      { kind: 'heading', level: 4, text: 'End' }, { kind: 'code', code: '```' },
      { kind: 'paragraph', text: 'Tail.' },
    ]);
    expect(parseReadableBlocks('```js\n# still code')).toEqual([{ kind: 'code', language: 'js', code: '# still code' }]);
  });
});
