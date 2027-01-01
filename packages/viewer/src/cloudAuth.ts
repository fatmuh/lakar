// Logika bersama sign-in cloud (spec-first-run-signin task C): keputusan gate first-run, pemetaan
// error ke copy gate (teknis tetap di `errorText` untuk Connections), deteksi rate limit magic
// link, inisial avatar, dan store memori "session expired" untuk account chip (E4 — hidup sampai
// reload/sign-in). Dependensi runtime hanya kelas error (`apiError`, tanpa klien daemon) — aman dites di
// Node dan aman dimuat bundle login web.
import type { AuthStatus, CloudUser } from './api.js';
import { ApiError, OfflineError } from './apiError.js';

// ---- Keputusan gate ----

/** Route Dashboard tempat gate boleh tampil saat boot (deep link viewer/present/join tidak pernah). */
export const GATE_BOOT_ROUTES = new Set(['recents', 'files', 'archive', 'team', 'settings', 'connections', 'updates', 'changelog']);

/**
 * Gate tampil hanya bila SEMUA benar (fail-open — tabel "Kapan gate tampil" spec): status terjawab +
 * `configured:true` + `signedIn:false` + boot ke halaman Dashboard + belum "Continue offline" di
 * pemuatan ini + `onboarding.signin` `'pending'` (belum pernah sign-in) ATAU `'completed'` (pernah
 * sign-in lalu logout — penanda permanen, jadi restart app pun kembali ke gate).
 */
export function shouldShowGate(status: AuthStatus | undefined, bootRoute: string, dismissedThisLoad: boolean): boolean {
  if (dismissedThisLoad || status === undefined) return false;
  if (status.configured !== true || status.signedIn !== false) return false;
  // 'pending' = belum pernah sign-in; 'completed' + signed out = setelah logout (termasuk restart app,
  // penanda 'completed' permanen di disk) — harus sign-in lagi untuk memakai app. 'skipped' dan field
  // yang hilang tetap dihormati (back-compat "Continue without an account" dan daemon lama).
  const signin = status.onboarding?.signin;
  if (signin !== 'pending' && signin !== 'completed') return false;
  return GATE_BOOT_ROUTES.has(bootRoute);
}

// ---- Bus auth lokal (spec-signin-otp-choice): sign-out eksplisit di Connections harus membuka
// gate saat itu juga. SSE `auth` tetap jalur utama lintas-jendela, tapi di jaringan yang menahan
// stream (proxy buffering) event tidak sampai — aksi pengguna sendiri tidak boleh bergantung padanya. ----
const signOutListeners = new Set<() => void>();
export function onLocalSignOut(fn: () => void): () => void {
  signOutListeners.add(fn);
  return () => {
    signOutListeners.delete(fn);
  };
}
export function emitLocalSignOut(): void {
  for (const fn of signOutListeners) fn();
}

// ---- Deteksi error ----

/**
 * Rate limit magic link: daemon membawa penanda `HTTP 429` di pesan (triage T5, kode tetap EXPORT_FAILED);
 * endpoint JSON login web (AD-C10) menjawab langsung 429 `RATE_LIMITED`.
 */
export function isRateLimited(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  return e.status === 429 || e.code === 'RATE_LIMITED' || /HTTP 429/.test(`${e.message} ${e.hint}`);
}

/**
 * Permintaan authorize login web tidak berlaku lagi (AD-C10): Origin/CSRF/cookie pengikat gagal → 403
 * `FORBIDDEN`; permintaan kedaluwarsa/tak dikenal → 410 `REQUEST_EXPIRED`. Hanya relevan di bundle login.
 */
export function isRequestInvalid(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  return e.code === 'REQUEST_EXPIRED' || (e.code === 'FORBIDDEN' && e.status === 403) || e.status === 410;
}

/** Gangguan jaringan ke service cloud (lakard menjawab EXPORT_FAILED "tidak bisa dihubungi/merespons") atau lakard sendiri putus. */
export function isNetworkError(e: unknown): boolean {
  if (e instanceof OfflineError) return true;
  return e instanceof ApiError && /tidak bisa dihubungi|tidak merespons|ECONNREFUSED/i.test(e.message);
}

// ---- Copy error gate (bahasa Inggris — tabel Copy spec; pesan daemon tidak pernah mentah) ----

export const GATE_ERRORS = {
  popup: 'Allow pop-ups to sign in.',
  nourl: 'The sign-in service didn’t return a link. Try another method.',
  network: 'Can’t reach Lakar Cloud. Check your connection and try again.',
  ratelimit: 'Too many sign-in emails. Wait a few minutes, then try again.',
  email: 'Enter a valid email address.',
  generic: 'Sign-in didn’t start. Try again or use another method.',
  requestInvalid: 'This sign-in request is no longer valid. Go back to the app and start again.',
} as const;

/**
 * Error sign-in → kalimat copy gate (`GATE_ERRORS`): rate limit → `ratelimit`; jaringan → `network`;
 * SCHEMA_INVALID soal email (magic link menolak alamat) → `email`; sisanya → `generic` (detail asli
 * ke `console.warn`, tidak pernah tampil mentah — gate bukan layar teknis seperti Connections).
 */
export function gateErrorText(e: unknown): string {
  if (isRateLimited(e)) return GATE_ERRORS.ratelimit;
  if (isNetworkError(e)) return GATE_ERRORS.network;
  if (e instanceof ApiError && e.code === 'SCHEMA_INVALID' && /email/i.test(e.message)) return GATE_ERRORS.email;
  if (!(e instanceof ApiError)) console.warn('sign-in gagal:', e);
  return GATE_ERRORS.generic;
}

/** Varian web (bundle login): permintaan authorize yang tidak berlaku lagi didahulukan, sisanya = copy gate. */
export function webGateErrorText(e: unknown): string {
  if (isRequestInvalid(e)) return GATE_ERRORS.requestInvalid;
  return gateErrorText(e);
}

// ---- Avatar ----

/** Inisial avatar dari nama (2 kata → huruf pertama masing-masing) atau email (2 huruf pertama). */
export function initialsOf(u: CloudUser): string {
  const base = u.name?.trim() || u.email;
  const parts = base.split(/\s+/).filter(Boolean);
  const init = parts.length >= 2 ? `${parts[0]![0]}${parts[1]![0]}` : base.slice(0, 2);
  return init.toUpperCase();
}

// ---- Store "session expired" + pengguna terakhir (E4, memori modul — sampai reload) ----

export type SessionExpiredState = { expired: boolean; user: CloudUser | undefined };

let expiredFlag = false;
/** Profil signed-in terakhir yang terlihat jendela ini — avatar chip saat session tiba-tiba expired. */
let lastUser: CloudUser | undefined;
/** Snapshot stabil untuk `useSyncExternalStore` — diganti hanya saat isi berubah. */
let snapshot: SessionExpiredState = { expired: false, user: undefined };
const expiredListeners = new Set<() => void>();
const expiredNotify = () => {
  snapshot = { expired: expiredFlag, user: lastUser };
  for (const l of [...expiredListeners]) l();
};

export const sessionExpired = {
  subscribe(l: () => void): () => void {
    expiredListeners.add(l);
    return () => {
      expiredListeners.delete(l);
    };
  },
  getSnapshot(): SessionExpiredState {
    return snapshot;
  },
  /** Status auth yang terlihat komponen: signed-in dicatat untuk avatar; expired dibersihkan oleh session baru. */
  noteStatus(s: AuthStatus | undefined): void {
    if (s?.signedIn && s.user) {
      const userChanged = lastUser !== s.user;
      lastUser = s.user;
      if (expiredFlag || userChanged) {
        expiredFlag = false;
        expiredNotify();
      }
    }
  },
  /** Event `auth` `reason:'expired'` — session dicabut service di tengah jalan (chip + toast). */
  markExpired(): void {
    if (!expiredFlag) {
      expiredFlag = true;
      expiredNotify();
    }
  },
  /** Sign-in baru (event signedIn:true) membersihkan state expired. */
  clear(): void {
    if (expiredFlag) {
      expiredFlag = false;
      expiredNotify();
    }
  },
};

// ---- OTP 6 digit (spec-signin-otp-choice) ----

/** Copy offline berbasis navigator.onLine — metode dinonaktifkan, bukan dihilangkan. */
export const OFFLINE_SIGNIN_COPY = 'You’re offline. Connect to the internet to get a sign-in code or link.';

export type OtpIssueKind = 'wrong' | 'locked' | 'expired' | 'rate-limited' | 'network' | 'request-invalid' | 'generic';
export type OtpIssue = { kind: OtpIssueKind; triesLeft?: number };

/** Klasifikasi error verify OTP yang diteruskan daemon dari cloud (shape error tetap utuh). */
export function otpIssueOf(e: unknown): OtpIssue {
  if (e instanceof ApiError) {
    if (e.code === 'OTP_INVALID') {
      const n = e.extra.triesLeft;
      return { kind: 'wrong', ...(typeof n === 'number' ? { triesLeft: n } : {}) };
    }
    if (e.code === 'OTP_LOCKED') return { kind: 'locked' };
    if (e.code === 'OTP_EXPIRED') return { kind: 'expired' };
  }
  if (isRateLimited(e) || (e instanceof ApiError && e.status === 429)) return { kind: 'rate-limited' };
  if (isRequestInvalid(e)) return { kind: 'request-invalid' };
  if (isNetworkError(e)) return { kind: 'network' };
  return { kind: 'generic' };
}

/** Copy layar OTP — detail teknis tidak pernah mentah; wrong-code membawa sisa percobaan. */
export function otpIssueText(issue: OtpIssue): string {
  if (issue.kind === 'wrong') {
    const left = issue.triesLeft ?? 0;
    return `That code didn’t work. Check the email and try again — ${left} ${left === 1 ? 'try' : 'tries'} left`;
  }
  if (issue.kind === 'locked') return 'Too many wrong tries. That code and link no longer work.';
  if (issue.kind === 'expired') return 'That code expired. Email yourself a new code to continue.';
  if (issue.kind === 'rate-limited') return `${GATE_ERRORS.ratelimit} The code you already have still works until it expires.`;
  if (issue.kind === 'network') return GATE_ERRORS.network;
  if (issue.kind === 'request-invalid') return GATE_ERRORS.requestInvalid;
  return 'That code couldn’t be verified. Try again.';
}
