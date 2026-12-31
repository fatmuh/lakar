// Builder link/perintah "Connect to AI" (spec-connect-to-ai): format persis per klien dan decode balik — link
// Claude, VS Code, dan Grok Build harus kembali ke URL/JSON semula, termasuk URL dengan karakter non-ASCII.
import { describe, expect, it } from 'vitest';
import { base64Utf8, claudeCodeCommand, claudeConnectorLink, claudePluginCommands, codexCommands, grokBuildInstallLink, vscodeInstallLink } from './connectLinks.ts';

const URL_PROD = 'https://mcp.lakar.dev/mcp';
const URL_ODD = 'https://mcp.example.test/mcp?team=désain&x=a+b/c';

describe('connectLinks', () => {
  it('Claude: connector kustom dengan nama Lakar dan URL ter-encode', () => {
    expect(claudeConnectorLink(URL_PROD)).toBe('https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Lakar&connectorUrl=https%3A%2F%2Fmcp.lakar.dev%2Fmcp');
    for (const url of [URL_PROD, URL_ODD]) {
      const u = new URL(claudeConnectorLink(url));
      expect(u.origin + u.pathname).toBe('https://claude.ai/customize/connectors');
      expect(u.searchParams.get('modal')).toBe('add-custom-connector');
      expect(u.searchParams.get('connectorName')).toBe('Lakar');
      expect(u.searchParams.get('connectorUrl')).toBe(url);
    }
  });

  it('VS Code: redirect vscode.dev → vscode:mcp/install?<json> yang ter-decode ke {name,type,url}', () => {
    for (const url of [URL_PROD, URL_ODD]) {
      const link = vscodeInstallLink(url);
      expect(link.startsWith('https://vscode.dev/redirect?url=')).toBe(true);
      const inner = new URL(link).searchParams.get('url')!;
      expect(inner.startsWith('vscode:mcp/install?')).toBe(true);
      const json = decodeURIComponent(inner.slice('vscode:mcp/install?'.length));
      expect(JSON.parse(json)).toEqual({ name: 'lakar', type: 'http', url });
    }
    // Encode ganda persis: JSON di-encode untuk URI vscode:, lalu URI di-encode sebagai parameter redirect.
    expect(vscodeInstallLink(URL_PROD)).toBe(
      `https://vscode.dev/redirect?url=${encodeURIComponent(`vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: 'lakar', type: 'http', url: URL_PROD }))}`)}`,
    );
  });

  it('Grok Build: install-mcp name=lakar, config = base64 JSON {url} yang kembali persis', () => {
    for (const url of [URL_PROD, URL_ODD]) {
      const u = new URL(grokBuildInstallLink(url));
      expect(u.origin + u.pathname).toBe('https://cursor.com/install-mcp');
      expect(u.searchParams.get('name')).toBe('lakar');
      const config = u.searchParams.get('config')!;
      expect(config).toBe(base64Utf8(JSON.stringify({ url })));
      expect(JSON.parse(Buffer.from(config, 'base64').toString('utf8'))).toEqual({ url });
    }
    // URL produksi: hanya padding `=` yang perlu di-escape.
    expect(grokBuildInstallLink(URL_PROD)).toBe(`https://cursor.com/install-mcp?name=lakar&config=${Buffer.from(JSON.stringify({ url: URL_PROD })).toString('base64').replaceAll('=', '%3D')}`);
  });

  it('base64Utf8 aman untuk karakter di luar Latin-1', () => {
    for (const s of ['', 'abc', 'désain', '日本語 🎨']) expect(base64Utf8(s)).toBe(Buffer.from(s, 'utf8').toString('base64'));
  });

  it('perintah CLI memuat URL persis', () => {
    expect(claudeCodeCommand(URL_PROD)).toBe('claude mcp add --transport http lakar https://mcp.lakar.dev/mcp');
    expect(claudePluginCommands()).toEqual(['claude plugin marketplace add fatmuh/lakar', 'claude plugin install lakar@lakar']);
    expect(codexCommands(URL_PROD)).toEqual(['codex mcp add lakar --url https://mcp.lakar.dev/mcp', 'codex mcp login lakar']);
  });
});
