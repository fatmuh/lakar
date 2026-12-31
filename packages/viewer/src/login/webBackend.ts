// Backend sign-in bundle login web (AD-C10): endpoint JSON api cloud same-origin, envelope `{ok,data}` /
// `{ok:false,error:{code,message,hint,…extra}}` seperti lakard. OAuth dan OTP sukses berpindah di tab yang
// sama (tanpa pop-up, tanpa layar waiting). Navigasi diinjeksi (`navigate`) sehingga tes tidak menyentuh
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
 * Redirect OTP hanya boleh path same-origin (`/oauth/resume?…`), bukan `//host` atau URL absolut. Tab/CR/LF
 * ditolak: parser URL membuangnya, jadi `/\t/evil.dev` akan menjadi `//evil.dev` (origin lain).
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
