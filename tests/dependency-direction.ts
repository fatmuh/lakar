// Dependency direction guard of the Lakar spine (hexagonal). A pure regex-based scanner:
// a coarse gate, not a full parser. The rules are defined once in this file.
import { builtinModules } from 'node:module';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Direct edges of the spine diagram. Allowed = their transitive closure. */
export const EDGES: Readonly<Record<string, readonly string[]>> = {
  schema: [],
  ports: [],
  skills: [],
  core: ['schema'],
  render: ['schema', 'ports'],
  codegen: ['schema', 'render'],
  check: ['schema', 'ports'],
  exec: ['core', 'ports'],
  icons: ['schema'],
  daemon: ['core', 'exec', 'render', 'check', 'icons', 'skills', 'codegen'],
  // mcp → daemon: `lakar --file`/`--server` mode uses the daemon transport (spec-collab-cloud story 2/4).
  mcp: ['schema', 'daemon'],
  bench: ['schema'],
  viewer: ['schema', 'render', 'codegen'],
  // Web client app.lakar.dev (spec-web-client): viewer + in-browser backend (core) — icons only for building static assets.
  web: ['viewer', 'core', 'schema', 'render', 'icons'],
};

/** Packages that must not touch IO (Node builtins or IO libraries). */
export const IO_FORBIDDEN: ReadonlySet<string> = new Set(['schema', 'ports', 'core', 'render', 'codegen']);

/** Forbidden IO libraries; entries ending in `/*` mean the whole scope. */
export const IO_LIBRARIES: readonly string[] = [
  'playwright-core',
  'fastify',
  '@fastify/*',
  '@modelcontextprotocol/*',
  '@types/node',
];

const SCOPE = '@lakar/';
// Only entries without a prefix: prefix-only modules (`node:sqlite`, `node:test`) must not make
// plain npm names (`sqlite`, `test`) count as builtins. `node:*` specifiers are handled in isIo.
const BUILTINS = new Set(builtinModules.filter((m) => !m.startsWith('node:')).map((m) => m.split('/')[0]!));

export type Violation = { pkg: string; kind: 'direction' | 'io'; specifier: string; file: string };

export type PackageSource = {
  name: string;
  /** Content of package.json (already parsed). */
  manifest: { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; peerDependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };
  /** relative path → content of the .ts file */
  files: Record<string, string>;
};

export function allowedDeps(pkg: string): Set<string> {
  const seen = new Set<string>();
  const stack = [...(EDGES[pkg] ?? [])];
  while (stack.length) {
    const d = stack.pop()!;
    if (seen.has(d)) continue;
    seen.add(d);
    stack.push(...(EDGES[d] ?? []));
  }
  return seen;
}

/** Normalisasi: `node:fs/promises` → `fs`, `@lakar/core/x` → `@lakar/core`, `a/b` → `a`. */
export function normalizeSpecifier(spec: string): string {
  if (spec.startsWith('node:')) return spec.slice(5).split('/')[0]!;
  if (spec.startsWith('@')) return spec.split('/').slice(0, 2).join('/');
  return spec.split('/')[0]!;
}

const SPEC_PATTERNS = [
  /\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g, // import x from '..', export * from '..'
  /\bimport\s*['"]([^'"]+)['"]/g, // import '..'
  /\bimport\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g, // import('..')
  /\brequire\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g, // require('..')
];

export function extractSpecifiers(source: string): string[] {
  const out: string[] = [];
  for (const re of SPEC_PATTERNS) for (const m of source.matchAll(re)) out.push(m[1]!);
  return out;
}

function isIo(raw: string): boolean {
  if (raw.startsWith('node:')) return true;
  const norm = normalizeSpecifier(raw);
  if (BUILTINS.has(norm)) return true;
  return IO_LIBRARIES.some((lib) => (lib.endsWith('/*') ? norm.startsWith(lib.slice(0, -1)) : norm === lib));
}

export function checkPackage(src: PackageSource): Violation[] {
  const { name: pkg } = src;
  const allowed = allowedDeps(pkg);
  const out: Violation[] = [];
  const checkDirection = (raw: string, file: string) => {
    const norm = normalizeSpecifier(raw);
    if (!norm.startsWith(SCOPE)) return;
    const target = norm.slice(SCOPE.length);
    if (target !== pkg && !allowed.has(target)) out.push({ pkg, kind: 'direction', specifier: norm, file });
  };
  const m = src.manifest;
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const) {
    for (const dep of Object.keys(m[field] ?? {})) {
      checkDirection(dep, 'package.json');
      if (IO_FORBIDDEN.has(pkg) && isIo(dep)) out.push({ pkg, kind: 'io', specifier: dep, file: 'package.json' });
    }
  }
  for (const [file, text] of Object.entries(src.files)) {
    for (const raw of extractSpecifiers(text)) {
      if (raw.startsWith('.') || raw.startsWith('/')) continue;
      checkDirection(raw, file);
      if (IO_FORBIDDEN.has(pkg) && isIo(raw)) out.push({ pkg, kind: 'io', specifier: raw, file });
    }
  }
  return out;
}

function walkTs(dir: string, base: string, acc: Record<string, string>): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) walkTs(p, base, acc);
    else if (/\.(?:m|c)?tsx?$/.test(entry)) acc[p.slice(base.length + 1)] = readFileSync(p, 'utf8');
  }
}

/** Read all workspace packages (`packages/*` + `bench`) from disk. */
export function loadWorkspace(root: string): PackageSource[] {
  const dirs = [
    ...readdirSync(join(root, 'packages')).map((d) => join(root, 'packages', d)),
    join(root, 'bench'),
  ].filter((d) => existsSync(join(d, 'package.json')));
  return dirs.map((dir) => {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const name = String(manifest.name).replace(SCOPE, '');
    const files: Record<string, string> = {};
    walkTs(join(dir, 'src'), dir, files);
    return { name, manifest, files };
  });
}

export function scanWorkspace(packages: PackageSource[]): Violation[] {
  const out: Violation[] = [];
  for (const p of packages) {
    if (!(p.name in EDGES)) {
      out.push({ pkg: p.name, kind: 'direction', specifier: `@lakar/${p.name} (package not known in EDGES)`, file: 'package.json' });
      continue;
    }
    out.push(...checkPackage(p));
  }
  return out;
}
