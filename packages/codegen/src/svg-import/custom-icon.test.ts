// SVG → document icon (spec-custom-icons): single-color detection, stroke units, sanitizing, and names.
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
  it('single-color line icon → currentColor, width in viewBox units even when width/height differ', () => {
    const r = importCustomIcon(svg('<path d="M5 12h14"/><circle cx="12" cy="12" r="3"/>', 'viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"'));
    expect(r.recolorable).toBe(true);
    expect(r.icon.viewBox).toEqual([0, 0, 24, 24]);
    expect(r.icon.color).toBeUndefined();
    expect(r.icon.paths[0]).toEqual({ d: 'M5 12h14', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' });
    expect(r.icon.paths[1]).toMatchObject({ stroke: 'currentColor', strokeWidth: 1.5 });
  });

  it('a single non-black color is kept as the default color; fill and stroke of the same color are still one color', () => {
    const r = importCustomIcon(svg('<path fill="#0a84ff" stroke="#0A84FF" d="M0 0h4v4z"/>'));
    expect(r).toMatchObject({ recolorable: true, icon: { color: '#0A84FF', paths: [{ fill: 'currentColor', stroke: 'currentColor', strokeWidth: 1 }] } });
  });

  it('multicolor keeps the SVG colors', () => {
    const r = importCustomIcon(svg('<path fill="red" d="M0 0h4v4z"/><path fill="#00F" d="M8 0h4v4z"/>'));
    expect(r.recolorable).toBe(false);
    expect(r.icon.paths.map((p) => p.fill)).toEqual(['#FF0000', '#0000FF']);
  });

  it('script, href, and handlers are never stored; gradients are reported', () => {
    const r = importCustomIcon(svg('<script>alert(1)</script><defs><linearGradient id="g"/></defs><path onclick="x()" fill="#111111" d="M0 0h4v4z"/><path fill="url(#g)" d="M0 0h1v1z"/>'));
    expect(JSON.stringify(r.icon)).not.toMatch(/script|onclick|url\(/);
    expect(r.icon.paths).toHaveLength(1);
    expect(r.dropped.map((d) => d.name)).toEqual(expect.arrayContaining(['<script>', '<linearGradient>', 'fill']));
  });

  it('failure causes: not SVG, invisible, too complex', () => {
    expect(reason('<html></html>')).toBe('invalid');
    expect(reason('hello')).toBe('invalid');
    expect(reason(svg('<text>Hi</text>'))).toBe('empty');
    expect(reason(svg('<path fill="url(#g)" d="M0 0h1v1z"/>'))).toBe('empty');
    expect(reason(svg('<path d="M0 0h1v1z"/>'.repeat(201)))).toBe('too-complex');
    expect(reason(svg(`<path d="M0 0${'h1v1'.repeat(17_000)}"/>`))).toBe('too-complex');
  });
});

it('iconNameFrom: file name → a valid unique name', () => {
  expect(iconNameFrom('Logo Coffee.svg')).toBe('logo-coffee');
  expect(iconNameFrom('  Café_2!.SVG')).toBe('cafe_2');
  expect(iconNameFrom('图标.svg')).toBe('icon');
  expect(iconNameFrom(undefined, (n) => n === 'icon' || n === 'icon-2')).toBe('icon-3');
  expect(iconNameFrom('a'.repeat(200)).length).toBeLessThanOrEqual(60);
});
