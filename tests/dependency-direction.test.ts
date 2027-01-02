import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import {
  EDGES,
  allowedDeps,
  checkPackage,
  loadWorkspace,
  normalizeSpecifier,
  scanWorkspace,
  type PackageSource,
} from './dependency-direction.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

const pkg = (name: string, code: string, deps: Record<string, string> = {}): PackageSource => ({
  name,
  manifest: { dependencies: deps },
  files: { 'src/index.ts': code },
});

describe('dependency direction: the real repo', () => {
  const packages = loadWorkspace(root);

  it('finds 11 packages', () => {
    expect(packages.map((p) => p.name).sort()).toEqual(Object.keys(EDGES).sort());
    for (const p of packages) expect(Object.keys(p.files).length).toBeGreaterThan(0);
  });

  it('0 violations', () => {
    const violations = scanWorkspace(packages);
    const report = violations.map((v) => `${v.pkg} [${v.kind}] ${v.specifier} (${v.file})`).join('; ');
    expect(violations, `dependency direction violations: ${report}`).toEqual([]);
  });
});

describe('dependency direction: violation fixtures', () => {
  it.each([
    ["import { readFile } from 'node:fs';", 'node:fs'],
    ["import { readFile } from 'fs';", 'fs'],
    ["const cp = require('child_process');", 'child_process'],
    ["const pw = await import('playwright-core');", 'playwright-core'],
    ["export * from 'node:fs/promises';", 'node:fs/promises'],
    ["import Fastify from 'fastify';", 'fastify'],
    ["import cors from '@fastify/cors';", '@fastify/cors'],
    ["import { Server } from '@modelcontextprotocol/sdk/server/index.js';", '@modelcontextprotocol/sdk/server/index.js'],
  ])('core: %s → io', (code, specifier) => {
    expect(checkPackage(pkg('core', code))).toEqual([
      { pkg: 'core', kind: 'io', specifier, file: 'src/index.ts' },
    ]);
  });

  it.each(['schema', 'ports', 'render', 'codegen'])('%s is forbidden from IO too', (name) => {
    expect(checkPackage(pkg(name, "import 'node:path';"))).toMatchObject([{ pkg: name, kind: 'io' }]);
  });

  it("prefix-only modules: plain 'sqlite' is not IO, 'node:sqlite' is", () => {
    expect(checkPackage(pkg('core', "import db from 'sqlite';"))).toEqual([]);
    expect(checkPackage(pkg('core', "import t from 'test';"))).toEqual([]);
    expect(checkPackage(pkg('core', "import { DatabaseSync } from 'node:sqlite';"))).toEqual([
      { pkg: 'core', kind: 'io', specifier: 'node:sqlite', file: 'src/index.ts' },
    ]);
  });

  it('import() and require() with template literals are detected', () => {
    expect(checkPackage(pkg('core', 'const fs = await import(`node:fs`);'))).toEqual([
      { pkg: 'core', kind: 'io', specifier: 'node:fs', file: 'src/index.ts' },
    ]);
    expect(checkPackage(pkg('render', 'const cp = require(`child_process`);'))).toMatchObject([
      { pkg: 'render', kind: 'io', specifier: 'child_process' },
    ]);
  });

  it('@types/node in the manifest of an IO-forbidden package → io', () => {
    const src: PackageSource = {
      name: 'schema',
      manifest: { devDependencies: { '@types/node': '26.6.6' } },
      files: { 'src/index.ts': '' },
    };
    expect(checkPackage(src)).toEqual([
      { pkg: 'schema', kind: 'io', specifier: '@types/node', file: 'package.json' },
    ]);
  });

  it('a package not forbidden from IO (daemon) may use Node builtins', () => {
    expect(checkPackage(pkg('daemon', "import { readFile } from 'node:fs';"))).toEqual([]);
  });

  it('mcp imports @lakar/viewer → direction', () => {
    expect(checkPackage(pkg('mcp', "import '@lakar/viewer';"))).toEqual([
      { pkg: 'mcp', kind: 'direction', specifier: '@lakar/viewer', file: 'src/index.ts' },
    ]);
  });

  it('mcp with a @lakar/viewer dep in package.json → direction', () => {
    expect(checkPackage(pkg('mcp', '', { '@lakar/viewer': 'workspace:*' }))).toEqual([
      { pkg: 'mcp', kind: 'direction', specifier: '@lakar/viewer', file: 'package.json' },
    ]);
  });

  it('mcp may use @lakar/daemon (--file/--server mode) and its closure', () => {
    expect(checkPackage(pkg('mcp', "import { FileTransport } from '@lakar/daemon';"))).toEqual([]);
    expect(checkPackage(pkg('mcp', '', { '@lakar/daemon': 'workspace:*' }))).toEqual([]);
    expect(checkPackage(pkg('mcp', '', { '@lakar/sync': 'workspace:*' }))).toHaveLength(1);
    expect([...allowedDeps('mcp')].sort()).toEqual(['check', 'codegen', 'core', 'daemon', 'exec', 'icons', 'ports', 'render', 'schema', 'skills']);
  });

  it('reversed direction: schema imports @lakar/core → direction', () => {
    expect(checkPackage(pkg('schema', "import { x } from '@lakar/core';"))).toMatchObject([
      { pkg: 'schema', kind: 'direction', specifier: '@lakar/core' },
    ]);
  });

  it('render imports @lakar/icons → direction', () => {
    expect(checkPackage(pkg('render', "import type { Icon } from '@lakar/icons';"))).toMatchObject([
      { pkg: 'render', kind: 'direction', specifier: '@lakar/icons' },
    ]);
  });

  it('the subpath @lakar/viewer/x is normalized to @lakar/viewer', () => {
    expect(normalizeSpecifier('@lakar/core/x')).toBe('@lakar/core');
    expect(normalizeSpecifier('node:fs/promises')).toBe('fs');
    expect(checkPackage(pkg('mcp', "import { y } from '@lakar/viewer/x';"))).toMatchObject([
      { pkg: 'mcp', kind: 'direction', specifier: '@lakar/viewer' },
    ]);
  });

  it('a transitive closure is allowed', () => {
    expect([...allowedDeps('daemon')].sort()).toEqual(
      ['check', 'codegen', 'core', 'exec', 'icons', 'ports', 'render', 'schema', 'skills'],
    );
    expect(checkPackage(pkg('exec', "import '@lakar/schema';"))).toEqual([]);
    expect(checkPackage(pkg('daemon', "import '@lakar/schema';"))).toEqual([]);
  });

  it('viewer may use @lakar/render (single CSS mapping AD-5), still forbidden core/exec/icons', () => {
    expect([...allowedDeps('viewer')].sort()).toEqual(['codegen', 'ports', 'render', 'schema']);
    expect(checkPackage(pkg('viewer', "import { colorCss } from '@lakar/render';"))).toEqual([]);
    for (const target of ['core', 'exec', 'icons']) {
      expect(checkPackage(pkg('viewer', `import { x } from '@lakar/${target}';`))).toMatchObject([
        { pkg: 'viewer', kind: 'direction', specifier: `@lakar/${target}` },
      ]);
    }
  });

  it('codegen only schema + render (AD-16/AD-17); viewer and daemon may use codegen', () => {
    expect([...allowedDeps('codegen')].sort()).toEqual(['ports', 'render', 'schema']);
    expect(checkPackage(pkg('codegen', "import { childLayoutDecls } from '@lakar/render';"))).toEqual([]);
    for (const target of ['core', 'exec', 'icons', 'check']) {
      expect(checkPackage(pkg('codegen', `import { x } from '@lakar/${target}';`))).toMatchObject([
        { pkg: 'codegen', kind: 'direction', specifier: `@lakar/${target}` },
      ]);
    }
    expect(checkPackage(pkg('viewer', "import { generateCode } from '@lakar/codegen';"))).toEqual([]);
    expect(checkPackage(pkg('daemon', "import { generateCode } from '@lakar/codegen';"))).toEqual([]);
    expect(checkPackage(pkg('render', "import { generateCode } from '@lakar/codegen';"))).toMatchObject([{ pkg: 'render', kind: 'direction' }]);
  });

  it('relative imports and non-IO libraries are not reported', () => {
    expect(checkPackage(pkg('core', "import { a } from './a.js';\nimport { z } from 'zod';"))).toEqual([]);
  });
});
