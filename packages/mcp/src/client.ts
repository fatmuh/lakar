// HTTP client to lakard. mcp is stateless (AD-1): all state is in the daemon, behind a sessionId.
import { LAKAR_VERSION, SCHEMA_VERSION, SESSION_HEADER, VERSION_HINT, errorMessage, type ApiErrorBody, type ApiResult } from '@lakar/schema';

export { VERSION_HINT };

export const START_HINT =
  'start the service: systemctl --user start lakard (not installed yet: bash /root/lakar/tools/lakard/install-service.sh; ' +
  'manually: /opt/node-26/bin/node /root/lakar/packages/daemon/dist/main.js)';
/** Client name sent when creating a session. */
export const CLIENT_NAME = 'lakar-mcp';

export class DaemonUnavailableError extends Error {
  constructor(url: string, cause: unknown) {
    super(`lakard is not responding at ${url} (${errorMessage(cause)}). ${START_HINT}`);
    this.name = 'DaemonUnavailableError';
  }
}

/** lakard and mcp versions differ: every tool (except status) fails until the daemon is restarted. */
export class VersionMismatchError extends Error {
  readonly body: ApiErrorBody;
  constructor(body: ApiErrorBody) {
    super(formatError(body));
    this.name = 'VersionMismatchError';
    this.body = body;
  }
}

/** `POST /sessions` response; `publicOrigin` only exists in a cloud workspace (`LAKAR_PUBLIC_ORIGIN`, AD-C6). */
export type SessionInfo = { sessionId: string; version?: string; schemaVersion?: number; publicOrigin?: string };

/**
 * Agent harness behind the MCP server (`clientInfo` from initialize), e.g. `{name: 'claude-code', version: '2.1.0'}`.
 * `model` is optional (spec-design-batch item 4): the `clientInfo.model` extension when the harness sends it, or env
 * `LAKAR_AGENT_MODEL` of the MCP process; used by the cursor tag "Claude Code · Opus 5.5".
 */
export type AgentInfo = { name: string; version?: string; model?: string };
/** Agent harness header when creating a session (same as `AGENT_HEADER` in daemon events.ts). */
export const AGENT_HEADER = 'x-lakar-agent';
/** Optional agent model header when creating a session (same as `MODEL_HEADER` in daemon events.ts). */
export const MODEL_HEADER = 'x-lakar-model';

/** Safe header value: visible ASCII + spaces only, trimmed, at most 64 characters; empty → undefined. */
const headerValue = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/[^ -~]/g, '').trim().slice(0, 64).trim();
  return t || undefined;
};

/** Harness header from `clientInfo.name`. */
export function agentHeader(info: AgentInfo | undefined): string | undefined {
  return headerValue(info?.name);
}

/** Model header: `clientInfo.model` (extension), then env `LAKAR_AGENT_MODEL`; neither → undefined. */
export function modelHeader(info: AgentInfo | undefined, env: Record<string, string | undefined> = process.env): string | undefined {
  return headerValue(info?.model) ?? headerValue(env.LAKAR_AGENT_MODEL);
}

export type DaemonClientOptions = {
  agent?: () => AgentInfo | undefined;
  /**
   * Cloud workspace token (AD-C3): sent as `Authorization: Bearer` on every request to a cloud mode lakard.
   * Without this option there is no extra header (a local lakard stays as before).
   */
  token?: string;
};

/**
 * One transport shape for two backends: `DaemonClient` (HTTP to lakard) and `FileClient`
 * (`--file` mode, without a daemon). `setAgent` is called after MCP initialize, when `clientInfo` is known.
 */
export type LakarTransport = {
  call<T>(path: string, body?: unknown): Promise<ApiResult<T>>;
  status<T>(): Promise<ApiResult<T>>;
  setAgent(provider: () => AgentInfo | undefined): void;
  /**
   * Public origin of the cloud workspace (AD-C6) when the backend knows it, the base of "Open in Lakar" viewer links.
   * Optional: a backend without a public origin (`FileClient`, local lakard) → no link.
   */
  publicOrigin?(): string | undefined;
};

/** Importing a page: 15 s to fetch it, up to 60 s to open and read it, plus placing the layers. */
const IMPORT_TIMEOUT_MS = 120_000;

export class DaemonClient {
  readonly url: string;
  /** Session promise shared by all parallel callers; reset on failure or 401. */
  #sessionPromise: Promise<string> | undefined;
  #agent: (() => AgentInfo | undefined) | undefined;
  readonly #auth: Record<string, string>;
  /** `publicOrigin` from the last `/sessions` response (updated on every new session, e.g. after a daemon restart). */
  #publicOrigin: string | undefined;

  constructor(url: string, options: DaemonClientOptions = {}) {
    this.url = url.replace(/\/+$/, '');
    this.#agent = options.agent;
    this.#auth = options.token ? { authorization: `Bearer ${options.token}` } : {};
  }

  /** Public origin of the cloud workspace from the last session; undefined before the first session or on a local lakard. */
  publicOrigin(): string | undefined {
    return this.#publicOrigin;
  }

  /** Replace the agent info provider (other backend: FileClient passes it to FileTransport). */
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
      throw new DaemonUnavailableError(this.url, new Error(`HTTP ${res.status} response is not JSON`));
    }
    // Not the AD-11 shape (e.g. fastify's built in 404 from an old lakard without this route) → formatted error, not a TypeError.
    if (typeof (result as { ok?: unknown })?.ok !== 'boolean' || (!result.ok && typeof result.error?.code !== 'string')) {
      result = {
        ok: false,
        error:
          res.status === 404
            ? {
                code: 'VERSION_MISMATCH',
                message: `lakard at ${this.url} does not know ${method} ${path} (HTTP 404; probably an old version, ${CLIENT_NAME} ${LAKAR_VERSION})`,
                hint: VERSION_HINT,
                retryable: false,
              }
            : { code: 'EXEC_ERROR', message: `lakard HTTP ${res.status} response is not shaped {ok, data|error}`, hint: VERSION_HINT, retryable: true },
      };
    }
    return { status: res.status, result };
  }

  /** GET /status (without a session). */
  async status<T>(): Promise<ApiResult<T>> {
    return (await this.#request<T>('/status', undefined, undefined, 'GET')).result;
  }

  /**
   * The sessionId is created lazily on the first call (the mcp process stays alive even when the daemon is down).
   * The mcp version is sent and compared with the version in the response; different → VersionMismatchError (retried
   * on the next call because the daemon can be restarted).
   */
  #session(): Promise<string> {
    if (!this.#sessionPromise) {
      const p = (async () => {
        // Agent harness (MCP clientInfo) as a header: the viewer uses it for the agent cursor name and color.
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
          throw new Error(`failed to create a session: ${result.error.message}`);
        }
        const { version, schemaVersion } = result.data;
        if (version !== LAKAR_VERSION || schemaVersion !== SCHEMA_VERSION) {
          throw new VersionMismatchError({
            code: 'VERSION_MISMATCH',
            message: `version mismatch: lakard ${version ?? '(old, no version)'} (schema ${schemaVersion ?? '?'}), ${CLIENT_NAME} ${LAKAR_VERSION} (schema ${SCHEMA_VERSION})`,
            hint: VERSION_HINT,
            retryable: false,
          });
        }
        // The public origin comes with the session response (no extra GET /status); only an http(s) string is used.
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

  /** Call a daemon endpoint within the session. Session lost (daemon restart, HTTP 401) → new session, retry once. */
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
