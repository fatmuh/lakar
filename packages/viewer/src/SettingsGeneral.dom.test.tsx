// Settings → General (spec-viewer-cloud-parity): About per variant — cloud workspace (cloud description, Version from
// `/status.build`, without Channel/Daemon/Data folder), Tauri desktop app (version + updater channel), local browser
// (unchanged) — and the cloud-only Account section (POST `/auth/signout` form, `/auth/signin` link).
import { act, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsGeneral } from './SettingsGeneral';
import { dom, fail, renderUi } from './test/dom';

const LOCAL_STATUS = { version: '0.1.0', host: '127.0.0.1', port: 7466, dataDir: '/home/u/.local/share/lakar', node: 'v26.5.0', pool: { size: 1, ready: 1 } };
const CLOUD_STATUS = { ...LOCAL_STATUS, host: '0.0.0.0', dataDir: '/data', cloud: true, mcpUrl: 'https://mcp.lakar.dev/mcp', publicOrigin: 'https://app.lakar.dev' };
const USER = { id: 'u-1', email: 'adi@example.com', name: 'Adi Nugraha' };

const statusIs = (s: unknown) => dom().daemon.on('GET', '/status', () => s);
const authIs = (s: unknown) => dom().daemon.on('GET', '/viewer/auth/status', () => s);

const sectionTitles = () => [...document.querySelectorAll('.settings-section .settings-intro h2')].map((h) => h.textContent);
const sectionOf = (title: string) => [...document.querySelectorAll<HTMLElement>('.settings-section')].find((s) => s.querySelector('h2')!.textContent === title)!;
const aboutRows = () =>
  Object.fromEntries([...document.querySelectorAll('.about-row')].map((r) => [r.querySelector('.about-key')!.textContent, r.querySelector('.about-val')!.textContent]));
const aboutDescription = () => sectionOf('About').querySelector('.settings-intro p')!.textContent;

async function aboutLoaded() {
  await waitFor(() => expect(document.querySelector('.settings-about')!.getAttribute('aria-busy')).toBe('false'));
}

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI__;
});

describe('About — local browser (unchanged)', () => {
  it('lakard version, stable channel, daemon, data folder; local description; no Account section', async () => {
    statusIs(LOCAL_STATUS);
    renderUi(<SettingsGeneral />);
    await aboutLoaded();
    await waitFor(() => expect(aboutDescription()).toBe('Lakar runs locally. Your files stay on this computer, served by lakard.'));
    expect(aboutRows()).toMatchObject({ Version: '0.1.0', Channel: 'stable', Daemon: 'lakard 0.1.0' });
    expect(aboutRows()['Data folder']).toContain('/home/u/.local/share/lakar');
    expect(sectionTitles()).toEqual(['Appearance', 'About']);
    expect(dom().daemon.find('GET', '/viewer/auth/status')).toEqual([]);
  });
});

describe('About — workspace cloud', () => {
  it('with a build: Version "<build.version> · <commit 7>", without Channel/Daemon/Data folder; cloud description', async () => {
    statusIs({ ...CLOUD_STATUS, build: { version: '0.1.9-nightly.202612310100', commit: 'abc1234def' } });
    authIs({ signedIn: true, configured: true, user: USER });
    renderUi(<SettingsGeneral />);
    await aboutLoaded();
    expect(aboutRows()).toEqual({ Version: '0.1.9-nightly.202612310100 · abc1234' });
    await waitFor(() => expect(aboutDescription()).toBe('Lakar Cloud workspace. Your files are stored in your Lakar workspace and sync live across browsers and connected agents.'));
    expect(document.body.textContent).not.toContain('/data');
  });

  it('without a build: Version = lakard version', async () => {
    statusIs(CLOUD_STATUS);
    authIs({ signedIn: true, configured: true, user: USER });
    renderUi(<SettingsGeneral />);
    await aboutLoaded();
    expect(aboutRows()).toEqual({ Version: '0.1.0' });
  });

  it('/status fails after cloud is known → only the Version row (Unavailable), no desktop rows', async () => {
    statusIs(CLOUD_STATUS);
    authIs({ signedIn: true, configured: true, user: USER });
    const first = renderUi(<SettingsGeneral />);
    await aboutLoaded();
    first.unmount();
    dom().daemon.on('GET', '/status', () => {
      throw fail('INTERNAL', 503, 'down');
    });
    renderUi(<SettingsGeneral />);
    await aboutLoaded();
    expect(aboutRows()).toEqual({ Version: 'Unavailable' });
    // The last cloud status wins: the page stays cloud (cloud description + Account section), not half desktop.
    await waitFor(() => expect(aboutDescription()).toBe('Lakar Cloud workspace. Your files are stored in your Lakar workspace and sync live across browsers and connected agents.'));
    expect(sectionTitles()).toEqual(['Account', 'Appearance', 'About']);
  });

  it('Copy build info, cloud variant: without channel/data folder, daemon stays', async () => {
    statusIs({ ...CLOUD_STATUS, build: { version: '0.1.9', commit: 'abc1234def' } });
    authIs({ signedIn: true, configured: true, user: USER });
    const { user, getByText } = renderUi(<SettingsGeneral />);
    await aboutLoaded();
    await user.click(getByText('Copy build info'));
    const text = await navigator.clipboard.readText();
    expect(text).toBe('Lakar Cloud 0.1.9\nCommit: abc1234def\nDaemon: lakard 0.1.0\nNode: v26.5.0');
  });
});

describe('Account — workspace cloud', () => {
  it('signed in: Account section above Appearance; initials, name, email; Sign out = POST /auth/signout form', async () => {
    statusIs(CLOUD_STATUS);
    authIs({ signedIn: true, configured: true, user: USER });
    renderUi(<SettingsGeneral />);
    await waitFor(() => expect(sectionTitles()).toEqual(['Account', 'Appearance', 'About']));
    const account = sectionOf('Account');
    expect(account.querySelector('.settings-intro p')!.textContent).toBe('The Lakar account signed in to this workspace.');
    await waitFor(() => expect(account.querySelector('.cloud-user')).not.toBeNull());
    expect(account.querySelector('.cloud-avatar')!.textContent).toBe('AN');
    expect(account.querySelector('.cloud-user-title')!.textContent).toBe('Adi Nugraha');
    expect(account.querySelector('.cloud-user-sub')!.textContent).toBe('adi@example.com');
    const form = account.querySelector<HTMLFormElement>('form')!;
    expect(form.getAttribute('method')).toBe('post');
    expect(form.getAttribute('action')).toBe('/auth/signout');
    const button = form.querySelector('button')!;
    expect(button.type).toBe('submit');
    expect(button.textContent).toBe('Sign out');
  });

  it('signed out: "Not signed in" + Sign in link /auth/signin, no form', async () => {
    statusIs(CLOUD_STATUS);
    authIs({ signedIn: false, configured: true });
    renderUi(<SettingsGeneral />);
    await waitFor(() => expect(sectionOf('Account')?.querySelector('.cloud-user')).toBeTruthy());
    const account = sectionOf('Account');
    expect(account.querySelector('.cloud-user-title')!.textContent).toBe('Not signed in');
    const link = account.querySelector<HTMLAnchorElement>('a.btn')!;
    expect(link.textContent).toBe('Sign in');
    expect(link.getAttribute('href')).toBe('/auth/signin');
    expect(account.querySelector('form')).toBeNull();
  });

  it('auth status fails → error + Try again', async () => {
    statusIs(CLOUD_STATUS);
    dom().daemon.on('GET', '/viewer/auth/status', () => {
      throw fail('INTERNAL', 500, 'boom');
    });
    renderUi(<SettingsGeneral />);
    await waitFor(() => expect(sectionOf('Account')?.querySelector('[role="alert"]')).toBeTruthy());
  });
});

describe('About — aplikasi desktop (Tauri)', () => {
  /** Install __TAURI__.core on the jsdom window; `responses` = cmd → value (Error = invoke rejects). */
  function setTauri(responses: Record<string, unknown>) {
    (window as unknown as Record<string, unknown>).__TAURI__ = {
      core: {
        invoke: (cmd: string) => {
          const v = responses[cmd];
          return v instanceof Error ? Promise.reject(v) : Promise.resolve(v);
        },
      },
    };
  }

  /** Modul segar (state updater singleton bersih) + initUpdates sampai versi/channel termuat. */
  async function setup() {
    vi.resetModules();
    const u = await import('./updates');
    const mod = await import('./SettingsGeneral');
    await act(async () => {
      u.initUpdates();
      await new Promise((r) => setTimeout(r, 0));
    });
    return { u, SettingsGeneral: mod.SettingsGeneral };
  }

  it('Version = app version, Channel from the updater; Daemon + Data folder stay; local description', async () => {
    setTauri({ app_version: '0.1.8', update_channel: { channel: 'nightly', saved: true }, check_update: null });
    statusIs(LOCAL_STATUS);
    const { SettingsGeneral: Fresh } = await setup();
    renderUi(<Fresh />);
    await aboutLoaded();
    expect(aboutRows()).toMatchObject({ Version: '0.1.8', Channel: 'nightly', Daemon: 'lakard 0.1.0' });
    expect(aboutRows()['Data folder']).toContain('/home/u/.local/share/lakar');
    expect(aboutDescription()).toBe('Lakar runs locally. Your files stay on this computer, served by lakard.');
    expect(sectionTitles()).toEqual(['Appearance', 'About']);
  });

  it('updater channel missing → fallback from the version (nightly)', async () => {
    setTauri({ app_version: '0.1.9-nightly.202612310100', update_channel: new Error('unknown command'), check_update: null });
    statusIs(LOCAL_STATUS);
    const { SettingsGeneral: Fresh } = await setup();
    renderUi(<Fresh />);
    await aboutLoaded();
    expect(aboutRows()).toMatchObject({ Version: '0.1.9-nightly.202612310100', Channel: 'nightly' });
  });

  it('no app version yet → lakard version, stable channel', async () => {
    setTauri({ app_version: new Error('not yet'), update_channel: new Error('unknown command'), check_update: null });
    statusIs(LOCAL_STATUS);
    const { SettingsGeneral: Fresh } = await setup();
    renderUi(<Fresh />);
    await aboutLoaded();
    expect(aboutRows()).toMatchObject({ Version: '0.1.0', Channel: 'stable' });
  });
});
