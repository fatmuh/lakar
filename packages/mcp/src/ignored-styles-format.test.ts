// Format MCP untuk ignoredStyles: execute mempertahankan array machine-readable di JSON pertama dan menambah
// baris hint; fix_check menampilkan baris terstruktur (spec-ignored-styles-feedback).
import { describe, expect, it } from 'vitest';
import { formatExecute, formatFixCheck, type FixCheckData } from './index.js';

const item = {
  nodeId: 'Rect0001',
  property: 'gridColumn',
  reason: 'parent-not-grid',
  hint: 'gridColumn ignored: parent layout is "row"; grid placement only applies to flow children of a grid parent',
};

describe('ignoredStyles di output MCP', () => {
  it('execute: JSON pertama tetap machine-readable, baris berikutnya human-readable', () => {
    const out = formatExecute({ docId: 'Doc00001', rev: 2, created: [], ignoredStyles: [item] });
    const lines = out.split('\n');
    expect(JSON.parse(lines[0]!)).toMatchObject({ ignoredStyles: [item] });
    expect(lines).toContain('ignoredStyles:');
    expect(out).toContain(`- ${item.hint} (Rect0001, parent-not-grid)`);
  });

  it('execute tanpa ignoredStyles/check/changes tetap JSON polos', () => {
    expect(formatExecute({ docId: 'Doc00001', rev: 2, created: [] })).toBe('{"docId":"Doc00001","rev":2,"created":[]}');
  });

  it('fix_check: hint muncul sebagai baris terstruktur', () => {
    const data: FixCheckData = {
      rev: 3,
      dryRun: false,
      boards: [],
      summary: { error: 0, warning: 0, gate: 0, info: 0 },
      applied: [],
      skipped: [],
      remaining: [],
      newFindings: [],
      ignoredStyles: [item],
    };
    const out = formatFixCheck(data);
    expect(out).toContain(`ignoredStyles · gridColumn · Rect0001 · parent-not-grid · ${item.hint}`);
  });
});
