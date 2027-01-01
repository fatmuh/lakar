import { describe, expect, it } from 'vitest';
import { docColors } from './docColors.js';

describe('docColors (On this page)', () => {
  it('fill, stop gradien, warna teks, stroke, shadow — unik (tanpa beda huruf), urut kemunculan, dibatasi', () => {
    const page = {
      children: [
        {
          fills: [{ type: 'solid', color: '#ef4444' }, { type: 'linear', stops: [{ color: '#000000' }, { color: '#EF4444' }] }],
          children: [{ color: '#111111' }, { stroke: { color: '#22C55E80' } }, { shadows: [{ color: '#00000033' }] }, { color: '{colors.brand}' }],
        },
      ],
    };
    expect(docColors(page)).toEqual(['#EF4444', '#000000', '#111111', '#22C55E80', '#00000033']);
    expect(docColors(page, 2)).toEqual(['#EF4444', '#000000']);
    expect(docColors(undefined)).toEqual([]);
  });
});
