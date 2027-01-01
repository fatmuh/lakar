// Token ↔ W3C DTCG JSON conversion (epic adopsi-open-pencil story 9): export shape per type, determinism,
// import (types, modes, aliases, skipped), and lossless round trip.
import { describe, expect, it } from 'vitest';
import { LakarError, type LakarDocument } from '@lakar/schema';
import { dtcgTokensJson, parseDtcgTokens } from './dtcg.js';

const doc = (extra: Record<string, unknown> = {}) => ({ schemaVersion: 8, id: 'Doc00001', rev: 1, pages: [{ id: 'Page0001', name: 'Page', children: [] }], ...extra }) as unknown as LakarDocument;

describe('dtcgTokensJson', () => {
  it('maps types: color/fontFamily/fontWeight 1:1; lengths → dimension px; letterSpacing → em; com.lakar.type for those not 1:1', () => {
    const json = dtcgTokensJson(
      doc({
        tokenModes: ['light', 'dark'],
        tokens: {
          'colors.bg': { type: 'color', value: '#FFFFFF', modes: { dark: '#0F0F0F' } },
          'radius.md': { type: 'radius', value: 12 },
          'font.weight-bold': { type: 'fontWeight', value: 700 },
          'font.sans': { type: 'fontFamily', value: 'Inter' },
          'text.tracking': { type: 'letterSpacing', value: 0.02 },
        },
      }),
    );
    const o = JSON.parse(json);
    expect(o.$extensions['com.lakar'].tokenModes).toEqual(['light', 'dark']);
    expect(o.colors.bg).toEqual({ $type: 'color', $value: '#FFFFFF', $extensions: { mode: { dark: '#0F0F0F' } } });
    expect(o.radius.md).toEqual({ $type: 'dimension', $value: { value: 12, unit: 'px' }, $extensions: { 'com.lakar': { type: 'radius' } } });
    expect(o.font['weight-bold']).toEqual({ $type: 'fontWeight', $value: 700 });
    expect(o.font.sans).toEqual({ $type: 'fontFamily', $value: 'Inter' });
    expect(o.text.tracking).toEqual({ $type: 'dimension', $value: { value: 0.02, unit: 'em' }, $extensions: { 'com.lakar': { type: 'letterSpacing' } } });
  });

  it('deterministic: identical bytes, indent 2, trailing newline; names that override a group prefix are written flat', () => {
    const d = doc({ tokens: { a: { type: 'color', value: '#111111' }, 'a.b': { type: 'color', value: '#222222' }, 'a.b.c': { type: 'color', value: '#333333' } } });
    const json = dtcgTokensJson(d);
    expect(dtcgTokensJson(d)).toBe(json);
    expect(json.endsWith('}\n')).toBe(true);
    const o = JSON.parse(json);
    expect(o.a.$type).toBe('color');
    expect(o['a.b'].$value).toBe('#222222');
    expect(o['a.b.c'].$value).toBe('#333333');
    // Round trip from the flat form: the path returns the full name.
    expect(parseDtcgTokens(json).entries.map((e) => e.token)).toEqual(['a', 'a.b', 'a.b.c']);
  });

  it('name segments colliding with Object properties (constructor.x) are still exported whole', () => {
    const o = JSON.parse(dtcgTokensJson(doc({ tokens: { 'constructor.x': { type: 'color', value: '#123456' } } })));
    expect(o.constructor.x).toEqual({ $type: 'color', $value: '#123456' });
  });
});

describe('parseDtcgTokens', () => {
  it('modes in $extensions.mode, types from com.lakar.type, aliases resolved, tokenModes order from com.lakar', () => {
    const parsed = parseDtcgTokens(
      JSON.stringify({
        $extensions: { 'com.lakar': { tokenModes: ['light', 'dark'] } },
        colors: {
          base: { $type: 'color', $value: '#123456', $extensions: { mode: { dark: '#654321' } } },
          accent: { $type: 'color', $value: '{colors.base}' },
        },
        spacing: { card: { $type: 'dimension', $value: { value: 1.5, unit: 'rem' }, $extensions: { 'com.lakar': { type: 'radius' } } } },
      }),
    );
    expect(parsed.tokenModes).toEqual(['light', 'dark']);
    expect(parsed.skipped).toEqual([]);
    const [bg, accent, card] = parsed.entries;
    expect(bg).toMatchObject({ token: 'colors.base', type: 'color', value: '#123456', modes: { dark: '#654321' }, status: 'new' });
    expect(accent).toMatchObject({ token: 'colors.accent', type: 'color', value: '#123456', alias: '{colors.base}' });
    expect(card).toMatchObject({ token: 'spacing.card', type: 'radius', value: 24 });
  });

  it('inference: dimension px → name segment (radius/fontSize/…), em → letterSpacing, number+weight → fontWeight, family array, keyword weight', () => {
    const parsed = parseDtcgTokens({
      'radius-md': { $type: 'dimension', $value: { value: 12, unit: 'px' } },
      'font-size-lg': { $type: 'dimension', $value: { value: 20, unit: 'px' } },
      leading: { $type: 'dimension', $value: { value: 24, unit: 'px' } },
      tracking: { $type: 'dimension', $value: { value: 0.05, unit: 'em' } },
      'font-weight-bold': { $type: 'number', $value: 700 },
      'font-weight-semi': { $type: 'fontWeight', $value: 'semi-bold' },
      'font-sans': { $type: 'fontFamily', $value: ['Inter', 'sans-serif'] },
    });
    expect(parsed.skipped).toEqual([]);
    expect(parsed.entries.map((e) => [e.token, e.type, e.value])).toEqual([
      ['radius-md', 'radius', 12],
      ['font-size-lg', 'fontSize', 20],
      ['leading', 'lineHeight', 24],
      ['tracking', 'letterSpacing', 0.05],
      ['font-weight-bold', 'fontWeight', 700],
      ['font-weight-semi', 'fontWeight', 600],
      ['font-sans', 'fontFamily', 'Inter, sans-serif'],
    ]);
  });

  it('skipped: unsupported type, invalid value, bad name, bad mode, unknown alias — never dropped silently', () => {
    const parsed = parseDtcgTokens({
      ok: { $type: 'color', $value: '#ABCDEF' },
      shadow: { $type: 'shadow', $value: { x: 0, y: 1 } },
      'font-typo': { $type: 'typography', $value: {} },
      'bad-color': { $type: 'color', $value: 'not-a-color' },
      'Bad Name': { $type: 'color', $value: '#000000' },
      'bad-mode': { $type: 'color', $value: '#000000', $extensions: { mode: { 'Dark Mode': '#111111' } } },
      'dangling-ref': { $type: 'color', $value: '{colors.unknown}' },
    });
    expect(parsed.entries.map((e) => e.token)).toEqual(['ok']);
    expect(parsed.skipped.map((s) => [s.source, s.reason])).toEqual([
      ['shadow', 'unsupported-type'],
      ['font-typo', 'unsupported-type'],
      ['bad-color', 'unsupported-value'],
      ['Bad Name', 'invalid-name'],
      ['bad-mode', 'invalid-mode'],
      ['dangling-ref', 'unknown-alias'],
    ]);
  });

  it('mode aliases follow the target value per mode; cyclic/too deep aliases → unknown-alias', () => {
    const parsed = parseDtcgTokens({
      colors: {
        base: { $type: 'color', $value: '#111111', $extensions: { mode: { dark: '#222222' } } },
        alias: { $type: 'color', $value: '#333333', $extensions: { mode: { dark: '{colors.base}' } } },
        self: { $type: 'color', $value: '{colors.self}' },
      },
    });
    const alias = parsed.entries.find((e) => e.token === 'colors.alias')!;
    expect(alias.modes).toEqual({ dark: '#222222' });
    expect(parsed.skipped.map((s) => [s.source, s.reason])).toEqual([['colors.self', 'unknown-alias']]);
  });

  it('status update for existing tokens; tokenModes = null when the file modes ⊆ the document modes', () => {
    const parsed = parseDtcgTokens(
      { 'colors.bg': { $type: 'color', $value: '#111111', $extensions: { mode: { dark: '#222222' } } } },
      { tokens: { 'colors.bg': { type: 'color', value: '#000000' } }, modes: ['light', 'dark'] },
    );
    expect(parsed.entries[0]).toMatchObject({ status: 'update' });
    expect(parsed.tokenModes).toBeNull();
  });

  it('com.lakar.tokenModes ⊆ document modes → null (document modes kept); difference → document + new merged', () => {
    const file = {
      $extensions: { 'com.lakar': { tokenModes: ['dark', 'light'] } },
      'colors.bg': { $type: 'color', $value: '#111111', $extensions: { mode: { dark: '#222222' } } },
    };
    // Different declaration order but ⊆ → the document does not lose its modes/order.
    expect(parseDtcgTokens(file, { modes: ['light', 'dark', 'contrast'] }).tokenModes).toBeNull();
    // A file naming a mode that does not exist yet → appended after the document order.
    const grown = parseDtcgTokens({ ...file, $extensions: { 'com.lakar': { tokenModes: ['light', 'print'] } } }, { modes: ['light', 'dark'] });
    expect(grown.tokenModes).toEqual(['light', 'dark', 'print']);
    // Empty declarations are ignored; duplicates are re-chained so the setTokenModes commit does not fail.
    expect(parseDtcgTokens({ $extensions: { 'com.lakar': { tokenModes: [] } }, ok: { $type: 'color', $value: '#fff' } }).tokenModes).toBeNull();
    expect(parseDtcgTokens({ $extensions: { 'com.lakar': { tokenModes: ['light', 'light'] } }, ok: { $type: 'color', $value: '#fff' } }).tokenModes).toEqual(['light']);
  });

  it('a typed object without $value is reported, not dropped silently; hyphenated multi-word names are inferred', () => {
    const parsed = parseDtcgTokens({
      effects: { card: { $type: 'shadow' } },
      'line-height-lg': { $type: 'dimension', $value: { value: 28, unit: 'px' } },
      'letter-spacing-wide': { $type: 'dimension', $value: { value: 0.05, unit: 'em' } },
    });
    expect(parsed.skipped).toEqual([{ source: 'effects.card', reason: 'unsupported-value', detail: 'Token declares $type but has no $value.' }]);
    expect(parsed.entries.map((e) => [e.token, e.type, e.value])).toEqual([
      ['line-height-lg', 'lineHeight', 28],
      ['letter-spacing-wide', 'letterSpacing', 0.05],
    ]);
  });

  it('broken/non-object JSON → SCHEMA_INVALID', () => {
    expect(() => parseDtcgTokens('{oops')).toThrowError(LakarError);
    expect(() => parseDtcgTokens('42')).toThrowError(LakarError);
    for (const bad of ['{oops', '42', '[]', 'null']) {
      try {
        parseDtcgTokens(bad);
        expect.unreachable();
      } catch (e) {
        expect((e as LakarError).code).toBe('SCHEMA_INVALID');
      }
    }
  });

  it('corpus round trip: tokens, types, values, modes, and tokenModes identical', () => {
    const d = doc({
      tokenModes: ['light', 'dark'],
      tokens: {
        'colors.bg': { type: 'color', value: '#FFFFFF', modes: { dark: '#0F0F0F' } },
        'colors.accent': { type: 'color', value: '#2563EB', modes: { light: '#1D4ED8', dark: '#60A5FA' } },
        'radius.md': { type: 'radius', value: 12 },
        'spacing.4': { type: 'spacing', value: 16 },
        'container.card': { type: 'container', value: 360 },
        'breakpoint.md': { type: 'breakpoint', value: 768 },
        'font.sans': { type: 'fontFamily', value: 'Inter' },
        'font.weight-bold': { type: 'fontWeight', value: 700 },
        'font.size-lg': { type: 'fontSize', value: 20 },
        'leading.loose': { type: 'lineHeight', value: 28 },
        'tracking.wide': { type: 'letterSpacing', value: 0.04 },
      },
    });
    const parsed = parseDtcgTokens(dtcgTokensJson(d));
    expect(parsed.skipped).toEqual([]);
    expect(parsed.tokenModes).toEqual(['light', 'dark']);
    const rebuilt = Object.fromEntries(parsed.entries.map((e) => [e.token, { type: e.type, value: e.value, ...(e.modes ? { modes: e.modes } : {}) }]));
    expect(rebuilt).toEqual(d.tokens);
  });
});
