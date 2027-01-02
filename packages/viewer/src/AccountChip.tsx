// Account chip in the Dashboard sidebar (spec-first-run-signin task E) — replaces the static `.profile`
// block ("L" + Lakar). Four states: signed-in (initial avatar + name/email, click → Connections),
// signed-out+configured (old block + Sign in button), session expired (last avatar + warning
// dot + "Session expired" sub line), and cloud off/status failed/old daemon (exactly the old block).
// Status from `api.authStatus()` + SSE `auth`; the expired state lives in `sessionExpired` (module
// memory — until reload or a new sign-in).
import { useEffect, useState, useSyncExternalStore } from 'react';
import { activityHub } from './activity';
import { api, type AuthStatus } from './api';
import { initialsOf, sessionExpired } from './cloudAuth';
import { CONNECTIONS_HASH } from './files';

/** Old identity block — fallback for cloud off / status failed / daemon without cloud fields. */
const fallback = (
  <>
    <span className="avatar">L</span>
    <span className="profile-name">Lakar</span>
  </>
);

export function AccountChip() {
  const [status, setStatus] = useState<AuthStatus | undefined>(undefined);
  const { expired, user: lastUser } = useSyncExternalStore(sessionExpired.subscribe, sessionExpired.getSnapshot);

  useEffect(() => {
    const load = () =>
      api.authStatus().then(
        (s) => {
          sessionExpired.noteStatus(s);
          setStatus(s);
        },
        () => {},
      );
    load();
    return activityHub.listen({
      onEvent: (e) => {
        if (e.type !== 'auth') return;
        if (e.auth.reason === 'expired') sessionExpired.markExpired();
        load();
      },
    });
  }, []);

  let content = fallback;
  if (status?.configured && status.signedIn && status.user) {
    const u = status.user;
    const name = u.name?.trim();
    content = (
      <>
        <span className="cloud-avatar account-chip-avatar">{initialsOf(u)}</span>
        <span className="account-chip-info">
          <span className="account-chip-name">{name || u.email}</span>
          {name && <span className="account-chip-sub">{u.email}</span>}
        </span>
      </>
    );
  } else if (expired && lastUser) {
    const u = lastUser;
    const name = u.name?.trim();
    content = (
      <>
        <span className="cloud-avatar account-chip-avatar">{initialsOf(u)}</span>
        <span className="account-chip-info">
          <span className="account-chip-name">{name || u.email}</span>
          <span className="account-chip-sub expired">
            <span className="account-chip-dot" aria-hidden="true" />
            Session expired
          </span>
        </span>
      </>
    );
  } else if (status?.configured && !status.signedIn) {
    content = (
      <>
        {fallback}
        <span className="btn small account-chip-signin">Sign in</span>
      </>
    );
  }

  const label =
    status?.signedIn && status.user ? `Lakar Cloud account: ${status.user.name?.trim() || status.user.email}` : expired && lastUser ? `Lakar Cloud account: ${lastUser.name?.trim() || lastUser.email} — session expired` : undefined;
  return (
    <a className="profile account-chip" href={CONNECTIONS_HASH} {...(label ? { 'aria-label': label } : {})}>
      {content}
    </a>
  );
}
