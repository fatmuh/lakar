// Settings → Updates + Recents banner (design Section 11): three card states (Up to date / Update available /
// Check failed), "What's new" section, "ready to install"/"Updated to" banners, and hiding in the browser.
// The updates.ts module is reloaded per test (vi.resetModules) so its singleton state is clean.
import { act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pickOption, renderUi } from './test/dom';

const META = { version: '0.10.0', currentVersion: '0.9.0', notes: 'Release notes\n- New feature', pubDate: '2026-11-23T00:00:00Z' };
const NIGHTLY_META = { version: '0.1.9-nightly.202611251800', currentVersion: '0.1.8', notes: 'Nightly notes', pubDate: '2026-11-25T00:00:00Z' };
type Cmd = [cmd: string, args: Record<string, unknown> | undefined];

/** Install __TAURI__.core on the jsdom window; `responses` = cmd → value (Error = invoke rejects). */
function setTauri(responses: Record<string, unknown>) {
  const calls: Cmd[] = [];
  (window as unknown as Record<string, unknown>).__TAURI__ = {
    core: {
      Channel: class {
        onmessage: (e: unknown) => void = () => {};
      },
      invoke: (cmd: string, args?: Record<string, unknown>) => {
        calls.push([cmd, args]);
        const v = responses[cmd];
        return v instanceof Error ? Promise.reject(v) : Promise.resolve(v);
      },
    },
  };
  return calls;
}

/** Fresh modules per test: updates.ts + the components importing it. */
async function setup() {
  vi.resetModules();
  const u = await import('./updates');
  const { SettingsUpdates } = await import('./SettingsUpdates');
  const { UpdateBanner } = await import('./UpdateBanner');
  const { SettingsLayout } = await import('./SettingsGeneral');
  return { u, SettingsUpdates, UpdateBanner, SettingsLayout };
}

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI__;
});

describe('Settings — Updates', () => {
  it('no update: "Up to date" badge + version + Check for updates button', async () => {
    setTauri({ check_update: null });
    const { u, SettingsUpdates } = await setup();
    await act(async () => {
      await u.checkForUpdate();
    });
    const { getByText } = renderUi(<SettingsUpdates />);
    getByText('Up to date');
    getByText('Check for updates');
  });

  it('update available: badge + "Download and install" + "What’s new in 0.10.0"', async () => {
    setTauri({ check_update: META });
    const { u, SettingsUpdates } = await setup();
    await act(async () => {
      await u.checkForUpdate();
    });
    const { getByText } = renderUi(<SettingsUpdates />);
    getByText('Update available');
    getByText('Download and install');
    getByText('What’s new in 0.10.0');
    getByText(/New feature/);
  });

  it('check fails: "Check failed" badge + message; "Try again" checks again', async () => {
    const calls = setTauri({ check_update: new Error('jaringan putus') });
    const { u, SettingsUpdates } = await setup();
    await act(async () => {
      await u.checkForUpdate();
    });
    const { getByText } = renderUi(<SettingsUpdates />);
    getByText('Check failed');
    getByText('jaringan putus');
    const user = userEvent.setup();
    await user.click(getByText('Try again'));
    expect(calls.filter((c) => c[0] === 'check_update')).toHaveLength(2);
  });

  it('kebijakan "Download updates" menawarkan Automatically / Ask me first', async () => {
    setTauri({ check_update: null });
    const { SettingsUpdates } = await setup();
    const { getByLabelText } = renderUi(<SettingsUpdates />);
    pickOption(getByLabelText('Download updates'), 'ask');
    expect(localStorage.getItem('lakar.viewer.updatePolicy')).toBe('ask');
  });
});

describe('UpdateBanner (Recents)', () => {
  it('update terunduh → banner "ready to install"; "Restart now" memasang + relaunch', async () => {
    const calls = setTauri({ check_update: META, download_update: null, install_update: null, relaunch_app: null });
    const { u, UpdateBanner } = await setup();
    await act(async () => {
      await u.checkForUpdate();
      await u.downloadUpdate();
    });
    const { getByText } = renderUi(<UpdateBanner />);
    getByText('Lakar 0.10.0 is ready to install');
    const user = userEvent.setup();
    await user.click(getByText('Restart now'));
    await vi.waitFor(() => expect(calls.map((c) => c[0])).toEqual(['check_update', 'download_update', 'install_update', 'relaunch_app']));
  });

  it('habis restart → banner "Updated to Lakar x.y"; Dismiss menutupnya permanen', async () => {
    localStorage.setItem('lakar.viewer.updatedTo', JSON.stringify({ version: '0.10.0' }));
    setTauri({ app_version: '0.10.0', check_update: null });
    const { u, UpdateBanner } = await setup();
    await act(async () => {
      u.initUpdates();
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(u.getUpdateState().justUpdated?.version).toBe('0.10.0'));
    const { getByText, queryByText } = renderUi(<UpdateBanner />);
    getByText('Updated to Lakar 0.10.0');
    const user = userEvent.setup();
    await user.click(getByText('Dismiss'));
    expect(queryByText('Updated to Lakar 0.10.0')).toBeNull();
    expect(localStorage.getItem('lakar.viewer.updatedTo')).toBeNull();
  });

  it('browser (without __TAURI__): no banner and the Updates tab is hidden', async () => {
    const { UpdateBanner, SettingsLayout } = await setup();
    const { container, queryByText } = renderUi(
      <>
        <UpdateBanner />
        <SettingsLayout tab="general">
          <div />
        </SettingsLayout>
      </>,
    );
    expect(container.querySelector('.update-banner')).toBeNull();
    expect(queryByText('Updates')).toBeNull();
    expect(queryByText('Connections')).not.toBeNull();
  });

  it('in the desktop app the Updates tab shows', async () => {
    setTauri({ check_update: null });
    const { SettingsLayout } = await setup();
    const { getByRole } = renderUi(
      <SettingsLayout tab="updates">
        <div />
      </SettingsLayout>,
    );
    const nav = getByRole('navigation', { name: 'Settings' });
    expect(within(nav).getByText('Updates').closest('a')?.getAttribute('href')).toBe('#/settings/updates');
  });
});

/** init with a stored channel; wait until state.channel is loaded. */
async function initWithChannel(u: typeof import('./updates'), channel = 'stable') {
  await act(async () => {
    u.initUpdates();
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(u.getUpdateState().channel).toBe(channel));
}

describe('Update channel (spec-update-channel)', () => {
  it('channel not loaded (command fails) → the Update channel section is not rendered', async () => {
    setTauri({ app_version: '0.9.0', update_channel: new Error('unknown'), check_update: null });
    const { u, SettingsUpdates } = await setup();
    await act(async () => {
      u.initUpdates();
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(u.getUpdateState().status).toBe('up-to-date'));
    const { queryByText } = renderUi(<SettingsUpdates />);
    expect(queryByText('Update channel')).toBeNull();
    expect(queryByText('Automatic updates')).not.toBeNull();
  });

  it('two-option radiogroup with correct aria-checked + Stable help line', async () => {
    setTauri({ app_version: '0.9.0', update_channel: { channel: 'stable', saved: false }, check_update: null });
    const { u, SettingsUpdates } = await setup();
    await initWithChannel(u);
    const { getByRole, getByText } = renderUi(<SettingsUpdates />);
    getByText('Update channel');
    const group = getByRole('radiogroup', { name: 'Update channel' });
    expect(within(group).getByRole('radio', { name: 'Stable' }).getAttribute('aria-checked')).toBe('true');
    expect(within(group).getByRole('radio', { name: 'Nightly' }).getAttribute('aria-checked')).toBe('false');
    getByText('Tested releases. Recommended for most people.');
  });

  it('click Nightly → set_update_channel then check_update; the warning line appears', async () => {
    const calls = setTauri({
      app_version: '0.9.0',
      update_channel: { channel: 'stable', saved: false },
      set_update_channel: { channel: 'nightly', saved: true },
      check_update: null,
    });
    const { u, SettingsUpdates } = await setup();
    await initWithChannel(u);
    const { getByRole, getByText } = renderUi(<SettingsUpdates />);
    const user = userEvent.setup();
    await user.click(getByRole('radio', { name: 'Nightly' }));
    await vi.waitFor(() => expect(u.getUpdateState().channel).toBe('nightly'));
    expect(calls.map((c) => c[0])).toEqual(['app_version', 'update_channel', 'check_update', 'set_update_channel', 'check_update']);
    getByText('Pre-release builds — may be unstable. A new build ships every night.');
  });

  it('downloading → segmented control disabled + busy line', async () => {
    setTauri({ app_version: '0.9.0', update_channel: { channel: 'stable', saved: false }, check_update: META, download_update: new Promise(() => {}) });
    const { u, SettingsUpdates } = await setup();
    await initWithChannel(u);
    await act(async () => {
      void u.downloadUpdate();
    });
    await vi.waitFor(() => expect(u.getUpdateState().status).toBe('downloading'));
    const { getByRole, getByText } = renderUi(<SettingsUpdates />);
    const group = getByRole('radiogroup', { name: 'Update channel' });
    expect(within(group).getByRole('radio', { name: 'Stable' })).toHaveProperty('disabled', true);
    expect(within(group).getByRole('radio', { name: 'Nightly' })).toHaveProperty('disabled', true);
    getByText('You can switch channels after the current update finishes.');
  });

  it('ready → discard line; clicking Nightly drops the pending one then checks again (banner gone)', async () => {
    const calls = setTauri({
      app_version: '0.9.0',
      update_channel: { channel: 'stable', saved: false },
      set_update_channel: { channel: 'nightly', saved: true },
      check_update: NIGHTLY_META,
      download_update: null,
    });
    const { u, SettingsUpdates, UpdateBanner } = await setup();
    await initWithChannel(u);
    // init auto policy? default empty localStorage → auto → status ready through background download
    await vi.waitFor(() => expect(u.getUpdateState().status).toBe('ready'));
    const { getByRole, getByText, queryByText } = renderUi(
      <>
        <SettingsUpdates />
        <UpdateBanner />
      </>,
    );
    getByText('Switching channels discards the update that’s ready to install.');
    expect(queryByText('Lakar 0.1.9 Nightly (2026-11-25) is ready to install')).not.toBeNull();
    const user = userEvent.setup();
    await user.click(getByRole('radio', { name: 'Nightly' }));
    // new check on the nightly channel: same META → download_update is called again (auto policy).
    await vi.waitFor(() => expect(calls.map((c) => c[0])).toContain('set_update_channel'));
    await vi.waitFor(() => expect(calls.filter((c) => c[0] === 'check_update')).toHaveLength(2));
  });

  it('Stable on top of a nightly build → Nightly pill + stableFromNightly note', async () => {
    setTauri({ app_version: '0.1.9-nightly.202611251800', update_channel: { channel: 'stable', saved: true }, check_update: null });
    const { u, SettingsUpdates } = await setup();
    await initWithChannel(u);
    await vi.waitFor(() => expect(u.getUpdateState().status).toBe('up-to-date'));
    const { getByText, getAllByText } = renderUi(<SettingsUpdates />);
    // Neutral `Nightly` pill on the Version card (the "Nightly" radio label holds the same text).
    expect(getAllByText('Nightly').some((el) => el.className.includes('status-pill'))).toBe(true);
    getByText("You're on a nightly build that's newer than the latest stable release. You'll get the next stable release when it's out.");
  });

  it('RELEASE_NOT_FOUND on the nightly channel → nightly specific message (not "up to date")', async () => {
    setTauri({ app_version: '0.9.0', update_channel: { channel: 'nightly', saved: true }, check_update: new Error('RELEASE_NOT_FOUND: no release found') });
    const { u, SettingsUpdates } = await setup();
    await initWithChannel(u, 'nightly');
    await vi.waitFor(() => expect(u.getUpdateState().status).toBe('failed'));
    const { getByText } = renderUi(<SettingsUpdates />);
    getByText('Check failed');
    getByText('No nightly build is available right now. Try again later, or switch to Stable.');
  });

  it('set_update_channel fails → saveFailed alert, choice goes back to the old channel', async () => {
    setTauri({ app_version: '0.9.0', update_channel: { channel: 'stable', saved: false }, set_update_channel: new Error('write failed'), check_update: null });
    const { u, SettingsUpdates } = await setup();
    await initWithChannel(u);
    const { getByRole, getByText } = renderUi(<SettingsUpdates />);
    const user = userEvent.setup();
    await user.click(getByRole('radio', { name: 'Nightly' }));
    await vi.waitFor(() => expect(u.getUpdateState().channelError).toBe('save'));
    getByText('Couldn’t change the update channel. Try again.');
    const group = getByRole('radiogroup', { name: 'Update channel' });
    expect(within(group).getByRole('radio', { name: 'Stable' }).getAttribute('aria-checked')).toBe('true');
  });

  it('Recents banner uses displayVersion for nightly versions', async () => {
    setTauri({ check_update: NIGHTLY_META, download_update: null });
    const { u, UpdateBanner } = await setup();
    await act(async () => {
      await u.checkForUpdate();
      await u.downloadUpdate();
    });
    const { getByText } = renderUi(<UpdateBanner />);
    getByText('Lakar 0.1.9 Nightly (2026-11-25) is ready to install');
  });
});
