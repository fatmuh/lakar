// CSS variables import plan (Import CSS variables dialog): preview rows, modes, summary, ops of one commit.
import { describe, expect, it } from 'vitest';
import { SCHEMA_VERSION, type LakarDocument } from '@lakar/schema';
import { copiedTokensLabel, CSS_IMPORT_MAX_CHARS, importedTokensLabel, importPlan, looksLikeCss, sourceLine, tokenVarHint } from './cssImport.js';

const doc = (extra: Record<string, unknown> = {}) => ({ schemaVersion: SCHEMA_VERSION, id: 'Doc00001', rev: 1, pages: [{ id: 'Page0001', name: 'Page', children: [] }], ...extra }) as unknown as LakarDocument;

const CSS = `:root {
  --colors-bg: #ffffff;
  --colors-brand-primary: #f97316;
  --radius-md: 12px;
  --space-4: 1rem;
  --font-sans: "Inter", sans-serif;
  --shadow-card: 0 8px 24px #0003;
}

[data-theme="dark"] {
  --colors-bg: #0f0f0f;
}`;

describe('importPlan', () => {
  it('document without tokens: New/Skipped rows, light + dark modes, setTokenModes then setTokens ops', () => {
    const p = importPlan(doc(), CSS);
    expect(p.modes).toEqual(['light', 'dark']);
    expect(p.counts).toEqual({ new: 5, update: 0, skipped: 1 });
    expect(p.rows[0]).toEqual({ status: 'new', variable: '--colors-bg', token: 'colors.bg', type: 'color', values: [{ value: '#FFFFFF', inherited: false }, { value: '#0F0F0F', inherited: false }] });
    expect(p.rows[2]).toMatchObject({ token: 'radius.md', type: 'radius', values: [{ value: 12, inherited: false }, { value: 12, inherited: true }] });
    expect(p.rows.at(-1)).toMatchObject({ status: 'skipped', variable: '--shadow-card' });
    expect(p.selectors).toEqual([
      { selector: ':root', mode: 'Light', isDefault: true },
      { selector: '[data-theme="dark"]', mode: 'Dark', isDefault: false },
    ]);
    expect(p.ops).toEqual([
      { op: 'setTokenModes', modes: ['light', 'dark'] },
      {
        op: 'setTokens',
        tokens: {
          'colors.bg': { type: 'color', value: '#FFFFFF', modes: { dark: '#0F0F0F' } },
          'colors.brand.primary': { type: 'color', value: '#F97316' },
          'radius.md': { type: 'radius', value: 12 },
          'space.4': { type: 'spacing', value: 16 },
          'font.sans': { type: 'fontFamily', value: 'Inter' },
        },
      },
    ]);
    expect(p.label).toBe('Import 5 tokens from CSS');
    expect(p.error).toBeUndefined();
  });

  it('existing token → Update (document name used), modes unchanged → no setTokenModes', () => {
    const d = doc({ tokens: { 'colors.text-primary': { type: 'color', value: '#111111', modes: { dark: '#EEEEEE' } } }, tokenModes: ['light', 'dark'] });
    const p = importPlan(d, ':root { --colors-text-primary: #222222; }');
    expect(p.counts).toEqual({ new: 0, update: 1, skipped: 0 });
    expect(p.rows[0]).toMatchObject({ status: 'update', token: 'colors.text-primary' });
    expect(p.ops).toHaveLength(1);
    expect(p.ops[0]).toEqual({ op: 'setTokens', tokens: { 'colors.text-primary': { type: 'color', value: '#222222', modes: { dark: '#EEEEEE' } } } });
    expect(p.label).toBe('Import 1 token from CSS');
  });

  it('empty → no message; no valid variable → message + no ops; too large → size message', () => {
    expect(importPlan(doc(), '   ')).toMatchObject({ ops: [], rows: [] });
    expect(importPlan(doc(), '   ').error).toBeUndefined();
    const none = importPlan(doc(), ':root { --shadow: 0 1px 2px #000; }');
    expect(none.ops).toEqual([]);
    expect(none.error).toMatch(/^No CSS variables to import/);
    expect(none.counts.skipped).toBe(1);
    expect(importPlan(doc(), 'a'.repeat(CSS_IMPORT_MAX_CHARS + 1)).error).toMatch(/larger than 256 KB/);
  });

  it('selectors from the parser result: a dark block without different values is not shown; no entries → empty', () => {
    expect(importPlan(doc(), ':root { --radius-md: 12px; }').selectors).toEqual([{ selector: ':root', mode: 'Light', isDefault: true }]);
    expect(importPlan(doc(), ':root { --shadow: 0 1px 2px #000; }').selectors).toEqual([]);
  });

  it('tokenVarHint', () => {
    expect(tokenVarHint(doc({ tokens: { 'colors.bg': { type: 'color', value: '#FFFFFF' } } }))).toBe('colors.bg → --colors-bg');
    expect(tokenVarHint(doc())).toBe('');
  });
});

// spec-design-batch item 1 (design o5ewg): "not CSS" state, skipped entry line numbers, toast labels.
describe('import dialog states & toast labels (design o5ewg)', () => {
  it('JSON or text without rule blocks → notCss, no ops and no rows', () => {
    for (const text of ['{"colors": {"bg": {"$value": "#fff"}}}', '[1, 2]', 'just some words', '--brand: #f97316;']) {
      const p = importPlan(doc(), text);
      expect(p.notCss, text).toBe(true);
      expect(p.ops).toEqual([]);
      expect(p.rows).toEqual([]);
    }
    expect(looksLikeCss(':root { --brand: #f97316; }')).toBe(true);
    expect(looksLikeCss('/* tokens */\n:root{--a:1px}')).toBe(true);
  });

  it('CSS read but every entry skipped: 0 tokens, n skipped + source line numbers', () => {
    const css = `@media (prefers-color-scheme: dark) {
  :root { --bg: #0f0f0f; }
}
.dark {
  --fg: #f2f2f2;
}
:root {
  --shadow-card: 0 8px 24px #0003;
}`;
    const p = importPlan(doc(), css);
    expect(p.notCss).toBeUndefined();
    expect(p.ops).toEqual([]);
    expect(p.counts).toEqual({ new: 0, update: 0, skipped: 3 });
    const lines = p.rows.map((r) => (r.status === 'skipped' ? r.line : undefined));
    expect(lines).toEqual([1, 4, 8]);
  });

  it('sourceLine: a "…" truncated source is searched by its prefix; not found → undefined', () => {
    expect(sourceLine('a\nb\n@media (x) {', '@media (x) …')).toBe(3);
    expect(sourceLine('a', 'zzz')).toBeUndefined();
  });

  it('copy and import toast labels', () => {
    expect(copiedTokensLabel(doc({ tokenModes: ['light', 'dark'], tokens: { a: { type: 'color', value: '#FFFFFF' } } }))).toBe('Copied 1 token as CSS · 2 modes');
    expect(copiedTokensLabel(doc({ tokens: { a: { type: 'radius', value: 1 }, b: { type: 'radius', value: 2 } } }))).toBe('Copied 2 tokens as CSS');
    expect(importedTokensLabel({ new: 18, update: 4, skipped: 0 })).toBe('Imported 22 tokens · 18 new, 4 updated');
    expect(importedTokensLabel({ new: 0, update: 1, skipped: 0 })).toBe('Imported 1 token · 1 updated');
    expect(importedTokensLabel({ new: 21, update: 1, skipped: 1 })).toBe('Imported 22 tokens · 1 skipped');
  });
});
