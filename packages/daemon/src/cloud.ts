// Cloud mode lakard (AD-C3, architecture-lakar-cloud): token workspace, `GET /healthz`, dan gerbang route khusus
// desktop. Semua logika cloud terpusat di sini supaya route asli (auth.ts, harnesses.ts, export.ts) tidak disentuh.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { LakarError } from '@lakar/schema';

/** Route health check runner/gateway (AD-C3): selalu terdaftar, tanpa token, tanpa data sensitif. */
export const HEALTHZ_PATH = '/healthz';

/** Isi token dari header `Authorization: Bearer <token>` (skema case-insensitive); selain itu undefined. */
export function bearerToken(header: string | string[] | undefined): string | undefined {
  const value = Array.isArray(header) ? header[0] : header;
  if (value === undefined) return undefined;
  const m = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(value);
  return m?.[1];
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/** Perbandingan constant-time: hash SHA-256 kedua sisi (panjang sama) lalu `timingSafeEqual`. */
export function tokenMatches(given: string | undefined, expected: string): boolean {
  // Tanpa token tetap melewati hash + timingSafeEqual supaya waktu respons tidak membedakan kasusnya.
  const ok = timingSafeEqual(sha256(given ?? ''), sha256(expected));
  return ok && given !== undefined;
}

const isHealthz = (req: FastifyRequest) => (req.method === 'GET' || req.method === 'HEAD') && req.routeOptions.url === HEALTHZ_PATH;

/**
 * `GET /healthz` (HEAD ikut otomatis) + hook token workspace. Dipanggil tepat setelah `Fastify()` supaya hook
 * `onRequest` ini berjalan paling awal (sebelum guard Origin, hook aktivitas, dan gerbang cloud). Tanpa `token`
 * hanya `/healthz` yang ditambahkan (perilaku lain identik).
 */
export function registerWorkspaceAuth(app: FastifyInstance, token: string | undefined): void {
  app.get(HEALTHZ_PATH, async (_req, reply) => reply.code(200).send({ ok: true, data: { status: 'ok' } }));
  if (token === undefined) return;
  app.addHook('onRequest', async (req, reply) => {
    if (isHealthz(req)) return;
    if (tokenMatches(bearerToken(req.headers.authorization), token)) return;
    // Pola `{ok:false,error:{code:'UNAUTHORIZED'}}` yang sudah dipakai auth.ts (bukan anggota enum ErrorCode).
    return reply
      .code(401)
      .header('www-authenticate', 'Bearer')
      .send({
        ok: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'token workspace tidak ada atau tidak cocok',
          hint: 'workspace cloud hanya menerima request dari gateway: kirim header Authorization: Bearer <LAKAR_WORKSPACE_TOKEN>',
          retryable: false,
        },
      });
  });
}

type DesktopRoute = { what: string; hint: string };

const HARNESS: DesktopRoute = {
  what: 'pemasangan MCP ke harness lokal',
  hint: 'workspace cloud tidak punya harness lokal; hubungkan agen ke server MCP remote Lakar (panel Connect to AI)',
};
const SIGN_IN: DesktopRoute = {
  what: 'sign-in/sign-out lewat browser lokal',
  hint: 'workspace cloud memakai akun yang dipakai login di web app; sign-in dan sign-out dilakukan di halaman web',
};
const EXPORT_FILE: DesktopRoute = {
  what: 'ekspor ke folder lokal',
  hint: 'pakai POST /viewer/docs/:slug/export-download (unduhan browser)',
};
const APP_PREVIEW: DesktopRoute = {
  what: 'aplikasi berjalan di canvas',
  hint: 'alamat lokal hanya terjangkau dari komputer pengguna; buka file ini di aplikasi desktop Lakar',
};

/**
 * Route khusus desktop (AD-C3) → 501 `NOT_SUPPORTED` di workspace cloud. Kunci = `METHOD pola-route` fastify
 * (`req.routeOptions.url`); HEAD diperlakukan seperti GET. Route desktop baru cukup ditambah di sini.
 * Route room/share/komentar/Join, `/viewer/auth/status`, dan `/viewer/onboarding` sengaja tidak digerbang (AD-C2).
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

/** Gerbang terpusat workspace cloud: satu hook `onRequest` menjawab route `DESKTOP_ONLY_ROUTES` dengan 501. */
export function registerCloudGate(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    const pattern = req.routeOptions.url;
    if (pattern === undefined) return;
    const route = DESKTOP_ONLY_ROUTES.get(`${req.method === 'HEAD' ? 'GET' : req.method} ${pattern}`);
    if (!route) return;
    const err = new LakarError('NOT_SUPPORTED', `${route.what} tidak tersedia di workspace cloud`, { hint: route.hint });
    return reply.code(501).send({ ok: false, error: err.toBody() });
  });
}

/**
 * Host untuk URL yang menyambung ke daemon sendiri (pool render, URL di `/viewer/connections`): bind wildcard
 * (`0.0.0.0`, `::`) → `127.0.0.1` (host-resolver render hanya mengecualikan 127.0.0.1/localhost), IPv6 → `[..]`.
 */
export function connectHost(host: string): string {
  if (host === '0.0.0.0' || host === '::' || host === '0:0:0:0:0:0:0:0') return '127.0.0.1';
  return host.includes(':') ? `[${host}]` : host;
}
