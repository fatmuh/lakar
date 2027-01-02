// "Connect to AI" link/command builders (spec-connect-to-ai): exact format per client and decode round trip — the
// Claude, VS Code, and Grok Build links must decode back to the original URL/JSON, including URLs with non-ASCII characters.
import { describe, expect, it } from 'vitest';
import { PLUGIN_MCP_URL, base64Utf8, claudeCodeCommand, claudeConnectorLink, claudePluginCommands, codexCommands, connectClients, grokBuildInstallLink, vscodeInstallLink } from './connectLinks.ts';

const URL_PROD = 'https://mcp.lakar.dev/mcp';
const URL_ODD = 'https://mcp.example.test/mcp?team=désain&x=a+b/c';

describe('connectLinks', () => {
  it('Claude: custom connector with name Lakar and the encoded URL', () => {
    expect(claudeConnectorLink(URL_PROD)).toBe('https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Lakar&connectorUrl=https%3A%2F%2Fmcp.lakar.dev%2Fmcp');
    for (const url of [URL_PROD, URL_ODD]) {
      const u = new URL(claudeConnectorLink(url));
      expect(u.origin + u.pathname).toBe('https://claude.ai/customize/connectors');
      expect(u.searchParams.get('modal')).toBe('add-custom-connector');
      expect(u.searchParams.get('connectorName')).toBe('Lakar');
      expect(u.searchParams.get('connectorUrl')).toBe(url);
    }
  });

  it('VS Code: vscode.dev redirect → vscode:mcp/install?<json> that decodes to {name,type,url}', () => {
    for (const url of [URL_PROD, URL_ODD]) {
      const link = vscodeInstallLink(url);
      expect(link.startsWith('https://vscode.dev/redirect?url=')).toBe(true);
      const inner = new URL(link).searchParams.get('url')!;
      expect(inner.startsWith('vscode:mcp/install?')).toBe(true);
      const json = decodeURIComponent(inner.slice('vscode:mcp/install?'.length));
      expect(JSON.parse(json)).toEqual({ name: 'lakar', type: 'http', url });
    }
    // Exact double encoding: JSON encoded for the vscode: URI, then the URI encoded as the redirect parameter.
    expect(vscodeInstallLink(URL_PROD)).toBe(
      `https://vscode.dev/redirect?url=${encodeURIComponent(`vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: 'lakar', type: 'http', url: URL_PROD }))}`)}`,
    );
  });

  it('Grok Build: install-mcp name=lakar, config = base64 JSON {url} that round-trips exactly', () => {
    for (const url of [URL_PROD, URL_ODD]) {
      const u = new URL(grokBuildInstallLink(url));
      expect(u.origin + u.pathname).toBe('https://cursor.com/install-mcp');
      expect(u.searchParams.get('name')).toBe('lakar');
      const config = u.searchParams.get('config')!;
      expect(config).toBe(base64Utf8(JSON.stringify({ url })));
      expect(JSON.parse(Buffer.from(config, 'base64').toString('utf8'))).toEqual({ url });
    }
    // Production URL: only the `=` padding needs escaping.
    expect(grokBuildInstallLink(URL_PROD)).toBe(`https://cursor.com/install-mcp?name=lakar&config=${Buffer.from(JSON.stringify({ url: URL_PROD })).toString('base64').replaceAll('=', '%3D')}`);
  });

  it('base64Utf8 is safe for characters outside Latin-1', () => {
    for (const s of ['', 'abc', 'désain', '日本語 🎨']) expect(base64Utf8(s)).toBe(Buffer.from(s, 'utf8').toString('base64'));
  });

  it('CLI commands contain the exact URL', () => {
    expect(claudeCodeCommand(URL_PROD)).toBe('claude mcp add --transport http lakar https://mcp.lakar.dev/mcp');
    expect(claudePluginCommands()).toEqual(['claude plugin marketplace add fatmuh/lakar', 'claude plugin install lakar@lakar']);
    expect(codexCommands(URL_PROD)).toEqual(['codex mcp add lakar --url https://mcp.lakar.dev/mcp', 'codex mcp login lakar']);
  });

  it('connectClients: order, logo, links from the builders, commands; plugin only for the production URL', () => {
    const odd = connectClients(URL_ODD);
    expect(odd.map((c) => c.id)).toEqual(['claude', 'vscode', 'grok-build', 'claude-code', 'codex']);
    expect(odd.map((c) => c.logo)).toEqual(['claude-desktop', 'vscode', 'cursor', 'claude-code', 'codex']);
    expect(odd.map((c) => c.title)).toEqual(['Claude', 'VS Code', 'Grok Build', 'Claude Code', 'Codex']);
    const by = (id: string) => odd.find((c) => c.id === id)!;
    expect(by('claude').action).toEqual({ href: claudeConnectorLink(URL_ODD), label: 'Add to Claude' });
    expect(by('vscode').action).toEqual({ href: vscodeInstallLink(URL_ODD), label: 'Install in VS Code' });
    expect(by('grok-build').action).toEqual({ href: grokBuildInstallLink(URL_ODD), label: 'Install in Grok Build' });
    for (const id of ['claude', 'vscode', 'grok-build']) expect(by(id).commands).toEqual([]);
    expect(by('claude-code').action).toBeUndefined();
    expect(by('claude-code').commands).toEqual([claudeCodeCommand(URL_ODD)]);
    expect(by('claude-code').more).toBeUndefined();
    expect(by('codex').commands).toEqual(codexCommands(URL_ODD));
    expect(odd.every((c) => c.sub.length > 0)).toBe(true);

    const prod = connectClients(PLUGIN_MCP_URL).find((c) => c.id === 'claude-code')!;
    expect(prod.commands).toEqual([claudeCodeCommand(PLUGIN_MCP_URL)]);
    expect(prod.more).toEqual({ lead: 'Or install the Lakar plugin, which adds a skill that keeps the agent on Lakar:', commands: claudePluginCommands() });
  });
});
