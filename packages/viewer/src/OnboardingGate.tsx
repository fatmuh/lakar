// Gate sign-in first-run (spec-first-run-signin + spec-signin-otp-choice): layar penuh pengganti
// <main> Dashboard selama `shouldShowGate` benar. Render/state ada di `signin/SignInFlow.tsx` (AD-C10 —
// komponen yang sama dirender bundle login web); pembungkus ini menyambungkan backend daemon (default)
// dan SSE `auth`: sign-in selesai di jendela/tab mana pun → S5, penanda onboarding berubah di jendela
// lain → tutup. OAuth tetap lewat browser; OTP verify selesai in-place lewat daemon.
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
  /** Muat ulang `authStatus` (Try again di S4 — cache providers daemon hanya menyimpan sukses). */
  onRetry: () => void;
  /** Backend sign-in (default daemon lokal). */
  backend?: SignInBackend;
  /** `web` = copy panel yang cocok untuk cloud; tanpa langganan SSE daemon. */
  variant?: SignInVariant;
}): ReactElement {
  // SSE `auth` stabil (tanpa dependensi) — langganan tidak dibuka ulang tiap render.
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
