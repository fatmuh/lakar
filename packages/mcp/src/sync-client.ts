// Transport client `lakar --server <url> --token <capabilityToken>` (spec-collab-cloud story 4):
// the third LakarTransport — a thin wrapper over `RoomClient` (@lakar/daemon), which holds the WebSocket
// connection to a `@lakar/sync` room + the `DocTransport` route engine on a local replica. Since story 5
// the transport core lives in the daemon (room-client.ts) so lakard itself can join a room;
// this file only maps the mcp API (agent peer name/kind, status, LakarTransport) to RoomClient
// without changing public behaviour.
import { RoomClient, maskToken, type RoomClientOptions } from '@lakar/daemon';
import type { DocTransport } from '@lakar/daemon';
import type { ApiResult, LakarDocument } from '@lakar/schema';
import { CLIENT_NAME, agentHeader, type AgentInfo, type LakarTransport } from './client.js';

/** The room token is a capability — in logs/status only the first 6 characters + ellipsis. */
export { maskToken };

/** `SyncClient` options — passed to `RoomClient` as they are. */
export type SyncClientOptions = RoomClientOptions;

/**
 * `SyncClient` is the `LakarTransport` for `--server` mode: it joins the room as an `agent`
 * peer on behalf of the harness (`setAgent`) and routes `call(path, body)` to a `DocTransport`
 * running on the local replica.
 */
export class SyncClient implements LakarTransport {
  readonly url: string;
  readonly token: string;
  /** Route engine (reads the replica + writes through ops) — the same one used by the file/daemon transport. */
  readonly backend: DocTransport;
  readonly #room: RoomClient;

  constructor(url: string, token: string, options: SyncClientOptions = {}) {
    this.#room = new RoomClient(url, token, {
      ...options,
      kind: 'agent',
      client: CLIENT_NAME,
      name: options.name ?? CLIENT_NAME,
      // RoomClient default slug() = replica doc.id — the tool target slug shape is identical to file mode.
    });
    this.url = this.#room.url;
    this.token = this.#room.token;
    this.backend = this.#room.backend;
  }

  // -------------------------------------------------------------------------
  // LakarTransport
  // -------------------------------------------------------------------------

  /** Agent clientInfo provider → join name + comment author (same as FileClient). */
  setAgent(provider: () => AgentInfo | undefined): void {
    this.#room.setAgent(() => agentHeader(provider()));
  }

  /** Server transport status (`/status` shape + fields `transport:'server'`, server, room, rev, peers). */
  async status<T>(): Promise<ApiResult<T>> {
    const r = await this.#room.status<T>();
    if (r.ok) {
      (r.data as { hint?: string }).hint =
        "server mode without a renderer: height:'hug' boards are not measured (height 0) — set x/y explicitly; render/network tools → NOT_SUPPORTED";
    }
    return r;
  }

  /** Tool route → DocTransport on the replica (clear error when fatal/disconnected). */
  call<T>(path: string, body: unknown = {}): Promise<ApiResult<T>> {
    return this.#room.call<T>(path, body);
  }

  // -------------------------------------------------------------------------
  // Test/diagnostic access
  // -------------------------------------------------------------------------

  /** The current stored document replica (undefined before the first welcome). */
  get doc(): LakarDocument | undefined {
    return this.#room.replica;
  }

  /** Replica rev (same as `doc.rev`). */
  get rev(): number | undefined {
    return this.#room.rev;
  }

  /** Number of peers in the room including this client. */
  get peers(): number {
    return this.#room.peers;
  }

  /** true when the WS connection is live and welcome has been received. */
  get connected(): boolean {
    return this.#room.connected;
  }

  /** Wait for the first/next welcome (tests). Rejects when fatal (wrong token) or the client is closed. */
  waitReady(): Promise<void> {
    return this.#room.waitReady();
  }

  /** Stop the client: close WS, reject pending commits + waitReady waiters, disable reconnect. */
  close(): void {
    this.#room.close();
  }
}
