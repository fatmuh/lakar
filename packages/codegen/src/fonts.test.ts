// Document fonts (v26) in exported code: `fonts.css`, the files next to it, licence warnings and Flutter output.
import { describe, expect, it } from 'vitest';
import type { DocumentFonts, LakarDocument } from '@lakar/schema';
import { SCHEMA_VERSION } from '@lakar/schema';
import { generateCode, usedDocumentFonts } from './index.js';

const sha = (c: string) => c.repeat(64);
const fonts: DocumentFonts = {
  'Site Sans': {
    license: 'check',
    source: 'example.com',
    faces: [
      { assetId: sha('a'), format: 'woff2', weight: [200, 800], style: 'normal', unicodeRange: 'U+0000-00FF', sizeAdjust: 1.07 },
      { assetId: sha('b'), format: 'truetype', weight: 400, style: 'italic' },
    ],
  },
  Mono: { license: 'open', faces: [{ assetId: sha('c'), format: 'woff2', weight: 400, style: 'normal' }] },
};
const text = (extra: object) => ({ type: 'text', id: 'Text0001', name: 'Title', content: 'Hello', size: 16, ...extra });
const doc = (children: object[], extra: object = {}) =>
  ({ schemaVersion: SCHEMA_VERSION, id: 'Docu0001', rev: 1, fonts, pages: [{ id: 'Page0001', name: 'P', children: [{ type: 'board', id: 'Board001', name: 'Home', x: 0, y: 0, width: 400, height: 300, screen: 'app', children }] }], ...extra }) as unknown as LakarDocument;
const exported = (d: LakarDocument, target: 'react-css' | 'react-tailwind' | 'flutter' = 'react-css', components = true) => generateCode(d, { nodeId: 'Board001', target, components });

describe('document fonts in exported code', () => {
  it.each(['react-css', 'react-tailwind'] as const)('%s: fonts.css under the real family name, with its files and a licence warning', (target) => {
    for (const components of [true, false]) {
      const r = exported(doc([text({ family: 'Site Sans', weight: 510 })]), target, components);
      const css = r.files.find((f) => f.path === 'fonts.css')!.contents;
      expect(css).toContain('@font-face {\n  font-family: "Site Sans";\n  src: url("./fonts/site-sans-200-800-normal.woff2") format("woff2");\n  font-weight: 200 800;\n  font-style: normal;\n  font-display: swap;\n  size-adjust: 107%;\n  unicode-range: U+0000-00FF;\n}');
      expect(r.fontFiles).toEqual([
        { path: 'fonts/site-sans-200-800-normal.woff2', assetId: sha('a'), family: 'Site Sans', weight: [200, 800], style: 'normal' },
        { path: 'fonts/site-sans-400-italic.ttf', assetId: sha('b'), family: 'Site Sans', weight: 400, style: 'italic' },
      ]);
      expect(r.warnings).toEqual([{ code: 'font-license', message: 'Site Sans came from example.com. Make sure you’re allowed to use it before you publish.' }]);
      expect(r.files[0]!.contents).toContain('fonts.css');
      expect(r.files.map((f) => f.contents).join('\n')).not.toMatch(/Site Sans [a-z0-9]{8,}/);
    }
  });

  it('an export without document fonts is the same with and without fonts in the document', () => {
    const plain = doc([text({ family: 'Inter' })]);
    const without = { ...plain } as LakarDocument;
    delete (without as { fonts?: unknown }).fonts;
    expect(exported(plain)).toEqual(exported(without));
    expect('fontFiles' in exported(plain)).toBe(false);
  });

  it('families are found in runs, tokens and components', () => {
    const names = (d: LakarDocument) => usedDocumentFonts(d, 'Board001').map(([n]) => n);
    expect(names(doc([text({ runs: [{ start: 0, length: 2, style: { family: 'mono' } }] })]))).toEqual(['Mono']);
    const token = { tokens: { 'font.body': { type: 'fontFamily', value: 'Inter', modes: { dark: 'Mono' } } } };
    expect(names(doc([text({ family: { $token: 'font.body' } })], token))).toEqual(['Mono']);
    const master = { type: 'frame', id: 'Master01', name: 'Card', component: {}, children: [text({ family: 'Site Sans' })] };
    const d = doc([{ type: 'instance', id: 'Inst0001', name: 'Card', componentId: 'Master01' }]);
    d.pages.push({ id: 'Page0002', name: 'Parts', children: [{ type: 'board', id: 'Board002', name: 'Parts', x: 0, y: 0, width: 100, height: 100, screen: 'app', children: [master] }] } as never);
    expect(names(d)).toEqual(['Site Sans']);
  });

  it('Flutter keeps the exact weight of a variable font and says what is missing', () => {
    const r = exported(doc([text({ family: 'Site Sans', weight: 510, maxLines: 2, features: { ss01: 1 } })]), 'flutter');
    const dart = r.files[0]!.contents;
    expect(dart).toContain('fontWeight: FontWeight.w500');
    expect(dart).toContain("FontVariation('wght', 510)");
    expect(dart).toContain("FontFeature('ss01', 1)");
    expect(dart).toContain('maxLines: 2');
    expect(dart).toContain('TextOverflow.ellipsis');
    expect(r.warnings.map((w) => w.code)).toEqual(['font-license']);
  });
});
