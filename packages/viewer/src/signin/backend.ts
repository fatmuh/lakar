// Seam backend alur sign-in (AD-C10): komponen inti `SignInFlow` + hook `useSignInFlow` tidak tahu siapa yang
// mengirim email/verifikasi OTP/membuka OAuth. Desktop memakai daemon (`daemonBackend.ts`), bundle login web
// memakai endpoint JSON api cloud (`login/webBackend.ts`). Hanya tipe — tanpa impor runtime.
import type { CloudUser } from '../api';

/** `desktop` = gate aplikasi (daemon + SSE); `web` = halaman OAuth api/gateway (navigasi tab yang sama). */
export type SignInVariant = 'desktop' | 'web';

/**
 * Hasil membuka OAuth:
 * - `opened`: URL dibuka di jendela/browser lain; `reopen` membukanya lagi ("Open browser again").
 * - `navigating`: tab ini sedang berpindah ke provider — tidak ada layar waiting.
 * - `blocked`: pop-up diblokir browser.
 * - `no-url`: service tidak memberi URL start.
 */
export type OAuthStartOutcome = { kind: 'opened'; reopen(): Promise<void> } | { kind: 'navigating' } | { kind: 'blocked' } | { kind: 'no-url' };

export type SignInBackend = {
  /**
   * Mulai OAuth. Implementasi yang membuka jendela baru WAJIB melakukannya sinkron sebelum `await` pertama
   * (masih dalam user activation klik); kegagalan sesudahnya menutup jendela itu lalu melempar error.
   */
  startOAuth(provider: 'google' | 'github'): Promise<OAuthStartOutcome>;
  /** Kirim SATU email sign-in (kode + link); `method` hanya memilih layar awal. */
  sendEmail(email: string, method: 'otp' | 'link'): Promise<void>;
  /** Verifikasi OTP: `user` bila session sudah dibuat di tempat; `navigating` bila tab berpindah ke redirect. */
  verifyOtp(email: string, code: string): Promise<{ user?: CloudUser; navigating?: boolean }>;
};
