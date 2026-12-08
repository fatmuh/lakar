// Paste SVG viewer (epic paste-vektor story 3): deteksi clipboard, target parent, teks toast dan report (desain
// G0vf1/nE6dL, r69qO, w2am0).
import { describe, expect, it } from 'vitest';
import { PASTE_NO_TARGET, canUndoPaste, clipboardPaste, clipboardSvg, htmlKept, htmlSource, fileLayerName, isLakarJson, isLakarPropsJson, isPenJson, isSvgFile, joinList, lakarEnvelope, lakarHasBoards, lakarPropsEnvelope, pasteDescription, pasteReportDescription, pasteReportItems, pasteReportText, pasteTarget, pasteTitle, silentPaste, svgFromText, viewportTarget, type PasteReport } from './paste.js';
import type { GeoNode } from './gesture.js';

const doc = {
  pages: [
    {
      id: 'Pg000001',
      name: 'P',
      children: [
        {
          id: 'Brd00001',
          type: 'board',
          children: [
            { id: 'Frm00001', type: 'frame', children: [{ id: 'Txt00001', type: 'text' }] },
            { id: 'Ins00001', type: 'instance' },
            { id: 'Rct00001', type: 'rect' },
          ],
        },
      ],
    },
  ],
} as never;

describe('svgFromText / file', () => {
  it('teks diawali <svg atau <?xml (sesudah spasi, BOM, komentar) dikenali; lainnya tidak', () => {
    expect(svgFromText('  <svg viewBox="0 0 1 1"/>')).toBe('  <svg viewBox="0 0 1 1"/>');
    expect(svgFromText('\uFEFF<!-- x --><svg>')).toBeDefined();
    expect(svgFromText('<?xml version="1.0"?><svg></svg>')).toBeDefined();
    expect(svgFromText('<?xml version="1.0"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd">\n<!-- c --><svg/>')).toBeDefined();
    for (const t of [undefined, '', 'hello <svg>', '<svgx>', '<div><svg/></div>', '<?xml version="1.0"?><html/>', '<!-- open', '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><svg/></body></html>']) expect(svgFromText(t), String(t)).toBeUndefined();
  });

  it('file SVG dari tipe atau ekstensi; nama layer tanpa ekstensi', () => {
    expect(isSvgFile({ type: 'image/svg+xml', name: 'a' })).toBe(true);
    expect(isSvgFile({ type: '', name: 'Rocket.SVG' })).toBe(true);
    expect(isSvgFile({ type: 'image/png', name: 'a.png' })).toBe(false);
    expect(fileLayerName('rocket.svg')).toBe('rocket');
    expect(fileLayerName('.svg')).toBeUndefined();
  });
});

describe('pasteTarget', () => {
  it('board/frame terpilih = tujuan; node lain → kontainer leluhur; instance/isi instance → parent instance', () => {
    expect(pasteTarget(doc, ['Frm00001'])).toEqual({ parentId: 'Frm00001' });
    expect(pasteTarget(doc, ['Brd00001'])).toEqual({ parentId: 'Brd00001' });
    expect(pasteTarget(doc, ['Txt00001'])).toEqual({ parentId: 'Frm00001' });
    expect(pasteTarget(doc, ['Frm00001', 'Rct00001'])).toEqual({ parentId: 'Brd00001' });
    expect(pasteTarget(doc, ['Ins00001/Abc00001'])).toEqual({ parentId: 'Brd00001' });
  });

  it('tanpa seleksi atau id hilang → pesan', () => {
    expect(pasteTarget(doc, [])).toEqual({ error: PASTE_NO_TARGET });
    expect(pasteTarget(doc, ['Gone0001'])).toEqual({ error: PASTE_NO_TARGET });
  });
});

describe('viewportTarget', () => {
  const geo = (id: string, type: string, box: GeoNode['box'], children: GeoNode[] = [], extra: Partial<GeoNode> = {}) =>
    ({ id, type, name: id, box, parentId: undefined, absolute: true, x: box.x, y: box.y, layout: undefined, children, ...extra }) as GeoNode;
  const scene = [
    geo('Brd00001', 'board', { x: 0, y: 0, w: 400, h: 300 }, [
      geo('Frm00001', 'frame', { x: 10, y: 10, w: 80, h: 60 }),
      geo('Ins00001', 'instance', { x: 200, y: 100, w: 50, h: 50 }, [], { component: 'instance' }),
    ]),
    geo('Brd00002', 'board', { x: 800, y: 0, w: 400, h: 300 }),
  ];

  it('titik di dalam frame → kontainer terdalam, posisi lokal + center', () => {
    expect(viewportTarget(scene, { x: 30, y: 30 })).toEqual({ parentId: 'Frm00001', x: 20, y: 20, center: true });
    expect(viewportTarget(scene, { x: 120, y: 30 })).toEqual({ parentId: 'Brd00001', x: 120, y: 30, center: true });
  });

  it('titik di dalam instance → kontainer leluhur (isi instance tidak diisi)', () => {
    expect(viewportTarget(scene, { x: 210, y: 110 })).toEqual({ parentId: 'Brd00001', x: 210, y: 110, center: true });
  });

  it('frame bersarang: x/y relatif parent tujuan dalam koordinat halaman', () => {
    const nested = [
      geo('Brd00009', 'board', { x: 100, y: 100, w: 400, h: 300 }, [
        geo('Out00001', 'frame', { x: 150, y: 150, w: 120, h: 100 }, [geo('Inn00001', 'frame', { x: 180, y: 180, w: 50, h: 40 })]),
      ]),
    ];
    expect(viewportTarget(nested, { x: 200, y: 205 })).toEqual({ parentId: 'Inn00001', x: 20, y: 25, center: true });
  });

  it('titik di luar semua board → board terdekat tanpa posisi; scene kosong → undefined', () => {
    expect(viewportTarget(scene, { x: 700, y: 150 })).toEqual({ parentId: 'Brd00002' });
    expect(viewportTarget([], { x: 0, y: 0 })).toBeUndefined();
  });

  // spec-board-drop-sibling: clipboard berisi board → tujuan selalu board teratas (bukan frame terdalam) dengan
  // titik drop relatif board itu, juga di luar semua board, agar daemon menaruh board sibling tepat di titik itu.
  it('boards: titik di dalam frame board → board itu sendiri (bukan frame) dengan titik drop', () => {
    expect(viewportTarget(scene, { x: 30, y: 30 }, { boards: true })).toEqual({ parentId: 'Brd00001', x: 30, y: 30, center: true });
  });

  it('boards: titik di luar semua board → board terdekat DENGAN titik drop (boleh di luar kotaknya)', () => {
    expect(viewportTarget(scene, { x: 700, y: 150 }, { boards: true })).toEqual({ parentId: 'Brd00002', x: -100, y: 150, center: true });
    expect(viewportTarget([], { x: 0, y: 0 }, { boards: true })).toBeUndefined();
  });
});

describe('lakarHasBoards', () => {
  it('envelope dengan akar board → true; node anak saja, bukan JSON, atau tanpa nodes → false', () => {
    expect(lakarHasBoards(lakarEnvelope([{ id: 'B1', type: 'board', name: 'A', x: 0, y: 0, width: 10, height: 10, children: [] }]))).toBe(true);
    expect(lakarHasBoards(lakarEnvelope([{ id: 'F1', type: 'frame', name: 'F', children: [] }, { id: 'B1', type: 'board', name: 'A' }]))).toBe(true);
    expect(lakarHasBoards(lakarEnvelope([{ id: 'F1', type: 'frame', name: 'F', children: [] }]))).toBe(false);
    expect(lakarHasBoards('nope')).toBe(false);
    expect(lakarHasBoards('{"$lakar":1}')).toBe(false);
  });
});

describe('teks toast dan report', () => {
  const report: PasteReport = {
    kind: 'svg',
    paths: 4,
    kept: ['fill-rule', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray'],
    dropped: [
      { kind: 'attribute', name: 'filter', count: 1 },
      { kind: 'element', name: '<mask>', count: 2 },
    ],
  };

  it('judul dan deskripsi sesuai desain', () => {
    expect(pasteTitle(report)).toBe('Pasted SVG as 4 paths');
    expect(pasteTitle({ ...report, paths: 1 })).toBe('Pasted SVG as 1 path');
    expect(pasteDescription(report)).toBe('Kept fill-rule, stroke caps, joins and dashes. Not imported: filter, <mask> (no matching property).');
    expect(pasteDescription({ ...report, kept: [], dropped: [] })).toBe('All attributes kept.');
    expect(pasteDescription({ ...report, kept: [], dropped: [{ kind: 'value', name: 'fill', count: 1 }] })).toBe('Not imported: fill value (unsupported values).');
    const many = Array.from({ length: 6 }, (_, i) => ({ kind: 'attribute' as const, name: `a${i}`, count: 1 }));
    expect(pasteDescription({ ...report, kept: [], dropped: many })).toBe('Not imported: a0, a1, a2, 3 more (no matching property).');
  });

  it('baris report, deskripsi, dan teks salin', () => {
    expect(pasteReportItems(report)).toEqual([
      { icon: 'paintbrush', what: 'filter', why: 'No matching Lakar property' },
      { icon: 'code', what: '2 × <mask>', why: 'No matching Lakar property' },
    ]);
    expect(pasteReportDescription(report, 'Icon / Rocket')).toBe('4 paths in “Icon / Rocket” · 1 change in History');
    expect(pasteReportText(report, 'X')).toContain('Not imported (2):\n- filter: No matching Lakar property\n- 2 × <mask>: No matching Lakar property');
    expect(joinList(['a'])).toBe('a');
    expect(joinList(['a', 'b'])).toBe('a and b');
  });
});

describe('clipboardSvg / canUndoPaste', () => {
  it('file SVG didahulukan (nama layer dari file); teks SVG; selain itu dibiarkan', () => {
    const svgFile = { type: 'image/svg+xml', name: 'rocket.svg' };
    const png = { type: 'image/png', name: 'a.png' };
    expect(clipboardSvg({ files: [png, svgFile], text: '<svg/>' })).toEqual({ file: svgFile, name: 'rocket' });
    expect(clipboardSvg({ files: [png], text: '<svg/>' })).toEqual({ text: '<svg/>' });
    expect(clipboardSvg({ files: [png], text: 'hello' })).toBeUndefined();
    expect(clipboardSvg({ files: [], text: undefined })).toBeUndefined();
  });

  it('Undo paste hanya bila entri paste masih teratas', () => {
    const paste = { label: 'Paste SVG' };
    const later = { label: 'Move' };
    expect(canUndoPaste([paste], paste)).toBe(true);
    expect(canUndoPaste([paste, later], paste)).toBe(false);
    expect(canUndoPaste([], paste)).toBe(false);
    expect(canUndoPaste([], undefined)).toBe(false);
  });
});

describe('paste HTML (story 4, desain rkIyP/GXHxW)', () => {
  const html: PasteReport = {
    kind: 'html',
    layers: 14,
    autoLayout: 3,
    texts: 6,
    images: 2,
    vectors: 0,
    dropped: [
      { kind: 'element', name: '<script>', count: 2 },
      { kind: 'request', name: 'external image', count: 1 },
      { kind: 'property', name: 'backdrop-filter', count: 1 },
      { kind: 'property', name: 'outline', count: 3 },
      { kind: 'font', name: 'Satoshi', count: 4 },
      { kind: 'attribute', name: 'onclick', count: 1 },
      { kind: 'layout', name: 'margins', count: 1 },
      { kind: 'value', name: 'border-style', count: 1 },
      { kind: 'request', name: 'external stylesheet', count: 2 },
    ],
  };

  it('clipboard: SVG didahulukan (teks SVG dari editor kode juga membawa text/html); text/html bermarkup → html; teks biasa dibiarkan', () => {
    const svg = '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>';
    expect(clipboardPaste({ files: [], text: svg, html: '<pre><span>&lt;svg</span></pre>' })).toEqual({ text: svg });
    expect(clipboardPaste({ files: [], text: 'Card', html: '<meta charset="utf-8"><div class="card">Card</div>' })).toEqual({ html: '<meta charset="utf-8"><div class="card">Card</div>' });
    expect(clipboardPaste({ files: [], text: 'hello', html: '' })).toBeUndefined();
    expect(clipboardPaste({ files: [], text: 'hello', html: 'hello' })).toBeUndefined();
    // Kode HTML dari editor (text/plain = markup, text/html = pewarnaan sintaks) → markup text/plain yang diimpor.
    const code = '<div class="card">\n  <h3>Title</h3>\n</div>';
    expect(clipboardPaste({ files: [], text: code, html: '<pre><span>&lt;div</span></pre>' })).toEqual({ html: code });
    expect(htmlSource('<a < b')).toBe(false);
    expect(htmlSource('<img src="data:x" />')).toBe(true);
    // Salin gambar dari browser: file gambar + text/html satu <img> → file gambar itu yang ditempel.
    const png = { type: 'image/png', name: 'image.png' };
    expect(clipboardPaste({ files: [png], text: '', html: '<meta charset="utf-8"><img src="https://x/a.png" alt="">' })).toEqual({ images: [png] });
    expect(clipboardPaste({ files: [png], text: '', html: '<div><img src="https://x/a.png"> Caption</div>' })).toEqual({ html: '<div><img src="https://x/a.png"> Caption</div>' });
  });

  it('snapshot terpotong punya alasan sendiri di report', () => {
    const r: PasteReport = { kind: 'html', layers: 1, autoLayout: 0, texts: 1, images: 0, vectors: 0, dropped: [{ kind: 'element', name: 'elements beyond the import limit', count: 1 }] };
    expect(pasteReportItems(r)).toEqual([{ icon: 'code', what: 'Elements beyond the import limit', why: 'Too many elements — paste a smaller snippet' }]);
  });

  it('judul, deskripsi, baris report, dan teks salin', () => {
    expect(pasteTitle(html)).toBe('Pasted 14 layers from HTML');
    expect(pasteReportDescription(html, 'Card')).toBe('Auto layout, text and 2 images kept as layers · 1 change in History');
    expect(htmlKept({ ...html, autoLayout: 0, texts: 0, images: 0, vectors: 1 })).toBe('1 vector kept as layers');
    expect(htmlKept({ ...html, autoLayout: 0, texts: 0, images: 0 })).toBe('Layers kept');
    expect(pasteReportItems(html)).toEqual([
      { icon: 'code', what: '2 × <script>', why: 'Scripts never run and are not stored' },
      { icon: 'imageOff', what: '1 external image', why: 'Network is blocked while importing' },
      { icon: 'paintbrush', what: 'backdrop-filter, outline', why: 'No matching Lakar property' },
      { icon: 'type', what: 'font “Satoshi”', why: 'Not installed — replaced with Inter' },
      { icon: 'code', what: 'onclick', why: 'Scripts never run and are not stored' },
      { icon: 'paintbrush', what: 'margins', why: 'Kept with fixed positions' },
      { icon: 'paintbrush', what: 'border-style', why: 'Value not supported' },
      { icon: 'imageOff', what: '2 external stylesheets', why: 'Network is blocked while importing' },
    ]);
    expect(pasteReportText(html, 'Card').split('\n').slice(0, 3)).toEqual(['Pasted 14 layers from HTML', 'Auto layout, text and 2 images kept as layers · 1 change in History', 'Not imported (8):']);
  });
});

describe('clipboard tool desain (spec-paste-design-tools)', () => {
  it('envelope figma (data-buffer) → kind figma; pen JSON → kind pen; MIME kustom didahulukan', () => {
    const figmaHtml = '<meta charset="utf-8"><span data-buffer="<!--(figma)ZmlnLWtpd2kAAAAABAAAAA==(/figma)-->"></span>';
    expect(clipboardPaste({ files: [], text: 'Frame', html: figmaHtml })).toEqual({ figma: figmaHtml });
    const pen = '{"type":"frame","name":"S","children":[{"type":"text","name":"t"}]}';
    expect(clipboardPaste({ files: [], text: pen, html: undefined })).toEqual({ pen });
    expect(clipboardPaste({ files: [], text: 'x', html: figmaHtml, toolBuffer: 'ZmlnLWtpd2kA' })).toEqual({ figma: 'ZmlnLWtpd2kA' });
    // JSON biasa tanpa node bertipe → bukan pen.
    expect(clipboardPaste({ files: [], text: '{"a":1}', html: undefined })).toBeUndefined();
  });
});

describe('clipboard internal lakar (spec-clipboard-internal)', () => {
  it('envelope $lakar → kind lakar, didahulukan dari deteksi pen JSON', () => {
    const env = lakarEnvelope([{ id: 'A1', type: 'rect', name: 'R', x: 8, y: 8, width: 40, height: 24 }]);
    expect(env).toBe('{"$lakar":1,"nodes":[{"id":"A1","type":"rect","name":"R","x":8,"y":8,"width":40,"height":24}]}');
    expect(isLakarJson(env)).toBe(true);
    // Envelope memuat objek bertipe → cocok isPenJson; lakar harus menang lebih dulu.
    expect(isPenJson(env)).toBe(true);
    expect(clipboardPaste({ files: [], text: env, html: undefined })).toEqual({ lakar: env });
  });
  it('bukan envelope: pen polos tetap pen, JSON tanpa nodes ditolak', () => {
    expect(isLakarJson('{"$lakar":1,"nodes":[]}')).toBe(false);
    expect(isLakarJson('{"$lakar":2,"nodes":[{"type":"rect"}]}')).toBe(true);
    expect(isLakarJson('{"$lakar":3,"nodes":[{"type":"rect"}]}')).toBe(false);
    expect(isLakarJson('{"type":"frame"}')).toBe(false);
    expect(isLakarJson('teks biasa')).toBe(false);
    expect(isLakarJson(undefined)).toBe(false);
    const pen = '{"type":"frame","name":"S"}';
    expect(clipboardPaste({ files: [], text: pen, html: undefined })).toEqual({ pen });
  });
  it('judul toast lakar tanpa sumber', () => {
    expect(pasteTitle({ kind: 'lakar', layers: 3, autoLayout: 1, texts: 1, dropped: [] })).toBe('Pasted 3 layers');
  });
  it('envelope $lakarProps: detektor kembalikan props; clipboardPaste mengabaikannya untuk Ctrl+V biasa', () => {
    const props = { fills: [{ type: 'color', color: '#f00' }], opacity: 0.5 };
    const env = lakarPropsEnvelope(props);
    expect(isLakarPropsJson(env)).toEqual(props);
    // Envelope properti bukan node — Ctrl+V biasa harus melewatkannya (pick lain seperti figma masih boleh menang).
    expect(clipboardPaste({ files: [], text: env, html: undefined })).toBeUndefined();
    expect(isLakarPropsJson('{"$lakarProps":1,"props":{}}')).toBeUndefined();
    expect(isLakarPropsJson('{"$lakarProps":2,"props":{"a":1}}')).toBeUndefined();
    expect(isLakarPropsJson('{"$lakar":1,"nodes":[{"type":"rect"}]}')).toBeUndefined();
    expect(isLakarPropsJson('teks biasa')).toBeUndefined();
    expect(isLakarPropsJson(undefined)).toBeUndefined();
    // Envelope $lakarProps dengan isi objek bertipe tetap tak tertangkap clipboardPaste sebagai pen.
    expect(clipboardPaste({ files: [], text: lakarPropsEnvelope({ type: 'frame' }), html: undefined })).toBeUndefined();
  });
});

describe('clipboard raster image fallback', () => {
  it('file raster clipboard → kind image; banyak file dipertahankan berurutan', () => {
    const png = { type: 'image/png', name: 'screenshot.png' };
    const jpg = { type: 'image/jpeg', name: 'photo.jpg' };
    expect(clipboardPaste({ files: [png], text: '', html: undefined })).toEqual({ images: [png] });
    expect(clipboardPaste({ files: [png, jpg], text: '', html: undefined })).toEqual({ images: [png, jpg] });
    // Tipe kosong tetap dikenali dari ekstensi; format image/* lain ikut agar daemon bisa melaporkannya.
    const unnamed = { type: '', name: 'clipboard.webp' };
    const heic = { type: 'image/heic', name: 'photo.heic' };
    expect(clipboardPaste({ files: [unnamed, heic], text: '', html: undefined })).toEqual({ images: [unnamed, heic] });
    // File non-gambar sendirian bukan paste yang dikenali.
    expect(clipboardPaste({ files: [{ type: 'application/pdf', name: 'a.pdf' }], text: '', html: undefined })).toBeUndefined();
  });

  it('format yang lebih kaya menang atas raster: lakar, SVG, Figma, Pen, dan HTML kompleks', () => {
    const png = { type: 'image/png', name: 'image.png' };
    const env = lakarEnvelope([{ id: 'A1', type: 'rect', name: 'R', x: 0, y: 0, width: 10, height: 10 }]);
    expect(clipboardPaste({ files: [png], text: env, html: undefined })).toEqual({ lakar: env });
    expect(clipboardPaste({ files: [png], text: '<svg viewBox="0 0 1 1"/>', html: undefined })).toEqual({ text: '<svg viewBox="0 0 1 1"/>' });
    const figmaHtml = '<meta charset="utf-8"><span data-buffer="<!--(figma)ZmlnLWtpd2kAAAAABAAAAA==(/figma)-->"></span>';
    expect(clipboardPaste({ files: [png], text: 'Frame', html: figmaHtml })).toEqual({ figma: figmaHtml });
    const pen = '{"type":"frame","name":"S"}';
    expect(clipboardPaste({ files: [png], text: pen, html: undefined })).toEqual({ pen });
    expect(clipboardPaste({ files: [png], text: 'Caption', html: '<div><img src="https://x/a.png"> Caption</div>' })).toEqual({ html: '<div><img src="https://x/a.png"> Caption</div>' });
  });

  it('teks toast/report image dan alasan dropped', () => {
    const r: PasteReport = { kind: 'image', layers: 2, images: 2, dropped: [{ kind: 'element', name: 'photo.heic', count: 1, reason: 'unsupported image format' }] };
    expect(pasteTitle(r)).toBe('Pasted 2 images');
    expect(pasteTitle({ ...r, layers: 1, images: 1 })).toBe('Pasted image');
    expect(pasteDescription(r)).toBe('2 images kept as layers');
    expect(pasteReportItems(r)).toEqual([{ icon: 'imageOff', what: 'photo.heic', why: 'Unsupported image format' }]);
    expect(pasteReportText(r, 'Pasted image')).toContain('- photo.heic: Unsupported image format');
  });
});


describe('silentPaste (spec-shortcut-latency + spec-paste-raster-image)', () => {
  it('paste layer Lakar/raster bersih senyap; impor lintas alat/ada yang dibuang tetap bertoast', () => {
    expect(silentPaste({ kind: 'lakar', layers: 2, autoLayout: 0, texts: 0, dropped: [] })).toBe(true);
    expect(silentPaste({ kind: 'lakar', layers: 2, autoLayout: 0, texts: 0, dropped: [{ kind: 'property', name: 'blend', count: 1 }] })).toBe(false);
    expect(silentPaste({ kind: 'image', layers: 1, images: 1, dropped: [] })).toBe(true);
    expect(silentPaste({ kind: 'image', layers: 1, images: 1, dropped: [{ kind: 'element', name: 'photo.heic', count: 1, reason: 'unsupported image format' }] })).toBe(false);
    expect(silentPaste({ kind: 'figma', layers: 2, autoLayout: 0, texts: 0, dropped: [] })).toBe(false);
    expect(silentPaste({ kind: 'pen', layers: 2, autoLayout: 0, texts: 0, dropped: [] })).toBe(false);
    expect(silentPaste({ kind: 'svg', paths: 1, kept: [], dropped: [] })).toBe(false);
    expect(silentPaste({ kind: 'html', layers: 1, autoLayout: 0, texts: 0, images: 0, vectors: 0, dropped: [] })).toBe(false);
  });
});
