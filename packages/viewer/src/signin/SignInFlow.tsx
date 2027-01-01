// Komponen inti alur sign-in (spec-first-run-signin + spec-signin-otp-choice, dipisah untuk AD-C10): seluruh
// render/state gate tanpa daemon/SSE. `OnboardingGate` (desktop) membungkusnya dengan backend daemon +
// langganan SSE `auth`; bundle login web (`src/login/`) memakainya dengan backend endpoint JSON api.
// Alur email bersifat code-first: satu email service membawa OTP 6 digit DAN magic link; layar
// `otp-sent`/`sent` hanya dua cara memakai email yang sama, jadi berpindah "Use the link instead"/
// "Enter a code instead" tidak pernah mengirim ulang. Varian `desktop` = markup & copy gate lama persis;
// varian `web` = copy cloud, tanpa layar waiting (backend navigasi tab yang sama), OTP sukses → redirect.
import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { CloudUser } from '../api';
import { GATE_ERRORS, OFFLINE_SIGNIN_COPY, gateErrorText, initialsOf, isRateLimited, isRequestInvalid, otpIssueOf, otpIssueText, webGateErrorText, type OtpIssue } from '../cloudAuth';
import { BrandIcon, Icon } from '../icons';
import { OtpCodeInput } from '../OtpCodeInput';
import type { SignInBackend, SignInVariant } from './backend';
import { SignInShell } from './SignInShell';
import { useNow, useOnline } from './timeHooks';
import { useSignInFlow } from './useSignInFlow';

/** Gate hanya tertutup oleh sign-in — tanpa jalur skip/offline. */
export type GateDoneReason = 'signedIn';

/** Kait sign-in yang selesai di luar komponen (SSE `auth` desktop). */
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
  /** Provider yang diiklankan service; `undefined` = service tak menjawab, `[]` = belum ada metode. */
  providers: readonly string[] | undefined;
  onDone: (reason: GateDoneReason) => void;
  /** Muat ulang daftar provider (Try again di S4). */
  onRetry: () => void;
  backend: SignInBackend;
  variant?: SignInVariant;
  /** Pemetaan error → copy (default: `webGateErrorText` untuk web, `gateErrorText` untuk desktop). */
  formatError?: (e: unknown) => string;
  /** Isi awal input email (prefill bootstrap) — juga alamat layar kode bila `initialPhase:'otp-sent'`. */
  initialEmail?: string;
  /** Banner awal (kalimat Inggris dari server): baris hint form email, atau hint danger di layar kode. */
  initialError?: string;
  initialPhase?: 'out' | 'otp-sent';
  /** Pengganti tagline layar `out`. */
  tagline?: string;
  /** Langganan sign-in yang selesai di luar komponen; kembalikan fungsi berhenti berlangganan. */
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
  /** Banner awal di layar kode (bootstrap `view:'otp'` + `error`) — hilang saat ada interaksi baru. */
  const [codeBanner, setCodeBanner] = useState<string | undefined>(startsOnCode ? initialError : undefined);
  /** OTP benar di web: tab sedang berpindah ke redirect — input tetap nonaktif. */
  const [redirecting, setRedirecting] = useState(false);
  /** Waktu email terakhir benar-benar terkirim — dasar cooldown resend + expiry OTP 10 menit. */
  const [lastSentAt, setLastSentAt] = useState(0);
  const [resendLockedUntil, setResendLockedUntil] = useState(0);
  /** Rate limit kirim terakhir — desain meminta catatan bahwa kode lama masih berlaku. */
  const [rateLimitedSend, setRateLimitedSend] = useState(false);
  const [otpIssue, setOtpIssue] = useState<OtpIssue | undefined>(undefined);
  const [otpReset, setOtpReset] = useState(0);
  const ticking = successUser === undefined && (signin.phase === 'sent' || signin.phase === 'otp-sent');
  const now = useNow(ticking ? 1000 : 60_000);

  const offered = (p: 'google' | 'github' | 'email') => providers?.includes(p) ?? false;
  const oauth = OAUTH.filter(offered);
  const formError = emailError ?? signin.error;
  /** Web: kegagalan kirim ulang (mis. 410 REQUEST_EXPIRED) di layar kode/link harus terlihat; desktop tidak berubah. */
  const sendError = web ? signin.error : undefined;
  const view: GateView =
    successUser !== undefined ? 'success' : providers === undefined ? 'unreachable' : providers.length === 0 ? 'no-methods' : signin.phase;

  // Perpindahan state → fokus ke judul baru (pembaca layar mengumumkannya). Mount awal tidak
  // memindahkan fokus: halaman terbaca dari atas secara alami.
  const titleRef = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current) titleRef.current?.focus();
    else mounted.current = true;
  }, [view]);

  // Sign-in selesai di luar komponen (desktop: SSE `auth` jendela/tab mana pun → S5; penanda berubah di
  // jendela lain → tutup).
  useEffect(() => subscribeAuth?.({ signedIn: (u) => setSuccessUser(u), closed: () => onDone('signedIn') }), [subscribeAuth, onDone]);

  useEffect(() => {
    if (successUser === undefined) return;
    const t = setTimeout(() => onDone('signedIn'), SUCCESS_DELAY_MS);
    return () => clearTimeout(t);
  }, [successUser, onDone]);

  const resendIn = Math.max(0, resendLockedUntil - now);
  const otpLeft = Math.max(0, OTP_TTL_MS - (now - lastSentAt));
  const otpClockExpired = view === 'otp-sent' && lastSentAt > 0 && otpLeft === 0;

  /** Validasi + kirim email. Method hanya memilih layar awal; email yang dikirim service sama. */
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
      // Permintaan authorize ikut kedaluwarsa (mis. "Email me a new code" sesudah kode expired): issue
      // terminal di layar kode — pesan tetap tampil walau issue lain sedang ditampilkan.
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
      // SSE `auth` tetap menangani jendela lain; di jendela ini responsnya sendiri sudah final.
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
              {/* Waktu kirim tak diketahui (layar kode dibuka dari bootstrap web) → tanpa hitung mundur. */}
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
    // S1 `out`: provider + email code-first. Link tetap tersedia sebagai aksi teks kecil — tidak
    // ada dua tombol setara; desain sengaja mengarahkan OTP sebagai jalur default.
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
