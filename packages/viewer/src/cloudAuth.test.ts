// Pure first-run gate logic (spec-first-run-signin task D): `shouldShowGate` decision per row of the
// "When the gate shows" table (fail-open), `gateErrorText` mapping to gate copy, `HTTP 429` rate limit
// detection, avatar initials, and the `sessionExpired` store (E4).
import { describe, expect, it, vi } from 'vitest';
import { ApiError, OfflineError, type AuthStatus } from './api.ts';
import * as apiError from './apiError.ts';
import { GATE_ERRORS, gateErrorText, initialsOf, isRateLimited, isRequestInvalid, otpIssueOf, otpIssueText, sessionExpired, shouldShowGate, webGateErrorText } from './cloudAuth.ts';

const pending: AuthStatus = { signedIn: false, configured: true, providers: ['google', 'github', 'email'], host: 'api.lakar.dev', onboarding: { signin: 'pending' } };

describe('shouldShowGate (fail-open)', () => {
  it('shows only when pending + configured + signed out + boot into Dashboard', () => {
    for (const r of ['recents', 'files', 'archive', 'settings', 'connections', 'updates', 'changelog']) {
      expect(shouldShowGate(pending, r, false), r).toBe(true);
    }
  });
  it('status not answered (undefined) → not shown', () => {
    expect(shouldShowGate(undefined, 'recents', false)).toBe(false);
  });
  it('onboarding field missing (old daemon) → not shown', () => {
    const { onboarding, ...rest } = pending;
    expect(shouldShowGate(rest, 'recents', false)).toBe(false);
  });
  it('signin skipped/disabled → not shown; completed + signed out → shown (sign-out + restart)', () => {
    for (const signin of ['skipped', 'disabled'] as const) {
      expect(shouldShowGate({ ...pending, onboarding: { signin } }, 'recents', false), signin).toBe(false);
    }
    expect(shouldShowGate({ ...pending, onboarding: { signin: 'completed' } }, 'recents', false)).toBe(true);
  });
  it('configured:false / signedIn:true → not shown', () => {
    expect(shouldShowGate({ ...pending, configured: false }, 'recents', false)).toBe(false);
    expect(shouldShowGate({ ...pending, signedIn: true }, 'recents', false)).toBe(false);
  });
  it('boot into a deep link (viewer/present/join) → not shown (E11)', () => {
    for (const r of ['viewer', 'present', 'join']) {
      expect(shouldShowGate(pending, r, false), r).toBe(false);
    }
  });
  it('already "Continue offline" in this load → not shown (E2)', () => {
    expect(shouldShowGate(pending, 'recents', true)).toBe(false);
  });
});

describe('gateErrorText → gate copy (daemon messages never raw)', () => {
  it('rate limit (HTTP 429 in the message) → err.ratelimit', () => {
    const e = new ApiError('EXPORT_FAILED', 'auth service is rate limiting magic links (HTTP 429): slow down', 'wait a few minutes…', 500);
    expect(isRateLimited(e)).toBe(true);
    expect(gateErrorText(e)).toBe(GATE_ERRORS.ratelimit);
  });
  it('OfflineError / network to the service → err.network', () => {
    expect(gateErrorText(new OfflineError())).toBe(GATE_ERRORS.network);
    expect(gateErrorText(new ApiError('EXPORT_FAILED', 'auth service cannot be reached', '', 500))).toBe(GATE_ERRORS.network);
  });
  it('SCHEMA_INVALID about email → err.email', () => {
    expect(gateErrorText(new ApiError('SCHEMA_INVALID', 'invalid email', '', 400))).toBe(GATE_ERRORS.email);
    // SCHEMA_INVALID without email context stays generic.
    expect(gateErrorText(new ApiError('SCHEMA_INVALID', 'unknown provider', '', 400))).toBe(GATE_ERRORS.generic);
  });
  it('other errors / non-ApiError → err.generic + console.warn (not ApiError)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(gateErrorText(new ApiError('EXPORT_FAILED', 'any technical detail', '', 500))).toBe(GATE_ERRORS.generic);
    expect(gateErrorText(new Error('weird'))).toBe(GATE_ERRORS.generic);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('initialsOf', () => {
  it('two word name → two initials; one word/email → first two letters', () => {
    expect(initialsOf({ id: 'u1', email: 'ana@studio.id', name: 'Ana Putri' })).toBe('AP');
    expect(initialsOf({ id: 'u1', email: 'ana@studio.id', name: 'Madonna' })).toBe('MA');
    expect(initialsOf({ id: 'u1', email: 'ana@studio.id' })).toBe('AN');
  });
});

describe('sessionExpired (E4)', () => {
  it('noteStatus stores the last user; markExpired → expired snapshot; a new sign-in clears it', () => {
    const user = { id: 'u1', email: 'ana@studio.id', name: 'Ana Putri' };
    sessionExpired.noteStatus({ signedIn: true, configured: true, user });
    expect(sessionExpired.getSnapshot()).toEqual({ expired: false, user });

    const seen: number[] = [];
    const off = sessionExpired.subscribe(() => seen.push(1));
    sessionExpired.markExpired();
    sessionExpired.markExpired(); // only a transition notifies
    expect(sessionExpired.getSnapshot().expired).toBe(true);
    expect(seen).toHaveLength(1);

    sessionExpired.noteStatus({ signedIn: true, configured: true, user });
    expect(sessionExpired.getSnapshot().expired).toBe(false);
    off();
  });
});

describe('AD-C10 web login: rate limit 429, invalid request (403/410)', () => {
  it('ApiError/OfflineError from api.ts = the same class as apiError.ts', () => {
    expect(ApiError).toBe(apiError.ApiError);
    expect(OfflineError).toBe(apiError.OfflineError);
  });
  it('isRateLimited is also true for status 429 or code RATE_LIMITED', () => {
    expect(isRateLimited(new ApiError('RATE_LIMITED', 'too many', '', 429))).toBe(true);
    expect(isRateLimited(new ApiError('RATE_LIMITED', 'too many', '', 400))).toBe(true);
    expect(isRateLimited(new ApiError('ANY', 'x', '', 429))).toBe(true);
    expect(isRateLimited(new ApiError('EXPORT_FAILED', 'x', '', 500))).toBe(false);
    expect(gateErrorText(new ApiError('RATE_LIMITED', 'too many', '', 429))).toBe(GATE_ERRORS.ratelimit);
  });
  it('isRequestInvalid: REQUEST_EXPIRED, FORBIDDEN+403, or status 410', () => {
    expect(isRequestInvalid(new ApiError('REQUEST_EXPIRED', 'x', '', 410))).toBe(true);
    expect(isRequestInvalid(new ApiError('FORBIDDEN', 'x', '', 403))).toBe(true);
    expect(isRequestInvalid(new ApiError('GONE', 'x', '', 410))).toBe(true);
    expect(isRequestInvalid(new ApiError('FORBIDDEN', 'x', '', 400))).toBe(false);
    expect(isRequestInvalid(new OfflineError())).toBe(false);
  });
  it('webGateErrorText puts requestInvalid first; desktop gateErrorText unchanged', () => {
    const e = new ApiError('REQUEST_EXPIRED', 'x', '', 410);
    expect(webGateErrorText(e)).toBe(GATE_ERRORS.requestInvalid);
    expect(webGateErrorText(new ApiError('SCHEMA_INVALID', 'email is invalid', '', 400))).toBe(GATE_ERRORS.email);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(gateErrorText(e)).toBe(GATE_ERRORS.generic);
    warn.mockRestore();
  });
  it('otpIssueOf → request-invalid for 403/410; clear copy', () => {
    expect(otpIssueOf(new ApiError('FORBIDDEN', 'x', '', 403))).toEqual({ kind: 'request-invalid' });
    expect(otpIssueOf(new ApiError('REQUEST_EXPIRED', 'x', '', 410))).toEqual({ kind: 'request-invalid' });
    expect(otpIssueOf(new ApiError('RATE_LIMITED', 'x', '', 429))).toEqual({ kind: 'rate-limited' });
    expect(otpIssueText({ kind: 'request-invalid' })).toBe('This sign-in request is no longer valid. Go back to the app and start again.');
  });
});
