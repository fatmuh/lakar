// Shared cloud sign-in logic (spec-first-run-signin task C): first-run gate decision, mapping
// errors to gate copy (technical detail stays in `errorText` for Connections), magic link rate limit
// detection, avatar initials, and an in-memory "session expired" store for the account chip (E4 — lives until
// reload/sign-in). The only runtime dependency is the error classes (`apiError`, no daemon client) — safe to test in
// Node and safe to load in the web login bundle.
import type { AuthStatus, CloudUser } from './api.js';
import { ApiError, OfflineError } from './apiError.js';

// ---- Gate decision ----

/** Dashboard routes where the gate may show at boot (viewer/present/join deep links never do). */
export const GATE_BOOT_ROUTES = new Set(['recents', 'files', 'archive', 'team', 'settings', 'connections', 'updates', 'changelog']);

/**
 * The gate shows only when ALL are true (fail-open — spec table "When the gate shows"): status answered +
 * `configured:true` + `signedIn:false` + boot into a Dashboard page + no "Continue offline" in
 * this load + `onboarding.signin` `'pending'` (never signed in) OR `'completed'` (signed in
 * before then signed out — a permanent marker, so restarting the app returns to the gate too).
 */
export function shouldShowGate(status: AuthStatus | undefined, bootRoute: string, dismissedThisLoad: boolean): boolean {
  if (dismissedThisLoad || status === undefined) return false;
  if (status.configured !== true || status.signedIn !== false) return false;
  // 'pending' = never signed in; 'completed' + signed out = after sign-out (including app restart, the
  // 'completed' marker is permanent on disk) — must sign in again to use the app. 'skipped' and a missing
  // field are still honored (back-compat "Continue without an account" and old daemons).
  const signin = status.onboarding?.signin;
  if (signin !== 'pending' && signin !== 'completed') return false;
  return GATE_BOOT_ROUTES.has(bootRoute);
}

// ---- Local auth bus (spec-signin-otp-choice): an explicit sign-out in Connections must open
// the gate right away. SSE `auth` is still the main cross-window path, but on networks that hold back
// the stream (proxy buffering) the event does not arrive — the user's own action must not depend on it. ----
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

// ---- Error detection ----

/**
 * Magic link rate limit: the daemon carries an `HTTP 429` marker in the message (triage T5, code stays EXPORT_FAILED);
 * the web login JSON endpoint (AD-C10) answers 429 `RATE_LIMITED` directly.
 */
export function isRateLimited(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  return e.status === 429 || e.code === 'RATE_LIMITED' || /HTTP 429/.test(`${e.message} ${e.hint}`);
}

/**
 * The web login authorize request is no longer valid (AD-C10): Origin/CSRF/binding cookie failed → 403
 * `FORBIDDEN`; expired/unknown request → 410 `REQUEST_EXPIRED`. Only relevant in the login bundle.
 */
export function isRequestInvalid(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  return e.code === 'REQUEST_EXPIRED' || (e.code === 'FORBIDDEN' && e.status === 403) || e.status === 410;
}

/** Network trouble to the cloud service (lakard answers EXPORT_FAILED saying it cannot reach it or got no response) or lakard itself is down. */
export function isNetworkError(e: unknown): boolean {
  if (e instanceof OfflineError) return true;
  return e instanceof ApiError && /tidak bisa dihubungi|tidak merespons|ECONNREFUSED/i.test(e.message);
}

// ---- Gate error copy (English — spec Copy table; daemon messages are never shown raw) ----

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
 * Sign-in error → gate copy sentence (`GATE_ERRORS`): rate limit → `ratelimit`; network → `network`;
 * SCHEMA_INVALID about the email (magic link rejects the address) → `email`; the rest → `generic` (original detail
 * goes to `console.warn`, never shown raw — the gate is not a technical screen like Connections).
 */
export function gateErrorText(e: unknown): string {
  if (isRateLimited(e)) return GATE_ERRORS.ratelimit;
  if (isNetworkError(e)) return GATE_ERRORS.network;
  if (e instanceof ApiError && e.code === 'SCHEMA_INVALID' && /email/i.test(e.message)) return GATE_ERRORS.email;
  if (!(e instanceof ApiError)) console.warn('sign-in failed:', e);
  return GATE_ERRORS.generic;
}

/** Web variant (login bundle): an authorize request that is no longer valid takes priority, the rest = gate copy. */
export function webGateErrorText(e: unknown): string {
  if (isRequestInvalid(e)) return GATE_ERRORS.requestInvalid;
  return gateErrorText(e);
}

// ---- Avatar ----

/** Avatar initials from the name (2 words → first letter of each) or email (first 2 letters). */
export function initialsOf(u: CloudUser): string {
  const base = u.name?.trim() || u.email;
  const parts = base.split(/\s+/).filter(Boolean);
  const init = parts.length >= 2 ? `${parts[0]![0]}${parts[1]![0]}` : base.slice(0, 2);
  return init.toUpperCase();
}

// ---- "session expired" store + last user (E4, module memory — until reload) ----

export type SessionExpiredState = { expired: boolean; user: CloudUser | undefined };

let expiredFlag = false;
/** Last signed-in profile this window saw — chip avatar when the session suddenly expires. */
let lastUser: CloudUser | undefined;
/** Stable snapshot for `useSyncExternalStore` — replaced only when the contents change. */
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
  /** Auth status seen by components: signed-in is recorded for the avatar; expired is cleared by a new session. */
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
  /** `auth` event `reason:'expired'` — the service revoked the session midway (chip + toast). */
  markExpired(): void {
    if (!expiredFlag) {
      expiredFlag = true;
      expiredNotify();
    }
  },
  /** New sign-in (event signedIn:true) clears the expired state. */
  clear(): void {
    if (expiredFlag) {
      expiredFlag = false;
      expiredNotify();
    }
  },
};

// ---- OTP 6 digit (spec-signin-otp-choice) ----

/** Offline copy based on navigator.onLine — methods are disabled, not removed. */
export const OFFLINE_SIGNIN_COPY = 'You’re offline. Connect to the internet to get a sign-in code or link.';

export type OtpIssueKind = 'wrong' | 'locked' | 'expired' | 'rate-limited' | 'network' | 'request-invalid' | 'generic';
export type OtpIssue = { kind: OtpIssueKind; triesLeft?: number };

/** Classify OTP verify errors the daemon forwards from the cloud (error shape kept intact). */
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

/** OTP screen copy — technical detail is never raw; wrong-code carries the remaining tries. */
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
