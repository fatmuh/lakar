// Logika murni gate first-run (spec-first-run-signin task D): keputusan `shouldShowGate` per baris
// tabel "Kapan gate tampil" (fail-open), pemetaan `gateErrorText` ke copy gate, deteksi rate limit
// `HTTP 429`, inisial avatar, dan store `sessionExpired` (E4).
import { describe, expect, it, vi } from 'vitest';
import { ApiError, OfflineError, type AuthStatus } from './api.ts';
import * as apiError from './apiError.ts';
import { GATE_ERRORS, gateErrorText, initialsOf, isRateLimited, isRequestInvalid, otpIssueOf, otpIssueText, sessionExpired, shouldShowGate, webGateErrorText } from './cloudAuth.ts';

const pending: AuthStatus = { signedIn: false, configured: true, providers: ['google', 'github', 'email'], host: 'api.lakar.dev', onboarding: { signin: 'pending' } };

describe('shouldShowGate (fail-open)', () => {
  it('tampil hanya saat pending + configured + signed out + boot ke Dashboard', () => {
    for (const r of ['recents', 'files', 'archive', 'settings', 'connections', 'updates', 'changelog']) {
      expect(shouldShowGate(pending, r, false), r).toBe(true);
    }
  });
  it('status tidak terjawab (undefined) → tidak tampil', () => {
    expect(shouldShowGate(undefined, 'recents', false)).toBe(false);
  });
  it('field onboarding hilang (daemon lama) → tidak tampil', () => {
    const { onboarding, ...rest } = pending;
    expect(shouldShowGate(rest, 'recents', false)).toBe(false);
  });
  it('signin skipped/disabled → tidak tampil; completed + signed out → tampil (logout + restart)', () => {
    for (const signin of ['skipped', 'disabled'] as const) {
      expect(shouldShowGate({ ...pending, onboarding: { signin } }, 'recents', false), signin).toBe(false);
    }
    expect(shouldShowGate({ ...pending, onboarding: { signin: 'completed' } }, 'recents', false)).toBe(true);
  });
  it('configured:false / signedIn:true → tidak tampil', () => {
    expect(shouldShowGate({ ...pending, configured: false }, 'recents', false)).toBe(false);
    expect(shouldShowGate({ ...pending, signedIn: true }, 'recents', false)).toBe(false);
  });
  it('boot ke deep link (viewer/present/join) → tidak tampil (E11)', () => {
    for (const r of ['viewer', 'present', 'join']) {
      expect(shouldShowGate(pending, r, false), r).toBe(false);
    }
  });
  it('sudah "Continue offline" di pemuatan ini → tidak tampil (E2)', () => {
    expect(shouldShowGate(pending, 'recents', true)).toBe(false);
  });
});

describe('gateErrorText → copy gate (pesan daemon tidak pernah mentah)', () => {
  it('rate limit (HTTP 429 di pesan) → err.ratelimit', () => {
    const e = new ApiError('EXPORT_FAILED', 'auth service is rate limiting magic links (HTTP 429): slow down', 'tunggu beberapa menit…', 500);
    expect(isRateLimited(e)).toBe(true);
    expect(gateErrorText(e)).toBe(GATE_ERRORS.ratelimit);
  });
  it('OfflineError / jaringan ke service → err.network', () => {
    expect(gateErrorText(new OfflineError())).toBe(GATE_ERRORS.network);
    expect(gateErrorText(new ApiError('EXPORT_FAILED', 'auth service cannot be reached', '', 500))).toBe(GATE_ERRORS.network);
  });
  it('SCHEMA_INVALID soal email → err.email', () => {
    expect(gateErrorText(new ApiError('SCHEMA_INVALID', 'email tidak valid', '', 400))).toBe(GATE_ERRORS.email);
    // SCHEMA_INVALID tanpa konteks email tetap generic.
    expect(gateErrorText(new ApiError('SCHEMA_INVALID', 'provider tidak dikenal', '', 400))).toBe(GATE_ERRORS.generic);
  });
  it('error lain / non-ApiError → err.generic + console.warn (bukan ApiError)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(gateErrorText(new ApiError('EXPORT_FAILED', 'detail teknis apa pun', '', 500))).toBe(GATE_ERRORS.generic);
    expect(gateErrorText(new Error('weird'))).toBe(GATE_ERRORS.generic);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('initialsOf', () => {
  it('nama dua kata → dua inisial; satu kata/email → dua huruf pertama', () => {
    expect(initialsOf({ id: 'u1', email: 'ana@studio.id', name: 'Ana Putri' })).toBe('AP');
    expect(initialsOf({ id: 'u1', email: 'ana@studio.id', name: 'Madonna' })).toBe('MA');
    expect(initialsOf({ id: 'u1', email: 'ana@studio.id' })).toBe('AN');
  });
});

describe('sessionExpired (E4)', () => {
  it('noteStatus menyimpan user terakhir; markExpired → snapshot expired; sign-in baru membersihkan', () => {
    const user = { id: 'u1', email: 'ana@studio.id', name: 'Ana Putri' };
    sessionExpired.noteStatus({ signedIn: true, configured: true, user });
    expect(sessionExpired.getSnapshot()).toEqual({ expired: false, user });

    const seen: number[] = [];
    const off = sessionExpired.subscribe(() => seen.push(1));
    sessionExpired.markExpired();
    sessionExpired.markExpired(); // transisi saja yang memberi tahu
    expect(sessionExpired.getSnapshot().expired).toBe(true);
    expect(seen).toHaveLength(1);

    sessionExpired.noteStatus({ signedIn: true, configured: true, user });
    expect(sessionExpired.getSnapshot().expired).toBe(false);
    off();
  });
});

describe('login web AD-C10: rate limit 429, permintaan tidak valid (403/410)', () => {
  it('ApiError/OfflineError dari api.ts = kelas yang sama dengan apiError.ts', () => {
    expect(ApiError).toBe(apiError.ApiError);
    expect(OfflineError).toBe(apiError.OfflineError);
  });
  it('isRateLimited juga true untuk status 429 atau kode RATE_LIMITED', () => {
    expect(isRateLimited(new ApiError('RATE_LIMITED', 'too many', '', 429))).toBe(true);
    expect(isRateLimited(new ApiError('RATE_LIMITED', 'too many', '', 400))).toBe(true);
    expect(isRateLimited(new ApiError('ANY', 'x', '', 429))).toBe(true);
    expect(isRateLimited(new ApiError('EXPORT_FAILED', 'x', '', 500))).toBe(false);
    expect(gateErrorText(new ApiError('RATE_LIMITED', 'too many', '', 429))).toBe(GATE_ERRORS.ratelimit);
  });
  it('isRequestInvalid: REQUEST_EXPIRED, FORBIDDEN+403, atau status 410', () => {
    expect(isRequestInvalid(new ApiError('REQUEST_EXPIRED', 'x', '', 410))).toBe(true);
    expect(isRequestInvalid(new ApiError('FORBIDDEN', 'x', '', 403))).toBe(true);
    expect(isRequestInvalid(new ApiError('GONE', 'x', '', 410))).toBe(true);
    expect(isRequestInvalid(new ApiError('FORBIDDEN', 'x', '', 400))).toBe(false);
    expect(isRequestInvalid(new OfflineError())).toBe(false);
  });
  it('webGateErrorText mendahulukan requestInvalid; gateErrorText desktop tidak berubah', () => {
    const e = new ApiError('REQUEST_EXPIRED', 'x', '', 410);
    expect(webGateErrorText(e)).toBe(GATE_ERRORS.requestInvalid);
    expect(webGateErrorText(new ApiError('SCHEMA_INVALID', 'email is invalid', '', 400))).toBe(GATE_ERRORS.email);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(gateErrorText(e)).toBe(GATE_ERRORS.generic);
    warn.mockRestore();
  });
  it('otpIssueOf → request-invalid untuk 403/410; copy jelas', () => {
    expect(otpIssueOf(new ApiError('FORBIDDEN', 'x', '', 403))).toEqual({ kind: 'request-invalid' });
    expect(otpIssueOf(new ApiError('REQUEST_EXPIRED', 'x', '', 410))).toEqual({ kind: 'request-invalid' });
    expect(otpIssueOf(new ApiError('RATE_LIMITED', 'x', '', 429))).toEqual({ kind: 'rate-limited' });
    expect(otpIssueText({ kind: 'request-invalid' })).toBe('This sign-in request is no longer valid. Go back to the app and start again.');
  });
});
