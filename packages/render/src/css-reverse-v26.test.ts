// CSS as browsers compute it → the v26 values of the document (plan-import-exact-reader). What has no equivalent gives
// undefined, so the importer can report it.
import { describe, expect, it } from 'vitest';
import { boxLengthFromCss, clipPathFromCss, filtersFromCss, fontSettingsFromCss, fullGradientFromCss, maskFromCss, placedGradientFromCss, placementFromCss, transformFromCss } from './css-reverse.js';

const box = { w: 200, h: 100 };
const stops = (v: { stops: { offset: number }[] } | undefined) => v?.stops.map((s) => s.offset);

describe('lengths and placement', () => {
  it('keeps px and percent apart and adds up mixed values', () => {
    expect(boxLengthFromCss('12px', 200)).toBe(12);
    expect(boxLengthFromCss('50%', 200)).toEqual({ pct: 0.5 });
    expect(boxLengthFromCss('calc(50% - 10px)', 200)).toBe(90);
    expect(boxLengthFromCss('2em', 200)).toBeUndefined();
  });

  it('background size, position and repeat', () => {
    expect(placementFromCss('40px 20px', '10px 5px', 'no-repeat', box)).toEqual({ size: [40, 20], position: [10, 5], repeat: 'none' });
    expect(placementFromCss('auto', '0% 0%', 'repeat', box)).toEqual({ repeat: 'both' });
    expect(placementFromCss('50% auto', '100% 50%', 'repeat-x', box)).toEqual({ size: [{ pct: 0.5 }, 'auto'], position: [{ pct: 1 }, { pct: 0.5 }], repeat: 'x' });
    expect(placementFromCss('2em', '0% 0%', 'repeat', box)).toBeUndefined();
  });

  it('a distance from the far edge counts the size of the tile', () => {
    expect(placementFromCss('40px 20px', 'right 10px top 5px', 'no-repeat', box)?.position).toEqual([150, 5]);
    expect(placementFromCss('auto', 'calc(100% - 10px) 0px', 'no-repeat', box, { w: 50, h: 50 })?.position).toEqual([140, 0]);
    expect(placementFromCss('40px auto', '0px calc(100% - 10px)', 'no-repeat', box, { w: 80, h: 40 })?.position).toEqual([0, 70]);
    expect(placementFromCss('contain', 'calc(100% - 10px) 0px', 'no-repeat', box, { w: 50, h: 50 })?.position).toEqual([90, 0]);
  });
});

describe('gradients', () => {
  it('px stops, stops outside 0–1, repeating and color space', () => {
    expect(fullGradientFromCss('linear-gradient(90deg, rgb(255, 0, 0) 20px, rgb(0, 0, 255) 300px)', box)).toMatchObject({ type: 'linear', angle: 90, stops: [{ offset: 0.1, color: '#FF0000' }, { offset: 1.5, color: '#0000FF' }] });
    expect(stops(fullGradientFromCss('linear-gradient(90deg, rgb(0, 0, 0) -50%, rgb(9, 9, 9) 100%)', box))).toEqual([-0.5, 1]);
    expect(fullGradientFromCss('repeating-linear-gradient(90deg, rgb(0, 0, 0) 0px, rgb(9, 9, 9) 20px)', box)).toMatchObject({ repeating: true });
    expect(fullGradientFromCss('linear-gradient(90deg in oklab, rgb(0, 0, 0), rgb(9, 9, 9))', box)).toMatchObject({ space: 'oklab' });
  });

  it('radial with its size and centre, conic with its angle', () => {
    expect(fullGradientFromCss('radial-gradient(circle 50px at 0px 0px, rgb(0, 0, 0), rgb(9, 9, 9))', box)).toMatchObject({ type: 'radial', center: [0, 0], radius: [0.25, 0.5] });
    expect(fullGradientFromCss('conic-gradient(from 45deg at 50% 50%, rgb(0, 0, 0), rgb(9, 9, 9) 180deg)', box)).toMatchObject({ type: 'conic', angle: 45 });
    expect(fullGradientFromCss('paint(houdini)', box)).toBeUndefined();
  });

  it('a pattern tile is measured by the tile, a full-size layer needs no placement', () => {
    expect(placedGradientFromCss('linear-gradient(90deg, rgb(0, 0, 0) 5px, rgb(9, 9, 9) 10px)', '10px 10px', '0% 0%', 'repeat', box)).toMatchObject({ placement: { size: [10, 10], repeat: 'both' }, stops: [{ offset: 0.5 }, { offset: 1 }] });
    expect(placedGradientFromCss('linear-gradient(90deg, rgb(0, 0, 0), rgb(9, 9, 9))', 'auto', '0% 0%', 'repeat', box)).not.toHaveProperty('placement');
  });
});

describe('effects', () => {
  it('filters keep their order; a leading blur is the node blur; url() has no equivalent', () => {
    expect(filtersFromCss('none')).toEqual({ filters: [] });
    expect(filtersFromCss('blur(4px) grayscale(1)')).toEqual({ blur: 8, filters: [{ type: 'grayscale', value: 1 }] });
    expect(filtersFromCss('brightness(0.8) drop-shadow(rgba(0, 0, 0, 0.4) 0px 4px 6px)')?.filters).toEqual([{ type: 'brightness', value: 0.8 }, { type: 'dropShadow', x: 0, y: 4, blur: 6, color: '#00000066' }]);
    expect(filtersFromCss('url("#f")')).toBeUndefined();
  });

  it('clip shapes', () => {
    expect(clipPathFromCss('polygon(0px 0px, 100% 0px, 50% 100%)', box)).toEqual({ type: 'polygon', points: [[0, 0], [{ pct: 1 }, 0], [{ pct: 0.5 }, { pct: 1 }]] });
    expect(clipPathFromCss('inset(10px 20px)', box)).toMatchObject({ type: 'inset' });
    expect(clipPathFromCss('circle(40px at 50% 50%)', box)).toMatchObject({ type: 'ellipse', radius: [40, 40] });
    expect(clipPathFromCss('url("#c")', box)).toBeUndefined();
  });

  it('masks: gradients, pictures through the callback, one way of combining', () => {
    const fade = 'linear-gradient(90deg, rgb(0, 0, 0), rgba(0, 0, 0, 0))';
    expect(maskFromCss({ image: fade }, box, () => undefined)).toMatchObject({ layers: [{ type: 'linear', angle: 90 }] });
    expect(maskFromCss({ image: 'url("data:x")', size: '10px 10px' }, box, (_l, size) => ({ picture: size }))).toEqual({ layers: [{ picture: '10px 10px' }] });
    expect(maskFromCss({ image: 'url("data:x")' }, box, () => undefined)).toBeUndefined();
    // Framer writes its icon masks as `url(…), none`.
    expect(maskFromCss({ image: 'url("data:x"), none', size: 'auto, auto', repeat: 'no-repeat, repeat', composite: 'add, add' }, box, (_l, _s, _p, repeat) => ({ repeat }))).toEqual({ layers: [{ repeat: 'no-repeat' }] });
    expect(maskFromCss({ image: 'url("data:x"), none', composite: 'intersect, add' }, box, () => ({ kept: true }))).toBeUndefined();
    expect(maskFromCss({ image: `${fade}, ${fade}, ${fade}`, composite: 'add, intersect' }, box, () => undefined)).toBeUndefined();
  });

  it('transforms: shift, turn and everything else', () => {
    expect(transformFromCss('none', undefined, box)).toEqual({});
    expect(transformFromCss('matrix(1, 0, 0, 1, 8, 6)', '100px 50px', box)).toEqual({ move: [8, 6] });
    expect(transformFromCss('matrix(0, 1, -1, 0, 0, 0)', '100px 50px', box)).toMatchObject({ rotation: 90 });
    expect(transformFromCss('matrix(0.8, 0, 0, 0.8, 0, 0)', '0px 0px', box)).toMatchObject({ transform: { matrix: [0.8, 0, 0, 0.8, 0, 0], origin: [0, 0] } });
    expect(transformFromCss('matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)', '100px 50px', box)?.transform?.matrix).toHaveLength(16);
    expect(transformFromCss('rotate(10deg)', '100px 50px', box)).toBeUndefined();
  });

  it('font features and axes', () => {
    expect(fontSettingsFromCss('"tnum", "ss01" 2, "liga" off')).toEqual({ tnum: 1, ss01: 2, liga: 0 });
    expect(fontSettingsFromCss('"wght" 530, "SOFT" 40', ['wght'])).toEqual({ SOFT: 40 });
    expect(fontSettingsFromCss('normal')).toBeUndefined();
  });
});
