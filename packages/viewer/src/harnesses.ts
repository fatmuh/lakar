// MCP config snippets per harness for the "Manual setup" dialog on the Connections page (pure functions, no React;
// tested in connections.test.ts). This list matches the daemon detection table (packages/daemon/src/harnesses.ts):
// manual copy stays as a fallback when automatic installation is not possible. `groupHarnesses` = the order of the
// "Install in an agent" list (spec-agent-install-acp).
// Deliberately no relative imports: this module is also type-checked by tsconfig.test.json (nodenext).

/** MCP stdio server config from `GET /viewer/connections` (same structure as `McpServerConfig` in api.ts). */
export type McpServerConfig = { command: string; args: string[]; env: { LAKAR_URL: string } };

/** Default lakard port (same as DEFAULT_LAKARD_PORT in @lakar/schema; copied so the bundle does not pull in zod). */
export const DEFAULT_PORT = 7466;

/** Tool MCP `lakar` (packages/mcp/src/server.ts). */
export const MCP_TOOLS = [
  'status',
  'read_skill',
  'open_doc',
  'list_documents',
  'rename_document',
  'move_documents',
  'create_folder',
  'rename_folder',
  'list_boards',
  'execute',
  'inspect',
  'layout_check',
  'visual_diff',
  'screenshot',
  'export',
  'export_code',
  'icon_search',
  'add_icons',
  'photo_search',
  'get_selection',
  'paste',
  'undo',
  'redo',
  'fix_check',
  'write_prototype',
  'read_prototype',
  'screenshot_prototype',
  'delete_prototype',
] as const;

/**
 * One harness in the "Install in an agent" catalog. `file` = config path shown (macOS/Linux) for the
 * Manual setup dialog; the real per-OS path comes from the daemon (`configPath`). `homepage` = the "Get <app> ↗" link on rows
 * not detected (board pe7T3/I6aHN `design/agent-install-acp.pen`).
 */
export type Harness = { id: string; label: string; file: string; homepage?: string; snippet: (mcp: McpServerConfig) => string };

/** TOML string (basic string, JSON equivalent escapes for Windows paths). */
const toml = (s: string) => JSON.stringify(s);

/** Standard MCP stdio `{command, args, env}` entry. */
const stdio = (m: McpServerConfig) => ({ command: m.command, args: m.args, env: m.env });
/** JSON snippet `{<key>: {lakar: entry}}` (the key may be flat, like `amp.mcpServers`). */
const jsonUnder = (key: string, entry: (m: McpServerConfig) => object) => (m: McpServerConfig) => JSON.stringify({ [key]: { lakar: entry(m) } }, null, 2);
const jsonSnippet = jsonUnder('mcpServers', stdio);
/** Double-quoted YAML scalar (JSON escapes are valid in YAML). */
const yq = (s: string) => JSON.stringify(s);

/** Catalog of 16 harnesses sorted by label, then the manual fallback `other` (always last). Same as the daemon table. */
export const HARNESSES: Harness[] = [
  { id: 'amp', label: 'Amp', file: '~/.config/amp/settings.json', homepage: 'https://ampcode.com', snippet: jsonUnder('amp.mcpServers', stdio) },
  { id: 'claude-code', label: 'Claude Code', file: '~/.claude.json', homepage: 'https://www.anthropic.com/claude-code', snippet: jsonSnippet },
  {
    id: 'claude-desktop',
    label: 'Claude Desktop',
    file: '~/Library/Application Support/Claude/claude_desktop_config.json',
    homepage: 'https://claude.ai/download',
    snippet: jsonSnippet,
  },
  {
    id: 'cline',
    label: 'Cline',
    file: '<VS Code user dir>/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json',
    homepage: 'https://cline.bot',
    snippet: jsonSnippet,
  },
  {
    id: 'codex',
    label: 'Codex',
    file: '~/.codex/config.toml',
    homepage: 'https://openai.com/codex',
    snippet: (m) =>
      [
        '[mcp_servers.lakar]',
        `command = ${toml(m.command)}`,
        `args = [${m.args.map(toml).join(', ')}]`,
        `env = { LAKAR_URL = ${toml(m.env.LAKAR_URL)} }`,
      ].join('\n'),
  },
  {
    id: 'continue',
    label: 'Continue',
    file: '~/.continue/mcpServers/lakar.yaml',
    homepage: 'https://continue.dev',
    snippet: (m) =>
      [
        'name: Lakar',
        'version: 0.0.1',
        'schema: v1',
        'mcpServers:',
        '  - name: lakar',
        `    command: ${yq(m.command)}`,
        '    args:',
        ...m.args.map((a) => `      - ${yq(a)}`),
        '    env:',
        `      LAKAR_URL: ${yq(m.env.LAKAR_URL)}`,
      ].join('\n'),
  },
  { id: 'cursor', label: 'Cursor', file: '~/.cursor/mcp.json', homepage: 'https://cursor.com', snippet: jsonSnippet },
  { id: 'gemini-cli', label: 'Gemini CLI', file: '~/.gemini/settings.json', homepage: 'https://github.com/google-gemini/gemini-cli', snippet: jsonSnippet },
  {
    id: 'goose',
    label: 'Goose',
    file: '~/.config/goose/config.yaml',
    homepage: 'https://block.github.io/goose',
    snippet: (m) =>
      [
        'extensions:',
        '  lakar:',
        '    enabled: true',
        '    type: stdio',
        '    name: lakar',
        `    description: ${yq('Lakar design tool')}`,
        `    cmd: ${yq(m.command)}`,
        '    args:',
        ...m.args.map((a) => `      - ${yq(a)}`),
        '    envs:',
        `      LAKAR_URL: ${yq(m.env.LAKAR_URL)}`,
        '    timeout: 300',
      ].join('\n'),
  },
  { id: 'junie', label: 'JetBrains Junie', file: '~/.junie/mcp/mcp.json', homepage: 'https://www.jetbrains.com/junie', snippet: jsonSnippet },
  { id: 'kiro', label: 'Kiro', file: '~/.kiro/settings/mcp.json', homepage: 'https://kiro.dev', snippet: jsonSnippet },
  {
    id: 'opencode',
    label: 'OpenCode',
    file: '~/.config/opencode/opencode.json',
    homepage: 'https://opencode.ai',
    snippet: (m) => JSON.stringify({ mcp: { servers: { lakar: { type: 'local', command: [m.command, ...m.args], environment: { LAKAR_URL: m.env.LAKAR_URL } } } } }, null, 2),
  },
  { id: 'pi', label: 'Pi', file: '~/.pi/agent/mcp.json', homepage: 'https://pi.dev', snippet: jsonSnippet },
  { id: 'vscode', label: 'VS Code', file: '~/.config/Code/User/mcp.json', homepage: 'https://code.visualstudio.com', snippet: jsonUnder('servers', (m) => ({ type: 'stdio', ...stdio(m) })) },
  { id: 'windsurf', label: 'Windsurf', file: '~/.codeium/windsurf/mcp_config.json', homepage: 'https://windsurf.com', snippet: jsonSnippet },
  { id: 'zed', label: 'Zed', file: '~/.config/zed/settings.json', homepage: 'https://zed.dev', snippet: jsonUnder('context_servers', (m) => ({ source: 'custom', ...stdio(m) })) },
  {
    id: 'other',
    label: 'Other MCP client',
    file: 'mcpServers',
    snippet: jsonSnippet,
  },
];

/** Minimal shape of a sortable row (subset of api.ts `HarnessInfo`; no import so the module stays pure). */
export type OrderableHarness = { id: string; label: string; detected: boolean; installed: boolean };

/** List groups: "Detected" (installed first, then detected but not installed) and "Not detected". */
export type HarnessGroups<T> = { detected: T[]; notDetected: T[]; other: T | undefined };

const byLabel = (a: OrderableHarness, b: OrderableHarness) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' });

/**
 * Board I6aHN order: (1) installed, (2) detected but not installed, (3) not detected — each
 * alphabetical. `other` is separate (pinned footer, not sorted). Called only on load + Rescan;
 * install/remove updates rows in place so rows do not jump under the pointer.
 */
export function groupHarnesses<T extends OrderableHarness>(rows: readonly T[]): HarnessGroups<T> {
  const list = rows.filter((r) => r.id !== 'other');
  const installed = list.filter((r) => r.detected && r.installed).sort(byLabel);
  const detected = list.filter((r) => r.detected && !r.installed).sort(byLabel);
  const notDetected = list.filter((r) => !r.detected).sort(byLabel);
  return { detected: [...installed, ...detected], notDetected, other: rows.find((r) => r.id === 'other') };
}

/** lakard URL port when not the default 7466 (the desktop app uses another port when 7466 is taken), otherwise null. */
export function nonDefaultPort(url: string): number | null {
  try {
    const port = Number(new URL(url).port || 80);
    return port === DEFAULT_PORT ? null : port;
  } catch {
    return null;
  }
}
