// Design panel model for v26 styles: what the fields show, and the ops they write.
import { describe, expect, it } from 'vitest';
import type { DesignTarget, Raw } from './designModel.js';
import { addTextFill, CLIP_PRESETS, clipSummary, editFilter, editMask, editPlacement, editTransform, fileFont, fileFontWeights, formatBoxLength, formatFilter, highlightOf, is3d, licenseTip, MASK_START, maskSummary, parseBoxLength, parseFilter, parseMaxLines, parseScale, parseSkew, readTransform, removeFilter, removeFontOps, setHighlight, writeTransform } from './visualModel.js';

const t = (stored: Raw, resolved: Raw = stored): DesignTarget => ({ id: 'a', type: 'text', name: 'a', stored, resolved, parentLayout: 'column' });
const patch = (ops: unknown[]) => (ops[0] as { patch: Raw } | undefined)?.patch;

describe('filters', () => {
  it('amounts show as percent, degrees or pixels and read back the same', () => {
    expect([formatFilter('brightness', 1.2), formatFilter('hueRotate', -90), formatFilter('blur', 4)]).toEqual(['120%', '-90°', '4px']);
    expect([parseFilter('brightness', '120%'), parseFilter('brightness', '80'), parseFilter('hueRotate', '-90°'), parseFilter('blur', '4px')]).toEqual([1.2, 0.8, -90, 4]);
    expect([parseFilter('blur', '-1'), parseFilter('contrast', '-5%'), parseFilter('sepia', 'abc')]).toEqual([undefined, undefined, undefined]);
  });
  it('a new kind starts from its own default; removing the last filter removes the property', () => {
    const one = t({ filters: [{ type: 'brightness', value: 1.5 }] });
    expect(patch(editFilter([one], 'filters', 0, { value: 2 }))).toEqual({ filters: [{ type: 'brightness', value: 2 }] });
    expect(patch(editFilter([one], 'filters', 0, { type: 'dropShadow' }))!.filters).toEqual([{ type: 'dropShadow', x: 0, y: 4, blur: 6, color: '#00000040' }]);
    expect(patch(removeFilter([one], 'filters', 0))).toEqual({ filters: null });
    expect(editFilter([one], 'filters', 3, { value: 2 })).toEqual([]);
  });
});

describe('transform', () => {
  it('scale and skew give back exactly the same matrix', () => {
    for (const m of [[1.2, 0, 0, 0.5, 10, -4], [1, 0.2, 0.3, 1, 0, 0], [-1, 0, 0.5, 2, 0, 0], [0.8, 0.1, 0, 0.9, 3, 3]]) {
      const back = writeTransform(readTransform(m)!);
      back.forEach((n, i) => expect(n).toBeCloseTo(m[i]!, 5));
    }
    expect(readTransform([1, Math.tan(Math.PI / 18), 0, 1, 0, 0])).toMatchObject({ scaleX: 1, scaleY: 1, skewX: 0, skewY: expect.closeTo(10, 6) });
  });
  it('turned, flattened and 3D matrices are not shown as scale and skew, and an edit leaves them alone', () => {
    const turned = [Math.cos(0.5), Math.sin(0.5), -Math.sin(0.5), Math.cos(0.5), 0, 0];
    const deep = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -0.002, 0, 0, 0, 1];
    for (const matrix of [turned, [0, 1, -1, 0, 0, 0], [1, 0, 0, 0, 0, 0], deep]) {
      expect(readTransform(matrix)).toBeUndefined();
      expect(editTransform([t({ transform: { matrix } })], { scaleX: 2 })).toEqual([]);
    }
    expect([is3d({ matrix: deep }), is3d({ matrix: turned })]).toEqual([true, false]);
  });
  it('one value changes, the rest and the origin stay', () => {
    expect(patch(editTransform([t({ transform: { matrix: [2, 0, 0, 3, 5, 6], origin: [0, 0] } })], { scaleX: 1.5 }))).toEqual({ transform: { matrix: [1.5, 0, 0, 3, 5, 6], origin: [0, 0] } });
    expect([parseScale('150%'), parseScale('0'), parseSkew('12°'), parseSkew('90')]).toEqual([1.5, undefined, 12, undefined]);
  });
});

describe('mask and clip shape', () => {
  it('summaries say what the layer has', () => {
    expect(maskSummary(MASK_START)).toBe('Linear gradient');
    expect(maskSummary({ layers: [{}, {}] })).toBe('2 layers');
    expect([clipSummary(CLIP_PRESETS.ellipse.value), clipSummary(CLIP_PRESETS.diamond.value), clipSummary({ type: 'path', d: 'M0 0' })]).toEqual(['Ellipse', 'Polygon, 4 points', 'Custom shape']);
  });
  it('only a mask with one layer can be edited', () => {
    const edit = (l: Raw) => ({ ...l, angle: 90 });
    expect(patch(editMask([t({ mask: { ...MASK_START, composite: 'add' } })], edit))).toMatchObject({ mask: { composite: 'add', layers: [{ angle: 90 }] } });
    expect(editMask([t({ mask: { layers: [{}, {}] } })], edit)).toEqual([]);
  });
});

describe('fill position and size', () => {
  it('pixels, percent and auto', () => {
    expect([24, { pct: 0.3 }, 'auto', undefined].map(formatBoxLength)).toEqual(['24', '30%', 'Auto', '']);
    expect([parseBoxLength('24px'), parseBoxLength('30%'), parseBoxLength('-5'), parseBoxLength(''), parseBoxLength('auto', true)]).toEqual([24, { pct: 0.3 }, -5, null, 'auto']);
    expect([parseBoxLength('-5', true), parseBoxLength('auto'), parseBoxLength('x')]).toEqual([undefined, undefined, undefined]);
  });
  it('an emptied field goes back to the default and an empty placement disappears', () => {
    const fill = { type: 'linear', angle: 0 };
    const sized = editPlacement(fill, { size: [0, 24] });
    expect(sized).toEqual({ ...fill, placement: { size: [24, 'auto'] } });
    expect(editPlacement(sized, { position: [1, { pct: 0.5 }], repeat: 'x' })).toEqual({ ...fill, placement: { size: [24, 'auto'], position: [0, { pct: 0.5 }], repeat: 'x' } });
    expect(editPlacement(sized, { size: [0, null] })).toEqual(fill);
    // A picture that keeps its proportions is centred by default, so 0 is a real choice there.
    const photo = { type: 'image', fit: 'cover', placement: { position: [{ pct: 0.3 }, 0] } };
    expect(editPlacement(photo, { position: [0, 0] })).toEqual({ ...photo, placement: { position: [0, 0] } });
    expect(editPlacement({ type: 'image', fit: 'cover' }, { position: [0, 10] })).toMatchObject({ placement: { position: [10, { pct: 0.5 }] } });
    expect(editPlacement({ type: 'image', fit: 'cover', placement: { position: [10, { pct: 0.5 }] } }, { position: [0, null] })).toEqual({ type: 'image', fit: 'cover' });
  });
});

describe('text', () => {
  it('the first fill is a gradient that starts in the text color, tokens included', () => {
    const color = { $token: 'colors.ink' };
    expect(patch(addTextFill([t({ color }, { color: '#112233' })]))).toMatchObject({ fills: [{ type: 'linear', stops: [{ offset: 0, color }, { offset: 1, color: '#3B82F6' }] }] });
  });
  it('highlight goes behind the whole text and keeps the styles of each range', () => {
    const bold = { start: 2, length: 3, style: { weight: 700 } };
    const all = patch(setHighlight([t({ content: 'Hi there', runs: [bold] })], '#FDE68A'))!;
    expect(all.runs).toEqual([
      { start: 0, length: 2, style: { background: '#FDE68A' } },
      { start: 2, length: 3, style: { weight: 700, background: '#FDE68A' } },
      { start: 5, length: 3, style: { background: '#FDE68A' } },
    ]);
    expect(highlightOf(all)).toBe('#FDE68A');
    expect(patch(setHighlight([t({ content: 'Hi there', ...all })], null))).toEqual({ runs: [bold] });
  });
  it('an existing highlight only changes color; removing it also removes its padding and radius', () => {
    const runs = [{ start: 0, length: 2, style: { background: '#000000', backgroundPadding: [2, 4], backgroundRadius: 4 } }];
    expect(patch(setHighlight([t({ content: 'Hi there', runs })], '#FFFFFF'))!.runs).toEqual([{ ...runs[0], style: { ...runs[0]!.style, background: '#FFFFFF' } }]);
    expect(patch(setHighlight([t({ content: 'Hi there', runs })], null))).toEqual({ runs: null });
    expect(setHighlight([t({ content: '' })], '#FFFFFF')).toEqual([]);
  });
  it('max lines: a whole number, or empty for no limit', () => {
    expect([parseMaxLines('2'), parseMaxLines(''), parseMaxLines('0'), parseMaxLines('x')]).toEqual([2, null, undefined, undefined]);
  });
});

describe('fonts of the file', () => {
  const face = (weight: number | [number, number]) => ({ assetId: 'a'.repeat(64), format: 'woff2' as const, weight, style: 'normal' as const });
  it('weights: a range for variable fonts, a list for the rest; names ignore case', () => {
    expect(fileFontWeights({ license: 'open', faces: [face([200, 800])] })).toEqual({ range: [200, 800] });
    expect(fileFontWeights({ license: 'open', faces: [face(700), face(400), face(400)] })).toEqual({ list: [400, 700] });
    expect(fileFont({ 'Site Sans': { license: 'open', faces: [face(400)] } }, 'site sans')?.[0]).toBe('Site Sans');
  });
  it('the license note names the site it came from', () => {
    expect(licenseTip({ license: 'check', source: 'example.com', faces: [] })).toBe('This font came from example.com. Make sure you’re allowed to use it.');
    expect(licenseTip({ license: 'check', faces: [] })).toMatch(/^This font was added to this file\./);
  });
});

describe('removing a font of the file', () => {
  const doc = (children: unknown[], tokens = {}) => ({ tokens, pages: [{ id: 'P', name: 'P', children: [{ type: 'board', id: 'B', children }] }] }) as never;
  const installed = [{ family: 'Inter', weights: [400, 500, 700] }];
  it('moves text, ranges, and instance overrides to an installed font in the same step', () => {
    const ops = removeFontOps(
      doc([
        { type: 'text', id: 'a', content: 'abc', family: 'site sans', weight: 510, runs: [{ start: 0, length: 1, style: { weight: 800 } }] },
        { type: 'text', id: 'b', content: 'abc', family: 'Other', runs: [{ start: 0, length: 1, style: { family: 'Site Sans' } }] },
        { type: 'instance', id: 'c', overrides: { x: { family: 'Site Sans', color: '#000000' } } },
        { type: 'text', id: 'd', content: 'abc' },
      ], { 'font.sans': { type: 'fontFamily', value: 'Site Sans', modes: { Dark: 'Lora' } }, size: { type: 'fontSize', value: 12 } }),
      'Site Sans',
      installed,
    );
    expect(ops).toEqual([
      { op: 'setTokens', tokens: { 'font.sans': { type: 'fontFamily', value: 'Inter', modes: { Dark: 'Lora' } } } },
      { op: 'update', id: 'a', patch: { family: 'Inter', weight: 500, runs: [{ start: 0, length: 1, style: { weight: 700 } }] } },
      { op: 'update', id: 'b', patch: { runs: [{ start: 0, length: 1, style: { family: 'Inter' } }] } },
      { op: 'update', id: 'c', patch: { overrides: { x: { family: 'Inter', color: '#000000' } } } },
      { op: 'setFonts', fonts: { 'Site Sans': null } },
    ]);
  });
  it('keeps the name when the same font is installed', () => {
    expect(removeFontOps(doc([{ type: 'text', id: 'a', content: 'a', family: 'Inter', weight: 510 }]), 'Inter', installed)[0]).toEqual({ op: 'update', id: 'a', patch: { weight: 500 } });
  });
});
