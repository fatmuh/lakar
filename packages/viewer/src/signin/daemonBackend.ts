// Desktop sign-in backend (default `OnboardingGate`/`useCloudSignIn`): the `start`/`reopen`/email/OTP logic that
// used to be in `useCloudSignIn`, moved as is — identical desktop behavior.
// - OAuth: the `{url}` from the daemon opens in the system browser; sign-in finishes through the `auth` SSE. On desktop
//   `window.open` is a no-op → the URL is opened with the Tauri opener after the fetch. In a browser, a blank window is opened
//   synchronously (still within user activation) then redirected after the fetch — `null` = popup blocked;
//   a fetch failure closes that window again.
// - Email/OTP through the daemon `/viewer/auth/*` routes.
import { api } from '../api';
import { isDesktop, openExternal } from '../desktop';
import type { OAuthStartOutcome, SignInBackend } from './backend';

export const daemonSignInBackend: SignInBackend = {
  async startOAuth(provider): Promise<OAuthStartOutcome> {
    const desktop = isDesktop();
    // Synchronous before the first await — the popup must open within the click's user activation.
    const w = desktop ? undefined : window.open('about:blank', '_blank');
    if (w === null) return { kind: 'blocked' };
    try {
      const r = await api.authStart({ provider });
      if ('url' in r) {
        if (desktop) await openExternal(r.url);
        else w!.location.href = r.url;
        const url = r.url;
        return {
          kind: 'opened',
          // "Open browser again" uses the same nonce (still valid for 15 minutes).
          reopen: async () => {
            if (isDesktop()) await openExternal(url).catch(() => {});
            else window.open(url, '_blank');
          },
        };
      }
      w?.close();
      return { kind: 'no-url' };
    } catch (e) {
      w?.close();
      throw e;
    }
  },
  async sendEmail(email, method) {
    await api.authStart({ provider: 'email', email, method });
  },
  async verifyOtp(email, code) {
    const r = await api.authOtpVerify({ email, code });
    return { user: r.user };
  },
};
