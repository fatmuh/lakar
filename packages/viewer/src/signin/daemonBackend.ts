// Backend sign-in desktop (default `OnboardingGate`/`useCloudSignIn`): logika `start`/`reopen`/email/OTP yang
// dulu ada di `useCloudSignIn` dipindah apa adanya — perilaku desktop identik.
// - OAuth: `{url}` dari daemon dibuka di browser sistem; sign-in selesai lewat SSE `auth`. Di desktop
//   `window.open` no-op → URL dibuka lewat opener Tauri sesudah fetch. Di browser, jendela kosong dibuka
//   sinkron (masih dalam user activation) lalu diarahkan sesudah fetch — `null` = pop-up diblokir;
//   kegagalan fetch menutup jendela itu lagi.
// - Email/OTP lewat route daemon `/viewer/auth/*`.
import { api } from '../api';
import { isDesktop, openExternal } from '../desktop';
import type { OAuthStartOutcome, SignInBackend } from './backend';

export const daemonSignInBackend: SignInBackend = {
  async startOAuth(provider): Promise<OAuthStartOutcome> {
    const desktop = isDesktop();
    // Sinkron sebelum await pertama — pop-up harus dibuka dalam user activation klik.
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
          // "Open browser again" memakai nonce yang sama (masih valid 15 menit).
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
