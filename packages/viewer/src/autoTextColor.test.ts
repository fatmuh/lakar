import { describe, expect, it } from 'vitest';
import { DARK_INK, gradientColor, inkFor, LIGHT_INK, parseRgb } from './autoTextColor.js';

describe('automatic text color from the background', () => {
  it('parseRgb reads rgb/rgba from getComputedStyle', () => {
    expect(parseRgb('rgb(30, 30, 30)')).toEqual([30, 30, 30, 1]);
    expect(parseRgb('rgba(0, 0, 0, 0)')).toEqual([0, 0, 0, 0]);
    expect(parseRgb('rgb(255 255 255 / 50%)')).toEqual([255, 255, 255, 0.5]);
    expect(parseRgb('transparent')).toBeUndefined();
  });

  it('dark background → white; light background → near black', () => {
    expect(inkFor([30, 30, 30])).toBe(LIGHT_INK);
    expect(inkFor([17, 24, 39])).toBe(LIGHT_INK);
    expect(inkFor([59, 130, 246])).toBe(LIGHT_INK);
    expect(inkFor([255, 255, 255])).toBe(DARK_INK);
    expect(inkFor([245, 245, 245])).toBe(DARK_INK);
    expect(inkFor([250, 204, 21])).toBe(DARK_INK);
  });
});

describe('gradientColor (fill Lakar = lapisan background-image)', () => {
  it('solid fill linear-gradient(c, c) → c; gradient → average of the first layer; no gradient → undefined', () => {
    expect(gradientColor('linear-gradient(rgb(30, 30, 30), rgb(30, 30, 30))')).toEqual([30, 30, 30, 1]);
    expect(gradientColor('linear-gradient(90deg, rgb(0, 0, 0) 0%, rgb(200, 100, 50) 100%), linear-gradient(rgb(255, 255, 255), rgb(255, 255, 255))')).toEqual([
      100, 50, 25, 1,
    ]);
    expect(gradientColor('none')).toBeUndefined();
    expect(gradientColor('url("a.png")')).toBeUndefined();
  });
});
