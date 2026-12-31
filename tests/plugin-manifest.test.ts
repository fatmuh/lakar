// Plugin tipis Lakar (AD-C8, spec-connect-to-ai): tiga marketplace (Claude Code, Codex, Grok Build/Cursor) menunjuk
// `plugins/lakar`, plugin.json per host konsisten (nama, versi, link), `.mcp.json`/`mcp.json` menunjuk server MCP
// produksi, dan skill pengarah punya frontmatter yang sah. Path yang dirujuk manifest harus benar-benar ada.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const PLUGIN = join(ROOT, 'plugins/lakar');
const MCP_URL = 'https://mcp.lakar.dev/mcp';

type Json = Record<string, unknown>;
const readJson = (path: string): Json => {
  const v = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  expect(v, path).toBeTypeOf('object');
  return v as Json;
};
const str = (v: unknown, what: string): string => {
  expect(typeof v, what).toBe('string');
  return v as string;
};
const plugins = (m: Json): Json[] => {
  expect(Array.isArray(m.plugins)).toBe(true);
  return m.plugins as Json[];
};

/** Path relatif manifest (`./x` atau `x`) di bawah `base`; harus ada dan tidak keluar dari repo. */
function existing(base: string, rel: string): string {
  expect(rel.startsWith('/'), rel).toBe(false);
  const abs = resolve(base, rel);
  expect(abs.startsWith(ROOT), `${rel} keluar dari repo`).toBe(true);
  expect(existsSync(abs), `${rel} tidak ada`).toBe(true);
  return abs;
}

describe('marketplace', () => {
  it('Claude Code (.claude-plugin/marketplace.json) → plugin lakar di ./plugins/lakar', () => {
    const m = readJson(join(ROOT, '.claude-plugin/marketplace.json'));
    expect(m.name).toBe('lakar');
    expect(str((m.owner as Json | undefined)?.name, 'owner.name').length).toBeGreaterThan(0);
    const [p, ...rest] = plugins(m);
    expect(rest).toEqual([]);
    expect(p!.name).toBe('lakar');
    expect(p!.source).toBe('./plugins/lakar');
    expect(existing(ROOT, str(p!.source, 'source'))).toBe(PLUGIN);
  });

  it('Codex (.agents/plugins/marketplace.json) → source local ./plugins/lakar', () => {
    const m = readJson(join(ROOT, '.agents/plugins/marketplace.json'));
    expect(m.name).toBe('lakar');
    const [p, ...rest] = plugins(m);
    expect(rest).toEqual([]);
    expect(p!.name).toBe('lakar');
    expect(p!.source).toEqual({ source: 'local', path: './plugins/lakar' });
    // Path Codex relatif ke root marketplace (root repo), bukan ke folder .agents/plugins.
    expect(existing(ROOT, (p!.source as Json).path as string)).toBe(PLUGIN);
    expect(p!.policy).toEqual({ installation: 'AVAILABLE', authentication: 'ON_INSTALL' });
  });

  it('Grok Build/Cursor (.cursor-plugin/marketplace.json) → plugin lakar di ./plugins/lakar', () => {
    const m = readJson(join(ROOT, '.cursor-plugin/marketplace.json'));
    expect(m.name).toBe('lakar');
    const [p, ...rest] = plugins(m);
    expect(rest).toEqual([]);
    expect(p!.name).toBe('lakar');
    expect(existing(ROOT, str(p!.source, 'source'))).toBe(PLUGIN);
  });
});

describe('plugin.json per host', () => {
  const claude = readJson(join(PLUGIN, '.claude-plugin/plugin.json'));
  const codex = readJson(join(PLUGIN, '.codex-plugin/plugin.json'));
  const cursor = readJson(join(PLUGIN, '.cursor-plugin/plugin.json'));

  it('nama, versi, deskripsi, homepage, repository, lisensi konsisten', () => {
    for (const m of [claude, codex, cursor]) {
      expect(m.name).toBe('lakar');
      expect(str(m.version, 'version')).toMatch(/^\d+\.\d+\.\d+$/);
      expect(m.version).toBe(claude.version);
      expect(m.description).toBe(claude.description);
      expect(m.homepage).toBe('https://lakar.dev');
      expect(m.repository).toBe('https://github.com/fatmuh/lakar');
      expect(m.license).toBe('MIT');
    }
    expect(claude.privacyPolicyUrl).toBe('https://lakar.dev/privacy');
    expect(claude.documentationUrl).toBe('https://github.com/fatmuh/lakar');
    expect(claude.supportUrl).toBe('https://github.com/fatmuh/lakar');
  });

  it('Codex: skills + mcpServers + interface (website/support/privacy, ikon) mengarah ke file yang ada', () => {
    expect(statSync(existing(PLUGIN, str(codex.skills, 'skills'))).isDirectory()).toBe(true);
    expect(existing(PLUGIN, str(codex.mcpServers, 'mcpServers'))).toBe(join(PLUGIN, '.mcp.json'));
    const ui = codex.interface as Json;
    expect(ui.displayName).toBe('Lakar');
    expect(ui.websiteURL).toBe('https://lakar.dev');
    expect(ui.supportURL).toBe('https://github.com/fatmuh/lakar');
    expect(ui.privacyPolicyURL).toBe('https://lakar.dev/privacy');
    existing(PLUGIN, str(ui.logo, 'logo'));
    existing(PLUGIN, str(ui.composerIcon, 'composerIcon'));
  });

  it('Cursor: skills + mcpServers (mcp.json) + logo mengarah ke file yang ada', () => {
    expect(cursor.displayName).toBe('Lakar');
    expect(statSync(existing(PLUGIN, str(cursor.skills, 'skills'))).isDirectory()).toBe(true);
    expect(existing(PLUGIN, str(cursor.mcpServers, 'mcpServers'))).toBe(join(PLUGIN, 'mcp.json'));
    existing(PLUGIN, str(cursor.logo, 'logo'));
  });

  it('ikon PNG ada', () => {
    const png = readFileSync(join(PLUGIN, 'assets/icon.png'));
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });
});

describe('server MCP', () => {
  it('.mcp.json dan mcp.json (salinan Cursor) → satu server lakar http di URL produksi', () => {
    const a = readJson(join(PLUGIN, '.mcp.json'));
    const b = readJson(join(PLUGIN, 'mcp.json'));
    expect(a).toEqual({ mcpServers: { lakar: { type: 'http', url: MCP_URL } } });
    expect(b).toEqual(a);
  });
});

describe('skill pengarah', () => {
  const text = readFileSync(join(PLUGIN, 'skills/lakar/SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(text);

  it('frontmatter: name = nama folder, description tidak kosong', () => {
    expect(fm, 'frontmatter YAML').not.toBeNull();
    const fields = Object.fromEntries(
      fm![1]!
        .split('\n')
        .map((l) => /^([a-z-]+):\s*(.*)$/.exec(l))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => [m[1]!, m[2]!.trim()]),
    );
    expect(fields.name).toBe('lakar');
    expect((fields.description ?? '').length).toBeGreaterThan(40);
    expect((fields.description ?? '').length).toBeLessThanOrEqual(1024);
  });

  it('isi mengarahkan ke tool Lakar: read_skill dulu, link file dari tool, alur sign-in host', () => {
    const body = text.slice(fm![0].length);
    for (const s of ['read_skill', 'design-process', 'open_doc', 'link', 'sign-in']) expect(body).toContain(s);
  });
});
