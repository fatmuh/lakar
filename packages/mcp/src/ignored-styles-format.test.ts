// MCP format for ignoredStyles: execute keeps the machine-readable array in the first JSON and adds
// hint lines; fix_check shows structured lines (spec-ignored-styles-feedback).
import { describe, expect, it } from 'vitest';
import { formatExecute, formatFixCheck, type FixCheckData } from './index.js';

const item = {
  nodeId: 'Rect0001',
  property: 'gridColumn',
  reason: 'parent-not-grid',
  hint: 'gridColumn ignored: parent layout is "row"; grid placement only applies to flow children of a grid parent',
};

describe('ignoredStyles in MCP output', () => {
  it('execute: the first JSON stays machine-readable, the next lines are human-readable', () => {
    const out = formatExecute({ docId: 'Doc00001', rev: 2, created: [], ignoredStyles: [item] });
    const lines = out.split('\n');
    expect(JSON.parse(lines[0]!)).toMatchObject({ ignoredStyles: [item] });
    expect(lines).toContain('ignoredStyles:');
    expect(out).toContain(`- ${item.hint} (Rect0001, parent-not-grid)`);
  });

  it('execute without ignoredStyles/check/changes stays plain JSON', () => {
    expect(formatExecute({ docId: 'Doc00001', rev: 2, created: [] })).toBe('{"docId":"Doc00001","rev":2,"created":[]}');
  });

  it('fix_check: the hint appears as a structured line', () => {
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
