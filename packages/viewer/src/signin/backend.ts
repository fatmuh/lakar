// Backend seam of the sign-in flow (AD-C10): the core component `SignInFlow` + the `useSignInFlow` hook do not know who
// sends the email/verifies the OTP/opens OAuth. Desktop uses the daemon (`daemonBackend.ts`), the web login bundle
// uses the cloud api JSON endpoints (`login/webBackend.ts`). Types only — no runtime imports.
import type { CloudUser } from '../api';

/** `desktop` = app gate (daemon + SSE); `web` = api/gateway OAuth page (same tab navigation). */
export type SignInVariant = 'desktop' | 'web';

/**
 * Result of opening OAuth:
 * - `opened`: URL opened in another window/browser; `reopen` opens it again ("Open browser again").
 * - `navigating`: this tab is moving to the provider — no waiting screen.
 * - `blocked`: popup blocked by the browser.
 * - `no-url`: the service gave no start URL.
 */
export type OAuthStartOutcome = { kind: 'opened'; reopen(): Promise<void> } | { kind: 'navigating' } | { kind: 'blocked' } | { kind: 'no-url' };

export type SignInBackend = {
  /**
   * Start OAuth. An implementation opening a new window MUST do it synchronously before the first `await`
   * (still within the click's user activation); a later failure closes that window then throws.
   */
  startOAuth(provider: 'google' | 'github'): Promise<OAuthStartOutcome>;
  /** Send ONE sign-in email (code + link); `method` only picks the first screen. */
  sendEmail(email: string, method: 'otp' | 'link'): Promise<void>;
  /** Verify the OTP: `user` when the session is created in place; `navigating` when the tab moves to a redirect. */
  verifyOtp(email: string, code: string): Promise<{ user?: CloudUser; navigating?: boolean }>;
};
