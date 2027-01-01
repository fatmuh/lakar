// SVG → ikon dokumen (spec-custom-icons): deteksi satu warna, satuan stroke, sanitasi, dan nama.
import { describe, expect, it } from 'vitest';
import { iconNameFrom, importCustomIcon, SvgImportError } from './index.js';

const svg = (body: string, attrs = 'viewBox="0 0 24 24"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`;
const reason = (s: string) => {
  try {
    importCustomIcon(s);
  } catch (e) {
    return e instanceof SvgImportError ? e.reason : e;
  }
  return undefined;
};

describe('importCustomIcon', () => {
  it('ikon garis satu warna → currentColor, tebal dalam satuan viewBox walau width/height berbeda', () => {
    const r = importCustomIcon(svg('<path d="M5 12h14"/><circle cx="12" cy="12" r="3"/>', 'viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"'));
    expect(r.recolorable).toBe(true);
    expect(r.icon.viewBox).toEqual([0, 0, 24, 24]);
    expect(r.icon.color).toBeUndefined();
    expect(r.icon.paths[0]).toEqual({ d: 'M5 12h14', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' });
    expect(r.icon.paths[1]).toMatchObject({ stroke: 'currentColor', strokeWidth: 1.5 });
  });

  it('satu warna selain hitam disimpan sebagai warna bawaan; fill dan stroke warna sama tetap satu warna', () => {
    const r = importCustomIcon(svg('<path fill="#0a84ff" stroke="#0A84FF" d="M0 0h4v4z"/>'));
    expect(r).toMatchObject({ recolorable: true, icon: { color: '#0A84FF', paths: [{ fill: 'currentColor', stroke: 'currentColor', strokeWidth: 1 }] } });
  });

  it('multiwarna mempertahankan warna SVG', () => {
    const r = importCustomIcon(svg('<path fill="red" d="M0 0h4v4z"/><path fill="#00F" d="M8 0h4v4z"/>'));
    expect(r.recolorable).toBe(false);
    expect(r.icon.paths.map((p) => p.fill)).toEqual(['#FF0000', '#0000FF']);
  });

  it('script, href, dan handler tidak pernah tersimpan; gradien dilaporkan', () => {
    const r = importCustomIcon(svg('<script>alert(1)</script><defs><linearGradient id="g"/></defs><path onclick="x()" fill="#111111" d="M0 0h4v4z"/><path fill="url(#g)" d="M0 0h1v1z"/>'));
    expect(JSON.stringify(r.icon)).not.toMatch(/script|onclick|url\(/);
    expect(r.icon.paths).toHaveLength(1);
    expect(r.dropped.map((d) => d.name)).toEqual(expect.arrayContaining(['<script>', '<linearGradient>', 'fill']));
  });

  it('sebab gagal: bukan SVG, tak terlihat, terlalu rumit', () => {
    expect(reason('<html></html>')).toBe('invalid');
    expect(reason('halo')).toBe('invalid');
    expect(reason(svg('<text>Hi</text>'))).toBe('empty');
    expect(reason(svg('<path fill="url(#g)" d="M0 0h1v1z"/>'))).toBe('empty');
    expect(reason(svg('<path d="M0 0h1v1z"/>'.repeat(201)))).toBe('too-complex');
    expect(reason(svg(`<path d="M0 0${'h1v1'.repeat(17_000)}"/>`))).toBe('too-complex');
  });
});

it('iconNameFrom: nama file → nama sah yang unik', () => {
  expect(iconNameFrom('Logo Kopi.svg')).toBe('logo-kopi');
  expect(iconNameFrom('  Café_2!.SVG')).toBe('cafe_2');
  expect(iconNameFrom('图标.svg')).toBe('icon');
  expect(iconNameFrom(undefined, (n) => n === 'icon' || n === 'icon-2')).toBe('icon-3');
  expect(iconNameFrom('a'.repeat(200)).length).toBeLessThanOrEqual(60);
});
