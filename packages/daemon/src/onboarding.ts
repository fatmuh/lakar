// Installation onboarding marker (spec-first-run-signin task A): `<dataDir>/onboarding.json` records
// whether the Lakar Cloud sign-in welcome screen was ever completed/skipped — per daemon install (one
// decision across windows/origins), not viewer localStorage. The file is not secret → mode 0644,
// atomic `writeFileAtomic`. Missing/corrupt file/unknown version → treated as absent
// (the file is not deleted — so the user can inspect it; manual reset = delete the file).
// The effective value is computed by `effective()`: cloud off → `disabled` (not written); marker
// `completed` → `completed`; marker `skipped` is NO LONGER trusted (spec-auth-hardening — the gate
// must not be switchable through a file the user writes) → treated as no marker;
// valid session without marker → `completed` via `existing-session`; otherwise → `pending`.
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { writeFileAtomic } from './assets.js';
import type { CloudSession } from './session.js';

/** Marker file name in dataDir (outside `docs/` — not a document). */
export const ONBOARDING_FILE = 'onboarding.json';

/** Marker value written to disk. */
export type OnboardingSignin = 'skipped' | 'completed';
/** The path that closed onboarding (audit in the file; `'skip'` = the "Continue without an account" button). */
export type OnboardingVia = 'skip' | 'google' | 'github' | 'email' | 'existing-session';
/** Effective value reported by the daemon to the viewer (`onboarding.signin` in auth status). */
export type EffectiveSignin = OnboardingSignin | 'pending' | 'disabled';

export type OnboardingState = { version: 1; signin: OnboardingSignin; via: OnboardingVia; at: string };

const isEnoent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';
const isVia = (v: unknown): v is OnboardingVia => v === 'skip' || v === 'google' || v === 'github' || v === 'email' || v === 'existing-session';

/** Parse file contents → state; unknown shape/version not 1 → undefined (file left alone). */
const parseOnboarding = (text: string): OnboardingState | undefined => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return undefined;
  const s = json as Record<string, unknown>;
  const signin = s.signin;
  const via = s.via;
  if (s.version !== 1 || (signin !== 'skipped' && signin !== 'completed') || !isVia(via)) return undefined;
  return { version: 1, signin, via, at: typeof s.at === 'string' ? s.at : '' };
};

/**
 * Onboarding marker store: one `onboarding.json` file in dataDir (single daemon owner, AD-1).
 * `load` rereads from disk on every call — the file is small and rarely accessed (auth status),
 * so outside changes (manual delete) show up immediately.
 */
export class OnboardingStore {
  readonly path: string;
  constructor(dataDir: string) {
    this.path = join(dataDir, ONBOARDING_FILE);
  }

  /** Stored marker; no file OR unknown content → undefined (file left intact). */
  async load(): Promise<OnboardingState | undefined> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (e) {
      if (isEnoent(e)) return undefined;
      throw e;
    }
    return parseOnboarding(text);
  }

  /**
   * Write the marker atomically with mode 0644 (not secret). `completed` is never downgraded to
   * `skipped` — a late POST /viewer/onboarding (skip clicked while the landing sign-in callback
   * arrives) must not reopen a gate that is already done.
   */
  async save(signin: OnboardingSignin, via: OnboardingVia): Promise<OnboardingState> {
    const cur = await this.load();
    if (cur?.signin === 'completed') return cur;
    const next: OnboardingState = { version: 1, signin, via, at: new Date().toISOString() };
    await mkdir(dirname(this.path), { recursive: true });
    await writeFileAtomic(this.path, `${JSON.stringify(next, null, 2)}\n`, 0o644);
    return next;
  }

  /**
   * Effective `onboarding.signin` value (spec table): cloud off → `disabled` (not written — when
   * cloud is turned on again the install is still `pending` and the gate shows once); marker present → its
   * content; valid session without marker → `completed` (written, via `existing-session`); otherwise
   * → `pending` (not written). The `existing-session` write is best-effort — a write failure must
   * not change the honest "signed in" status.
   */
  async effective({ cloudOn, session }: { cloudOn: boolean; session: CloudSession | undefined }): Promise<EffectiveSignin> {
    if (!cloudOn) return 'disabled';
    const marker = await this.load();
    if (marker?.signin === 'completed') return 'completed';
    if (session) {
      await this.save('completed', 'existing-session').catch(() => {});
      return 'completed';
    }
    return 'pending';
  }
}
