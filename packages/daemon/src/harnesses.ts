// `/viewer/connections/harnesses*` routes (Connections page → "Install in an agent"): detect the harnesses
// installed on the machine, then install/remove/restore the `lakar` MCP server entry in their config files. Catalog of 16 harnesses
// (spec-agent-install-acp): the four old ones (Claude Code, Codex, Pi, OpenCode) + Amp, Claude Desktop, Cline, Continue,
// Cursor, Gemini CLI, Goose, Junie, Kiro, VS Code, Windsurf, Zed — new ids are additive. Each file format (JSON, JSONC,
// TOML, YAML) has a pure codec (scan/merge/strip). Every write keeps a byte-identical `<file>.bak` backup + `writeFileAtomic` (assets.ts),
// and merge never overwrites other keys/sections. A failure before writing changes nothing ("Nothing was
// changed"). Detection = the config file or marker dir/env override exists (binaries on PATH are not checked — Rescan stays cheap).
// All detection/IO goes through the injected `deps` (home/env/platform/fs/reveal) so tests use a fake home
// without stubbing `process.env`. New routes only under `/viewer/*`; the server.ts Origin guard applies automatically
// to non-GET. Log is only `lakard: <action> <id> → <state>` — never absolute paths, file content, or env values.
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

/** Harness row state (GET): `failed` only appears as a POST result (not from a scan). */
export type HarnessState = 'installed' | 'not-installed' | 'not-found' | 'manual';
/** POST install/uninstall result state. */
export type HarnessResultState = HarnessState | 'failed';
/** Config file format; `yaml` is additive (Goose, Continue). */
export type HarnessFormat = 'json' | 'toml' | 'jsonc' | 'yaml' | 'manual';

export type HarnessInfo = {
  id: string;
  label: string;
  state: HarnessState;
  /** Path of the config file that will be written; null for `other` (manual). */
  configPath: string | null;
  detected: boolean;
  installed: boolean;
  /** The `lakar` entry in the config equals the MCP entry that would be written now. */
  matches: boolean;
  format: HarnessFormat;
  /** Snippet that will be added (for the Confirm dialog); null when there is no MCP entry. */
  preview: string | null;
  /** Number of `preview` lines (badge "Adds N lines"). */
  linesAdded: number;
  /** The config file already exists (additive). Detected without a file → Install creates it ("will be created"). */
  configExists: boolean;
};

export type HarnessResult = { id: string; state: HarnessResultState; message?: string; backup?: string };
export type HarnessRevertResult = { id: string; restored: boolean };
export type HarnessRevealResult = { id: string; opened: boolean };

/**
 * Injected dependencies for detection and reveal; real IO by default. Tests replace `home`, `env`,
 * `platform`, and `reveal` so the real user home and `process.env` are not touched.
 */
export type HarnessDeps = {
  home: () => string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  exists: (path: string) => boolean;
  isDir: (path: string) => boolean;
  /** Open the config file in the OS file manager (default: explorer /select, open -R, xdg-open dir). */
  reveal: (file: string) => void;
};

export type HarnessRoutesOptions = {
  host: string;
  /** Config port: used when the server is not listening yet (test inject). */
  port: number;
  /** MCP entry from config (`mcp_entry` / `LAKAR_MCP_ENTRY`); unset → `DEFAULT_MCP_ENTRY`. */
  mcpEntry?: string;
  /** Node runtime just for MCP from config (`mcp_node` / `LAKAR_MCP_NODE`). */
  mcpNode?: string;
  /** Fallback Node runtime for `command` (default `process.execPath`). */
  nodePath?: string;
  /** Detection/IO dependencies (partial; the rest default to the real ones). */
  deps?: Partial<HarnessDeps>;
  /** Logger for action results (`lakard: <action> <id> → <state>`). Default `console.warn`. */
  log?: (message: string) => void;
};

/** Open `file` in the OS file manager: Windows `explorer /select,<file>`, macOS `open -R`, Linux `xdg-open <dir>`. */
function osReveal(file: string, platform: NodeJS.Platform): void {
  const cmd = platform === 'win32' ? 'explorer' : platform === 'darwin' ? 'open' : 'xdg-open';
  const args = platform === 'win32' ? [`/select,${file}`] : platform === 'darwin' ? ['-R', file] : [dirname(file)];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch {
    // file manager not available: ignored (the route still answers opened according to the spawn result)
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

/** TOML string (basic string; same escaping as JSON, safe for Windows paths with backslashes). */
const toml = (s: string) => JSON.stringify(s);

const deepEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
};

/** `mcpServers.lakar` entry for JSON files (claude-code, pi). */
const jsonEntry = (mcp: McpServerConfig): Record<string, unknown> => ({ command: mcp.command, args: [...mcp.args], env: { LAKAR_URL: mcp.env.LAKAR_URL } });

/** `mcp.servers.lakar` entry for OpenCode (command = array, per the opencode config shape). */
const opencodeEntry = (mcp: McpServerConfig): Record<string, unknown> => ({
  type: 'local',
  command: [mcp.command, ...mcp.args],
  environment: { LAKAR_URL: mcp.env.LAKAR_URL },
});

/** TOML block `[mcp_servers.lakar]` for `~/.codex/config.toml`. */
const codexBlock = (mcp: McpServerConfig): string =>
  ['[mcp_servers.lakar]', `command = ${toml(mcp.command)}`, `args = [${mcp.args.map(toml).join(', ')}]`, `env = { LAKAR_URL = ${toml(mcp.env.LAKAR_URL)} }`].join('\n');

// ---- TOML helpers (text surgery, other sections stay byte-for-byte) ----

/** Table header `[mcp_servers.lakar]` (the `lakar` segment may be quoted) or its subtables, comments tolerated. */
const LAKAR_TABLE_HEADER = /^\s*\[\s*mcp_servers\s*\.\s*["']?lakar["']?(?:\s*\]|\s*\.[^\]]*\])\s*(?:#.*)?$/;
/** Dotted-key form `mcp_servers.lakar.<key> = …` — cannot be stripped/overwritten as a block; fail to manual. */
const DOTTED_LAKAR = /^\s*mcp_servers\s*\.\s*["']?lakar["']?\s*\./m;
/** Any TOML table header up to end of line (marks the end of a block), including array-of-tables `[[x]]`
 * and arbitrary quoted keys (`[projects."/home/x"]`, `[a@b:c]` — the charset is deliberately unrestricted). */
const TABLE_HEADER = /^\s*\[+.+?\]+\s*(?:#.*)?$/;
/** Plain `[mcp_servers]` section header — an inline `lakar = {…}` entry inside it cannot be managed as a block. */
const MCP_SERVERS_SECTION = /^\s*\[\s*mcp_servers\s*\]\s*(?:#.*)?$/;
/** Inline form `mcp_servers = { …lakar… }` at the root — cannot be stripped/overwritten as a block; fail to manual. */
const INLINE_MCP_LAKAR = /^\s*mcp_servers\s*=\s*\{[^}\n]*\blakar\b/m;

/**
 * Drop every `[mcp_servers.lakar(.…)]` block (header up to the next table header / EOF).
 * Content outside the blocks stays byte-for-byte — blank lines are only tidied at the seam of a dropped block.
 */
function stripCodexLakar(text: string): string {
  const out: string[] = [];
  let skip = false;
  let removed = false;
  for (const line of text.split('\n')) {
    if (LAKAR_TABLE_HEADER.test(line)) {
      removed = true;
      skip = true;
      // Blank lines attached to the block are dropped too; if the block was in the middle, one blank line
      // is put back when the next table header is found.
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

/** Merge the new `lakar` block into config.toml: the old block is replaced (not doubled), other sections stay. */
function mergeCodexToml(text: string | undefined, mcp: McpServerConfig): { ok: true; out: string } {
  const base = text === undefined ? '' : stripCodexLakar(text);
  const out = base ? `${base}\n${codexBlock(mcp)}\n` : `${codexBlock(mcp)}\n`;
  return { ok: true, out };
}

/** `lakar` exists as an inline entry in `[mcp_servers]` (`lakar = {…}`) or `mcp_servers = {lakar …}` —
 * this form cannot be stripped/overwritten like a `[mcp_servers.lakar]` block, so fail to manual. */
function hasInlineCodexLakar(text: string): boolean {
  if (INLINE_MCP_LAKAR.test(text)) return true;
  let inServers = false;
  for (const line of text.split('\n')) {
    if (TABLE_HEADER.test(line)) inServers = MCP_SERVERS_SECTION.test(line);
    else if (inServers && /^\s*lakar\s*=/.test(line)) return true;
  }
  return false;
}

/** `installed` = there is a lakar block; `matches` = command/args/LAKAR_URL of the first block equal the current entry. */
function scanCodexToml(text: string, mcp: McpServerConfig | null): { installed: boolean; matches: boolean } {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => LAKAR_TABLE_HEADER.test(l));
  // Dotted-key/inline forms count as installed (there is a lakar entry) but cannot be compared/written automatically.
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

// ---- JSON / JSONC helpers (old form: parse → merge → rewrite as tidy JSON) ----

/** Parse JSON/JSONC into an object; broken or not an object → null. JSONC tolerates comments and trailing commas. */
function parseObject(text: string, jsonc: boolean): Record<string, unknown> | null {
  if (jsonc) return asObject(parseJsonc(text));
  try {
    return asObject(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

const asObject = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** Wrap `value` under `path` (`['mcp','servers']` → `{mcp:{servers:value}}`). */
const nest = (path: readonly string[], value: unknown): unknown => path.reduceRight<unknown>((v, k) => ({ [k]: v }), value);

/** `obj` along `path` holds just one key at each level and ends in `{lakar}` (a file created by install). */
function containsOnlyLakar(obj: unknown, path: readonly string[]): boolean {
  let cur = asObject(obj);
  for (const k of [...path, 'lakar']) {
    if (!cur || Object.keys(cur).length !== 1 || !(k in cur)) return false;
    if (k === 'lakar') return true;
    cur = asObject(cur[k]);
  }
  return false;
}

/** `installed`/`matches` of the `lakar` entry under `path` of the parsed object. */
function scanParsed(obj: unknown, path: readonly string[], entry: Record<string, unknown> | null): { installed: boolean; matches: boolean } {
  const lakar = asObject(getPath(obj, [...path, 'lakar']));
  if (!lakar) return { installed: false, matches: false };
  return { installed: true, matches: entry !== null && deepEqual(lakar, entry) };
}

/** First path level that exists but is not an object (e.g. `mcpServers: []`); null when all are objects/absent. */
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

// ---- Codec per config file format ----

type Scan = { installed: boolean; matches: boolean };
type Merge = { ok: true; out: string } | { ok: false; message: string };
/** null = no lakar entry (nothing written); `out:null` = delete the file (a block file owned by Lakar). */
type Strip = { ok: true; out: string | null } | { ok: false; message: string } | null;

/** How to read/write the `lakar` entry in one kind of config file. All pure (text in, text out). */
type Codec = {
  format: HarnessFormat;
  scan: (text: string, mcp: McpServerConfig | null) => Scan;
  /** `text` undefined = the file does not exist yet. */
  merge: (text: string | undefined, mcp: McpServerConfig) => Merge;
  strip: (text: string) => Strip;
  /** The file holds only the lakar entry (a revert without `.bak` may delete it). */
  onlyLakar: (text: string) => boolean;
  preview: (mcp: McpServerConfig) => string;
};

const invalid = (label: string) => `config file is not valid ${label}`;
const notObject = (at: string) => `${at} in the config file is not an object; edit it by hand`;

/** Old-form codec (claude-code, pi, opencode): parse → set → rewrite as tidy 2-space JSON. */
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
 * JSON/JSONC codec with text edits (new harnesses): only the `lakar` property is touched — comments, key order,
 * and file formatting stay. Trailing commas are tolerated.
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

/** Failure message for a lakar entry in TOML dotted-key form (cannot merge/remove it as a block). */
const MANUAL_TOML = 'the lakar entry uses a form that cannot be written automatically (dotted-key/inline); edit the config file by hand';

/** Codex TOML codec: `[mcp_servers.lakar]` block (text surgery). */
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

const MANUAL_YAML = 'extensions in config.yaml uses a form that cannot be written automatically; edit the config file by hand';

/** Goose YAML codec: the `extensions.lakar` (stdio) entry in config.yaml; other keys stay line for line. */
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

/** Continue block file codec: `~/.continue/mcpServers/lakar.yaml` belongs to Lakar; the main config.yaml is not touched. */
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
    if (count > 1) return { ok: false, message: 'the lakar.yaml block file holds other servers; edit the config file by hand' };
    return { ok: true, out: null };
  },
  onlyLakar: (text) => {
    const { count, lakar } = continueServers(text);
    return count === 1 && lakar !== null;
  },
  preview: (mcp) => continueBlock(mcp).trimEnd(),
};

// ---- Harness table ----

/** VS Code `{type:'stdio', command, args, env}` entry (`servers` in mcp.json, Copilot agent mode). */
const vscodeEntry = (mcp: McpServerConfig): Record<string, unknown> => ({ type: 'stdio', ...jsonEntry(mcp) });
/** Zed `context_servers.lakar` entry (custom server, not an extension). */
const zedEntry = (mcp: McpServerConfig): Record<string, unknown> => ({ source: 'custom', ...jsonEntry(mcp) });

type HarnessDef = {
  id: string;
  label: string;
  codec: Codec;
  /** Target config file path for these `deps`. */
  configPath: (d: HarnessDeps) => string;
  /** Detection: the config file exists, a marker dir exists, or the env override is set. Binaries are not checked. */
  detected: (d: HarnessDeps, configPath: string) => boolean;
  /** Platforms that have an official build; unset = all. Elsewhere the row is not sent and POST → 400. */
  platforms?: readonly NodeJS.Platform[];
};

/** `%APPDATA%` (Windows) — the env if set, else `<home>/AppData/Roaming`. */
const appData = (d: HarnessDeps) => d.env.APPDATA || join(d.home(), 'AppData', 'Roaming');
/** Non-Windows XDG config directory (`XDG_CONFIG_HOME` or `~/.config`). */
const xdgConfig = (d: HarnessDeps) => d.env.XDG_CONFIG_HOME || join(d.home(), '.config');
/** VS Code user directory (`Code/User`) per OS — also the parent of extension globalStorage (Cline). */
const vscodeUserDir = (d: HarnessDeps) =>
  d.platform === 'win32'
    ? join(appData(d), 'Code', 'User')
    : d.platform === 'darwin'
      ? join(d.home(), 'Library', 'Application Support', 'Code', 'User')
      : join(xdgConfig(d), 'Code', 'User');
/** Standard detection: the config file exists or the marker directory exists. */
const fileOrDir =
  (marker: (d: HarnessDeps) => string) =>
  (d: HarnessDeps, file: string): boolean =>
    d.exists(file) || d.isDir(marker(d));

/**
 * The four old harnesses (fixed order and response shape), then the new catalog sorted by label. The viewer re-sorts
 * (installed → detected → not detected); `other` is always last. Paths per OS follow board I6aHN
 * `design/agent-install-acp.pen` in lakar-meta.
 */
const HARNESS_DEFS: HarnessDef[] = [
  {
    // Claude Code: `CLAUDE_CONFIG_DIR` moves the config home; marker `~/.claude` or the file `~/.claude.json`.
    id: 'claude-code',
    label: 'Claude Code',
    codec: objectCodec('json', ['mcpServers'], jsonEntry),
    configPath: (d) => join(d.env.CLAUDE_CONFIG_DIR || d.home(), '.claude.json'),
    detected: (d, file) => !!d.env.CLAUDE_CONFIG_DIR || d.exists(file) || d.isDir(join(d.home(), '.claude')),
  },
  {
    // Codex: `CODEX_HOME` moves `<dir>/config.toml`; marker `~/.codex`.
    id: 'codex',
    label: 'Codex',
    codec: tomlCodec,
    configPath: (d) => join(d.env.CODEX_HOME || join(d.home(), '.codex'), 'config.toml'),
    detected: (d, file) => !!d.env.CODEX_HOME || d.exists(file) || d.isDir(join(d.home(), '.codex')),
  },
  {
    // Pi coding agent: `PI_CODING_AGENT_DIR` moves `<dir>/mcp.json`; marker `~/.pi`.
    id: 'pi',
    label: 'Pi',
    codec: objectCodec('json', ['mcpServers'], jsonEntry),
    configPath: (d) => join(d.env.PI_CODING_AGENT_DIR || join(d.home(), '.pi', 'agent'), 'mcp.json'),
    detected: (d, file) => !!d.env.PI_CODING_AGENT_DIR || d.exists(file) || d.isDir(join(d.home(), '.pi')),
  },
  {
    // OpenCode: `~/.config/opencode/` (same on Windows; non-Windows respects `XDG_CONFIG_HOME`);
    // `opencode.json` wins over `opencode.jsonc`. JSONC is written back as tidy JSON.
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
    // Amp: `~/.config/amp/settings.json` on all OSes; flat key `"amp.mcpServers"` (VS Code settings style).
    id: 'amp',
    label: 'Amp',
    codec: editCodec('jsonc', ['amp.mcpServers'], jsonEntry),
    configPath: (d) => join(d.home(), '.config', 'amp', 'settings.json'),
    detected: fileOrDir((d) => join(d.home(), '.config', 'amp')),
  },
  {
    // Claude Desktop: no official Linux build → the row is hidden on Linux.
    id: 'claude-desktop',
    label: 'Claude Desktop',
    codec: editCodec('json', ['mcpServers'], jsonEntry),
    configPath: (d) => join(d.platform === 'win32' ? join(appData(d), 'Claude') : join(d.home(), 'Library', 'Application Support', 'Claude'), 'claude_desktop_config.json'),
    detected: (d, file) => d.exists(file) || d.isDir(dirname(file)),
    platforms: ['darwin', 'win32'],
  },
  {
    // Cline (VS Code extension): MCP settings file in the extension's globalStorage; marker = the extension directory.
    id: 'cline',
    label: 'Cline',
    codec: editCodec('json', ['mcpServers'], jsonEntry),
    configPath: (d) => join(vscodeUserDir(d), 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json'),
    detected: fileOrDir((d) => join(vscodeUserDir(d), 'globalStorage', 'saoudrizwan.claude-dev')),
  },
  {
    // Continue: its own block file in `<CONTINUE_GLOBAL_DIR|~/.continue>/mcpServers/lakar.yaml`.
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
    // Gemini CLI: settings.json may contain comments (its CLI reads it as JSONC).
    id: 'gemini-cli',
    label: 'Gemini CLI',
    codec: editCodec('jsonc', ['mcpServers'], jsonEntry),
    configPath: (d) => join(d.home(), '.gemini', 'settings.json'),
    detected: fileOrDir((d) => join(d.home(), '.gemini')),
  },
  {
    // Goose: config.yaml (Windows `%APPDATA%\Block\goose\config`, else XDG `goose/`).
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
    // VS Code (Copilot agent mode): `<user dir>/mcp.json`, key `servers`, JSONC.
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

/** Supported harness ids (GET response order), without `other`. Exported for the viewer contract test. */
export const HARNESS_IDS: readonly string[] = HARNESS_DEFS.map((h) => h.id);

/** Definition of `other` (virtual): no config file; the user copies the snippet themselves. */
const OTHER = { id: 'other', label: 'Other MCP client' } as const;

const available = (h: HarnessDef, d: HarnessDeps) => !h.platforms || h.platforms.includes(d.platform);

const unknownHarness = (id: string, d: HarnessDeps) =>
  new LakarError('SCHEMA_INVALID', `unknown harness: ${JSON.stringify(id)}`, {
    hint: `known ids: ${[...HARNESS_DEFS.filter((h) => available(h, d)).map((h) => h.id), OTHER.id].join(', ')}`,
  });

export function registerHarnessRoutes(app: FastifyInstance, { host, port, mcpEntry, mcpNode, nodePath = process.execPath, deps, log = (m) => console.warn(m) }: HarnessRoutesOptions): void {
  const d: HarnessDeps = { ...defaultDeps(), ...deps };
  // The default reveal uses the merged platform so injecting `platform` alone stays consistent.
  if (!deps?.reveal) d.reveal = (file) => osReveal(file, d.platform);
  /** Current MCP entry (same as `GET /viewer/connections`), null when the entry is not found. */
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

  /** Rescan: state of every harness (supported on this platform) + entry preview per format. */
  app.get('/viewer/connections/harnesses', async (_req, reply) => {
    const mcp = mcpConfig();
    const defs = HARNESS_DEFS.filter((h) => available(h, d));
    const harnesses = [...(await Promise.all(defs.map((h) => describe(h, mcp)))), OTHER_INFO];
    return reply.code(200).send({ ok: true, data: { harnesses } });
  });

  /**
  * Answer 400 `{ok:false,error}` like the server.ts global handler — sent here so this module stands alone
  * (registered directly, without a Fastify error handler). Unknown input stays 400, business failures stay 200.
   */
  const bad = (reply: FastifyReply, err: LakarError) => reply.code(400).send({ ok: false, error: err.toBody() });

  /** `harnessDef`, or answer 400 for an unknown id (undefined = response already sent). */
  const defOr400 = (id: string, reply: FastifyReply): HarnessDef | 'other' | undefined => {
    const h = harnessDef(id);
    if (h === undefined) {
      bad(reply, unknownHarness(id, d));
      return undefined;
    }
    return h;
  };

  /** A real def (not `other`), or answer 400 (undefined = response already sent). */
  const realOr400 = (id: string, reply: FastifyReply): HarnessDef | undefined => {
    const h = defOr400(id, reply);
    if (h === undefined) return undefined;
    if (h === 'other') {
      bad(reply, new LakarError('SCHEMA_INVALID', `harness ${OTHER.id} has no config file`, { hint: 'use Set up manually on the Connections page' }));
      return undefined;
    }
    return h;
  };

  /**
   * Read the config file: raw bytes (for a byte-identical `.bak`), UTF-8 text, and its original mode
   * (kept on write — a config can hold OAuth/keys; new files are created 0600).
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
      // mode unreadable: use the default 0600
    }
    return { raw, text, mode };
  };

  /**
   * Install the `lakar` entry into config file `h`: detect → MCP entry → read+merge → `.bak` backup → atomic write.
   * Business failures return `state:'failed'` (200, not a throw) so the Failed row gets its message.
   */
  const install = async (h: HarnessDef): Promise<HarnessResult> => {
    const file = h.configPath(d);
    if (!h.detected(d, file)) return { id: h.id, state: 'failed', message: 'harness not detected on this computer' };
    const mcp = mcpConfig();
    if (!mcp) return { id: h.id, state: 'failed', message: 'MCP entry not found (run the build or set LAKAR_MCP_ENTRY)' };
    const read = await readConfigFile(file);
    if (read === 'unreadable') return { id: h.id, state: 'failed', message: 'the config file cannot be read' };
    if (read === 'not-utf8') return { id: h.id, state: 'failed', message: 'the config file is not UTF-8 text' };
    const merged = h.codec.merge(read === 'absent' ? undefined : read.text, mcp);
    if (!merged.ok) return { id: h.id, state: 'failed', message: merged.message };
    const mode = read === 'absent' ? 0o600 : read.mode;
    try {
      // The config directory may not exist yet (marker/env override says detected, file not written yet).
      await mkdir(dirname(file), { recursive: true });
      let backup: string | undefined;
      if (read !== 'absent') {
        backup = `${file}.bak`;
        await writeFileAtomic(backup, read.raw, read.mode);
      }
      await writeFileAtomic(file, merged.out, mode);
      return { id: h.id, state: 'installed', ...(backup ? { backup } : {}) };
    } catch (e) {
      return { id: h.id, state: 'failed', message: `failed to write the config file: ${errorMessage(e)}` };
    }
  };

  /** Remove the `lakar` entry (`.bak` backup first). No file / no entry → `not-installed` without writing. */
  const uninstall = async (h: HarnessDef): Promise<HarnessResult> => {
    const file = h.configPath(d);
    if (!h.detected(d, file)) return { id: h.id, state: 'failed', message: 'harness not detected on this computer' };
    const read = await readConfigFile(file);
    if (read === 'absent') return { id: h.id, state: 'not-installed' };
    if (read === 'unreadable') return { id: h.id, state: 'failed', message: 'the config file cannot be read' };
    if (read === 'not-utf8') return { id: h.id, state: 'failed', message: 'the config file is not UTF-8 text' };
    const stripped = h.codec.strip(read.text);
    if (stripped === null) return { id: h.id, state: 'not-installed' };
    if (!stripped.ok) return { id: h.id, state: 'failed', message: stripped.message };
    try {
      const backup = `${file}.bak`;
      await writeFileAtomic(backup, read.raw, read.mode);
      // `out:null` = a block file owned by Lakar (Continue): deleted whole; Undo restores it from `.bak`.
      if (stripped.out === null) await rm(file);
      else await writeFileAtomic(file, stripped.out, read.mode);
      return { id: h.id, state: 'not-installed', backup };
    } catch (e) {
      return { id: h.id, state: 'failed', message: `failed to write the config file: ${errorMessage(e)}` };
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
   * Restore `<file>.bak` to its original path (atomic, mode follows `.bak`). Without `.bak` — install created the file
   * from a marker/env override — the file is deleted if it only holds the lakar entry; otherwise `restored:false`.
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
        // .bak mode unreadable: use the default 0600
      }
      await writeFileAtomic(file, backup, mode);
      restored = true;
      // .bak has been copied back: delete it so a later revert does not apply a stale backup
      // (and so a copy of the old config — which may hold credentials — does not stay around forever).
      await rm(bak, { force: true });
    } catch (e) {
      if (isEnoent(e)) {
        // no .bak: restore the "file did not exist" state only if install really created the file (only lakar).
        const read = await readConfigFile(file);
        if (typeof read === 'object' && h.codec.onlyLakar(read.text)) {
          try {
            await rm(file);
            restored = true;
          } catch {
            // delete failed: restored stays false
          }
        }
      }
      // other failures (restore failed, etc.): nothing changes
    }
    log(`lakard: revert ${h.id} → ${restored ? 'restored' : 'nothing'}`);
    return reply.code(200).send({ ok: true, data: { id: h.id, restored } satisfies HarnessRevertResult });
  });

  /** Open the config file in the OS file manager. No file → `opened:false`. */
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
