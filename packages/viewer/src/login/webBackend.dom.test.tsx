// Web login backend (AD-C10): same-origin POST JSON with rid/csrf, envelope mapping → ApiError/OfflineError,
// successful OAuth & OTP via `navigate` (same tab), the OTP redirect must be a same-origin path.
import { describe, expect, it, vi } from 'vitest';
import { ApiError, OfflineError } from '../apiError';
import { createWebSignInBackend, isSameOriginPath } from './webBackend';

const res = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function setup(reply: () => Response | Promise<Response>, oauthStart?: { google?: string; github?: string }) {
  const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => reply());
  const navigate = vi.fn();
  const backend = createWebSignInBackend({ rid: 'r1', csrf: 'c1', fetch, navigate, ...(oauthStart ? { oauthStart } : {}) });
  return { backend, fetch, navigate };
}

describe('createWebSignInBackend', () => {
  it('sendEmail → POST /oauth/login/email JSON {rid,csrf,email,method} same-origin', async () => {
    const { backend, fetch } = setup(() => res({ ok: true, data: { sent: true } }));
    await backend.sendEmail('ana@studio.id', 'link');
    expect(fetch).toHaveBeenCalledTimes(1);
    const [path, init] = fetch.mock.calls[0]!;
    expect(path).toBe('/oauth/login/email');
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' } });
    expect(JSON.parse(init!.body as string)).toEqual({ rid: 'r1', csrf: 'c1', email: 'ana@studio.id', method: 'link' });
  });

  it('a failed envelope → ApiError(code,message,hint,status,extra)', async () => {
    const { backend } = setup(() => res({ ok: false, error: { code: 'OTP_INVALID', message: 'wrong', hint: 'h', triesLeft: 3 } }, 401));
    const e = await backend.verifyOtp('a@b.co', '000000').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ code: 'OTP_INVALID', message: 'wrong', hint: 'h', status: 401, extra: { triesLeft: 3 } });
  });

  it('an envelope without message/hint → message = code, empty hint', async () => {
    const { backend } = setup(() => res({ ok: false, error: { code: 'RATE_LIMITED' } }, 429));
    await expect(backend.sendEmail('a@b.co', 'otp')).rejects.toMatchObject({ code: 'RATE_LIMITED', message: 'RATE_LIMITED', hint: '', status: 429 });
  });

  it('non-JSON response → ApiError HTTP_ERROR "HTTP <status>"', async () => {
    const { backend } = setup(() => new Response('<html>bad gateway</html>', { status: 502 }));
    await expect(backend.sendEmail('a@b.co', 'otp')).rejects.toMatchObject({ code: 'HTTP_ERROR', message: 'HTTP 502', status: 502 });
  });

  it('fetch reject → OfflineError', async () => {
    const { backend } = setup(() => Promise.reject(new TypeError('Failed to fetch')));
    await expect(backend.sendEmail('a@b.co', 'otp')).rejects.toBeInstanceOf(OfflineError);
  });

  it('startOAuth → navigate(oauthStart[p]) without window.open; no URL → no-url', async () => {
    const open = vi.spyOn(window, 'open');
    const { backend, navigate, fetch } = setup(() => res({ ok: true, data: null }), { google: 'https://api.lakar.dev/api/auth/google?rid=r1' });
    expect(await backend.startOAuth('google')).toEqual({ kind: 'navigating' });
    expect(navigate).toHaveBeenCalledWith('https://api.lakar.dev/api/auth/google?rid=r1');
    expect(await backend.startOAuth('github')).toEqual({ kind: 'no-url' });
    expect(open).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('verifyOtp → POST /oauth/login/otp then navigate(redirect)', async () => {
    const { backend, fetch, navigate } = setup(() => res({ ok: true, data: { redirect: '/oauth/resume?rid=r1' } }));
    expect(await backend.verifyOtp('ana@studio.id', '482913')).toEqual({ navigating: true });
    expect(fetch.mock.calls[0]![0]).toBe('/oauth/login/otp');
    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).toEqual({ rid: 'r1', csrf: 'c1', email: 'ana@studio.id', code: '482913' });
    expect(navigate).toHaveBeenCalledWith('/oauth/resume?rid=r1');
  });

  it('a redirect that is not a same-origin path → error, no navigation', async () => {
    for (const redirect of ['https://evil.dev/', '//evil.dev/x', '/\t/evil.dev', '/\n/evil.dev', 'javascript:alert(1)', undefined]) {
      const { backend, navigate } = setup(() => res({ ok: true, data: { redirect } }));
      await expect(backend.verifyOtp('a@b.co', '111111')).rejects.toBeInstanceOf(ApiError);
      expect(navigate).not.toHaveBeenCalled();
    }
    expect(isSameOriginPath('/oauth/resume')).toBe(true);
  });
});
