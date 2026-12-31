// Hook bersama alur sign-in Lakar Cloud (spec-first-run-signin task C): dipakai CloudAuthCard (Connections),
// ShareDialog (CTA sign-in), dan OnboardingGate. Isinya kini `useSignInFlow` (signin/useSignInFlow.ts, AD-C10)
// dengan backend default daemon dan `formatError` default `errorText` teknis — perilaku pemanggil lama sama.
import { errorText } from './api';
import type { SignInBackend } from './signin/backend';
import { daemonSignInBackend } from './signin/daemonBackend';
import { useSignInFlow, type CloudSignIn, type SignInFlowOptions } from './signin/useSignInFlow';

export type { CloudSignIn, SignInPhase, SignInResult } from './signin/useSignInFlow';

export type CloudSignInOptions = SignInFlowOptions & {
  /** Backend sign-in (default daemon lokal). */
  backend?: SignInBackend;
};

/**
 * OAuth: `{url}` dari daemon dibuka di browser sistem; sign-in selesai lewat SSE `auth` (atau Cancel).
 * Di desktop `window.open` no-op → URL dibuka lewat opener Tauri sesudah fetch. Di browser, jendela
 * kosong dibuka sinkron di click handler (masih dalam user activation) lalu diarahkan sesudah fetch —
 * `null` = pop-up diblokir; kegagalan fetch menutup jendela itu lagi (lihat `signin/daemonBackend.ts`).
 */
export function useCloudSignIn(opts: CloudSignInOptions = {}): CloudSignIn {
  return useSignInFlow(opts.backend ?? daemonSignInBackend, { ...opts, formatError: opts.formatError ?? errorText });
}
