// Format clipboard Lakar Capture (spec-browser-capture).
import { describe, expect, it } from 'vitest';
import { captureHtml, packStyles, readCapture } from './capture.js';
import type { SnapElement } from './html-snapshot.js';

const PAYLOAD = `${'H4sIAAAA'.repeat(20)}ab==`;

describe('readCapture', () => {
  it.each(['page', 'element'] as const)('tulis → baca mode %s', (mode) => {
    expect(readCapture(captureHtml(PAYLOAD, mode, 'note'))).toEqual({ payload: PAYLOAD, mode });
  });

  it('dikenali walau dibungkus browser atau atributnya ditukar', () => {
    const html = captureHtml(PAYLOAD, 'page', 'note');
    expect(readCapture(`<html><body><!--StartFragment--><meta charset="utf-8">${html}<!--EndFragment--></body></html>`)).toEqual({ payload: PAYLOAD, mode: 'page' });
    expect(readCapture(`<span data-mode="page" data-lakar-capture="${PAYLOAD}">x</span>`)).toEqual({ payload: PAYLOAD, mode: 'page' });
  });

  it('HTML lain, kosong, dan atribut yang bukan base64 → undefined', () => {
    for (const html of [undefined, '', '<p>halo</p>', '<span data-lakar-capture="">x</span>', `<span data-lakar-capture="${'<b> '.repeat(40)}">x</span>`]) expect(readCapture(html)).toBeUndefined();
  });

  it('catatan di-escape', () => {
    expect(captureHtml('AAAA', 'page', '<b>"&')).toContain('>&lt;b&gt;&quot;&amp;</span>');
  });
});

it('packStyles: nilai terbanyak pindah ke base, yang berbeda tetap, spec kosong dibuang', () => {
  const el = (color: string, spec = {}, children: SnapElement[] = []): SnapElement => ({ k: 'el', tag: 'div', box: [0, 0, 1, 1], style: { color, display: 'block' }, spec, children });
  const body = el('red', { width: 'auto', height: '10px' }, [el('red'), el('blue')]);
  expect(packStyles(body)).toEqual({ color: 'red', display: 'block' });
  expect(body).toMatchObject({ style: {}, spec: { height: '10px' } });
  expect(body.spec).not.toHaveProperty('width');
  expect(body.children.map((c) => c.k === 'el' && c.style)).toEqual([{}, { color: 'blue' }]);
});
