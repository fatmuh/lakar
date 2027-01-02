// SVG paste in the viewer (epic paste-vektor story 3): clipboard detection, parent target, toast and report text (design
// G0vf1/nE6dL, r69qO, w2am0).
import { describe, expect, it } from 'vitest';
import { PASTE_NO_TARGET, canUndoPaste, canvasPasteTarget, clipboardPaste, clipboardSvg, fontsToCheck, pasteReportNotes, pasteClicks, pasteMotion, fontsForNodes, htmlKept, htmlSource, fileLayerName, isLakarJson, isLakarPropsJson, isPenJson, isSvgFile, joinList, lakarEnvelope, lakarHasBoards, lakarPropsEnvelope, pasteDescription, pasteReportDescription, pasteReportItems, pasteReportText, pasteTarget, pasteTitle, silentPaste, svgFromText, type PasteReport, pickPaste } from './paste.js';
import { captureHtml } from '@lakar/codegen/capture';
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
  it('text starting with <svg or <?xml (after spaces, BOM, comments) is recognised; anything else is not', () => {
    expect(svgFromText('  <svg viewBox="0 0 1 1"/>')).toBe('  <svg viewBox="0 0 1 1"/>');
    expect(svgFromText('\uFEFF<!-- x --><svg>')).toBeDefined();
    expect(svgFromText('<?xml version="1.0"?><svg></svg>')).toBeDefined();
    expect(svgFromText('<?xml version="1.0"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd">\n<!-- c --><svg/>')).toBeDefined();
    for (const t of [undefined, '', 'hello <svg>', '<svgx>', '<div><svg/></div>', '<?xml version="1.0"?><html/>', '<!-- open', '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><svg/></body></html>']) expect(svgFromText(t), String(t)).toBeUndefined();
  });

  it('SVG file by type or extension; layer name without the extension', () => {
    expect(isSvgFile({ type: 'image/svg+xml', name: 'a' })).toBe(true);
    expect(isSvgFile({ type: '', name: 'Rocket.SVG' })).toBe(true);
    expect(isSvgFile({ type: 'image/png', name: 'a.png' })).toBe(false);
    expect(fileLayerName('rocket.svg')).toBe('rocket');
    expect(fileLayerName('.svg')).toBeUndefined();
  });
});

describe('pasteTarget', () => {
  it('selected board/frame = target; another node → ancestor container; instance/instance content → the instance parent', () => {
    expect(pasteTarget(doc, ['Frm00001'])).toEqual({ parentId: 'Frm00001' });
    expect(pasteTarget(doc, ['Brd00001'])).toEqual({ parentId: 'Brd00001' });
    expect(pasteTarget(doc, ['Txt00001'])).toEqual({ parentId: 'Frm00001' });
    expect(pasteTarget(doc, ['Frm00001', 'Rct00001'])).toEqual({ parentId: 'Brd00001' });
    expect(pasteTarget(doc, ['Ins00001/Abc00001'])).toEqual({ parentId: 'Brd00001' });
  });

  it('no selection or missing id → message', () => {
    expect(pasteTarget(doc, [])).toEqual({ error: PASTE_NO_TARGET });
    expect(pasteTarget(doc, ['Gone0001'])).toEqual({ error: PASTE_NO_TARGET });
  });
});

describe('canvasPasteTarget (spec-paste-empty-target)', () => {
  const geo = (id: string, type: string, box: GeoNode['box'], children: GeoNode[] = [], extra: Partial<GeoNode> = {}) =>
    ({ id, type, name: id, box, parentId: undefined, absolute: true, x: box.x, y: box.y, layout: undefined, children, ...extra }) as GeoNode;
  const scene = [
    geo('Brd00001', 'board', { x: 0, y: 0, w: 400, h: 300 }, [geo('Frm00001', 'frame', { x: 10, y: 10, w: 80, h: 60 })]),
    geo('Brd00002', 'board', { x: 800, y: 0, w: 400, h: 300 }),
  ];

  it('a point inside a container still uses the deepest container with local coordinates', () => {
    expect(canvasPasteTarget(scene, { x: 30, y: 30 }, 'Pg000001')).toEqual({ parentId: 'Frm00001', x: 20, y: 20, center: true });
    expect(canvasPasteTarget(scene, { x: 120, y: 30 }, 'Pg000001')).toEqual({ parentId: 'Brd00001', x: 120, y: 30, center: true });
  });

  it('a point outside every board or an empty scene → the page with page coordinates, not the nearest board', () => {
    expect(canvasPasteTarget(scene, { x: 700, y: 150 }, 'Pg000001')).toEqual({ parentId: 'Pg000001', x: 700, y: 150, center: true });
    expect(canvasPasteTarget([], { x: 240, y: 180 }, 'Pg000001')).toEqual({ parentId: 'Pg000001', x: 240, y: 180, center: true });
  });

  it('boards: a point inside a board uses the board as anchor; outside boards uses the page', () => {
    expect(canvasPasteTarget(scene, { x: 30, y: 30 }, 'Pg000001', { boards: true })).toEqual({ parentId: 'Brd00001', x: 30, y: 30, center: true });
    expect(canvasPasteTarget(scene, { x: 700, y: 150 }, 'Pg000001', { boards: true })).toEqual({ parentId: 'Pg000001', x: 700, y: 150, center: true });
  });
});

describe('lakarHasBoards', () => {
  it('envelope with a root board → true; only child nodes, not JSON, or without nodes → false', () => {
    expect(lakarHasBoards(lakarEnvelope([{ id: 'B1', type: 'board', name: 'A', x: 0, y: 0, width: 10, height: 10, children: [] }]))).toBe(true);
    expect(lakarHasBoards(lakarEnvelope([{ id: 'F1', type: 'frame', name: 'F', children: [] }, { id: 'B1', type: 'board', name: 'A' }]))).toBe(true);
    expect(lakarHasBoards(lakarEnvelope([{ id: 'F1', type: 'frame', name: 'F', children: [] }]))).toBe(false);
    expect(lakarHasBoards('nope')).toBe(false);
    expect(lakarHasBoards('{"$lakar":1}')).toBe(false);
  });
});

describe('toast and report text', () => {
  const report: PasteReport = {
    kind: 'svg',
    paths: 4,
    kept: ['fill-rule', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray'],
    dropped: [
      { kind: 'attribute', name: 'filter', count: 1 },
      { kind: 'element', name: '<mask>', count: 2 },
    ],
  };

  it('title and description match the design', () => {
    expect(pasteTitle(report)).toBe('Pasted SVG as 4 paths');
    expect(pasteTitle({ ...report, paths: 1 })).toBe('Pasted SVG as 1 path');
    expect(pasteDescription(report)).toBe('Kept fill-rule, stroke caps, joins and dashes. Not imported: filter, <mask> (no matching property).');
    expect(pasteDescription({ ...report, kept: [], dropped: [] })).toBe('All attributes kept.');
    expect(pasteDescription({ ...report, kept: [], dropped: [{ kind: 'value', name: 'fill', count: 1 }] })).toBe('Not imported: fill value (unsupported values).');
    const many = Array.from({ length: 6 }, (_, i) => ({ kind: 'attribute' as const, name: `a${i}`, count: 1 }));
    expect(pasteDescription({ ...report, kept: [], dropped: many })).toBe('Not imported: a0, a1, a2, 3 more (no matching property).');
  });

  it('report rows, description, and copy text', () => {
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
  it('SVG file first (layer name from the file); SVG text; anything else is left alone', () => {
    const svgFile = { type: 'image/svg+xml', name: 'rocket.svg' };
    const png = { type: 'image/png', name: 'a.png' };
    expect(clipboardSvg({ files: [png, svgFile], text: '<svg/>' })).toEqual({ file: svgFile, name: 'rocket' });
    expect(clipboardSvg({ files: [png], text: '<svg/>' })).toEqual({ text: '<svg/>' });
    expect(clipboardSvg({ files: [png], text: 'hello' })).toBeUndefined();
    expect(clipboardSvg({ files: [], text: undefined })).toBeUndefined();
  });

  it('Undo paste only while the paste entry is still on top', () => {
    const paste = { label: 'Paste SVG' };
    const later = { label: 'Move' };
    expect(canUndoPaste([paste], paste)).toBe(true);
    expect(canUndoPaste([paste, later], paste)).toBe(false);
    expect(canUndoPaste([], paste)).toBe(false);
    expect(canUndoPaste([], undefined)).toBe(false);
  });
});

describe('paste HTML (story 4, design rkIyP/GXHxW)', () => {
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

  it('clipboard: SVG first (SVG text from a code editor also carries text/html); text/html with markup → html; plain text left alone', () => {
    const svg = '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>';
    expect(clipboardPaste({ files: [], text: svg, html: '<pre><span>&lt;svg</span></pre>' })).toEqual({ text: svg });
    expect(clipboardPaste({ files: [], text: 'Card', html: '<meta charset="utf-8"><div class="card">Card</div>' })).toEqual({ html: '<meta charset="utf-8"><div class="card">Card</div>' });
    expect(clipboardPaste({ files: [], text: 'hello', html: '' })).toBeUndefined();
    expect(clipboardPaste({ files: [], text: 'hello', html: 'hello' })).toBeUndefined();
    // HTML code from an editor (text/plain = markup, text/html = syntax coloring) → the text/plain markup is imported.
    const code = '<div class="card">\n  <h3>Title</h3>\n</div>';
    expect(clipboardPaste({ files: [], text: code, html: '<pre><span>&lt;div</span></pre>' })).toEqual({ html: code });
    expect(htmlSource('<a < b')).toBe(false);
    expect(htmlSource('<img src="data:x" />')).toBe(true);
    // Copying an image from a browser: image file + text/html with one <img> → the image file is pasted.
    const png = { type: 'image/png', name: 'image.png' };
    expect(clipboardPaste({ files: [png], text: '', html: '<meta charset="utf-8"><img src="https://x/a.png" alt="">' })).toEqual({ images: [png] });
    expect(clipboardPaste({ files: [png], text: '', html: '<div><img src="https://x/a.png"> Caption</div>' })).toEqual({ html: '<div><img src="https://x/a.png"> Caption</div>' });
  });

  it('a truncated snapshot has its own reason in the report', () => {
    const r: PasteReport = { kind: 'html', layers: 1, autoLayout: 0, texts: 1, images: 0, vectors: 0, dropped: [{ kind: 'element', name: 'elements beyond the import limit', count: 1 }] };
    expect(pasteReportItems(r)).toEqual([{ icon: 'code', what: 'Elements beyond the import limit', why: 'Too many elements — paste a smaller snippet' }]);
  });

  it('title, description, report rows, and copy text', () => {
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
      { icon: 'paintbrush', what: 'border-style', why: 'Value not supported' },
      { icon: 'imageOff', what: '2 external stylesheets', why: 'Network is blocked while importing' },
    ]);
    expect(pasteReportText(html, 'Card').split('\n').slice(0, 3)).toEqual(['Pasted 14 layers from HTML', 'Auto layout, text and 2 images kept as layers · 1 change in History', 'Not imported (7):']);
  });

  it('layout that kept fixed positions and swapped fonts are details, fonts without a known license are listed to check', () => {
    expect(pasteReportNotes(html)).toEqual([{ icon: 'paintbrush', what: 'margins', why: 'Kept with fixed positions' }]);
    expect(fontsToCheck(html)).toBeUndefined();
    const r: PasteReport = { ...html, dropped: [{ kind: 'font', name: 'Arial', count: 1, with: 'Liberation Sans' }], fonts: [{ family: 'Site Sans', license: 'open' }, { family: 'Brand', license: 'check' }, { family: 'Brand Mono', license: 'check' }] } as PasteReport;
    expect(pasteReportItems(r)).toEqual([]);
    expect(pasteReportNotes(r)).toEqual([{ icon: 'type', what: 'Arial', why: 'Shown in Liberation Sans, which has the same letter widths' }]);
    expect(fontsToCheck(r)).toMatchObject({ what: 'Brand, Brand Mono' });
    expect(pasteReportText(r, 'Card')).toMatch(/Fonts to check: Brand, Brand Mono .*\nDetails:\n- Arial: /);
  });
});

describe('design tool clipboard (spec-paste-design-tools)', () => {
  it('figma envelope (data-buffer) → kind figma; pen JSON → kind pen; custom MIME wins', () => {
    const figmaHtml = '<meta charset="utf-8"><span data-buffer="<!--(figma)ZmlnLWtpd2kAAAAABAAAAA==(/figma)-->"></span>';
    expect(clipboardPaste({ files: [], text: 'Frame', html: figmaHtml })).toEqual({ figma: figmaHtml });
    const pen = '{"type":"frame","name":"S","children":[{"type":"text","name":"t"}]}';
    expect(clipboardPaste({ files: [], text: pen, html: undefined })).toEqual({ pen });
    expect(clipboardPaste({ files: [], text: 'x', html: figmaHtml, toolBuffer: 'ZmlnLWtpd2kA' })).toEqual({ figma: 'ZmlnLWtpd2kA' });
    // Ordinary JSON without typed nodes → not pen.
    expect(clipboardPaste({ files: [], text: '{"a":1}', html: undefined })).toBeUndefined();
  });
});

describe('lakar internal clipboard (spec-clipboard-internal)', () => {
  it('$lakar envelope → kind lakar, ahead of pen JSON detection', () => {
    const env = lakarEnvelope([{ id: 'A1', type: 'rect', name: 'R', x: 8, y: 8, width: 40, height: 24 }]);
    expect(env).toBe('{"$lakar":1,"nodes":[{"id":"A1","type":"rect","name":"R","x":8,"y":8,"width":40,"height":24}]}');
    expect(isLakarJson(env)).toBe(true);
    // The envelope holds typed objects → matches isPenJson; lakar must win first.
    expect(isPenJson(env)).toBe(true);
    expect(clipboardPaste({ files: [], text: env, html: undefined })).toEqual({ lakar: env });
  });
  it('not an envelope: plain pen stays pen, JSON without nodes refused', () => {
    expect(isLakarJson('{"$lakar":1,"nodes":[]}')).toBe(false);
    expect(isLakarJson('{"$lakar":2,"nodes":[{"type":"rect"}]}')).toBe(true);
    expect(isLakarJson('{"$lakar":3,"nodes":[{"type":"rect"}]}')).toBe(false);
    expect(isLakarJson('{"type":"frame"}')).toBe(false);
    expect(isLakarJson('plain text')).toBe(false);
    expect(isLakarJson(undefined)).toBe(false);
    const pen = '{"type":"frame","name":"S"}';
    expect(clipboardPaste({ files: [], text: pen, html: undefined })).toEqual({ pen });
  });
  it('lakar toast title without a source', () => {
    expect(pasteTitle({ kind: 'lakar', layers: 3, autoLayout: 1, texts: 1, dropped: [] })).toBe('Pasted 3 layers');
  });
  it('$lakarProps envelope: the detector returns props; clipboardPaste ignores it for a plain Ctrl+V', () => {
    const props = { fills: [{ type: 'color', color: '#f00' }], opacity: 0.5 };
    const env = lakarPropsEnvelope(props);
    expect(isLakarPropsJson(env)).toEqual(props);
    // A properties envelope is not a node: a plain Ctrl+V must pass it over (another pick such as figma may still win).
    expect(clipboardPaste({ files: [], text: env, html: undefined })).toBeUndefined();
    expect(isLakarPropsJson('{"$lakarProps":1,"props":{}}')).toBeUndefined();
    expect(isLakarPropsJson('{"$lakarProps":2,"props":{"a":1}}')).toBeUndefined();
    expect(isLakarPropsJson('{"$lakar":1,"nodes":[{"type":"rect"}]}')).toBeUndefined();
    expect(isLakarPropsJson('plain text')).toBeUndefined();
    expect(isLakarPropsJson(undefined)).toBeUndefined();
    // A $lakarProps envelope with typed objects inside is still not picked up by clipboardPaste as pen.
    expect(clipboardPaste({ files: [], text: lakarPropsEnvelope({ type: 'frame' }), html: undefined })).toBeUndefined();
  });
});

describe('clipboard raster image fallback', () => {
  it('clipboard raster file → kind image; several files keep their order', () => {
    const png = { type: 'image/png', name: 'screenshot.png' };
    const jpg = { type: 'image/jpeg', name: 'photo.jpg' };
    expect(clipboardPaste({ files: [png], text: '', html: undefined })).toEqual({ images: [png] });
    expect(clipboardPaste({ files: [png, jpg], text: '', html: undefined })).toEqual({ images: [png, jpg] });
    // An empty type is still recognised by extension; other image/* formats are included so the daemon can report them.
    const unnamed = { type: '', name: 'clipboard.webp' };
    const heic = { type: 'image/heic', name: 'photo.heic' };
    expect(clipboardPaste({ files: [unnamed, heic], text: '', html: undefined })).toEqual({ images: [unnamed, heic] });
    // A non-image file alone is not a recognised paste.
    expect(clipboardPaste({ files: [{ type: 'application/pdf', name: 'a.pdf' }], text: '', html: undefined })).toBeUndefined();
  });

  it('richer formats win over raster: lakar, SVG, Figma, Pen, and complex HTML', () => {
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

  it('image toast/report text and dropped reasons', () => {
    const r: PasteReport = { kind: 'image', layers: 2, images: 2, dropped: [{ kind: 'element', name: 'photo.heic', count: 1, reason: 'unsupported image format' }] };
    expect(pasteTitle(r)).toBe('Pasted 2 images');
    expect(pasteTitle({ ...r, layers: 1, images: 1 })).toBe('Pasted image');
    expect(pasteDescription(r)).toBe('2 images kept as layers');
    expect(pasteReportItems(r)).toEqual([{ icon: 'imageOff', what: 'photo.heic', why: 'Unsupported image format' }]);
    expect(pasteReportText(r, 'Pasted image')).toContain('- photo.heic: Unsupported image format');
  });
});


describe('silentPaste (spec-shortcut-latency + spec-paste-raster-image)', () => {
  it('pasting Lakar layers/clean raster is silent; imports from other tools or with drops still toast', () => {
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

describe('pasteTarget — pasting a copy of the selected frame (Figma parity)', () => {
  it('a copy of the selected frame → its parent; another copy → into the selected frame', async () => {
    const { pasteTarget, envelopeIds } = await import('./paste.js');
    const doc = {
      pages: [
        {
          id: 'P',
          name: 'P',
          children: [
            {
              id: 'B',
              type: 'board',
              name: 'B',
              children: [{ id: 'F', type: 'frame', name: 'Frame 1', children: [] }],
            },
          ],
        },
      ],
    } as never;
    expect(pasteTarget(doc, ['F'], envelopeIds(JSON.stringify({ $lakar: 1, nodes: [{ id: 'F', type: 'frame' }] })))).toEqual({ parentId: 'B' });
    expect(pasteTarget(doc, ['F'], envelopeIds(JSON.stringify({ $lakar: 1, nodes: [{ id: 'X', type: 'rect' }] })))).toEqual({ parentId: 'F' });
    expect(envelopeIds('<svg/>').size).toBe(0);
  });
});

describe('pasteTarget — free nodes and boards (v20)', () => {
  it('free node selection → page; a copy of the selected board → that board (the daemon puts it next to it)', () => {
    const doc = {
      pages: [
        {
          id: 'P',
          name: 'P',
          children: [
            { id: 'B', type: 'board', name: 'B', children: [] },
            { id: 'R', type: 'rect', name: 'R' },
            { id: 'T', type: 'text', name: 'T' },
          ],
        },
      ],
    } as never;
    expect(pasteTarget(doc, ['R'])).toEqual({ parentId: 'P' });
    expect(pasteTarget(doc, ['T'], new Set(['T']))).toEqual({ parentId: 'P' });
    expect(pasteTarget(doc, ['B'], new Set(['B']))).toEqual({ parentId: 'B' });
    expect(pasteTarget(doc, ['B'])).toEqual({ parentId: 'B' });
  });
});

describe('pasteMotion', () => {
  const report = { kind: 'html' as const, layers: 1, autoLayout: 0, texts: 1, images: 0, vectors: 0, dropped: [] };
  it('says how much moves, what does not, and how moving drawings can be rebuilt', () => {
    expect(pasteMotion(report)).toBeUndefined();
    const r = { ...report, motion: { exact: 3, approximated: 1, skipped: [{ name: 'page transition', reason: 'It needs another page', count: 1 }] }, live: [{ nodeId: 'a', kind: 'canvas' }], components: { masters: 2, instances: 9 } };
    expect(pasteMotion(r)).toMatchObject({ text: '4 animations added, 1 of them close to the original. Press Play on the board to see them.', still: [{ what: '1 moving drawing' }, { what: 'page transition', why: 'It needs another page' }] });
    expect(pasteDescription(r)).toMatch(/^4 animations added/);
    expect(pasteReportText(r, 'x')).toContain('Motion: 4 animations');
    expect(pasteReportNotes(r)).toMatchObject([{ what: '2 components', why: 'Repeated parts: 9 instances follow them' }]);
    expect(pasteMotion({ ...report, motion: { exact: 0, approximated: 0, skipped: [] } })!.text).toMatch(/No motion/);
  });
  it('says which controls of the page work, and why the others do not', () => {
    const r = { ...report, motion: { exact: 0, approximated: 0, skipped: [] }, controls: { working: 5, links: 1, skipped: [{ name: 'Buy now', reason: 'it could do something outside the page, so it was not clicked', count: 1 }, { name: '12 controls', reason: 'there was no time left', count: 12 }] } };
    expect(pasteClicks(report)).toBeUndefined();
    expect(pasteClicks(r)).toEqual({
      any: true,
      text: '5 controls and 1 link work like on the page. Press Play on the board to try them.',
      still: [
        { icon: 'code', what: 'Buy now', why: 'It could do something outside the page, so it was not clicked' },
        { icon: 'code', what: '12 controls', why: 'There was no time left' },
      ],
    });
    expect(pasteDescription(r)).toBe('5 controls and 1 link work like on the page. Press Play on the board to try them.');
    expect(pasteReportText(r, 'x')).toContain('Clicks: 5 controls and 1 link work');
    expect(pasteClicks({ ...r, controls: { working: 0, links: 0, skipped: [] } })!.text).toMatch(/^No button/);
  });
  it('puts everything that stays still for the same reason on one line', () => {
    const skipped = [
      { name: 'padding-left', reason: 'Lakar cannot animate this property', count: 2 },
      { name: 'div.flex', reason: 'it starts at a time of its own, not when it is seen', count: 3 },
      { name: 'padding-top', reason: 'Lakar cannot animate this property', count: 1 },
    ];
    expect(pasteMotion({ ...report, motion: { exact: 1, approximated: 0, skipped } })!.still).toEqual([
      { icon: 'code', what: '2 × padding-left, padding-top', why: 'Lakar cannot animate this property' },
      { icon: 'code', what: '3 × div.flex', why: 'It starts at a time of its own, not when it is seen' },
    ]);
  });
});

describe('fontsForNodes', () => {
  it('takes the file fonts that text, its ranges and instance changes use', () => {
    const nodes = [{ type: 'frame', children: [{ type: 'text', family: 'Site Sans', runs: [{ style: { family: 'site icons' } }] }, { type: 'instance', overrides: { a: { family: 'Brand' } } }] }];
    expect(Object.keys(fontsForNodes(nodes, { 'Site Sans': 1, 'Site Icons': 2, Brand: 3, Unused: 4 }))).toEqual(['Site Sans', 'Site Icons', 'Brand']);
    expect(fontsForNodes(nodes, undefined)).toEqual({});
    expect(JSON.parse(lakarEnvelope(nodes, {}, {}, { Brand: 3 }))).toMatchObject({ $lakar: 2, fonts: { Brand: 3 } });
  });
});

describe('capture from the browser extension (spec-browser-capture)', () => {
  const payload = 'H4sIAAAA'.repeat(20);
  const report = { kind: 'html' as const, layers: 12, autoLayout: 3, texts: 5, images: 2, vectors: 0, source: 'capture' as const };

  it('the capture marker wins over HTML and plain text; page mode comes along', () => {
    expect(clipboardPaste({ files: [], text: 'Title\nhttps://a.test/', html: captureHtml(payload, 'page', 'x') })).toEqual({ capture: payload, page: true });
    expect(clipboardPaste({ files: [], text: '<svg/>', html: captureHtml(payload, 'element', 'x') })).toEqual({ capture: payload, page: false });
  });

  it('pickPaste: content and route kind per pick', () => {
    expect(pickPaste({ capture: payload, page: true })).toEqual({ content: payload, kind: 'capture', page: true });
    expect(pickPaste({ capture: payload, page: false })).toEqual({ content: payload, kind: 'capture' });
    expect(pickPaste({ html: '<p>x</p>' })).toEqual({ content: '<p>x</p>', kind: 'html' });
    expect(pickPaste({ text: '<svg/>' })).toEqual({ content: '<svg/>', kind: 'svg' });
  });

  it('the title and reasons speak of the browser, not of HTML code; replaced letters are a detail, not a loss', () => {
    expect(pasteTitle({ ...report, dropped: [] })).toBe('Pasted 12 layers from your browser');
    const full = {
      ...report,
      dropped: [
        { kind: 'request', name: 'external image', count: 2 },
        { kind: 'font', name: 'other letters and symbols', count: 4, with: 'a font of this computer' },
        { kind: 'element', name: 'elements beyond the import limit', count: 1 },
      ],
    } satisfies Parameters<typeof pasteReportItems>[0];
    const items = pasteReportItems(full);
    expect(items.map((i) => i.what)).toEqual(['2 external images', 'Elements beyond the import limit']);
    expect(items[0]!.why).toMatch(/extension’s options/);
    expect(items[1]!.why).toMatch(/one part of the page/);
    expect(pasteReportNotes(full)).toMatchObject([{ what: '4 letters and symbols' }]);
  });
});
