// Peta client/agent MCP → mark merek tile agen (spec-viewer-cloud-parity): pencocokan lowercase berurutan, kata
// pendek `amp`/`pi` hanya persis atau prefix, client tak dikenal → undefined (ikon terminal).
import { describe, expect, it } from 'vitest';
import { HARNESS_MARKS, harnessMarkOf } from './harnessMarks.ts';

describe('harnessMarkOf', () => {
  it('client dikenal → id mark', () => {
    const cases: [string, string][] = [
      ['claude-code', 'claude-code'],
      ['Claude Code', 'claude-code'],
      ['claude-ai', 'claude'],
      ['Claude-Desktop', 'claude'],
      ['codex-mcp-client', 'codex'],
      ['openai-mcp', 'codex'],
      ['cursor-vscode', 'cursor'],
      ['grok-build', 'cursor'],
      ['Visual Studio Code', 'vscode'],
      ['Visual Studio Code - Insiders', 'vscode'],
      ['vscode', 'vscode'],
      ['github-copilot', 'copilot'],
      ['gemini-cli-mcp-client', 'gemini'],
      ['windsurf', 'windsurf'],
      ['codeium', 'windsurf'],
      ['Zed', 'zed'],
      ['zed-editor', 'zed'],
      ['Cline', 'cline'],
      ['continue-client', 'continue'],
      ['goose', 'goose'],
      ['opencode', 'opencode'],
      ['junie', 'junie'],
      ['kiro', 'kiro'],
      ['amp', 'amp'],
      ['amp-cli', 'amp'],
      ['Pi', 'pi'],
      ['pi-agent', 'pi'],
    ];
    for (const [client, id] of cases) expect(harnessMarkOf(client), client).toBe(id);
  });

  it('tidak dikenal → undefined; kata pendek tidak salah cocok', () => {
    for (const client of ['lakar-mcp', 'lakar-viewer', 'foo', '', '   ', 'example', 'pipeline', 'campaign', 'api-client', 'spike', 'customized-agent', 'incline']) {
      expect(harnessMarkOf(client), client).toBeUndefined();
    }
    expect(harnessMarkOf(undefined)).toBeUndefined();
  });

  it('setiap mark punya viewBox 4 angka dan minimal satu path', () => {
    for (const [name, mark] of Object.entries(HARNESS_MARKS)) {
      expect(mark.viewBox.split(' ').map(Number).every(Number.isFinite), name).toBe(true);
      expect(mark.viewBox.split(' '), name).toHaveLength(4);
      expect(mark.paths.length, name).toBeGreaterThan(0);
      for (const d of mark.paths) expect(d, name).toMatch(/^M/i);
    }
  });
});
