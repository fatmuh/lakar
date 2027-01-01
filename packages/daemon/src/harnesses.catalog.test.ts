// spec-agent-install-acp harness catalog: detection per harness through config fixtures (fake home), install →
// uninstall → revert round trip per new harness, comment-preserving JSONC editor, and YAML writer
// (Goose `extensions.lakar`, Continue block file). Same fake home pattern as harnesses.test.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { HARNESS_IDS, registerHarnessRoutes } from './harnesses.js';
import { jsoncDelete, jsoncSet, parseJsonc } from './harness-jsonc.js';
import { continueBlock, continueServers, gooseEntryLines, yamlDeleteEntry, yamlEntryMatches, yamlGetEntry, yamlSetEntry } from './harness-yaml.js';

let root: string;
let entry: string;
let MCP: { command: string; args: string[]; env: { LAKAR_URL: string } };
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-harness-catalog-'));
  entry = join(root, 'mcp-entry.js');
  await writeFile(entry, '// fake MCP server\n');
  MCP = { command: '/fake/node', args: [entry], env: { LAKAR_URL: 'http://127.0.0.1:7466' } };
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

type Row = { id: string; state: string; configPath: string | null; detected: boolean; installed: boolean; matches: boolean; format: string; configExists: boolean; preview: string | null };

async function setup(platform: NodeJS.Platform, env: NodeJS.ProcessEnv = {}) {
  const home = await mkdtemp(join(root, 'home-'));
  const app: FastifyInstance = Fastify();
  // APPDATA points to the fake home so Windows paths stay inside the test sandbox.
  const fullEnv = platform === 'win32' ? { APPDATA: join(home, 'AppData', 'Roaming'), ...env } : env;
  registerHarnessRoutes(app, { host: '127.0.0.1', port: 7466, mcpEntry: entry, nodePath: MCP.command, deps: { home: () => home, env: fullEnv, platform, reveal: () => {} }, log: () => {} });
  const list = async () => ((await app.inject({ method: 'GET', url: '/viewer/connections/harnesses' })).json().data as { harnesses: Row[] }).harnesses;
  const row = async (id: string) => (await list()).find((h) => h.id === id);
  const act = async (id: string, action: 'install' | 'uninstall' | 'revert') => app.inject({ method: 'POST', url: `/viewer/connections/harnesses/${id}/${action}` });
  return { app, home, list, row, act };
}

/** Fixture per new harness: marker that makes the harness detected + expected config path (relative to home). */
type Fixture = { id: string; marker: string; config: string; format: string };
const LINUX: Fixture[] = [
  { id: 'amp', marker: '.config/amp', config: '.config/amp/settings.json', format: 'jsonc' },
  { id: 'cline', marker: '.config/Code/User/globalStorage/saoudrizwan.claude-dev', config: '.config/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json', format: 'json' },
  { id: 'continue', marker: '.continue', config: '.continue/mcpServers/lakar.yaml', format: 'yaml' },
  { id: 'cursor', marker: '.cursor', config: '.cursor/mcp.json', format: 'json' },
  { id: 'gemini-cli', marker: '.gemini', config: '.gemini/settings.json', format: 'jsonc' },
  { id: 'goose', marker: '.config/goose', config: '.config/goose/config.yaml', format: 'yaml' },
  { id: 'junie', marker: '.junie', config: '.junie/mcp/mcp.json', format: 'json' },
  { id: 'kiro', marker: '.kiro', config: '.kiro/settings/mcp.json', format: 'json' },
  { id: 'vscode', marker: '.config/Code/User', config: '.config/Code/User/mcp.json', format: 'jsonc' },
  { id: 'windsurf', marker: '.codeium/windsurf', config: '.codeium/windsurf/mcp_config.json', format: 'json' },
  { id: 'zed', marker: '.config/zed', config: '.config/zed/settings.json', format: 'jsonc' },
];
const WIN: Fixture[] = [
  { id: 'claude-desktop', marker: 'AppData/Roaming/Claude', config: 'AppData/Roaming/Claude/claude_desktop_config.json', format: 'json' },
  { id: 'cline', marker: 'AppData/Roaming/Code/User/globalStorage/saoudrizwan.claude-dev', config: 'AppData/Roaming/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json', format: 'json' },
  { id: 'goose', marker: 'AppData/Roaming/Block/goose/config', config: 'AppData/Roaming/Block/goose/config/config.yaml', format: 'yaml' },
  { id: 'vscode', marker: 'AppData/Roaming/Code/User', config: 'AppData/Roaming/Code/User/mcp.json', format: 'jsonc' },
  { id: 'zed', marker: 'AppData/Roaming/Zed', config: 'AppData/Roaming/Zed/settings.json', format: 'jsonc' },
  { id: 'amp', marker: '.config/amp', config: '.config/amp/settings.json', format: 'jsonc' },
];
const MAC: Fixture[] = [
  { id: 'claude-desktop', marker: 'Library/Application Support/Claude', config: 'Library/Application Support/Claude/claude_desktop_config.json', format: 'json' },
  { id: 'vscode', marker: 'Library/Application Support/Code/User', config: 'Library/Application Support/Code/User/mcp.json', format: 'jsonc' },
  { id: 'zed', marker: '.config/zed', config: '.config/zed/settings.json', format: 'jsonc' },
];

/** Expected `lakar` entry shape per harness (read back from the file after install). */
const readEntry = async (id: string, file: string): Promise<unknown> => {
  const text = await readFile(file, 'utf8');
  if (id === 'goose') return yamlEntryMatches(yamlGetEntry(text, 'extensions', 'lakar') as string[], MCP, 'cmd');
  if (id === 'continue') return yamlEntryMatches(continueServers(text).lakar!, MCP, 'command');
  const obj = parseJsonc(text) as Record<string, Record<string, unknown>>;
  if (id === 'amp') return obj['amp.mcpServers']!.lakar;
  if (id === 'vscode') return obj.servers!.lakar;
  if (id === 'zed') return obj.context_servers!.lakar;
  return obj.mcpServers!.lakar;
};
const expectedEntry = (id: string): unknown => {
  if (id === 'goose' || id === 'continue') return true;
  if (id === 'vscode') return { type: 'stdio', ...MCP };
  if (id === 'zed') return { source: 'custom', ...MCP };
  return MCP;
};

describe('catalog: list per platform', () => {
  it('16 id + other; Claude Desktop hidden on Linux and its POST is 400', async () => {
    expect(HARNESS_IDS).toHaveLength(16);
    const linux = await setup('linux');
    const ids = (await linux.list()).map((h) => h.id);
    expect(ids).not.toContain('claude-desktop');
    expect(ids).toHaveLength(16);
    expect(ids[ids.length - 1]).toBe('other');
    expect((await linux.act('claude-desktop', 'install')).statusCode).toBe(400);
    await linux.app.close();
    const mac = await setup('darwin');
    expect((await mac.list()).map((h) => h.id)).toContain('claude-desktop');
    await mac.app.close();
  });

  it('an unknown new id is still 400 SCHEMA_INVALID (old contract)', async () => {
    const t = await setup('linux');
    const r = await t.act('aider', 'install');
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe('SCHEMA_INVALID');
    await t.app.close();
  });
});

describe.each([
  ['linux', LINUX],
  ['win32', WIN],
  ['darwin', MAC],
] as const)('deteksi + round-trip (%s)', (platform, fixtures) => {
  it.each(fixtures)('$id: empty home → not-found; marker → detected, configExists:false', async (f) => {
    const t = await setup(platform);
    expect(await t.row(f.id)).toMatchObject({ state: 'not-found', detected: false, configPath: join(t.home, f.config), format: f.format });
    await mkdir(join(t.home, f.marker), { recursive: true });
    expect(await t.row(f.id)).toMatchObject({ state: 'not-installed', detected: true, configExists: false });
    await t.app.close();
  });

  it.each(fixtures)('$id: install → installed+matches → uninstall → not-installed → revert memulihkan', async (f) => {
    const t = await setup(platform);
    await mkdir(join(t.home, f.marker), { recursive: true });
    const file = join(t.home, f.config);
    const install = (await t.act(f.id, 'install')).json().data;
    expect(install).toMatchObject({ id: f.id, state: 'installed' });
    expect(await readEntry(f.id, file)).toEqual(expectedEntry(f.id));
    expect(await t.row(f.id)).toMatchObject({ state: 'installed', installed: true, matches: true, configExists: true });

    const un = (await t.act(f.id, 'uninstall')).json().data;
    expect(un).toMatchObject({ id: f.id, state: 'not-installed', backup: `${file}.bak` });
    expect(await t.row(f.id)).toMatchObject({ state: 'not-installed', installed: false });
    // Undo Remove: .bak restored → installed again.
    expect((await t.act(f.id, 'revert')).json().data).toEqual({ id: f.id, restored: true });
    expect(await t.row(f.id)).toMatchObject({ state: 'installed', matches: true });
    // Undo Install without .bak (file created by install): file deleted.
    await t.act(f.id, 'revert');
    expect(existsSync(file)).toBe(false);
    await t.app.close();
  });
});

describe('JSONC: comments and other keys intact', () => {
  it('zed settings.json with comments + trailing comma: only context_servers.lakar inserted; uninstall is byte identical again', async () => {
    const t = await setup('linux');
    const file = join(t.home, '.config', 'zed', 'settings.json');
    await mkdir(dirname(file), { recursive: true });
    const old = '// Zed settings\n{\n  // theme\n  "theme": "One Dark",\n  "context_servers": {\n    "other": { "command": "x" },\n  },\n}\n';
    await writeFile(file, old);
    expect((await t.act('zed', 'install')).json().data.state).toBe('installed');
    const now = await readFile(file, 'utf8');
    expect(now).toContain('// Zed settings');
    expect(now).toContain('// theme');
    expect(now.startsWith('// Zed settings\n{\n  // theme\n  "theme": "One Dark",\n  "context_servers": {\n    "other": { "command": "x" },\n    "lakar": {')).toBe(true);
    expect(parseJsonc(now)).toEqual({ theme: 'One Dark', context_servers: { other: { command: 'x' }, lakar: { source: 'custom', ...MCP } } });
    expect(await readFile(`${file}.bak`, 'utf8')).toBe(old);
    await t.act('zed', 'uninstall');
    expect(await readFile(file, 'utf8')).toBe(old);
    await t.app.close();
  });

  it('reinstall replaces the old entry (no duplicate)', () => {
    const a = jsoncSet('{\n  "mcpServers": {\n    "lakar": { "command": "old" }\n  }\n}\n', ['mcpServers', 'lakar'], { command: 'new' });
    expect(a.ok && parseJsonc(a.out)).toEqual({ mcpServers: { lakar: { command: 'new' } } });
    expect(a.ok && a.out.match(/lakar/g)).toHaveLength(1);
  });

  it('empty object, empty file, CRLF, tab indentation', () => {
    const empty = jsoncSet('{}', ['servers', 'lakar'], { a: 1 });
    expect(empty.ok && parseJsonc(empty.out)).toEqual({ servers: { lakar: { a: 1 } } });
    const fresh = jsoncSet(undefined, ['mcpServers', 'lakar'], { a: 1 });
    expect(fresh).toEqual({ ok: true, out: '{\n  "mcpServers": {\n    "lakar": {\n      "a": 1\n    }\n  }\n}\n' });
    const crlf = jsoncSet('{\r\n\t"x": 1\r\n}\r\n', ['mcpServers', 'lakar'], { a: 1 });
    expect(crlf.ok && crlf.out).toBe('{\r\n\t"x": 1,\r\n\t"mcpServers": {\r\n\t\t"lakar": {\r\n\t\t\t"a": 1\r\n\t\t}\r\n\t}\r\n}\r\n');
    const del = jsoncDelete(crlf.ok ? crlf.out : '', ['mcpServers', 'lakar']);
    expect(del.ok && parseJsonc(del.out)).toEqual({ x: 1, mcpServers: {} });
  });

  it('mcpServers not an object → polite failure; file intact without .bak', async () => {
    const t = await setup('linux');
    const file = join(t.home, '.cursor', 'mcp.json');
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, '{ "mcpServers": [] }');
    const r = (await t.act('cursor', 'install')).json().data;
    expect(r).toMatchObject({ state: 'failed' });
    expect(r.message).toContain('mcpServers');
    expect(await readFile(file, 'utf8')).toBe('{ "mcpServers": [] }');
    expect(existsSync(`${file}.bak`)).toBe(false);
    expect(jsoncSet('[1]', ['a'], 1)).toMatchObject({ ok: false, reason: 'not-object' });
    expect(jsoncSet('{ "a": ', ['a'], 1)).toMatchObject({ ok: false, reason: 'syntax' });
    await t.app.close();
  });

  it('legacy claude-code: mcpServers not an object → failed (used to be silently overwritten)', async () => {
    const t = await setup('linux');
    const file = join(t.home, '.claude.json');
    await writeFile(file, '{"mcpServers":"broken"}');
    expect((await t.act('claude-code', 'install')).json().data).toMatchObject({ state: 'failed' });
    expect(await readFile(file, 'utf8')).toBe('{"mcpServers":"broken"}');
    await t.app.close();
  });

  it('legacy codex: revert without .bak deletes the config.toml created by install; files with other sections are left', async () => {
    const t = await setup('linux');
    await mkdir(join(t.home, '.codex'), { recursive: true });
    const file = join(t.home, '.codex', 'config.toml');
    await t.act('codex', 'install');
    expect(existsSync(`${file}.bak`)).toBe(false);
    expect((await t.act('codex', 'revert')).json().data).toEqual({ id: 'codex', restored: true });
    expect(existsSync(file)).toBe(false);
    await writeFile(file, 'model = "o3"\n');
    await t.act('codex', 'install');
    await rm(`${file}.bak`);
    expect((await t.act('codex', 'revert')).json().data).toEqual({ id: 'codex', restored: false });
    expect(await readFile(file, 'utf8')).toContain('model = "o3"');
    await t.app.close();
  });

  it('legacy opencode.jsonc with trailing comma is readable now', async () => {
    const t = await setup('linux');
    const dir = join(t.home, '.config', 'opencode');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'opencode.jsonc'), '{\n  "theme": "dark",\n}\n');
    expect((await t.act('opencode', 'install')).json().data.state).toBe('installed');
    await t.app.close();
  });
});

describe('YAML: Goose extensions.lakar', () => {
  const entry = (b: string, u: string) => gooseEntryLines(MCP, b, u);

  it('other sections intact byte for byte; entry added at the end of extensions; reinstall replaces', () => {
    const old = '# goose config\nGOOSE_PROVIDER: anthropic\nextensions:\n  developer:\n    enabled: true\n    type: builtin\n    name: developer\nGOOSE_MODEL: claude\n';
    const a = yamlSetEntry(old, 'extensions', 'lakar', entry);
    expect(a.ok).toBe(true);
    const out = a.ok ? a.out : '';
    expect(out.startsWith('# goose config\nGOOSE_PROVIDER: anthropic\nextensions:\n  developer:\n    enabled: true\n    type: builtin\n    name: developer\n  lakar:\n    enabled: true\n')).toBe(true);
    expect(out.endsWith('GOOSE_MODEL: claude\n')).toBe(true);
    expect(yamlEntryMatches(yamlGetEntry(out, 'extensions', 'lakar') as string[], MCP, 'cmd')).toBe(true);
    const again = yamlSetEntry(out, 'extensions', 'lakar', entry);
    expect(again.ok && again.out).toBe(out);
    const del = yamlDeleteEntry(out, 'extensions', 'lakar');
    expect(del).toEqual({ ok: true, out: old });
  });

  it('no extensions → added at the end; extensions: {} becomes a block; removing the last entry → extensions: {}', () => {
    const a = yamlSetEntry('GOOSE_PROVIDER: openai', 'extensions', 'lakar', entry);
    expect(a.ok && a.out.startsWith('GOOSE_PROVIDER: openai\nextensions:\n  lakar:\n')).toBe(true);
    const b = yamlSetEntry('extensions: {}\nX: 1\n', 'extensions', 'lakar', entry);
    expect(b.ok && b.out.startsWith('extensions:\n  lakar:\n')).toBe(true);
    expect(b.ok && b.out.endsWith('X: 1\n')).toBe(true);
    const c = yamlDeleteEntry(b.ok ? b.out : '', 'extensions', 'lakar');
    expect(c).toEqual({ ok: true, out: 'extensions: {}\nX: 1\n' });
    expect(yamlDeleteEntry('extensions:\n  dev:\n    a: 1\n', 'extensions', 'lakar')).toBeNull();
  });

  it('non-empty flow form / sequence → ok:false (manual); CRLF kept', () => {
    expect(yamlSetEntry('extensions: { dev: { a: 1 } }\n', 'extensions', 'lakar', entry)).toEqual({ ok: false });
    expect(yamlSetEntry('extensions:\n  - dev\n', 'extensions', 'lakar', entry)).toEqual({ ok: false });
    const crlf = yamlSetEntry('extensions:\r\n  dev:\r\n    a: 1\r\n', 'extensions', 'lakar', entry);
    expect(crlf.ok && crlf.out.includes('\n') && !/[^\r]\n/.test(crlf.out)).toBe(true);
  });

  it('Windows paths are quoted safely and read back', () => {
    const win = { command: 'C:\\Program Files\\node.exe', args: ['C:\\Users\\Budi Santoso\\main.js'], env: { LAKAR_URL: 'http://127.0.0.1:7467' } };
    const lines = gooseEntryLines(win, '  ', '  ');
    expect(lines).toContain('    cmd: "C:\\\\Program Files\\\\node.exe"');
    expect(yamlEntryMatches(lines, win, 'cmd')).toBe(true);
    expect(yamlEntryMatches(lines, MCP, 'cmd')).toBe(false);
  });

  it('install goose into an existing config.yaml: .bak byte identical, other keys intact, uninstall restores it', async () => {
    const t = await setup('linux');
    const file = join(t.home, '.config', 'goose', 'config.yaml');
    await mkdir(dirname(file), { recursive: true });
    const old = 'GOOSE_PROVIDER: anthropic\nextensions:\n  developer:\n    enabled: true\n';
    await writeFile(file, old);
    expect((await t.act('goose', 'install')).json().data.state).toBe('installed');
    expect(await readFile(`${file}.bak`, 'utf8')).toBe(old);
    expect(await t.row('goose')).toMatchObject({ installed: true, matches: true });
    await t.act('goose', 'uninstall');
    expect(await readFile(file, 'utf8')).toBe(old);
    await t.app.close();
  });
});

describe('YAML: Continue file blok', () => {
  it('block holds one lakar server; the main config.yaml is not touched', async () => {
    const block = continueBlock(MCP);
    expect(block.split('\n').slice(0, 5)).toEqual(['name: Lakar', 'version: 0.0.1', 'schema: v1', 'mcpServers:', '  - name: lakar']);
    expect(continueServers(block)).toMatchObject({ count: 1 });
    const t = await setup('linux');
    const main = join(t.home, '.continue', 'config.yaml');
    await mkdir(dirname(main), { recursive: true });
    await writeFile(main, 'name: Mine\nmodels: []\n');
    await t.act('continue', 'install');
    expect(await readFile(main, 'utf8')).toBe('name: Mine\nmodels: []\n');
    expect(await readFile(join(t.home, '.continue', 'mcpServers', 'lakar.yaml'), 'utf8')).toBe(block);
    await t.app.close();
  });

  it('block file holds another server → uninstall fails (manual)', async () => {
    const t = await setup('linux');
    const file = join(t.home, '.continue', 'mcpServers', 'lakar.yaml');
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `${continueBlock(MCP)}  - name: other\n    command: x\n`);
    expect((await t.act('continue', 'uninstall')).json().data).toMatchObject({ state: 'failed' });
    await t.app.close();
  });

  it('CONTINUE_GLOBAL_DIR moves the path and marks it detected', async () => {
    const t = await setup('linux', { CONTINUE_GLOBAL_DIR: join(root, 'cont') });
    expect(await t.row('continue')).toMatchObject({ detected: true, configPath: join(root, 'cont', 'mcpServers', 'lakar.yaml') });
    await t.app.close();
  });
});
