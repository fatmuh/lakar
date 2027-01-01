// Lakar account in a cloud workspace (`/status` `cloud:true`, spec-viewer-cloud-parity): the account session is held by the web gateway
// (`__Host-lakar` cookie), not lakard, so Sign out = same-origin form POST to `/auth/signout` (full navigation;
// the browser sends Origin itself for the gateway CSRF check) and Sign in = a plain link to `/auth/signin`. Does not call
// `/viewer/auth/*` write routes (501 in the cloud). Used by the Lakar Cloud card in Connections and the Account section in
// Settings → General. Deliberately does not import `Connections.tsx` (avoids an import cycle).
import { useCallback, useEffect, useState } from 'react';
import { activityHub } from './activity';
import { api, errorText, type AuthStatus } from './api';
import { initialsOf, sessionExpired } from './cloudAuth';
import { useRetry } from './hooks';
import { Icon } from './icons';

/** Web gateway paths (AD-C7): sign-in through the authorization server, sign-out removes the gateway session. */
export const CLOUD_SIGNIN_PATH = '/auth/signin';
export const CLOUD_SIGNOUT_PATH = '/auth/signout';

/** Cloud workspace Sign out button: form POST to the gateway (not `api.authLogout()`). */
export function CloudSignOutButton() {
  return (
    <form method="post" action={CLOUD_SIGNOUT_PATH} className="cloud-signout">
      <button type="submit" className="btn small">
        <Icon name="logOut" size={13} />
        Sign out
      </button>
    </form>
  );
}

/** Cloud workspace Sign in link (gateway sign-in page). */
export function CloudSignInLink() {
  return (
    <a className="btn small" href={CLOUD_SIGNIN_PATH}>
      Sign in
    </a>
  );
}

/**
 * Content of the "Account" section of Settings → General (only rendered by the caller when `cloud === true`): account from
 * `GET /viewer/auth/status` (initials, name, email) + Sign out, or "Not signed in" + Sign in. Skeleton while loading;
 * failure → error row + Try again. The SSE `auth` event (through `activityHub`, no new stream) reloads.
 */
export function CloudAccountSection() {
  const [status, setStatus] = useState<AuthStatus | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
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
  useEffect(load, [load]);
  useRetry(load);
  useEffect(
    () =>
      activityHub.listen({
        onEvent: (e) => {
          if (e.type === 'auth') load();
        },
      }),
    [load],
  );

  if (loadError !== undefined) {
    return (
      <div className="conn-render error" role="alert">
        <Icon name="alert" size={14} />
        <span>{loadError}</span>
        <button type="button" className="btn small" onClick={load}>
          <Icon name="refresh" size={13} /> Try again
        </button>
      </div>
    );
  }
  if (status === undefined) {
    return (
      <div className="settings-account-loading" aria-busy="true">
        <div className="skeleton line" />
        <div className="skeleton line short" />
      </div>
    );
  }
  if (status.signedIn && status.user) {
    const u = status.user;
    return (
      <div className="cloud-user settings-account">
        <span className="cloud-avatar" aria-hidden="true">
          {initialsOf(u)}
        </span>
        <span className="cloud-user-info">
          <span className="cloud-user-title">
            <strong>{u.name?.trim() || u.email}</strong>
          </span>
          <span className="cloud-user-sub">{u.name?.trim() ? u.email : 'Signed in'}</span>
        </span>
        <CloudSignOutButton />
      </div>
    );
  }
  return (
    <div className="cloud-user settings-account">
      <span className="cloud-user-info">
        <span className="cloud-user-title">
          <strong>Not signed in</strong>
        </span>
        <span className="cloud-user-sub">Sign in to use this workspace with your Lakar account.</span>
      </span>
      <CloudSignInLink />
    </div>
  );
}
