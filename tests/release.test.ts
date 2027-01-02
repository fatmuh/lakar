// scripts/release.sh --dry-run: only prints the steps + check results, with no tag/build/restart.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });

describe('scripts/release.sh', () => {
  it('--dry-run: exit 0, steps tag → build → install-browser → restart → wait for status, without creating a tag', () => {
    const version = /LAKAR_VERSION = '([^']+)'/.exec(readFileSync(join(ROOT, 'packages/schema/src/version.ts'), 'utf8'))![1]!;
    const tagsBefore = git('tag', '--list');
    const r = spawnSync('bash', [join(ROOT, 'scripts/release.sh'), '--dry-run'], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });
    expect(r.status, r.stderr).toBe(0);
    const out = r.stdout;
    expect(out).toContain(`version ${version} (tag v${version})`);
    expect(out).toMatch(/check tree: (clean|DIRTY \(\d+ paths\) — a real release would be refused)/);
    const order = ['[1] tag', '[2] build', '[3] install-browser', '[4] restart service', '[5] wait'].map((s) => out.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(out).toContain('dry-run done');
    expect(git('tag', '--list')).toBe(tagsBefore);
  });

  it('unknown argument → exit 2', () => {
    const r = spawnSync('bash', [join(ROOT, 'scripts/release.sh'), '--paksa'], { cwd: ROOT, encoding: 'utf8' });
    expect(r.status).toBe(2);
  });
});
