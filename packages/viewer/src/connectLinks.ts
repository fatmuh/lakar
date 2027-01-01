// Connect to AI (AD-C8, spec-connect-to-ai): single source of install link formats and CLI commands per AI client for
// the workspace's remote MCP URL (`/status` `mcpUrl`). Pure functions — used by `ConnectToAI.tsx` (viewer) and the MCP page
// of the login bundle (`login/McpView.tsx`, amendment AD-C10) through `connectClients()`, tested in `connectLinks.test.ts`
// by decoding back.

/** MCP entry name in every client (same as the stdio `lakar` entry). */
export const MCP_NAME = 'lakar';

/** Production MCP URL installed by the `plugins/lakar` plugin (`.mcp.json`); the plugin command only fits this URL. */
export const PLUGIN_MCP_URL = 'https://mcp.lakar.dev/mcp';

/**
 * Base64 of a UTF-8 string. `btoa` only takes Latin-1, so the string is first encoded to UTF-8 bytes
 * (`TextEncoder`), then each byte becomes one binary character before `btoa`.
 */
export function base64Utf8(text: string): string {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** Claude "Add custom connector" link (claude.ai/desktop) with the connector name and URL filled in. */
export function claudeConnectorLink(url: string): string {
  return `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Lakar&connectorUrl=${encodeURIComponent(url)}`;
}

/**
 * VS Code MCP install link: `vscode:mcp/install?<json>` wrapped in a vscode.dev redirect (the `vscode:` scheme cannot
 * be opened directly from every browser). The JSON is encoded once for the `vscode:` URI, then that URI is encoded
 * again as the redirect's `url` parameter.
 */
export function vscodeInstallLink(url: string): string {
  const config = encodeURIComponent(JSON.stringify({ name: MCP_NAME, type: 'http', url }));
  return `https://vscode.dev/redirect?url=${encodeURIComponent(`vscode:mcp/install?${config}`)}`;
}

/**
 * Grok Build install link (Cursor deeplink format): `config` = base64 of JSON `{url}`. The base64 value gets
 * `encodeURIComponent` so `+`, `/`, `=` do not change meaning in the query string.
 */
export function grokBuildInstallLink(url: string): string {
  return `https://cursor.com/install-mcp?name=${MCP_NAME}&config=${encodeURIComponent(base64Utf8(JSON.stringify({ url })))}`;
}

/** Claude Code command to add a remote MCP server. */
export function claudeCodeCommand(url: string): string {
  return `claude mcp add --transport http ${MCP_NAME} ${url}`;
}

/** Claude Code plugin command (public repo marketplace + plugin install; the production MCP URL is in the plugin). */
export function claudePluginCommands(): string[] {
  return ['claude plugin marketplace add fatmuh/lakar', `claude plugin install ${MCP_NAME}@lakar`];
}

/** Codex command: add a remote MCP server then OAuth login in the browser. */
export function codexCommands(url: string): string[] {
  return [`codex mcp add ${MCP_NAME} --url ${url}`, `codex mcp login ${MCP_NAME}`];
}

/** One AI client in "Connect to AI" / the MCP page: logo (`HARNESS_LOGOS` key), text, install link, command. */
export type ConnectClient = {
  id: 'claude' | 'vscode' | 'grok-build' | 'claude-code' | 'codex';
  /** `HARNESS_LOGOS` key for `HarnessLogoTile`. */
  logo: string;
  title: string;
  sub: string;
  /** One-click install link (opened in a new tab). */
  action?: { href: string; label: string };
  commands: string[];
  /** Extra command with an introducing sentence (Claude Code plugin — only for `PLUGIN_MCP_URL`). */
  more?: { lead: string; commands: string[] };
};

/**
 * Client list for `url`, fixed order: Claude, VS Code, Grok Build, Claude Code, Codex. Single source of text and
 * links for `ConnectToAI` and the MCP page. The plugin installs a fixed production URL (plugins/lakar/.mcp.json), so
 * it is only offered when `url` = `PLUGIN_MCP_URL`.
 */
export function connectClients(url: string): ConnectClient[] {
  return [
    { id: 'claude', logo: 'claude-desktop', title: 'Claude', sub: 'Add Lakar as a custom connector on claude.ai and Claude Desktop.', action: { href: claudeConnectorLink(url), label: 'Add to Claude' }, commands: [] },
    { id: 'vscode', logo: 'vscode', title: 'VS Code', sub: 'Install the MCP server in VS Code.', action: { href: vscodeInstallLink(url), label: 'Install in VS Code' }, commands: [] },
    {
      id: 'grok-build',
      logo: 'cursor',
      title: 'Grok Build',
      sub: 'Install the MCP server in Grok Build. The same link works in Cursor.',
      action: { href: grokBuildInstallLink(url), label: 'Install in Grok Build' },
      commands: [],
    },
    {
      id: 'claude-code',
      logo: 'claude-code',
      title: 'Claude Code',
      sub: 'Run this in a terminal, then use /mcp to sign in.',
      commands: [claudeCodeCommand(url)],
      ...(url === PLUGIN_MCP_URL ? { more: { lead: 'Or install the Lakar plugin, which adds a skill that keeps the agent on Lakar:', commands: claudePluginCommands() } } : {}),
    },
    { id: 'codex', logo: 'codex', title: 'Codex', sub: 'Add the server, then sign in from the browser window that opens.', commands: codexCommands(url) },
  ];
}
