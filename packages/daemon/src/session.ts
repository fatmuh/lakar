// lakard cloud session (spec-cloud-auth story C): the user's session token is kept in
// <dataDir>/session.json — NOT config.toml (it can change at any time, e.g. signing in again).
// Opaque token: the session is trusted for the GATE only if its Ed25519 `proof` verifies locally
// (spec-auth-hardening) — the service issues the proof at `GET /api/auth/me`, signed with the
// service private key, verified with the public key embedded here; `exp` limits
// offline use (sliding ~30 days, renewed on every /me revalidation). The file is written atomically
// (tmp + rename) mode 0600; corrupt/unknown content → treated as logged out and cleaned up.
import { createPublicKey, verify as edVerify, type KeyObject } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { LakarError, errorMessage } from '@lakar/schema';
import { writeFileAtomic } from './assets.js';

/** Account profile from the `GET /api/auth/me` response (`data.user`) — stored as is in session.json. */
export type CloudUser = { id: string; email: string; name?: string; avatarUrl?: string };

/** Session proof from the service (`data.proof` in `/api/auth/me`) — additive, old services do not send it. */
export type SessionProof = { v: 1; iat: number; exp: number; sig: string };

/** Stored session: opaque Bearer token + profile + last proof validated by the service. */
export type CloudSession = { token: string; user: CloudUser; proof?: SessionProof };

/** Session file name in dataDir (outside `docs/` — not a document). */
export const SESSION_FILE = 'session.json';

const isEnoent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

const nonEmpty = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/**
 * Service `data.user` shape → `CloudUser` (null normalized to an absent field). Unknown
 * shape → undefined — used by `load` (corrupt) and `/api/auth/me` response validation (broken).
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

/** Parse service `data.proof` → `SessionProof`; unknown shape → undefined (additive field). */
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

/** Production Ed25519 public key (SPKI DER base64) — pair of the service private key
 *  (`LAKAR_PROOF_PRIVATE_KEY` in @lakar/api). Public by design: verifies, does not sign. */
export const PROOF_PUBLIC_KEY = 'MCowBQYDK2VwAyEA1llgCrkJ0PcN5pCoKkK1g1t+Mh8m4o74d0jdxYX0OFU=';

const PROOF_PAYLOAD_V1 = 'lakar-session-v1';

/** Proof payload — MUST be byte-identical with `proofPayload` in @lakar/api. */
export const proofPayload = (userId: string, email: string, iat: number, exp: number): string =>
  `${PROOF_PAYLOAD_V1}:${JSON.stringify([userId, email, iat, exp])}`;

/** Verification key: `LAKAR_PROOF_PUBLIC_KEY` (base64 SPKI DER or PEM) overrides the production key — for tests/dev. */
export const proofPublicKey = (env: NodeJS.ProcessEnv): KeyObject | undefined => {
  const raw = env.LAKAR_PROOF_PUBLIC_KEY ?? PROOF_PUBLIC_KEY;
  try {
    return raw.includes('BEGIN') ? createPublicKey(raw) : createPublicKey({ key: Buffer.from(raw, 'base64'), format: 'der', type: 'spki' });
  } catch {
    return undefined;
  }
};

/**
 * Is the session trustworthy for gate decisions: proof present, Ed25519 signature matches the
 * session identity payload, and `exp` not passed. A hand-written file always fails —
 * without the service private key a proof cannot be forged. Also `false` when the env key is broken
 * (fail closed — not fail open).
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
 * Cloud session store: one `session.json` file in dataDir (single owner: the daemon, AD-1).
 * `load` re-reads from disk on every call — the file is small and cloud calls are rare,
 * so outside changes (manual delete) are seen right away.
 */
export class SessionStore {
  readonly path: string;
  constructor(dataDir: string) {
    this.path = join(dataDir, SESSION_FILE);
  }

  /** Stored session; no file OR corrupt content → undefined (corrupt is also cleaned up). */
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
      // Corrupt file: do not use it and do not re-read it on every status — delete (best-effort).
      await rm(this.path, { force: true }).catch(() => {});
      return undefined;
    }
    return session;
  }

  /** Save the session atomically with mode 0600 (token = credential — other users must not read it). */
  async save(session: CloudSession): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFileAtomic(this.path, `${JSON.stringify(session, null, 2)}\n`, 0o600);
  }

  /** Delete the session (logout); idempotent — no file is also success. */
  async clear(): Promise<void> {
    await rm(this.path, { force: true });
  }
}

/** Official hosted Lakar Cloud — used when `LAKAR_CLOUD_URL` is not set. */
export const DEFAULT_CLOUD_URL = 'https://api.lakar.dev';

/** Cloud service base URL without a trailing slash: `LAKAR_CLOUD_URL` if set, default
 *  {@link DEFAULT_CLOUD_URL}; `off`/`none`/`false` or empty disables the cloud (undefined). */
export const cloudBase = (env: NodeJS.ProcessEnv): string | undefined => {
  const raw = env.LAKAR_CLOUD_URL;
  if (raw === undefined) return DEFAULT_CLOUD_URL;
  const v = raw.replace(/\/+$/, '');
  if (!v || /^(off|none|false|disabled)$/i.test(v)) return undefined;
  return v;
};

/**
 * Credentials for cloud calls: `Bearer <session>` when the user is signed in, falling back to
 * `Bearer <LAKAR_CLOUD_KEY>` (admin key, compat AD-4). `authorization` undefined = no
 * credentials — same behaviour as before auth. `session` is returned so the caller can
 * clear a stale session when the service answers 401 (the env-key fallback only applies on the next
 * call — this response still fails honestly).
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

/** Time limit of light calls to the auth service (providers/me/magic/session). */
export const CLOUD_AUTH_TIMEOUT_MS = 15_000;

/**
 * Sign-in providers advertised by the service (`GET {base}/api/auth/providers` → `data.providers`,
 * e.g. `['google','github','email']`). Network/service/shape failure → EXPORT_FAILED —
 * the `start` caller deliberately fails closed (do not offer a provider that is not advertised).
 */
export async function cloudProviders(fetchFn: typeof fetch, base: string): Promise<string[]> {
  let res: Response;
  try {
    res = await fetchFn(`${base}/api/auth/providers`, { signal: AbortSignal.timeout(CLOUD_AUTH_TIMEOUT_MS) });
  } catch (e) {
    throw new LakarError('EXPORT_FAILED', `auth service ${base} cannot be reached: ${errorMessage(e)}`, {
      hint: 'check the @lakar/api service and LAKAR_CLOUD_URL, then try again',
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
    throw new LakarError('EXPORT_FAILED', `auth service answered an invalid provider list (HTTP ${res.status})`, {
      hint: 'check the @lakar/api service version (needs GET /api/auth/providers), then try again',
      retryable: res.status >= 500,
    });
  }
  return list.filter((p): p is string => typeof p === 'string' && p.length > 0);
}
