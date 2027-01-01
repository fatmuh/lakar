import { describe, expect, it } from 'vitest';
import { rgbToHex, tidyCss } from './copyCss.js';

describe('tidyCss', () => {
  it('fill solid jadi warna hex, deklarasi teknis dibuang', () => {
    const css = 'position: absolute; background: linear-gradient(rgb(239, 68, 68), rgb(239, 68, 68)); border-radius: 12px; box-sizing: border-box; margin: 0px; left: 40px; flex: 0 0 auto; width: 120px;';
    expect(tidyCss('Card', css)).toBe('/* Card */\nposition: absolute;\nbackground: #EF4444;\nborder-radius: 12px;\nleft: 40px;\nwidth: 120px;\n');
  });
  it('rgba → hex beralfa; gradien sungguhan dipertahankan', () => {
    expect(rgbToHex('rgba(0, 0, 0, 0.5)')).toBe('#00000080');
    expect(tidyCss('G', 'background: linear-gradient(90deg, rgb(255, 0, 0), rgb(0, 0, 255))')).toContain('linear-gradient(90deg, #FF0000, #0000FF)');
  });
});
