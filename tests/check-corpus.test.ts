// Check regression over the document corpus (story LC-34/LC-35): every board in `tests/fixtures/docs/v<n>` is rendered in
// Chromium (render harness, no daemon), then `checkBoard` runs over its measurements. LC-34/LC-35 (warnings)
// must not add gate errors on corpus documents.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBoard, resolveDocument } from '../packages/schema/src/index.ts';
// Tests may use packages through relative paths (tests/ is outside the package dependency direction).
import { parseDocument } from '../packages/core/src/index.ts';
import { checkBoard, glyphScan } from '../packages/check/src/index.ts';
import { addAsset, browserInstalled, interFaces, render, start, stop } from '../packages/render/test/harness.ts';
import { boardsOf, DOC_CORPUS_ASSETS_DIR, loadDocCorpus } from './support/doc-corpus.ts';
import { testLog } from './support/log.ts';

const faces = [...[400, 500, 600, 700].flatMap((w) => interFaces(w, 'normal')), ...interFaces(400, 'italic')];

const cases = loadDocCorpus().flatMap((d) => {
  const doc = resolveDocument(parseDocument(d.raw));
  return boardsOf(doc).map((b) => ({ label: `v${d.version}/${d.name} › ${b.page} › ${b.name} (${b.id})`, doc, boardId: b.id }));
});

describe.skipIf(!browserInstalled)('document corpus: check every board (0 LC-34/LC-35 errors)', () => {
  beforeAll(async () => {
    await start();
    for (const f of readdirSync(DOC_CORPUS_ASSETS_DIR).filter((n) => n.endsWith('.png'))) addAsset(readFileSync(join(DOC_CORPUS_ASSETS_DIR, f)));
  }, 60_000);
  afterAll(stop);

  it('the corpus has boards to check', () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  it.each(cases.map((c): [string, (typeof cases)[number]] => [c.label, c]))('%s', async (label, c) => {
    const board = findBoard(c.doc, c.boardId)!;
    const { result } = await render(c.doc, c.boardId, faces, undefined, { allowGlyphs: glyphScan(board).allowGlyphs });
    expect(result.ok, `${label}: ${JSON.stringify(result)}`).toBe(true);
    if (!result.ok) return;
    const findings = checkBoard({ doc: c.doc, boardId: c.boardId, measure: result.measure, cap: false });
    const fresh = findings.filter((f) => f.rule === 'LC-34' || f.rule === 'LC-35');
    if (fresh.length) testLog(`[check-corpus] ${label}: ${fresh.map((f) => `${f.rule} ${f.nodeName} · ${f.detail}`).join(' | ')}`);
    // The corpus is a schema/render fixture, not a clean design: some boards already have errors from older rules (LC-02a,
    // LC-02b, LC-04, LC-16; noted in the story Implementation Notes). What is asserted: 0 errors from LC-34/LC-35.
    const errors = findings.filter((f) => f.level === 'error');
    const old = errors.filter((f) => f.rule !== 'LC-34' && f.rule !== 'LC-35');
    if (old.length) testLog(`[check-corpus] ${label}: old rule errors ${old.map((f) => `${f.rule} ${f.nodeId}`).join(', ')}`);
    expect(errors.filter((f) => !old.includes(f)).map((f) => `${f.rule} ${f.nodeName} (${f.nodeId}) · ${f.detail}`), label).toEqual([]);
    // False positive guard: the corpus currently has no LC-34/LC-35 findings at all. A new finding here must be reviewed
    // (a real fixture defect → note it; a false positive → fix the rule), not accepted outright.
    expect(fresh.map((f) => `${f.rule} ${f.nodeName} (${f.nodeId}) · ${f.detail}`), label).toEqual([]);
  }, 30_000);
});
