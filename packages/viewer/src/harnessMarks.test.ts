// Map of MCP client/agent → agent tile brand mark (spec-viewer-cloud-parity): lowercase matching in order, the
// short words `amp`/`pi` only exact or as prefix, unknown client → undefined (terminal icon).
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

  it('unknown → undefined; short words do not mismatch', () => {
    for (const client of ['lakar-mcp', 'lakar-viewer', 'foo', '', '   ', 'example', 'pipeline', 'campaign', 'api-client', 'spike', 'customized-agent', 'incline']) {
      expect(harnessMarkOf(client), client).toBeUndefined();
    }
    expect(harnessMarkOf(undefined)).toBeUndefined();
  });

  it('every mark has a 4-number viewBox and at least one path', () => {
    for (const [name, mark] of Object.entries(HARNESS_MARKS)) {
      expect(mark.viewBox.split(' ').map(Number).every(Number.isFinite), name).toBe(true);
      expect(mark.viewBox.split(' '), name).toHaveLength(4);
      expect(mark.paths.length, name).toBeGreaterThan(0);
      for (const d of mark.paths) expect(d, name).toMatch(/^M/i);
    }
  });
});
