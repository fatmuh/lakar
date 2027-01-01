// Lakar version: one source for the daemon (`/status`, `/sessions`) and mcp (`SERVER_VERSION`).
// Bumped together with the release tag `v<LAKAR_VERSION>` (scripts/release.sh).
export const LAKAR_VERSION = '0.1.0';

/** HTTP header that carries the sessionId (AD-17); HTTP header names are case-insensitive. */
export const SESSION_HEADER = 'x-lakar-session';
/** Default lakard port (AD-14: 127.0.0.1 only). */
export const DEFAULT_LAKARD_PORT = 7466;
/** Default lakard URL for clients (mcp, bench harness). */
export const DEFAULT_LAKARD_URL = `http://127.0.0.1:${DEFAULT_LAKARD_PORT}`;
/** Hint when the client (mcp) and lakard versions differ. */
export const VERSION_HINT =
  'rebuild and restart the service: /opt/node-26/bin/pnpm -C /root/lakar build && systemctl --user restart lakard (or bash /root/lakar/scripts/release.sh)';
