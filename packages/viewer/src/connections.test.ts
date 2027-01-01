// MCP config snippets per harness (Manual setup dialog in Connections): Windows paths with backslashes and spaces
// stay intact. The harness list follows the daemon detection table (packages/daemon/src/harnesses.ts; the exact contract is in
// tests/harness-catalog-contract.test.ts) — snippet format per the harness's config file format. `groupHarnesses` =
// the order of the "Install in an agent" list (spec-agent-install-acp).
// Windows desktop app config shape: `command` = MCP Node copy in app-data (outside the install directory,
// so agent sessions do not lock the installer), `args` = MCP server in the install directory.
import { describe, expect, it } from 'vitest';
import { HARNESSES, MCP_TOOLS, groupHarnesses, nonDefaultPort, type McpServerConfig } from './harnesses.ts';

const mcp: McpServerConfig = {
  command: 'C:\\Users\\Budi Santoso\\AppData\\Local\\id.lakar.desktop\\mcp\\lakar-node.exe',
  args: ['C:\\Users\\Budi Santoso\\AppData\\Local\\Lakar\\resources\\sidecar\\mcp\\dist\\main.js'],
  env: { LAKAR_URL: 'http://127.0.0.1:7467' },
};

const snippet = (id: string) => HARNESSES.find((h) => h.id === id)!.snippet(mcp);

describe('snippet harness', () => {
  it.each(['claude-code', 'pi', 'other', 'cursor', 'claude-desktop', 'cline', 'gemini-cli', 'junie', 'kiro', 'windsurf'])('%s: JSON → mcpServers.lakar {command, args, env} exactly', (id) => {
    expect(JSON.parse(snippet(id))).toEqual({ mcpServers: { lakar: { command: mcp.command, args: mcp.args, env: { LAKAR_URL: 'http://127.0.0.1:7467' } } } });
  });

  it('codex: TOML with escaped backslashes', () => {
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

  it('the MCP tool list holds list_documents and paste', () => {
    expect(MCP_TOOLS).toContain('list_documents');
    expect(MCP_TOOLS).toContain('paste');
    expect(MCP_TOOLS).toContain('visual_diff');
  });

  it('amp / vscode / zed: their own keys (flat amp.mcpServers, servers + type stdio, context_servers + source custom)', () => {
    const entry = { command: mcp.command, args: mcp.args, env: { LAKAR_URL: 'http://127.0.0.1:7467' } };
    expect(JSON.parse(snippet('amp'))).toEqual({ 'amp.mcpServers': { lakar: entry } });
    expect(JSON.parse(snippet('vscode'))).toEqual({ servers: { lakar: { type: 'stdio', ...entry } } });
    expect(JSON.parse(snippet('zed'))).toEqual({ context_servers: { lakar: { source: 'custom', ...entry } } });
  });

  it('goose / continue: YAML with double-quoted scalars (escaped backslashes)', () => {
    expect(snippet('goose').split('\n').slice(0, 2)).toEqual(['extensions:', '  lakar:']);
    expect(snippet('goose')).toContain('    cmd: "C:\\\\Users\\\\Budi Santoso\\\\AppData');
    expect(snippet('continue').split('\n').slice(0, 5)).toEqual(['name: Lakar', 'version: 0.0.1', 'schema: v1', 'mcpServers:', '  - name: lakar']);
  });

  it('17 entries with unique ids ordered by label, ending with the manual fallback "other"', () => {
    const ids = HARNESSES.map((h) => h.id);
    expect(ids).toHaveLength(17);
    expect(ids[16]).toBe('other');
    expect(new Set(ids).size).toBe(ids.length);
    const labels = HARNESSES.slice(0, -1).map((h) => h.label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
  });
});

describe('groupHarnesses (list order)', () => {
  const r = (id: string, label: string, detected: boolean, installed = false) => ({ id, label, detected, installed });

  it('installed → detected → not detected, case-insensitive alphabetical; other separate', () => {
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

  it('installed without detected (impossible from the daemon) stays in "Not detected"; an empty list is safe', () => {
    expect(groupHarnesses([r('a', 'A', false, true)]).notDetected).toHaveLength(1);
    expect(groupHarnesses([])).toEqual({ detected: [], notDetected: [], other: undefined });
  });
});

describe('nonDefaultPort', () => {
  it('7466 → null; another port → the number; broken URL → null', () => {
    expect(nonDefaultPort('http://127.0.0.1:7466')).toBeNull();
    expect(nonDefaultPort('http://127.0.0.1:7467')).toBe(7467);
    expect(nonDefaultPort('not a url')).toBeNull();
  });
});
