// Share dialog (plan-share-link-ui, mockup KxNaI): the document's active shares through the daemon proxy
// (`api.*Share`), link field + Copy, permission toggles (view always on), Expires select 7/30/90/Never,
// "Update snapshot" (re-render + PUT; URL & comments stay), footer "Only people with the link can open it".
// Cloud env not set in lakard → only the "not configured" message (no actions); cloud configured
// but not signed in (spec-cloud-auth story D) → "Sign in to create share links" CTA (OAuth directly
// here, other providers → Settings → Connections). The SSE `auth` event refreshes that phase.
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { activityHub } from './activity';
import { api, ApiError, errorText, type AuthStatus, type ShareLink, type ShareList } from './api';
import { useDocName } from './docNames';
import { CONNECTIONS_HASH } from './files';
import { Icon, type IconName } from './icons';
import { Modal } from './NewFileDialog';
import { Select } from './Select';
import { useCloudSignIn } from './useCloudSignIn';
import { useCloudWorkspace } from './cloudWorkspace';
import { ShareTabs, type ShareTab } from './CollabShareDialog';

type Phase = 'loading' | 'creating' | 'ready' | 'unconfigured' | 'signin';

/** Short age for the link row ("2 min ago"). */
function ageOf(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} days ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
function fmtTime(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  return sameDay ? `today, ${time}` : `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}
/** Summarise permissions as text "View, comment, download". */
function permText(s: ShareLink): string {
  const parts = ['View'];
  if (s.permissions.comment) parts.push('comment');
  if (s.permissions.download) parts.push('download');
  return parts.join(', ');
}
/** Permission icons shown on an Active links row. */
function permIcons(s: ShareLink): IconName[] {
  const icons: IconName[] = ['eye'];
  if (s.permissions.comment) icons.push('messageCircle');
  if (s.permissions.download) icons.push('download');
  return icons;
}
/** Short display URL (host + /s/token) — the full token stays in href/copy. */
function shortUrl(url: string): string {
  return url.replace(/^https?:\/\//, '');
}
const EXPIRE_OPTIONS = [
  { id: '7', label: '7 days' },
  { id: '30', label: '30 days' },
  { id: '90', label: '90 days' },
  { id: 'never', label: 'Never' },
] as const;
type ExpireId = (typeof EXPIRE_OPTIONS)[number]['id'];
/** Map the expiry ISO to the nearest select bucket (arbitrary values from another PATCH stay readable). */
function expireBucket(expiresAt: string | null): ExpireId {
  if (expiresAt === null) return 'never';
  const days = (new Date(expiresAt).getTime() - Date.now()) / 86_400_000;
  if (days <= 15) return '7';
  if (days <= 60) return '30';
  return '90';
}
function expired(s: ShareLink): boolean {
  return s.expiresAt !== null && new Date(s.expiresAt).getTime() <= Date.now();
}

/**
 * Credential error from a service call through lakard: 401/UNAUTHORIZED directly, or EXPORT_FAILED
 * whose message/hint are clearly about auth (the share proxy maps a service 401 → EXPORT_FAILED with a
 * LAKAR_CLOUD_KEY / "sign in" hint). Other errors (service down, broken response) are not about sign-in.
 */
function isAuthError(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  if (e.status === 401 || e.code === 'UNAUTHORIZED') return true;
  return e.code === 'EXPORT_FAILED' && /auth|cloud_key|sign.?in/i.test(`${e.message} ${e.hint}`);
}

function PermToggle({ on, disabled, label, onChange }: { on: boolean; disabled?: boolean; label: string; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`switch${on ? ' on' : ''}`} onClick={() => onChange(!on)}>
      <i />
    </button>
  );
}

export function ShareDialog({ slug, onClose, onTab }: { slug: string; onClose: () => void; /** Top tabs (Collaborate / Snapshot link); without it the dialog looks as before. */ onTab?: (t: ShareTab) => void }): ReactElement {
  const tabs = onTab ? <ShareTabs tab="snapshot" onChange={onTab} /> : null;
  const docName = useDocName(slug);
  // Cloud workspace (AD-C3): sign-in through the web app, so the `signin` phase has no sign-in CTA (auth route → 501).
  const cloud = useCloudWorkspace();
  const [phase, setPhase] = useState<Phase>('loading');
  const [list, setList] = useState<ShareList>({ configured: false, shares: [] });
  const [auth, setAuth] = useState<AuthStatus | undefined>(undefined); // undefined = no route/old daemon
  const [active, setActive] = useState<string | undefined>(undefined); // token "this link"
  const [busy, setBusy] = useState<string | undefined>(undefined); // 'create' | 'refresh' | token
  const [error, setError] = useState<string | undefined>(undefined);
  const [copied, setCopied] = useState<string | undefined>(undefined);
  const [confirmRevoke, setConfirmRevoke] = useState<string | undefined>(undefined);
  const [justUpdated, setJustUpdated] = useState(false);
  // The OAuth flow is shared through `useCloudSignIn` (spec-first-run-signin task C); `phase==='waiting'` = waiting for SSE `auth`.
  const signin = useCloudSignIn();
  const waiting = signin.phase === 'waiting';
  const setWaiting = (v: boolean) => {
    if (!v) signin.cancel();
  };
  const signinError = signin.error;
  const [chooser, setChooser] = useState(false); // inline provider chooser (more than 1 OAuth provider advertised)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const updatedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** `false` after unmount — used by both mount boot and SSE boot. */
  const alive = useRef(true);
  /** Rises per boot; only the latest boot applies its result (mount ↔ SSE `auth` race). */
  const bootGen = useRef(0);
  useEffect(
    () => () => {
      clearTimeout(copyTimer.current);
      clearTimeout(updatedTimer.current);
    },
    [],
  );

  const load = async (keepActive = true): Promise<boolean> => {
    // Reload the list → the "updated just now" label expires with the old data.
    setJustUpdated(false);
    try {
      const l = await api.listShares(slug);
      setList(l);
      if (!l.configured) {
        setPhase('unconfigured');
        return false;
      }
      setActive((a) => (keepActive && a && l.shares.some((s) => s.token === a) ? a : l.shares[0]?.token));
      setPhase('ready');
      return true;
    } catch (e) {
      setError(errorText(e));
      setPhase('ready');
      return false;
    }
  };

  /**
   * Open flow (used on mount + SSE `auth` events): auth status + share list fetched in parallel.
   * `authStatus` is best effort — the route may not exist on an old daemon → `undefined` → old behaviour.
   * The `signin` phase only applies when signed out AND the share list is rejected for credentials — an
   * admin-key era deployment (`LAKAR_CLOUD_KEY`) still answers the list without sign-in → normal share flow.
   * `unconfigured` still comes from `configured:false`. The generation holds back a stale boot result (mount
   * ↔ SSE race); non-auth error → error message + `ready` phase (same as the old mount).
   */
  const boot = async (): Promise<void> => {
    const gen = ++bootGen.current;
    const stale = () => !alive.current || gen !== bootGen.current;
    try {
      const [a, l] = await Promise.all([
        api.authStatus().catch(() => undefined),
        api.listShares(slug).then(
          (list) => ({ list }),
          (err: unknown) => ({ err }),
        ),
      ]);
      if (stale()) return;
      setAuth(a);
      const signedOut = a?.configured === true && !a.signedIn;
      if ('err' in l) {
        if (signedOut && isAuthError(l.err)) {
          setPhase('signin');
          return;
        }
        throw l.err;
      }
      setList(l.list);
      if (!l.list.configured) {
        setPhase('unconfigured');
        return;
      }
      if (l.list.shares.length) {
        setActive(l.list.shares[0]!.token);
        setPhase('ready');
        return;
      }
      // No active link → create the first one automatically (daemon renders + uploads).
      setPhase('creating');
      await api.createShare(slug);
      if (!stale()) await load(false);
    } catch (e) {
      if (!stale()) {
        setError(errorText(e));
        setPhase('ready');
      }
    }
  };

  // Dialog open: the boot above (list → signin/unconfigured/ready; no link → auto-create).
  useEffect(() => {
    alive.current = true;
    void boot();
    return () => {
      alive.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  // SSE `auth` (sign in/out in another window or the browser callback): status refreshed → the CTA goes away
  // and the share flow runs normally (story D matrix). Local CTA state is reset to stay consistent.
  // Boot swallows its own errors (generation + `alive` above hold back stale/unmounted results).
  useEffect(
    () =>
      activityHub.listen({
        onEvent: (e) => {
          if (e.type !== 'auth') return;
          setWaiting(false);
          setChooser(false);
          void boot();
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [slug],
  );

  /**
   * OAuth from the sign-in CTA (task C: `useCloudSignIn.start`): the daemon's `{url}` opens in the system
   * browser; SSE `auth` advances the phase. The sign-in error is copied to the dialog `error` so it shows
   * in the same place as before the refactor.
   */
  const startSignIn = async (provider: 'google' | 'github') => {
    setError(undefined);
    await signin.start(provider);
  };

  const current = list.shares.find((s) => s.token === active) ?? list.shares[0];
  const totalViews = list.shares.reduce((n, s) => n + s.views, 0);

  const copy = async (s: ShareLink) => {
    try {
      await navigator.clipboard.writeText(s.url);
      setCopied(s.token);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(undefined), 1600);
    } catch {
      setError('Could not copy — copy the link manually.');
    }
  };

  /** Optimistic PATCH: revert + error message when the service rejects/is down. */
  const patch = async (s: ShareLink, apply: (s: ShareLink) => ShareLink, body: Parameters<typeof api.patchShare>[1]) => {
    setError(undefined);
    setList((l) => ({ ...l, shares: l.shares.map((x) => (x.token === s.token ? apply(x) : x)) }));
    try {
      await api.patchShare(s.token, body);
    } catch (e) {
      setList((l) => ({ ...l, shares: l.shares.map((x) => (x.token === s.token ? s : x)) }));
      setError(errorText(e));
    }
  };
  const toggle = (s: ShareLink, key: 'comment' | 'download', v: boolean) =>
    patch(s, (x) => ({ ...x, permissions: { ...x.permissions, [key]: v } }), { permissions: { [key]: v } });
  const setExpires = (s: ShareLink, id: ExpireId) =>
    patch(
      s,
      (x) => ({ ...x, expiresAt: id === 'never' ? null : new Date(Date.now() + Number(id) * 86_400_000).toISOString() }),
      { expiresAt: id === 'never' ? null : new Date(Date.now() + Number(id) * 86_400_000).toISOString() },
    );

  const revoke = async (s: ShareLink) => {
    setBusy(s.token);
    setError(undefined);
    try {
      await api.revokeShare(s.token);
      setConfirmRevoke(undefined);
      await load();
    } catch (e) {
      setError(errorText(e));
      setConfirmRevoke(undefined);
    } finally {
      setBusy(undefined);
    }
  };

  const newLink = async () => {
    setBusy('create');
    setError(undefined);
    try {
      const r = await api.createShare(slug);
      await load(false);
      setActive(r.token);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(undefined);
    }
  };

  const updateSnapshot = async () => {
    if (!current) return;
    setBusy('refresh');
    setError(undefined);
    try {
      await api.refreshShare(current.token, slug);
      await load();
      setJustUpdated(true);
      // The "updated just now" label is temporary — clear it after a few seconds.
      clearTimeout(updatedTimer.current);
      updatedTimer.current = setTimeout(() => setJustUpdated(false), 4000);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(undefined);
    }
  };

  if (phase === 'unconfigured') {
    return (
      <Modal label="Share" onClose={onClose} className="share-dialog">
        <div className="modal-text">
          <h2>Share “{docName}”</h2>
          <p>Sharing is disabled on this machine (LAKAR_CLOUD_URL=off). Clear that variable on lakard to use Lakar Cloud, then reopen this dialog.</p>
        </div>
        {tabs}
        <div className="modal-buttons">
          <button type="button" data-autofocus className="btn primary" onClick={onClose}>
            Done
          </button>
        </div>
      </Modal>
    );
  }

  // `signin` phase (story D): cloud configured but no session yet — the CTA replaces the
  // "not configured" message. One OAuth provider → start directly; more than one → inline chooser;
  // no advertised OAuth (e.g. only magic link) → point to Settings → Connections.
  if (phase === 'signin') {
    const advertised = auth?.providers;
    const oauth = advertised === undefined ? (['google', 'github'] as const) : advertised.filter((p): p is 'google' | 'github' => p === 'google' || p === 'github');
    return (
      <Modal label="Share" onClose={onClose} className="share-dialog">
        <div className="modal-text">
          <h2>Share “{docName}”</h2>
          <p>
            {cloud === true ? 'Share links need your Lakar account' : 'Sign in to create share links'}
            {auth?.host ? ` on ${auth.host}` : ''}. Guests still open links without an account.
          </p>
        </div>
        {tabs}
        {(error ?? signinError) && (
          <div className="modal-error" role="alert">
            {error ?? signinError}
          </div>
        )}
        {cloud === true ? (
          <div className="share-signin">
            <p className="share-signin-note share-cloud-note" role="note">
              This workspace uses the Lakar account you signed in with on the web. Reload the page if your account doesn’t appear.
            </p>
          </div>
        ) : waiting ? (
          <div className="share-signin">
            <p className="share-signin-note">
              <Icon name="loaderCircle" size={14} className="spin" /> Waiting for sign-in in your browser…
            </p>
            <button type="button" className="btn" onClick={() => setWaiting(false)}>
              Cancel
            </button>
          </div>
        ) : oauth.length === 0 ? (
          <div className="share-signin">
            <p className="share-signin-note">This service doesn't offer a browser sign-in method here — sign in from Settings instead.</p>
            <button
              type="button"
              className="btn primary"
              data-autofocus
              onClick={() => {
                onClose();
                location.hash = CONNECTIONS_HASH;
              }}
            >
              Sign in from Settings
            </button>
          </div>
        ) : chooser ? (
          <div className="share-signin">
            {oauth.map((p) => (
              <button key={p} type="button" className="btn cloud-btn" disabled={busy !== undefined || signin.busy !== undefined} onClick={() => void startSignIn(p)}>
                {signin.busy === p ? 'Opening…' : p === 'google' ? 'Continue with Google' : 'Continue with GitHub'}
              </button>
            ))}
          </div>
        ) : (
          <div className="share-signin">
            <button
              type="button"
              className="btn primary"
              data-autofocus
              disabled={busy !== undefined || signin.busy !== undefined}
              onClick={() => (oauth.length === 1 ? void startSignIn(oauth[0]!) : setChooser(true))}
            >
              {busy !== undefined || signin.busy !== undefined ? 'Opening…' : 'Sign in to create share links'}
            </button>
          </div>
        )}
        <div className="modal-buttons">
          <button type="button" className="btn" onClick={onClose}>
            Done
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal label="Share" onClose={onClose} className="share-dialog">
      <div className="share-head">
        <div className="modal-text">
          <h2>Share “{docName}”</h2>
          <p>Anyone with the link opens a read-only snapshot in a browser. No account needed.</p>
        </div>
        <button type="button" className="icon-btn share-close" aria-label="Close" onClick={onClose}>
          <Icon name="x" size={16} />
        </button>
      </div>
      {tabs}
      {phase === 'loading' || phase === 'creating' ? (
        <div className="share-loading">
          <Icon name="loaderCircle" size={18} className="spin" />
          {phase === 'creating' ? 'Uploading a snapshot and creating your first link…' : 'Loading links…'}
        </div>
      ) : (
        <>
          {error && (
            <div className="modal-error" role="alert">
              {error}
            </div>
          )}
          {current ? (
            <>
              <div className="share-sec-head">
                <span className="field-label">Share link</span>
                <span className="share-meta">
                  <Icon name="refresh" size={11} /> Uploaded · {current.boards.length} {current.boards.length === 1 ? 'page' : 'pages'}
                </span>
              </div>
              <div className="share-url">
                <Icon name="link" size={14} />
                <input className="input share-url-input" readOnly value={current.url} aria-label="Share link" onFocus={(e) => e.currentTarget.select()} />
                <button type="button" className="btn" onClick={() => void copy(current)}>
                  <Icon name={copied === current.token ? 'check' : 'copy'} size={14} />
                  {copied === current.token ? 'Copied' : 'Copy link'}
                </button>
              </div>
              <div className="share-sec-head">
                <span className="field-label">Guests with this link can</span>
                <div className="share-expires">
                  Expires
                  {/* An expired link shows the "Expired" state (disabled) — not a misleading nearest
                      bucket; picking another duration revives the link. */} */}
                  <Select<ExpireId | 'expired'>
                    align="end"
                    value={expired(current) ? 'expired' : expireBucket(current.expiresAt)}
                    onChange={(v) => v !== 'expired' && setExpires(current, v)}
                    aria-label="Link expiry"
                    options={[
                      ...(expired(current) ? [{ value: 'expired' as const, label: 'Expired', disabled: true }] : []),
                      ...EXPIRE_OPTIONS.map((o) => ({ value: o.id, label: o.id === 'never' ? 'Never' : `In ${o.label}` })),
                    ]}
                  />
                </div>
              </div>
              <div className="perm-list">
                <div className="perm-row">
                  <span className="perm-icon">
                    <Icon name="eye" size={16} />
                  </span>
                  <span className="perm-text">
                    <span className="perm-title">Can view</span>
                    <span className="perm-desc">Every page of the snapshot, zoom and pan</span>
                  </span>
                  <span className="perm-always">
                    <Icon name="lock" size={11} /> Always on
                  </span>
                  <PermToggle on disabled label="Can view" onChange={() => undefined} />
                </div>
                <div className="perm-row">
                  <span className="perm-icon">
                    <Icon name="messageCircle" size={16} />
                  </span>
                  <span className="perm-text">
                    <span className="perm-title">Can comment</span>
                    <span className="perm-desc">Pins with a guest name; you see them in Activity</span>
                  </span>
                  <PermToggle on={current.permissions.comment} label="Can comment" onChange={(v) => void toggle(current, 'comment', v)} />
                </div>
                <div className="perm-row">
                  <span className="perm-icon">
                    <Icon name="download" size={16} />
                  </span>
                  <span className="perm-text">
                    <span className="perm-title">Can download .lakar.json</span>
                    <span className="perm-desc">The full document file, tokens included</span>
                  </span>
                  <PermToggle on={current.permissions.download} label="Can download" onChange={(v) => void toggle(current, 'download', v)} />
                </div>
              </div>
            </>
          ) : (
            <p className="share-empty">No active links.</p>
          )}
          <div className="share-sec-head">
            <span className="field-label">Active links</span>
            <span className="share-meta">
              {list.shares.length} {list.shares.length === 1 ? 'link' : 'links'} · {totalViews} views
              <button type="button" className="share-new" disabled={busy !== undefined} onClick={() => void newLink()}>
                {busy === 'create' ? 'Creating…' : '+ New link'}
              </button>
            </span>
          </div>
          <div className="link-list">
            {list.shares.map((s) => (
              <div key={s.token} className={`link-row${s.token === active ? ' current' : ''}`}>
                <span className="link-icon">
                  <Icon name="link" size={14} />
                </span>
                <div className="link-main">
                  <div className="link-url">
                    {shortUrl(s.url)}
                    {s.token === active && <span className="chip">This link</span>}
                    {expired(s) && <span className="chip expired">Expired</span>}
                  </div>
                  <div className="link-sub">
                    {permIcons(s).map((i) => (
                      <Icon key={i} name={i} size={11} />
                    ))}
                    {permText(s)} · {ageOf(s.createdAt)} · {s.views} {s.views === 1 ? 'view' : 'views'}
                  </div>
                </div>
                {confirmRevoke === s.token ? (
                  <span className="link-confirm">
                    Revoke?
                    <button type="button" className="link-revoke" disabled={busy === s.token} onClick={() => void revoke(s)}>
                      {busy === s.token ? 'Revoking…' : 'Yes, revoke'}
                    </button>
                    <button type="button" className="link-keep" disabled={busy === s.token} onClick={() => setConfirmRevoke(undefined)}>
                      Keep
                    </button>
                  </span>
                ) : (
                  <>
                    {s.token !== active && (
                      <button type="button" className="icon-btn link-pick" title="Show this link" aria-label="Show this link" onClick={() => setActive(s.token)}>
                        <Icon name="externalLink" size={13} />
                      </button>
                    )}
                    <button type="button" className="icon-btn" title="Copy link" aria-label="Copy link" onClick={() => void copy(s)}>
                      <Icon name={copied === s.token ? 'check' : 'copy'} size={13} />
                    </button>
                    <button type="button" className="link-revoke" disabled={busy !== undefined} onClick={() => setConfirmRevoke(s.token)}>
                      Revoke
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
          {current && (
            <div className="snapshot-note">
              <span className="snapshot-icon">
                <Icon name="clock" size={15} />
              </span>
              <div className="snapshot-text">
                <strong>{justUpdated ? 'Snapshot updated just now' : `Snapshot from ${fmtTime(current.createdAt)}`}</strong>
                <span>Guests see the document as it was when you uploaded it. Update the snapshot to send edits; links and comments stay.</span>
              </div>
              <button type="button" className="btn" disabled={busy !== undefined} onClick={() => void updateSnapshot()}>
                <Icon name="refresh" size={13} />
                {busy === 'refresh' ? 'Updating…' : 'Update snapshot'}
              </button>
            </div>
          )}
          <div className="share-foot">
            <span className="share-foot-note">
              <Icon name="lock" size={12} />
              Only people with the link can open it
            </span>
            <button type="button" className="btn primary" data-autofocus onClick={onClose}>
              Done
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
