// lakard cloud mode (AD-C3, architecture-lakar-cloud): workspace token, `GET /healthz`, and the gate for desktop-only
// routes. All cloud logic is centralized here so the original routes (auth.ts, harnesses.ts, export.ts) are untouched.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { LakarError } from '@lakar/schema';

/** Runner/gateway health check route (AD-C3): always registered, no token, no sensitive data. */
export const HEALTHZ_PATH = '/healthz';

/** Token from header `Authorization: Bearer <token>` (scheme case-insensitive); otherwise undefined. */
export function bearerToken(header: string | string[] | undefined): string | undefined {
  const value = Array.isArray(header) ? header[0] : header;
  if (value === undefined) return undefined;
  const m = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(value);
  return m?.[1];
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/** Constant-time comparison: SHA-256 both sides (same length) then `timingSafeEqual`. */
export function tokenMatches(given: string | undefined, expected: string): boolean {
  // Without a token still goes through hash + timingSafeEqual so response time does not distinguish the cases.
  const ok = timingSafeEqual(sha256(given ?? ''), sha256(expected));
  return ok && given !== undefined;
}

const isHealthz = (req: FastifyRequest) => (req.method === 'GET' || req.method === 'HEAD') && req.routeOptions.url === HEALTHZ_PATH;

/**
 * `GET /healthz` (HEAD comes automatically) + workspace token hook. Called right after `Fastify()` so this
 * `onRequest` hook runs first (before the Origin guard, activity hook, and cloud gate). Without `token`
 * only `/healthz` is added (other behaviour identical).
 */
export function registerWorkspaceAuth(app: FastifyInstance, token: string | undefined): void {
  app.get(HEALTHZ_PATH, async (_req, reply) => reply.code(200).send({ ok: true, data: { status: 'ok' } }));
  if (token === undefined) return;
  app.addHook('onRequest', async (req, reply) => {
    if (isHealthz(req)) return;
    if (tokenMatches(bearerToken(req.headers.authorization), token)) return;
    // The `{ok:false,error:{code:'UNAUTHORIZED'}}` pattern already used by auth.ts (not a member of the ErrorCode enum).
    return reply
      .code(401)
      .header('www-authenticate', 'Bearer')
      .send({
        ok: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'workspace token is missing or does not match',
          hint: 'a cloud workspace only accepts requests from the gateway: send header Authorization: Bearer <LAKAR_WORKSPACE_TOKEN>',
          retryable: false,
        },
      });
  });
}

type DesktopRoute = { what: string; hint: string };

const HARNESS: DesktopRoute = {
  what: 'installing MCP into local harnesses',
  hint: "a cloud workspace has no local harness; connect the agent to Lakar's remote MCP server (Connect to AI panel)",
};
const SIGN_IN: DesktopRoute = {
  what: 'sign-in/sign-out through a local browser',
  hint: 'a cloud workspace uses the account signed in to the web app; sign in and out on the web page',
};
const EXPORT_FILE: DesktopRoute = {
  what: 'export to a local folder',
  hint: 'use POST /viewer/docs/:slug/export-download (browser download)',
};
const APP_PREVIEW: DesktopRoute = {
  what: 'running apps on the canvas',
  hint: "local addresses are only reachable from the user's computer; open this file in the Lakar desktop app",
};

/**
 * Desktop-only routes (AD-C3) → 501 `NOT_SUPPORTED` in a cloud workspace. Key = fastify `METHOD route-pattern`
 * (`req.routeOptions.url`); HEAD is treated like GET. New desktop routes only need adding here.
 * Room/share/comment/Join routes, `/viewer/auth/status`, and `/viewer/onboarding` are deliberately not gated (AD-C2).
 */
export const DESKTOP_ONLY_ROUTES: ReadonlyMap<string, DesktopRoute> = new Map([
  ['GET /viewer/connections', HARNESS],
  ['GET /viewer/connections/harnesses', HARNESS],
  ['POST /viewer/connections/harnesses/:id/install', HARNESS],
  ['POST /viewer/connections/harnesses/:id/uninstall', HARNESS],
  ['POST /viewer/connections/harnesses/:id/revert', HARNESS],
  ['POST /viewer/connections/harnesses/:id/reveal', HARNESS],
  ['POST /viewer/auth/start', SIGN_IN],
  ['POST /viewer/auth/otp/verify', SIGN_IN],
  ['POST /viewer/auth/session', SIGN_IN],
  ['POST /viewer/auth/logout', SIGN_IN],
  ['GET /viewer/auth/callback', SIGN_IN],
  ['POST /viewer/docs/:slug/export-file', EXPORT_FILE],
  ['GET /viewer/app-frame', APP_PREVIEW],
  ['GET /viewer/app-bridge.js', APP_PREVIEW],
  ['POST /viewer/app-check', APP_PREVIEW],
]);

/** Central cloud workspace gate: one `onRequest` hook answers `DESKTOP_ONLY_ROUTES` routes with 501. */
export function registerCloudGate(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    const pattern = req.routeOptions.url;
    if (pattern === undefined) return;
    const route = DESKTOP_ONLY_ROUTES.get(`${req.method === 'HEAD' ? 'GET' : req.method} ${pattern}`);
    if (!route) return;
    const err = new LakarError('NOT_SUPPORTED', `${route.what} is not available in a cloud workspace`, { hint: route.hint });
    return reply.code(501).send({ ok: false, error: err.toBody() });
  });
}

/**
 * Host for URLs that connect back to the daemon itself (render pool, URLs in `/viewer/connections`): wildcard binds
 * (`0.0.0.0`, `::`) → `127.0.0.1` (the render host resolver only exempts 127.0.0.1/localhost), IPv6 → `[..]`.
 */
export function connectHost(host: string): string {
  if (host === '0.0.0.0' || host === '::' || host === '0:0:0:0:0:0:0:0') return '127.0.0.1';
  return host.includes(':') ? `[${host}]` : host;
}
