// `/viewer/auth/*` + SessionStore tests (spec-cloud-auth story C): fetch to a fake service
// (vi.stubGlobal) + cloud env (vi.stubEnv). Sessions are saved to dataDir/session.json (0600);
// corrupt → logged-out + cleaned up. The `auth` SSE event is captured via ActivityBus.subscribeAll.
// Sign-in is nonce-bound: `start` puts `?state=` in return_to; `/viewer/auth/session` must
// consume it (direct POST/replay → 401) — against session fixation and open redirect.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign as edSign } from 'node:crypto';
import { buildServer, loadConfig, type BusEvent, type Daemon } from './index.js';
import { proofPayload, type SessionProof } from './session.js';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const fakeRender = {
  screenshot: async () => new Uint8Array(PNG_1x1),
  measure: async () => ({ width: 1, height: 1, nodes: [], texts: [] }),
} as never;

const USER = { id: 'u-1', email: 'adi@example.com', name: 'Adi', avatarUrl: 'https://cdn.example/a.png' };
const SESSION = { token: 'sess-token-1', user: USER };

// Test Ed25519 keypair (spec-auth-hardening): proofs are signed with this private key; the daemon
// verifies them via the `LAKAR_PROOF_PUBLIC_KEY` env override — the production key is not used in tests.
const TEST_KEYS = generateKeyPairSync('ed25519');
const TEST_PUB = TEST_KEYS.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const signProof = (user: { id: string; email: string }, expDeltaSec = 3600): SessionProof => {
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + expDeltaSec;
  const sig = edSign(null, Buffer.from(proofPayload(user.id, user.email, iat, exp)), TEST_KEYS.privateKey).toString('base64url');
  return { v: 1, iat, exp, sig };
};
const SESSION_PROOFED = { ...SESSION, proof: signProof(USER) };
const stubProofKey = () => vi.stubEnv('LAKAR_PROOF_PUBLIC_KEY', TEST_PUB);

const okJson = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'content-type': 'application/json' } });
const failJson = (status: number, message: string) => new Response(JSON.stringify({ ok: false, error: { message } }), { status, headers: { 'content-type': 'application/json' } });

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-auth-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Ctx = { daemon: Daemon; dataDir: string; post: (url: string, payload?: unknown) => Promise<any>; get: (url: string) => Promise<any>; events: BusEvent[] };

async function setup(): Promise<Ctx> {
  const dataDir = await mkdtemp(join(root, 'data-'));
  const daemon = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render: fakeRender });
  const events: BusEvent[] = [];
  daemon.activity.subscribeAll((e) => events.push(e));
  const post = (url: string, payload?: unknown) => daemon.app.inject({ method: 'POST', url, ...(payload !== undefined ? { payload: payload as object } : {}) });
  const get = (url: string) => daemon.app.inject({ method: 'GET', url });
  return { daemon, dataDir, post, get, events };
}

const sessionPath = (t: Ctx) => join(t.dataDir, 'session.json');

describe('GET /viewer/auth/status', () => {
  it('without LAKAR_CLOUD_URL → {signedIn:false, configured:false}', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', '');
    const r = await t.get('/viewer/auth/status');
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ signedIn: false, configured: false, onboarding: { signin: 'disabled' } });
  });

  it('saved session + valid proof → {signedIn:true, user} + providers from the service', async () => {
    const t = await setup();
    await t.daemon.cloudSession.save(SESSION_PROOFED);
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    stubProofKey();
    vi.stubGlobal('fetch', async (url: string) => {
      // Background /me revalidation runs once per process (the proof is refreshed) — besides that, providers.
      if (url === 'https://api.example/api/auth/me') return okJson({ user: USER, proof: signProof(USER) });
      expect(url).toBe('https://api.example/api/auth/providers');
      return okJson({ providers: ['google', 'email'] });
    });
    const r = await t.get('/viewer/auth/status');
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ signedIn: true, configured: true, host: 'api.example', user: USER, providers: ['google', 'email'], onboarding: { signin: 'completed' } });
  });

  it('providers cached ~30s — two status calls in a row make only one service fetch', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    let n = 0;
    vi.stubGlobal('fetch', async () => {
      n++;
      return okJson({ providers: ['google'] });
    });
    const r1 = await t.get('/viewer/auth/status');
    const r2 = await t.get('/viewer/auth/status');
    expect(r1.json().data.providers).toEqual(['google']);
    expect(r2.json().data.providers).toEqual(['google']);
    expect(n).toBe(1);
  });

  it('service down → status stays honest (providers omitted, not an error)', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    vi.stubGlobal('fetch', async () => {
      throw new Error('ECONNREFUSED');
    });
    const r = await t.get('/viewer/auth/status');
    expect(r.json().data).toEqual({ signedIn: false, configured: true, host: 'api.example', onboarding: { signin: 'pending' } });
  });

  it('session.json corrupt → signedIn:false and the file is cleaned up', async () => {
    const t = await setup();
    await writeFile(sessionPath(t), '{this is not json', 'utf8');
    vi.stubEnv('LAKAR_CLOUD_URL', '');
    const r = await t.get('/viewer/auth/status');
    expect(r.json().data).toEqual({ signedIn: false, configured: false, onboarding: { signin: 'disabled' } });
    expect(existsSync(sessionPath(t))).toBe(false);
    // Valid shape but a missing required field is corrupt too.
    await writeFile(sessionPath(t), JSON.stringify({ token: 42, user: { id: 'u' } }), 'utf8');
    const r2 = await t.get('/viewer/auth/status');
    expect(r2.json().data.signedIn).toBe(false);
    expect(existsSync(sessionPath(t))).toBe(false);
  });

  it('additive field `onboarding`: cloud off → disabled; fresh → pending; marker/session → marker contents', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'off');
    const off = await t.get('/viewer/auth/status');
    expect(off.json().data.onboarding).toEqual({ signin: 'disabled' });
    // Cloud on without marker/session → pending (the gate may show).
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    vi.stubGlobal('fetch', async () => {
      throw new Error('ECONNREFUSED');
    });
    const fresh = await t.get('/viewer/auth/status');
    expect(fresh.json().data.onboarding).toEqual({ signin: 'pending' });
    // Old session with proof but no marker → completed + marker written as existing-session.
    stubProofKey();
    await t.daemon.cloudSession.save(SESSION_PROOFED);
    const signedIn = await t.get('/viewer/auth/status');
    expect(signedIn.json().data.onboarding).toEqual({ signin: 'completed' });
    expect((await t.daemon.onboarding.load())!.via).toBe('existing-session');
  });
});

describe('session proof (spec-auth-hardening)', () => {
  it('hand-written session without proof → signedIn:false + pending; /me 401 → file deleted + auth event', async () => {
    const t = await setup();
    await writeFile(sessionPath(t), `${JSON.stringify({ token: 'fake', user: USER })}\n`, 'utf8');
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    stubProofKey();
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === 'https://api.example/api/auth/me') return failJson(401, 'unauthorized');
      return okJson({ providers: [] });
    });
    const r = await t.get('/viewer/auth/status');
    expect(r.json().data.signedIn).toBe(false);
    expect(r.json().data.user).toBeUndefined();
    expect(r.json().data.onboarding).toEqual({ signin: 'pending' });
    // Background revalidation: a definitive 401 → session deleted + event.
    await vi.waitFor(() => expect(existsSync(sessionPath(t))).toBe(false));
    expect(t.events.filter((e) => e.type === 'auth')).toEqual([expect.objectContaining({ type: 'auth', auth: expect.objectContaining({ signedIn: false }) })]);
  });

  it('legacy session without proof + service issues a proof → upgrade: proof saved, next status signedIn:true', async () => {
    const t = await setup();
    await t.daemon.cloudSession.save(SESSION); // old shape — no proof
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    stubProofKey();
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === 'https://api.example/api/auth/me') return okJson({ user: USER, proof: signProof(USER) });
      return okJson({ providers: [] });
    });
    // The first answer is not trusted yet — the upgrade happens in the background.
    const r = await t.get('/viewer/auth/status');
    expect(r.json().data.signedIn).toBe(false);
    await vi.waitFor(async () => expect((await t.daemon.cloudSession.load())?.proof).toBeDefined());
    const r2 = await t.get('/viewer/auth/status');
    expect(r2.json().data.signedIn).toBe(true);
    expect(r2.json().data.user).toEqual(USER);
  });

  it('expired proof OR tampered identity → signedIn:false (fail-closed, including offline)', async () => {
    const t = await setup();
    await t.daemon.cloudSession.save({ ...SESSION, proof: signProof(USER, -60) });
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    stubProofKey();
    vi.stubGlobal('fetch', async () => {
      throw new Error('ECONNREFUSED');
    });
    const r = await t.get('/viewer/auth/status');
    expect(r.json().data.signedIn).toBe(false);
    // Swapped email → different payload → even a valid proof signature no longer matches.
    await t.daemon.cloudSession.save({ token: 'x', user: { ...USER, email: 'evil@example.com' }, proof: signProof(USER) });
    const r2 = await t.get('/viewer/auth/status');
    expect(r2.json().data.signedIn).toBe(false);
  });

  it('service without a key (issues no proof) → session validated by /me and then trusted (self-host)', async () => {
    const t = await setup();
    await t.daemon.cloudSession.save(SESSION);
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    stubProofKey();
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === 'https://api.example/api/auth/me') return okJson({ user: USER });
      return okJson({ providers: [] });
    });
    expect((await t.get('/viewer/auth/status')).json().data.signedIn).toBe(false);
    await vi.waitFor(async () => expect((await t.get('/viewer/auth/status')).json().data.signedIn).toBe(true));
  });
});

describe('POST /viewer/auth/start', () => {
  it('google provider advertised → {url} oauth/start with a loopback return_to callback + state nonce', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      return okJson({ providers: ['google', 'github', 'email'] });
    });
    const r = await t.post('/viewer/auth/start', { provider: 'google' });
    expect(r.statusCode, r.body).toBe(200);
    expect(calls).toEqual(['https://api.example/api/auth/providers']);
    const url = new URL(r.json().data.url);
    expect(`${url.origin}${url.pathname}`).toBe('https://api.example/api/auth/oauth/google/start');
    const returnTo = new URL(url.searchParams.get('return_to')!);
    expect(`${returnTo.origin}${returnTo.pathname}`).toBe('http://127.0.0.1:0/viewer/auth/callback');
    expect(returnTo.searchParams.get('state')).toBeTruthy();
  });

  it('daemon listening on a random port → return_to uses the real bound port (not 0)', async () => {
    const dataDir = await mkdtemp(join(root, 'data-'));
    const daemon = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render: fakeRender });
    await daemon.app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const addr = daemon.app.server.address();
      const bound = addr && typeof addr === 'object' ? addr.port : 0;
      expect(bound).toBeGreaterThan(0);
      vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
      vi.stubGlobal('fetch', async () => okJson({ providers: ['google'] }));
      const r = await daemon.app.inject({ method: 'POST', url: '/viewer/auth/start', payload: { provider: 'google' } });
      expect(r.statusCode, r.body).toBe(200);
      const returnTo = new URL(new URL(r.json().data.url).searchParams.get('return_to')!);
      expect(`${returnTo.origin}${returnTo.pathname}`).toBe(`http://127.0.0.1:${bound}/viewer/auth/callback`);
      expect(returnTo.searchParams.get('state')).toBeTruthy();
      // An explicit return_to with the real bound port is accepted too.
      const ok = await daemon.app.inject({
        method: 'POST',
        url: '/viewer/auth/start',
        payload: { provider: 'google', return_to: `http://127.0.0.1:${bound}/viewer/auth/callback` },
      });
      expect(ok.statusCode, ok.body).toBe(200);
      // Another port — even on loopback — is rejected (open redirect to another local process).
      const other = await daemon.app.inject({
        method: 'POST',
        url: '/viewer/auth/start',
        payload: { provider: 'google', return_to: `http://127.0.0.1:${bound + 1}/viewer/auth/callback` },
      });
      expect(other.statusCode).toBe(400);
    } finally {
      await daemon.app.close();
    }
  });

  it('provider tak diiklankan → 400; cloud tak diset → EXPORT_FAILED; return_to non-loopback → 400', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    vi.stubGlobal('fetch', async () => okJson({ providers: ['email'] }));
    const r = await t.post('/viewer/auth/start', { provider: 'github' });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe('SCHEMA_INVALID');
    expect(r.json().error.hint).toContain('email');
    // Cloud not set → EXPORT_FAILED (no fetch).
    vi.stubEnv('LAKAR_CLOUD_URL', '');
    const off = await t.post('/viewer/auth/start', { provider: 'google' });
    expect(off.statusCode).toBe(500);
    expect(off.json().error.code).toBe('EXPORT_FAILED');
    // return_to must be exactly the daemon callback.
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    const evil = await t.post('/viewer/auth/start', { provider: 'google', return_to: 'https://evil.example/cb' });
    expect(evil.statusCode).toBe(400);
  });

  it('return_to: daemon callback port+path (127.0.0.1/localhost) → 200; port/path/other scheme → 400', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    vi.stubGlobal('fetch', async () => okJson({ providers: ['google'] }));
    // Bound port = config.port = 0 in inject tests — the exact daemon callback is accepted on both hostnames.
    for (const rt of ['http://127.0.0.1:0/viewer/auth/callback', 'http://localhost:0/viewer/auth/callback']) {
      const r = await t.post('/viewer/auth/start', { provider: 'google', return_to: rt });
      expect(r.statusCode, `${rt}: ${r.body}`).toBe(200);
    }
    for (const rt of [
      'http://127.0.0.1:9999/viewer/auth/callback', // other port — another local process
      'http://localhost:9999/viewer/auth/callback',
      'http://127.0.0.1:0/viewer/auth/other', // other path
      'http://127.0.0.1:0/', // root
      'https://127.0.0.1:0/viewer/auth/callback', // other scheme
      'http://evil.example/viewer/auth/callback', // other host
    ]) {
      const r = await t.post('/viewer/auth/start', { provider: 'google', return_to: rt });
      expect(r.statusCode, `${rt}: ${r.body}`).toBe(400);
      expect(r.json().error.code).toBe('SCHEMA_INVALID');
    }
  });

  it('provider email (advertised) → proxy POST /api/auth/magic {email, return_to+state} → {sent:true}; no email → 400; not advertised → 400', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/api/auth/providers')) return okJson({ providers: ['email', 'google'] });
      return okJson({ sent: true });
    });
    const r = await t.post('/viewer/auth/start', { provider: 'email', email: 'adi@example.com' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ sent: true });
    expect(calls.map((c) => c.url)).toEqual(['https://api.example/api/auth/providers', 'https://api.example/api/auth/magic']);
    const magic = calls.find((c) => c.url.endsWith('/api/auth/magic'))!;
    expect(magic.init!.method).toBe('POST');
    const sentBody = JSON.parse(magic.init!.body as string);
    expect(sentBody.email).toBe('adi@example.com');
    const returnTo = new URL(sentBody.return_to);
    expect(`${returnTo.origin}${returnTo.pathname}`).toBe('http://127.0.0.1:0/viewer/auth/callback');
    expect(returnTo.searchParams.get('state')).toBeTruthy();
    const missing = await t.post('/viewer/auth/start', { provider: 'email' });
    expect(missing.statusCode).toBe(400);
    // Email not advertised by the service → 400 (same as google/github).
    vi.stubGlobal('fetch', async () => okJson({ providers: ['google'] }));
    const notAdvertised = await t.post('/viewer/auth/start', { provider: 'email', email: 'adi@example.com' });
    expect(notAdvertised.statusCode).toBe(400);
    expect(notAdvertised.json().error.code).toBe('SCHEMA_INVALID');
  });

  it('magic link 429 → EXPORT_FAILED retryable with the "HTTP 429" marker in the message (viewer detection, triage T5)', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    vi.stubGlobal('fetch', async (url: string) =>
      url.endsWith('/api/auth/providers') ? okJson({ providers: ['email'] }) : failJson(429, 'too many requests'),
    );
    const r = await t.post('/viewer/auth/start', { provider: 'email', email: 'adi@example.com' });
    expect(r.statusCode).toBe(500);
    expect(r.json().error.code).toBe('EXPORT_FAILED');
    expect(r.json().error.retryable).toBe(true);
    expect(r.json().error.message).toContain('HTTP 429');
    expect(r.json().error.hint).toContain('minutes');
  });
});


describe('POST /viewer/auth/otp/verify', () => {
  const failBody = (status: number, error: Record<string, unknown>) =>
    new Response(JSON.stringify({ ok: false, error }), { status, headers: { 'content-type': 'application/json' } });

  /** Starts a fake OTP; returns the cloud calls so state/nonce can be checked. */
  const startOtp = async (t: Ctx, calls: { url: string; init?: RequestInit }[]) => {
    const r = await t.post('/viewer/auth/start', { provider: 'email', email: 'adi@example.com', method: 'otp' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ sent: true });
    const send = calls.find((c) => c.url.endsWith('/api/auth/otp'))!;
    const body = JSON.parse(send.init!.body as string);
    expect(body.email).toBe('adi@example.com');
    const returnTo = new URL(body.return_to);
    expect(body.state).toBe(returnTo.searchParams.get('state'));
    return body.state as string;
  };

  it('method otp uses /api/auth/otp; verify {email,code} forwards the same state and saves the session without a browser round-trip', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/api/auth/providers')) return okJson({ providers: ['email'] });
      if (url.endsWith('/api/auth/otp/verify')) return okJson({ token: 'sess-token-otp', expiresAt: new Date(Date.now() + 60_000).toISOString() });
      if (url.endsWith('/api/auth/me')) return okJson({ user: USER });
      return okJson({ sent: true });
    });
    const state = await startOtp(t, calls);
    const r = await t.post('/viewer/auth/otp/verify', { email: 'adi@example.com', code: '482913' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ signedIn: true, user: USER });
    const verify = calls.find((c) => c.url.endsWith('/api/auth/otp/verify'))!;
    expect(JSON.parse(verify.init!.body as string)).toEqual({ email: 'adi@example.com', code: '482913', state });
    const me = calls.find((c) => c.url.endsWith('/api/auth/me'))!;
    expect((me.init!.headers as Record<string, string>).authorization).toBe('Bearer sess-token-otp');
    expect(await t.daemon.cloudSession.load()).toEqual({ token: 'sess-token-otp', user: USER });
    expect(await t.daemon.onboarding.load()).toMatchObject({ signin: 'completed', via: 'email' });
    expect(t.events.filter((e) => e.type === 'auth')).toEqual([expect.objectContaining({ type: 'auth', auth: { signedIn: true, user: USER, onboarding: 'completed' } })]);
  });

  it('OTP_INVALID from the cloud is passed through intact (code+triesLeft+status 401) and does NOT burn the nonce — the next attempt can still succeed', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    let failures = 1;
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/api/auth/providers')) return okJson({ providers: ['email'] });
      if (url.endsWith('/api/auth/otp/verify') && failures-- > 0) {
        return failBody(401, { code: 'OTP_INVALID', message: 'wrong code', hint: 'try again', retryable: false, triesLeft: 4 });
      }
      if (url.endsWith('/api/auth/otp/verify')) return okJson({ token: 'sess-token-otp' });
      if (url.endsWith('/api/auth/me')) return okJson({ user: USER });
      return okJson({ sent: true });
    });
    const calls: { url: string; init?: RequestInit }[] = [];
    // Rebuilding calls by hand via the wrapper above is not needed — start is enough.
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/api/auth/providers')) return okJson({ providers: ['email'] });
      if (url.endsWith('/api/auth/otp/verify') && failures-- > 0) {
        return failBody(401, { code: 'OTP_INVALID', message: 'wrong code', hint: 'try again', retryable: false, triesLeft: 4 });
      }
      if (url.endsWith('/api/auth/otp/verify')) return okJson({ token: 'sess-token-otp' });
      if (url.endsWith('/api/auth/me')) return okJson({ user: USER });
      return okJson({ sent: true });
    });
    await startOtp(t, calls);
    const bad = await t.post('/viewer/auth/otp/verify', { email: 'adi@example.com', code: '000000' });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().error).toMatchObject({ code: 'OTP_INVALID', message: 'wrong code', hint: 'try again', retryable: false, triesLeft: 4 });
    const good = await t.post('/viewer/auth/otp/verify', { email: 'adi@example.com', code: '482913' });
    expect(good.statusCode, good.body).toBe(200);
  });

  it('OTP_LOCKED/OTP_EXPIRED/rate-limit cloud stay distinguishable; no start for the email → local 401', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/api/auth/providers')) return okJson({ providers: ['email'] });
      if (url.endsWith('/api/auth/otp/verify')) return failBody(401, { code: 'OTP_LOCKED', message: 'locked', hint: 'resend', retryable: false, triesLeft: 0 });
      return okJson({ sent: true });
    });
    const missing = await t.post('/viewer/auth/otp/verify', { email: 'not@started.test', code: '123456' });
    expect(missing.statusCode).toBe(401);
    expect(missing.json().error.code).toBe('UNAUTHORIZED');

    const r = await t.post('/viewer/auth/start', { provider: 'email', email: 'adi@example.com', method: 'otp' });
    expect(r.statusCode).toBe(200);
    const locked = await t.post('/viewer/auth/otp/verify', { email: 'adi@example.com', code: '123456' });
    expect(locked.statusCode).toBe(401);
    expect(locked.json().error).toMatchObject({ code: 'OTP_LOCKED', triesLeft: 0 });
  });

  it('default method link still uses /api/auth/magic (backward compatible)', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      return url.endsWith('/api/auth/providers') ? okJson({ providers: ['email'] }) : okJson({ sent: true });
    });
    const r = await t.post('/viewer/auth/start', { provider: 'email', email: 'adi@example.com' });
    expect(r.statusCode).toBe(200);
    expect(calls.some((u) => u.endsWith('/api/auth/magic'))).toBe(true);
    expect(calls.some((u) => u.endsWith('/api/auth/otp'))).toBe(false);
  });
});

describe('GET /viewer/auth/callback', () => {
  it('small HTML: JS reads #token + ?state, replaceState cleans the URL, then POSTs /viewer/auth/session; no token in the markup', async () => {
    const t = await setup();
    const r = await t.get('/viewer/auth/callback');
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('text/html');
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.headers['content-security-policy']).toContain("connect-src 'self'");
    const html = r.body as string;
    expect(html).toContain('location.hash');
    expect(html).toContain('location.search');
    expect(html).toContain('replaceState');
    expect(html).toContain('/viewer/auth/session');
    expect(html).toContain('state');
    expect(html).toContain('Signed in');
    expect(html).not.toContain('sess-token');
  });
});

describe('POST /viewer/auth/session', () => {
  /** Runs `start` and takes the `state` nonce from return_to — the only legitimate way to create a session. */
  const mintState = async (t: Ctx): Promise<string> => {
    const r = await t.post('/viewer/auth/start', { provider: 'google' });
    expect(r.statusCode, r.body).toBe(200);
    const returnTo = new URL(new URL(r.json().data.url).searchParams.get('return_to')!);
    const state = returnTo.searchParams.get('state');
    expect(state).toBeTruthy();
    return state!;
  };

  it('alur start→state→session: /me Bearer → session.json 0600 + event auth + {signedIn:true,user}; replay → 401', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return url.endsWith('/api/auth/providers') ? okJson({ providers: ['google'] }) : okJson({ user: USER });
    });
    const state = await mintState(t);
    const r = await t.post('/viewer/auth/session', { token: 'sess-token-1', state });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ signedIn: true, user: USER });
    const me = calls.find((c) => c.url.endsWith('/api/auth/me'))!;
    expect((me.init!.headers as Record<string, string>).authorization).toBe('Bearer sess-token-1');
    // Saved file is 0600 with the full session contents.
    const st = await stat(sessionPath(t));
    expect(st.mode & 0o777).toBe(0o600);
    expect(await t.daemon.cloudSession.load()).toEqual(SESSION);
    // A successful sign-in upgrades the onboarding marker to completed, with `via` from the nonce provider.
    expect(await t.daemon.onboarding.load()).toMatchObject({ signin: 'completed', via: 'google' });
    // The `auth` SSE event is emitted (signedIn + completed onboarding marker).
    expect(t.events.filter((e) => e.type === 'auth')).toEqual([expect.objectContaining({ type: 'auth', auth: { signedIn: true, user: USER, onboarding: 'completed' } })]);
    // Replaying the same state → 401 (single-use nonce).
    const replay = await t.post('/viewer/auth/session', { token: 'sess-token-1', state });
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.code).toBe('UNAUTHORIZED');
  });

  it('foreign/unknown state → 401; no state → 400; cross-site Origin → 403', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    vi.stubGlobal('fetch', async () => okJson({ providers: ['google'] }));
    // Direct POST without going through start: a made-up state → 401 (fail-closed — anti session fixation).
    const bogus = await t.post('/viewer/auth/session', { token: 'sess-token-1', state: 'ngawur' });
    expect(bogus.statusCode).toBe(401);
    expect(bogus.json().error.code).toBe('UNAUTHORIZED');
    expect(existsSync(sessionPath(t))).toBe(false);
    // No state at all → 400 schema.
    const noState = await t.post('/viewer/auth/session', { token: 'sess-token-1' });
    expect(noState.statusCode).toBe(400);
    // Cross-site Origin → 403 (/viewer/* CSRF guard) even with a valid body — an evil browser page cannot
    // plant a session via POST.
    const cross = await t.daemon.app.inject({
      method: 'POST',
      url: '/viewer/auth/session',
      payload: { token: 'sess-token-1', state: 'ngawur' },
      headers: { origin: 'https://evil.example' },
    });
    expect(cross.statusCode).toBe(403);
    expect(existsSync(sessionPath(t))).toBe(false);
  });

  it('token invalid (/me → 401) → 401 UNAUTHORIZED, no file; no cloud → EXPORT_FAILED', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    vi.stubGlobal('fetch', async (url: string) =>
      url.endsWith('/api/auth/providers') ? okJson({ providers: ['google'] }) : failJson(401, 'session is invalid or missing'),
    );
    const state = await mintState(t);
    const r = await t.post('/viewer/auth/session', { token: 'wrong', state });
    expect(r.statusCode).toBe(401);
    expect(r.json().error.code).toBe('UNAUTHORIZED');
    expect(JSON.stringify(r.body)).not.toContain('wrong');
    expect(existsSync(sessionPath(t))).toBe(false);
    // Cloud removed after start: the nonce is consumed, then EXPORT_FAILED.
    const state2 = await mintState(t);
    vi.stubEnv('LAKAR_CLOUD_URL', '');
    const off = await t.post('/viewer/auth/session', { token: 'apa', state: state2 });
    expect(off.statusCode).toBe(500);
    expect(off.json().error.code).toBe('EXPORT_FAILED');
  });
});

describe('POST /viewer/onboarding (pensiun — spec-auth-hardening)', () => {
  it('no-op: writes no marker, emits no event; replies with the current effective value; idempotent', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    const r = await t.post('/viewer/onboarding', { signin: 'skipped' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ signin: 'pending' });
    expect(await t.daemon.onboarding.load()).toBeUndefined();
    expect(t.events.filter((e) => e.type === 'auth')).toEqual([]);
    // Idempotent: the second POST succeeds with the same effective value.
    const again = await t.post('/viewer/onboarding', { signin: 'skipped' });
    expect(again.statusCode).toBe(200);
    expect(again.json().data.signin).toBe('pending');
  });

  it('strict body: other value/extra field → 400; cross-site Origin → 403', async () => {
    const t = await setup();
    const bad = await t.post('/viewer/onboarding', { signin: 'completed' });
    expect(bad.statusCode).toBe(400);
    const extra = await t.post('/viewer/onboarding', { signin: 'skipped', hack: true });
    expect(extra.statusCode).toBe(400);
    const cross = await t.daemon.app.inject({
      method: 'POST',
      url: '/viewer/onboarding',
      payload: { signin: 'skipped' },
      headers: { origin: 'https://evil.example' },
    });
    expect(cross.statusCode).toBe(403);
  });

  it('completed marker is not downgraded: skip after sign-in → reply stays completed', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    await t.daemon.onboarding.save('completed', 'google');
    const r = await t.post('/viewer/onboarding', { signin: 'skipped' });
    expect(r.statusCode).toBe(200);
    expect(r.json().data.signin).toBe('completed');
    expect((await t.daemon.onboarding.load())!.signin).toBe('completed');
  });
});

describe('POST /viewer/auth/logout', () => {
  it('session present → DELETE /api/auth/session best-effort + file deleted + event; no session → 200, idempotent', async () => {
    const t = await setup();
    await t.daemon.cloudSession.save(SESSION);
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(null, { status: 204 });
    });
    const r = await t.post('/viewer/auth/logout', {});
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ signedIn: false });
    expect(calls[0]!.url).toBe('https://api.example/api/auth/session');
    expect(calls[0]!.init!.method).toBe('DELETE');
    expect((calls[0]!.init!.headers as Record<string, string>).authorization).toBe('Bearer sess-token-1');
    expect(existsSync(sessionPath(t))).toBe(false);
    expect(t.events.filter((e) => e.type === 'auth')).toEqual([expect.objectContaining({ type: 'auth', auth: { signedIn: false } })]);
    // Second logout (no session) is still 200; a down service does not make it fail.
    vi.stubGlobal('fetch', async () => {
      throw new Error('ECONNREFUSED');
    });
    const again = await t.post('/viewer/auth/logout', {});
    expect(again.statusCode).toBe(200);
  });
});

describe('kredensial cloud (compat AD-4)', () => {
  it('session takes priority over LAKAR_CLOUD_KEY on share calls', async () => {
    const t = await setup();
    const slug = (await t.post('/viewer/docs', { name: 'My Landing' }).then((r: any) => r.json().data.slug)) as string;
    await t.daemon.cloudSession.save(SESSION);
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    vi.stubEnv('LAKAR_CLOUD_KEY', 'admin-key');
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return okJson({ token: 'tok_1', url: 'https://api.example/s/tok_1' });
    });
    const r = await t.post(`/viewer/docs/${slug}/share`, {});
    expect(r.statusCode, r.body).toBe(200);
    expect((calls[0]!.init!.headers as Record<string, string>).authorization).toBe('Bearer sess-token-1');
    // After logout → falls back to LAKAR_CLOUD_KEY (old behaviour).
    await t.daemon.cloudSession.clear();
    const r2 = await t.post(`/viewer/docs/${slug}/share`, {});
    expect(r2.statusCode).toBe(200);
    expect((calls[1]!.init!.headers as Record<string, string>).authorization).toBe('Bearer admin-key');
  });

  it('session.json corrupt during share → file cleaned up and the call falls back to LAKAR_CLOUD_KEY', async () => {
    const t = await setup();
    const slug = (await t.post('/viewer/docs', { name: 'My Landing' }).then((r: any) => r.json().data.slug)) as string;
    await writeFile(sessionPath(t), '{this is not json', 'utf8');
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    vi.stubEnv('LAKAR_CLOUD_KEY', 'admin-key');
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return okJson({ token: 'tok_1', url: 'https://api.example/s/tok_1' });
    });
    const r = await t.post(`/viewer/docs/${slug}/share`, {});
    expect(r.statusCode, r.body).toBe(200);
    expect(existsSync(sessionPath(t))).toBe(false);
    expect((calls[0]!.init!.headers as Record<string, string>).authorization).toBe('Bearer admin-key');
  });

  it('share 401 with Bearer session → sign-in-again hint + session.json cleaned up; next call → env key', async () => {
    const t = await setup();
    const slug = (await t.post('/viewer/docs', { name: 'My Landing' }).then((r: any) => r.json().data.slug)) as string;
    await t.daemon.cloudSession.save(SESSION);
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    vi.stubEnv('LAKAR_CLOUD_KEY', 'admin-key');
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      // First call (Bearer session) → 401; later ones (env key) → success.
      return calls.length === 1 ? failJson(401, 'invalid token') : okJson({ token: 'tok_2', url: 'https://api.example/s/tok_2' });
    });
    const r = await t.post(`/viewer/docs/${slug}/share`, {});
    expect(r.statusCode).toBe(500);
    expect(r.json().error.code).toBe('EXPORT_FAILED');
    expect(r.json().error.hint).toContain('sign in again');
    expect((calls[0]!.init!.headers as Record<string, string>).authorization).toBe('Bearer sess-token-1');
    // The stale session is cleaned up — the next call goes straight to LAKAR_CLOUD_KEY.
    expect(existsSync(sessionPath(t))).toBe(false);
    // The `auth` {reason:'expired'} event is emitted (viewer: toast + expired chip — not the gate).
    expect(t.events.filter((e) => e.type === 'auth')).toEqual([expect.objectContaining({ type: 'auth', auth: { signedIn: false, reason: 'expired' } })]);
    const r2 = await t.post(`/viewer/docs/${slug}/share`, {});
    expect(r2.statusCode, r2.body).toBe(200);
    expect((calls[1]!.init!.headers as Record<string, string>).authorization).toBe('Bearer admin-key');
  });

  it('share 401 WITHOUT a session (env key rejected) → no `auth` expired event', async () => {
    const t = await setup();
    const slug = (await t.post('/viewer/docs', { name: 'My Landing' }).then((r: any) => r.json().data.slug)) as string;
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    vi.stubEnv('LAKAR_CLOUD_KEY', 'admin-key');
    vi.stubGlobal('fetch', async () => failJson(401, 'key rejected'));
    const r = await t.post(`/viewer/docs/${slug}/share`, {});
    expect(r.statusCode).toBe(500);
    // There never was a session → no stale session to clean up → no expired event.
    expect(t.events.filter((e) => e.type === 'auth' && e.auth.reason === 'expired')).toEqual([]);
  });
});
