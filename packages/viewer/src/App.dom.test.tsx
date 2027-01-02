// App shell (spec-agent-open-doc): the `openTab` stream event opens a new document in this window (location.hash), and
// the focus reporter reports the shown document through PUT /viewer/focus (mount, document switch, stream reconnect).
import { act, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { api } from './api';
import { App } from './App';
import { docHash } from './files';
import { dom, FakeEventSource, renderUi, stream } from './test/dom';
import { makeDoc } from './test/fixtures';

/** Minimal fake daemon for App + Dashboard + Viewer. */
function daemon() {
  const d = dom().daemon;
  d.on('GET', '/viewer/docs', () => ({ docs: [] }));
  d.on('GET', '/viewer/archive', () => ({ docs: [] }));
  d.on('GET', '/viewer/folders', () => ({ folders: [], membership: {} }));
  d.on('GET', /^\/viewer\/docs\/([^/]+)$/, (_req, m) => ({ doc: { ...makeDoc(1), id: `Doc-${m[1]}` } }));
  d.on('PUT', '/viewer/focus', (req) => ({ slug: (req.body as { slug: string | null }).slug, focused: null }));
  return d;
}
const focusBodies = () => dom().daemon.find('PUT', '/viewer/focus').map((r) => (r.body as { slug: string | null }).slug);

describe('App — openTab from the agent', () => {
  it('openTab for this window (or without an origin) opens the document as the active tab', async () => {
    daemon();
    location.hash = '#/';
    renderUi(<App />);
    stream.hello();
    stream.event('openTab', { openTab: { slug: 'landing-new' } });
    expect(location.hash).toBe(docHash('landing-new'));
    await waitFor(() => expect(document.title).toBe('landing-new · Lakar'));

    stream.event('openTab', { openTab: { slug: 'second', origin: api.origin } });
    expect(location.hash).toBe(docHash('second'));
  });

  it('openTab for another window is ignored', () => {
    daemon();
    location.hash = '#/';
    renderUi(<App />);
    stream.hello();
    stream.event('openTab', { openTab: { slug: 'not-for-me', origin: 'other-window' } });
    expect(location.hash).toBe('#/');
  });

  it('the stream carries the window origin (?origin=) so openTab only reaches a live window', () => {
    daemon();
    renderUi(<App />);
    expect(stream.current().url).toBe(`/viewer/events?origin=${encodeURIComponent(api.origin)}`);
  });
});

// ---- First-run sign-in gate (spec-first-run-signin task D): shows only when the daemon says
// `onboarding.signin === 'pending'` + boot into Dashboard; otherwise fail-open (no gate). ----

const AUTH_PENDING = { signedIn: false, configured: true, providers: ['google', 'github', 'email'], host: 'api.lakar.dev', onboarding: { signin: 'pending' } };
/** Daemon + auth status; `status` `undefined` = route not registered (old daemon / failed request). */
function daemonAuth(status: Record<string, unknown> | undefined) {
  const d = daemon();
  if (status !== undefined) d.on('GET', '/viewer/auth/status', () => status);
  return d;
}

describe('App — gate first-run sign-in', () => {
  it('pending + boot to Dashboard → the gate shows; minimal TitleBar (no tabs/menu)', async () => {
    daemonAuth(AUTH_PENDING);
    location.hash = '#/';
    renderUi(<App />);
    await waitFor(() => expect(document.querySelector('#onboarding-title')?.textContent).toBe('Welcome to Lakar'));
    expect(document.querySelector('.titlebar')).not.toBeNull();
    expect(document.querySelector('.titlebar .tabs')).toBeNull();
    expect(document.querySelector('.titlebar-menu')).toBeNull();
    expect(document.querySelector('main.body')).toBeNull();
  });

  it('onboarding field missing (old daemon), skipped/disabled, configured:false, signed in → no gate', async () => {
    const { onboarding, ...tanpaField } = AUTH_PENDING;
    // The last route wins in FakeDaemon — re-registering auth/status per iteration is enough.
    for (const status of [undefined, tanpaField, { ...AUTH_PENDING, onboarding: { signin: 'skipped' } }, { ...AUTH_PENDING, onboarding: { signin: 'disabled' } }, { ...AUTH_PENDING, configured: false }, { ...AUTH_PENDING, signedIn: true }]) {
      daemonAuth(status as Record<string, unknown> | undefined);
      location.hash = '#/';
      const { unmount } = renderUi(<App />);
      await waitFor(() => expect(document.querySelector('main.body')).not.toBeNull());
      expect(document.querySelector('.onboarding')).toBeNull();
      unmount();
    }
  });

  it('onboarding completed + signed out (restart after sign-out) → the gate shows on Dashboard boot', async () => {
    daemonAuth({ ...AUTH_PENDING, onboarding: { signin: 'completed' } });
    location.hash = '#/';
    renderUi(<App />);
    await waitFor(() => expect(document.querySelector('.onboarding')).not.toBeNull());
    expect(document.querySelector('main.body')).toBeNull();
  });

  it('boot into a document deep link → no gate (E11), the document opens right away', async () => {
    daemonAuth(AUTH_PENDING);
    location.hash = docHash('demo');
    renderUi(<App />);
    await waitFor(() => expect(document.querySelector('main.body')).not.toBeNull());
    expect(document.querySelector('.onboarding')).toBeNull();
  });

  it('deep link → navigating to a gated route without a session → the gate shows (spec-auth-hardening: the per-route gate is active)', async () => {
    daemonAuth(AUTH_PENDING);
    location.hash = docHash('demo');
    renderUi(<App />);
    await waitFor(() => expect(document.querySelector('main.body')).not.toBeNull());
    expect(document.querySelector('.onboarding')).toBeNull();
    // A deep link only frees the document route — the Dashboard stays gated.
    act(() => {
      location.hash = '#/';
    });
    await waitFor(() => expect(document.querySelector('.onboarding')).not.toBeNull());
    expect(document.querySelector('main.body')).toBeNull();
    // Back to the document → free again (a guest may view the document).
    act(() => {
      location.hash = docHash('demo');
    });
    await waitFor(() => expect(document.querySelector('main.body')).not.toBeNull());
    expect(document.querySelector('.onboarding')).toBeNull();
  });

  it('no skip path: no "Continue without an account" / "Continue offline" button', async () => {
    daemonAuth(AUTH_PENDING);
    location.hash = '#/';
    renderUi(<App />);
    await waitFor(() => expect(document.querySelector('.onboarding')).not.toBeNull());
    expect(screen.queryByRole('button', { name: 'Continue without an account' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue offline' })).not.toBeInTheDocument();
  });

  it('sign-in finished (auth SSE) → S5 → the gate goes away, the Dashboard shows', async () => {
    daemonAuth(AUTH_PENDING);
    location.hash = '#/';
    const { user } = renderUi(<App />);
    await waitFor(() => expect(document.querySelector('.onboarding')).not.toBeNull());
    stream.event('auth', { auth: { signedIn: true, user: { id: 'u1', email: 'ana@studio.id' } } });
    await user.click(await screen.findByRole('button', { name: 'Open Lakar' }));
    await waitFor(() => expect(document.querySelector('main.body')).not.toBeNull());
    expect(document.querySelector('.onboarding')).toBeNull();
  });
});

describe('App — sign-out returns to the gate (spec-signout-gate)', () => {
  it('auth event signedIn:false (explicit sign-out) → the onboarding gate shows again; reason:expired stays a toast', async () => {
    daemonAuth({ signedIn: true, configured: true, user: { id: 'u1', email: 'ana@studio.id' }, onboarding: { signin: 'completed' } });
    location.hash = '#/';
    renderUi(<App />);
    stream.hello();
    await waitFor(() => expect(document.querySelector('main.body')).not.toBeNull());
    // Explicit sign-out → the onboarding gate shows even though onboarding.signin is 'completed'.
    daemonAuth({ signedIn: false, configured: true, providers: ['google', 'github', 'email'], onboarding: { signin: 'completed' } });
    stream.event('auth', { auth: { signedIn: false } });
    await waitFor(() => expect(document.querySelector('.onboarding')).not.toBeNull());
    // The latest status (signed out) reaches the gate.
    await screen.findByRole('button', { name: 'Continue with Google' });
  });
});

describe('App — session expired (E4)', () => {
  it('auth event reason:expired → one toast with a Sign in action; repeated events do not duplicate it', async () => {
    daemonAuth({ signedIn: true, configured: true, user: { id: 'u1', email: 'ana@studio.id' } });
    location.hash = '#/';
    renderUi(<App />);
    stream.hello();
    stream.event('auth', { auth: { signedIn: false, reason: 'expired' } });
    stream.event('auth', { auth: { signedIn: false, reason: 'expired' } });
    await waitFor(() => expect(document.querySelectorAll('.toast')).toHaveLength(1));
    expect(document.querySelector('.toast')?.textContent).toContain('session expired');
    await screen.findByRole('button', { name: 'Sign in' });
    // The gate does not show — onboarding is not pending in this scenario.
    expect(document.querySelector('.onboarding')).toBeNull();
  });
});

// ---- Cloud workspace (AD-C3, spec-lakard-cloud-mode): `/status` `cloud:true` → no onboarding gate. ----

/** Daemon + auth status + `/status` `cloud:true`. */
function cloudDaemon(status: Record<string, unknown>) {
  const d = daemonAuth(status);
  d.on('GET', '/status', () => ({ version: '0.0.0-test', host: '0.0.0.0', port: 7466, dataDir: '/data', cloud: true }));
  return d;
}
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));

describe('App — workspace cloud', () => {
  it('cloud:true + onboarding pending → no gate, straight to the Dashboard', async () => {
    const d = cloudDaemon(AUTH_PENDING);
    location.hash = '#/';
    renderUi(<App />);
    await waitFor(() => expect(d.find('GET', '/status').length).toBeGreaterThan(0));
    await waitFor(() => expect(d.find('GET', '/viewer/auth/status').length).toBeGreaterThan(0));
    await settle();
    expect(document.querySelector('.onboarding')).toBeNull();
    expect(document.querySelector('main.body')).not.toBeNull();
  });

  it('cloud:true → sidebar "Cloud workspace" (Cloud badge), not "Local workspace"', async () => {
    cloudDaemon(AUTH_PENDING);
    location.hash = '#/';
    renderUi(<App />);
    await waitFor(() => expect(document.querySelector('.sidebar-section .nav-strong')!.textContent).toBe('Cloud workspace'));
    expect(document.querySelector('.sidebar-section .badge')!.textContent).toBe('Cloud');
  });

  it('not cloud → the sidebar stays "Local workspace"', async () => {
    const d = daemonAuth({ signedIn: true, configured: true, user: { id: 'u1', email: 'ana@studio.id' }, onboarding: { signin: 'completed' } });
    d.on('GET', '/status', () => ({ version: '0.0.0-test', host: '127.0.0.1', port: 7466, dataDir: '/data' }));
    location.hash = '#/files';
    renderUi(<App />);
    await waitFor(() => expect(d.find('GET', '/status').length).toBeGreaterThan(0));
    await settle();
    expect(document.querySelector('.sidebar-section .nav-strong')!.textContent).toBe('Local workspace');
    expect(document.querySelector('.sidebar-section .badge')!.textContent).toBe('Local');
  });

  it('cloud:true + auth event signedIn:false → still no gate', async () => {
    cloudDaemon({ signedIn: true, configured: true, user: { id: 'u1', email: 'ana@studio.id' }, onboarding: { signin: 'completed' } });
    location.hash = '#/';
    renderUi(<App />);
    stream.hello();
    await settle();
    stream.event('auth', { auth: { signedIn: false } });
    await settle();
    expect(document.querySelector('.onboarding')).toBeNull();
    expect(document.querySelector('main.body')).not.toBeNull();
  });

  it('cloud:true + session expired → toast without a Sign in action', async () => {
    cloudDaemon({ signedIn: true, configured: true, user: { id: 'u1', email: 'ana@studio.id' } });
    location.hash = '#/';
    renderUi(<App />);
    stream.hello();
    await settle();
    stream.event('auth', { auth: { signedIn: false, reason: 'expired' } });
    await waitFor(() => expect(document.querySelector('.toast')?.textContent).toContain('session expired'));
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
  });
});

describe('App — focus reporter (PUT /viewer/focus)', () => {
  it('reports null on the Dashboard, the slug when a document opens, and again after the stream reconnects', async () => {
    daemon();
    location.hash = '#/';
    renderUi(<App />);
    await waitFor(() => expect(focusBodies()).toEqual([null]));
    stream.hello();

    location.hash = docHash('demo');
    await waitFor(() => expect(focusBodies()).toEqual([null, 'demo']));
    // All reports carry the window id (the daemon stores focus per origin).
    expect(dom().daemon.find('PUT', '/viewer/focus').every((r) => r.headers['x-lakar-origin'] === api.origin)).toBe(true);

    // The stream drops → the hub reconnects after a 1 s backoff; the second hello = reconnect → report again.
    const first = stream.current();
    stream.drop();
    await waitFor(() => expect(FakeEventSource.instances.filter((s) => !s.closed && s !== first)).toHaveLength(1), { timeout: 2_500 });
    stream.hello();
    await waitFor(() => expect(focusBodies()).toEqual([null, 'demo', 'demo']));
  });

  it('window active again (focus) → reports the shown document again', async () => {
    daemon();
    location.hash = docHash('demo');
    renderUi(<App />);
    await waitFor(() => expect(focusBodies()).toEqual(['demo']));
    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(focusBodies()).toEqual(['demo', 'demo']));
  });
});

describe('Dashboard — footer sidebar (lakar-ui.pen Sidebar > Footer)', () => {
  it('the footer holds the What’s new → Changelog link (spec-changelog-screen) and Feedback → GitHub issues (not the daemon version string)', async () => {
    daemon();
    location.hash = '#/';
    renderUi(<App />);
    stream.hello();
    await waitFor(() => expect(document.querySelector('main.body')).not.toBeNull());
    const footer = document.querySelector('footer.sidebar-footer');
    expect(footer).not.toBeNull();
    const whatsNew = footer!.querySelector('a[href="#/settings/changelog"]');
    const feedback = footer!.querySelector('a[href="https://github.com/fatmuh/lakar/issues"]');
    expect(whatsNew?.textContent).toBe('What’s new');
    expect(feedback?.textContent).toBe('Feedback');
    expect(footer!.textContent).not.toContain('lakard');
  });
});
