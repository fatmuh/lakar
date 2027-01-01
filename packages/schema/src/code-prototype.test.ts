import { describe, expect, it } from 'vitest';
import { AppUrl, CodePrototype, CommentPrototype } from './nodes.js';
import { buildAppBridge, buildPrototypeDocument, codePrototypeCsp, CODE_PROTOTYPE_SANDBOX, parsePrototypeMessage, prototypeAssets } from './code-prototype.js';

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

describe('parsePrototypeMessage (halaman tidak tepercaya)', () => {
  it('error: dirapikan dan dipotong; kosong atau bukan teks ditolak', () => {
    expect(parsePrototypeMessage({ lakar: 'error', message: ' a\n b ' })).toEqual({ lakar: 'error', message: 'a b' });
    expect((parsePrototypeMessage({ lakar: 'error', message: 'x'.repeat(9999) }) as { message: string }).message).toHaveLength(500);
    for (const message of ['', '  ', 5, undefined]) expect(parsePrototypeMessage({ lakar: 'error', message })).toBeUndefined();
  });

  it('picked: selektor terlalu panjang dibuang, bukan dipotong; at di luar 0–1 diabaikan', () => {
    expect(parsePrototypeMessage({ lakar: 'picked', n: 1, selector: '#a', label: 'Button', at: [0.5, 1] })).toEqual({ lakar: 'picked', n: 1, selector: '#a', label: 'Button', at: [0.5, 1] });
    expect(parsePrototypeMessage({ lakar: 'picked', n: 1, selector: '#a', at: [2, 0] })).toEqual({ lakar: 'picked', n: 1, selector: '#a' });
    expect(parsePrototypeMessage({ lakar: 'picked', n: 1, selector: 'a'.repeat(501), label: 'x' })).toEqual({ lakar: 'picked', n: 1 });
    expect(parsePrototypeMessage({ lakar: 'picked', n: 'x', selector: '#a' })).toBeUndefined();
  });

  it('rects: kotak rusak menjadi null; bentuk lain ditolak', () => {
    expect(parsePrototypeMessage({ lakar: 'rects', selectors: ['#a', '#b', '#c'], rects: [[1, 2, 3, 4], null, [1, NaN, 3, 4]] })).toEqual({ lakar: 'rects', rects: { '#a': [1, 2, 3, 4], '#b': null, '#c': null } });
    for (const raw of [null, 'stop', {}, { lakar: 'rects', selectors: ['#a'], rects: [] }, { lakar: 'play' }]) expect(parsePrototypeMessage(raw)).toBeUndefined();
  });

  it('nomor baris error dihitung dari awal html', () => {
    const out = buildPrototypeDocument('<h1>x</h1>');
    const before = out.slice(0, out.indexOf('<h1>')).split('\n').length - 1;
    expect(out).not.toContain('RUNTIME_LINES');
    expect(out).toContain(`e.lineno-${before};`);
  });
});

describe('aplikasi berjalan (v23)', () => {
  const base = { id: 'Proto001', pageId: 'Page0001', name: 'App', x: 0, y: 0, width: 800, height: 600 };
  it('html ATAU url, tepat satu', () => {
    expect(CodePrototype.safeParse({ ...base, url: 'http://localhost:3000/' }).success).toBe(true);
    expect(CodePrototype.safeParse({ ...base, html: '<p>' }).success).toBe(true);
    expect(CodePrototype.safeParse(base).success).toBe(false);
    expect(CodePrototype.safeParse({ ...base, html: '<p>', url: 'http://localhost:3000/' }).success).toBe(false);
  });
  it('url hanya http(s) tanpa kredensial', () => {
    for (const url of ['http://localhost:3000', 'https://a.example/x?y=a@b#z', 'http://[::1]:5173/']) expect(AppUrl.safeParse(url).success, url).toBe(true);
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'http://user:pw@host/', 'http://host\\@evil/', 'localhost:3000', '']) expect(AppUrl.safeParse(url).success, url).toBe(false);
  });
});

describe('skrip sambungan aplikasi (v24)', () => {
  it('path: satu garis miring di depan, tanpa query dan tanpa pindah origin', () => {
    const ok = (path: string) => CommentPrototype.safeParse({ id: 'Proto001', path }).success;
    for (const path of ['/', '/settings', '/a/b', '/#/settings', '/a%20b']) expect(ok(path), path).toBe(true);
    for (const path of ['', 'settings', '//evil.example', '/\\evil.example', '/a?token=1', '/a b', `/${'x'.repeat(500)}`]) expect(ok(path), path).toBe(false);
  });

  it('pesan membawa path yang sah saja', () => {
    expect(parsePrototypeMessage({ lakar: 'ready', x: 1 })).toEqual({ lakar: 'ready' });
    expect(parsePrototypeMessage({ lakar: 'error', message: 'a', path: '/x' })).toEqual({ lakar: 'error', message: 'a', path: '/x' });
    expect(parsePrototypeMessage({ lakar: 'picked', n: 1, path: '//evil' })).toEqual({ lakar: 'picked', n: 1 });
    expect(parsePrototypeMessage({ lakar: 'rects', selectors: [], rects: [], path: '/x' })).toEqual({ lakar: 'rects', rects: {}, path: '/x' });
  });

  it('skrip sah dan hanya mempercayai lakard di port itu', () => {
    const js = buildAppBridge(7599);
    expect(() => new Function(js)).not.toThrow();
    expect(js).toContain("['http://127.0.0.1:7599','http://localhost:7599']");
    expect(js).not.toMatch(/PORT|PATH_MAX|INSPECT/);
  });
});
