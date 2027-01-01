// `resolveDocument` (model-dokumen spine AD-10): for documents without instances, result and errors are identical to
// `resolveTokens` (documents with instances are tested in components.test.ts). The corpus is read through the shared loader; `parseDocument` from core through a relative path (tests only).
import { describe, expect, it } from 'vitest';
import { parseDocument } from '../../core/src/index.ts';
import { loadDocCorpus } from '../../../tests/support/doc-corpus.ts';
import { LakarDocument, LakarError, SCHEMA_VERSION, resolveDocument, resolveTokens, type LakarDocument as Doc } from './index.js';

const corpus = loadDocCorpus();

/** The error thrown by `fn` (must be a LakarError). */
function thrown(fn: () => unknown): LakarError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(LakarError);
    return e as LakarError;
  }
  return expect.unreachable('seharusnya melempar') as never;
}

const errShape = (e: LakarError) => ({ code: e.code, message: e.message, hint: e.hint });

describe('resolveDocument equals resolveTokens', () => {
  it('the corpus is not empty', () => {
    expect(corpus.length).toBeGreaterThan(0);
  });

  it.each(corpus.filter((d) => d.version < 5).map((d) => [`v${d.version}/${d.name}`, d] as const))('%s: results deep-equal', (_label, d) => {
    const doc = parseDocument(d.raw);
    const before = structuredClone(doc);
    expect(resolveDocument(doc)).toEqual(resolveTokens(doc));
    expect(doc, 'input not mutated').toEqual(before);
  });

  it('forced mode: the v3 tema-mode fixture with {mode:"dark"} equals resolveTokens', () => {
    const d = corpus.find((x) => x.version === 3 && x.name === 'tema-mode');
    expect(d, 'fixture v3/tema-mode').toBeDefined();
    const doc = parseDocument(d!.raw);
    const forced = resolveDocument(doc, { mode: 'dark' });
    expect(forced).toEqual(resolveTokens(doc, { mode: 'dark' }));
    expect(forced).not.toEqual(resolveDocument(doc, { mode: 'light' }));
  });

  it('unknown mode → SCHEMA_INVALID with the same code, message and hint', () => {
    const d = corpus.find((x) => x.version === 3 && x.name === 'tema-mode')!;
    const doc = parseDocument(d.raw);
    const a = thrown(() => resolveDocument(doc, { mode: 'sepia' }));
    const b = thrown(() => resolveTokens(doc, { mode: 'sepia' }));
    expect(a.code).toBe('SCHEMA_INVALID');
    expect(errShape(a)).toEqual(errShape(b));
  });

  it('unknown token → TOKEN_UNKNOWN with the same code, message and hint', () => {
    const doc: Doc = LakarDocument.parse({
      schemaVersion: SCHEMA_VERSION,
      id: 'Dddddddd',
      rev: 0,
      tokens: {},
      pages: [
        {
          id: 'Pppppppp',
          name: 'P',
          children: [
            {
              type: 'board',
              id: 'Bbbbbbb1',
              name: 'B',
              x: 0,
              y: 0,
              width: 200,
              height: 200,
              screen: 'mobile',
              fills: [{ type: 'solid', color: { $token: 'colors.missing' } }],
              children: [],
            },
          ],
        },
      ],
    });
    const a = thrown(() => resolveDocument(doc));
    const b = thrown(() => resolveTokens(doc));
    expect(a.code).toBe('TOKEN_UNKNOWN');
    expect(errShape(a)).toEqual(errShape(b));
  });
});
