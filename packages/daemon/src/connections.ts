// Route `GET /viewer/connections` (viewer Connections page + desktop app): the real lakard URL and
// the stdio MCP server config for harnesses. Read-only; response shape AD-11 `{ok:true,data}`.
import type { FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Default MCP entry: repo layout `packages/mcp/dist/main.js` (relative to `packages/daemon/{src,dist}`). */
export const DEFAULT_MCP_ENTRY = fileURLToPath(new URL('../../mcp/dist/main.js', import.meta.url));

/** Stdio MCP server config (`mcpServers.lakar` in the harness .mcp.json). */
export type McpServerConfig = { command: string; args: string[]; env: { LAKAR_URL: string } };
export type ConnectionsInfo = { url: string; mcp: McpServerConfig | null };

export type ConnectionRoutesOptions = {
  host: string;
  /** Config port: used when the server is not listening yet (inject tests). */
  port: number;
  /** MCP entry from config (`mcp_entry` / `LAKAR_MCP_ENTRY`); unset → `DEFAULT_MCP_ENTRY`. */
  mcpEntry?: string;
  /** Node runtime for `command` (default `process.execPath`, this daemon's runtime). */
  nodePath?: string;
  /**
   * Node runtime just for MCP from config (`mcp_node` / `LAKAR_MCP_NODE`). Used when the file exists; otherwise
   * `nodePath`, so the displayed config can always run.
   */
  mcpNode?: string;
  /** Test hook. */
  exists?: (path: string) => boolean;
};

/** Absolute path of the MCP entry when the file exists, otherwise null. */
export function resolveMcpEntry(configured: string | undefined, exists: (path: string) => boolean = existsSync): string | null {
  const entry = resolve(configured || DEFAULT_MCP_ENTRY);
  return exists(entry) ? entry : null;
}

/** Node runtime for `command`: `mcp_node` when set and present, otherwise the daemon runtime. */
export function resolveMcpNode(configured: string | undefined, fallback: string, exists: (path: string) => boolean = existsSync): string {
  if (!configured) return fallback;
  const node = resolve(configured);
  return exists(node) ? node : fallback;
}

export function registerConnectionRoutes(app: FastifyInstance, { host, port, mcpEntry, mcpNode, nodePath = process.execPath, exists = existsSync }: ConnectionRoutesOptions): void {
  app.get('/viewer/connections', async (_req, reply) => {
    const addr = app.server.address();
    const url = `http://${host}:${addr && typeof addr === 'object' ? addr.port : port}`;
    const entry = resolveMcpEntry(mcpEntry, exists);
    const command = resolveMcpNode(mcpNode, nodePath, exists);
    const data: ConnectionsInfo = { url, mcp: entry ? { command, args: [entry], env: { LAKAR_URL: url } } : null };
    return reply.code(200).send({ ok: true, data });
  });
}
