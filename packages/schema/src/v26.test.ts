// Schema v26 (spec-import-exact): real web page properties, document fonts and richer typed animations.
import { describe, expect, it } from 'vitest';
import { DocumentFonts, KeyframesDef, LakarDocument, LayerAnimation, NodeInput, SCHEMA_VERSION } from './index.js';

const sha = 'a'.repeat(64);
const stops = [{ offset: -0.2, color: '#000000' }, { offset: 1.3, color: '#FFFFFF00' }];
const ok = (v: unknown) => NodeInput.safeParse(v).success;
const rect = (extra: object) => ({ type: 'rect', name: 'R', width: 10, height: 10, ...extra });
const text = (extra: object) => ({ type: 'text', name: 'T', content: 'abc', size: 12, ...extra });

describe('schema v26', () => {
  it.each([
    ['filter berurutan', rect({ filters: [{ type: 'brightness', value: 1.2 }, { type: 'hueRotate', value: -40 }, { type: 'dropShadow', x: 0, y: 2, blur: 4, color: '#00000080' }], backdropFilters: [{ type: 'saturate', value: 1.8 }] })],
    ['inset clip mixing px and fractions', rect({ clipPath: { type: 'inset', top: 0, right: { pct: 0.5 }, bottom: 0, left: 4, radius: 8 } })],
    ['potongan poligon', rect({ clipPath: { type: 'polygon', points: [[0, 0], [{ pct: 1 }, 0], [{ pct: 0.5 }, { pct: 1.2 }]] } })],
    ['mask berlapis', rect({ mask: { layers: [{ type: 'linear', angle: 90, stops }, { type: 'image', assetId: sha, fit: 'contain' }], composite: 'intersect' } })],
    ['2D and 3D transform', rect({ transform: { matrix: [1, 0, 0.2, 1, 0, 0], origin: [0, { pct: 1 }] } })],
    ['repeating gradient with a tile size', rect({ fills: [{ type: 'radial', radius: [0.5, 1.5], center: [0.5, 1.2], stops, repeating: true, space: 'oklab', placement: { size: [24, 24], position: [{ pct: 0.5 }, 0], repeat: 'both' } }] })],
    ['dashed line', rect({ stroke: { color: '#000000', width: 1, align: 'inside', style: 'dashed' } })],
    ['gradient text, variable weight and range background', text({ weight: 510, fills: [{ type: 'linear', angle: 90, stops }], wrapStyle: 'balance', maxLines: 2, features: { ss01: 1 }, variations: { opsz: 32 }, textStroke: { color: '#000000', width: 1 }, runs: [{ start: 0, length: 2, style: { background: '#FFFF00', backgroundPadding: [0, 4], backgroundRadius: 2, baselineShift: 4 } }] })],
  ])('sah: %s', (_n, v) => expect(ok(v)).toBe(true));

  it.each([
    ['filter CSS mentah', rect({ filters: ['blur(2px)'] })],
    ['polygon with two points', rect({ clipPath: { type: 'polygon', points: [[0, 0], [1, 1]] } })],
    ['clip path containing url()', rect({ clipPath: { type: 'path', d: 'url(#x)' } })],
    ['empty mask', rect({ mask: { layers: [] } })],
    ['9-number matrix', rect({ transform: { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1] } })],
    ['bad feature tag', text({ features: { 'ss01"; color': 1 } })],
  ])('refused: %s', (_n, v) => expect(ok(v)).toBe(false));

  it('document fonts: weight range, license and names without CSS characters', () => {
    const face = { assetId: sha, format: 'woff2', weight: [200, 800], style: 'normal', unicodeRange: 'U+0000-00FF, U+4??', sizeAdjust: 1.07 };
    expect(DocumentFonts.safeParse({ 'Site Sans': { faces: [face], license: 'check', source: 'example.com' } }).success).toBe(true);
    expect(DocumentFonts.safeParse({ 'x"; }': { faces: [face], license: 'check' } }).success).toBe(false);
    expect(DocumentFonts.safeParse({ X: { faces: [{ ...face, unicodeRange: 'U+0; src: url(x)' }], license: 'open' } }).success).toBe(false);
    expect(LakarDocument.safeParse({ schemaVersion: SCHEMA_VERSION, id: 'Dddddddd', rev: 0, pages: [{ id: 'Pppppppp', name: 'P', children: [] }], fonts: { X: { faces: [face], license: 'open' } } }).success).toBe(true);
  });

  it('keyframes: new properties and per-step easing', () => {
    expect(
      KeyframesDef.safeParse({
        steps: [
          { offset: 0, easing: { cubicBezier: [0.2, 0, 0, 1] }, props: { blur: 8, fill: '#FF0000', shadows: [], clip: [0, { pct: 1 }, 0, 0], trim: [0, 0], skew: [4, 0] } },
          { offset: 1, props: { blur: 0, fill: '#00FF00', width: 200, radius: 12, trim: [0, 1], fillPosition: [{ pct: 1 }, 0] } },
        ],
      }).success,
    ).toBe(true);
    expect(KeyframesDef.safeParse({ steps: [{ offset: 0, props: { fill: 'red' } }] }).success).toBe(false);
  });

  it.each([
    ['hover that returns smoothly from an ancestor', { keyframesRef: 'x', trigger: 'hover', revert: true, hoverUp: 2 }, true],
    ['gulir', { keyframesRef: 'x', trigger: 'scroll', scroll: { source: 'view', range: [0, 0.4] } }, true],
    ['kursor', { keyframesRef: 'x', trigger: 'pointer', pointer: { axis: 'x', area: 'board', smoothMs: 120 }, composition: 'add' }, true],
    ['pointer without an axis', { keyframesRef: 'x', trigger: 'pointer' }, false],
    ['scroll settings on load', { keyframesRef: 'x', trigger: 'load', scroll: {} }, false],
    ['revert without hover', { keyframesRef: 'x', revert: true }, false],
  ])('pemicu: %s', (_n, v, good) => expect(LayerAnimation.safeParse(v).success).toBe(good));
});
