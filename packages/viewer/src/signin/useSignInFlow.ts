// State machine alur sign-in Lakar Cloud (spec-first-run-signin task C, dipindah dari `useCloudSignIn` untuk
// AD-C10): `out → waiting → sent/otp-sent` + busy/error/sentTo. Backend diinjeksi (`SignInBackend`) sehingga
// modul ini tidak mengimpor klien daemon — bundle login web memakainya dengan backend endpoint JSON api.
// Event SSE `auth` sengaja ditangani pemanggil (masing-masing punya reaksi beda: reload status, tutup gate).
import { useRef, useState } from 'react';
import type { CloudUser } from '../api';
import { GATE_ERRORS, gateErrorText } from '../cloudAuth';
import type { SignInBackend } from './backend';

/** Fase alur sign-in: tombol (out) → menunggu callback browser (waiting) → magic link terkirim (sent). */
export type SignInPhase = 'out' | 'waiting' | 'sent' | 'otp-sent';
/**
 * Hasil aksi sign-in — error asli tetap tersedia untuk klasifikasi UI (OTP/rate-limit/offline).
 * `navigating`: tab sedang berpindah ke halaman berikutnya (login web) — pemanggil tidak menampilkan sukses.
 */
export type SignInResult = { ok: true; user?: CloudUser; navigating?: boolean } | { ok: false; error: unknown };

export type SignInFlowOptions = {
  /** Pemetaan error → teks UI (default copy gate `gateErrorText`). */
  formatError?: (e: unknown) => string;
  /** Pesan saat `window.open` diblokir browser (copy gate bila dipakai di sana). */
  popupError?: string;
  /** Pesan saat service tidak mengembalikan URL OAuth (copy gate bila dipakai di sana). */
  noUrlError?: string;
  /** Fase awal (login web: bootstrap `view:'otp'` langsung membuka layar kode). */
  initialPhase?: SignInPhase;
  /** Alamat email yang sudah dikirimi kode/link (pasangan `initialPhase`). */
  initialSentTo?: string;
  /** Error awal (banner bootstrap login web). */
  initialError?: string;
};

export type CloudSignIn = {
  phase: SignInPhase;
  setPhase: (p: SignInPhase) => void;
  /** Operasi yang sedang jalan ('google'|'github'|'email'|'otp') — tombol lain disabled selama busy. */
  busy: string | undefined;
  error: string | undefined;
  setError: (e: string | undefined) => void;
  /** Alamat tujuan magic link terakhir (untuk Resend). */
  sentTo: string;
  /** Provider OAuth yang terakhir dibuka (untuk copy "…a {Google|GitHub} sign-in page"). */
  waitingProvider: 'google' | 'github' | undefined;
  /** Buka alur OAuth; fase → `waiting` bila dibuka di jendela lain, tetap `out` (busy) bila tab berpindah. */
  start: (provider: 'google' | 'github') => Promise<void>;
  /** Buka ulang URL OAuth terakhir ("Open browser again" — nonce valid 15 menit). */
  reopen: () => Promise<void>;
  /** Kirim email sign-in lalu tampilkan layar magic link; fase → `sent` saat berhasil. */
  sendLink: (to: string) => Promise<SignInResult>;
  /** Kirim email sign-in yang sama lalu tampilkan layar kode; fase → `otp-sent` saat berhasil. */
  sendCode: (to: string) => Promise<SignInResult>;
  /** Verifikasi kode OTP; berhasil = session sudah dibuat (desktop) atau tab berpindah (web). */
  verifyOtp: (code: string) => Promise<SignInResult>;
  /** Kembali ke fase `out` (Cancel waiting / "Use a different email"). */
  cancel: () => void;
  /** Bersihkan semua state (sign-out selesai). */
  reset: () => void;
};

export function useSignInFlow(backend: SignInBackend, opts: SignInFlowOptions = {}): CloudSignIn {
  const formatError = opts.formatError ?? gateErrorText;
  const popupError = opts.popupError ?? GATE_ERRORS.popup;
  const noUrlError = opts.noUrlError ?? 'The sign-in service did not return a URL — try another method.';
  const [phase, setPhase] = useState<SignInPhase>(opts.initialPhase ?? 'out');
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(opts.initialError);
  const [sentTo, setSentTo] = useState(opts.initialSentTo ?? '');
  const [waitingProvider, setWaitingProvider] = useState<'google' | 'github' | undefined>(undefined);
  /** Pembuka ulang OAuth terakhir — "Open browser again" memakai nonce yang sama (masih valid 15 menit). */
  const lastReopen = useRef<(() => Promise<void>) | undefined>(undefined);

  const start = async (provider: 'google' | 'github') => {
    if (busy) return;
    setBusy(provider);
    setError(undefined);
    // Tab berpindah ke provider → busy dibiarkan ("Opening…") sampai halaman benar-benar diganti.
    let navigating = false;
    try {
      // Dipanggil sinkron di click handler: backend membuka jendelanya sebelum await pertama.
      const out = await backend.startOAuth(provider);
      if (out.kind === 'opened') {
        lastReopen.current = out.reopen;
        setWaitingProvider(provider);
        setPhase('waiting');
      } else if (out.kind === 'navigating') {
        navigating = true;
      } else if (out.kind === 'blocked') {
        setError(popupError);
      } else {
        setError(noUrlError);
      }
    } catch (e) {
      setError(formatError(e));
    } finally {
      if (!navigating) setBusy(undefined);
    }
  };

  const reopen = async () => {
    await lastReopen.current?.();
  };

  /** Email sign-in: SATU email service selalu membawa kode + magic link. `method` hanya memilih
   *  layar yang dibuka dulu; berpindah "Use the link instead"/"Enter a code instead" tidak mengirim ulang. */
  const sendEmail = async (to: string, method: 'link' | 'otp'): Promise<SignInResult> => {
    const target = to.trim();
    if (busy || !target) return { ok: false, error: new Error('empty email') };
    setBusy('email');
    setError(undefined);
    try {
      await backend.sendEmail(target, method);
      setSentTo(target);
      setPhase(method === 'otp' ? 'otp-sent' : 'sent');
      return { ok: true };
    } catch (e) {
      setError(formatError(e));
      return { ok: false, error: e };
    } finally {
      setBusy(undefined);
    }
  };

  const sendLink = (to: string) => sendEmail(to, 'link');
  const sendCode = (to: string) => sendEmail(to, 'otp');

  /** Verify in-place: respons sukses berarti session sudah dibuat — tanpa callback browser. */
  const verifyOtp = async (code: string): Promise<SignInResult> => {
    if (busy || !sentTo) return { ok: false, error: new Error('no otp sign-in pending') };
    setBusy('otp');
    setError(undefined);
    let navigating = false;
    try {
      // Respons verify sendiri sudah membawa user — teruskan ke pemanggil. Ini penting di
      // jaringan yang menahan SSE (reverse proxy buffering): gate tidak boleh bergantung pada
      // event `auth` semata untuk menutup layar sign-in.
      const r = await backend.verifyOtp(sentTo, code);
      if (r.navigating === true) {
        // Login web: tab berpindah ke redirect — input tetap nonaktif sampai halaman diganti.
        navigating = true;
        return { ok: true, user: r.user, navigating: true };
      }
      return { ok: true, user: r.user };
    } catch (e) {
      setError(formatError(e));
      return { ok: false, error: e };
    } finally {
      if (!navigating) setBusy(undefined);
    }
  };

  const cancel = () => setPhase('out');

  const reset = () => {
    setPhase('out');
    setSentTo('');
    setWaitingProvider(undefined);
    lastReopen.current = undefined;
    setError(undefined);
  };

  return { phase, setPhase, busy, error, setError, sentTo, waitingProvider, start, reopen, sendLink, sendCode, verifyOtp, cancel, reset };
}
