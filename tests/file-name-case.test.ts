// Windows and macOS do not distinguish upper/lower case in file names: `./Teams` and `./teams` in one folder are read as
// one module, so the release build fails while Linux CI is green.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));

/** Groups of paths that are equal when case (and TypeScript module extensions) is ignored. */
export function caseCollisions(files: readonly string[]): string[][] {
  const groups = new Map<string, Set<string>>();
  for (const f of files) {
    const path = f.replace(/(?<!\.d)\.(ts|tsx|js|jsx|mjs)$/, '');
    const key = path.toLowerCase();
    groups.set(key, (groups.get(key) ?? new Set()).add(path));
  }
  return [...groups.values()].filter((g) => g.size > 1).map((g) => [...g].sort());
}

it('finds modules that differ only in case', () => {
  expect(caseCollisions(['a/Teams.tsx', 'a/teams.ts', 'a/App.tsx', 'a/app.css', 'b/teams.ts'])).toEqual([['a/Teams', 'a/teams']]);
});

it('no tracked file collides on a case-insensitive file system', () => {
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean);
  expect(files.length).toBeGreaterThan(100);
  expect(caseCollisions(files)).toEqual([]);
});
