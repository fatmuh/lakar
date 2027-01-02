// v26 (spec-import-exact): mapping of the new visual properties to CSS, and the choice of document font files.
import { describe, expect, it } from 'vitest';
import type { DocumentFonts, ResolvedBoardNode } from '@lakar/schema';
import {
  boxPaintDecls, clipPathCss, codeTextFillDecls, documentFaces, documentFamily, effectDecls, fillLayerCss, fontFaceInit, fontFamilyCss, runPaint, fontRequests, maskDecls,
  strokeOverlayDecls, textDecls, textRunDecls, uncoveredGlyphs, usedFaces,
} from './index.js';

const css = (d: readonly (readonly [string, string])[]) => Object.fromEntries(d);
const stops = [{ offset: 0, color: '#000000' }, { offset: 1, color: '#FFFFFF' }];
const linear = (extra: object = {}) => ({ type: 'linear', angle: 90, stops, ...extra });
const LINEAR = 'linear-gradient(90deg, #000000 0%, #FFFFFF 100%)';

describe('v26 effects', () => {
  it('filters follow the node blur in order; shape shadows stay in front', () => {
    const e = { blur: 4, filters: [{ type: 'brightness', value: 1.2 }, { type: 'hueRotate', value: -40 }, { type: 'dropShadow', x: 0, y: 2, blur: 4, color: '#00000080' }] };
    expect(css(effectDecls(e)).filter).toBe('blur(2px) brightness(1.2) hue-rotate(-40deg) drop-shadow(0px 2px 4px #00000080)');
    expect(css(effectDecls(e, 0, ['drop-shadow(a)'])).filter).toMatch(/^drop-shadow\(a\) blur\(2px\) /);
  });

  it('backdrop filters follow the backdrop blur', () => {
    expect(css(effectDecls({ backdropBlur: 24, backdropFilters: [{ type: 'saturate', value: 1.8 }] }))['backdrop-filter']).toBe('blur(12px) saturate(1.8)');
  });

  it('the matrix comes after rotation and flip, with its own origin', () => {
    const matrix = [1, 0, 0.2, 1, 0, 0];
    expect(css(effectDecls({ rotation: 30, flipX: true, transform: { matrix } }))).toMatchObject({ transform: 'rotate(30deg) scale(-1, 1) matrix(1, 0, 0.2, 1, 0, 0)', 'transform-origin': '50% 50%' });
    expect(css(effectDecls({ transform: { matrix, origin: [0, { pct: 1 }] } }))['transform-origin']).toBe('0 100%');
    expect(css(effectDecls({ transform: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -0.01, 0, 0, 0, 1] } })).transform).toMatch(/^matrix3d\(/);
  });

  it('clip shapes mix pixels and fractions of the box', () => {
    expect(clipPathCss({ type: 'inset', top: 0, right: { pct: 0.5 }, bottom: 0, left: 4, radius: 8 })).toBe('inset(0 50% 0 4px round 8px)');
    expect(clipPathCss({ type: 'ellipse', radius: [{ pct: 0.4 }, 20] })).toBe('ellipse(40% 20px at 50% 50%)');
    expect(clipPathCss({ type: 'polygon', rule: 'evenodd', points: [[0, 0], [{ pct: 1 }, 0], [{ pct: 0.5 }, { pct: 1.2 }]] })).toBe('polygon(evenodd, 0 0, 100% 0, 50% 120%)');
    expect(clipPathCss({ type: 'path', d: 'M0 0\nL10 0 L10 10 Z' })).toBe('path("M0 0 L10 0 L10 10 Z")');
  });

  it('two mask layers with intersect', () => {
    expect(css(maskDecls({ layers: [linear(), linear({ placement: { size: [20, { pct: 1 }], position: [{ pct: 0.5 }, 0], repeat: 'x' } })], composite: 'intersect' }))).toEqual({
      'mask-image': `${LINEAR}, ${LINEAR}`,
      'mask-position': '0 0, 50% 0',
      'mask-size': '100% 100%, 20px 100%',
      'mask-repeat': 'no-repeat, repeat-x',
      'mask-composite': 'intersect',
    });
  });

  it('a layer without v26 properties gets no new declarations', () => {
    expect(effectDecls({ opacity: 0.5 })).toEqual([['opacity', '0.5']]);
    expect(fillLayerCss(linear(), '/assets/')).toBe(LINEAR);
  });
});

describe('v26 fills and strokes', () => {
  it('gradient tiles and placed images use CSS background size, position and repeat', () => {
    expect(fillLayerCss(linear({ placement: { size: [24, 24], repeat: 'both' } }), '/a/')).toBe(`${LINEAR} 0 0 / 24px 24px repeat`);
    expect(fillLayerCss({ type: 'image', assetId: 'x', fit: 'cover', placement: { position: [{ pct: 0.3 }, 0] } } as never, '/a/')).toBe('url("/a/x") 30% 0 / cover no-repeat');
    expect(fillLayerCss(linear({ repeating: true, space: 'oklab' }), '/a/')).toBe('repeating-linear-gradient(90deg in oklab, #000000 0%, #FFFFFF 100%)');
    expect(fillLayerCss({ type: 'radial', radius: [0.4, 1.1], center: [0.5, 1.2], stops } as never, '/a/')).toMatch(/^radial-gradient\(40% 110% at 50% 120%, /);
  });

  it('dashed lines: inside as a border, outside as an outline that no clipping cuts', () => {
    const stroke = { color: '#2563EB', width: 2, align: 'inside' as const, style: 'dashed' as const };
    expect(css(strokeOverlayDecls(stroke, undefined) ?? [])).toMatchObject({ inset: '0' });
    expect(JSON.stringify(strokeOverlayDecls(stroke, undefined))).toContain('2px dashed #2563EB');
    expect(css(boxPaintDecls({ stroke: { ...stroke, align: 'outside' } }, undefined))).toEqual({ outline: '2px dashed #2563EB', 'outline-offset': '0' });
    expect(strokeOverlayDecls({ ...stroke, align: 'outside' }, undefined)).toBeUndefined();
    // One side only: past the edge, or wholly inside when the box clips.
    const bottom = { ...stroke, align: 'outside' as const, sides: ['bottom' as const] };
    expect(css(strokeOverlayDecls(bottom, undefined) ?? [])).toMatchObject({ inset: '-2px' });
    expect(css(strokeOverlayDecls(bottom, undefined, true) ?? [])).toMatchObject({ inset: '0', 'border-bottom': '2px dashed #2563EB' });
  });
});

describe('v26 text', () => {
  it('a highlight without its own paint keeps the gradient of the text', () => {
    const text = { fills: [linear()] };
    expect(runPaint({ background: '#FFFF00' }, text)).toEqual({ background: '#FFFF00', fills: text.fills });
    expect(runPaint({ background: '#FFFF00', color: '#000000' }, text)).toEqual({ background: '#FFFF00', color: '#000000' });
    expect(runPaint({}, text)).toEqual({});
  });

  it('font names that are not plain identifiers are quoted in code', () => {
    expect(['Inter', 'Inter.var', '42dot', 'Proxima+Nova', 'Site Sans', 'a"b'].map((v) => fontFamilyCss(v))).toEqual(['Inter', '"Inter.var"', '"42dot"', '"Proxima+Nova"', '"Site Sans"', '"a\\"b"']);
  });

  it('line breaks and invisible characters never count as missing glyphs', () => {
    const board = { type: 'board', id: 'B', children: [{ type: 'text', id: 'T', content: 'Hello\nyou\u200B\u00A0\u00E9', size: 10, family: 'Site Sans' }] } as unknown as ResolvedBoardNode;
    const { faces } = documentFaces(fontRequests(board), { 'Site Sans': { license: 'check', faces: [{ assetId: 'a'.repeat(64), format: 'woff2', weight: 400, style: 'normal', unicodeRange: 'U+20-7E' }] } } as never, '/assets/');
    expect(uncoveredGlyphs(board, faces).map((g) => g.char)).toEqual(['\u00E9']);
  });

  const t = { content: 'abc', size: 16 };
  it('gradient text is clipped to the glyphs; empty fills keep the colour', () => {
    const fills = [linear()];
    expect(css(codeTextFillDecls({ fills }).decls)).toEqual({ background: LINEAR, '-webkit-background-clip': 'text', 'background-clip': 'text', color: 'transparent' });
    const shadows = [{ x: 0, y: 1, blur: 2, color: '#000000' }];
    expect(css(textDecls({ ...t, fills, shadows }, '"X"'))).not.toHaveProperty('text-shadow');
    expect(css(textDecls({ ...t, fills: [], color: '#FF0000', shadows }, '"X"'))).toMatchObject({ color: '#FF0000', 'text-shadow': expect.any(String) });
    expect(css(textDecls({ ...t, color: '#FF0000', fills: [{ type: 'solid', color: '#00FF00' }] }, '"X"')).color).toBe('#00FF00');
  });

  it('a run background follows every line; a shift moves the baseline up', () => {
    expect(css(textRunDecls({ background: '#FFFF00', backgroundPadding: [0, 4], backgroundRadius: 2, baselineShift: 4 }, undefined))).toEqual({
      'background-color': '#FFFF00', padding: '0px 4px', 'border-radius': '2px', '-webkit-box-decoration-break': 'clone', 'box-decoration-break': 'clone', 'vertical-align': '4px',
    });
  });

  it('line limit, balanced lines, letter outline and font settings', () => {
    expect(css(textDecls({ ...t, width: 100, maxLines: 2, wrapStyle: 'balance', textStroke: { color: '#000000', width: 1 }, features: { ss01: 1 }, variations: { opsz: 32 } }, '"X"'))).toMatchObject({
      '-webkit-line-clamp': '2', overflow: 'hidden', 'text-wrap': 'balance', '-webkit-text-stroke': '1px #000000', 'font-feature-settings': '"ss01" 1', 'font-variation-settings': '"opsz" 32',
    });
  });
});

describe('v26 document fonts', () => {
  const face = (id: string, weight: number | [number, number], style: 'normal' | 'italic' = 'normal', unicodeRange?: string) => ({ assetId: id.repeat(64), format: 'woff2' as const, weight, style, ...(unicodeRange ? { unicodeRange } : {}) });
  const fonts = (...faces: ReturnType<typeof face>[]): DocumentFonts => ({ 'Site Sans': { license: 'check', faces } });
  const ask = (weight: number, style: 'normal' | 'italic' = 'normal', family = 'site sans') => [{ family, weight, style }];
  const picked = (f: DocumentFonts, weight: number, style: 'normal' | 'italic' = 'normal') => documentFaces(ask(weight, style), f, '/assets/').faces.map((x) => x.url[8]).join('');

  it('a variable range covers any weight in it', () => {
    const { faces, rest } = documentFaces(ask(510), fonts(face('a', [200, 800])), '/assets/');
    expect(rest).toEqual([]);
    expect(faces).toMatchObject([{ weight: 510, url: `/assets/${'a'.repeat(64)}` }]);
    expect(fontFaceInit(faces[0]!).descriptors).toMatchObject({ weight: '200 800', style: 'normal' });
  });

  it.each([
    [700, 'b', 'heavier wins above 500'],
    [450, 'b', '400 to 500 tries up to 500 first'],
    [300, 'a', 'lighter wins below 400'],
    [900, 'c', 'falls back to the heaviest'],
  ])('CSS weight matching: %i picks %s (%s)', (weight, want) => {
    const f = fonts(face('a', 200), face('b', weight === 700 ? 800 : 500), face('c', weight === 900 ? 600 : 400));
    expect(picked(f, weight)).toBe(want);
  });

  it('style is matched before weight, and every slice of the weight is kept', () => {
    expect(picked(fonts(face('a', 400), face('b', 900, 'italic')), 400, 'italic')).toBe('b');
    expect(picked(fonts(face('a', 400, 'normal', 'U+0-FF'), face('b', 400, 'normal', 'U+100-1FF')), 700)).toBe('ab');
  });

  it('the CSS name is unique per file content; other families are left to the registry', () => {
    const a = documentFamily(fonts(face('a', 400)), 'Site Sans');
    expect(a).toMatch(/^Site Sans /);
    expect(documentFamily(fonts(face('b', 400)), 'Site Sans')).not.toBe(a);
    expect(documentFamily(fonts(face('a', 400)), 'Inter')).toBe('Inter');
    expect(documentFaces(ask(400, 'normal', 'Inter'), fonts(face('a', 400)), '/assets/').rest).toHaveLength(1);
  });

  it('runs ask for their own variants, and slices no character needs are not loaded', () => {
    const board = { type: 'board', id: 'B', children: [{ type: 'text', id: 'T', content: 'ab é', size: 10, family: 'Site Sans', runs: [{ start: 0, length: 1, style: { weight: 700 } }] }] } as unknown as ResolvedBoardNode;
    const requests = fontRequests(board);
    expect(requests.map((r) => r.weight)).toEqual([400, 700]);
    const { faces } = documentFaces(requests, fonts(face('a', [100, 900], 'normal', 'U+20-7F'), face('b', [100, 900], 'normal', 'U+80-FF'), face('c', [100, 900], 'normal', 'U+400-4FF')), '/assets/');
    expect(usedFaces(board, faces).map((f) => `${f.weight}${f.url[8]}`)).toEqual(['400a', '400b', '700a']);
    expect(uncoveredGlyphs(board, faces)).toEqual([]);
  });
});
