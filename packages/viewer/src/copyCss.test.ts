import { describe, expect, it } from 'vitest';
import { documentFamily } from '@lakar/render';
import { realFontNames, rgbToHex, tidyCss } from './copyCss.js';

it("a file's own font is copied under its real name", () => {
  const fonts = { 'Site Sans': { license: 'check' as const, faces: [{ assetId: 'a'.repeat(64), format: 'woff2' as const, weight: 400, style: 'normal' as const }] } };
  const shown = documentFamily(fonts, 'Site Sans');
  expect(shown).not.toBe('Site Sans');
  expect(realFontNames(`font-family: "${shown}", sans-serif;`, fonts)).toBe('font-family: "Site Sans", sans-serif;');
  expect(realFontNames('font-family: Inter;', undefined)).toBe('font-family: Inter;');
});

describe('tidyCss', () => {
  it('solid fill becomes a hex color, technical declarations dropped', () => {
    const css = 'position: absolute; background: linear-gradient(rgb(239, 68, 68), rgb(239, 68, 68)); border-radius: 12px; box-sizing: border-box; margin: 0px; left: 40px; flex: 0 0 auto; width: 120px;';
    expect(tidyCss('Card', css)).toBe('/* Card */\nposition: absolute;\nbackground: #EF4444;\nborder-radius: 12px;\nleft: 40px;\nwidth: 120px;\n');
  });
  it('rgba → hex beralfa; gradien sungguhan dipertahankan', () => {
    expect(rgbToHex('rgba(0, 0, 0, 0.5)')).toBe('#00000080');
    expect(tidyCss('G', 'background: linear-gradient(90deg, rgb(255, 0, 0), rgb(0, 0, 255))')).toContain('linear-gradient(90deg, #FF0000, #0000FF)');
  });
});
