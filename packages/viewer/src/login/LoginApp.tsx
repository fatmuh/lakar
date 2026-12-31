// Akar bundle login web (AD-C10): memilih view dari bootstrap v1 (+ `mcp`, amandemen 2026-12-31). login/otp merender `SignInFlow` varian web
// (komponen inti yang sama dengan gate desktop) — bukan `OnboardingGate`, agar bundle tidak menarik
// `activityHub`/klien daemon. `.app` = induk flex column yang dibutuhkan `.onboarding {flex:1}`.
import { useMemo, type ReactElement } from 'react';
import type { SignInBackend } from '../signin/backend';
import { SignInFlow } from '../signin/SignInFlow';
import { BOOTSTRAP_ERROR_PAGE, type LoginBootstrap, type LoginProvider } from './bootstrap';
import { CallbackView } from './CallbackView';
import { ConsentView } from './ConsentView';
import { ErrorView } from './ErrorView';
import { McpView } from './McpView';
import { createWebSignInBackend } from './webBackend';

/** Halaman callback tanpa token di hash. */
export const CALLBACK_ERROR_PAGE: NonNullable<LoginBootstrap['errorPage']> = {
  title: 'Sign-in didn’t finish',
  detail: 'The sign-in provider didn’t send the details Lakar needs. Go back to the app and start again.',
};

const ALL_PROVIDERS: readonly LoginProvider[] = ['google', 'github', 'email'];

/**
 * Ambil token dari `#token=…` lalu hapus hash dari URL (`history.replaceState`) supaya token tidak tertinggal
 * di riwayat/bookmark. Tanpa token → `undefined` (hash tetap dibersihkan bila ada).
 */
export function takeHashToken(win: Window): string | undefined {
  const hash = win.location.hash.replace(/^#/, '');
  if (hash === '') return undefined;
  const token = new URLSearchParams(hash).get('token') ?? undefined;
  win.history.replaceState(win.history.state, '', `${win.location.pathname}${win.location.search}`);
  return token === '' ? undefined : token;
}

export function LoginApp({
  bootstrap,
  backend,
  callbackToken,
  onRetry,
}: {
  bootstrap: LoginBootstrap;
  backend?: SignInBackend;
  callbackToken?: string;
  /** Try again di layar unreachable/no-methods (default: muat ulang halaman). */
  onRetry?: () => void;
}): ReactElement {
  const b = bootstrap;
  const web = useMemo(
    () => backend ?? createWebSignInBackend({ rid: b.rid ?? '', csrf: b.csrf ?? '', ...(b.oauthStart ? { oauthStart: b.oauthStart } : {}) }),
    [backend, b.rid, b.csrf, b.oauthStart],
  );

  let content: ReactElement;
  if (b.view === 'error') {
    content = <ErrorView page={b.errorPage ?? BOOTSTRAP_ERROR_PAGE} />;
  } else if (b.view === 'mcp') {
    // Halaman MCP (amandemen AD-C10): tanpa permintaan authorize, jadi tidak butuh rid/csrf.
    content = b.mcp ? <McpView mcp={b.mcp} /> : <ErrorView page={BOOTSTRAP_ERROR_PAGE} />;
  } else if (b.rid === undefined || b.csrf === undefined) {
    content = <ErrorView page={BOOTSTRAP_ERROR_PAGE} />;
  } else if (b.view === 'consent') {
    content = b.consent ? <ConsentView rid={b.rid} csrf={b.csrf} clientName={b.clientName} consent={b.consent} /> : <ErrorView page={BOOTSTRAP_ERROR_PAGE} />;
  } else if (b.view === 'callback') {
    content = callbackToken ? <CallbackView rid={b.rid} csrf={b.csrf} token={callbackToken} /> : <ErrorView page={CALLBACK_ERROR_PAGE} />;
  } else {
    // Provider OAuth hanya bila server memberi URL start-nya; email tidak butuh URL.
    const providers = (b.providers ?? ALL_PROVIDERS).filter((p) => p === 'email' || b.oauthStart?.[p] !== undefined);
    const tagline = b.clientName !== undefined && b.firstParty !== true ? `Sign in to connect ${b.clientName} to your Lakar account.` : undefined;
    const startsOnCode = b.view === 'otp' && b.email !== undefined;
    content = (
      <SignInFlow
        providers={providers}
        onDone={noop}
        onRetry={onRetry ?? reload}
        backend={web}
        variant="web"
        {...(b.email !== undefined ? { initialEmail: b.email } : {})}
        {...(b.error !== undefined ? { initialError: b.error } : {})}
        initialPhase={startsOnCode ? 'otp-sent' : 'out'}
        {...(tagline !== undefined ? { tagline } : {})}
      />
    );
  }
  return <div className="app">{content}</div>;
}

// Login web tidak pernah "selesai" di tempat — sukses selalu berpindah halaman.
const noop = () => {};
const reload = () => window.location.reload();
