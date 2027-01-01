// lakard cloud sign-in routes (spec-cloud-auth story C): `/viewer/auth/*`, automatically under the `/viewer/*`
// Origin guard (POST/DELETE without an Origin matching the daemon are rejected). OAuth/magic flow:
// `start` answers with a service URL whose `return_to` = this daemon's loopback callback + a single-use
// `?state=` nonce (anti session fixation: POST /viewer/auth/session is only valid through
// the start flow — a direct POST without pending state is rejected, that is the point); the service 302s
// to `return_to#token=<session>` — the fragment never reaches a server, so the callback HTML
// carries a small script that reads `location.hash`+`location.search`, cleans the URL bar
// (replaceState), then POSTs {token,state} to `/viewer/auth/session` (same-origin). The daemon
// validates the nonce + that token against `GET /api/auth/me` (opaque token — never verified
// locally, never logged) and saves session.json (0600). Sign-in/out emits an
// `auth` event on the `/viewer/events` stream.
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { LakarError, errorMessage } from '@lakar/schema';
import { z } from 'zod';
import type { ActivityBus } from './events.js';
import type { OnboardingStore } from './onboarding.js';
import { CLOUD_AUTH_TIMEOUT_MS, SessionStore, cloudBase, cloudProviders, cloudUserOf, proofOf, verifySessionProof, type CloudSession, type CloudUser } from './session.js';

export type AuthRoutesOptions = {
  /** Session store `dataDir/session.json`. */
  store: SessionStore;
  /** Onboarding marker store `dataDir/onboarding.json` (spec-first-run-signin task A). */
  onboarding?: OnboardingStore;
  /** Cloud configuration source (default `process.env`); for tests. */
  env?: NodeJS.ProcessEnv;
  /** Fetch to the service (default global `fetch`); for tests. */
  fetchFn?: typeof fetch;
  /** SSE bus for the `auth` event (sign-in/out) — the viewer reloads the Lakar Cloud block. */
  activity?: ActivityBus;
  /** Daemon loopback port for the `return_to` callback (a function: the port can be 0 in config until listen). */
  port: () => number;
};

const StartBody = z
  .object({
    provider: z.enum(['google', 'github', 'email']),
    email: z.email().optional(),
    return_to: z.string().min(1).optional(),
    method: z.enum(['otp', 'link']).optional(),
  })
  .strict();
const START_HINT = 'send {provider:"google"|"github"} or {provider:"email", email, method?}; method otp|link, default link; return_to optional (default lakard callback)';
const OTP_VERIFY_HINT = 'send {email, code} — the 6-digit code from the sign-in email; state is optional for new clients';
const SessionBody = z.object({ token: z.string().min(1), state: z.string().min(1) }).strict();
const OtpVerifyBody = z.object({ email: z.email(), code: z.string().regex(/^\d{6}$/), state: z.string().min(1).optional() }).strict();
// Skipping the gate may only write `skipped` — upgrading to `completed` belongs to the sign-in flow
// (`/viewer/auth/session`) and `existing-session` in effective().
const OnboardingBody = z.object({ signin: z.literal('skipped') }).strict();

const cloudMissing = () =>
  new LakarError('EXPORT_FAILED', 'LAKAR_CLOUD_URL is not set', {
    hint: 'set LAKAR_CLOUD_URL to the @lakar/api service and try again; cloud sign-in needs that service',
  });

const CALLBACK_PATH = '/viewer/auth/callback';
const callbackUrl = (port: number) => `http://127.0.0.1:${port}${CALLBACK_PATH}`;

/**
 * `return_to` may only be this daemon's callback EXACTLY (loopback host + bound port + path) —
 * not any loopback URL. Any other loopback would let a malicious local process request a `{url}` that
 * 302s the browser to its own port and steals `#token` (open redirect). `localhost` =
 * same as 127.0.0.1. The caller's query/hash are ignored — the URL is always rebuilt canonically.
 */
const isDaemonCallback = (raw: string, port: number): boolean => {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (url.origin === `http://127.0.0.1:${port}` || url.origin === `http://localhost:${port}`) && url.pathname === CALLBACK_PATH;
};

const resolveReturnTo = (raw: string | undefined, port: number): string => {
  if (raw !== undefined && !isDaemonCallback(raw, port)) {
    throw new LakarError('SCHEMA_INVALID', `return_to ${JSON.stringify(raw)} is not allowed`, {
      hint: `leave return_to empty (default lakard callback), or use exactly ${callbackUrl(port)}`,
    });
  }
  return callbackUrl(port);
};

type CloudReply = { status: number; ok: boolean; data: Record<string, unknown> | undefined; message?: string; error?: Record<string, unknown> };

/**
 * JSON call to the auth service `${base}<path>` with a timeout. Network error → retryable
 * EXPORT_FAILED; non-ok responses are returned as is (the route decides: 401 → UNAUTHORIZED,
 * the rest → EXPORT_FAILED with the service message). The token never goes into messages/hints.
 */
async function call(
  { fetchFn = fetch }: Pick<AuthRoutesOptions, 'fetchFn'>,
  base: string,
  path: string,
  init: { method: string; body?: string; authorization?: string },
): Promise<CloudReply> {
  let res: Response;
  try {
    res = await fetchFn(`${base}${path}`, {
      method: init.method,
      headers: { 'content-type': 'application/json', ...(init.authorization ? { authorization: init.authorization } : {}) },
      ...(init.body !== undefined ? { body: init.body } : {}),
      signal: AbortSignal.timeout(CLOUD_AUTH_TIMEOUT_MS),
    });
  } catch (e) {
    const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    throw new LakarError(
      'EXPORT_FAILED',
      timeout ? `auth service ${base} did not respond within ${CLOUD_AUTH_TIMEOUT_MS / 1000} seconds` : `auth service ${base} cannot be reached: ${errorMessage(e)}`,
      { hint: 'check the @lakar/api service and LAKAR_CLOUD_URL, then try again', retryable: true },
    );
  }
  let payload: { ok?: boolean; data?: Record<string, unknown>; error?: Record<string, unknown> };
  try {
    payload = (await res.json()) as typeof payload;
  } catch {
    payload = {};
  }
  return {
    status: res.status,
    ok: res.ok && payload.ok === true,
    data: payload.data,
    ...(payload.error?.message && typeof payload.error.message === 'string' ? { message: payload.error.message } : {}),
    ...(payload.error ? { error: payload.error } : {}),
  };
}

/** Route error for a non-ok service response other than 401. */
const rejected = (what: string, r: CloudReply) =>
  new LakarError('EXPORT_FAILED', `auth service rejected ${what}: ${r.message ?? `HTTP ${r.status}`}`, {
    hint: 'check the @lakar/api service log, then try again',
    retryable: r.status >= 500,
  });

/** Cloud OTP error responses are passed on with their full shape (code/hint/triesLeft stay distinguishable
 *  for the viewer); core fields are normalized so they are always valid even if the service answers oddly. */
const cloudErrorBody = (r: CloudReply): Record<string, unknown> => {
  const raw = r.error ?? {};
  const { code, message, hint, retryable, ...extra } = raw;
  return {
    ...extra,
    code: typeof code === 'string' ? code : 'EXPORT_FAILED',
    message: typeof message === 'string' ? message : `HTTP ${r.status}`,
    hint: typeof hint === 'string' ? hint : 'check the sign-in email and try again',
    retryable: typeof retryable === 'boolean' ? retryable : r.status >= 500,
  };
};

/**
 * OAuth/magic callback HTML (~30 lines): the token arrives in `#token=` (fragment — never reaches a server),
 * the binding nonce in `?state=` (query). The script reads both, immediately `replaceState`s so the
 * token does not stay in the URL bar/history/screenshots, then POSTs {token,state} to
 * `/viewer/auth/session` same-origin and shows the status. Without JS the sign-in cannot be
 * completed by hand (state must not be planted). The token is never written to markup/logs.
 */
const callbackHtml = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lakar sign-in</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 3rem auto; max-width: 26rem; padding: 0 1rem; color: #222; }
  p { line-height: 1.5; }
</style>
<p id="m">Signing in…</p>
<noscript><p>JavaScript is off — sign-in cannot be completed without it. Restart sign-in from Lakar.</p></noscript>
<script>
var m = document.getElementById('m');
var t = new URLSearchParams(location.hash.slice(1)).get('token');
var s = new URLSearchParams(location.search).get('state');
// Clear token+state from the URL bar as soon as possible — must not stay in history/screenshots.
history.replaceState(null, '', location.pathname);
if (!t || !s) {
  m.textContent = 'Sign-in failed: this link is incomplete. Restart sign-in from Lakar.';
} else {
  fetch('/viewer/auth/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: t, state: s }) })
    .then(function (r) {
      m.textContent = r.ok ? 'Signed in — you can close this tab.' : 'Sign-in failed: the session was rejected. Restart sign-in from Lakar.';
    })
    .catch(function () {
      m.textContent = 'Sign-in failed: lakard is unreachable. Try again or restart sign-in from Lakar.';
    });
}
</script>`;

export function registerAuthRoutes(app: FastifyInstance, opts: AuthRoutesOptions): void {
  const { store } = opts;
  const env = () => opts.env ?? process.env;
  const fetchFn = () => opts.fetchFn ?? fetch;

  // Single-use nonce binding the sign-in (anti session fixation): `start` mints it and puts it
  // in `return_to?state=`; the callback script echoes it; `/viewer/auth/session` consumes it (delete —
  // replay/foreign state → 401). TTL 15 minutes — matches the service's magic link lifetime so the nonce does not
  // expire before a link that is still valid; swept lazily on each access — no timer.
  // The provider is stored per nonce so the onboarding marker knows the valid `via`.
  const NONCE_TTL_MS = 15 * 60 * 1000;
  const pending = new Map<string, { exp: number; provider: string; email?: string }>();
  const sweep = () => {
    const now = Date.now();
    for (const [nonce, p] of pending) if (p.exp <= now) pending.delete(nonce);
  };
  const mintNonce = (provider: string, email?: string): string => {
    sweep();
    const nonce = randomBytes(24).toString('base64url');
    pending.set(nonce, { exp: Date.now() + NONCE_TTL_MS, provider, ...(email ? { email: email.toLowerCase() } : {}) });
    return nonce;
  };
  /** Consume a nonce: exists & not expired → its provider (deleted right away — single use); else undefined. */
  const consumeNonce = (nonce: string): string | undefined => {
    sweep();
    const p = pending.get(nonce);
    if (p === undefined) return undefined;
    pending.delete(nonce);
    return p.exp > Date.now() ? p.provider : undefined;
  };
  /** LATEST OTP nonce for this email. Not consumed here: a wrong code guess must be
   *  retryable; the nonce only dies after cloud verification creates a session. */
  const otpNonceFor = (email: string): string | undefined => {
    sweep();
    const lower = email.toLowerCase();
    let found: string | undefined;
    for (const [nonce, p] of pending) {
      if (p.provider === 'email' && p.email === lower && p.exp > Date.now()) found = nonce;
    }
    return found;
  };

  // Short cache of `/api/auth/providers` (~30s, per base): the viewer calls `/viewer/auth/status`
  // on every render of the Lakar Cloud block — without a cache each call hits the service (15s timeout when
  // the service is slow). Only success is cached — a failure is retried on the next call.
  const PROVIDERS_TTL_MS = 30_000;
  let providersCache: { base: string; providers: string[]; at: number } | undefined;
  const cachedProviders = async (base: string): Promise<string[]> => {
    const hit = providersCache;
    if (hit && hit.base === base && Date.now() - hit.at < PROVIDERS_TTL_MS) return hit.providers;
    const providers = await cloudProviders(fetchFn(), base);
    providersCache = { base, providers, at: Date.now() };
    return providers;
  };

  // spec-auth-hardening: a session is trusted for the gate only if its Ed25519 proof
  // verifies locally (signature + exp + identity). A file without a valid proof (legacy /
  // hand-written / expired) → `signedIn:false` + ONE background `/me` revalidation per
  // process — the `revalidated` flag is set only on a definitive result (not on network errors/5xx):
  //   401 → session deleted (revocation detected) + auth event;
  //   200 + valid proof → file upgraded + sign-in event;
  //   200 without proof → the service does not issue one (self-host) → trusted from the response;
  //   network error → stays untrusted, tried again on the next status call.
  // Revalidation also runs for trusted sessions: the proof exp is renewed (sliding ~30 days)
  // and server revocation is detected at most once per process.
  let revalidated = false;
  // Tokens the service declared valid in this process (for a service without proofs — self-host/dev):
  // only filled after a 200 from `/me` in this process, so a fake token in the file cannot get in.
  const trustedTokens = new Set<string>();
  const trusted = (session: CloudSession | undefined): session is CloudSession =>
    session !== undefined && (verifySessionProof(session, env()) || trustedTokens.has(session.token));
  /** In-flight guard: status is called on every cloud block render — without it a down service
   *  piles up 15-second /me requests in the background. */
  let revalidating = false;
  const emitAuth = async (signedIn: boolean, user?: CloudUser): Promise<void> => {
    const session = await store.load().catch(() => undefined);
    const onboarding = opts.onboarding
      ? await opts.onboarding.effective({ cloudOn: cloudBase(env()) !== undefined, session: signedIn ? session : undefined }).catch(() => undefined)
      : undefined;
    opts.activity?.auth({ signedIn, ...(user ? { user } : {}), ...(onboarding === 'completed' ? { onboarding } : {}) });
  };
  const revalidate = (base: string, token: string): void => {
    if (revalidating) return;
    revalidating = true;
    void (async () => {
      let definitive = false;
      try {
        const res = await call(opts, base, '/api/auth/me', { method: 'GET', authorization: `Bearer ${token}` });
        if (res.status === 401) {
          await store.clear();
          trustedTokens.delete(token);
          definitive = true;
          await emitAuth(false);
          return;
        }
        if (!res.ok) return;
        const user = cloudUserOf(res.data?.user);
        if (!user) return;
        const proof = proofOf(res.data?.proof);
        await store.save({ token, user, ...(proof ? { proof } : {}) });
        definitive = true;
        // The proof is verified again after saving — the service signs, and the daemon still
        // does not trust the response blindly. Without a proof (the service does not issue one)
        // the token is recorded as trusted in memory — the service itself declared it valid in this process.
        const ok = proof ? verifySessionProof({ token, user, proof }, env()) : true;
        if (ok) trustedTokens.add(token);
        await emitAuth(ok, user);
      } finally {
        revalidating = false;
        if (definitive) revalidated = true;
      }
    })().catch(() => {});
  };

  // `GET /viewer/auth/status` → honest status: `configured` = cloud URL set; `host` = service host
  // (additive — the viewer shows it in the Lakar Cloud block); `signedIn`+`user` only for a session
  // whose proof verified locally; `providers` best-effort when the service answers.
  app.get('/viewer/auth/status', async (_req, reply) => {
    const base = cloudBase(env());
    const session = await store.load();
    const ok = session !== undefined && (base === undefined || trusted(session));
    if (session && base && !revalidated) revalidate(base, session.token);
    let providers: string[] | undefined;
    if (base) {
      try {
        providers = await cachedProviders(base);
      } catch {
        // Service unreachable: providers unknown — the field is omitted, not faked.
      }
    }
    // `host` is additive for the viewer display; LAKAR_CLOUD_URL without a scheme (not a valid URL) → field omitted.
    let host: string | undefined;
    if (base) {
      try {
        host = new URL(base).host;
      } catch {
        host = undefined;
      }
    }
    // `onboarding` is additive (spec-first-run-signin task A): the effective value from OnboardingStore —
    // the viewer shows the gate only when `signin === 'pending'`; older daemons without the store → field absent.
    const onboarding = opts.onboarding ? { signin: await opts.onboarding.effective({ cloudOn: base !== undefined, session: ok ? session : undefined }) } : undefined;
    return reply.code(200).send({
      ok: true,
      data: {
        signedIn: ok,
        configured: base !== undefined,
        ...(host ? { host } : {}),
        ...(ok && session ? { user: session.user } : {}),
        ...(providers ? { providers } : {}),
        ...(onboarding ? { onboarding } : {}),
      },
    });
  });

  // `POST /viewer/auth/start` → OAuth `{url}` (the viewer opens it in the system browser) or `{sent}`
  // for an email magic link. `return_to` may only be this daemon's own callback (anti
  // open redirect) and always carries a single-use `?state=` nonce. The provider — `email` included —
  // is first validated against `/api/auth/providers` — fail closed if the service does not advertise it
  // (provider env not set there).
  app.post('/viewer/auth/start', async (req, reply) => {
    const r = StartBody.safeParse(req.body ?? {});
    if (!r.success) {
      throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: START_HINT });
    }
    const body = r.data;
    const base = cloudBase(env());
    if (!base) throw cloudMissing();
    if (body.provider === 'email' && !body.email) {
      throw new LakarError('SCHEMA_INVALID', 'email is required for provider "email"', { hint: START_HINT });
    }
    const nonce = mintNonce(body.provider, body.provider === 'email' ? body.email : undefined);
    const returnTo = `${resolveReturnTo(body.return_to, opts.port())}?state=${nonce}`;
    const providers = await cloudProviders(fetchFn(), base);
    if (!providers.includes(body.provider)) {
      throw new LakarError('SCHEMA_INVALID', `provider ${body.provider} is not available on the service`, {
        hint: `providers advertised by the service: ${providers.join(', ') || '(none)'} — check the OAuth env in @lakar/api`,
      });
    }
    if (body.provider === 'email') {
      const method = body.method ?? 'link';
      const res = await call(opts, base, method === 'otp' ? '/api/auth/otp' : '/api/auth/magic', { method: 'POST', body: JSON.stringify({ email: body.email, return_to: returnTo, state: nonce }) });
      // 429 (magic link rate limit) carries the marker `HTTP 429` in the message — code & HTTP status stay
      // EXPORT_FAILED (AD-4, triage T5); the viewer detects it from the text for special copy.
      if (!res.ok) {
        if (res.status === 429) {
          throw new LakarError('EXPORT_FAILED', `auth service is rate limiting magic links (HTTP 429): ${res.message ?? 'too many requests'}`, {
            hint: 'wait a few minutes and try again — magic links are limited per email+IP',
            retryable: true,
          });
        }
        throw rejected('magic link', res);
      }
      return reply.code(200).send({ ok: true, data: { sent: true } });
    }
    return reply.code(200).send({ ok: true, data: { url: `${base}/api/auth/oauth/${body.provider}/start?return_to=${encodeURIComponent(returnTo)}` } });
  });

  // `POST /viewer/auth/otp/verify {email,code,state?}` — verify the 6-digit code without a browser
  // round trip. The daemon binds the attempt to the same `state` nonce as the magic link in the email
  // (kept server-side at start; an explicit state is optional for new clients). Cloud errors
  // OTP_INVALID/OTP_LOCKED/OTP_EXPIRED/429 are passed on with their full shape so the viewer can
  // show the right state. Only success consumes the nonce.
  app.post('/viewer/auth/otp/verify', async (req, reply) => {
    const r = OtpVerifyBody.safeParse(req.body ?? {});
    if (!r.success) {
      throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: OTP_VERIFY_HINT });
    }
    const base = cloudBase(env());
    if (!base) throw cloudMissing();
    const nonce = r.data.state ?? otpNonceFor(r.data.email);
    const attempt = nonce === undefined ? undefined : pending.get(nonce);
    if (nonce === undefined || attempt === undefined || attempt.provider !== 'email' || attempt.email !== r.data.email.toLowerCase()) {
      return reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: 'sign-in state is unknown or already used', hint: 'sign in again from the Lakar app — code verification is only valid for an attempt started at /viewer/auth/start', retryable: false } });
    }
    const res = await call(opts, base, '/api/auth/otp/verify', { method: 'POST', body: JSON.stringify({ email: r.data.email, code: r.data.code, state: nonce }) });
    if (!res.ok) return reply.code(res.status).send({ ok: false, error: cloudErrorBody(res) });
    const token = typeof res.data?.token === 'string' ? res.data.token : undefined;
    if (!token) {
      throw new LakarError('EXPORT_FAILED', 'auth service answered the OTP without a session token', { hint: 'check the @lakar/api service version, then try again', retryable: true });
    }
    // The token is still validated against /me like the magic callback: profile+proof are the source of session.json.
    const me = await call(opts, base, '/api/auth/me', { method: 'GET', authorization: `Bearer ${token}` });
    if (me.status === 401) {
      return reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: 'session is invalid or expired', hint: 'sign in again from the Lakar app', retryable: false } });
    }
    if (!me.ok) throw rejected('session validation', me);
    const user = cloudUserOf(me.data?.user);
    if (!user) {
      throw new LakarError('EXPORT_FAILED', 'auth service answered /api/auth/me without a user profile', { hint: 'check the @lakar/api service version, then try again', retryable: true });
    }
    consumeNonce(nonce);
    const proof = proofOf(me.data?.proof);
    await store.save({ token, user, ...(proof ? { proof } : {}) });
    trustedTokens.add(token);
    revalidated = true;
    if (opts.onboarding) await opts.onboarding.save('completed', 'email').catch(() => {});
    opts.activity?.auth({ signedIn: true, user, onboarding: 'completed' });
    return reply.code(200).send({ ok: true, data: { signedIn: true, user } });
  });

  // `GET /viewer/auth/callback` — the service redirect target (`return_to#token=`). Read-only GET:
  // the Origin guard does not apply, and the CSP is strict (small inline script → 'unsafe-inline' script-src).
  app.get('/viewer/auth/callback', async (_req, reply) => {
    return reply
      .type('text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      .header('content-security-policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'")
      .send(callbackHtml);
  });

  // `POST /viewer/auth/session {token,state}` (internal — from the callback script): `state` must be
  // a pending nonce from `start` (single use — replay/foreign state → 401). Fail closed: a direct
  // POST that skipped `start` can never be accepted; that is the point — another local process
  // cannot plant its account session (session fixation). Once the nonce matches, the token
  // is validated against `GET /api/auth/me` → save session.json 0600 → `auth` event. Invalid token →
  // 401 UNAUTHORIZED (the token is never logged in error messages).
  app.post('/viewer/auth/session', async (req, reply) => {
    const r = SessionBody.safeParse(req.body ?? {});
    if (!r.success) {
      throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: 'send {token,state} — the pair from the sign-in callback; a direct POST without start is not accepted' });
    }
    const via = consumeNonce(r.data.state);
    if (via === undefined) {
      return reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: 'sign-in state is unknown or already used', hint: 'sign in again from the Lakar app — /viewer/auth/session is only valid through the callback from /viewer/auth/start', retryable: false } });
    }
    const base = cloudBase(env());
    if (!base) throw cloudMissing();
    const res = await call(opts, base, '/api/auth/me', { method: 'GET', authorization: `Bearer ${r.data.token}` });
    if (res.status === 401) {
      return reply.code(401).send({ ok: false, error: { code: 'UNAUTHORIZED', message: 'session is invalid or expired', hint: 'sign in again from the Lakar app', retryable: false } });
    }
    if (!res.ok) throw rejected('session validation', res);
    const user = cloudUserOf(res.data?.user);
    if (!user) {
      throw new LakarError('EXPORT_FAILED', 'auth service answered /api/auth/me without a user profile', { hint: 'check the @lakar/api service version, then try again', retryable: true });
    }
    const proof = proofOf(res.data?.proof);
    await store.save({ token: r.data.token, user, ...(proof ? { proof } : {}) });
    trustedTokens.add(r.data.token);
    revalidated = true;
    // A successful sign-in closes onboarding for good (task A): `via` from the nonce provider.
    // Best-effort — a write failure does not fail a sign-in that is already valid.
    if (opts.onboarding) await opts.onboarding.save('completed', via === 'google' || via === 'github' || via === 'email' ? via : 'skip').catch(() => {});
    opts.activity?.auth({ signedIn: true, user, onboarding: 'completed' });
    return reply.code(200).send({ ok: true, data: { signedIn: true, user } });
  });

  // `POST /viewer/onboarding {signin:'skipped'}` — RETIRED (spec-auth-hardening): the
  // "continue without an account" path let the gate be turned off without an account. The route stays for
  // old compatibility (AD-4) but is a no-op: writes no marker, emits no event; the reply
  // is still 200 with the current effective value.
  if (opts.onboarding) {
    const store2 = opts.onboarding;
    app.post('/viewer/onboarding', async (req, reply) => {
      const r = OnboardingBody.safeParse(req.body ?? {});
      if (!r.success) {
        throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: 'send {signin:"skipped"} — retired route, the value is ignored' });
      }
      const session = await store.load();
      const signin = await store2.effective({ cloudOn: cloudBase(env()) !== undefined, session: trusted(session) ? session : undefined });
      return reply.code(200).send({ ok: true, data: { signin } });
    });
  }

  // `POST /viewer/auth/logout` → revoke the session on the service (best-effort) + delete session.json +
  // `auth` event. Idempotent: 200 even without a session.
  app.post('/viewer/auth/logout', async (_req, reply) => {
    const session = await store.load();
    const base = cloudBase(env());
    if (session && base) {
      // Best-effort: a down service/already revoked session must not fail the local logout.
      try {
        await fetchFn()(`${base}/api/auth/session`, { method: 'DELETE', headers: { authorization: `Bearer ${session.token}` }, signal: AbortSignal.timeout(CLOUD_AUTH_TIMEOUT_MS) });
      } catch {
        // ignored — the local session is deleted anyway
      }
    }
    if (session) trustedTokens.delete(session.token);
    await store.clear();
    opts.activity?.auth({ signedIn: false });
    return reply.code(200).send({ ok: true, data: { signedIn: false } });
  });
}
