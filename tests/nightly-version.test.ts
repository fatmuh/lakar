// apps/desktop/scripts/nightly-version.mjs: baseline = highest stable tag +1 patch,
// UTC suffix YYYYMMDDHHmm; non-final tags are ignored; fails clearly without a stable tag.
// (same pattern as latest-json.test.ts: the script is spawned, not imported, so .mjs stays out of typecheck).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const SCRIPT = join(ROOT, 'apps/desktop/scripts/nightly-version.mjs');
const dirs: string[] = [];

function tagFile(tags: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'lakar-nightly-ver-'));
  dirs.push(dir);
  const file = join(dir, 'tags.txt');
  writeFileSync(file, tags.join('\n'));
  return file;
}

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const NOW = '2026-11-25T18:00:00Z';
const run = (tags: string[], now = NOW) =>
  spawnSync('node', [SCRIPT, '--tags', tagFile(tags), '--now', now], { encoding: 'utf8' });

describe('nightly-version.mjs', () => {
  it('v0.1.8 → 0.1.9-nightly.<UTC YYYYMMDDHHmm>', () => {
    const r = run(['v0.1.8']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe('0.1.9-nightly.202611251800');
  });

  it('sorted by semver, not lexically: v0.1.10 beats v0.1.9', () => {
    const r = run(['v0.1.9', 'v0.1.10', 'v0.1.2']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe('0.1.11-nightly.202611251800');
  });

  it('pre-release and `nightly` tags are ignored as a baseline', () => {
    const r = run(['v0.1.8', 'v0.2.0-rc1', 'nightly', 'v0.1.9-beta.20261101']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe('0.1.9-nightly.202611251800');
  });

  it('no stable tag → non-zero exit with a clear message', () => {
    const r = run(['nightly', 'v0.1.9-rc1']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('no stable tag');
  });

  it('T is 12 UTC digits; --now in another zone is normalized', () => {
    // 19:30 at +07:00 = 12:30 UTC.
    const r = run(['v1.0.0'], '2026-11-25T19:30:00+07:00');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe('1.0.1-nightly.202611251230');
  });

  it('invalid --now → fails', () => {
    const r = run(['v0.1.8'], 'not-a-date');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('--now');
  });
});
