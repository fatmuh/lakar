// Snippet config MCP per harness (dialog Manual setup di Connections): path Windows dengan backslash dan spasi
// tetap utuh. Daftar harness mengikuti tabel deteksi daemon (packages/daemon/src/harnesses.ts; kontrak persisnya di
// tests/harness-catalog-contract.test.ts) — format snippet per format file config harness itu. `groupHarnesses` =
// urutan daftar "Install in an agent" (spec-agent-install-acp).
// Bentuk config aplikasi desktop Windows: `command` = salinan Node MCP di app-data (di luar direktori instalasi,
// agar sesi agen tidak mengunci installer), `args` = server MCP di direktori instalasi.
import { describe, expect, it } from 'vitest';
import { HARNESSES, MCP_TOOLS, groupHarnesses, nonDefaultPort, type McpServerConfig } from './harnesses.ts';

const mcp: McpServerConfig = {
  command: 'C:\\Users\\Budi Santoso\\AppData\\Local\\id.lakar.desktop\\mcp\\lakar-node.exe',
  args: ['C:\\Users\\Budi Santoso\\AppData\\Local\\Lakar\\resources\\sidecar\\mcp\\dist\\main.js'],
  env: { LAKAR_URL: 'http://127.0.0.1:7467' },
};

const snippet = (id: string) => HARNESSES.find((h) => h.id === id)!.snippet(mcp);

describe('snippet harness', () => {
  it.each(['claude-code', 'pi', 'other', 'cursor', 'claude-desktop', 'cline', 'gemini-cli', 'junie', 'kiro', 'windsurf'])('%s: JSON → mcpServers.lakar {command, args, env} persis', (id) => {
    expect(JSON.parse(snippet(id))).toEqual({ mcpServers: { lakar: { command: mcp.command, args: mcp.args, env: { LAKAR_URL: 'http://127.0.0.1:7467' } } } });
  });

  it('codex: TOML dengan backslash di-escape', () => {
    expect(snippet('codex').split('\n')).toEqual([
      '[mcp_servers.lakar]',
      'command = "C:\\\\Users\\\\Budi Santoso\\\\AppData\\\\Local\\\\id.lakar.desktop\\\\mcp\\\\lakar-node.exe"',
      'args = ["C:\\\\Users\\\\Budi Santoso\\\\AppData\\\\Local\\\\Lakar\\\\resources\\\\sidecar\\\\mcp\\\\dist\\\\main.js"]',
      'env = { LAKAR_URL = "http://127.0.0.1:7467" }',
    ]);
  });

  it('opencode: JSON → mcp.servers.lakar {type:"local", command:[cmd,...args], environment}', () => {
    expect(JSON.parse(snippet('opencode'))).toEqual({
      mcp: {
        servers: {
          lakar: {
            type: 'local',
            command: [mcp.command, ...mcp.args],
            environment: { LAKAR_URL: 'http://127.0.0.1:7467' },
          },
        },
      },
    });
  });

  it('daftar tool MCP memuat list_documents dan paste', () => {
    expect(MCP_TOOLS).toContain('list_documents');
    expect(MCP_TOOLS).toContain('paste');
    expect(MCP_TOOLS).toContain('visual_diff');
  });

  it('amp / vscode / zed: key masing-masing (amp.mcpServers datar, servers + type stdio, context_servers + source custom)', () => {
    const entry = { command: mcp.command, args: mcp.args, env: { LAKAR_URL: 'http://127.0.0.1:7467' } };
    expect(JSON.parse(snippet('amp'))).toEqual({ 'amp.mcpServers': { lakar: entry } });
    expect(JSON.parse(snippet('vscode'))).toEqual({ servers: { lakar: { type: 'stdio', ...entry } } });
    expect(JSON.parse(snippet('zed'))).toEqual({ context_servers: { lakar: { source: 'custom', ...entry } } });
  });

  it('goose / continue: YAML dengan skalar double-quoted (backslash di-escape)', () => {
    expect(snippet('goose').split('\n').slice(0, 2)).toEqual(['extensions:', '  lakar:']);
    expect(snippet('goose')).toContain('    cmd: "C:\\\\Users\\\\Budi Santoso\\\\AppData');
    expect(snippet('continue').split('\n').slice(0, 5)).toEqual(['name: Lakar', 'version: 0.0.1', 'schema: v1', 'mcpServers:', '  - name: lakar']);
  });

  it('17 entri id unik urut label, diakhiri fallback manual "other"', () => {
    const ids = HARNESSES.map((h) => h.id);
    expect(ids).toHaveLength(17);
    expect(ids[16]).toBe('other');
    expect(new Set(ids).size).toBe(ids.length);
    const labels = HARNESSES.slice(0, -1).map((h) => h.label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
  });
});

describe('groupHarnesses (urutan daftar)', () => {
  const r = (id: string, label: string, detected: boolean, installed = false) => ({ id, label, detected, installed });

  it('terinstal → terdeteksi → tidak terdeteksi, alfabetis tak peka huruf; other dipisah', () => {
    const g = groupHarnesses([
      r('other', 'Other MCP client', false),
      r('zed', 'Zed', true),
      r('amp', 'amp', true),
      r('codex', 'Codex', true, true),
      r('claude-code', 'Claude Code', true, true),
      r('pi', 'Pi', false),
      r('kiro', 'Kiro', false),
    ]);
    expect(g.detected.map((x) => x.id)).toEqual(['claude-code', 'codex', 'amp', 'zed']);
    expect(g.notDetected.map((x) => x.id)).toEqual(['kiro', 'pi']);
    expect(g.other?.id).toBe('other');
  });

  it('installed tanpa detected (tidak mungkin dari daemon) tetap di "Not detected"; daftar kosong aman', () => {
    expect(groupHarnesses([r('a', 'A', false, true)]).notDetected).toHaveLength(1);
    expect(groupHarnesses([])).toEqual({ detected: [], notDetected: [], other: undefined });
  });
});

describe('nonDefaultPort', () => {
  it('7466 → null; port lain → nomornya; URL rusak → null', () => {
    expect(nonDefaultPort('http://127.0.0.1:7466')).toBeNull();
    expect(nonDefaultPort('http://127.0.0.1:7467')).toBe(7467);
    expect(nonDefaultPort('bukan url')).toBeNull();
  });
});
