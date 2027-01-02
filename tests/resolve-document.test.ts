// Resolve pipeline guard (model-dokumen spine AD-10): production code outside `packages/schema` must not call the
// `resolveTokens` or `expandInstances` stages itself; every consumer goes through `resolveDocument`. Test files and
// `packages/render/test` are excluded.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));

/** A call or import of the `resolveTokens`/`expandInstances` stage (including the alias `resolveTokens as x`). */
const CALL = /\b(?:resolveTokens|expandInstances)\s*\(/;
const IMPORT = /\bimport\b[^;]*?\{[^}]*\b(?:resolveTokens|expandInstances)\b[^}]*\}[^;]*?from\b/s;

/** True when the source uses the `resolveTokens` stage directly. */
export function usesResolveTokens(text: string): boolean {
  return CALL.test(text) || IMPORT.test(text);
}

const SOURCE = /\.(?:m|c)?tsx?$/;
const TEST = /\.test\.(?:m|c)?tsx?$/;

/** Production sources `packages/<p>/src/**` (non-test) outside `packages/schema`, paths relative to the root (with `/`). */
export function productionSources(repoRoot: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry);
      if (statSync(p).isDirectory()) walk(p);
      else if (SOURCE.test(entry) && !TEST.test(entry) && !entry.endsWith('.d.ts')) out.push(relative(repoRoot, p).split(sep).join('/'));
    }
  };
  const pkgs = join(repoRoot, 'packages');
  for (const name of readdirSync(pkgs)) {
    if (name === 'schema') continue;
    const src = join(pkgs, name, 'src');
    if (existsSync(src)) walk(src);
  }
  return out.sort();
}

/** Paths of the files (from `files`) that use `resolveTokens` directly. */
export function violations(files: Record<string, string>): string[] {
  return Object.entries(files)
    .filter(([, text]) => usesResolveTokens(text))
    .map(([path]) => path);
}

describe('resolveDocument pipeline: the real repo', () => {
  const files = productionSources(root);

  it('scans the production code of daemon, core and render', () => {
    expect(files).toContain('packages/daemon/src/server.ts');
    expect(files).toContain('packages/daemon/src/export.ts');
    expect(files).toContain('packages/core/src/transaction.ts');
    expect(files).toContain('packages/render/src/index.ts');
    expect(files.some((f) => f.startsWith('packages/schema/'))).toBe(false);
    expect(files.some((f) => TEST.test(f))).toBe(false);
  });

  it('no production code outside packages/schema calls resolveTokens', () => {
    // AD-10 exception: codegen receives the stored document and may call `expandInstances` only.
    const map = Object.fromEntries(files.filter((f) => !f.startsWith('packages/codegen/')).map((f) => [f, readFileSync(join(root, f), 'utf8')]));
    const bad = violations(map);
    expect(bad, `use resolveDocument (AD-10), not resolveTokens/expandInstances, in: ${bad.join(', ')}`).toEqual([]);
  });
});

describe('resolveDocument pipeline: codegen (AD-10)', () => {
  it('codegen may use expandInstances but not resolveTokens', () => {
    const files = productionSources(root).filter((f) => f.startsWith('packages/codegen/'));
    expect(files).toContain('packages/codegen/src/tree.ts');
    for (const f of files) {
      const text = readFileSync(join(root, f), 'utf8');
      expect(/\bresolveTokens\b/.test(text), `${f} uses resolveTokens`).toBe(false);
    }
  });
});

describe('resolveDocument pipeline: violation fixtures', () => {
  it('a resolveTokens( call is detected and the file path is named', () => {
    const files = {
      'packages/daemon/src/example.ts': "import { resolveDocument } from '@lakar/schema';\nconst d = resolveTokens(stored);\n",
      'packages/core/src/clean.ts': "import { resolveDocument } from '@lakar/schema';\nconst d = resolveDocument(stored);\n",
    };
    expect(violations(files)).toEqual(['packages/daemon/src/example.ts']);
  });

  it.each([
    ['call with a space', 'const d = resolveTokens (doc, { mode });'],
    ['named import', "import { LakarError, resolveTokens } from '@lakar/schema';"],
    ['aliased import', "import {\n  resolveTokens as rt,\n} from '@lakar/schema';"],
    ['expansion stage call', 'const e = expandInstances(doc);'],
    ['expansion stage import', "import { expandInstances } from '@lakar/schema';"],
  ])('%s → detected', (_name, code) => {
    expect(usesResolveTokens(code)).toBe(true);
  });

  it.each([
    ['resolveDocument', 'const d = resolveDocument(doc);'],
    ['type ResolveTokensOptions', "import type { ResolveTokensOptions } from '@lakar/schema';"],
    ['name in a comment without a call', '// stage `resolveTokens` is called inside resolveDocument'],
  ])('%s → not detected', (_name, code) => {
    expect(usesResolveTokens(code)).toBe(false);
  });
});
