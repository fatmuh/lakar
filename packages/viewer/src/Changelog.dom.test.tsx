// Settings → Changelog (spec-changelog-screen; board nb2h4 / hwguQ / rvDva / PSwbJ / G94iy): release groups per tab,
// category badges, "Show all N changes" in place, pagination of 10 releases, nightlies folded except today/yesterday,
// stable markers, loading/error/offline/empty states, status card from the updater (desktop) handing over to
// Updates, and the initial tab = the installed build's channel. The daemon is `dom().daemon`; updates.ts is reloaded per test.
import { act, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dom, fail, renderUi } from './test/dom';

type Change = { badge: string; text: string; pr?: number; url?: string };
type Rel = { tag: string; version: string; publishedAt: string; url: string; commit?: string; prerelease: boolean; changes: Change[] };

const DAY = 86_400_000;
const pr = (n: number) => ({ pr: n, url: `https://github.com/fatmuh/lakar/pull/${n}` });
const stable = (v: string, publishedAt: string, changes: Change[] = [{ badge: 'new', text: `Feature of ${v}`, ...pr(1) }]): Rel => ({
  tag: `v${v}`,
  version: `v${v}`,
  publishedAt,
  url: `https://github.com/fatmuh/lakar/releases/tag/v${v}`,
  prerelease: false,
  changes,
});
const nightly = (stamp: string, publishedAt: string, changes: Change[] = [{ badge: 'fixed', text: `Fix in ${stamp}`, ...pr(2) }]): Rel => ({
  tag: `nightly-${stamp}`,
  version: `0.2.1-nightly.${stamp}`,
  publishedAt,
  url: `https://github.com/fatmuh/lakar/releases/tag/nightly-${stamp}`,
  commit: '8da7b39',
  prerelease: true,
  changes,
});
const data = (channel: string, releases: Rel[], extra: Record<string, unknown> = {}) => ({ channel, releases, savedAt: '2026-12-01T05:00:00.000Z', releasesUrl: 'https://github.com/fatmuh/lakar/releases', ...extra });

const STABLE = [
  stable('0.2.0', '2026-11-28T12:00:00Z', [
    { badge: 'breaking', text: 'Documents need lakard 0.8', ...pr(84) },
    { badge: 'new', text: 'Theme panel: import CSS variables', ...pr(124) },
    { badge: 'improved', text: 'Agent cursors show the model name', ...pr(124) },
    { badge: 'fixed', text: 'Sign-in can no longer be bypassed', ...pr(121) },
    { badge: 'other', text: 'Updated the install guide' },
  ]),
  stable('0.1.8', '2026-11-21T12:00:00Z'),
];

/** Fake changelog daemon: `routes[channel]` = data or a function (may throw `fail`). */
function daemon(routes: Partial<Record<'stable' | 'nightly', unknown>>) {
  const d = dom().daemon;
  d.on('GET', '/viewer/changelog', (req) => {
    const ch = (req.query.get('channel') ?? 'stable') as 'stable' | 'nightly';
    const r = routes[ch] ?? data(ch, []);
    return typeof r === 'function' ? (r as (q: URLSearchParams) => unknown)(req.query) : r;
  });
  return d;
}
const calls = (channel: string) => dom().daemon.find('GET', '/viewer/changelog').filter((r) => r.query.get('channel') === channel);

function setTauri(responses: Record<string, unknown>) {
  (window as unknown as Record<string, unknown>).__TAURI__ = {
    core: {
      Channel: class {
        onmessage: (e: unknown) => void = () => {};
      },
      invoke: (cmd: string) => {
        const v = responses[cmd];
        return v instanceof Error ? Promise.reject(v) : Promise.resolve(v);
      },
    },
  };
}

async function setup() {
  vi.resetModules();
  const u = await import('./updates');
  const { Changelog } = await import('./Changelog');
  return { u, Changelog };
}

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI__;
  localStorage.removeItem('lakar.viewer.updatePolicy');
});

const groups = () => [...document.querySelectorAll('.cl-release')];
const versions = () => groups().map((g) => g.querySelector('.cl-version')!.textContent);

describe('Changelog — Stable', () => {
  it('groups per release (newest on top): version, Latest pill, ordered category badges, PR refs, GitHub links; no Installed chip in the browser', async () => {
    daemon({ stable: data('stable', STABLE) });
    const { Changelog } = await setup();
    const { getByText, getAllByRole } = renderUi(<Changelog />);
    await waitFor(() => expect(groups()).toHaveLength(2));
    expect(versions()).toEqual(['v0.2.0', 'v0.1.8']);
    expect(getAllByRole('tab').map((t) => [t.textContent, t.getAttribute('aria-selected')])).toEqual([
      ['Stable', 'true'],
      ['Nightly', 'false'],
    ]);
    getByText('Tagged releases, newest first.');
    const first = groups()[0]!;
    expect(first.querySelector('.cl-pill.latest')?.textContent).toBe('Latest');
    expect([...first.querySelectorAll('.cl-badge')].map((b) => [b.textContent, b.className])).toEqual([
      ['Breaking', 'cl-badge breaking'],
      ['New', 'cl-badge new'],
      ['Improved', 'cl-badge improved'],
      ['Fixed', 'cl-badge fixed'],
      ['Other', 'cl-badge other'],
    ]);
    expect(first.querySelector('.cl-pr')?.getAttribute('href')).toBe('https://github.com/fatmuh/lakar/pull/84');
    expect(first.querySelector('.cl-meta')?.textContent).toContain('5 changes');
    expect(first.querySelector('.cl-notes-link')?.getAttribute('href')).toBe('https://github.com/fatmuh/lakar/releases/tag/v0.2.0');
    expect(first.querySelector('time')?.textContent).toContain('Nov 28, 2026');
    expect(getByText('GitHub').closest('a')?.getAttribute('href')).toBe('https://github.com/fatmuh/lakar/releases');
    expect(document.querySelector('.cl-installed')).toBeNull();
    expect(document.querySelector('.cl-status')).toBeNull();
    // Browser: installed version unknown → all dots grey.
    expect(groups().every((g) => g.classList.contains('dot-older'))).toBe(true);
  });

  it('more than 8 entries → "Show all N changes" opens in place', async () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ badge: 'fixed', text: `Fix ${i}` }));
    daemon({ stable: data('stable', [stable('0.2.0', '2026-11-28T12:00:00Z', many)]) });
    const { Changelog } = await setup();
    const { getByRole, user } = renderUi(<Changelog />);
    await waitFor(() => expect(document.querySelectorAll('.cl-entry')).toHaveLength(8));
    await user.click(getByRole('button', { name: /Show all 11 changes/ }));
    expect(document.querySelectorAll('.cl-entry')).toHaveLength(11);
    expect(document.querySelector('.cl-more')).toBeNull();
  });

  it('10 releases per page then "Show older releases"', async () => {
    const list = Array.from({ length: 12 }, (_, i) => stable(`0.1.${20 - i}`, new Date(Date.parse('2026-11-28T12:00:00Z') - i * DAY).toISOString()));
    daemon({ stable: data('stable', list) });
    const { Changelog } = await setup();
    const { getByRole, getByText, user } = renderUi(<Changelog />);
    await waitFor(() => expect(groups()).toHaveLength(10));
    getByText('Showing 10 of 12 releases');
    await user.click(getByRole('button', { name: /Show older releases/ }));
    expect(groups()).toHaveLength(12);
    expect(document.querySelector('.cl-older')).toBeNull();
  });

  it('empty → "No stable releases yet" + a button to the Nightly tab', async () => {
    daemon({ nightly: data('nightly', [nightly('202612010139', new Date().toISOString())]) });
    const { Changelog } = await setup();
    const { findByText, getByRole, user } = renderUi(<Changelog />);
    await findByText('No stable releases yet');
    await user.click(getByRole('button', { name: 'Show nightly builds' }));
    await waitFor(() => expect(versions()).toEqual(['0.2.1-nightly.202612010139']));
    expect(getByRole('tab', { name: 'Nightly' }).getAttribute('aria-selected')).toBe('true');
  });
});

describe('Changelog — Nightly', () => {
  it('today + yesterday open, older folded; build without notes; stable marker; meta dev @ sha', async () => {
    const now = Date.now();
    const list = [
      nightly('202612010139', new Date(now).toISOString(), []),
      nightly('202611301841', new Date(now - DAY).toISOString()),
      nightly('202611281838', new Date(now - 3 * DAY).toISOString(), [
        { badge: 'new', text: 'A', ...pr(5) },
        { badge: 'fixed', text: 'B', ...pr(6) },
      ]),
      nightly('202611271840', new Date(now - 4 * DAY).toISOString()),
    ];
    daemon({ nightly: data('nightly', list), stable: data('stable', [stable('0.2.0', new Date(now - 3.5 * DAY).toISOString())]) });
    const { Changelog } = await setup();
    const { getByText, getAllByRole, user } = renderUi(<Changelog initialChannel="nightly" />);
    await waitFor(() => expect(groups()).toHaveLength(4));
    getByText('A new build every night from the latest development changes. May be unstable.');
    const toggles = getAllByRole('button', { expanded: true }).concat(getAllByRole('button', { expanded: false }));
    expect(toggles).toHaveLength(4);
    expect(groups().map((g) => g.querySelector('.cl-toggle')!.getAttribute('aria-expanded'))).toEqual(['true', 'true', 'false', 'false']);
    // A build without new commits is still published: muted text, not an empty card.
    expect(groups()[0]!.querySelector('.cl-no-notes')?.textContent).toBe('No change notes for this build.');
    expect(groups()[0]!.querySelector('.cl-meta')?.textContent).toBe('dev @ 8da7b39');
    expect(groups()[1]!.querySelector('.cl-meta')?.textContent).toBe('dev @ 8da7b39 · 1 change since the previous nightly');
    expect(groups()[2]!.querySelector('.cl-entries')).toBeNull();
    await user.click(groups()[2]!.querySelector('.cl-toggle')!);
    expect(groups()[2]!.querySelectorAll('.cl-entry')).toHaveLength(2);
    // v0.2.0 was published between the 3rd and 4th nightly.
    await waitFor(() => expect(document.querySelector('.cl-marker')?.textContent).toContain('v0.2.0 stable released'));
    expect(document.querySelectorAll('.cl-item')[2]!.querySelector('.cl-marker')).not.toBeNull();
    expect(getByText('Latest').closest('.cl-release')).toBe(groups()[0]);
  });

  it('empty → "No nightly builds right now"', async () => {
    daemon({ nightly: data('nightly', []) });
    const { Changelog } = await setup();
    const { findByText } = renderUi(<Changelog initialChannel="nightly" />);
    await findByText('No nightly builds right now');
  });
});

describe('Changelog — network states', () => {
  it('never loaded + GitHub fails → inline error; Try again forces a refresh then the list shows', async () => {
    let ok = false;
    daemon({ stable: () => (ok ? data('stable', STABLE) : { channel: 'stable', releases: [], releasesUrl: 'x', error: { kind: 'network', message: 'fetch failed' } }) });
    const { Changelog } = await setup();
    const { findByText, getByRole, user } = renderUi(<Changelog />);
    await findByText('Couldn’t load the changelog');
    await findByText('Release notes come from GitHub. Check your connection and try again.');
    // The toolbar stays usable.
    getByRole('tab', { name: 'Nightly' });
    ok = true;
    await user.click(getByRole('button', { name: /Try again/ }));
    await waitFor(() => expect(groups()).toHaveLength(2));
    expect(calls('stable').at(-1)!.query.get('refresh')).toBe('1');
  });

  it('rate limited by GitHub → rate limit message', async () => {
    daemon({ stable: { channel: 'stable', releases: [], releasesUrl: 'x', error: { kind: 'rate-limited', message: 'HTTP 403' } } });
    const { Changelog } = await setup();
    const { findByText } = renderUi(<Changelog />);
    await findByText('GitHub is limiting requests. Try again in a few minutes.');
  });

  it('lakard unreachable / route missing → inline error too', async () => {
    daemon({
      stable: () => {
        throw fail('NOT_FOUND', 404);
      },
    });
    const { Changelog } = await setup();
    const { findByText } = renderUi(<Changelog />);
    await findByText('Couldn’t load the changelog');
  });

  it('saved copy + error → offline banner + the list still shows; Retry', async () => {
    daemon({ stable: data('stable', STABLE, { error: { kind: 'network', message: 'fetch failed' } }) });
    const { Changelog } = await setup();
    const { findByRole, getByRole, user } = renderUi(<Changelog />);
    const alert = await findByRole('alert');
    expect(alert.textContent).toMatch(/^Couldn’t reach GitHub\. Showing the changelog saved Dec 1, 2026 · \d\d:\d\d\.Retry$/);
    expect(groups()).toHaveLength(2);
    await user.click(getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(calls('stable').at(-1)!.query.get('refresh')).toBe('1'));
  });

  it('each tab loads by itself: a failing Nightly does not touch the Stable list', async () => {
    daemon({
      stable: data('stable', STABLE),
      nightly: () => {
        throw fail('EXEC_ERROR', 500);
      },
    });
    const { Changelog } = await setup();
    const { findByText, getByRole, user } = renderUi(<Changelog />);
    await waitFor(() => expect(groups()).toHaveLength(2));
    await user.click(getByRole('tab', { name: 'Nightly' }));
    await findByText('Couldn’t load the changelog');
    await user.click(getByRole('tab', { name: 'Stable' }));
    expect(versions()).toEqual(['v0.2.0', 'v0.1.8']);
    expect(calls('stable')).toHaveLength(1);
  });

  it('loading → skeleton with an active toolbar', async () => {
    dom().daemon.on('GET', '/viewer/changelog', () => new Promise(() => {}));
    const { Changelog } = await setup();
    const { getByLabelText, getByRole } = renderUi(<Changelog />);
    getByLabelText('Loading changelog');
    getByRole('tab', { name: 'Nightly' });
  });

  it('left/right arrows switch tabs', async () => {
    daemon({ stable: data('stable', STABLE), nightly: data('nightly', [nightly('202612010139', new Date().toISOString())]) });
    const { Changelog } = await setup();
    const { getByRole } = renderUi(<Changelog />);
    await waitFor(() => expect(groups()).toHaveLength(2));
    fireEvent.keyDown(getByRole('tablist'), { key: 'ArrowRight' });
    expect(getByRole('tab', { name: 'Nightly' }).getAttribute('aria-selected')).toBe('true');
    await waitFor(() => expect(versions()).toEqual(['0.2.1-nightly.202612010139']));
  });
});

describe('Changelog — desktop app', () => {
  async function boot(responses: Record<string, unknown>) {
    setTauri(responses);
    const { u, Changelog } = await setup();
    await act(async () => {
      u.initUpdates();
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() => expect(u.getUpdateState().status).not.toBe('checking'));
    return { u, Changelog };
  }

  it('update available: Installed chip, "is available" card → Go to Updates (does not install), newer dot accent + installed green', async () => {
    daemon({ stable: data('stable', STABLE) });
    // "Ask me first" policy: the update stays `available` (auto would download → "ready to install").
    localStorage.setItem('lakar.viewer.updatePolicy', 'ask');
    const { Changelog } = await boot({ app_version: '0.1.8', update_channel: { channel: 'stable', saved: true }, check_update: { version: '0.2.0', currentVersion: '0.1.8' } });
    const { getByText, getByRole } = renderUi(<Changelog />);
    await waitFor(() => expect(groups()).toHaveLength(2));
    expect(document.querySelector('.cl-installed')?.textContent).toBe('Installed v0.1.8');
    getByText('Lakar v0.2.0 is available');
    expect(getByRole('link', { name: /Go to Updates/ }).getAttribute('href')).toBe('#/settings/updates');
    expect(document.querySelector('.cl-status')?.className).toBe('cl-status info');
    expect(groups()[0]!.className).toContain('dot-newer');
    expect(groups()[1]!.className).toContain('dot-installed');
    expect(groups()[1]!.querySelector('.cl-pill.installed')?.textContent).toBe('Installed');
  });

  it('up to date: success card + Check for updates; a Stable user on the Nightly tab → info line, not a card', async () => {
    daemon({ stable: data('stable', STABLE), nightly: data('nightly', []) });
    const { Changelog } = await boot({ app_version: '0.2.0', update_channel: { channel: 'stable', saved: false }, check_update: null });
    const { getByText, getByRole, user } = renderUi(<Changelog />);
    getByText('You’re up to date');
    getByRole('button', { name: /Check for updates/ });
    await user.click(getByRole('tab', { name: 'Nightly' }));
    getByText('You get Stable updates. Switch the channel in Updates to install nightly builds.');
    expect(document.querySelector('.cl-status')).toBeNull();
  });

  it('nightly build installed → initial tab Nightly', async () => {
    daemon({ nightly: data('nightly', [nightly('202612010139', new Date().toISOString())]) });
    const { Changelog } = await boot({ app_version: '0.2.1-nightly.202612010139', update_channel: { channel: 'nightly', saved: true }, check_update: null });
    const { getByRole } = renderUi(<Changelog />);
    expect(getByRole('tab', { name: 'Nightly' }).getAttribute('aria-selected')).toBe('true');
    await waitFor(() => expect(groups()[0]?.className).toContain('dot-installed'));
    expect(document.querySelector('.cl-installed')?.textContent).toBe('Installed 0.2.1-nightly.202612010139');
  });

  it('Settings → Updates has "View full changelog →"; Settings nav has a Changelog tab', async () => {
    setTauri({ app_version: '0.2.0', update_channel: { channel: 'stable', saved: false }, check_update: null });
    vi.resetModules();
    const { SettingsUpdates } = await import('./SettingsUpdates');
    const { SettingsLayout } = await import('./SettingsGeneral');
    const { getByRole } = renderUi(
      <SettingsLayout tab="updates">
        <SettingsUpdates />
      </SettingsLayout>,
    );
    expect(getByRole('link', { name: 'View full changelog →' }).getAttribute('href')).toBe('#/settings/changelog');
    expect(getByRole('link', { name: 'Changelog' }).getAttribute('href')).toBe('#/settings/changelog');
  });
});
