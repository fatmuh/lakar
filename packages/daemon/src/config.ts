// Konfigurasi lakard: `~/.config/lakar/config.toml` (path `LAKAR_CONFIG`, opsional) + env `LAKAR_*` (env menang).
// TOML yang didukung sengaja datar: `kunci = nilai` (string berkutip atau bilangan bulat), komentar `#`.
import { existsSync, readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_TIMEOUT_MS as EXEC_TIMEOUT_DEFAULT_MS, DEFAULT_MEMORY_BYTES as EXEC_MEMORY_DEFAULT_BYTES } from '@lakar/exec';
import { DEFAULT_LAKARD_PORT } from '@lakar/schema';

/**
 * Alamat bind default (AD-14, diubah AD-C3): loopback tetap default. `LAKAR_HOST` non-loopback hanya sah bersama
 * `LAKAR_WORKSPACE_TOKEN` (ditolak saat start bila tidak, lihat `assertBindAllowed`).
 */
export const HOST = '127.0.0.1' as const;
/** Panjang minimal `LAKAR_WORKSPACE_TOKEN` (AD-C3). Runner workspace memakai 32 byte acak. */
export const WORKSPACE_TOKEN_MIN = 16;
export const DEFAULT_PORT = DEFAULT_LAKARD_PORT;
/** Pool render AD-18: jumlah halaman hangat (default, min, maks). */
export const RENDER_PAGES_DEFAULT = 2;
export const RENDER_PAGES_MIN = 2;
export const RENDER_PAGES_MAX = 8;
const RENDER_TIMEOUT_DEFAULT_MS = 15000;
/** Anggaran waktu default satu permintaan ekspor unduhan batch. */
export const EXPORT_DEADLINE_DEFAULT_MS = 25_000;

export type DaemonConfig = {
  /** Alamat bind (default `HOST`). Non-loopback wajib bersama `workspaceToken` (AD-C3). */
  host: string;
  port: number;
  dataDir: string;
  browsersPath: string;
  execTimeoutMs: number;
  execMemoryBytes: number;
  /** Batas waktu host per sewa halaman (render + screenshot); antrean dibatasi 2× nilai ini. */
  renderTimeoutMs: number;
  /** Anggaran waktu total satu batch export-download; baris yang tidak muat dilaporkan aditif. */
  exportDeadlineMs: number;
  /** Jumlah halaman pool render (2..8). */
  renderPages: number;
  /** File key Pexels lama (satu baris key; mode 600, milik uid daemon): hanya lookup ref `pexels:` lama. */
  pexelsKeyFile: string;
  /** File key Unsplash (Access Key; mode 600, milik uid daemon). Tidak ada → penyedia foto Wikimedia → Openverse. */
  unsplashKeyFile: string;
  /** `utm_source` atribusi Unsplash (samakan dengan nama aplikasi di dashboard Unsplash). */
  unsplashAppName: string;
  /** Direktori hasil build viewer yang disajikan di `/app/` (default `packages/viewer/dist`). */
  viewerDir?: string;
  /**
   * Browser sistem untuk pool render (`chrome`, `msedge`, `auto`). Tidak diset = chromium-headless-shell Lakar di
   * `browsersPath` (default lama). Aplikasi desktop memakai `auto`: Chrome → Edge → (Linux) chromium sistem.
   */
  browserChannel?: BrowserChannel;
  /**
   * Run a site's own scripts during Import from URL (`import_scripts`): `auto` (default) only when Chromium's process
   * sandbox works on this computer, `on` always, `off` never. Scripts never reach the network either way.
   */
  importScripts?: ImportScripts;
  /** Entry server MCP stdio (`packages/mcp/dist/main.js`) yang ditampilkan di `GET /viewer/connections`. */
  mcpEntry?: string;
  /**
   * Runtime Node untuk `command` config MCP di `GET /viewer/connections` (default `process.execPath`). Aplikasi
   * desktop Windows mengisinya dengan salinan Node di luar direktori instalasi agar sesi agen tidak mengunci
   * `lakar-node.exe` saat installer memperbarui aplikasi.
   */
  mcpNode?: string;
  /** File config yang dibaca (undefined bila tidak ada). */
  configPath?: string;
  /**
   * Token workspace cloud (`LAKAR_WORKSPACE_TOKEN`, AD-C3; env saja): bila diset, setiap route kecuali `GET /healthz`
   * mewajibkan `Authorization: Bearer <token>`. Tidak pernah ditulis ke log atau pesan error.
   */
  workspaceToken?: string;
  /** Origin publik (`LAKAR_PUBLIC_ORIGIN`, mis. `https://app.lakar.dev`) yang diterima guard Origin tulis `/viewer/*`. */
  publicOrigin?: string;
  /** Mode workspace cloud (`LAKAR_CLOUD_WORKSPACE=1`): `/status` `cloud:true`, route khusus desktop → NOT_SUPPORTED. */
  cloudWorkspace?: boolean;
  /** URL server MCP remote (`LAKAR_MCP_PUBLIC_URL`) yang dilaporkan `/status` sebagai `mcpUrl`. */
  mcpPublicUrl?: string;
  /**
   * Identitas build (`LAKAR_BUILD_VERSION`, `LAKAR_BUILD_COMMIT`; env saja, diisi image cloud). `/status` melaporkannya
   * sebagai `build` (aditif) agar About viewer cloud menampilkan build yang berjalan. Ada hanya bila minimal satu env diset.
   */
  build?: BuildInfo;
};

/** Identitas build yang dilaporkan `/status.build`. */
export type BuildInfo = { version?: string; commit?: string };
/** Panjang maksimal nilai `LAKAR_BUILD_*`. */
export const BUILD_VALUE_MAX = 64;

/** Nilai `browser_channel` yang valid. */
export const BROWSER_CHANNELS = ['chrome', 'msedge', 'auto'] as const;
export type BrowserChannel = (typeof BROWSER_CHANNELS)[number];

/** Valid `import_scripts` values. */
export const IMPORT_SCRIPTS = ['auto', 'on', 'off'] as const;
export type ImportScripts = (typeof IMPORT_SCRIPTS)[number];

/** Kunci config.toml → nama env pengganti. */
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
/** Default file key Pexels. Key hanya dibaca dari file (bukan env), agar tidak tampil di environment proses. */
export const defaultPexelsKeyFile = (home = homedir()) => join(home, '.config', 'lakar', 'pexels-api-key');
/** Default file key Unsplash (Access Key). Key hanya dibaca dari file (bukan env). */
export const defaultUnsplashKeyFile = (home = homedir()) => join(home, '.config', 'lakar', 'unsplash-access-key');
export const DEFAULT_UNSPLASH_APP_NAME = 'lakar';

/** Parser TOML datar: `kunci = "str" | 'str' | 123`. Bagian `[x]`, kunci tak dikenal, atau nilai lain → Error. */
export function parseFlatToml(text: string, file: string): Partial<Record<Key, string>> {
  const out: Partial<Record<Key, string>> = {};
  text.split(/\r?\n/).forEach((raw, i) => {
    const where = `${file}:${i + 1}`;
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const m = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
    if (!m) throw new Error(`${where}: baris tidak dikenal ${JSON.stringify(line)} (hanya "kunci = nilai" datar; kunci: ${Object.keys(KEYS).join(', ')})`);
    const key = m[1]!;
    if (!(key in KEYS)) throw new Error(`${where}: kunci tak dikenal ${JSON.stringify(key)} (kunci yang dikenal: ${Object.keys(KEYS).join(', ')})`);
    if (key in out) throw new Error(`${where}: kunci ${key} ditulis dua kali`);
    let rest = m[2]!;
    let value: string;
    const dq = /^"((?:[^"\\]|\\.)*)"\s*(#.*)?$/.exec(rest);
    const sq = /^'([^']*)'\s*(#.*)?$/.exec(rest);
    const int = /^(\d+)\s*(#.*)?$/.exec(rest);
    if (dq) value = JSON.parse(`"${dq[1]}"`) as string;
    else if (sq) value = sq[1]!;
    else if (int) value = int[1]!;
    else throw new Error(`${where}: nilai ${key} tidak valid ${JSON.stringify(rest)} (string berkutip atau bilangan bulat)`);
    out[key as Key] = value;
  });
  return out;
}

function intIn(name: string, raw: string, min: number, max: number): number {
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < min || n > max) throw new Error(`${name} tidak valid: ${JSON.stringify(raw)} (harus ${min}..${max})`);
  return n;
}

/** `unsplash_app_name`: huruf kecil, angka, `_`/`-`, 1–64 (dipakai di `utm_source`). */
function unsplashAppName(v: { name: string; raw: string } | undefined): string {
  if (!v) return DEFAULT_UNSPLASH_APP_NAME;
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(v.raw)) throw new Error(`${v.name} tidak valid: ${JSON.stringify(v.raw)} (huruf kecil, angka, _ atau -; maks 64)`);
  return v.raw;
}

/** `browser_channel`: kosong → undefined (headless-shell); selain `chrome`/`msedge`/`auto` → Error. */
function browserChannel(v: { name: string; raw: string } | undefined): BrowserChannel | undefined {
  if (!v || v.raw === '') return undefined;
  if (!(BROWSER_CHANNELS as readonly string[]).includes(v.raw)) {
    throw new Error(`${v.name} tidak valid: ${JSON.stringify(v.raw)} (nilai valid: ${BROWSER_CHANNELS.join(', ')}; kosong = chromium-headless-shell Lakar)`);
  }
  return v.raw as BrowserChannel;
}

function importScripts(v: { name: string; raw: string } | undefined): ImportScripts | undefined {
  if (!v || v.raw === '') return undefined;
  if (!(IMPORT_SCRIPTS as readonly string[]).includes(v.raw)) throw new Error(`${v.name} is not valid: ${JSON.stringify(v.raw)} (use ${IMPORT_SCRIPTS.join(', ')})`);
  return v.raw as ImportScripts;
}

/** Loopback: `127.0.0.0/8`, `::1` (juga bentuk panjang/berkurung), `localhost`. */
export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (h === 'localhost' || h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
  const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  return m !== null && m.slice(1).every((o) => Number(o) <= 255);
}

/**
 * Penjaga bind AD-C3 (dipakai `loadConfig` dan `startDaemon`): bind non-loopback tanpa token workspace → Error;
 * token yang diset harus ≥ `WORKSPACE_TOKEN_MIN` karakter ASCII terlihat. Nilai token tidak pernah dicetak.
 */
export function assertBindAllowed(config: { host: string; workspaceToken?: string | undefined }): void {
  const token = config.workspaceToken;
  if (token !== undefined) {
    if (token.length < WORKSPACE_TOKEN_MIN) throw new Error(`LAKAR_WORKSPACE_TOKEN terlalu pendek (minimal ${WORKSPACE_TOKEN_MIN} karakter; isi token tidak dicetak)`);
    if (!/^[\x21-\x7e]+$/.test(token)) throw new Error('LAKAR_WORKSPACE_TOKEN tidak valid (hanya karakter ASCII terlihat, tanpa spasi; isi token tidak dicetak)');
  }
  if (!config.host.trim()) throw new Error('LAKAR_HOST kosong (default 127.0.0.1)');
  if (!isLoopbackHost(config.host) && token === undefined) {
    throw new Error(
      `bind ke ${config.host} (bukan loopback) ditolak: set LAKAR_WORKSPACE_TOKEN (minimal ${WORKSPACE_TOKEN_MIN} karakter) supaya setiap request wajib Bearer, atau pakai LAKAR_HOST=127.0.0.1`,
    );
  }
}

/** Env opsional yang dibaca hanya dari environment (bukan config.toml). */
const envValue = (env: NodeJS.ProcessEnv, name: string): string | undefined => {
  const v = env[name];
  return v !== undefined && v !== '' ? v : undefined;
};

/**
 * `LAKAR_HOST`: hanya alamat IP literal atau `localhost`; kurung IPv6 (`[::1]`) dilepas untuk `listen`. Nama host lain
 * ditolak: URL internal pool render akan memakai nama itu, padahal host-resolver render (`DAEMON_BROWSER_ARGS`)
 * memetakan semua nama selain localhost ke NOTFOUND sehingga pool tidak pernah siap.
 */
function bindHost(raw: string | undefined): string {
  if (raw === undefined) return HOST;
  const h = raw.trim().replace(/^\[(.*)\]$/, '$1');
  if (h.toLowerCase() === 'localhost') return 'localhost';
  if (isIP(h) === 0) throw new Error(`LAKAR_HOST tidak valid: ${JSON.stringify(raw)} (hanya alamat IP atau localhost, mis. 127.0.0.1, ::1, 0.0.0.0)`);
  return h;
}

/** URL http(s) mutlak, atau Error `name tidak valid`. */
function httpUrl(name: string, raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} tidak valid: ${JSON.stringify(raw)} (harus URL http:// atau https://)`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`${name} tidak valid: ${JSON.stringify(raw)} (harus URL http:// atau https://)`);
  return url;
}

/** `LAKAR_PUBLIC_ORIGIN`: origin persis (skema+host+port, tanpa path/query/kredensial) → bentuk kanonik `URL.origin`. */
function publicOrigin(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const url = httpUrl('LAKAR_PUBLIC_ORIGIN', raw);
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error(`LAKAR_PUBLIC_ORIGIN tidak valid: ${JSON.stringify(raw)} (hanya origin, mis. https://app.lakar.dev — tanpa path, query, atau kredensial)`);
  }
  return url.origin;
}

/** `LAKAR_CLOUD_WORKSPACE`: `1`/`true` → aktif, `0`/`false` → mati; nilai lain → Error. */
function cloudWorkspace(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const v = raw.trim().toLowerCase();
  if (v === '1' || v === 'true') return true;
  if (v === '0' || v === 'false') return false;
  throw new Error(`LAKAR_CLOUD_WORKSPACE tidak valid: ${JSON.stringify(raw)} (nilai valid: 1, 0, true, false)`);
}

/**
 * `LAKAR_BUILD_*`: kosong/whitespace = tidak diset; selain itu harus 1–`BUILD_VALUE_MAX` karakter ASCII terlihat
 * (0x21–0x7E, tanpa spasi) → Error yang menyebut nama env.
 */
function buildValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const raw = env[name];
  if (raw === undefined) return undefined;
  const v = raw.trim();
  if (v === '') return undefined;
  if (v.length > BUILD_VALUE_MAX || !/^[\x21-\x7e]+$/.test(v)) {
    throw new Error(`${name} tidak valid: ${JSON.stringify(raw)} (hanya karakter ASCII terlihat tanpa spasi, maks ${BUILD_VALUE_MAX})`);
  }
  return v;
}

/** Identitas build dari env; undefined bila tidak satu pun diset. */
function buildInfo(env: NodeJS.ProcessEnv): BuildInfo | undefined {
  const version = buildValue(env, 'LAKAR_BUILD_VERSION');
  const commit = buildValue(env, 'LAKAR_BUILD_COMMIT');
  if (version === undefined && commit === undefined) return undefined;
  return { ...(version !== undefined ? { version } : {}), ...(commit !== undefined ? { commit } : {}) };
}

/**
 * Baca config. `LAKAR_CONFIG` menunjuk file config (bila diset, file wajib ada); default
 * `~/.config/lakar/config.toml` opsional. Nilai salah atau kunci tak dikenal → Error (gagal start yang jelas).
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
    throw new Error(`LAKAR_CONFIG menunjuk file yang tidak ada: ${explicit}`);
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
  // Cloud mode AD-C3: env saja (bukan kunci config.toml), semuanya opsional; tanpa env = perilaku lama.
  const workspaceToken = envValue(env, 'LAKAR_WORKSPACE_TOKEN');
  // Kompatibel mundur (AD-14): tanpa token workspace, LAKAR_HOST diabaikan seperti dulu (host terkunci loopback),
  // jadi config lama yang kebetulan menyetelnya tetap start. LAKAR_HOST hanya berlaku bersama LAKAR_WORKSPACE_TOKEN.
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
