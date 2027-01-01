// Format clipboard Lakar Capture (spec-browser-capture).
import { describe, expect, it } from 'vitest';
import { captureHtml, packStyles, readCapture } from './capture.js';
import type { SnapElement } from './html-snapshot.js';

const PAYLOAD = `${'H4sIAAAA'.repeat(20)}ab==`;

describe('readCapture', () => {
  it.each(['page', 'element'] as const)('write → read mode %s', (mode) => {
    expect(readCapture(captureHtml(PAYLOAD, mode, 'note'))).toEqual({ payload: PAYLOAD, mode });
  });

  it('still recognized when wrapped by the browser or with swapped attributes', () => {
    const html = captureHtml(PAYLOAD, 'page', 'note');
    expect(readCapture(`<html><body><!--StartFragment--><meta charset="utf-8">${html}<!--EndFragment--></body></html>`)).toEqual({ payload: PAYLOAD, mode: 'page' });
    expect(readCapture(`<span data-mode="page" data-lakar-capture="${PAYLOAD}">x</span>`)).toEqual({ payload: PAYLOAD, mode: 'page' });
  });

  it('other HTML, empty, and a non-base64 attribute → undefined', () => {
    for (const html of [undefined, '', '<p>halo</p>', '<span data-lakar-capture="">x</span>', `<span data-lakar-capture="${'<b> '.repeat(40)}">x</span>`]) expect(readCapture(html)).toBeUndefined();
  });

  it('the note is escaped', () => {
    expect(captureHtml('AAAA', 'page', '<b>"&')).toContain('>&lt;b&gt;&quot;&amp;</span>');
  });
});

it('packStyles: the most common value moves to base, differing ones stay, empty specs are dropped', () => {
  const el = (color: string, spec = {}, children: SnapElement[] = []): SnapElement => ({ k: 'el', tag: 'div', box: [0, 0, 1, 1], style: { color, display: 'block' }, spec, children });
  const body = el('red', { width: 'auto', height: '10px' }, [el('red'), el('blue')]);
  expect(packStyles(body)).toEqual({ color: 'red', display: 'block' });
  expect(body).toMatchObject({ style: {}, spec: { height: '10px' } });
  expect(body.spec).not.toHaveProperty('width');
  expect(body.children.map((c) => c.k === 'el' && c.style)).toEqual([{}, { color: 'blue' }]);
});
