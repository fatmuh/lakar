// Connect to AI (AD-C8, spec-connect-to-ai): satu sumber format link install dan perintah CLI per klien AI untuk
// URL MCP remote workspace (`/status` `mcpUrl`). Fungsi murni — dipakai `ConnectToAI.tsx` (viewer) dan halaman MCP
// bundle login (`login/McpView.tsx`, amandemen AD-C10) lewat `connectClients()`, dites di `connectLinks.test.ts`
// dengan decode balik.

/** Nama entri MCP di semua klien (sama dengan entri stdio `lakar`). */
export const MCP_NAME = 'lakar';

/** URL MCP produksi yang dipasang plugin `plugins/lakar` (`.mcp.json`); perintah plugin hanya cocok untuk URL ini. */
export const PLUGIN_MCP_URL = 'https://mcp.lakar.dev/mcp';

/**
 * Base64 dari string UTF-8. `btoa` hanya menerima Latin-1, jadi string di-encode ke byte UTF-8 dulu
 * (`TextEncoder`), lalu tiap byte dijadikan satu karakter biner sebelum `btoa`.
 */
export function base64Utf8(text: string): string {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** Link "Add custom connector" Claude (claude.ai/desktop) dengan nama dan URL connector terisi. */
export function claudeConnectorLink(url: string): string {
  return `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Lakar&connectorUrl=${encodeURIComponent(url)}`;
}

/**
 * Link install MCP VS Code: `vscode:mcp/install?<json>` dibungkus redirect vscode.dev (skema `vscode:` tidak
 * bisa dibuka langsung dari semua browser). JSON di-encode sekali untuk URI `vscode:`, lalu URI itu di-encode
 * lagi sebagai parameter `url` redirect.
 */
export function vscodeInstallLink(url: string): string {
  const config = encodeURIComponent(JSON.stringify({ name: MCP_NAME, type: 'http', url }));
  return `https://vscode.dev/redirect?url=${encodeURIComponent(`vscode:mcp/install?${config}`)}`;
}

/**
 * Link install Grok Build (format deeplink Cursor): `config` = base64 dari JSON `{url}`. Nilai base64 diberi
 * `encodeURIComponent` supaya `+`, `/`, `=` tidak berubah arti di query string.
 */
export function grokBuildInstallLink(url: string): string {
  return `https://cursor.com/install-mcp?name=${MCP_NAME}&config=${encodeURIComponent(base64Utf8(JSON.stringify({ url })))}`;
}

/** Perintah Claude Code untuk menambah server MCP remote. */
export function claudeCodeCommand(url: string): string {
  return `claude mcp add --transport http ${MCP_NAME} ${url}`;
}

/** Perintah plugin Claude Code (marketplace repo publik + install plugin; URL MCP produksi ada di plugin). */
export function claudePluginCommands(): string[] {
  return ['claude plugin marketplace add fatmuh/lakar', `claude plugin install ${MCP_NAME}@lakar`];
}

/** Perintah Codex: tambah server MCP remote lalu login OAuth di browser. */
export function codexCommands(url: string): string[] {
  return [`codex mcp add ${MCP_NAME} --url ${url}`, `codex mcp login ${MCP_NAME}`];
}

/** Satu klien AI di "Connect to AI" / halaman MCP: logo (kunci `HARNESS_LOGOS`), teks, link install, perintah. */
export type ConnectClient = {
  id: 'claude' | 'vscode' | 'grok-build' | 'claude-code' | 'codex';
  /** Kunci `HARNESS_LOGOS` untuk `HarnessLogoTile`. */
  logo: string;
  title: string;
  sub: string;
  /** Link install satu klik (dibuka di tab baru). */
  action?: { href: string; label: string };
  commands: string[];
  /** Perintah tambahan dengan kalimat pengantar (plugin Claude Code — hanya untuk `PLUGIN_MCP_URL`). */
  more?: { lead: string; commands: string[] };
};

/**
 * Daftar klien untuk `url`, urutan tetap: Claude, VS Code, Grok Build, Claude Code, Codex. Satu sumber teks dan
 * link untuk `ConnectToAI` dan halaman MCP. Plugin memasang URL produksi tetap (plugins/lakar/.mcp.json), jadi
 * hanya ditawarkan bila `url` = `PLUGIN_MCP_URL`.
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
