// Token ↔ W3C DTCG JSON round trip (epic adopsi-open-pencil story 9): for every corpus document with tokens,
// `dtcgTokensJson` → `parseDtcgTokens` returns identical tokens, types, values, modes, and `tokenModes`
// (lossless). Also the foreign-file import scenario: modes + aliases + unsupported entries.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseDocument } from '../packages/core/src/index.ts';
import type { LakarDocument } from '../packages/schema/src/index.ts';
import { dtcgTokensJson, parseDtcgTokens } from '../packages/codegen/src/index.ts';
import { DOC_CORPUS_DIR, loadDocCorpus } from './support/doc-corpus.ts';

const corpus = loadDocCorpus().map((d) => ({ label: `v${d.version}-${d.name}`, doc: parseDocument(d.raw) as LakarDocument }));
const tokenized = corpus.filter((c) => Object.keys(c.doc.tokens ?? {}).length > 0);

const DTCG_FIXTURES = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'dtcg');

describe('dtcgTokensJson → parseDtcgTokens (round-trip lossless)', () => {
  it('the corpus has documents with tokens', () => {
    expect(tokenized.length).toBeGreaterThan(0);
  });

  it.each(tokenized.map((c) => [c.label, c.doc] as const))('%s: identical token + tokenModes, deterministic bytes', (_label, doc) => {
    const json = dtcgTokensJson(doc);
    expect(dtcgTokensJson(doc)).toBe(json);
    const parsed = parseDtcgTokens(json);
    expect(parsed.skipped).toEqual([]);
    const rebuilt = Object.fromEntries(parsed.entries.map((e) => [e.token, { type: e.type, value: e.value, ...(e.modes ? { modes: e.modes } : {}) }]));
    expect(rebuilt).toEqual(doc.tokens ?? {});
    expect(parsed.tokenModes ?? doc.tokenModes ?? null).toEqual(doc.tokenModes ?? null);
    // Second round trip: import JSON → export again = identical bytes.
    const doc2 = { ...doc, tokens: rebuilt, ...(parsed.tokenModes ? { tokenModes: parsed.tokenModes } : {}) } as LakarDocument;
    expect(dtcgTokensJson(doc2)).toBe(json);
  });

  it('modes-alias-unsupported fixture: modes, resolved aliases, alias column, and skipped entries not dropped', () => {
    const parsed = parseDtcgTokens(readFileSync(join(DTCG_FIXTURES, 'modes-alias-unsupported.json'), 'utf8'));
    expect(parsed.tokenModes).toEqual(['light', 'dark']);
    const byToken = new Map(parsed.entries.map((e) => [e.token, e]));
    expect(byToken.get('colors.bg')).toMatchObject({ type: 'color', value: '#ffffff', modes: { dark: '#0f0f0f' } });
    expect(byToken.get('colors.link')).toMatchObject({ type: 'color', value: '#ffffff', alias: '{colors.bg}', modes: { dark: '#0f0f0f' } });
    expect(byToken.get('radius.card')).toMatchObject({ type: 'radius', value: 16 });
    expect(byToken.get('type.weight-strong')).toMatchObject({ type: 'fontWeight', value: 800 });
    expect(parsed.skipped.map((s) => s.reason)).toEqual(['unknown-alias', 'unsupported-type']);
    expect(parsed.entries.length + parsed.skipped.length).toBeGreaterThan(0);
  });
});
