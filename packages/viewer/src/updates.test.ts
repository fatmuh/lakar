// Viewer updater state machine (theme.test.ts pattern: window/localStorage faked, module reloaded per test).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { displayVersion, isDesktop, isNightlyVersion, parseUpdatePolicy, updateErrorText, UPDATED_KEY, UPDATE_POLICY_KEY } from './updates.ts';

type Cmd = [cmd: string, args: Record<string, unknown> | undefined];

const META = { version: '0.10.0', currentVersion: '0.9.0', notes: 'Release notes', pubDate: '2026-11-23T00:00:00Z' };

class FakeChannel {
  onmessage: (e: unknown) => void = () => {};
  static instances: FakeChannel[] = [];
  constructor() {
    FakeChannel.instances.push(this);
  }
}

/** Install a fake __TAURI__.core; `responses` = cmd → value (throw = reject). Returns the call log. */
function tauri(responses: Record<string, unknown | (() => unknown)>): Cmd[] {
  const calls: Cmd[] = [];
  FakeChannel.instances = [];
  vi.stubGlobal('window', {
    __TAURI__: {
      core: {
        Channel: FakeChannel,
        invoke: (cmd: string, args?: Record<string, unknown>) => {
          calls.push([cmd, args]);
          const r = responses[cmd];
          const v = typeof r === 'function' ? r() : r;
          return v instanceof Error ? Promise.reject(v) : Promise.resolve(v);
        },
      },
    },
  });
  return calls;
}

let store: Map<string, string>;

beforeEach(() => {
  vi.resetModules();
  store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
});
afterEach(() => vi.unstubAllGlobals());

const load = () => import('./updates.ts');

describe('parseUpdatePolicy / isDesktop', () => {
  it('auto/ask are used, otherwise auto', () => {
    expect(parseUpdatePolicy('auto')).toBe('auto');
    expect(parseUpdatePolicy('ask')).toBe('ask');
    for (const v of ['manual', '', null, undefined, 1]) expect(parseUpdatePolicy(v)).toBe('auto');
  });
  it('isDesktop only when __TAURI__.core.invoke exists', () => {
    tauri({});
    expect(isDesktop()).toBe(true);
    vi.unstubAllGlobals();
    expect(isDesktop()).toBe(false);
    expect(isDesktop({ __TAURI__: { core: {} } })).toBe(false);
  });
});

describe('checkForUpdate', () => {
  it('null → up-to-date without an update', async () => {
    const calls = tauri({ check_update: null });
    const u = await load();
    await u.checkForUpdate();
    expect(u.getUpdateState().status).toBe('up-to-date');
    expect(u.getUpdateState().update).toBeNull();
    expect(calls).toEqual([['check_update', undefined]]);
  });
  it('metadata → available with the update info', async () => {
    tauri({ check_update: META });
    const u = await load();
    await u.checkForUpdate();
    expect(u.getUpdateState().status).toBe('available');
    expect(u.getUpdateState().update?.version).toBe('0.10.0');
  });
  it('failure → failed with a message; retrying can recover', async () => {
    let ok = false;
    tauri({ check_update: () => (ok ? META : new Error('jaringan')) });
    const u = await load();
    await u.checkForUpdate();
    expect(u.getUpdateState().status).toBe('failed');
    expect(u.getUpdateState().error).toBe('jaringan');
    ok = true;
    await u.checkForUpdate();
    expect(u.getUpdateState().status).toBe('available');
  });
  it('without __TAURI__ → no-op', async () => {
    const u = await load();
    await u.checkForUpdate();
    expect(u.getUpdateState().status).toBe('idle');
  });
});

describe('downloadUpdate', () => {
  it('progress through Channel; success → ready', async () => {
    const calls = tauri({ check_update: META, download_update: null });
    const u = await load();
    await u.checkForUpdate();
    const done = u.downloadUpdate();
    const channel = FakeChannel.instances.at(-1)!;
    channel.onmessage({ event: 'started', data: { contentLength: 100 } });
    channel.onmessage({ event: 'progress', data: { chunkLength: 40 } });
    channel.onmessage({ event: 'progress', data: { chunkLength: 60 } });
    channel.onmessage({ event: 'finished' });
    await done;
    expect(u.getUpdateState().status).toBe('ready');
    expect(u.getUpdateState().downloaded).toBe(100);
    expect(u.getUpdateState().total).toBe(100);
    const args = calls.find((c) => c[0] === 'download_update')?.[1];
    expect(args?.onProgress).toBe(channel);
  });
  it('failure → failed without a banner (status not ready)', async () => {
    tauri({ check_update: META, download_update: new Error('download failed') });
    const u = await load();
    await u.checkForUpdate();
    await u.downloadUpdate();
    expect(u.getUpdateState().status).toBe('failed');
  });
  it('not from available → no command called', async () => {
    const calls = tauri({ check_update: null });
    const u = await load();
    await u.checkForUpdate();
    await u.downloadUpdate();
    expect(calls.map((c) => c[0])).toEqual(['check_update']);
  });
});

describe('installAndRelaunch', () => {
  it('ready → install_update + relaunch_app; marker written before install', async () => {
    const calls = tauri({
      check_update: META,
      download_update: null,
      install_update: () => {
        // The marker must already exist while install runs (Windows exits mid-install).
        expect(store.get(UPDATED_KEY)).toContain('0.10.0');
      },
      relaunch_app: null,
    });
    const u = await load();
    await u.checkForUpdate();
    await u.downloadUpdate();
    await u.installAndRelaunch();
    expect(calls.map((c) => c[0])).toEqual(['check_update', 'download_update', 'install_update', 'relaunch_app']);
    expect(JSON.parse(store.get(UPDATED_KEY)!)).toEqual({ version: '0.10.0', notes: 'Release notes' });
  });
  it('install failure → failed and the marker is cleared', async () => {
    tauri({ check_update: META, install_update: new Error('install failed') });
    const u = await load();
    await u.checkForUpdate();
    await u.installAndRelaunch();
    expect(u.getUpdateState().status).toBe('failed');
    expect(store.get(UPDATED_KEY)).toBeUndefined();
  });
});

describe('initUpdates + dismissUpdated', () => {
  it('versi tersimpan == versi berjalan → justUpdated; Dismiss menghapusnya', async () => {
    store.set(UPDATED_KEY, JSON.stringify({ version: '0.10.0', notes: 'n' }));
    tauri({ app_version: '0.10.0', check_update: null });
    const u = await load();
    u.initUpdates();
    await vi.waitFor(() => expect(u.getUpdateState().status).toBe('up-to-date'));
    expect(u.getUpdateState().justUpdated?.version).toBe('0.10.0');
    u.dismissUpdated();
    expect(u.getUpdateState().justUpdated).toBeUndefined();
    expect(store.get(UPDATED_KEY)).toBeUndefined();
  });
  it('stored version differs → marker dropped, no banner', async () => {
    store.set(UPDATED_KEY, JSON.stringify({ version: '0.9.0' }));
    tauri({ app_version: '0.10.0', check_update: null });
    const u = await load();
    u.initUpdates();
    await vi.waitFor(() => expect(u.getUpdateState().status).toBe('up-to-date'));
    expect(u.getUpdateState().justUpdated).toBeUndefined();
    expect(store.get(UPDATED_KEY)).toBeUndefined();
  });
  it('auto policy → download_update in the background; ask → stops at available', async () => {
    store.set(UPDATE_POLICY_KEY, 'auto');
    let calls = tauri({ app_version: '0.9.0', check_update: META, download_update: null });
    let u = await load();
    u.initUpdates();
    await vi.waitFor(() => expect(u.getUpdateState().status).toBe('ready'));
    expect(calls.map((c) => c[0])).toEqual(['app_version', 'update_channel', 'check_update', 'download_update']);

    vi.resetModules();
    store.set(UPDATE_POLICY_KEY, 'ask');
    calls = tauri({ app_version: '0.9.0', check_update: META });
    u = await load();
    u.initUpdates();
    await vi.waitFor(() => expect(u.getUpdateState().status).toBe('available'));
    expect(calls.map((c) => c[0])).toEqual(['app_version', 'update_channel', 'check_update']);
  });
  it('idempotent and does nothing without __TAURI__', async () => {
    const u = await load();
    u.initUpdates();
    u.initUpdates();
    expect(u.getUpdateState().status).toBe('idle');
  });
  it('update_channel fails → channel undefined, check still runs', async () => {
    tauri({ app_version: '0.9.0', update_channel: new Error('unknown command'), check_update: null });
    const u = await load();
    u.initUpdates();
    await vi.waitFor(() => expect(u.getUpdateState().status).toBe('up-to-date'));
    expect(u.getUpdateState().channel).toBeUndefined();
  });
  it('update_channel succeeds → channel + saved from the response', async () => {
    tauri({ app_version: '0.9.0', update_channel: { channel: 'nightly', saved: true }, check_update: null });
    const u = await load();
    u.initUpdates();
    await vi.waitFor(() => expect(u.getUpdateState().channel).toBe('nightly'));
    expect(u.getUpdateState().channelSaved).toBe(true);
  });
});

describe('helper murni', () => {
  it('isNightlyVersion recognizes the -nightly and -nightly.<ts> suffixes', () => {
    expect(isNightlyVersion('0.1.9-nightly.202611251800')).toBe(true);
    expect(isNightlyVersion('0.1.9-nightly')).toBe(true);
    expect(isNightlyVersion('0.1.9')).toBe(false);
    expect(isNightlyVersion('0.1.9-rc1')).toBe(false);
    expect(isNightlyVersion(undefined)).toBe(false);
  });
  it('displayVersion maps the nightly pattern, otherwise raw', () => {
    expect(displayVersion('0.1.9-nightly.202611251800')).toBe('0.1.9 Nightly (2026-11-25)');
    expect(displayVersion('0.1.8')).toBe('0.1.8');
    expect(displayVersion('0.1.9-nightly')).toBe('0.1.9-nightly');
  });
  it('updateErrorText maps prefixes per channel', () => {
    expect(updateErrorText(undefined, 'stable')).toBeUndefined();
    expect(updateErrorText('CHANNEL_CHANGED: x', 'nightly')).toBeUndefined();
    expect(updateErrorText('RELEASE_NOT_FOUND: x', 'nightly')).toContain('No nightly build is available');
    expect(updateErrorText('RELEASE_NOT_FOUND: x', 'stable')).toContain('latest release');
    expect(updateErrorText('jaringan putus', 'stable')).toBe('jaringan putus');
  });
});

describe('changeUpdateChannel', () => {
  it('set_update_channel → check_update → (auto) download_update', async () => {
    store.set(UPDATE_POLICY_KEY, 'auto');
    const calls = tauri({
      update_channel: { channel: 'stable', saved: false },
      set_update_channel: { channel: 'nightly', saved: true },
      check_update: META,
      download_update: null,
    });
    const u = await load();
    await u.checkForUpdate();
    // state.channel is still undefined until update_channel is loaded (init); set by hand to test:
    // update_channel has not been called here, so use the state as is — channel undefined ≠ 'nightly' → continue.
    await u.changeUpdateChannel('nightly');
    await vi.waitFor(() => expect(u.getUpdateState().status).toBe('ready'));
    expect(calls.map((c) => c[0])).toEqual(['check_update', 'set_update_channel', 'check_update', 'download_update']);
    expect(u.getUpdateState().channel).toBe('nightly');
    expect(u.getUpdateState().channelSaved).toBe(true);
  });
  it('ask policy → check only, no download', async () => {
    store.set(UPDATE_POLICY_KEY, 'ask');
    const calls = tauri({ set_update_channel: { channel: 'nightly', saved: true }, check_update: META });
    const u = await load();
    await u.changeUpdateChannel('nightly');
    expect(u.getUpdateState().status).toBe('available');
    expect(calls.map((c) => c[0])).toEqual(['set_update_channel', 'check_update']);
  });
  it('same choice / busy → no command called', async () => {
    const calls = tauri({ update_channel: { channel: 'stable', saved: false }, set_update_channel: null, check_update: null });
    const u = await load();
    u.initUpdates();
    await vi.waitFor(() => expect(u.getUpdateState().channel).toBe('stable'));
    await u.changeUpdateChannel('stable');
    expect(calls.map((c) => c[0])).not.toContain('set_update_channel');
  });
  it('set fails → channelError save, old channel kept', async () => {
    const calls = tauri({
      update_channel: { channel: 'stable', saved: false },
      set_update_channel: new Error('write failed'),
      check_update: null,
    });
    const u = await load();
    u.initUpdates();
    await vi.waitFor(() => expect(u.getUpdateState().channel).toBe('stable'));
    calls.length = 0; // buang panggilan init (app_version/update_channel/check_update)
    await u.changeUpdateChannel('nightly');
    expect(u.getUpdateState().channelError).toBe('save');
    expect(u.getUpdateState().channel).toBe('stable');
    expect(calls.map((c) => c[0])).toEqual(['set_update_channel']);
  });
  it('CHANNEL_CHANGED from check is ignored (not failed)', async () => {
    tauri({ check_update: new Error('CHANNEL_CHANGED: update channel changed while checking') });
    const u = await load();
    await u.checkForUpdate();
    expect(u.getUpdateState().status).not.toBe('failed');
  });
});
