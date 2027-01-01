// State machine of the Lakar Cloud sign-in flow (spec-first-run-signin task C, moved out of `useCloudSignIn` for
// AD-C10): `out → waiting → sent/otp-sent` + busy/error/sentTo. The backend is injected (`SignInBackend`) so
// this module does not import the daemon client — the web login bundle uses it with the api JSON endpoint backend.
// The `auth` SSE event is deliberately handled by the caller (each reacts differently: reload status, close gate).
import { useRef, useState } from 'react';
import type { CloudUser } from '../api';
import { GATE_ERRORS, gateErrorText } from '../cloudAuth';
import type { SignInBackend } from './backend';

/** Sign-in flow phase: buttons (out) → waiting for the browser callback (waiting) → magic link sent (sent). */
export type SignInPhase = 'out' | 'waiting' | 'sent' | 'otp-sent';
/**
 * Result of a sign-in action — the original error stays available for UI classification (OTP/rate limit/offline).
 * `navigating`: the tab is moving to the next page (web login) — the caller shows no success.
 */
export type SignInResult = { ok: true; user?: CloudUser; navigating?: boolean } | { ok: false; error: unknown };

export type SignInFlowOptions = {
  /** Error → UI text mapping (default gate copy `gateErrorText`). */
  formatError?: (e: unknown) => string;
  /** Message when the browser blocks `window.open` (gate copy when used there). */
  popupError?: string;
  /** Message when the service returns no OAuth URL (gate copy when used there). */
  noUrlError?: string;
  /** Initial phase (web login: bootstrap `view:'otp'` opens the code screen directly). */
  initialPhase?: SignInPhase;
  /** Email address already sent a code/link (pair of `initialPhase`). */
  initialSentTo?: string;
  /** Initial error (web login bootstrap banner). */
  initialError?: string;
};

export type CloudSignIn = {
  phase: SignInPhase;
  setPhase: (p: SignInPhase) => void;
  /** Operation in progress ('google'|'github'|'email'|'otp') — other buttons are disabled while busy. */
  busy: string | undefined;
  error: string | undefined;
  setError: (e: string | undefined) => void;
  /** Last magic link destination (for Resend). */
  sentTo: string;
  /** Last opened OAuth provider (for the "…a {Google|GitHub} sign-in page" copy). */
  waitingProvider: 'google' | 'github' | undefined;
  /** Open the OAuth flow; phase → `waiting` when opened in another window, stays `out` (busy) when the tab moves. */
  start: (provider: 'google' | 'github') => Promise<void>;
  /** Reopen the last OAuth URL ("Open browser again" — nonce valid 15 minutes). */
  reopen: () => Promise<void>;
  /** Send the sign-in email then show the magic link screen; phase → `sent` on success. */
  sendLink: (to: string) => Promise<SignInResult>;
  /** Send the same sign-in email then show the code screen; phase → `otp-sent` on success. */
  sendCode: (to: string) => Promise<SignInResult>;
  /** Verify the OTP code; success = session created (desktop) or the tab moves (web). */
  verifyOtp: (code: string) => Promise<SignInResult>;
  /** Back to phase `out` (Cancel waiting / "Use a different email"). */
  cancel: () => void;
  /** Clear all state (sign-out finished). */
  reset: () => void;
};

export function useSignInFlow(backend: SignInBackend, opts: SignInFlowOptions = {}): CloudSignIn {
  const formatError = opts.formatError ?? gateErrorText;
  const popupError = opts.popupError ?? GATE_ERRORS.popup;
  const noUrlError = opts.noUrlError ?? 'The sign-in service did not return a URL — try another method.';
  const [phase, setPhase] = useState<SignInPhase>(opts.initialPhase ?? 'out');
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(opts.initialError);
  const [sentTo, setSentTo] = useState(opts.initialSentTo ?? '');
  const [waitingProvider, setWaitingProvider] = useState<'google' | 'github' | undefined>(undefined);
  /** Reopener of the last OAuth — "Open browser again" uses the same nonce (still valid 15 minutes). */
  const lastReopen = useRef<(() => Promise<void>) | undefined>(undefined);

  const start = async (provider: 'google' | 'github') => {
    if (busy) return;
    setBusy(provider);
    setError(undefined);
    // The tab moves to the provider → busy is left on ("Opening…") until the page is really replaced.
    let navigating = false;
    try {
      // Called synchronously in the click handler: the backend opens its window before the first await.
      const out = await backend.startOAuth(provider);
      if (out.kind === 'opened') {
        lastReopen.current = out.reopen;
        setWaitingProvider(provider);
        setPhase('waiting');
      } else if (out.kind === 'navigating') {
        navigating = true;
      } else if (out.kind === 'blocked') {
        setError(popupError);
      } else {
        setError(noUrlError);
      }
    } catch (e) {
      setError(formatError(e));
    } finally {
      if (!navigating) setBusy(undefined);
    }
  };

  const reopen = async () => {
    await lastReopen.current?.();
  };

  /** Sign-in email: ONE service email always carries the code + magic link. `method` only picks
   * which screen opens first; switching "Use the link instead"/"Enter a code instead" does not resend. */
  const sendEmail = async (to: string, method: 'link' | 'otp'): Promise<SignInResult> => {
    const target = to.trim();
    if (busy || !target) return { ok: false, error: new Error('empty email') };
    setBusy('email');
    setError(undefined);
    try {
      await backend.sendEmail(target, method);
      setSentTo(target);
      setPhase(method === 'otp' ? 'otp-sent' : 'sent');
      return { ok: true };
    } catch (e) {
      setError(formatError(e));
      return { ok: false, error: e };
    } finally {
      setBusy(undefined);
    }
  };

  const sendLink = (to: string) => sendEmail(to, 'link');
  const sendCode = (to: string) => sendEmail(to, 'otp');

  /** Verify in place: a success response means the session is created — no browser callback. */
  const verifyOtp = async (code: string): Promise<SignInResult> => {
    if (busy || !sentTo) return { ok: false, error: new Error('no otp sign-in pending') };
    setBusy('otp');
    setError(undefined);
    let navigating = false;
    try {
      // The verify response already carries the user — pass it to the caller. This matters on
      // networks that hold back SSE (reverse proxy buffering): the gate must not depend on the
      // `auth` event alone to close the sign-in screen.
      const r = await backend.verifyOtp(sentTo, code);
      if (r.navigating === true) {
        // Web login: the tab moves to the redirect — the input stays disabled until the page is replaced.
        navigating = true;
        return { ok: true, user: r.user, navigating: true };
      }
      return { ok: true, user: r.user };
    } catch (e) {
      setError(formatError(e));
      return { ok: false, error: e };
    } finally {
      if (!navigating) setBusy(undefined);
    }
  };

  const cancel = () => setPhase('out');

  const reset = () => {
    setPhase('out');
    setSentTo('');
    setWaitingProvider(undefined);
    lastReopen.current = undefined;
    setError(undefined);
  };

  return { phase, setPhase, busy, error, setError, sentTo, waitingProvider, start, reopen, sendLink, sendCode, verifyOtp, cancel, reset };
}
