// `inertHtml` (Import from URL): what opens its own connection or replaces the page is removed, the rest stays.
// Real pages in Chromium: `tests/url-import-page.test.ts`.
import { describe, expect, it } from 'vitest';
import { capturePage, htmlTextLength, inertHtml } from './page-capture.js';

describe('inertHtml', () => {
  it.each([
    '<link rel="preconnect" href="https://a.test">',
    '<link href="//a.test" rel=dns-prefetch>',
    '<LINK REL="prefetch" HREF="/b">',
    '<link rel="modulepreload" href="/a.js">',
    '<meta http-equiv="refresh" content="0;url=https://a.test">',
    "<meta content=\"img-src 'self'\" http-equiv='Content-Security-Policy'>",
  ])('removed: %s', (tag) => {
    expect(inertHtml(`<head>${tag}<title>T</title></head>`)).toBe('<head><title>T</title></head>');
  });

  it.each(['<link rel="stylesheet" href="/preconnect.css">', '<link rel="preload" as="style" href="/a.css">', '<link rel="icon" href="/a.png">', '<meta charset="utf-8">', '<meta http-equiv="content-type" content="text/html">'])('kept: %s', (tag) => {
    expect(inertHtml(tag)).toBe(tag);
  });
});

describe('htmlTextLength', () => {
  it('counts what a reader would see, not scripts, styles, comments or the head', () => {
    expect(htmlTextLength('<head><title>Long title here</title></head><body><!-- note --><script>var a = "text";</script><style>p{}</style><p>Hello&nbsp;<b>you</b></p></body>')).toBe('Hellox you'.length);
    expect(htmlTextLength('<div id="root"></div><script src="/a.js"></script>')).toBe(0);
  });
});

describe('pages made to keep the daemon busy', () => {
  it.each(['<link ', '<meta http-equiv=', '<!--', '<svg ', '<svg></svgx>', '<', '<link rel=rel='])('%s, repeated to 3 MB, takes no time', (part) => {
    const html = part.repeat(3_000_000 / part.length);
    const start = performance.now();
    inertHtml(html);
    htmlTextLength(html);
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it('unclosed parts hide nothing that comes after them', () => {
    expect(htmlTextLength('<p>one</p><!-- <p>two</p>')).toBe('one two'.length);
    expect(htmlTextLength('<svg><p>one</p><header>two</header>')).toBe('one two'.length);
    expect(inertHtml('<link rel=icon href=a><p>x</p><link rel=preconnect')).toBe('<link rel=icon href=a><p>x</p><link rel=preconnect');
  });
});

describe('capturePage', () => {
  it('a browser that does not start ends in an error, after trying with and without scripts', async () => {
    let starts = 0;
    const launch = async () => {
      starts++;
      throw new Error('no browser');
    };
    await expect(capturePage(launch, { html: '<p>x</p>', url: 'https://a.test/' }, { width: 800, reader: '', fetch: async () => Promise.reject(new Error('x')), scripts: true })).rejects.toThrow('no browser');
    expect(starts).toBe(2);
  });
});
