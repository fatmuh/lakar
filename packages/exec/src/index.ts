// `execute` sandbox (AD-7): QuickJS **sync** release build, without fs/network,
// with a time limit (interrupt handler) and a memory limit per call.
import {
  RELEASE_SYNC,
  newQuickJSWASMModuleFromVariant,
  newVariant,
  shouldInterruptAfterDeadline,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSWASMModule,
} from 'quickjs-emscripten';
import type { Transaction } from '@lakar/core';
import type { CssVariablesPort, DtcgPort, IconCatalogPort, PhotoLibraryPort } from '@lakar/ports';
import { LakarError, errorMessage, type LakarDocument as Doc } from '@lakar/schema';
import { API, DEFAULT_TIMEOUT_MS, KEEP_MAX_BYTES, LOG_MAX_BYTES, LOG_MAX_LINES, MAX_OPS, SNIPPET_GLOBALS, VALUE_MAX_BYTES, type ApiContext } from './api.js';
import { HELPERS_JS, HELPER_GLOBALS } from './helpers.js';

export const PACKAGE = '@lakar/exec';
export * from './api.js';
export * from './helpers.js';

export const DEFAULT_MEMORY_BYTES = 64 * 1024 * 1024;

export type RunOptions = {
  timeoutMs?: number;
  memoryBytes?: number;
  /** Session `keep` from the previous successful execute (default `{}`). */
  keep?: Record<string, unknown>;
  /** Icon catalog (required): icon node canonicalization and `iconSearch` (AD-9). */
  icons: IconCatalogPort;
  /** Imported photos for `photo(ref)` (the daemon imports literal refs before the snippet). Absent → `photo()` NOT_FOUND. */
  photos?: PhotoLibraryPort;
  /** CSS variables parser for `importCssVariables` (daemon: @lakar/render). Absent → EXEC_ERROR. */
  cssVariables?: CssVariablesPort;
  /** W3C DTCG JSON parser for `importDtcgTokens` (daemon: @lakar/codegen). Absent → EXEC_ERROR. */
  dtcg?: DtcgPort;
  /** Measured height of `height:'hug'` boards (last render; `place`, `measuredHeight`). Absent → not measured yet. */
  boardHeights?: ReadonlyMap<string, number>;
  /** Active page ID of the session (target of `add(null)`/`children(null)`/`place`). Absent → first page. */
  activePageId?: string;
};
export type RunSuccess = {
  ok: true;
  /** The last expression value (JSON); absent when `undefined`. Truncated → string + `valueTruncated`. */
  value?: unknown;
  valueTruncated?: true;
  /** `console.log` lines (already limited; the last line marks truncation). */
  logs: string[];
  /** New `keep`; the caller saves it only when the commit succeeds. */
  keep: Record<string, unknown>;
};
export type RunResult = RunSuccess | { ok: false; error: LakarError };

const WASM_PAGE = 64 * 1024;
/** Base WASM heap space (runtime + empty context) outside the snippet memory limit. */
const BASE_HEAP_BYTES = 16 * 1024 * 1024;

// exec is compiled without the DOM lib/@types/node; `WebAssembly.Memory` is taken through a minimal type.
type WasmMemoryCtor = new (d: { initial: number; maximum: number }) => object;
const WasmMemory = (globalThis as unknown as { WebAssembly: { Memory: WasmMemoryCtor } }).WebAssembly.Memory;

const modules = new Map<number, Promise<QuickJSWASMModule>>();
/**
 * Load the WASM module once per memory limit (async); after that snippet execution is fully synchronous.
 * The memory limit is enforced with a `WebAssembly.Memory` with `maximum`: in this build QuickJS `setMemoryLimit`
 * cannot count allocation sizes (malloc_usable_size is not available), so the WASM heap
 * itself is limited. Snippets run sequentially (synchronous), so the module limit = the per call limit.
 */
function loadQuickJS(memoryBytes: number = DEFAULT_MEMORY_BYTES): Promise<QuickJSWASMModule> {
  let p = modules.get(memoryBytes);
  if (!p) {
    const maximum = Math.ceil((BASE_HEAP_BYTES + memoryBytes) / WASM_PAGE);
    const wasmMemory = new WasmMemory({ initial: Math.min(256, maximum), maximum });
    p = newQuickJSWASMModuleFromVariant(newVariant(RELEASE_SYNC, { wasmMemory } as Parameters<typeof newVariant>[1]));
    modules.set(memoryBytes, p);
  }
  return p;
}

const SNIPPET_FILE = 'snippet.js';
const PRELUDE_FILE = 'lakar-api.js';
const HELPERS_FILE = 'lakar-helpers.js';
const HOST_FIND = '__lakar_find';
const HOST_LOG = '__lakar_log';

/**
 * Prelude inside QuickJS: `console.log`, `keep`, and `find` (the RegExp filter runs in the sandbox,
 * so it can be interrupted). Its completion value is the `finish` function that serializes the final value and
 * `keep` with `JSON.stringify` inside the sandbox.
 */
const prelude = (keepJson: string) => `(function () {
  const g = globalThis;
  const hostFind = g.${HOST_FIND}, hostLog = g.${HOST_LOG};
  delete g.${HOST_FIND};
  delete g.${HOST_LOG};
  const fmt = (v) => {
    if (typeof v === 'string') return v;
    try { const s = JSON.stringify(v); return s === undefined ? String(v) : s; } catch (e) { return String(v); }
  };
  g.console = { log: function log(...args) { hostLog(args.map(fmt).join(' ')); } };
  g.find = function find(query) {
    if (query !== null && typeof query === 'object' && query.name instanceof RegExp) {
      const re = query.name;
      const rest = Object.assign({}, query);
      delete rest.name;
      return hostFind(rest).filter((n) => { re.lastIndex = 0; return re.test(n.name); });
    }
    return query === undefined ? hostFind() : hostFind(query);
  };
  g.keep = JSON.parse(${JSON.stringify(keepJson)});
  return function finish(value) {
    const out = {};
    try { out.value = JSON.stringify(value); } catch (e) { out.value = JSON.stringify(String(value)); }
    const k = g.keep;
    if (k === null || typeof k !== 'object' || Array.isArray(k)) out.keepError = 'keep must be a JSON object, not ' + (Array.isArray(k) ? 'array' : k === null ? 'null' : typeof k);
    else { try { out.keep = JSON.stringify(k); } catch (e) { out.keepError = 'keep cannot be serialized to JSON: ' + (e && e.message ? e.message : String(e)); } }
    return out;
  };
})()`;

/** UTF-8 length without TextEncoder (exec is compiled without the DOM lib). */
function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/** Truncate a string to at most `max` UTF-8 bytes (safe estimate per character). */
function truncateUtf8(s: string, max: number): string {
  let n = 0;
  let i = 0;
  for (; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const w = c < 0x80 ? 1 : c < 0x800 ? 2 : c >= 0xd800 && c <= 0xdbff ? 4 : 3;
    if (n + w > max) break;
    n += w;
    if (w === 4) i++;
  }
  return s.slice(0, i);
}

class LogBuffer {
  readonly lines: string[] = [];
  #bytes = 0;
  #dropped = 0;
  push(text: string): void {
    for (const line of text.split('\n')) {
      const size = utf8Length(line) + 1;
      if (this.lines.length >= LOG_MAX_LINES || this.#bytes + size > LOG_MAX_BYTES) {
        this.#dropped++;
        continue;
      }
      this.lines.push(line);
      this.#bytes += size;
    }
  }
  result(): string[] {
    if (!this.#dropped) return this.lines;
    return [...this.lines, `… (log truncated: ${this.#dropped} lines dropped; limit ${LOG_MAX_LINES} lines / ${LOG_MAX_BYTES / 1024} KB)`];
  }
}

type Dumped = { name?: unknown; message?: unknown; stack?: unknown; lineNumber?: unknown; __lakarError?: unknown };

/** Snippet line location from a QuickJS error: the first `snippet.js:L:C` frame, or the SyntaxError `lineNumber`. */
function snippetLocation(dumped: unknown, code: string): { line: number; column?: number; text: string } | undefined {
  if (!dumped || typeof dumped !== 'object') return undefined;
  const d = dumped as Dumped;
  const m = typeof d.stack === 'string' ? /snippet\.js:(\d+)(?::(\d+))?/.exec(d.stack) : null;
  const line = m ? Number(m[1]) : typeof d.lineNumber === 'number' ? d.lineNumber : undefined;
  if (line === undefined) return undefined;
  const column = m?.[2] ? Number(m[2]) : undefined;
  const raw = code.split('\n')[line - 1] ?? '';
  const text = raw.trim().length > 160 ? `${raw.trim().slice(0, 160)}…` : raw.trim();
  return { line, column, text };
}

function withLocation(msg: string, loc: ReturnType<typeof snippetLocation>): string {
  if (!loc) return msg;
  return `baris ${loc.line}${loc.column !== undefined ? `:${loc.column}` : ''}: ${msg}${loc.text ? `\n> ${loc.text}` : ''}`;
}

const ROLLBACK = 'all changes of this snippet were undone (full rollback)';

function execErrorHint(dumped: unknown): string {
  const d = (dumped && typeof dumped === 'object' ? dumped : {}) as Dumped;
  const name = typeof d.name === 'string' ? d.name : '';
  const message = typeof d.message === 'string' ? d.message : '';
  if (name === 'ReferenceError') {
    return `only these globals are available: ${SNIPPET_GLOBALS.join(', ')}; built-in helpers: ${HELPER_GLOBALS.join(', ')} (no import/require/await/fetch); ${ROLLBACK}`;
  }
  if (name === 'TypeError' && /undefined|null/.test(message)) {
    return `null/undefined value: check the ID (use IDs from add()/find()/children() or created[].id) and the keep content (it holds only what earlier successful executes of this session saved); ${ROLLBACK}`;
  }
  if (name === 'SyntaxError') {
    return `write plain JavaScript (not TypeScript/JSX; no import/export/await); ${ROLLBACK}`;
  }
  return `perbaiki snippet; ${ROLLBACK}`;
}

function describeDumped(d: unknown): string {
  if (d && typeof d === 'object') {
    const o = d as Dumped;
    if (typeof o.message === 'string') return `${typeof o.name === 'string' ? o.name : 'Error'}: ${o.message}`;
  }
  try {
    return JSON.stringify(d) ?? String(d);
  } catch {
    return String(d);
  }
}

/**
 * Run a snippet on transaction `tx`. The snippet does NOT commit/rollback by itself:
 * the caller must `tx.rollback()` when `ok:false` and `tx.commit()` when `ok:true`.
 * Host errors (e.g. SCHEMA_INVALID from `add`) can be caught by the snippet; when uncaught,
 * their code is passed on as is (+ line location). Other snippet errors → EXEC_ERROR, over the time limit →
 * EXEC_TIMEOUT. More than `MAX_OPS` mutation ops → EXEC_ERROR even when the snippet catches it.
 */
export async function runSnippet(code: string, tx: Transaction, opts: RunOptions): Promise<RunResult> {
  const memoryBytes = opts.memoryBytes ?? DEFAULT_MEMORY_BYTES;
  const qjs = await loadQuickJS(memoryBytes);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const runtime = qjs.newRuntime();
  runtime.setMemoryLimit(memoryBytes);
  runtime.setMaxStackSize(1024 * 1024);
  const deadline = Date.now() + timeoutMs;
  let timedOut = false;
  const interrupt = shouldInterruptAfterDeadline(deadline);
  runtime.setInterruptHandler((rt) => {
    if (interrupt(rt)) {
      timedOut = true;
      return true;
    }
    return false;
  });
  const ctx = runtime.newContext();
  const hostErrors: LakarError[] = [];
  const logs = new LogBuffer();
  let ops = 0;
  let fatal: LakarError | undefined;
  // Document at the start of the snippet (`diff` baseline): mutations only happen through API calls during eval, so
  // a copy here is surely pre snippet.
  const baseDoc = JSON.parse(JSON.stringify(tx.view())) as Doc;
  const apiCtx: ApiContext = {
    tx,
    view: () => tx.view(),
    baseDoc: () => baseDoc,
    icons: opts.icons,
    ...(opts.photos ? { photos: opts.photos } : {}),
    ...(opts.cssVariables ? { cssVariables: opts.cssVariables } : {}),
    ...(opts.dtcg ? { dtcg: opts.dtcg } : {}),
    ...(opts.boardHeights ? { boardHeights: opts.boardHeights } : {}),
    ...(opts.activePageId !== undefined ? { activePageId: opts.activePageId } : {}),
    countOp() {
      ops++;
      if (ops > MAX_OPS) {
        fatal = new LakarError('EXEC_ERROR', `the snippet exceeded the limit of ${MAX_OPS} mutation ops per execute`, {
          hint: `split the work over several executes (save IDs in keep to continue); ${ROLLBACK}`,
        });
        throw fatal;
      }
    },
  };

  const timeoutError = () =>
    new LakarError('EXEC_TIMEOUT', `the snippet exceeded the ${timeoutMs} ms time limit`, {
      hint: `avoid endless loops; split large work into several executes; ${ROLLBACK}`,
    });

  /** Map a (dumped) QuickJS error to a LakarError + snippet line location. */
  const toLakarError = (dumped: unknown): LakarError => {
    if (timedOut) return timeoutError();
    const loc = snippetLocation(dumped, code);
    const idx = typeof dumped === 'object' && dumped !== null ? (dumped as Dumped).__lakarError : undefined;
    const host = fatal ?? (typeof idx === 'number' ? hostErrors[idx] : undefined);
    if (host) return new LakarError(host.code, withLocation(host.message, loc), { hint: host.hint, retryable: host.retryable });
    if (/out of memory/i.test(describeDumped(dumped))) {
      return new LakarError('EXEC_ERROR', `the snippet exceeded the ${memoryBytes} byte memory limit`, {
        hint: `reduce the data created in the snippet; ${ROLLBACK}`,
      });
    }
    const what = loc ? describeDumped(dumped) : `uncaught error in the snippet: ${describeDumped(dumped)}`;
    return new LakarError('EXEC_ERROR', withLocation(what, loc), { hint: execErrorHint(dumped) });
  };

  try {
    const register = (name: string, fn: (args: unknown[]) => unknown) => {
      const handle = ctx.newFunction(name, (...argHandles: QuickJSHandle[]) => {
        try {
          if (fatal) throw fatal;
          const args = argHandles.map((h) => ctx.dump(h));
          return toHandle(ctx, fn(args));
        } catch (e) {
          const err = ctx.newError({ name: e instanceof LakarError ? 'LakarError' : 'TypeError', message: errorMessage(e) });
          if (e instanceof LakarError) {
            hostErrors.push(e);
            ctx.setProp(err, '__lakarError', ctx.newNumber(hostErrors.length - 1));
            const codeHandle = ctx.newString(e.code);
            ctx.setProp(err, 'code', codeHandle);
            codeHandle.dispose();
          }
          return { error: err };
        }
      });
      ctx.setProp(ctx.global, name, handle);
      handle.dispose();
    };
    for (const [name, fn] of Object.entries(API)) {
      register(name === 'find' ? HOST_FIND : name, (args) => fn.call(apiCtx, args));
    }
    register(HOST_LOG, ([line]) => {
      logs.push(String(line));
      return undefined;
    });

    const pre = ctx.evalCode(prelude(JSON.stringify(opts.keep ?? {})), PRELUDE_FILE, { type: 'global', strict: true });
    if (pre.error) {
      const dumped = ctx.dump(pre.error) as unknown;
      pre.error.dispose();
      throw new Error(`sandbox prelude failed: ${describeDumped(dumped)}`);
    }
    const finish = pre.value;
    try {
      // Built-in design helpers (skill core prelude, spec-skeleton-live-build): ordinary globals that may be redeclared.
      const helpers = ctx.evalCode(HELPERS_JS, HELPERS_FILE, { type: 'global', strict: true });
      if (helpers.error) {
        const dumped = ctx.dump(helpers.error) as unknown;
        helpers.error.dispose();
        throw new Error(`sandbox helper failed: ${describeDumped(dumped)}`);
      }
      helpers.value.dispose();
      const result = ctx.evalCode(code, SNIPPET_FILE, { type: 'global', strict: true });
      if (result.error) {
        const dumped = ctx.dump(result.error) as unknown;
        result.error.dispose();
        return { ok: false, error: toLakarError(dumped) };
      }
      const fin = ctx.callFunction(finish, ctx.undefined, result.value);
      result.value.dispose();
      if (fin.error) {
        const dumped = ctx.dump(fin.error) as unknown;
        fin.error.dispose();
        return { ok: false, error: toLakarError(dumped) };
      }
      const out = ctx.dump(fin.value) as { value?: string; keep?: string; keepError?: string };
      fin.value.dispose();
      if (fatal) return { ok: false, error: fatal };
      return finishResult(out, logs.result());
    } finally {
      finish.dispose();
    }
  } finally {
    try {
      ctx.dispose();
      runtime.dispose();
    } catch {
      // Broken runtime (e.g. after out of memory): drop the module, the next call loads it again.
      modules.delete(memoryBytes);
    }
  }
}

function finishResult(out: { value?: string; keep?: string; keepError?: string }, logs: string[]): RunResult {
  const keepHint = `keep must be a plain JSON object (string/number/boolean/null/array/object; no functions or cycles), max ${KEEP_MAX_BYTES / 1024} KB; e.g. keep.hero = add(...); ${ROLLBACK}`;
  if (out.keepError !== undefined) return { ok: false, error: new LakarError('SCHEMA_INVALID', out.keepError, { hint: keepHint }) };
  const keepJson = out.keep ?? '{}';
  const keepBytes = utf8Length(keepJson);
  if (keepBytes > KEEP_MAX_BYTES) {
    return { ok: false, error: new LakarError('SCHEMA_INVALID', `keep is too large: ${keepBytes} bytes (max ${KEEP_MAX_BYTES})`, { hint: `save only IDs in keep, not node data; ${keepHint}` }) };
  }
  const res: RunSuccess = { ok: true, logs, keep: JSON.parse(keepJson) as Record<string, unknown> };
  if (out.value !== undefined) {
    if (utf8Length(out.value) > VALUE_MAX_BYTES) {
      res.value = `${truncateUtf8(out.value, VALUE_MAX_BYTES)}…`;
      res.valueTruncated = true;
    } else {
      res.value = JSON.parse(out.value) as unknown;
    }
  }
  return res;
}

function toHandle(ctx: QuickJSContext, v: unknown): QuickJSHandle | undefined {
  if (v === undefined) return undefined;
  if (typeof v === 'string') return ctx.newString(v);
  if (typeof v === 'number') return ctx.newNumber(v);
  if (v === null) return ctx.null;
  if (typeof v === 'boolean') return v ? ctx.true : ctx.false;
  const r = ctx.evalCode(`(${JSON.stringify(v)})`);
  if (r.error) {
    r.error.dispose();
    throw new Error('failed to send a host value to the snippet');
  }
  return r.value;
}
export { renderApiMarkdown } from './api-md.js';
