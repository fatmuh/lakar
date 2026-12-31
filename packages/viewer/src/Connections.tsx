// Settings → Connections (desain `lakar-ui.pen` node e7hIme + section 11 "Install in an agent" story 8.11):
// "Connected agents" (sesi MCP dari stream aktivitas, Live/Idle), lalu "Install in an agent"
// — katalog 16 harness (spec-agent-install-acp, board `design/agent-install-acp.pen` di lakar-meta): logo produk,
// urutan terinstal → terdeteksi → tidak terdeteksi dengan header grup sticky, viewport scroll ber-fade tepi, dan
// "Other MCP client" sebagai footer tersemat. Baris memasang entri MCP `lakar` lewat `/viewer/connections/harnesses*`
// dengan backup `.bak` (Undo di toast memulihkannya). Dialog Confirm menampilkan pratinjau entri; "Set up
// manually" membuka Setup Card (pemilih harness + blok kode + Copy).
// Data dari `GET /viewer/connections` (URL lakard + entri MCP),
// `GET /viewer/connections/harnesses` (Rescan), dan `GET /viewer/events` (sesi).
// Workspace cloud (AD-C3, `/status` `cloud:true`): tanpa "Install in an agent" (tanpa request `/viewer/connections*`),
// tanpa Sign out lokal dan form sign-in — akun workspace dikelola web app: kartu Lakar Cloud memakai Sign out form POST
// `/auth/signout` dan link Sign in `/auth/signin` gateway (`CloudAccount.tsx`). Sebagai gantinya "Connect to AI" +
// "Personal access tokens" (AD-C8, `ConnectToAI.tsx`) memakai `/status` `mcpUrl`. Tile "Connected agents" memakai mark
// merek harness (`HarnessMark`).
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Select } from './Select';
import { activityHub, shortAgo } from './activity';
import { Toast, type ToastState } from './AddLayer';
import {
  api,
  errorText,
  type AuthStatus,
  type Connections as ConnectionsInfo,
  type HarnessInfo,
  type HarnessResult,
  type HarnessState,
  type McpServerConfig,
} from './api';
import { emitLocalSignOut, OFFLINE_SIGNIN_COPY, initialsOf, isRateLimited, otpIssueOf, otpIssueText, sessionExpired, type OtpIssue } from './cloudAuth';
import { useCloudSignIn } from './useCloudSignIn';
import { useCloudStatus } from './cloudWorkspace';
import { CloudSignInLink, CloudSignOutButton } from './CloudAccount';
import { ConnectToAI, PersonalTokens } from './ConnectToAI';
import { Menu, type Item } from './FileMenu';
import { isDesktop, openExternal } from './desktop';
import { HARNESSES, groupHarnesses, nonDefaultPort } from './harnesses';
import { HARNESS_LOGOS } from './harnessLogos';
import { useNow, useOnline, useRetry } from './hooks';
import { HarnessMark, Icon } from './icons';
import { OtpCodeInput } from './OtpCodeInput';
import { agentRows } from './live';
import { Modal } from './NewFileDialog';

/**
 * Salin teks: Clipboard API bila ada, selain itu textarea + `execCommand('copy')` (webview tanpa Clipboard API).
 * Gagal → melempar.
 */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // jatuh ke cara lama di bawah
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('clipboard tidak tersedia');
}

export function CopyButton({ text, label = 'Copy', className = '' }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await copyText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard tidak tersedia: teks tetap terlihat dan bisa diseleksi manual
    }
  };
  return (
    <button type="button" className={`btn small ${className}`} onClick={copy}>
      <Icon name={copied ? 'circleCheck' : 'copy'} size={13} />
      {copied ? 'Copied' : label}
    </button>
  );
}

// ---- Lakar Cloud (spec-cloud-auth story D): blok sign-in di Connections. ----

/** Pola email longgar untuk mengaktifkan tombol magic link (validasi penuh tetap di daemon/service). */
const EMAIL_OK = /^\S+@\S+\.\S+$/;

/** Label tombol OAuth per provider yang diiklankan. */
const OAUTH_LABEL: Record<'google' | 'github', string> = { google: 'Continue with Google', github: 'Continue with GitHub' };

/**
 * Kartu "Lakar Cloud" (story D): status sign-in + aksi per state —
 * `configured:false` → pesan env; signed-out → tombol provider yang diiklankan + form magic link;
 * `waiting` → menunggu callback browser; `sent` → link terkirim + Resend; signed-in → akun + Sign out.
 * Event SSE `auth` (sign-in/out dari callback browser atau jendela lain) memicu muat ulang status.
 * Alur OAuth/magic link dibagi lewat `useCloudSignIn` (spec-first-run-signin task C).
 * `cloud` (AD-C3): Sign out lokal dan form sign-in hanya bila `cloud === false`; workspace cloud → Sign out form POST
 * gateway / catatan web app + link Sign in gateway;
 * `/status` belum terjawab (undefined) + signed-out → skeleton (kontrol desktop tidak sempat berkedip).
 */
function CloudAuthCard({ cloud }: { cloud: boolean | undefined }) {
  const [status, setStatus] = useState<AuthStatus | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
  const [email, setEmail] = useState('');
  const [signingOut, setSigningOut] = useState(false);
  const { phase, busy, error, setError, sentTo, start, sendLink, sendCode, verifyOtp, cancel, reset, setPhase } = useCloudSignIn();
  const online = useOnline();
  const [otpIssue, setOtpIssue] = useState<OtpIssue | undefined>(undefined);
  const [otpReset, setOtpReset] = useState(0);
  const [lastSentAt, setLastSentAt] = useState(0);
  const [resendLockedUntil, setResendLockedUntil] = useState(0);

  const load = useCallback(() => {
    api.authStatus().then(
      (s) => {
        sessionExpired.noteStatus(s);
        setStatus(s);
        setLoadError(undefined);
      },
      (e) => setLoadError(errorText(e)),
    );
  }, []);
  // `load` mengembalikan Promise — effect callback harus sinkron, jadi dibungkus (bukan `useEffect(load, …)`).
  useEffect(() => {
    void load();
  }, [load]);
  useRetry(load);
  // SSE `auth` dari daemon: session dibuat/dihapus di luar UI ini (callback browser, jendela lain) → refresh.
  useEffect(
    () =>
      activityHub.listen({
        onEvent: (e) => {
          if (e.type === 'auth') load();
        },
      }),
    [load],
  );

  const signOut = async () => {
    if (busy || signingOut) return;
    setSigningOut(true);
    setError(undefined);
    try {
      await api.authLogout();
      emitLocalSignOut();
      reset();
      setEmail('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSigningOut(false);
      load();
    }
  };

  const now = useNow(phase === 'otp-sent' || phase === 'sent' ? 1000 : 60_000);
  const resendIn = Math.max(0, resendLockedUntil - now);
  const otpLeft = Math.max(0, 10 * 60_000 - (now - lastSentAt));
  const otpClockExpired = phase === 'otp-sent' && lastSentAt > 0 && otpLeft === 0;
  const mmss = (ms: number) => {
  const total = Math.ceil(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

  /** Kirim ulang dari kartu compact — method menentukan layar yang tetap ditampilkan. */
  const sendEmail = async (method: 'otp' | 'link') => {
    const r = method === 'otp' ? await sendCode(email) : await sendLink(email);
    if (r.ok) {
      const at = Date.now();
      setLastSentAt(at);
      setResendLockedUntil(at + 30_000);
      setOtpIssue(undefined);
      setOtpReset((n) => n + 1);
    } else if (isRateLimited(r.error)) {
      setResendLockedUntil(Date.now() + 60_000);
    }
  };

  const verify = async (code: string) => {
    setOtpIssue(undefined);
    const r = await verifyOtp(code);
    if (r.ok) return;
    const issue = otpIssueOf(r.error);
    setOtpIssue(issue);
    setError(otpIssueText(issue));
    if (issue.kind === 'locked' || issue.kind === 'expired') setOtpReset((n) => n + 1);
  };

  const providers = status?.providers;
  const offered = (p: 'google' | 'github' | 'email') => providers === undefined || providers.includes(p);
  // Hanya iklan kosong yang berarti "tanpa metode" — provider yang belum dikenal (forward-compat)
  // tetap dianggap ada, hanya belum ada tombolnya di versi ini.
  const noProviders = providers !== undefined && providers.length === 0;

  let body: ReactElement | undefined;
  let pill: ReactElement | undefined;
  let sub = 'account & sharing service';
  if (loadError !== undefined) {
    body = (
      <div className="conn-render error" role="alert">
        <Icon name="alert" size={14} />
        <span>{loadError}</span>
        <button type="button" className="btn small" onClick={load}>
          <Icon name="refresh" size={13} /> Try again
        </button>
      </div>
    );
    pill = <span className="status-pill error">Unreachable</span>;
  } else if (status === undefined) {
    body = (
      <div className="cloud-body" aria-busy="true">
        <div className="skeleton line" />
        <div className="skeleton line short" />
      </div>
    );
    pill = <span className="status-pill">Checking…</span>;
  } else if (!status.configured) {
    body = (
      <div className="cloud-empty" role="note">
        <Icon name="info" size={14} />
        <span>
          Lakar Cloud is disabled on this machine (<span className="mono">LAKAR_CLOUD_URL</span>=off). Clear that variable on lakard, then reload this page.
        </span>
      </div>
    );
    pill = <span className="status-pill muted">Not configured</span>;
    sub = 'not configured';
  } else if (status.signedIn && status.user) {
    const u = status.user;
    body = (
      <div className="cloud-user">
        <span className="cloud-avatar" aria-hidden="true">
          {initialsOf(u)}
        </span>
        <span className="cloud-user-info">
          <span className="cloud-user-title">
            <strong>{u.name?.trim() || u.email}</strong>
          </span>
          <span className="cloud-user-sub">{u.name?.trim() ? u.email : 'Signed in'}</span>
        </span>
        {cloud === false && (
          <button type="button" className="btn small" disabled={busy !== undefined || signingOut} onClick={() => void signOut()}>
            <Icon name="logOut" size={13} />
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        )}
        {/* Workspace cloud: sesi akun milik gateway web → form POST same-origin `/auth/signout`. */}
        {cloud === true && <CloudSignOutButton />}
      </div>
    );
  } else if (cloud === undefined) {
    body = (
      <div className="cloud-body" aria-busy="true">
        <div className="skeleton line" />
        <div className="skeleton line short" />
      </div>
    );
    pill = <span className="status-pill">Checking…</span>;
  } else if (cloud === true) {
    // Workspace cloud: sign-in lewat web app (runner menulis session akun), bukan browser lokal daemon.
    sub = status.host ?? 'configured';
    pill = <span className="status-pill muted">Signed out</span>;
    body = (
      <div className="cloud-body">
        <p className="cloud-note cloud-workspace-note" role="note">
          <Icon name="info" size={14} />
          This workspace uses the Lakar account you signed in with on the web. Reload the page if your account doesn’t appear.
        </p>
        <div>
          <CloudSignInLink />
        </div>
      </div>
    );
  } else {
    sub = status.host ?? 'configured';
    if (phase === 'waiting') {
      body = (
        <div className="cloud-body">
          <p className="cloud-note">
            <Icon name="loaderCircle" size={14} className="spin" />
            Waiting for sign-in in your browser…
          </p>
          <div>
            <button type="button" className="btn small" onClick={cancel}>
              Cancel
            </button>
          </div>
        </div>
      );
    } else if (phase === 'sent') {
      pill = <span className={`status-pill ${online ? 'info' : 'muted'}`}>{online ? 'Link sent' : 'Offline'}</span>;
      body = (
        <div className="cloud-body">
          <p className="cloud-note">
            <Icon name="mail" size={14} />
            Check your email — link sent to {sentTo}.
          </p>
          <div className="cloud-actions">
            <button type="button" className="btn small" disabled={!online || busy !== undefined || resendIn > 0} onClick={() => void sendEmail('link')}>
              {busy === 'email' ? 'Sending…' : resendIn > 0 ? `Resend in ${mmss(resendIn)}` : 'Resend'}
            </button>
            <button type="button" className="text-btn" onClick={() => setPhase('otp-sent')}>
              Enter a code instead
            </button>
            <button
              type="button"
              className="btn small"
              disabled={busy !== undefined}
              onClick={() => {
                setEmail(sentTo);
                cancel();
              }}
            >
              Use a different email
            </button>
          </div>
        </div>
      );
    } else if (phase === 'otp-sent') {
      const terminal = otpIssue?.kind === 'locked' || otpIssue?.kind === 'expired' || otpClockExpired;
      const wrong = otpIssue?.kind === 'wrong' && !terminal;
      pill = <span className={`status-pill ${online ? 'info' : 'muted'}`}>{online ? 'Code sent' : 'Offline'}</span>;
      body = (
        <div className="cloud-body">
          <p className="cloud-note">Enter the 6-digit code sent to {sentTo}</p>
          <div className="cloud-otp-row">
            <OtpCodeInput
              compact
              resetKey={otpReset}
              error={wrong}
              verifying={busy === 'otp'}
              disabled={terminal || !online}
              onEdit={() => setOtpIssue(undefined)}
              onSubmit={(code) => void verify(code)}
            />
            <span className={`cloud-otp-expiry${otpLeft < 60_000 ? ' warning' : ''}${otpLeft === 0 ? ' danger' : ''}`}>{otpLeft === 0 ? 'Expired' : mmss(otpLeft)}</span>
          </div>
          {busy === 'otp' && <p className="cloud-note">Verifying code…</p>}
          {terminal ? (
            <button type="button" className="btn small primary" disabled={!online || busy !== undefined || resendIn > 0} onClick={() => void sendEmail('otp')}>
              Email me a new code
            </button>
          ) : (
            <div className="cloud-actions">
              <button type="button" className="btn small" disabled={!online || busy !== undefined || resendIn > 0} onClick={() => void sendEmail('otp')}>
                {resendIn > 0 ? `Resend in ${mmss(resendIn)}` : 'Resend'}
              </button>
              <button type="button" className="text-btn" onClick={() => setPhase('sent')}>
                Use the link instead
              </button>
              <button
                type="button"
                className="btn small"
                disabled={busy !== undefined}
                onClick={() => {
                  setEmail(sentTo);
                  setOtpIssue(undefined);
                  cancel();
                }}
              >
                Use a different email
              </button>
            </div>
          )}
          {!online && <p className="cloud-note">{OFFLINE_SIGNIN_COPY}</p>}
        </div>
      );
    } else {
      pill = <span className={`status-pill ${online ? 'muted' : 'error'}`}>{online ? 'Signed out' : 'Offline'}</span>;
      body = (
        <div className="cloud-body">
          {noProviders ? (
            <p className="cloud-note">No sign-in methods are available on this service yet.</p>
          ) : (
            <>
              <div className="cloud-providers">
                {offered('google') && (
                  <button type="button" className="btn cloud-btn" disabled={!online || busy !== undefined} onClick={() => void start('google')}>
                    {busy === 'google' ? 'Opening…' : OAUTH_LABEL.google}
                  </button>
                )}
                {offered('github') && (
                  <button type="button" className="btn cloud-btn" disabled={!online || busy !== undefined} onClick={() => void start('github')}>
                    {busy === 'github' ? 'Opening…' : OAUTH_LABEL.github}
                  </button>
                )}
              </div>
              {offered('email') && (
                <form
                  className="cloud-email"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void sendEmail('otp');
                  }}
                >
                  <input
                    className="input"
                    type="email"
                    placeholder="you@example.com"
                    aria-label="Email address"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={!online || busy !== undefined}
                  />
                  <button type="submit" className="btn primary" disabled={!online || busy !== undefined || !EMAIL_OK.test(email.trim())}>
                    {busy === 'email' ? 'Sending…' : 'Email me a code'}
                  </button>
                  <button type="button" className="text-btn" disabled={!online || busy !== undefined || !EMAIL_OK.test(email.trim())} onClick={() => void sendEmail('link')}>
                    Prefer a link? Email me a link instead
                  </button>
                </form>
              )}
              {!online && <p className="cloud-note">{OFFLINE_SIGNIN_COPY}</p>}
            </>
          )}
        </div>
      );
    }
  }

  return (
    <section className="conn-section">
      <h2>Lakar Cloud</h2>
      <p>{cloud === true ? 'Your account shares snapshots and creates rooms. Guests never need one.' : 'Sign in to share snapshots and create rooms with your account. Guests never need one.'}</p>
      <div className="conn-card conn-cloud">
        {!(status?.signedIn && status.user) && (
          <div className="conn-daemon cloud-head">
            <span className="conn-daemon-icon">
              <Icon name="cloud" size={16} />
            </span>
            <div className="conn-daemon-text">
              <div className="conn-daemon-title">
                <strong>Lakar Cloud</strong>
                {pill}
              </div>
              <span className="conn-daemon-sub mono">{sub}</span>
            </div>
          </div>
        )}
        {body}
        {error && (
          <div className="conn-render error" role="alert">
            <Icon name="alert" size={14} />
            <span>{error}</span>
          </div>
        )}
      </div>
    </section>
  );
}

function lastCall(at: string | undefined, now: number): string {
  if (!at) return 'No calls yet';
  const ago = shortAgo(Date.parse(at), now);
  return ago === 'now' ? 'Last call just now' : `Last call ${ago} ago`;
}

/** "Connected agents" (desain "Agents Card"): sesi MCP yang dikenal lakard sejak mulai, Live dulu. */
function ConnectedAgents({ cloud }: { cloud: boolean | undefined }) {
  // Stream dibagi lewat `activityHub` (satu koneksi per jendela).
  const activity = useSyncExternalStore(activityHub.subscribeState, activityHub.getState);
  const now = useNow(10_000);
  const rows = useMemo(() => agentRows(activity, now), [activity, now]);
  return (
    <section className="conn-section">
      <h2>Connected agents</h2>
      <p>Harnesses currently talking to Lakar over MCP.</p>
      <div className="conn-card conn-agents">
        {rows.length === 0 ? (
          <div className="conn-agent empty">
            <span className="conn-agent-icon idle">
              <Icon name="plug" size={16} />
            </span>
            <span className="conn-agent-info">
              <span className="conn-agent-title">
                <strong>No agents yet</strong>
              </span>
              <span className="conn-agent-sub">{!activity.connected ? 'Waiting for lakard…' : cloud === true ? 'Connect an AI agent to this workspace to see it here.' : 'Install Lakar in a harness below to connect one.'}</span>
            </span>
          </div>
        ) : (
          rows.map((r) => (
            <div key={r.id} className="conn-agent">
              <span className={`conn-agent-icon ${r.color}`}>
                <HarnessMark client={r.client} size={16} />
              </span>
              <span className="conn-agent-info">
                <span className="conn-agent-title">
                  <strong>{r.label}</strong>
                  <span className={`conn-agent-status${r.live ? ` live ${r.color}` : ''}`}>
                    <i />
                    {r.live ? 'Live' : 'Idle'}
                  </span>
                </span>
                <span className="conn-agent-sub">
                  {r.live
                    ? `Session ${r.id.slice(0, 4)} · ${r.executes} execute${r.executes === 1 ? '' : 's'}${r.activeSlug ? ` · open: ${r.activeSlug}` : ''}`
                    : `${lastCall(r.lastAt, now)} · ${r.executes} execute${r.executes === 1 ? '' : 's'}`}
                </span>
              </span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

/** Kartu snippet config per harness (dipakai dialog Manual setup). Pemilih harness = `Select` (17 entri). */
function SetupCard({ mcp, url, initial, paths }: { mcp: McpServerConfig | null; url: string; initial?: string; paths?: ReadonlyMap<string, string> }) {
  const [id, setId] = useState(initial && HARNESS_BY_ID.has(initial) ? initial : HARNESSES[0]!.id);
  const harness = HARNESS_BY_ID.get(id) ?? HARNESSES[0]!;
  const snippet = mcp ? harness.snippet(mcp) : '';
  const port = nonDefaultPort(url);
  return (
    <div className="conn-card conn-code-card">
      <div className="conn-harness-pick">
        <Select value={harness.id} aria-label="Harness" onChange={setId} options={HARNESSES.map((h) => ({ value: h.id, label: h.label }))} />
      </div>
      {mcp ? (
        <>
          <div className="conn-code-head">
            <Icon name="file" size={14} />
            <span className="mono conn-code-file">{paths?.get(harness.id) ?? harness.file}</span>
            <CopyButton text={snippet} />
          </div>
          <pre className="conn-code" role="region" aria-label={`${harness.label} config`}>
            <code>{snippet}</code>
          </pre>
          {port !== null && (
            <p className="conn-note">
              <Icon name="info" size={13} />
              lakard is on port {port}, not the default 7466. This config points there; copy it again if the port changes.
            </p>
          )}
        </>
      ) : (
        <div className="conn-render error" role="alert">
          <Icon name="alert" size={14} />
          <span>MCP server entry not found. Run pnpm build, or set LAKAR_MCP_ENTRY to the path of packages/mcp/dist/main.js.</span>
        </div>
      )}
    </div>
  );
}

/** Baris hasil scan + overlay klien (`failed`/`justInstalled` dari hasil POST; `state` GET tak pernah `failed`). */
type HarnessRow = Omit<HarnessInfo, 'state'> & { state: HarnessState | 'failed'; message?: string; justInstalled?: boolean };

const HARNESS_BY_ID = new Map(HARNESSES.map((h) => [h.id, h]));

const baseName = (path: string | null): string => (path ?? 'config').split(/[\\/]/).pop() ?? 'config';

/** Dialog Confirm (desain "Install · Confirm", salinan pola dialog Import from URL): file, "Adds N lines", pratinjau, catatan backup+restart. */
function ConfirmInstallDialog({ row, onStart, onDone, onClose }: { row: HarnessRow; onStart: () => void; onDone: (res: HarnessResult) => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const install = async () => {
    if (busy) return;
    setBusy(true);
    onStart();
    try {
      onDone(await api.installHarness(row.id));
    } catch (e) {
      onDone({ id: row.id, state: 'failed', message: errorText(e) });
    }
  };
  return (
    <Modal label={`Install in ${row.label}`} onClose={onClose} className="small">
      <div className="modal-text">
        <h2>Install in {row.label}</h2>
        <p>{row.configExists === false ? 'Lakar creates this config file with its MCP server entry.' : 'Lakar adds its MCP server entry to this config file.'}</p>
      </div>
      <div className="conn-confirm-file">
        <Icon name="file" size={14} />
        <span className="mono conn-confirm-path">{row.configPath}</span>
        {row.linesAdded > 0 && <span className="conn-lines">Adds {row.linesAdded} lines</span>}
      </div>
      {row.preview ? (
        <pre className="conn-code">
          <code>{row.preview}</code>
        </pre>
      ) : (
        <div className="conn-render error" role="alert">
          <Icon name="alert" size={14} />
          <span>MCP server entry not found. Run pnpm build, or set LAKAR_MCP_ENTRY to the path of packages/mcp/dist/main.js.</span>
        </div>
      )}
      <p className="conn-note">
        <Icon name="info" size={13} />
        {row.configExists === false ? (
          <>No backup is needed for a new file. Restart {row.label} to connect.</>
        ) : (
          <>
            A backup is saved as <span className="mono">{baseName(row.configPath)}.bak</span> first. Restart {row.label} to connect.
          </>
        )}
      </p>
      <div className="modal-buttons">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" data-autofocus className="btn primary" disabled={!row.preview || busy} onClick={() => void install()}>
          {busy ? 'Installing…' : 'Install'}
        </button>
      </div>
    </Modal>
  );
}

/** Dialog Manual setup: Setup Card (fallback salin config), terbuka pada harness baris pemanggilnya. */
function ManualSetupDialog({ mcp, url, initial, paths, onClose }: { mcp: McpServerConfig | null; url: string | undefined; initial?: string; paths?: ReadonlyMap<string, string>; onClose: () => void }) {
  return (
    <Modal label="Manual setup" onClose={onClose} className="manual-setup">
      <div className="modal-text">
        <h2>Manual setup</h2>
        <p>Add Lakar's MCP server to your harness config yourself. Same entry the Install button writes.</p>
      </div>
      <SetupCard mcp={mcp} url={url ?? location.origin} {...(initial ? { initial } : {})} {...(paths ? { paths } : {})} />
      <div className="modal-buttons">
        <button type="button" data-autofocus className="btn" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}

/** Tile logo 36×36 (board pe7T3): logo produk 20px, mark monokrom dua varian tema; `other` = ikon plug. */
export function HarnessLogoTile({ id, dim }: { id: string; dim?: boolean }) {
  const logo = HARNESS_LOGOS[id];
  return (
    <span className={`conn-install-icon${dim ? ' dim' : ''}`} aria-hidden="true">
      {!logo ? (
        <Icon name={id === 'other' ? 'plug' : 'squareTerminal'} size={16} />
      ) : 'src' in logo ? (
        <img className="conn-logo" src={logo.src} alt="" width={20} height={20} draggable={false} />
      ) : (
        <>
          <img className="conn-logo on-dark" src={logo.dark} alt="" width={20} height={20} draggable={false} />
          <img className="conn-logo on-light" src={logo.light} alt="" width={20} height={20} draggable={false} />
        </>
      )}
    </span>
  );
}

/** Path config satu baris dengan elipsis di tengah: direktori terpotong, nama file selalu tampil; path penuh di tooltip. */
function ConfigPath({ path, note }: { path: string; note?: string }) {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1;
  return (
    <span className="conn-path" title={path}>
      <span className="conn-path-dir mono">{path.slice(0, cut)}</span>
      <span className="conn-path-file mono">{path.slice(cut)}</span>
      {note && <span className="conn-path-note">{note}</span>}
    </span>
  );
}

/** Buka halaman produk: browser → tab baru (perilaku `<a>` bawaan); desktop → opener Tauri (window.open no-op). */
const openProductPage = (e: ReactMouseEvent<HTMLAnchorElement>) => {
  if (!isDesktop()) return;
  e.preventDefault();
  void openExternal(e.currentTarget.href);
};

/** Urutan id per kelompok (dihitung saat muat + Rescan saja; install/remove memperbarui baris di tempat). */
type Order = { detected: string[]; notDetected: string[] };

/**
 * Viewport scroll daftar (board 02): tinggi maks `min(480px, 100vh − 320px)`, fade tepi 24px hanya ke arah
 * yang masih bisa discroll. Fade atas diletakkan di bawah header grup sticky (28px) bila header tampil.
 */
function ScrollList({ children, headers }: { children: ReactNode; headers: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ top: false, bottom: false });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const top = el.scrollTop > 0;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    setFade((f) => (f.top === top && f.bottom === bottom ? f : { top, bottom }));
  }, []);
  useLayoutEffect(measure);
  useEffect(() => {
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);
  return (
    <div className={`conn-install-viewport${headers ? ' has-headers' : ''}`}>
      <div ref={ref} className="conn-install-scroll" onScroll={measure}>
        {children}
      </div>
      <span className={`conn-fade top${fade.top ? ' on' : ''}`} aria-hidden="true" />
      <span className={`conn-fade bottom${fade.bottom ? ' on' : ''}`} aria-hidden="true" />
    </div>
  );
}

/** "Install in an agent" (board 01–04 `design/agent-install-acp.pen`): katalog harness ter-scroll + footer Other. */
function InstallAgents({ mcp, url }: { mcp: McpServerConfig | null | undefined; url: string | undefined }) {
  const [rows, setRows] = useState<HarnessRow[] | undefined>(undefined);
  const [order, setOrder] = useState<Order | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState<string | undefined>(undefined);
  const [scanning, setScanning] = useState(false);
  const [confirm, setConfirm] = useState<HarnessRow | undefined>(undefined);
  const [manual, setManual] = useState<{ id?: string } | undefined>(undefined);
  const [menuAt, setMenuAt] = useState<{ id: string; x: number; y: number } | undefined>(undefined);
  const [toast, setToast] = useState<ToastState | undefined>(undefined);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [showAll, setShowAll] = useState(false);

  const scan = useCallback(() => {
    setScanning(true);
    api.harnesses().then(
      (hs) => {
        const g = groupHarnesses(hs);
        setRows(hs);
        setOrder({ detected: g.detected.map((r) => r.id), notDetected: g.notDetected.map((r) => r.id) });
        setLoadFailed(undefined);
        setScanning(false);
      },
      (e) => {
        setLoadFailed(errorText(e));
        setScanning(false);
      },
    );
  }, []);
  useEffect(scan, [scan]);
  useRetry(scan);

  const patch = (id: string, p: Partial<HarnessRow>) => setRows((rs) => rs?.map((r) => (r.id === id ? { ...r, ...p } : r)));

  const applyResult = (res: HarnessResult) => {
    setConfirm(undefined);
    setBusy(undefined);
    if (res.state === 'installed') {
      patch(res.id, { state: 'installed', installed: true, matches: true, configExists: true, justInstalled: true, message: undefined });
      const label = rows?.find((r) => r.id === res.id)?.label ?? res.id;
      setToast({ kind: 'info', message: `Installed in ${label}`, action: { label: 'Undo', run: () => void undo(res.id) } });
    } else {
      patch(res.id, { state: 'failed', message: res.message ?? 'Install failed' });
    }
  };

  /** Undo toast: pulihkan `.bak` lalu Rescan (state berubah menurut daemon). */
  const undo = async (id: string) => {
    setToast(undefined);
    try {
      const res = await api.revertHarness(id);
      if (res.restored) {
        scan();
        setToast({ kind: 'info', message: 'Previous config restored' });
      } else {
        setToast({ kind: 'error', message: 'No backup to restore' });
      }
    } catch (e) {
      setToast({ kind: 'error', message: errorText(e) });
    }
  };

  const uninstall = async (r: HarnessRow) => {
    setBusy(r.id);
    try {
      const res = await api.uninstallHarness(r.id);
      if (res.state === 'failed') {
        patch(r.id, { state: 'failed', message: res.message ?? 'Remove failed' });
      } else {
        patch(r.id, { state: 'not-installed', installed: false, matches: false, justInstalled: false });
        setToast({ kind: 'info', message: `Removed from ${r.label}`, action: { label: 'Undo', run: () => void undo(r.id) } });
      }
    } catch (e) {
      patch(r.id, { state: 'failed', message: errorText(e) });
    } finally {
      setBusy(undefined);
    }
  };

  const reveal = async (r: HarnessRow) => {
    try {
      const res = await api.revealHarness(r.id);
      if (!res.opened) setToast({ kind: 'error', message: 'Config file not found' });
    } catch (e) {
      setToast({ kind: 'error', message: errorText(e) });
    }
  };

  /** "Try again" di baris Failed: langsung install ulang tanpa dialog Confirm. */
  const retryInstall = async (r: HarnessRow) => {
    setBusy(r.id);
    try {
      const res = await api.installHarness(r.id);
      if (res.state === 'failed') patch(res.id, { state: 'failed', message: res.message ?? 'Install failed' });
      else applyResult(res);
    } catch (e) {
      patch(r.id, { state: 'failed', message: errorText(e) });
    } finally {
      setBusy(undefined);
    }
  };

  const pill = (r: HarnessRow) =>
    r.state === 'installed' ? (
      <span className="status-pill ok">Installed</span>
    ) : r.state === 'failed' ? (
      <span className="status-pill error">Failed</span>
    ) : r.state === 'not-found' ? (
      <span className="status-pill muted">Not found</span>
    ) : r.state === 'not-installed' ? (
      <span className="status-pill">Not installed</span>
    ) : null;

  const detail = (r: HarnessRow) => {
    if (r.state === 'failed') return `${r.message ?? 'Install failed'}. Nothing was changed.`;
    if (r.state === 'manual') return 'Any MCP-compatible client';
    if (r.justInstalled) return `Added just now · restart ${r.label} to connect`;
    if (!r.configPath) return null;
    // configExists tidak ada (daemon lama) → anggap file ada (tanpa catatan "will be created").
    const willCreate = r.state === 'not-installed' && r.configExists === false;
    return <ConfigPath path={r.configPath} {...(willCreate ? { note: ' · will be created' } : {})} />;
  };

  const actions = (r: HarnessRow) => {
    const isBusy = busy === r.id;
    if (r.state === 'not-found') {
      const homepage = HARNESS_BY_ID.get(r.id)?.homepage;
      return homepage ? (
        <a className="btn small conn-get" href={homepage} target="_blank" rel="noopener noreferrer" onClick={openProductPage}>
          Get {r.label}
          <Icon name="arrowUpRight" size={12} />
        </a>
      ) : (
        <button type="button" className="btn small" disabled title={`Install ${r.label} on this computer, then Rescan.`}>
          Install
        </button>
      );
    }
    if (r.state === 'installed') {
      return (
        <>
          <button type="button" className="btn small" disabled={isBusy} onClick={() => setConfirm(r)}>
            Reinstall
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={`${r.label} actions`}
            aria-haspopup="menu"
            onClick={(e) => {
              const b = e.currentTarget.getBoundingClientRect();
              setMenuAt({ id: r.id, x: b.right - 232, y: b.bottom + 4 });
            }}
          >
            <Icon name="ellipsis" size={16} />
          </button>
        </>
      );
    }
    if (r.state === 'failed') {
      return (
        <>
          <button type="button" className="btn small" onClick={() => setManual({ id: r.id })}>
            Set up manually
          </button>
          <button type="button" className="btn small" disabled={isBusy} onClick={() => void retryInstall(r)}>
            {isBusy ? 'Installing…' : 'Try again'}
          </button>
        </>
      );
    }
    if (r.state === 'manual') {
      return (
        <button type="button" className="btn small" onClick={() => setManual({})}>
          Set up manually
        </button>
      );
    }
    return (
      <button type="button" className="btn primary small" disabled={isBusy} onClick={() => setConfirm(r)}>
        {isBusy ? 'Installing…' : 'Install'}
      </button>
    );
  };

  const renderRow = (r: HarnessRow) => (
    <div key={r.id} className={`conn-install${r.state === 'failed' ? ' failed' : ''}${r.state === 'not-found' ? ' not-found' : ''}`} data-harness={r.id}>
      <HarnessLogoTile id={r.id} dim={r.state === 'not-found'} />
      <span className="conn-install-info">
        <span className="conn-install-title">
          <strong>{r.label}</strong>
          {pill(r)}
        </span>
        <span className={`conn-install-sub${r.state === 'failed' ? ' danger' : ''}`}>{detail(r)}</span>
      </span>
      <span className="conn-install-actions">{actions(r)}</span>
    </div>
  );

  const groupHead = (label: string, n: number) => (
    <div className="conn-group-head" role="heading" aria-level={3}>
      {label} <span className="mono">{n}</span>
    </div>
  );

  const menuRow = menuAt ? rows?.find((r) => r.id === menuAt.id) : undefined;
  const moreItems = (r: HarnessRow): Item[] => [
    {
      label: 'Open config file',
      icon: 'externalLink',
      run: () => {
        setMenuAt(undefined);
        void reveal(r);
      },
    },
    {
      label: 'Remove',
      icon: 'trash',
      danger: true,
      separator: true,
      run: () => {
        setMenuAt(undefined);
        void uninstall(r);
      },
    },
  ];

  const byId = new Map((rows ?? []).map((r) => [r.id, r]));
  const pick = (ids: readonly string[]) => ids.map((id) => byId.get(id)).filter((r): r is HarnessRow => r !== undefined);
  const detected = order ? pick(order.detected) : [];
  const notDetected = order ? pick(order.notDetected) : [];
  const other: HarnessRow = byId.get('other') ?? {
    id: 'other',
    label: 'Other MCP client',
    state: 'manual',
    configPath: null,
    detected: false,
    installed: false,
    matches: false,
    format: 'manual',
    preview: null,
    linesAdded: 0,
  };
  const paths = new Map((rows ?? []).filter((r) => r.configPath).map((r) => [r.id, r.configPath!]));

  let list: ReactElement;
  if (rows === undefined) {
    // Muat pertama: baris skeleton (Rescan berikutnya mempertahankan baris dan memutar ikon).
    list = (
      <div className="conn-install-skeletons" aria-busy="true" aria-label="Loading harnesses">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="conn-install skeleton-row">
            <span className="skeleton conn-install-icon" />
            <span className="conn-install-info">
              <span className="skeleton line" />
              <span className="skeleton line short" />
            </span>
          </div>
        ))}
      </div>
    );
  } else if (detected.length === 0) {
    // Tidak ada harness terdeteksi (board 04): ajakan Rescan + daftar dukungan bisa dibuka.
    list = (
      <>
        <div className="conn-install-empty">
          <strong>No agents found on this computer</strong>
          <p>Lakar looks for {notDetected.length} supported harnesses. Install one and Rescan, or connect any MCP client manually.</p>
          <div className="conn-install-empty-actions">
            <button type="button" className="btn small" onClick={scan}>
              <Icon name="refresh" size={13} className={scanning ? 'spin' : undefined} /> Rescan
            </button>
            <button type="button" className="btn small ghost" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Hide supported harnesses' : 'Show supported harnesses'} <span className="mono conn-count">{notDetected.length}</span>
            </button>
          </div>
        </div>
        {showAll && notDetected.length > 0 && <ScrollList headers={false}>{notDetected.map(renderRow)}</ScrollList>}
      </>
    );
  } else {
    const headers = notDetected.length > 0;
    list = (
      <ScrollList headers={headers}>
        {headers && groupHead('Detected', detected.length)}
        <div className="conn-install-group">{detected.map(renderRow)}</div>
        {headers && groupHead('Not detected', notDetected.length)}
        {headers && <div className="conn-install-group">{notDetected.map(renderRow)}</div>}
      </ScrollList>
    );
  }

  return (
    <section className="conn-section">
      <div className="conn-section-head">
        <h2>Install in an agent</h2>
        <button type="button" className="btn small" aria-busy={scanning || undefined} onClick={scan}>
          <Icon name="refresh" size={13} className={scanning && rows !== undefined ? 'spin' : undefined} /> Rescan
        </button>
      </div>
      <p>Register Lakar's stdio MCP server in a harness on this computer. The harness talks to lakard over HTTP.</p>
      {loadFailed && (
        <div className="conn-render error" role="alert">
          <Icon name="alert" size={14} />
          <span>Couldn't load harnesses: {loadFailed}</span>
          <button type="button" className="btn small" onClick={scan}>
            <Icon name="refresh" size={13} /> Try again
          </button>
        </div>
      )}
      <div className="conn-card conn-installs">
        {/* Gagal muat tanpa data sebelumnya: hanya footer Other yang tersisa (tetap bisa dipakai). */}
        {!(loadFailed && rows === undefined) && list}
        <div className="conn-install-footer">{renderRow(other)}</div>
      </div>
      {confirm && <ConfirmInstallDialog row={confirm} onStart={() => setBusy(confirm.id)} onDone={applyResult} onClose={() => setConfirm(undefined)} />}
      {manual && <ManualSetupDialog mcp={mcp ?? null} url={url} paths={paths} {...(manual.id ? { initial: manual.id } : {})} onClose={() => setManual(undefined)} />}
      {menuAt && menuRow && <Menu x={menuAt.x} y={menuAt.y} items={moreItems(menuRow)} onClose={() => setMenuAt(undefined)} />}
      {toast && <Toast toast={toast} onClose={() => setToast(undefined)} />}
    </section>
  );
}

export function Connections() {
  const [info, setInfo] = useState<ConnectionsInfo | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  // Workspace cloud (AD-C3): bagian install dan `/viewer/connections*` baru dimuat setelah `/status` bilang bukan cloud.
  const cloudStatus = useCloudStatus();
  const cloud = cloudStatus?.cloud;

  const load = useCallback(() => {
    if (cloud !== false) return;
    setError(undefined);
    api.connections().then(setInfo, (e) => setError(errorText(e)));
  }, [cloud]);
  useEffect(load, [load]);
  useRetry(load);

  return (
    <div className="connections">
      <CloudAuthCard cloud={cloud} />

      <ConnectedAgents cloud={cloud} />

      {error && (
        <div className="conn-render error" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
          <button type="button" className="btn small" onClick={load}>
            <Icon name="refresh" size={13} /> Try again
          </button>
        </div>
      )}

      {cloud === true && <ConnectToAI mcpUrl={cloudStatus?.mcpUrl} />}
      {cloud === true && <PersonalTokens />}

      {cloud === false && <InstallAgents mcp={info?.mcp} url={info?.url} />}
    </div>
  );
}
