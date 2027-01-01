// Shared hook of the Lakar Cloud sign-in flow (spec-first-run-signin task C): used by CloudAuthCard (Connections),
// ShareDialog (sign-in CTA), and OnboardingGate. Its contents are now `useSignInFlow` (signin/useSignInFlow.ts, AD-C10)
// with the default daemon backend and default technical `errorText` `formatError` — same behavior for old callers.
import { errorText } from './api';
import type { SignInBackend } from './signin/backend';
import { daemonSignInBackend } from './signin/daemonBackend';
import { useSignInFlow, type CloudSignIn, type SignInFlowOptions } from './signin/useSignInFlow';

export type { CloudSignIn, SignInPhase, SignInResult } from './signin/useSignInFlow';

export type CloudSignInOptions = SignInFlowOptions & {
  /** Sign-in backend (default: local daemon). */
  backend?: SignInBackend;
};

/**
 * OAuth: the `{url}` from the daemon opens in the system browser; sign-in finishes through the `auth` SSE (or Cancel).
 * On desktop `window.open` is a no-op → the URL is opened with the Tauri opener after the fetch. In a browser, a blank
 * window is opened synchronously in the click handler (still within user activation) then redirected after the fetch —
 * `null` = popup blocked; a fetch failure closes that window again (see `signin/daemonBackend.ts`).
 */
export function useCloudSignIn(opts: CloudSignInOptions = {}): CloudSignIn {
  return useSignInFlow(opts.backend ?? daemonSignInBackend, { ...opts, formatError: opts.formatError ?? errorText });
}
