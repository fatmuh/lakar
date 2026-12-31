// Akun Lakar di workspace cloud (`/status` `cloud:true`, spec-viewer-cloud-parity): sesi akun dipegang gateway web
// (cookie `__Host-lakar`), bukan lakard, jadi Sign out = form POST same-origin ke `/auth/signout` (navigasi penuh;
// browser mengirim Origin sendiri untuk cek CSRF gateway) dan Sign in = link biasa ke `/auth/signin`. Tidak memanggil
// route `/viewer/auth/*` tulis (501 di cloud). Dipakai kartu Lakar Cloud di Connections dan section Account di
// Settings → General. Sengaja tidak mengimpor `Connections.tsx` (hindari siklus impor).
import { useCallback, useEffect, useState } from 'react';
import { activityHub } from './activity';
import { api, errorText, type AuthStatus } from './api';
import { initialsOf, sessionExpired } from './cloudAuth';
import { useRetry } from './hooks';
import { Icon } from './icons';

/** Path gateway web (AD-C7): sign-in lewat authorization server, sign-out menghapus sesi gateway. */
export const CLOUD_SIGNIN_PATH = '/auth/signin';
export const CLOUD_SIGNOUT_PATH = '/auth/signout';

/** Tombol Sign out workspace cloud: form POST ke gateway (bukan `api.authLogout()`). */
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

/** Link Sign in workspace cloud (halaman sign-in gateway). */
export function CloudSignInLink() {
  return (
    <a className="btn small" href={CLOUD_SIGNIN_PATH}>
      Sign in
    </a>
  );
}

/**
 * Isi section "Account" Settings → General (hanya dirender pemanggil bila `cloud === true`): akun dari
 * `GET /viewer/auth/status` (inisial, nama, email) + Sign out, atau "Not signed in" + Sign in. Skeleton saat memuat;
 * gagal → baris error + Try again. Event SSE `auth` (lewat `activityHub`, tanpa stream baru) memuat ulang.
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
