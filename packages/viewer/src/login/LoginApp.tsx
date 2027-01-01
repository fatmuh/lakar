// Root of the web login bundle (AD-C10): picks the view from bootstrap v1 (+ `mcp`, amendment 2026-12-31). login/otp render the web variant of `SignInFlow`
// (the same core component as the desktop gate) — not `OnboardingGate`, so the bundle does not pull in
// `activityHub`/daemon client. `.app` = the flex column parent that `.onboarding {flex:1}` needs.
import { useMemo, type ReactElement } from 'react';
import type { SignInBackend } from '../signin/backend';
import { SignInFlow } from '../signin/SignInFlow';
import { BOOTSTRAP_ERROR_PAGE, type LoginBootstrap, type LoginProvider } from './bootstrap';
import { CallbackView } from './CallbackView';
import { ConsentView } from './ConsentView';
import { ErrorView } from './ErrorView';
import { McpView } from './McpView';
import { createWebSignInBackend } from './webBackend';

/** Callback page without a token in the hash. */
export const CALLBACK_ERROR_PAGE: NonNullable<LoginBootstrap['errorPage']> = {
  title: 'Sign-in didn’t finish',
  detail: 'The sign-in provider didn’t send the details Lakar needs. Go back to the app and start again.',
};

const ALL_PROVIDERS: readonly LoginProvider[] = ['google', 'github', 'email'];

/**
 * Take the token from `#token=…` then remove the hash from the URL (`history.replaceState`) so the token does not stay
 * in history/bookmarks. No token → `undefined` (the hash is still cleared if present).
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
  /** Try again on the unreachable/no-methods screen (default: reload the page). */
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
    // MCP page (amendment AD-C10): no authorize request, so no rid/csrf needed.
    content = b.mcp ? <McpView mcp={b.mcp} /> : <ErrorView page={BOOTSTRAP_ERROR_PAGE} />;
  } else if (b.rid === undefined || b.csrf === undefined) {
    content = <ErrorView page={BOOTSTRAP_ERROR_PAGE} />;
  } else if (b.view === 'consent') {
    content = b.consent ? <ConsentView rid={b.rid} csrf={b.csrf} clientName={b.clientName} consent={b.consent} /> : <ErrorView page={BOOTSTRAP_ERROR_PAGE} />;
  } else if (b.view === 'callback') {
    content = callbackToken ? <CallbackView rid={b.rid} csrf={b.csrf} token={callbackToken} /> : <ErrorView page={CALLBACK_ERROR_PAGE} />;
  } else {
    // OAuth providers only when the server gives their start URL; email needs no URL.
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

// Web login never "finishes" in place — success always moves to another page.
const noop = () => {};
const reload = () => window.location.reload();
