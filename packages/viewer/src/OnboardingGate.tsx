// First-run sign-in gate (spec-first-run-signin + spec-signin-otp-choice): a full screen replacing
// the Dashboard <main> while `shouldShowGate` is true. Render/state live in `signin/SignInFlow.tsx` (AD-C10 —
// the same component rendered by the web login bundle); this wrapper connects the daemon backend (default)
// and SSE `auth`: sign-in completed in any window/tab → S5, onboarding marker changed in another
// window → close. OAuth still goes through the browser; OTP verify completes in place through the daemon.
import { useCallback, type ReactElement } from 'react';
import { activityHub } from './activity';
import type { AuthStatus } from './api';
import { gateErrorText, webGateErrorText } from './cloudAuth';
import { focusWindow } from './desktop';
import type { SignInBackend, SignInVariant } from './signin/backend';
import { daemonSignInBackend } from './signin/daemonBackend';
import { SignInFlow, type GateDoneReason, type SignInAuthHandlers } from './signin/SignInFlow';

export type { GateDoneReason } from './signin/SignInFlow';

export function OnboardingGate({
  status,
  onDone,
  onRetry,
  backend,
  variant = 'desktop',
}: {
  status: AuthStatus;
  onDone: (reason: GateDoneReason) => void;
  /** Reload `authStatus` (Try again in S4 — the daemon's providers cache only keeps successes). */
  onRetry: () => void;
  /** Sign-in backend (default: local daemon). */
  backend?: SignInBackend;
  /** `web` = panel copy suited to the cloud; no daemon SSE subscription. */
  variant?: SignInVariant;
}): ReactElement {
  // The `auth` SSE is stable (no dependencies) — the subscription is not reopened every render.
  const subscribeAuth = useCallback(
    (h: SignInAuthHandlers) =>
      activityHub.listen({
        onEvent: (e) => {
          if (e.type !== 'auth') return;
          if (e.auth.signedIn) {
            h.signedIn(e.auth.user ?? { id: '', email: '' });
            void focusWindow();
          } else if (e.auth.onboarding !== undefined) {
            h.closed();
          }
        },
      }),
    [],
  );
  return (
    <SignInFlow
      providers={status.providers}
      onDone={onDone}
      onRetry={onRetry}
      backend={backend ?? daemonSignInBackend}
      variant={variant}
      formatError={variant === 'web' ? webGateErrorText : gateErrorText}
      {...(variant === 'desktop' ? { subscribeAuth } : {})}
    />
  );
}
