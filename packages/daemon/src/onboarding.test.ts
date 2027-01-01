// OnboardingStore tests (spec-first-run-signin task A): per-install marker at
// <dataDir>/onboarding.json — missing/corrupt file/unknown version → treated as absent
// (file left alone); `effective()` follows the spec table (cloud off → disabled without writing; marker
// `completed` → completed; marker `skipped` is NO LONGER trusted — spec-auth-hardening;
// session without marker → completed via existing-session; otherwise → pending).
// `completed` is never downgraded to `skipped` (a late skip does not reopen the gate).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OnboardingStore, type OnboardingState } from './index.js';
import type { CloudSession } from './session.js';

const SESSION: CloudSession = { token: 'sess-token-1', user: { id: 'u-1', email: 'adi@example.com' } };

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-onboarding-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function store(): Promise<{ s: OnboardingStore; path: string }> {
  const dir = await mkdtemp(join(root, 'data-'));
  const s = new OnboardingStore(dir);
  return { s, path: join(dir, 'onboarding.json') };
}

describe('OnboardingStore.load/save', () => {
  it('no file → undefined; save → full state written atomically as 0644; load → same value', async () => {
    const { s, path } = await store();
    expect(await s.load()).toBeUndefined();
    const st = await s.save('skipped', 'skip');
    expect(st).toEqual({ version: 1, signin: 'skipped', via: 'skip', at: expect.any(String) });
    expect((await stat(path)).mode & 0o777).toBe(0o644);
    expect(await s.load()).toEqual(st);
    // The file is valid JSON the user can inspect.
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ version: 1, signin: 'skipped', via: 'skip' });
  });

  it('completed is not downgraded: save skipped after completed → stays completed (old contents)', async () => {
    const { s } = await store();
    const done = await s.save('completed', 'google');
    const again = await s.save('skipped', 'skip');
    expect(again).toEqual(done);
    expect((await s.load())!.signin).toBe('completed');
    // The other way is fine: skipped → completed (sign-in after skip must upgrade).
    const { s: s2 } = await store();
    await s2.save('skipped', 'skip');
    expect((await s2.save('completed', 'github')).signin).toBe('completed');
  });

  it('corrupt file/unknown version → undefined and the file is NOT deleted (the user can inspect it)', async () => {
    const { s, path } = await store();
    await writeFile(path, '{this is not json', 'utf8');
    expect(await s.load()).toBeUndefined();
    expect(existsSync(path)).toBe(true);
    await writeFile(path, JSON.stringify({ version: 99, signin: 'skipped', via: 'skip' }), 'utf8');
    expect(await s.load()).toBeUndefined();
    expect(existsSync(path)).toBe(true);
    await writeFile(path, JSON.stringify({ version: 1, signin: 'ngawur', via: 'skip' }), 'utf8');
    expect(await s.load()).toBeUndefined();
  });
});

describe('OnboardingStore.effective', () => {
  it('cloud off → disabled, writes nothing', async () => {
    const { s, path } = await store();
    expect(await s.effective({ cloudOn: false, session: undefined })).toBe('disabled');
    expect(existsSync(path)).toBe(false);
    // No marker is written either, even with a session.
    expect(await s.effective({ cloudOn: false, session: SESSION })).toBe('disabled');
    expect(existsSync(path)).toBe(false);
  });

  it('skipped marker NOT trusted → treated as no marker (pending / completed via session); completed marker still wins', async () => {
    const { s } = await store();
    await s.save('skipped', 'skip');
    expect(await s.effective({ cloudOn: true, session: undefined })).toBe('pending');
    // Valid session + skipped marker → completed (the marker self-heals to existing-session).
    expect(await s.effective({ cloudOn: true, session: SESSION })).toBe('completed');
    expect((await s.load())!.signin).toBe('completed');
    const { s: s2 } = await store();
    await s2.save('completed', 'google');
    expect(await s2.effective({ cloudOn: true, session: undefined })).toBe('completed');
  });

  it('valid session without marker → completed + written via existing-session', async () => {
    const { s, path } = await store();
    expect(await s.effective({ cloudOn: true, session: SESSION })).toBe('completed');
    const written = JSON.parse(await readFile(path, 'utf8')) as OnboardingState;
    expect(written.signin).toBe('completed');
    expect(written.via).toBe('existing-session');
  });

  it('no marker, no session → pending (not written)', async () => {
    const { s, path } = await store();
    expect(await s.effective({ cloudOn: true, session: undefined })).toBe('pending');
    expect(existsSync(path)).toBe(false);
  });
});
