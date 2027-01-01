// Web login bundle sign-in backend (AD-C10): same-origin cloud api JSON endpoints, `{ok,data}` /
// `{ok:false,error:{code,message,hint,…extra}}` envelope like lakard. OAuth and successful OTP navigate in the same
// tab (no popup, no waiting screen). Navigation is injected (`navigate`) so tests do not touch
// `location`.
import { ApiError, OfflineError } from '../apiError';
import type { OAuthStartOutcome, SignInBackend } from '../signin/backend';

export type WebSignInBackendOptions = {
  rid: string;
  csrf: string;
  oauthStart?: { google?: string; github?: string };
  fetch?: typeof fetch;
  navigate?: (url: string) => void;
};

/**
 * The OTP redirect may only be a same-origin path (`/oauth/resume?…`), not `//host` or an absolute URL. Tab/CR/LF
 * are rejected: the URL parser drops them, so `/\t/evil.dev` would become `//evil.dev` (another origin).
 */
export function isSameOriginPath(v: unknown): v is string {
  return typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\') && !/[\t\n\r]/.test(v);
}

export function createWebSignInBackend(opts: WebSignInBackendOptions): SignInBackend {
  const doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
  const navigate = opts.navigate ?? ((url: string) => window.location.assign(url));

  async function post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await doFetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ rid: opts.rid, csrf: opts.csrf, ...body }),
      });
    } catch (e) {
      throw new OfflineError(e instanceof Error ? e.message : String(e));
    }
    let parsed: unknown;
    try {
      parsed = await res.json();
    } catch {
      throw new ApiError('HTTP_ERROR', `HTTP ${res.status}`, '', res.status);
    }
    const env = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
    if (env?.ok === true && res.ok) return env.data as T;
    const err = env?.ok === false && typeof env.error === 'object' && env.error !== null ? (env.error as Record<string, unknown>) : undefined;
    if (err === undefined) throw new ApiError('HTTP_ERROR', `HTTP ${res.status}`, '', res.status);
    const { code, message, hint, ...extra } = err;
    const c = typeof code === 'string' && code !== '' ? code : 'HTTP_ERROR';
    throw new ApiError(c, typeof message === 'string' ? message : c, typeof hint === 'string' ? hint : '', res.status, extra);
  }

  return {
    async startOAuth(provider): Promise<OAuthStartOutcome> {
      const url = opts.oauthStart?.[provider];
      if (url === undefined) return { kind: 'no-url' };
      navigate(url);
      return { kind: 'navigating' };
    },
    async sendEmail(email, method) {
      await post<{ sent: true }>('/oauth/login/email', { email, method });
    },
    async verifyOtp(email, code) {
      const r = await post<{ redirect?: unknown } | null>('/oauth/login/otp', { email, code });
      const redirect = r?.redirect;
      if (!isSameOriginPath(redirect)) throw new ApiError('BAD_REDIRECT', 'sign-in returned an unexpected redirect', '', 200);
      navigate(redirect);
      return { navigating: true };
    },
  };
}
