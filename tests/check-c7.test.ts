// C7 guard: check texts, findings, hints, and MCP descriptions use product rule language only.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const FORBIDDEN = /golden|juri|rubrik|Lampiran B|skor|pen\.dev|benchmark/i;

const files = [
  ...readdirSync(join(ROOT, 'packages/check/src'))
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => join('packages/check/src', f)),
  'packages/schema/src/findings.ts',
  'packages/daemon/src/check.ts',
  'packages/mcp/src/server.ts',
];

describe('C7: product rule language in check, findings, and MCP descriptions', () => {
  it('the file list is not empty', () => {
    expect(files.length).toBeGreaterThanOrEqual(6);
  });

  it.each(files)('%s without forbidden terms', (f) => {
    const text = readFileSync(join(ROOT, f), 'utf8');
    const hits = text.split('\n').flatMap((line, i) => (FORBIDDEN.test(line) ? [`${i + 1}: ${line.trim()}`] : []));
    expect(hits).toEqual([]);
  });
});
