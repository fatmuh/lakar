import { describe, expect, it } from 'vitest';
import { dtcgImportPlan } from './dtcgImport.js';
import { normalizeTokenJson, tokenSegment } from './tokenJson.js';

const tokensOf = (json: unknown, collection?: string) => {
  const plan = dtcgImportPlan(
    {
      schemaVersion: 27,
      id: 'Doc00001',
      rev: 1,
      pages: [{ id: 'Page0001', name: 'Page', children: [] }],
    } as never,
    JSON.stringify(json),
    collection ? { collection } : {},
  );
  const set = plan.ops.find((o) => o.op === 'setTokens') as { tokens: Record<string, { type: string; value: unknown }> } | undefined;
  return set?.tokens ?? {};
};

describe('import variables from JSON (not only DTCG)', () => {
  it('name segments are normalized: spaces/camelCase/capitals → lowercase with hyphens', () => {
    expect(tokenSegment('Font Size')).toBe('font-size');
    expect(tokenSegment('fontSize')).toBe('font-size');
    expect(tokenSegment('Primary_500')).toBe('primary-500');
    expect(tokenSegment('C-Access / Dimension')).toBe('c-access-dimension');
  });

  it('plain JSON: numbers → spacing/radius/fontSize by group name; hex text → color; "16px" → px', () => {
    const t = tokensOf({
      Spacing: { '4': 4, '8': '8px' },
      Radius: { Full: 200 },
      'Font Size': { Body: 16 },
      Color: { Primary: '#3B82F6', Text: 'rgb(17, 24, 39)' },
    });
    expect(t['spacing.4']).toEqual({ type: 'spacing', value: 4 });
    expect(t['spacing.8']).toEqual({ type: 'spacing', value: 8 });
    expect(t['radius.full']).toEqual({ type: 'radius', value: 200 });
    expect(t['font-size.body']).toEqual({ type: 'fontSize', value: 16 });
    expect(t['color.primary']).toEqual({ type: 'color', value: '#3B82F6' });
    expect(t['color.text']?.type).toBe('color');
  });

  it('Tokens Studio (value/type) and Figma export (object colors, $type number)', () => {
    const t = tokensOf({
      radius: { sm: { value: '4', type: 'borderRadius' } },
      gap: { lg: { value: '24px', type: 'spacing' } },
      brand: {
        $type: 'color',
        $value: {
          colorSpace: 'srgb',
          components: [1, 0, 0],
          alpha: 1,
          hex: '#FF0000',
        },
      },
    });
    expect(t['radius.sm']).toEqual({ type: 'radius', value: 4 });
    expect(t['gap.lg']).toEqual({ type: 'spacing', value: 24 });
    expect(t.brand).toEqual({ type: 'color', value: '#FF0000' });
  });

  it('collection wraps all tokens under one segment (Figma-style Collections)', () => {
    const t = tokensOf({ Spacing: { '4': 4 }, Radius: { '12': 12 } }, 'Dimension');
    expect(Object.keys(t).sort()).toEqual(['dimension.radius.12', 'dimension.spacing.4']);
    expect(normalizeTokenJson({ a: 1 }, '')).toEqual({
      a: { $value: 1, $extensions: { 'com.lakar': { type: 'spacing' } } },
    });
  });
});
