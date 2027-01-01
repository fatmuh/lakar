// lakard configuration: `~/.config/lakar/config.toml` (path `LAKAR_CONFIG`, optional) + `LAKAR_*` env (env wins).
// The supported TOML is deliberately flat: `key = value` (quoted string or integer), `#` comments.
import { existsSync, readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_TIMEOUT_MS as EXEC_TIMEOUT_DEFAULT_MS, DEFAULT_MEMORY_BYTES as EXEC_MEMORY_DEFAULT_BYTES } from '@lakar/exec';
import { DEFAULT_LAKARD_PORT } from '@lakar/schema';

/**
 * Default bind address (AD-14, changed by AD-C3): loopback stays the default. A non-loopback `LAKAR_HOST` is only valid
 * together with `LAKAR_WORKSPACE_TOKEN` (otherwise rejected at start, see `assertBindAllowed`).
 */
export const HOST = '127.0.0.1' as const;
/** Minimum length of `LAKAR_WORKSPACE_TOKEN` (AD-C3). The workspace runner uses 32 random bytes. */
export const WORKSPACE_TOKEN_MIN = 16;
export const DEFAULT_PORT = DEFAULT_LAKARD_PORT;
/** Render pool AD-18: number of warm pages (default, min, max). */
export const RENDER_PAGES_DEFAULT = 2;
export const RENDER_PAGES_MIN = 2;
export const RENDER_PAGES_MAX = 8;
const RENDER_TIMEOUT_DEFAULT_MS = 15000;
/** Default time budget for one batch download export request. */
export const EXPORT_DEADLINE_DEFAULT_MS = 25_000;

export type DaemonConfig = {
  /** Bind address (default `HOST`). Non-loopback requires `workspaceToken` too (AD-C3). */
  host: string;
  port: number;
  dataDir: string;
  browsersPath: string;
  execTimeoutMs: number;
  execMemoryBytes: number;
  /** Host time limit per page lease (render + screenshot); the queue is limited to 2× this value. */
  renderTimeoutMs: number;
  /** Total time budget of one export-download batch; rows that do not fit are reported additively. */
  exportDeadlineMs: number;
  /** Number of render pool pages (2..8). */
  renderPages: number;
  /** Legacy Pexels key file (one key line; mode 600, owned by the daemon uid): only for old `pexels:` ref lookups. */
  pexelsKeyFile: string;
  /** Unsplash key file (Access Key; mode 600, owned by the daemon uid). Absent → photo providers Wikimedia → Openverse. */
  unsplashKeyFile: string;
  /** `utm_source` of the Unsplash attribution (match the app name in the Unsplash dashboard). */
  unsplashAppName: string;
  /** Viewer build directory served at `/app/` (default `packages/viewer/dist`). */
  viewerDir?: string;
  /**
   * System browser for the render pool (`chrome`, `msedge`, `auto`). Unset = Lakar's chromium-headless-shell in
   * `browsersPath` (old default). The desktop app uses `auto`: Chrome → Edge → (Linux) system chromium.
   */
  browserChannel?: BrowserChannel;
  /**
   * Run a site's own scripts during Import from URL (`import_scripts`): `auto` (default) only when Chromium's process
   * sandbox works on this computer, `on` always, `off` never. Scripts never reach the network either way.
   */
  importScripts?: ImportScripts;
  /** MCP stdio server entry (`packages/mcp/dist/main.js`) shown in `GET /viewer/connections`. */
  mcpEntry?: string;
  /**
   * Node runtime for the MCP config `command` in `GET /viewer/connections` (default `process.execPath`). The Windows
   * desktop app sets it to a Node copy outside the install directory so agent sessions do not lock
   * `lakar-node.exe` while the installer updates the app.
   */
  mcpNode?: string;
  /** Config file that was read (undefined if none). */
  configPath?: string;
  /**
   * Cloud workspace token (`LAKAR_WORKSPACE_TOKEN`, AD-C3; env only): when set, every route except `GET /healthz`
   * requires `Authorization: Bearer <token>`. Never written to logs or error messages.
   */
  workspaceToken?: string;
  /** Public origin (`LAKAR_PUBLIC_ORIGIN`, e.g. `https://app.lakar.dev`) accepted by the `/viewer/*` write Origin guard. */
  publicOrigin?: string;
  /** Cloud workspace mode (`LAKAR_CLOUD_WORKSPACE=1`): `/status` `cloud:true`, desktop-only routes → NOT_SUPPORTED. */
  cloudWorkspace?: boolean;
  /** Remote MCP server URL (`LAKAR_MCP_PUBLIC_URL`) reported by `/status` as `mcpUrl`. */
  mcpPublicUrl?: string;
  /**
   * Build identity (`LAKAR_BUILD_VERSION`, `LAKAR_BUILD_COMMIT`; env only, set by the cloud image). `/status` reports it
   * as `build` (additive) so the cloud viewer's About shows the running build. Present only when at least one env is set.
   */
  build?: BuildInfo;
};

/** Build identity reported by `/status.build`. */
export type BuildInfo = { version?: string; commit?: string };
/** Maximum length of a `LAKAR_BUILD_*` value. */
export const BUILD_VALUE_MAX = 64;

/** Valid `browser_channel` values. */
export const BROWSER_CHANNELS = ['chrome', 'msedge', 'auto'] as const;
export type BrowserChannel = (typeof BROWSER_CHANNELS)[number];

/** Valid `import_scripts` values. */
export const IMPORT_SCRIPTS = ['auto', 'on', 'off'] as const;
export type ImportScripts = (typeof IMPORT_SCRIPTS)[number];

/** config.toml key → overriding env name. */
const KEYS = {
  port: 'LAKAR_PORT',
  data_dir: 'LAKAR_DATA_DIR',
  browsers_path: 'LAKAR_BROWSERS_PATH',
  render_pages: 'LAKAR_RENDER_PAGES',
  render_timeout_ms: 'LAKAR_RENDER_TIMEOUT_MS',
  export_deadline_ms: 'LAKAR_EXPORT_DEADLINE_MS',
  pexels_key_file: 'LAKAR_PEXELS_KEY_FILE',
  unsplash_key_file: 'LAKAR_UNSPLASH_KEY_FILE',
  unsplash_app_name: 'LAKAR_UNSPLASH_APP_NAME',
  browser_channel: 'LAKAR_BROWSER_CHANNEL',
  import_scripts: 'LAKAR_IMPORT_SCRIPTS',
  viewer_dir: 'LAKAR_VIEWER_DIR',
  mcp_entry: 'LAKAR_MCP_ENTRY',
  mcp_node: 'LAKAR_MCP_NODE',
} as const;
type Key = keyof typeof KEYS;

export const defaultConfigPath = (home = homedir()) => join(home, '.config', 'lakar', 'config.toml');
/** Default Pexels key file. The key is only read from a file (not env), so it does not show in the process environment. */
export const defaultPexelsKeyFile = (home = homedir()) => join(home, '.config', 'lakar', 'pexels-api-key');
/** Default Unsplash key file (Access Key). The key is only read from a file (not env). */
export const defaultUnsplashKeyFile = (home = homedir()) => join(home, '.config', 'lakar', 'unsplash-access-key');
export const DEFAULT_UNSPLASH_APP_NAME = 'lakar';

/** Flat TOML parser: `key = "str" | 'str' | 123`. A `[x]` section, unknown key, or other value → Error. */
export function parseFlatToml(text: string, file: string): Partial<Record<Key, string>> {
  const out: Partial<Record<Key, string>> = {};
  text.split(/\r?\n/).forEach((raw, i) => {
    const where = `${file}:${i + 1}`;
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const m = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
    if (!m) throw new Error(`${where}: unrecognized line ${JSON.stringify(line)} (only flat "key = value"; keys: ${Object.keys(KEYS).join(', ')})`);
    const key = m[1]!;
    if (!(key in KEYS)) throw new Error(`${where}: unknown key ${JSON.stringify(key)} (known keys: ${Object.keys(KEYS).join(', ')})`);
    if (key in out) throw new Error(`${where}: key ${key} is written twice`);
    let rest = m[2]!;
    let value: string;
    const dq = /^"((?:[^"\\]|\\.)*)"\s*(#.*)?$/.exec(rest);
    const sq = /^'([^']*)'\s*(#.*)?$/.exec(rest);
    const int = /^(\d+)\s*(#.*)?$/.exec(rest);
    if (dq) value = JSON.parse(`"${dq[1]}"`) as string;
    else if (sq) value = sq[1]!;
    else if (int) value = int[1]!;
    else throw new Error(`${where}: invalid value for ${key} ${JSON.stringify(rest)} (quoted string or integer)`);
    out[key as Key] = value;
  });
  return out;
}

function intIn(name: string, raw: string, min: number, max: number): number {
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < min || n > max) throw new Error(`invalid ${name}: ${JSON.stringify(raw)} (must be ${min}..${max})`);
  return n;
}

/** `unsplash_app_name`: lowercase letters, digits, `_`/`-`, 1–64 (used in `utm_source`). */
function unsplashAppName(v: { name: string; raw: string } | undefined): string {
  if (!v) return DEFAULT_UNSPLASH_APP_NAME;
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(v.raw)) throw new Error(`invalid ${v.name}: ${JSON.stringify(v.raw)} (lowercase letters, digits, _ or -; at most 64)`);
  return v.raw;
}

/** `browser_channel`: empty → undefined (headless-shell); anything but `chrome`/`msedge`/`auto` → Error. */
function browserChannel(v: { name: string; raw: string } | undefined): BrowserChannel | undefined {
  if (!v || v.raw === '') return undefined;
  if (!(BROWSER_CHANNELS as readonly string[]).includes(v.raw)) {
    throw new Error(`invalid ${v.name}: ${JSON.stringify(v.raw)} (valid values: ${BROWSER_CHANNELS.join(', ')}; empty = Lakar's chromium-headless-shell)`);
  }
  return v.raw as BrowserChannel;
}

function importScripts(v: { name: string; raw: string } | undefined): ImportScripts | undefined {
  if (!v || v.raw === '') return undefined;
  if (!(IMPORT_SCRIPTS as readonly string[]).includes(v.raw)) throw new Error(`${v.name} is not valid: ${JSON.stringify(v.raw)} (use ${IMPORT_SCRIPTS.join(', ')})`);
  return v.raw as ImportScripts;
}

/** Loopback: `127.0.0.0/8`, `::1` (also long/bracketed forms), `localhost`. */
export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (h === 'localhost' || h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
  const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  return m !== null && m.slice(1).every((o) => Number(o) <= 255);
}

/**
 * AD-C3 bind guard (used by `loadConfig` and `startDaemon`): non-loopback bind without a workspace token → Error;
 * a set token must be ≥ `WORKSPACE_TOKEN_MIN` visible ASCII characters. The token value is never printed.
 */
export function assertBindAllowed(config: { host: string; workspaceToken?: string | undefined }): void {
  const token = config.workspaceToken;
  if (token !== undefined) {
    if (token.length < WORKSPACE_TOKEN_MIN) throw new Error(`LAKAR_WORKSPACE_TOKEN is too short (at least ${WORKSPACE_TOKEN_MIN} characters; the token is not printed)`);
    if (!/^[\x21-\x7e]+$/.test(token)) throw new Error('invalid LAKAR_WORKSPACE_TOKEN (visible ASCII characters only, no spaces; the token is not printed)');
  }
  if (!config.host.trim()) throw new Error('LAKAR_HOST is empty (default 127.0.0.1)');
  if (!isLoopbackHost(config.host) && token === undefined) {
    throw new Error(
      `bind to ${config.host} (not loopback) rejected: set LAKAR_WORKSPACE_TOKEN (at least ${WORKSPACE_TOKEN_MIN} characters) so every request requires Bearer, or use LAKAR_HOST=127.0.0.1`,
    );
  }
}

/** Optional env read only from the environment (not config.toml). */
const envValue = (env: NodeJS.ProcessEnv, name: string): string | undefined => {
  const v = env[name];
  return v !== undefined && v !== '' ? v : undefined;
};

/**
 * `LAKAR_HOST`: only a literal IP address or `localhost`; IPv6 brackets (`[::1]`) are removed for `listen`. Other host
 * names are rejected: the render pool's internal URL would use that name, while the render host resolver (`DAEMON_BROWSER_ARGS`)
 * maps every name but localhost to NOTFOUND, so the pool would never be ready.
 */
function bindHost(raw: string | undefined): string {
  if (raw === undefined) return HOST;
  const h = raw.trim().replace(/^\[(.*)\]$/, '$1');
  if (h.toLowerCase() === 'localhost') return 'localhost';
  if (isIP(h) === 0) throw new Error(`invalid LAKAR_HOST: ${JSON.stringify(raw)} (only an IP address or localhost, e.g. 127.0.0.1, ::1, 0.0.0.0)`);
  return h;
}

/** Absolute http(s) URL, or Error `invalid name`. */
function httpUrl(name: string, raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`invalid ${name}: ${JSON.stringify(raw)} (must be an http:// or https:// URL)`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`invalid ${name}: ${JSON.stringify(raw)} (must be an http:// or https:// URL)`);
  return url;
}

/** `LAKAR_PUBLIC_ORIGIN`: an exact origin (scheme+host+port, no path/query/credentials) → canonical `URL.origin`. */
function publicOrigin(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const url = httpUrl('LAKAR_PUBLIC_ORIGIN', raw);
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error(`invalid LAKAR_PUBLIC_ORIGIN: ${JSON.stringify(raw)} (origin only, e.g. https://app.lakar.dev — no path, query, or credentials)`);
  }
  return url.origin;
}

/** `LAKAR_CLOUD_WORKSPACE`: `1`/`true` → on, `0`/`false` → off; other values → Error. */
function cloudWorkspace(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const v = raw.trim().toLowerCase();
  if (v === '1' || v === 'true') return true;
  if (v === '0' || v === 'false') return false;
  throw new Error(`invalid LAKAR_CLOUD_WORKSPACE: ${JSON.stringify(raw)} (valid values: 1, 0, true, false)`);
}

/**
 * `LAKAR_BUILD_*`: empty/whitespace = unset; otherwise it must be 1–`BUILD_VALUE_MAX` visible ASCII characters
 * (0x21–0x7E, no spaces) → Error naming the env.
 */
function buildValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const raw = env[name];
  if (raw === undefined) return undefined;
  const v = raw.trim();
  if (v === '') return undefined;
  if (v.length > BUILD_VALUE_MAX || !/^[\x21-\x7e]+$/.test(v)) {
    throw new Error(`invalid ${name}: ${JSON.stringify(raw)} (visible ASCII characters without spaces only, at most ${BUILD_VALUE_MAX})`);
  }
  return v;
}

/** Build identity from env; undefined when none is set. */
function buildInfo(env: NodeJS.ProcessEnv): BuildInfo | undefined {
  const version = buildValue(env, 'LAKAR_BUILD_VERSION');
  const commit = buildValue(env, 'LAKAR_BUILD_COMMIT');
  if (version === undefined && commit === undefined) return undefined;
  return { ...(version !== undefined ? { version } : {}), ...(commit !== undefined ? { commit } : {}) };
}

/**
 * Read the config. `LAKAR_CONFIG` points at a config file (if set, the file must exist); the default
 * `~/.config/lakar/config.toml` is optional. Bad value or unknown key → Error (a clear start failure).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): DaemonConfig {
  const home = homedir();
  const explicit = env.LAKAR_CONFIG;
  const path = explicit || defaultConfigPath(home);
  let file: Partial<Record<Key, string>> = {};
  let configPath: string | undefined;
  if (existsSync(path)) {
    file = parseFlatToml(readFileSync(path, 'utf8'), path);
    configPath = path;
  } else if (explicit) {
    throw new Error(`LAKAR_CONFIG points at a file that does not exist: ${explicit}`);
  }
  const pick = (key: Key): { name: string; raw: string } | undefined => {
    const fromEnv = env[KEYS[key]];
    if (fromEnv !== undefined && fromEnv !== '') return { name: KEYS[key], raw: fromEnv };
    const fromFile = file[key];
    return fromFile !== undefined ? { name: `${path}: ${key}`, raw: fromFile } : undefined;
  };
  const port = pick('port');
  const pages = pick('render_pages');
  const timeout = pick('render_timeout_ms');
  const exportDeadline = pick('export_deadline_ms');
  const channel = browserChannel(pick('browser_channel'));
  const scripts = importScripts(pick('import_scripts'));
  const viewerDir = pick('viewer_dir')?.raw;
  const mcpEntry = pick('mcp_entry')?.raw;
  const mcpNode = pick('mcp_node')?.raw;
  // Cloud mode AD-C3: env only (not config.toml keys), all optional; without env = old behaviour.
  const workspaceToken = envValue(env, 'LAKAR_WORKSPACE_TOKEN');
  // Backward compatible (AD-14): without a workspace token, LAKAR_HOST is ignored as before (host locked to loopback),
  // so old configs that happen to set it still start. LAKAR_HOST only applies together with LAKAR_WORKSPACE_TOKEN.
  const host = workspaceToken === undefined ? HOST : bindHost(envValue(env, 'LAKAR_HOST'));
  const origin = publicOrigin(envValue(env, 'LAKAR_PUBLIC_ORIGIN'));
  const cloud = cloudWorkspace(envValue(env, 'LAKAR_CLOUD_WORKSPACE'));
  const mcpPublicUrl = envValue(env, 'LAKAR_MCP_PUBLIC_URL');
  if (mcpPublicUrl !== undefined) httpUrl('LAKAR_MCP_PUBLIC_URL', mcpPublicUrl);
  const build = buildInfo(env);
  assertBindAllowed({ host, workspaceToken });
  return {
    host,
    port: port ? intIn(port.name, port.raw, 0, 65535) : DEFAULT_PORT,
    dataDir: pick('data_dir')?.raw || join(home, '.local', 'share', 'lakar'),
    browsersPath: pick('browsers_path')?.raw || join(home, '.cache', 'lakar', 'ms-playwright'),
    execTimeoutMs: EXEC_TIMEOUT_DEFAULT_MS,
    execMemoryBytes: EXEC_MEMORY_DEFAULT_BYTES,
    renderTimeoutMs: timeout ? intIn(timeout.name, timeout.raw, 100, 600_000) : RENDER_TIMEOUT_DEFAULT_MS,
    exportDeadlineMs: exportDeadline ? intIn(exportDeadline.name, exportDeadline.raw, 100, 600_000) : EXPORT_DEADLINE_DEFAULT_MS,
    renderPages: pages ? intIn(pages.name, pages.raw, RENDER_PAGES_MIN, RENDER_PAGES_MAX) : RENDER_PAGES_DEFAULT,
    pexelsKeyFile: pick('pexels_key_file')?.raw || defaultPexelsKeyFile(home),
    unsplashKeyFile: pick('unsplash_key_file')?.raw || defaultUnsplashKeyFile(home),
    unsplashAppName: unsplashAppName(pick('unsplash_app_name')),
    ...(viewerDir ? { viewerDir } : {}),
    ...(channel ? { browserChannel: channel } : {}),
    ...(scripts ? { importScripts: scripts } : {}),
    ...(mcpEntry ? { mcpEntry } : {}),
    ...(mcpNode ? { mcpNode } : {}),
    ...(configPath ? { configPath } : {}),
    ...(workspaceToken !== undefined ? { workspaceToken } : {}),
    ...(origin ? { publicOrigin: origin } : {}),
    ...(cloud ? { cloudWorkspace: true } : {}),
    ...(mcpPublicUrl !== undefined ? { mcpPublicUrl } : {}),
    ...(build ? { build } : {}),
  };
}
