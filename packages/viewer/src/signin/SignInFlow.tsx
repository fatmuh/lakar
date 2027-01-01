// Core sign-in flow component (spec-first-run-signin + spec-signin-otp-choice, split out for AD-C10): all of the gate's
// render/state without daemon/SSE. `OnboardingGate` (desktop) wraps it with the daemon backend +
// the `auth` SSE subscription; the web login bundle (`src/login/`) uses it with the api JSON endpoint backend.
// The email flow is code-first: one service email carries the 6-digit OTP AND a magic link; the
// `otp-sent`/`sent` screens are just two ways to use the same email, so switching "Use the link instead"/
// "Enter a code instead" never resends. The `desktop` variant = exactly the old gate markup and copy;
// the `web` variant = cloud copy, no waiting screen (the backend navigates the same tab), OTP success → redirect.
import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { CloudUser } from '../api';
import { GATE_ERRORS, OFFLINE_SIGNIN_COPY, gateErrorText, initialsOf, isRateLimited, isRequestInvalid, otpIssueOf, otpIssueText, webGateErrorText, type OtpIssue } from '../cloudAuth';
import { BrandIcon, Icon } from '../icons';
import { OtpCodeInput } from '../OtpCodeInput';
import type { SignInBackend, SignInVariant } from './backend';
import { SignInShell } from './SignInShell';
import { useNow, useOnline } from './timeHooks';
import { useSignInFlow } from './useSignInFlow';

/** The gate only closes by signing in — no skip/offline path. */
export type GateDoneReason = 'signedIn';

/** Hook for a sign-in finished outside the component (desktop `auth` SSE). */
export type SignInAuthHandlers = { signedIn(user: CloudUser): void; closed(): void };

type GateView = 'out' | 'waiting' | 'sent' | 'otp-sent' | 'unreachable' | 'no-methods' | 'success';

const EMAIL_OK = /^\S+@\S+\.\S+$/;
const RESEND_COOLDOWN_MS = 30_000;
const RESEND_RATE_LIMIT_MS = 60_000;
const OTP_TTL_MS = 10 * 60_000;
const SUCCESS_DELAY_MS = 1500;
const OAUTH: readonly ('google' | 'github')[] = ['google', 'github'];
const WEB_TAGLINE = 'The design canvas your coding agents drive. Sign in to continue.';

const mmss = (ms: number) => {
  const total = Math.ceil(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

export type SignInFlowProps = {
  /** Providers advertised by the service; `undefined` = the service did not answer, `[]` = no method yet. */
  providers: readonly string[] | undefined;
  onDone: (reason: GateDoneReason) => void;
  /** Reload the provider list (Try again in S4). */
  onRetry: () => void;
  backend: SignInBackend;
  variant?: SignInVariant;
  /** Error → copy mapping (default: `webGateErrorText` for web, `gateErrorText` for desktop). */
  formatError?: (e: unknown) => string;
  /** Initial email input value (bootstrap prefill) — also the code screen's address when `initialPhase:'otp-sent'`. */
  initialEmail?: string;
  /** Initial banner (English sentence from the server): hint line of the email form, or a danger hint on the code screen. */
  initialError?: string;
  initialPhase?: 'out' | 'otp-sent';
  /** Replaces the `out` screen tagline. */
  tagline?: string;
  /** Subscribe to sign-ins finished outside the component; returns the unsubscribe function. */
  subscribeAuth?: (h: SignInAuthHandlers) => () => void;
};

export function SignInFlow({
  providers,
  onDone,
  onRetry,
  backend,
  variant = 'desktop',
  formatError,
  initialEmail,
  initialError,
  initialPhase = 'out',
  tagline,
  subscribeAuth,
}: SignInFlowProps): ReactElement {
  const web = variant === 'web';
  const startsOnCode = initialPhase === 'otp-sent' && initialEmail !== undefined && initialEmail.trim() !== '';
  const signin = useSignInFlow(backend, {
    formatError: formatError ?? (web ? webGateErrorText : gateErrorText),
    ...(startsOnCode ? { initialPhase: 'otp-sent' as const, initialSentTo: initialEmail.trim() } : {}),
    ...(!startsOnCode && initialError !== undefined ? { initialError } : {}),
  });
  const online = useOnline();
  const [email, setEmail] = useState(initialEmail ?? '');
  const [emailError, setEmailError] = useState<string | undefined>(undefined);
  const [successUser, setSuccessUser] = useState<CloudUser | undefined>(undefined);
  /** Initial banner on the code screen (bootstrap `view:'otp'` + `error`) — gone on the next interaction. */
  const [codeBanner, setCodeBanner] = useState<string | undefined>(startsOnCode ? initialError : undefined);
  /** Correct OTP on web: the tab is moving to the redirect — the input stays disabled. */
  const [redirecting, setRedirecting] = useState(false);
  /** Time the last email was actually sent — basis of the resend cooldown + 10 minute OTP expiry. */
  const [lastSentAt, setLastSentAt] = useState(0);
  const [resendLockedUntil, setResendLockedUntil] = useState(0);
  /** Last send was rate limited — the design asks for a note that the old code is still valid. */
  const [rateLimitedSend, setRateLimitedSend] = useState(false);
  const [otpIssue, setOtpIssue] = useState<OtpIssue | undefined>(undefined);
  const [otpReset, setOtpReset] = useState(0);
  const ticking = successUser === undefined && (signin.phase === 'sent' || signin.phase === 'otp-sent');
  const now = useNow(ticking ? 1000 : 60_000);

  const offered = (p: 'google' | 'github' | 'email') => providers?.includes(p) ?? false;
  const oauth = OAUTH.filter(offered);
  const formError = emailError ?? signin.error;
  /** Web: a resend failure (e.g. 410 REQUEST_EXPIRED) on the code/link screen must be visible; desktop unchanged. */
  const sendError = web ? signin.error : undefined;
  const view: GateView =
    successUser !== undefined ? 'success' : providers === undefined ? 'unreachable' : providers.length === 0 ? 'no-methods' : signin.phase;

  // State change → focus the new title (screen readers announce it). The initial mount does not
  // move focus: the page is read from the top naturally.
  const titleRef = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current) titleRef.current?.focus();
    else mounted.current = true;
  }, [view]);

  // Sign-in finished outside the component (desktop: `auth` SSE from any window/tab → S5; marker changed in
  // another window → close).
  useEffect(() => subscribeAuth?.({ signedIn: (u) => setSuccessUser(u), closed: () => onDone('signedIn') }), [subscribeAuth, onDone]);

  useEffect(() => {
    if (successUser === undefined) return;
    const t = setTimeout(() => onDone('signedIn'), SUCCESS_DELAY_MS);
    return () => clearTimeout(t);
  }, [successUser, onDone]);

  const resendIn = Math.max(0, resendLockedUntil - now);
  const otpLeft = Math.max(0, OTP_TTL_MS - (now - lastSentAt));
  const otpClockExpired = view === 'otp-sent' && lastSentAt > 0 && otpLeft === 0;

  /** Validate + send the email. The method only picks the first screen; the email the service sends is the same. */
  const sendEmail = async (to: string, method: 'otp' | 'link') => {
    const value = to.trim();
    if (!EMAIL_OK.test(value)) {
      setEmailError(GATE_ERRORS.email);
      return false;
    }
    setEmailError(undefined);
    const r = method === 'otp' ? await signin.sendCode(value) : await signin.sendLink(value);
    if (r.ok) {
      const at = Date.now();
      setLastSentAt(at);
      setResendLockedUntil(at + RESEND_COOLDOWN_MS);
      setRateLimitedSend(false);
      setOtpIssue(undefined);
      setCodeBanner(undefined);
      setOtpReset((n) => n + 1);
    } else if (isRateLimited(r.error)) {
      setResendLockedUntil(Date.now() + RESEND_RATE_LIMIT_MS);
      setRateLimitedSend(true);
    } else if (web && isRequestInvalid(r.error)) {
      // The authorize request expires too (e.g. "Email me a new code" after the code expired): the terminal issue
      // on the code screen — the message still shows even if another issue is displayed.
      setOtpIssue({ kind: 'request-invalid' });
    }
    return r.ok;
  };

  const verify = async (code: string) => {
    setOtpIssue(undefined);
    setCodeBanner(undefined);
    const r = await signin.verifyOtp(code);
    if (r.ok) {
      if (r.navigating === true) {
        setRedirecting(true);
        return;
      }
      // The `auth` SSE still handles other windows; in this window its own response is already final.
      if (r.user !== undefined) setSuccessUser(r.user);
      else setSuccessUser({ id: '', email: signin.sentTo });
      return;
    }
    const issue = otpIssueOf(r.error);
    setOtpIssue(issue);
    if (issue.kind === 'locked' || issue.kind === 'expired') setOtpReset((n) => n + 1);
  };

  const useDifferentEmail = () => {
    setEmail(signin.sentTo);
    setEmailError(undefined);
    setOtpIssue(undefined);
    setCodeBanner(undefined);
    signin.cancel();
  };

  const title = (text: string) => (
    <h1 id="onboarding-title" ref={titleRef} tabIndex={-1} className="onboarding-title">
      {text}
    </h1>
  );
  let body: ReactElement;
  let pane: ReactElement | string;

  if (view === 'unreachable' || view === 'no-methods') {
    const unreachable = view === 'unreachable';
    body = (
      <>
        <div className="onboarding-heading">
          {title('Welcome to Lakar')}
          <p className="onboarding-tagline">The design canvas your coding agents drive.</p>
        </div>
        <div className="onboarding-stack">
          <div className="onboarding-note" role="note">
            <Icon name="alert" size={16} className="onboarding-note-icon" />
            <div className="onboarding-note-copy">
              <p className="onboarding-note-title">{unreachable ? 'Can’t reach the sign-in service' : 'Sign-in isn’t available yet'}</p>
              <p className="onboarding-note-text">
                {unreachable
                  ? web
                    ? 'Check your connection, then try again.'
                    : 'Check your connection, then try again. Sign-in is needed once to set up this install.'
                  : 'No sign-in methods are available on this service yet.'}
              </p>
            </div>
          </div>
          <button type="button" className="btn primary onboarding-btn" onClick={onRetry}>
            <Icon name="refresh" size={15} />
            Try again
          </button>
        </div>
      </>
    );
    pane = web ? 'The design canvas your coding agents drive.' : 'Sign-in is required on first run. Once you’re in, your files work offline.';
  } else if (view === 'waiting') {
    const provider = signin.waitingProvider === 'github' ? 'GitHub' : 'Google';
    body = (
      <>
        <div className="onboarding-heading">
          {title('Finish signing in in your browser')}
          <p className="onboarding-tagline">We opened a {provider} sign-in page in your default browser. Come back here when you’re done.</p>
        </div>
        <p className="onboarding-status" aria-live="polite">
          <Icon name="loaderCircle" size={16} className="spin" />
          Waiting for sign-in…
        </p>
        <div className="onboarding-stack onboarding-stack-tight">
          <button type="button" className="btn onboarding-btn" onClick={() => void signin.reopen()}>
            <Icon name="externalLink" size={15} />
            Open browser again
          </button>
          <button type="button" className="btn onboarding-btn ghost" onClick={signin.cancel}>
            Cancel
          </button>
        </div>
      </>
    );
    pane = 'Leave this window open — Lakar picks up the session as soon as the browser hands it back.';
  } else if (view === 'otp-sent') {
    const terminalIssue: OtpIssue | undefined =
      otpIssue?.kind === 'locked' || otpIssue?.kind === 'expired' || otpIssue?.kind === 'request-invalid' ? otpIssue : otpClockExpired ? { kind: 'expired' } : undefined;
    const issue = terminalIssue ?? otpIssue;
    const wrong = otpIssue?.kind === 'wrong' && terminalIssue === undefined;
    body = (
      <>
        <div className="onboarding-heading onboarding-heading-badge">
          <span className="onboarding-badge" aria-hidden="true">
            <Icon name="mailCheck" size={20} />
          </span>
          {title('Enter your code')}
          <div className="onboarding-sent-body">
            <p className="onboarding-tagline">Enter the 6-digit code sent to</p>
            <strong className="onboarding-address">{signin.sentTo}</strong>
          </div>
        </div>
        <OtpCodeInput
          resetKey={otpReset}
          error={wrong}
          verifying={signin.busy === 'otp' || redirecting}
          disabled={terminalIssue !== undefined || !online || redirecting}
          onEdit={() => {
            setOtpIssue(undefined);
            setCodeBanner(undefined);
            signin.setError(undefined);
          }}
          onSubmit={(code) => void verify(code)}
        />
        {redirecting ? (
          <p className="onboarding-hint" aria-live="polite">
            Signing you in…
          </p>
        ) : (
          signin.busy === 'otp' && (
            <p className="onboarding-hint" aria-live="polite">
              Verifying code…
            </p>
          )
        )}
        {issue && (
          <p className={wrong ? 'onboarding-hint danger' : 'onboarding-hint danger'} role="alert">
            {otpIssueText(issue)}
          </p>
        )}
        {!issue && (sendError ?? codeBanner) !== undefined && (
          <p className="onboarding-hint danger" role="alert">
            {sendError ?? codeBanner}
          </p>
        )}
        {terminalIssue ? (
          terminalIssue.kind === 'request-invalid' ? null : (
            <button type="button" className="btn primary onboarding-btn" disabled={!online || signin.busy !== undefined || resendIn > 0} onClick={() => void sendEmail(signin.sentTo, 'otp')}>
              Email me a new code
            </button>
          )
        ) : (
          <>
            <div className="onboarding-otp-meta">
              {/* Send time unknown (code screen opened from the web bootstrap) → no countdown. */}
              {lastSentAt > 0 && (
                <span className={`onboarding-otp-expiry${otpLeft < 60_000 ? ' warning' : ''}${otpLeft === 0 ? ' danger' : ''}`}>
                  {otpLeft === 0 ? 'Code expired' : `Code expires in ${mmss(otpLeft)}`}
                </span>
              )}
              <button type="button" className="text-btn" disabled={!online || signin.busy !== undefined || resendIn > 0} onClick={() => void sendEmail(signin.sentTo, 'otp')}>
                {resendIn > 0 ? `Resend in ${mmss(resendIn)}` : 'Resend code'}
              </button>
            </div>
            {rateLimitedSend && resendIn > RESEND_COOLDOWN_MS && <p className="onboarding-hint">The code you already have still works until it expires.</p>}
            <button
              type="button"
              className="text-btn onboarding-text-link"
              disabled={redirecting}
              onClick={() => {
                setOtpIssue(undefined);
                setCodeBanner(undefined);
                signin.setError(undefined);
                signin.setPhase('sent');
              }}
            >
              Use the link instead
            </button>
          </>
        )}
        <button type="button" className="btn onboarding-btn ghost" disabled={redirecting} onClick={useDifferentEmail}>
          Use a different email
        </button>
        {!online && <p className="onboarding-hint">{OFFLINE_SIGNIN_COPY}</p>}
      </>
    );
    pane = web
      ? 'The same email also has a link. Either one signs you in — using one retires the other.'
      : 'The same email also has a link. Either one signs in this copy of Lakar — using one retires the other.';
  } else if (view === 'sent') {
    body = (
      <>
        <div className="onboarding-heading onboarding-heading-badge">
          <span className="onboarding-badge" aria-hidden="true">
            <Icon name="mailCheck" size={20} />
          </span>
          {title('Check your email')}
          <div className="onboarding-sent-body">
            <p className="onboarding-tagline">We sent a sign-in link to</p>
            <strong className="onboarding-address">{signin.sentTo}</strong>
            <p className="onboarding-tagline">
              {web
                ? 'Open it on this device to finish signing in. The link expires in 15 minutes.'
                : 'Open it on this computer — the link signs in this copy of Lakar and expires in 15 minutes.'}
            </p>
          </div>
        </div>
        <div className="onboarding-stack onboarding-stack-tight">
          <button type="button" className="btn onboarding-btn" disabled={!online || resendIn > 0 || signin.busy !== undefined} onClick={() => void sendEmail(signin.sentTo, 'link')}>
            <Icon name="refresh" size={15} />
            {resendIn > 0 ? `Resend in ${mmss(resendIn)}` : 'Resend'}
          </button>
          <button
            type="button"
            className="text-btn onboarding-text-link"
            onClick={() => {
              signin.setError(undefined);
              signin.setPhase('otp-sent');
            }}
          >
            Enter a code instead
          </button>
          <button type="button" className="btn onboarding-btn ghost" onClick={useDifferentEmail}>
            Use a different email
          </button>
        </div>
        {sendError !== undefined && (
          <p className="onboarding-hint danger" role="alert">
            {sendError}
          </p>
        )}
        {rateLimitedSend && <p className="onboarding-hint">The code you already have still works until it expires.</p>}
        <p className="onboarding-hint">Not there? Check your spam or promotions folder.</p>
      </>
    );
    pane = 'One email, two ways in. Nothing to remember, nothing stored but the session.';
  } else if (view === 'success') {
    const u = successUser!;
    const name = u.name?.trim();
    body = (
      <>
        <div className="onboarding-heading onboarding-heading-badge">
          <span className="onboarding-badge success" aria-hidden="true">
            <Icon name="circleCheck" size={20} />
          </span>
          {title('You’re signed in')}
          {(name || u.email) && (
            <div className="onboarding-account">
              <span className="onboarding-avatar" aria-hidden="true">
                {initialsOf(u)}
              </span>
              <span className="onboarding-identity">
                <span className="onboarding-identity-name">{name || u.email}</span>
                {name && <span className="onboarding-identity-email">{u.email}</span>}
              </span>
            </div>
          )}
        </div>
        <button type="button" className="btn primary onboarding-btn" data-autofocus onClick={() => onDone('signedIn')}>
          Open Lakar
          <Icon name="arrowRight" size={15} />
        </button>
      </>
    );
    pane = web ? 'Your workspace is ready.' : 'Your workspace is ready. Files stay local; the cloud only carries sharing and rooms.';
  } else {
    // S1 `out`: provider + code-first email. The link stays available as a small text action — there are
    // no two equal buttons; the design deliberately steers to OTP as the default path.
    body = (
      <>
        <div className="onboarding-heading">
          {title('Welcome to Lakar')}
          <p className="onboarding-tagline">{tagline ?? (web ? WEB_TAGLINE : 'The design canvas your coding agents drive. Sign in once to get started.')}</p>
        </div>
        <div className="onboarding-providers">
          {oauth.map((p) => (
            <button key={p} type="button" className="btn onboarding-btn" disabled={!online || signin.busy !== undefined} onClick={() => void signin.start(p)}>
              <BrandIcon name={p} size={16} />
              {signin.busy === p ? 'Opening…' : p === 'google' ? 'Continue with Google' : 'Continue with GitHub'}
            </button>
          ))}
          {offered('email') && oauth.length > 0 && (
            <div className="onboarding-divider" role="separator">
              <span>or</span>
            </div>
          )}
          {offered('email') && (
            <form
              className="onboarding-email"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void sendEmail(email, 'otp');
              }}
            >
              <div className="onboarding-email-field">
                <label className="onboarding-email-input">
                  <Icon name="mail" size={15} />
                  <input
                    type="email"
                    aria-label="Email address"
                    aria-describedby="onboarding-email-hint"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setEmailError(undefined);
                    }}
                  />
                </label>
                <button type="submit" className="btn primary onboarding-email-send" disabled={!online || signin.busy !== undefined}>
                  {signin.busy === 'email' ? 'Sending…' : 'Send code'}
                  {signin.busy !== 'email' && <Icon name="arrowRight" size={14} />}
                </button>
              </div>
              <div className="onboarding-email-hintrow">
                <p id="onboarding-email-hint" className={formError ? 'onboarding-hint danger' : 'onboarding-hint'} role={formError ? 'alert' : undefined}>
                  {formError ?? 'We’ll email you a 6-digit code — no password needed.'}
                </p>
                <button type="button" className="text-btn" disabled={!online || signin.busy !== undefined} onClick={() => void sendEmail(email, 'link')}>
                  Email me a link instead
                </button>
              </div>
              {!online && (
                <p className="onboarding-hint" role="note">
                  {OFFLINE_SIGNIN_COPY}
                </p>
              )}
            </form>
          )}
        </div>
      </>
    );
    pane = web ? (
      <ul className="onboarding-benefits">
        <li>
          <span className="onboarding-benefit-icon" aria-hidden="true">
            <Icon name="plug" size={14} />
          </span>
          Agents connect over MCP — nothing to install.
        </li>
        <li>
          <span className="onboarding-benefit-icon" aria-hidden="true">
            <Icon name="cloud" size={14} />
          </span>
          Your files live in your Lakar workspace, in any browser.
        </li>
        <li>
          <span className="onboarding-benefit-icon" aria-hidden="true">
            <Icon name="link" size={14} />
          </span>
          Share designs by link — viewers never need an account.
        </li>
      </ul>
    ) : (
      <ul className="onboarding-benefits">
        <li>
          <span className="onboarding-benefit-icon" aria-hidden="true">
            <Icon name="link" size={14} />
          </span>
          Share snapshots by link — viewers never need an account.
        </li>
        <li>
          <span className="onboarding-benefit-icon" aria-hidden="true">
            <Icon name="radio" size={14} />
          </span>
          Review designs live with others in rooms.
        </li>
        <li>
          <span className="onboarding-benefit-icon" aria-hidden="true">
            <Icon name="shieldCheck" size={14} />
          </span>
          Your files stay on this device.
        </li>
      </ul>
    );
  }

  return <SignInShell pane={pane}>{body}</SignInShell>;
}
