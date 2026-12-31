import { describe, expect, it } from 'vitest';
import { buildPrototypeDocument, codePrototypeCsp, CODE_PROTOTYPE_SANDBOX, prototypeAssets } from './code-prototype.js';

const SHA = 'a'.repeat(64);

describe('buildPrototypeDocument', () => {
  it('CSP dan skrip pembungkus mendahului isi agen', () => {
    const out = buildPrototypeDocument('<!doctype html><html><head><title>x</title></head><body></body></html>');
    expect(out.indexOf('Content-Security-Policy')).toBeLessThan(out.indexOf('<script>'));
    expect(out.indexOf('</script>')).toBeLessThan(out.indexOf('<title>'));
  });

  it('aset dokumen diarahkan ke origin aset; teks biasa dan path lain tidak disentuh', () => {
    const out = buildPrototypeDocument(`<img src="/assets/${SHA}"><i style="background:url(/assets/${SHA})"></i><a href="/viewer/docs">/assets/x</a>`, { assetOrigin: 'http://h:1' });
    expect(out.split(`http://h:1/assets/${SHA}`)).toHaveLength(3);
    expect(out).toContain('href="/viewer/docs">/assets/x');
  });

  it('aset sebagai data URI; yang tidak ada di peta dibiarkan', () => {
    const other = 'c'.repeat(64);
    const html = `<img src="/assets/${SHA}"><img src='/assets/${other}'><img src="/assets/${SHA}">`;
    expect(prototypeAssets(html)).toEqual([SHA, other]);
    const out = buildPrototypeDocument(html, { assets: new Map([[SHA, 'data:image/png;base64,$&']]) });
    expect(out.split('src="data:image/png;base64,$&"')).toHaveLength(3);
    expect(out).toContain(`src='/assets/${other}'`);
  });

  it('sandbox tanpa same-origin; CSP menutup jaringan selain daftar host, form, dan base', () => {
    expect(CODE_PROTOTYPE_SANDBOX).not.toContain('same-origin');
    const csp = codePrototypeCsp('http://h:1');
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain('http://h:1/assets/');
    expect(/connect-src[^;]*/.exec(csp)![0]).not.toContain('h:1');
    expect(csp).not.toMatch(/https:(?!\/\/)/);
  });
});
