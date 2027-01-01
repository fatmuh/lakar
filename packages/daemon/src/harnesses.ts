// Route `/viewer/connections/harnesses*` (halaman Connections → "Install in an agent"): deteksi harness yang
// terpasang di mesin lalu pasang/hapus/pulihkan entri server MCP `lakar` di file config-nya. Katalog 16 harness
// (spec-agent-install-acp): empat lama (Claude Code, Codex, Pi, OpenCode) + Amp, Claude Desktop, Cline, Continue,
// Cursor, Gemini CLI, Goose, Junie, Kiro, VS Code, Windsurf, Zed — id baru aditif. Tiap format file (JSON, JSONC,
// TOML, YAML) punya codec murni (scan/merge/strip). Semua tulis memakai backup `<file>.bak` byte-identik + `writeFileAtomic` (assets.ts),
// dan merge tidak menimpa key/section lain. Kegagalan sebelum tulis tidak mengubah apa pun ("Nothing was
// changed"). Deteksi = file config atau marker-dir/env-override ada (binary di PATH tidak dicek — Rescan murah).
// Semua deteksi/IO lewat `deps` yang diinjeksikan (home/env/platform/fs/reveal) supaya tes memakai home palsu
// tanpa men-stub `process.env`. Route baru hanya di bawah `/viewer/*`; guard Origin server.ts berlaku otomatis
// untuk non-GET. Log hanya `lakard: <aksi> <id> → <state>` — tidak pernah path absolut, isi file, atau nilai env.
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { LakarError, errorMessage } from '@lakar/schema';
import { writeFileAtomic } from './assets.js';
import { resolveMcpEntry, resolveMcpNode, type McpServerConfig } from './connections.js';
import { getPath, jsoncDelete, jsoncSet, parseJsonc } from './harness-jsonc.js';
import { continueBlock, continueServers, gooseEntryLines, yamlDeleteEntry, yamlEntryMatches, yamlGetEntry, yamlSetEntry } from './harness-yaml.js';

export { stripJsonComments } from './harness-jsonc.js';

/** State baris harness (GET): `failed` hanya muncul sebagai hasil POST (bukan hasil scan). */
export type HarnessState = 'installed' | 'not-installed' | 'not-found' | 'manual';
/** State hasil POST install/uninstall. */
export type HarnessResultState = HarnessState | 'failed';
/** Format file config; `yaml` aditif (Goose, Continue). */
export type HarnessFormat = 'json' | 'toml' | 'jsonc' | 'yaml' | 'manual';

export type HarnessInfo = {
  id: string;
  label: string;
  state: HarnessState;
  /** Path file config yang akan ditulis; null untuk `other` (manual). */
  configPath: string | null;
  detected: boolean;
  installed: boolean;
  /** Entri `lakar` di config sama dengan entri MCP yang akan ditulis sekarang. */
  matches: boolean;
  format: HarnessFormat;
  /** Snippet yang ditambahkan (untuk dialog Confirm); null bila entry MCP tidak ada. */
  preview: string | null;
  /** Jumlah baris `preview` (badge "Adds N lines"). */
  linesAdded: number;
  /** File config sudah ada (aditif). Terdeteksi tanpa file → Install membuatnya ("will be created"). */
  configExists: boolean;
};

export type HarnessResult = { id: string; state: HarnessResultState; message?: string; backup?: string };
export type HarnessRevertResult = { id: string; restored: boolean };
export type HarnessRevealResult = { id: string; opened: boolean };

/**
 * Dependency terinjeksi untuk deteksi dan reveal; default-nya IO nyata. Tes mengganti `home`, `env`,
 * `platform`, dan `reveal` sehingga home user asli dan `process.env` tidak disentuh.
 */
export type HarnessDeps = {
  home: () => string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  exists: (path: string) => boolean;
  isDir: (path: string) => boolean;
  /** Buka file config di file manager OS (default: explorer /select, open -R, xdg-open dir). */
  reveal: (file: string) => void;
};

export type HarnessRoutesOptions = {
  host: string;
  /** Port config: dipakai bila server belum listen (tes inject). */
  port: number;
  /** Entry MCP dari config (`mcp_entry` / `LAKAR_MCP_ENTRY`); tidak diset → `DEFAULT_MCP_ENTRY`. */
  mcpEntry?: string;
  /** Runtime Node khusus MCP dari config (`mcp_node` / `LAKAR_MCP_NODE`). */
  mcpNode?: string;
  /** Runtime Node fallback untuk `command` (default `process.execPath`). */
  nodePath?: string;
  /** Dependency deteksi/IO (parsial; sisanya default nyata). */
  deps?: Partial<HarnessDeps>;
  /** Pencatat hasil aksi (`lakard: <aksi> <id> → <state>`). Default `console.warn`. */
  log?: (message: string) => void;
};

/** Buka `file` di file manager OS: Windows `explorer /select,<file>`, macOS `open -R`, Linux `xdg-open <dir>`. */
function osReveal(file: string, platform: NodeJS.Platform): void {
  const cmd = platform === 'win32' ? 'explorer' : platform === 'darwin' ? 'open' : 'xdg-open';
  const args = platform === 'win32' ? [`/select,${file}`] : platform === 'darwin' ? ['-R', file] : [dirname(file)];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch {
    // file manager tidak tersedia: diabaikan (respons route tetap opened sesuai hasil spawn)
  }
}

const defaultDeps = (): HarnessDeps => ({
  home: homedir,
  env: process.env,
  platform: process.platform,
  exists: existsSync,
  isDir: (p) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
  reveal: (file) => osReveal(file, process.platform),
});

const isEnoent = (e: unknown) => {
  const code = (e as NodeJS.ErrnoException)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR';
};

/** String TOML (basic string; escape setara JSON, aman untuk path Windows dengan backslash). */
const toml = (s: string) => JSON.stringify(s);

const deepEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
};

/** Entri `mcpServers.lakar` untuk file JSON (claude-code, pi). */
const jsonEntry = (mcp: McpServerConfig): Record<string, unknown> => ({ command: mcp.command, args: [...mcp.args], env: { LAKAR_URL: mcp.env.LAKAR_URL } });

/** Entri `mcp.servers.lakar` untuk OpenCode (command = array per bentuk config opencode). */
const opencodeEntry = (mcp: McpServerConfig): Record<string, unknown> => ({
  type: 'local',
  command: [mcp.command, ...mcp.args],
  environment: { LAKAR_URL: mcp.env.LAKAR_URL },
});

/** Blok TOML `[mcp_servers.lakar]` untuk `~/.codex/config.toml`. */
const codexBlock = (mcp: McpServerConfig): string =>
  ['[mcp_servers.lakar]', `command = ${toml(mcp.command)}`, `args = [${mcp.args.map(toml).join(', ')}]`, `env = { LAKAR_URL = ${toml(mcp.env.LAKAR_URL)} }`].join('\n');

// ---- Bantu TOML (text surgery, section lain utuh byte-per-byte) ----

/** Header tabel `[mcp_servers.lakar]` (segmen `lakar` boleh di-quote) atau sub-tabelnya, komentar ditoleransi. */
const LAKAR_TABLE_HEADER = /^\s*\[\s*mcp_servers\s*\.\s*["']?lakar["']?(?:\s*\]|\s*\.[^\]]*\])\s*(?:#.*)?$/;
/** Bentuk dotted-key `mcp_servers.lakar.<key> = …` — tidak bisa distrip/ditimpa blok; gagalkan manual. */
const DOTTED_LAKAR = /^\s*mcp_servers\s*\.\s*["']?lakar["']?\s*\./m;
/** Header tabel TOML mana pun sampai akhir baris (penanda akhir blok), termasuk array-of-tables `[[x]]`
 * dan key quoted arbitrer (`[projects."/home/x"]`, `[a@b:c]` — charset sengaja tidak dibatasi). */
const TABLE_HEADER = /^\s*\[+.+?\]+\s*(?:#.*)?$/;
/** Header section `[mcp_servers]` polos — entri `lakar = {…}` inline di dalamnya tidak bisa dikelola blok. */
const MCP_SERVERS_SECTION = /^\s*\[\s*mcp_servers\s*\]\s*(?:#.*)?$/;
/** Bentuk inline `mcp_servers = { …lakar… }` di akar — tidak bisa distrip/ditimpa blok; gagalkan manual. */
const INLINE_MCP_LAKAR = /^\s*mcp_servers\s*=\s*\{[^}\n]*\blakar\b/m;

/**
 * Buang semua blok `[mcp_servers.lakar(.…)]` (header sampai header tabel berikut / EOF).
 * Konten di luar blok utuh byte-per-byte — baris kosong hanya dirapikan di sambungan blok yang dibuang.
 */
function stripCodexLakar(text: string): string {
  const out: string[] = [];
  let skip = false;
  let removed = false;
  for (const line of text.split('\n')) {
    if (LAKAR_TABLE_HEADER.test(line)) {
      removed = true;
      skip = true;
      // Baris kosong yang menempel blok ikut dibuang; bila blok di tengah, satu baris kosong
      // disisipkan kembali saat header tabel berikut ditemui.
      while (out.length && out[out.length - 1] === '') out.pop();
      continue;
    }
    if (skip && TABLE_HEADER.test(line)) {
      skip = false;
      if (out.length) out.push('');
    }
    if (!skip) out.push(line);
  }
  if (!removed) return text;
  const joined = out.join('\n');
  if (joined.trim() === '') return '';
  return joined.endsWith('\n') ? joined : `${joined}\n`;
}

/** Gabung blok `lakar` baru ke config.toml: blok lama diganti (bukan dobel), section lain utuh. */
function mergeCodexToml(text: string | undefined, mcp: McpServerConfig): { ok: true; out: string } {
  const base = text === undefined ? '' : stripCodexLakar(text);
  const out = base ? `${base}\n${codexBlock(mcp)}\n` : `${codexBlock(mcp)}\n`;
  return { ok: true, out };
}

/** `lakar` ada sebagai entri inline di `[mcp_servers]` (`lakar = {…}`) atau `mcp_servers = {lakar …}` —
 * bentuk ini tidak bisa distrip/ditimpa blok seperti `[mcp_servers.lakar]`, jadi gagalkan ke manual. */
function hasInlineCodexLakar(text: string): boolean {
  if (INLINE_MCP_LAKAR.test(text)) return true;
  let inServers = false;
  for (const line of text.split('\n')) {
    if (TABLE_HEADER.test(line)) inServers = MCP_SERVERS_SECTION.test(line);
    else if (inServers && /^\s*lakar\s*=/.test(line)) return true;
  }
  return false;
}

/** `installed` = ada blok lakar; `matches` = command/args/LAKAR_URL blok pertama sama dengan entri kini. */
function scanCodexToml(text: string, mcp: McpServerConfig | null): { installed: boolean; matches: boolean } {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => LAKAR_TABLE_HEADER.test(l));
  // Bentuk dotted-key/inline dianggap terpasang (ada entri lakar) tapi tidak bisa dibanding/ditulis otomatis.
  if (start === -1) {
    return DOTTED_LAKAR.test(text) || hasInlineCodexLakar(text) ? { installed: true, matches: false } : { installed: false, matches: false };
  }
  const end = lines.findIndex((l, i) => i > start && TABLE_HEADER.test(l));
  const block = lines.slice(start, end === -1 ? undefined : end).join('\n');
  if (!mcp) return { installed: true, matches: false };
  const cmd = /^\s*command\s*=\s*("(?:[^"\\]|\\.)*")/m.exec(block);
  const args = /^\s*args\s*=\s*(\[[^\]]*\])/m.exec(block);
  const env = /LAKAR_URL\s*=\s*("(?:[^"\\]|\\.)*")/.exec(block);
  try {
    const matches =
      !!cmd && !!args && !!env && JSON.parse(cmd[1]!) === mcp.command && deepEqual(JSON.parse(args[1]!), mcp.args) && JSON.parse(env[1]!) === mcp.env.LAKAR_URL;
    return { installed: true, matches };
  } catch {
    return { installed: true, matches: false };
  }
}

// ---- Bantu JSON / JSONC (bentuk lama: parse → merge → tulis ulang JSON rapi) ----

/** Parse JSON/JSONC jadi objek; rusak atau bukan objek → null. JSONC menoleransi komentar dan trailing comma. */
function parseObject(text: string, jsonc: boolean): Record<string, unknown> | null {
  if (jsonc) return asObject(parseJsonc(text));
  try {
    return asObject(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

const asObject = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** Bungkus `value` di bawah `path` (`['mcp','servers']` → `{mcp:{servers:value}}`). */
const nest = (path: readonly string[], value: unknown): unknown => path.reduceRight<unknown>((v, k) => ({ [k]: v }), value);

/** `obj` di `path` hanya berisi satu key di tiap level dan berakhir di `{lakar}` (file buatan install). */
function containsOnlyLakar(obj: unknown, path: readonly string[]): boolean {
  let cur = asObject(obj);
  for (const k of [...path, 'lakar']) {
    if (!cur || Object.keys(cur).length !== 1 || !(k in cur)) return false;
    if (k === 'lakar') return true;
    cur = asObject(cur[k]);
  }
  return false;
}

/** `installed`/`matches` entri `lakar` di bawah `path` objek hasil parse. */
function scanParsed(obj: unknown, path: readonly string[], entry: Record<string, unknown> | null): { installed: boolean; matches: boolean } {
  const lakar = asObject(getPath(obj, [...path, 'lakar']));
  if (!lakar) return { installed: false, matches: false };
  return { installed: true, matches: entry !== null && deepEqual(lakar, entry) };
}

/** Level path pertama yang sudah ada tapi bukan objek (mis. `mcpServers: []`); null bila semua objek/absen. */
function nonObjectAt(obj: Record<string, unknown>, path: readonly string[]): string | null {
  let cur: unknown = obj;
  for (let k = 0; k < path.length; k++) {
    const next = (cur as Record<string, unknown>)[path[k]!];
    if (next === undefined) return null;
    if (!asObject(next)) return path.slice(0, k + 1).join('.');
    cur = next;
  }
  return null;
}

// ---- Codec per format file config ----

type Scan = { installed: boolean; matches: boolean };
type Merge = { ok: true; out: string } | { ok: false; message: string };
/** null = tidak ada entri lakar (tidak ditulis); `out:null` = hapus file (file blok milik Lakar). */
type Strip = { ok: true; out: string | null } | { ok: false; message: string } | null;

/** Cara membaca/menulis entri `lakar` di satu jenis file config. Semua murni (teks masuk, teks keluar). */
type Codec = {
  format: HarnessFormat;
  scan: (text: string, mcp: McpServerConfig | null) => Scan;
  /** `text` undefined = file belum ada. */
  merge: (text: string | undefined, mcp: McpServerConfig) => Merge;
  strip: (text: string) => Strip;
  /** File hanya berisi entri lakar (revert tanpa `.bak` boleh menghapusnya). */
  onlyLakar: (text: string) => boolean;
  preview: (mcp: McpServerConfig) => string;
};

const invalid = (label: string) => `file config bukan ${label} valid`;
const notObject = (at: string) => `${at} di file config bukan objek; sunting manual`;

/** Codec bentuk lama (claude-code, pi, opencode): parse → set → tulis ulang JSON rapi 2 spasi. */
function objectCodec(format: 'json' | 'jsonc', path: readonly string[], entry: (mcp: McpServerConfig) => Record<string, unknown>): Codec {
  const jsonc = format === 'jsonc';
  const label = jsonc ? 'JSONC' : 'JSON';
  return {
    format,
    scan: (text, mcp) => scanParsed(parseObject(text, jsonc), path, mcp ? entry(mcp) : null),
    merge: (text, mcp) => {
      const obj = text === undefined ? {} : parseObject(text, jsonc);
      if (!obj) return { ok: false, message: invalid(label) };
      const bad = nonObjectAt(obj, path);
      if (bad) return { ok: false, message: notObject(bad) };
      let cur = obj;
      for (const k of path) cur = cur[k] = { ...(asObject(cur[k]) ?? {}) };
      cur.lakar = entry(mcp);
      return { ok: true, out: `${JSON.stringify(obj, null, 2)}\n` };
    },
    strip: (text) => {
      const obj = parseObject(text, jsonc);
      if (!obj) return { ok: false, message: invalid(label) };
      const servers = asObject(getPath(obj, path));
      if (!servers || !('lakar' in servers)) return null;
      delete servers.lakar;
      return { ok: true, out: `${JSON.stringify(obj, null, 2)}\n` };
    },
    onlyLakar: (text) => containsOnlyLakar(parseObject(text, jsonc), path),
    preview: (mcp) => JSON.stringify(nest(path, { lakar: entry(mcp) }), null, 2),
  };
}

/**
 * Codec JSON/JSONC dengan edit teks (harness baru): hanya property `lakar` yang disentuh — komentar, urutan key,
 * dan format file tetap. Trailing comma ditoleransi.
 */
function editCodec(format: 'json' | 'jsonc', path: readonly string[], entry: (mcp: McpServerConfig) => Record<string, unknown>): Codec {
  const label = format === 'jsonc' ? 'JSONC' : 'JSON';
  const key = [...path, 'lakar'];
  return {
    format,
    scan: (text, mcp) => scanParsed(parseJsonc(text), path, mcp ? entry(mcp) : null),
    merge: (text, mcp) => {
      const r = jsoncSet(text, key, entry(mcp));
      if (r.ok) return r;
      return { ok: false, message: r.reason === 'syntax' ? invalid(label) : notObject(r.at ?? 'root') };
    },
    strip: (text) => {
      const obj = parseJsonc(text);
      if (!asObject(obj)) return { ok: false, message: invalid(label) };
      if (getPath(obj, key) === undefined) return null;
      const r = jsoncDelete(text, key);
      return r.ok ? r : { ok: false, message: invalid(label) };
    },
    onlyLakar: (text) => containsOnlyLakar(parseJsonc(text), path),
    preview: (mcp) => JSON.stringify(nest(path, { lakar: entry(mcp) }), null, 2),
  };
}

/** Pesan gagal untuk entri lakar bentuk dotted-key TOML (tidak bisa digabung/dihapus blok). */
const MANUAL_TOML = 'entri lakar memakai bentuk yang tidak bisa ditulis otomatis (dotted-key/inline); sunting manual di file config';

/** Codec TOML codex: blok `[mcp_servers.lakar]` (text surgery). */
const tomlCodec: Codec = {
  format: 'toml',
  scan: (text, mcp) => scanCodexToml(text, mcp),
  merge: (text, mcp) => {
    if (text !== undefined && (DOTTED_LAKAR.test(text) || hasInlineCodexLakar(text))) return { ok: false, message: MANUAL_TOML };
    return mergeCodexToml(text, mcp);
  },
  strip: (text) => {
    if (DOTTED_LAKAR.test(text) || hasInlineCodexLakar(text)) return { ok: false, message: MANUAL_TOML };
    if (!text.split('\n').some((l) => LAKAR_TABLE_HEADER.test(l))) return null;
    return { ok: true, out: stripCodexLakar(text) };
  },
  onlyLakar: (text) => text.split('\n').some((l) => LAKAR_TABLE_HEADER.test(l)) && stripCodexLakar(text).trim() === '',
  preview: codexBlock,
};

const MANUAL_YAML = 'extensions di config.yaml memakai bentuk yang tidak bisa ditulis otomatis; sunting manual di file config';

/** Codec YAML Goose: entri `extensions.lakar` (stdio) di config.yaml; key lain utuh per baris. */
const gooseCodec: Codec = {
  format: 'yaml',
  scan: (text, mcp) => {
    const block = yamlGetEntry(text, 'extensions', 'lakar');
    if (block === 'opaque') return { installed: /(^|[\s{,])lakar\s*:/m.test(text), matches: false };
    return block ? { installed: true, matches: yamlEntryMatches(block, mcp, 'cmd') } : { installed: false, matches: false };
  },
  merge: (text, mcp) => {
    const r = yamlSetEntry(text, 'extensions', 'lakar', (base, unit) => gooseEntryLines(mcp, base, unit));
    return r.ok ? r : { ok: false, message: MANUAL_YAML };
  },
  strip: (text) => {
    const r = yamlDeleteEntry(text, 'extensions', 'lakar');
    if (r === null) return null;
    return r.ok ? r : { ok: false, message: MANUAL_YAML };
  },
  onlyLakar: (text) => {
    const r = yamlDeleteEntry(text, 'extensions', 'lakar');
    return !!r && r.ok && r.out.trim() === 'extensions: {}';
  },
  preview: (mcp) => ['extensions:', ...gooseEntryLines(mcp, '  ', '  ')].join('\n'),
};

/** Codec file blok Continue: `~/.continue/mcpServers/lakar.yaml` milik Lakar; config.yaml utama tak disentuh. */
const continueCodec: Codec = {
  format: 'yaml',
  scan: (text, mcp) => {
    const { lakar } = continueServers(text);
    return lakar ? { installed: true, matches: yamlEntryMatches(lakar, mcp, 'command') } : { installed: false, matches: false };
  },
  merge: (_text, mcp) => ({ ok: true, out: continueBlock(mcp) }),
  strip: (text) => {
    const { count, lakar } = continueServers(text);
    if (!lakar) return null;
    if (count > 1) return { ok: false, message: 'file blok lakar.yaml berisi server lain; sunting manual di file config' };
    return { ok: true, out: null };
  },
  onlyLakar: (text) => {
    const { count, lakar } = continueServers(text);
    return count === 1 && lakar !== null;
  },
  preview: (mcp) => continueBlock(mcp).trimEnd(),
};

// ---- Tabel harness ----

/** Entri `{type:'stdio', command, args, env}` VS Code (`servers` di mcp.json, mode agen Copilot). */
const vscodeEntry = (mcp: McpServerConfig): Record<string, unknown> => ({ type: 'stdio', ...jsonEntry(mcp) });
/** Entri `context_servers.lakar` Zed (server kustom, bukan ekstensi). */
const zedEntry = (mcp: McpServerConfig): Record<string, unknown> => ({ source: 'custom', ...jsonEntry(mcp) });

type HarnessDef = {
  id: string;
  label: string;
  codec: Codec;
  /** Path file config target untuk `deps` ini. */
  configPath: (d: HarnessDeps) => string;
  /** Deteksi: file config ada, marker-dir ada, atau env override diset. Binary tidak dicek. */
  detected: (d: HarnessDeps, configPath: string) => boolean;
  /** Platform yang punya build resmi; tidak diset = semua. Di luar itu baris tidak dikirim dan POST → 400. */
  platforms?: readonly NodeJS.Platform[];
};

/** `%APPDATA%` (Windows) — env bila ada, selain itu `<home>/AppData/Roaming`. */
const appData = (d: HarnessDeps) => d.env.APPDATA || join(d.home(), 'AppData', 'Roaming');
/** Direktori config XDG non-Windows (`XDG_CONFIG_HOME` atau `~/.config`). */
const xdgConfig = (d: HarnessDeps) => d.env.XDG_CONFIG_HOME || join(d.home(), '.config');
/** Direktori user VS Code (`Code/User`) per OS — juga induk globalStorage ekstensi (Cline). */
const vscodeUserDir = (d: HarnessDeps) =>
  d.platform === 'win32'
    ? join(appData(d), 'Code', 'User')
    : d.platform === 'darwin'
      ? join(d.home(), 'Library', 'Application Support', 'Code', 'User')
      : join(xdgConfig(d), 'Code', 'User');
/** Deteksi standar: file config ada atau direktori marker ada. */
const fileOrDir =
  (marker: (d: HarnessDeps) => string) =>
  (d: HarnessDeps, file: string): boolean =>
    d.exists(file) || d.isDir(marker(d));

/**
 * Empat harness lama (urutan dan bentuk respons tetap), lalu katalog baru urut label. Viewer mengurutkan ulang
 * (terinstal → terdeteksi → tidak terdeteksi); `other` selalu terakhir. Path per OS mengikuti board I6aHN
 * `design/agent-install-acp.pen` di lakar-meta.
 */
const HARNESS_DEFS: HarnessDef[] = [
  {
    // Claude Code: `CLAUDE_CONFIG_DIR` menggeser home config; marker `~/.claude` atau file `~/.claude.json`.
    id: 'claude-code',
    label: 'Claude Code',
    codec: objectCodec('json', ['mcpServers'], jsonEntry),
    configPath: (d) => join(d.env.CLAUDE_CONFIG_DIR || d.home(), '.claude.json'),
    detected: (d, file) => !!d.env.CLAUDE_CONFIG_DIR || d.exists(file) || d.isDir(join(d.home(), '.claude')),
  },
  {
    // Codex: `CODEX_HOME` menggeser `<dir>/config.toml`; marker `~/.codex`.
    id: 'codex',
    label: 'Codex',
    codec: tomlCodec,
    configPath: (d) => join(d.env.CODEX_HOME || join(d.home(), '.codex'), 'config.toml'),
    detected: (d, file) => !!d.env.CODEX_HOME || d.exists(file) || d.isDir(join(d.home(), '.codex')),
  },
  {
    // Pi coding agent: `PI_CODING_AGENT_DIR` menggeser `<dir>/mcp.json`; marker `~/.pi`.
    id: 'pi',
    label: 'Pi',
    codec: objectCodec('json', ['mcpServers'], jsonEntry),
    configPath: (d) => join(d.env.PI_CODING_AGENT_DIR || join(d.home(), '.pi', 'agent'), 'mcp.json'),
    detected: (d, file) => !!d.env.PI_CODING_AGENT_DIR || d.exists(file) || d.isDir(join(d.home(), '.pi')),
  },
  {
    // OpenCode: `~/.config/opencode/` (Windows sama; non-Windows hormati `XDG_CONFIG_HOME`);
    // `opencode.json` didahulukan dari `opencode.jsonc`. JSONC ditulis balik sebagai JSON rapi.
    id: 'opencode',
    label: 'OpenCode',
    codec: objectCodec('jsonc', ['mcp', 'servers'], opencodeEntry),
    configPath: (d) => {
      const dir = d.platform === 'win32' ? join(d.home(), '.config', 'opencode') : join(xdgConfig(d), 'opencode');
      const json = join(dir, 'opencode.json');
      if (d.exists(json)) return json;
      const jsonc = join(dir, 'opencode.jsonc');
      return d.exists(jsonc) ? jsonc : json;
    },
    detected: (d, file) => d.exists(file) || d.isDir(dirname(file)),
  },
  {
    // Amp: `~/.config/amp/settings.json` di semua OS; key datar `"amp.mcpServers"` (gaya settings VS Code).
    id: 'amp',
    label: 'Amp',
    codec: editCodec('jsonc', ['amp.mcpServers'], jsonEntry),
    configPath: (d) => join(d.home(), '.config', 'amp', 'settings.json'),
    detected: fileOrDir((d) => join(d.home(), '.config', 'amp')),
  },
  {
    // Claude Desktop: tidak ada build Linux resmi → baris disembunyikan di Linux.
    id: 'claude-desktop',
    label: 'Claude Desktop',
    codec: editCodec('json', ['mcpServers'], jsonEntry),
    configPath: (d) => join(d.platform === 'win32' ? join(appData(d), 'Claude') : join(d.home(), 'Library', 'Application Support', 'Claude'), 'claude_desktop_config.json'),
    detected: (d, file) => d.exists(file) || d.isDir(dirname(file)),
    platforms: ['darwin', 'win32'],
  },
  {
    // Cline (ekstensi VS Code): file setting MCP di globalStorage ekstensi; marker = direktori ekstensi.
    id: 'cline',
    label: 'Cline',
    codec: editCodec('json', ['mcpServers'], jsonEntry),
    configPath: (d) => join(vscodeUserDir(d), 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json'),
    detected: fileOrDir((d) => join(vscodeUserDir(d), 'globalStorage', 'saoudrizwan.claude-dev')),
  },
  {
    // Continue: file blok sendiri di `<CONTINUE_GLOBAL_DIR|~/.continue>/mcpServers/lakar.yaml`.
    id: 'continue',
    label: 'Continue',
    codec: continueCodec,
    configPath: (d) => join(d.env.CONTINUE_GLOBAL_DIR || join(d.home(), '.continue'), 'mcpServers', 'lakar.yaml'),
    detected: (d, file) => !!d.env.CONTINUE_GLOBAL_DIR || d.exists(file) || d.isDir(join(d.home(), '.continue')),
  },
  {
    id: 'cursor',
    label: 'Cursor',
    codec: editCodec('json', ['mcpServers'], jsonEntry),
    configPath: (d) => join(d.home(), '.cursor', 'mcp.json'),
    detected: fileOrDir((d) => join(d.home(), '.cursor')),
  },
  {
    // Gemini CLI: settings.json boleh berkomentar (dibaca sebagai JSONC oleh CLI-nya).
    id: 'gemini-cli',
    label: 'Gemini CLI',
    codec: editCodec('jsonc', ['mcpServers'], jsonEntry),
    configPath: (d) => join(d.home(), '.gemini', 'settings.json'),
    detected: fileOrDir((d) => join(d.home(), '.gemini')),
  },
  {
    // Goose: config.yaml (Windows `%APPDATA%\Block\goose\config`, selain itu XDG `goose/`).
    id: 'goose',
    label: 'Goose',
    codec: gooseCodec,
    configPath: (d) => join(d.platform === 'win32' ? join(appData(d), 'Block', 'goose', 'config') : join(xdgConfig(d), 'goose'), 'config.yaml'),
    detected: (d, file) => d.exists(file) || d.isDir(dirname(file)),
  },
  {
    id: 'junie',
    label: 'JetBrains Junie',
    codec: editCodec('json', ['mcpServers'], jsonEntry),
    configPath: (d) => join(d.home(), '.junie', 'mcp', 'mcp.json'),
    detected: fileOrDir((d) => join(d.home(), '.junie')),
  },
  {
    id: 'kiro',
    label: 'Kiro',
    codec: editCodec('json', ['mcpServers'], jsonEntry),
    configPath: (d) => join(d.home(), '.kiro', 'settings', 'mcp.json'),
    detected: fileOrDir((d) => join(d.home(), '.kiro')),
  },
  {
    // VS Code (mode agen Copilot): `<user dir>/mcp.json`, key `servers`, JSONC.
    id: 'vscode',
    label: 'VS Code',
    codec: editCodec('jsonc', ['servers'], vscodeEntry),
    configPath: (d) => join(vscodeUserDir(d), 'mcp.json'),
    detected: fileOrDir(vscodeUserDir),
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    codec: editCodec('json', ['mcpServers'], jsonEntry),
    configPath: (d) => join(d.home(), '.codeium', 'windsurf', 'mcp_config.json'),
    detected: fileOrDir((d) => join(d.home(), '.codeium', 'windsurf')),
  },
  {
    // Zed: settings.json JSONC (Windows `%APPDATA%\Zed`, Linux XDG, macOS `~/.config/zed`); `context_servers`.
    id: 'zed',
    label: 'Zed',
    codec: editCodec('jsonc', ['context_servers'], zedEntry),
    configPath: (d) =>
      join(d.platform === 'win32' ? join(appData(d), 'Zed') : d.platform === 'darwin' ? join(d.home(), '.config', 'zed') : join(xdgConfig(d), 'zed'), 'settings.json'),
    detected: (d, file) => d.exists(file) || d.isDir(dirname(file)),
  },
];

/** Id harness yang didukung (urutan respons GET), tanpa `other`. Diekspor untuk tes kontrak viewer. */
export const HARNESS_IDS: readonly string[] = HARNESS_DEFS.map((h) => h.id);

/** Definisi `other` (virtual): tanpa file config; pengguna menyalin snippet sendiri. */
const OTHER = { id: 'other', label: 'Other MCP client' } as const;

const available = (h: HarnessDef, d: HarnessDeps) => !h.platforms || h.platforms.includes(d.platform);

const unknownHarness = (id: string, d: HarnessDeps) =>
  new LakarError('SCHEMA_INVALID', `harness tidak dikenal: ${JSON.stringify(id)}`, {
    hint: `id yang dikenal: ${[...HARNESS_DEFS.filter((h) => available(h, d)).map((h) => h.id), OTHER.id].join(', ')}`,
  });

export function registerHarnessRoutes(app: FastifyInstance, { host, port, mcpEntry, mcpNode, nodePath = process.execPath, deps, log = (m) => console.warn(m) }: HarnessRoutesOptions): void {
  const d: HarnessDeps = { ...defaultDeps(), ...deps };
  // reveal default memakai platform hasil merge supaya injeksi `platform` saja tetap konsisten.
  if (!deps?.reveal) d.reveal = (file) => osReveal(file, d.platform);
  /** Entri MCP kini (sama dengan `GET /viewer/connections`), null bila entry tidak ditemukan. */
  const mcpConfig = (): McpServerConfig | null => {
    const addr = app.server.address();
    const url = `http://${host}:${addr && typeof addr === 'object' ? addr.port : port}`;
    const entry = resolveMcpEntry(mcpEntry, d.exists);
    if (!entry) return null;
    return { command: resolveMcpNode(mcpNode, nodePath, d.exists), args: [entry], env: { LAKAR_URL: url } };
  };

  const harnessDef = (id: string): HarnessDef | 'other' | undefined => (id === OTHER.id ? 'other' : HARNESS_DEFS.find((h) => h.id === id && available(h, d)));

  const describe = async (h: HarnessDef, mcp: McpServerConfig | null): Promise<HarnessInfo> => {
    const file = h.configPath(d);
    const detected = h.detected(d, file);
    const configExists = d.exists(file);
    let installed = false;
    let matches = false;
    if (detected && configExists) {
      const text = await readFile(file, 'utf8').catch(() => undefined);
      if (text !== undefined) {
        const scan = h.codec.scan(text, mcp);
        installed = scan.installed;
        matches = scan.matches;
      }
    }
    const preview = mcp ? h.codec.preview(mcp) : null;
    return {
      id: h.id,
      label: h.label,
      state: !detected ? 'not-found' : installed ? 'installed' : 'not-installed',
      configPath: file,
      detected,
      installed,
      matches,
      format: h.codec.format,
      preview,
      linesAdded: preview ? preview.split('\n').length : 0,
      configExists,
    };
  };

  const OTHER_INFO: HarnessInfo = {
    id: OTHER.id,
    label: OTHER.label,
    state: 'manual',
    configPath: null,
    detected: false,
    installed: false,
    matches: false,
    format: 'manual',
    preview: null,
    linesAdded: 0,
    configExists: false,
  };

  /** Rescan: state semua harness (yang didukung platform ini) + pratinjau entri per format. */
  app.get('/viewer/connections/harnesses', async (_req, reply) => {
    const mcp = mcpConfig();
    const defs = HARNESS_DEFS.filter((h) => available(h, d));
    const harnesses = [...(await Promise.all(defs.map((h) => describe(h, mcp)))), OTHER_INFO];
    return reply.code(200).send({ ok: true, data: { harnesses } });
  });

  /**
   * Balas 400 `{ok:false,error}` ala handler global server.ts — dikirim di sini supaya modul ini mandiri
   * (terdaftar langsung tanpa error handler Fastify). Input tak dikenal tetap 400, kegagalan bisnis tetap 200.
   */
  const bad = (reply: FastifyReply, err: LakarError) => reply.code(400).send({ ok: false, error: err.toBody() });

  /** `harnessDef` atau balas 400 bila id tak dikenal (undefined = respons sudah dikirim). */
  const defOr400 = (id: string, reply: FastifyReply): HarnessDef | 'other' | undefined => {
    const h = harnessDef(id);
    if (h === undefined) {
      bad(reply, unknownHarness(id, d));
      return undefined;
    }
    return h;
  };

  /** Def nyata (bukan `other`) atau balas 400 (undefined = respons sudah dikirim). */
  const realOr400 = (id: string, reply: FastifyReply): HarnessDef | undefined => {
    const h = defOr400(id, reply);
    if (h === undefined) return undefined;
    if (h === 'other') {
      bad(reply, new LakarError('SCHEMA_INVALID', `harness ${OTHER.id} tidak punya file config`, { hint: 'pakai Set up manually di halaman Connections' }));
      return undefined;
    }
    return h;
  };

  /**
   * Baca file config: byte mentah (untuk `.bak` byte-identik), teks UTF-8, dan mode aslinya
   * (dipertahankan saat tulis — config bisa berisi OAuth/key; file baru dibuat 0600).
   */
  type ConfigFile = { raw: Uint8Array; text: string; mode: number };
  const readConfigFile = async (file: string): Promise<ConfigFile | 'absent' | 'unreadable' | 'not-utf8'> => {
    let raw: Uint8Array;
    try {
      raw = await readFile(file);
    } catch (e) {
      return isEnoent(e) ? 'absent' : 'unreadable';
    }
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
      return 'not-utf8';
    }
    let mode = 0o600;
    try {
      const m = (await stat(file)).mode & 0o777;
      if (m) mode = m;
    } catch {
      // mode tidak terbaca: pakai default 0600
    }
    return { raw, text, mode };
  };

  /**
   * Pasang entri `lakar` ke file config `h`: deteksi → entry MCP → baca+merge → backup `.bak` → tulis atomik.
   * Kegagalan bisnis kembali `state:'failed'` (200, bukan throw) supaya baris Failed terisi pesannya.
   */
  const install = async (h: HarnessDef): Promise<HarnessResult> => {
    const file = h.configPath(d);
    if (!h.detected(d, file)) return { id: h.id, state: 'failed', message: 'harness tidak terdeteksi di komputer ini' };
    const mcp = mcpConfig();
    if (!mcp) return { id: h.id, state: 'failed', message: 'entry MCP tidak ditemukan (jalankan build atau set LAKAR_MCP_ENTRY)' };
    const read = await readConfigFile(file);
    if (read === 'unreadable') return { id: h.id, state: 'failed', message: 'file config tidak bisa dibaca' };
    if (read === 'not-utf8') return { id: h.id, state: 'failed', message: 'file config bukan teks UTF-8' };
    const merged = h.codec.merge(read === 'absent' ? undefined : read.text, mcp);
    if (!merged.ok) return { id: h.id, state: 'failed', message: merged.message };
    const mode = read === 'absent' ? 0o600 : read.mode;
    try {
      // Direktori config mungkin belum ada (marker/env-override menandai terdeteksi, file belum ditulis).
      await mkdir(dirname(file), { recursive: true });
      let backup: string | undefined;
      if (read !== 'absent') {
        backup = `${file}.bak`;
        await writeFileAtomic(backup, read.raw, read.mode);
      }
      await writeFileAtomic(file, merged.out, mode);
      return { id: h.id, state: 'installed', ...(backup ? { backup } : {}) };
    } catch (e) {
      return { id: h.id, state: 'failed', message: `gagal menulis file config: ${errorMessage(e)}` };
    }
  };

  /** Hapus entri `lakar` (backup `.bak` dulu). File tidak ada / tanpa entri → `not-installed` tanpa tulis. */
  const uninstall = async (h: HarnessDef): Promise<HarnessResult> => {
    const file = h.configPath(d);
    if (!h.detected(d, file)) return { id: h.id, state: 'failed', message: 'harness tidak terdeteksi di komputer ini' };
    const read = await readConfigFile(file);
    if (read === 'absent') return { id: h.id, state: 'not-installed' };
    if (read === 'unreadable') return { id: h.id, state: 'failed', message: 'file config tidak bisa dibaca' };
    if (read === 'not-utf8') return { id: h.id, state: 'failed', message: 'file config bukan teks UTF-8' };
    const stripped = h.codec.strip(read.text);
    if (stripped === null) return { id: h.id, state: 'not-installed' };
    if (!stripped.ok) return { id: h.id, state: 'failed', message: stripped.message };
    try {
      const backup = `${file}.bak`;
      await writeFileAtomic(backup, read.raw, read.mode);
      // `out:null` = file blok milik Lakar (Continue): dihapus utuh; Undo memulihkan dari `.bak`.
      if (stripped.out === null) await rm(file);
      else await writeFileAtomic(file, stripped.out, read.mode);
      return { id: h.id, state: 'not-installed', backup };
    } catch (e) {
      return { id: h.id, state: 'failed', message: `gagal menulis file config: ${errorMessage(e)}` };
    }
  };

  app.post<{ Params: { id: string } }>('/viewer/connections/harnesses/:id/install', async (req, reply) => {
    const h = realOr400(req.params.id, reply);
    if (h === undefined) return reply;
    const result = await install(h);
    log(`lakard: install ${result.id} → ${result.state}`);
    return reply.code(200).send({ ok: true, data: result });
  });

  app.post<{ Params: { id: string } }>('/viewer/connections/harnesses/:id/uninstall', async (req, reply) => {
    const h = realOr400(req.params.id, reply);
    if (h === undefined) return reply;
    const result = await uninstall(h);
    log(`lakard: uninstall ${result.id} → ${result.state}`);
    return reply.code(200).send({ ok: true, data: result });
  });

  /**
   * Pulihkan `<file>.bak` ke path aslinya (atomik, mode ikut `.bak`). Tanpa `.bak` — install membuat file baru
   * lewat marker/env-override — file dihapus bila isinya memang hanya entri lakar; selain itu `restored:false`.
   */
  app.post<{ Params: { id: string } }>('/viewer/connections/harnesses/:id/revert', async (req, reply) => {
    const h = defOr400(req.params.id, reply);
    if (h === undefined) return reply;
    if (h === 'other') return reply.code(200).send({ ok: true, data: { id: OTHER.id, restored: false } satisfies HarnessRevertResult });
    const file = h.configPath(d);
    const bak = `${file}.bak`;
    let restored = false;
    try {
      const backup = await readFile(bak);
      let mode = 0o600;
      try {
        const m = (await stat(bak)).mode & 0o777;
        if (m) mode = m;
      } catch {
        // mode .bak tidak terbaca: pakai default 0600
      }
      await writeFileAtomic(file, backup, mode);
      restored = true;
      // .bak sudah tercopy ke path asli: hapus supaya revert berikutnya tidak menerapkan backup basi
      // (dan supaya salinan config lama — bisa memuat kredensial — tidak tertinggal permanen).
      await rm(bak, { force: true });
    } catch (e) {
      if (isEnoent(e)) {
        // .bak tidak ada: pulihkan state "file belum ada" hanya bila file memang buatan install (hanya lakar).
        const read = await readConfigFile(file);
        if (typeof read === 'object' && h.codec.onlyLakar(read.text)) {
          try {
            await rm(file);
            restored = true;
          } catch {
            // gagal menghapus: restored tetap false
          }
        }
      }
      // kegagalan lain (restore gagal, dsb.): tidak ada yang berubah
    }
    log(`lakard: revert ${h.id} → ${restored ? 'restored' : 'nothing'}`);
    return reply.code(200).send({ ok: true, data: { id: h.id, restored } satisfies HarnessRevertResult });
  });

  /** Buka file config di file manager OS. File tidak ada → `opened:false`. */
  app.post<{ Params: { id: string } }>('/viewer/connections/harnesses/:id/reveal', async (req, reply) => {
    const h = defOr400(req.params.id, reply);
    if (h === undefined) return reply;
    if (h === 'other') return reply.code(200).send({ ok: true, data: { id: OTHER.id, opened: false } satisfies HarnessRevealResult });
    const file = h.configPath(d);
    let opened = false;
    if (d.exists(file)) {
      try {
        d.reveal(file);
        opened = true;
      } catch {
        opened = false;
      }
    }
    return reply.code(200).send({ ok: true, data: { id: h.id, opened } satisfies HarnessRevealResult });
  });
}
