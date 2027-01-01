// Klien HTTP ke lakard. mcp stateless (AD-1): semua state ada di daemon, di balik sessionId.
import { LAKAR_VERSION, SCHEMA_VERSION, SESSION_HEADER, VERSION_HINT, errorMessage, type ApiErrorBody, type ApiResult } from '@lakar/schema';

export { VERSION_HINT };

export const START_HINT =
  'jalankan service: systemctl --user start lakard (belum terpasang: bash /root/lakar/tools/lakard/install-service.sh; ' +
  'manual: /opt/node-26/bin/node /root/lakar/packages/daemon/dist/main.js)';
/** Nama klien yang dikirim saat membuat sesi. */
export const CLIENT_NAME = 'lakar-mcp';

export class DaemonUnavailableError extends Error {
  constructor(url: string, cause: unknown) {
    super(`lakard tidak menjawab di ${url} (${errorMessage(cause)}). ${START_HINT}`);
    this.name = 'DaemonUnavailableError';
  }
}

/** Versi lakard dan mcp berbeda: setiap tool (kecuali status) gagal sampai daemon di-restart. */
export class VersionMismatchError extends Error {
  readonly body: ApiErrorBody;
  constructor(body: ApiErrorBody) {
    super(formatError(body));
    this.name = 'VersionMismatchError';
    this.body = body;
  }
}

/** Respons `POST /sessions`; `publicOrigin` hanya ada di workspace cloud (`LAKAR_PUBLIC_ORIGIN`, AD-C6). */
export type SessionInfo = { sessionId: string; version?: string; schemaVersion?: number; publicOrigin?: string };

/**
 * Harness agen di balik server MCP (`clientInfo` dari initialize), mis. `{name: 'claude-code', version: '2.1.0'}`.
 * `model` opsional (spec-design-batch item 4): ekstensi `clientInfo.model` bila harness mengirimnya, atau env
 * `LAKAR_AGENT_MODEL` proses MCP; dipakai tag kursor "Claude Code · Opus 5.5".
 */
export type AgentInfo = { name: string; version?: string; model?: string };
/** Header harness agen saat membuat sesi (sama dengan `AGENT_HEADER` di daemon events.ts). */
export const AGENT_HEADER = 'x-lakar-agent';
/** Header model agen opsional saat membuat sesi (sama dengan `MODEL_HEADER` di daemon events.ts). */
export const MODEL_HEADER = 'x-lakar-model';

/** Nilai header aman: hanya ASCII tampak + spasi, dipangkas, maks 64 karakter; kosong → undefined. */
const headerValue = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/[^ -~]/g, '').trim().slice(0, 64).trim();
  return t || undefined;
};

/** Header harness dari `clientInfo.name`. */
export function agentHeader(info: AgentInfo | undefined): string | undefined {
  return headerValue(info?.name);
}

/** Header model: `clientInfo.model` (ekstensi), lalu env `LAKAR_AGENT_MODEL`; tidak ada → undefined. */
export function modelHeader(info: AgentInfo | undefined, env: Record<string, string | undefined> = process.env): string | undefined {
  return headerValue(info?.model) ?? headerValue(env.LAKAR_AGENT_MODEL);
}

export type DaemonClientOptions = {
  agent?: () => AgentInfo | undefined;
  /**
   * Token workspace cloud (AD-C3): dikirim sebagai `Authorization: Bearer` di setiap request ke lakard cloud mode.
   * Tanpa opsi ini tidak ada header tambahan (lakard lokal tetap seperti dulu).
   */
  token?: string;
};

/**
 * Satu bentuk transport untuk dua backend: `DaemonClient` (HTTP ke lakard) dan `FileClient`
 * (mode `--file`, tanpa daemon). `setAgent` dipanggil sesudah initialize MCP, saat `clientInfo` diketahui.
 */
export type LakarTransport = {
  call<T>(path: string, body?: unknown): Promise<ApiResult<T>>;
  status<T>(): Promise<ApiResult<T>>;
  setAgent(provider: () => AgentInfo | undefined): void;
  /**
   * Origin publik workspace cloud (AD-C6) bila backend mengenalnya, dasar link viewer "Open in Lakar".
   * Opsional: backend tanpa origin publik (`FileClient`, lakard lokal) → tanpa link.
   */
  publicOrigin?(): string | undefined;
};

/** Importing a page: 15 s to fetch it, up to 60 s to open and read it, plus placing the layers. */
const IMPORT_TIMEOUT_MS = 120_000;

export class DaemonClient {
  readonly url: string;
  /** Promise sesi dibagi semua pemanggil paralel; direset bila gagal atau 401. */
  #sessionPromise: Promise<string> | undefined;
  #agent: (() => AgentInfo | undefined) | undefined;
  readonly #auth: Record<string, string>;
  /** `publicOrigin` dari respons `/sessions` terakhir (diperbarui setiap sesi baru, mis. sesudah daemon restart). */
  #publicOrigin: string | undefined;

  constructor(url: string, options: DaemonClientOptions = {}) {
    this.url = url.replace(/\/+$/, '');
    this.#agent = options.agent;
    this.#auth = options.token ? { authorization: `Bearer ${options.token}` } : {};
  }

  /** Origin publik workspace cloud dari sesi terakhir; undefined sebelum sesi pertama atau di lakard lokal. */
  publicOrigin(): string | undefined {
    return this.#publicOrigin;
  }

  /** Ganti penyedia info agen (backend lain: FileClient menyalurkan ke FileTransport). */
  setAgent(provider: () => AgentInfo | undefined): void {
    this.#agent = provider;
  }

  async #request<T>(path: string, body: unknown, session?: string, method: 'POST' | 'GET' = 'POST', extra: Record<string, string> = {}): Promise<{ status: number; result: ApiResult<T> }> {
    let res: Response;
    try {
      res = await fetch(`${this.url}${path}`, {
        method,
        headers: method === 'POST' ? { 'content-type': 'application/json', ...(session ? { [SESSION_HEADER]: session } : {}), ...extra, ...this.#auth } : { ...this.#auth },
        ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
        signal: AbortSignal.timeout(path === '/viewer/import-url' ? IMPORT_TIMEOUT_MS : 60_000),
      });
    } catch (e) {
      throw new DaemonUnavailableError(this.url, (e as { cause?: unknown }).cause ?? e);
    }
    let result: ApiResult<T>;
    try {
      result = (await res.json()) as ApiResult<T>;
    } catch {
      throw new DaemonUnavailableError(this.url, new Error(`respons HTTP ${res.status} bukan JSON`));
    }
    // Bukan bentuk AD-11 (mis. 404 bawaan fastify dari lakard lama tanpa route ini) → error terformat, bukan TypeError.
    if (typeof (result as { ok?: unknown })?.ok !== 'boolean' || (!result.ok && typeof result.error?.code !== 'string')) {
      result = {
        ok: false,
        error:
          res.status === 404
            ? {
                code: 'VERSION_MISMATCH',
                message: `lakard di ${this.url} tidak mengenal ${method} ${path} (HTTP 404; kemungkinan versi lama, ${CLIENT_NAME} ${LAKAR_VERSION})`,
                hint: VERSION_HINT,
                retryable: false,
              }
            : { code: 'EXEC_ERROR', message: `respons lakard HTTP ${res.status} tidak berbentuk {ok, data|error}`, hint: VERSION_HINT, retryable: true },
      };
    }
    return { status: res.status, result };
  }

  /** GET /status (tanpa sesi). */
  async status<T>(): Promise<ApiResult<T>> {
    return (await this.#request<T>('/status', undefined, undefined, 'GET')).result;
  }

  /**
   * sessionId dibuat malas pada panggilan pertama (proses mcp tetap hidup walau daemon mati).
   * Versi mcp dikirim dan versi di respons dibandingkan; beda → VersionMismatchError (dicoba ulang
   * pada panggilan berikutnya karena daemon bisa di-restart).
   */
  #session(): Promise<string> {
    if (!this.#sessionPromise) {
      const p = (async () => {
        // Harness agen (clientInfo MCP) sebagai header: dipakai viewer untuk nama dan warna kursor agen.
        let agent: string | undefined;
        let model: string | undefined;
        try {
          const info = this.#agent?.();
          agent = agentHeader(info);
          model = modelHeader(info);
        } catch {
          agent = undefined;
        }
        const { result } = await this.#request<SessionInfo>(
          '/sessions',
          { client: CLIENT_NAME, version: LAKAR_VERSION, schemaVersion: SCHEMA_VERSION },
          undefined,
          'POST',
          { ...(agent ? { [AGENT_HEADER]: agent } : {}), ...(model ? { [MODEL_HEADER]: model } : {}) },
        );
        if (!result.ok) {
          if (result.error.code === 'VERSION_MISMATCH') throw new VersionMismatchError(result.error);
          throw new Error(`gagal membuat sesi: ${result.error.message}`);
        }
        const { version, schemaVersion } = result.data;
        if (version !== LAKAR_VERSION || schemaVersion !== SCHEMA_VERSION) {
          throw new VersionMismatchError({
            code: 'VERSION_MISMATCH',
            message: `versi tidak cocok: lakard ${version ?? '(lama, tanpa versi)'} (schema ${schemaVersion ?? '?'}), ${CLIENT_NAME} ${LAKAR_VERSION} (schema ${SCHEMA_VERSION})`,
            hint: VERSION_HINT,
            retryable: false,
          });
        }
        // Origin publik ikut respons sesi (tanpa GET /status tambahan); hanya string http(s) yang dipakai.
        const origin = result.data.publicOrigin;
        this.#publicOrigin = typeof origin === 'string' && /^https?:\/\//.test(origin) ? origin : undefined;
        return result.data.sessionId;
      })();
      this.#sessionPromise = p;
      p.catch(() => {
        if (this.#sessionPromise === p) this.#sessionPromise = undefined;
      });
    }
    return this.#sessionPromise;
  }

  /** Panggil endpoint daemon dalam sesi. Sesi hilang (daemon restart, HTTP 401) → sesi baru, ulang sekali. */
  async call<T>(path: string, body: unknown = {}): Promise<ApiResult<T>> {
    const pending = this.#session();
    const first = await this.#request<T>(path, body, await pending);
    if (first.status !== 401) return first.result;
    if (this.#sessionPromise === pending) this.#sessionPromise = undefined;
    return (await this.#request<T>(path, body, await this.#session())).result;
  }
}

export function formatError(e: ApiErrorBody): string {
  return `${e.code}: ${e.message}${e.hint ? `\nhint: ${e.hint}` : ''}${e.editId ? `\neditId: ${e.editId}` : ''}${e.retryable ? '\n(retryable)' : ''}`;
}
