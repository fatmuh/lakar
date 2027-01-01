// File transport client for `lakar --file <path>`: wraps `FileTransport` (@lakar/daemon) so the
// MCP server can use the same `call(path, body)` + `status()` + `setAgent()` as `DaemonClient`,
// without any lakard process (spec-collab-cloud story 2).
import { FileTransport, type FileTransportOptions } from '@lakar/daemon';
import type { ApiResult } from '@lakar/schema';
import { CLIENT_NAME, agentHeader, type AgentInfo, type LakarTransport } from './client.js';

/** `FileClient` is the `LakarTransport` for file mode: `call()` forwards to `FileTransport`. */
export class FileClient implements LakarTransport {
  /** Route by route backend on one `.lakar.json` (DocStore + core transaction, no HTTP). */
  readonly backend: FileTransport;

  constructor(file: string, options: FileTransportOptions = {}) {
    this.backend = new FileTransport(file, { client: CLIENT_NAME, ...options });
  }

  /** Agent clientInfo provider → sanitized harness name (same as the `x-lakar-agent` header). */
  setAgent(provider: () => AgentInfo | undefined): void {
    this.backend.setAgent(() => agentHeader(provider()));
  }

  /** File transport status (`/status` shape + fields `transport:'file'`, `file`, `slug`). */
  async status<T>(): Promise<ApiResult<T>> {
    return this.backend.status<T>();
  }

  /** Forwards a tool route to the backend; the `ApiResult` is exactly the daemon response. */
  async call<T>(path: string, body: unknown = {}): Promise<ApiResult<T>> {
    return this.backend.call<T>(path, body);
  }
}
