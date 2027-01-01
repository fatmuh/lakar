// Session cloud lakard (spec-cloud-auth story C): token session pengguna disimpan di
// <dataDir>/session.json — BUKAN config.toml (bisa berubah sewaktu-waktu, mis. login ulang).
// Token opaque: session dipercaya untuk GATE hanya bila `proof` Ed25519-nya terverifikasi lokal
// (spec-auth-hardening) — proof diterbitkan service di `GET /api/auth/me`, ditandatangani dengan
// private key service, diverifikasi dengan public key yang di-embed di sini; `exp` membatasi
// pemakaian offline (sliding ~30 hari, diperbarui tiap revalidasi /me). File ditulis atomik
// (tmp + rename) mode 0600; isi korup/tak dikenal → diperlakukan logged-out dan dibersihkan.
import { createPublicKey, verify as edVerify, type KeyObject } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { LakarError, errorMessage } from '@lakar/schema';
import { writeFileAtomic } from './assets.js';

/** Profil akun dari respons `GET /api/auth/me` (`data.user`) — disimpan apa adanya di session.json. */
export type CloudUser = { id: string; email: string; name?: string; avatarUrl?: string };

/** Bukti session dari service (`data.proof` di `/api/auth/me`) — aditif, service lama tak mengirimnya. */
export type SessionProof = { v: 1; iat: number; exp: number; sig: string };

/** Session yang tersimpan: token Bearer opaque + profil + proof terakhir yang divalidasi service. */
export type CloudSession = { token: string; user: CloudUser; proof?: SessionProof };

/** Nama file session di dataDir (di luar `docs/` — bukan dokumen). */
export const SESSION_FILE = 'session.json';

const isEnoent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

const nonEmpty = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/**
 * Bentuk `data.user` service → `CloudUser` (null dinormalkan ke field tak ada). Bentuk tak
 * dikenal → undefined — dipakai `load` (korup) dan validasi respons `/api/auth/me` (rusak).
 */
export const cloudUserOf = (v: unknown): CloudUser | undefined => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const u = v as Record<string, unknown>;
  const id = nonEmpty(u.id);
  const email = nonEmpty(u.email);
  if (!id || !email) return undefined;
  const name = nonEmpty(u.name);
  const avatarUrl = nonEmpty(u.avatarUrl);
  return { id, email, ...(name ? { name } : {}), ...(avatarUrl ? { avatarUrl } : {}) };
};

/** Parse `data.proof` service → `SessionProof`; bentuk tak dikenal → undefined (field aditif). */
export const proofOf = (v: unknown): SessionProof | undefined => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const p = v as Record<string, unknown>;
  return p.v === 1 && typeof p.iat === 'number' && typeof p.exp === 'number' && nonEmpty(p.sig)
    ? { v: 1, iat: p.iat, exp: p.exp, sig: p.sig as string }
    : undefined;
};

const parseSession = (text: string): CloudSession | undefined => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return undefined;
  const s = json as Record<string, unknown>;
  const token = nonEmpty(s.token);
  const user = cloudUserOf(s.user);
  const proof = proofOf(s.proof);
  return token && user ? { token, user, ...(proof ? { proof } : {}) } : undefined;
};

/** Public key Ed25519 produksi (SPKI DER base64) — pasangan private key service
 *  (`LAKAR_PROOF_PRIVATE_KEY` di @lakar/api). Public by design: menverifikasi, tidak menandatangani. */
export const PROOF_PUBLIC_KEY = 'MCowBQYDK2VwAyEA1llgCrkJ0PcN5pCoKkK1g1t+Mh8m4o74d0jdxYX0OFU=';

const PROOF_PAYLOAD_V1 = 'lakar-session-v1';

/** Payload proof — HARUS byte-identik dengan `proofPayload` di @lakar/api. */
export const proofPayload = (userId: string, email: string, iat: number, exp: number): string =>
  `${PROOF_PAYLOAD_V1}:${JSON.stringify([userId, email, iat, exp])}`;

/** Key verifikasi: `LAKAR_PROOF_PUBLIC_KEY` (base64 SPKI DER atau PEM) menimpa key produksi — untuk tes/dev. */
export const proofPublicKey = (env: NodeJS.ProcessEnv): KeyObject | undefined => {
  const raw = env.LAKAR_PROOF_PUBLIC_KEY ?? PROOF_PUBLIC_KEY;
  try {
    return raw.includes('BEGIN') ? createPublicKey(raw) : createPublicKey({ key: Buffer.from(raw, 'base64'), format: 'der', type: 'spki' });
  } catch {
    return undefined;
  }
};

/**
 * Session layak dipercaya untuk keputusan gate: proof ada, signature Ed25519 cocok atas
 * payload identitas session, dan `exp` belum lewat. File tulisan tangan selalu gagal —
 * tanpa private key service, proof tidak bisa dipalsukan. `false` juga saat key env rusak
 * (fail-closed — bukan fail-open).
 */
export const verifySessionProof = (session: CloudSession, env: NodeJS.ProcessEnv): boolean => {
  const p = session.proof;
  const key = proofPublicKey(env);
  if (!p || !key || p.exp * 1000 <= Date.now()) return false;
  try {
    return edVerify(null, Buffer.from(proofPayload(session.user.id, session.user.email, p.iat, p.exp)), key, Buffer.from(p.sig, 'base64url'));
  } catch {
    return false;
  }
};

/**
 * Store session cloud: satu file `session.json` di dataDir (pemilik tunggal daemon, AD-1).
 * `load` membaca ulang dari disk setiap panggil — file kecil dan panggilan cloud jarang,
 * jadi perubahan dari luar (hapus manual) langsung terlihat.
 */
export class SessionStore {
  readonly path: string;
  constructor(dataDir: string) {
    this.path = join(dataDir, SESSION_FILE);
  }

  /** Session tersimpan; tidak ada file ATAU isi korup → undefined (korup sekaligus dibersihkan). */
  async load(): Promise<CloudSession | undefined> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (e) {
      if (isEnoent(e)) return undefined;
      throw e;
    }
    const session = parseSession(text);
    if (!session) {
      // File korup: jangan dipakai dan jangan dibaca ulang tiap status — hapus (best-effort).
      await rm(this.path, { force: true }).catch(() => {});
      return undefined;
    }
    return session;
  }

  /** Simpan session atomik mode 0600 (token = kredensial — tidak boleh terbaca pengguna lain). */
  async save(session: CloudSession): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFileAtomic(this.path, `${JSON.stringify(session, null, 2)}\n`, 0o600);
  }

  /** Hapus session (logout); idempoten — tidak ada file pun sukses. */
  async clear(): Promise<void> {
    await rm(this.path, { force: true });
  }
}

/** Lakar Cloud hosted resmi — dipakai saat `LAKAR_CLOUD_URL` tidak diset. */
export const DEFAULT_CLOUD_URL = 'https://api.lakar.dev';

/** Basis URL service cloud tanpa garis miring ujung: `LAKAR_CLOUD_URL` bila diset, default
 *  {@link DEFAULT_CLOUD_URL}; `off`/`none`/`false` atau kosong menonaktifkan cloud (undefined). */
export const cloudBase = (env: NodeJS.ProcessEnv): string | undefined => {
  const raw = env.LAKAR_CLOUD_URL;
  if (raw === undefined) return DEFAULT_CLOUD_URL;
  const v = raw.replace(/\/+$/, '');
  if (!v || /^(off|none|false|disabled)$/i.test(v)) return undefined;
  return v;
};

/**
 * Kredensial untuk panggilan cloud: `Bearer <session>` bila pengguna sign-in, jatuh ke
 * `Bearer <LAKAR_CLOUD_KEY>` (admin key, compat AD-4). `authorization` undefined = tanpa
 * kredensial — perilaku sama seperti sebelum auth. `session` dikembalikan supaya pemanggil bisa
 * membersihkan session basi saat service menjawab 401 (fallback env-key baru jalan panggil
 * berikutnya — respons kali ini tetap gagal jujur).
 */
export async function cloudAuth(
  store: SessionStore | undefined,
  env: NodeJS.ProcessEnv,
): Promise<{ authorization: string | undefined; session: CloudSession | undefined }> {
  const session = await store?.load();
  if (session) return { authorization: `Bearer ${session.token}`, session };
  const key = env.LAKAR_CLOUD_KEY;
  return { authorization: key ? `Bearer ${key}` : undefined, session: undefined };
}

/** Batas waktu panggilan ringan ke service auth (providers/me/magic/session). */
export const CLOUD_AUTH_TIMEOUT_MS = 15_000;

/**
 * Provider sign-in yang diiklankan service (`GET {base}/api/auth/providers` → `data.providers`,
 * mis. `['google','github','email']`). Kegagalan jaringan/service/bentuk → EXPORT_FAILED —
 * pemanggil `start` sengaja fail-closed (jangan menawarkan provider yang tidak diiklankan).
 */
export async function cloudProviders(fetchFn: typeof fetch, base: string): Promise<string[]> {
  let res: Response;
  try {
    res = await fetchFn(`${base}/api/auth/providers`, { signal: AbortSignal.timeout(CLOUD_AUTH_TIMEOUT_MS) });
  } catch (e) {
    throw new LakarError('EXPORT_FAILED', `service auth ${base} tidak bisa dihubungi: ${errorMessage(e)}`, {
      hint: 'periksa service @lakar/api dan LAKAR_CLOUD_URL, lalu coba lagi',
      retryable: true,
    });
  }
  let payload: { ok?: boolean; data?: { providers?: unknown } };
  try {
    payload = (await res.json()) as typeof payload;
  } catch {
    payload = {};
  }
  const list = payload.data?.providers;
  if (!res.ok || payload.ok !== true || !Array.isArray(list)) {
    throw new LakarError('EXPORT_FAILED', `service auth menjawab daftar provider tidak valid (HTTP ${res.status})`, {
      hint: 'periksa versi service @lakar/api (butuh GET /api/auth/providers), lalu coba lagi',
      retryable: res.status >= 500,
    });
  }
  return list.filter((p): p is string => typeof p === 'string' && p.length > 0);
}
