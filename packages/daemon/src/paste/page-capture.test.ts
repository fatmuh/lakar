// `inertHtml` (Import from URL): yang membuka koneksi sendiri atau mengganti halaman dibuang, sisanya utuh.
// Halaman sungguhan di Chromium: `tests/url-import-page.test.ts`.
import { describe, expect, it } from 'vitest';
import { inertHtml } from './page-capture.js';

describe('inertHtml', () => {
  it.each([
    '<link rel="preconnect" href="https://a.test">',
    '<link href="//a.test" rel=dns-prefetch>',
    '<LINK REL="prefetch" HREF="/b">',
    '<link rel="modulepreload" href="/a.js">',
    '<meta http-equiv="refresh" content="0;url=https://a.test">',
    "<meta content=\"img-src 'self'\" http-equiv='Content-Security-Policy'>",
  ])('dibuang: %s', (tag) => {
    expect(inertHtml(`<head>${tag}<title>T</title></head>`)).toBe('<head><title>T</title></head>');
  });

  it.each(['<link rel="stylesheet" href="/preconnect.css">', '<link rel="preload" as="style" href="/a.css">', '<link rel="icon" href="/a.png">', '<meta charset="utf-8">', '<meta http-equiv="content-type" content="text/html">'])('tetap: %s', (tag) => {
    expect(inertHtml(tag)).toBe(tag);
  });
});
