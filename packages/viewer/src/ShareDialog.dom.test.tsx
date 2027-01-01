// ShareDialog (plan-share-link-ui): mount flow (list→auto-create), permission toggle → optimistic PATCH
// (failure → revert + error), Expires select → expiresAt, two-step Revoke, Update snapshot → refresh.
// The daemon is `dom().daemon` (FakeDaemon) per `/viewer/*` route.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ShareDialog } from './ShareDialog';
import { dom, fail, pickOption, renderUi, selectValue, stream } from './test/dom';
import type { ShareLink } from './api';

const SLUG = 'my-landing';
const link = (over: Partial<ShareLink> = {}): ShareLink => ({
  token: 'tok_a',
  slug: SLUG,
  title: 'My Landing',
  permissions: { comment: true, download: false },
  url: `https://share.example/s/tok_a`,
  createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
  views: 12,
  boards: [{ id: 'b1', name: 'Board', w: 100, h: 100 }],
  ...over,
});

/** Install the GET shares route; `shares()` is called again on each fetch (reload after actions). */
function stubList(shares: () => ShareLink[] | ShareLink, configured = true) {
  dom()
    .daemon.on('GET', `/viewer/docs/${SLUG}/shares`, () => {
      const s = shares();
      return { configured, host: 'share.example', shares: Array.isArray(s) ? s : [s] };
    });
}

describe('ShareDialog', () => {
  it('cloud not configured → not configured message + Done, no other actions', async () => {
    stubList(() => [], false);
    renderUi(<ShareDialog slug={SLUG} onClose={vi.fn()} />);
    expect(await screen.findByText(/is disabled on this machine/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    expect(dom().daemon.find('POST', /^\/viewer\/docs\//)).toHaveLength(0);
  });

  it('active share: URL in the field, "This link", views/boards meta, footer without host name', async () => {
    stubList(() => link());
    renderUi(<ShareDialog slug={SLUG} onClose={vi.fn()} />);
    const input = await screen.findByLabelText<HTMLInputElement>('Share link');
    expect(input.value).toBe('https://share.example/s/tok_a');
    expect(screen.getByText('This link')).toBeInTheDocument();
    expect(screen.getByText(/1 link · 12 views/)).toBeInTheDocument();
    expect(screen.getByText(/Only people with the link can open it/)).toBeInTheDocument();
    expect(screen.queryByText(/Stored on/)).toBeNull();
  });

  it('no link: auto POST share then list again → the new link shows', async () => {
    let created = false;
    stubList(() => (created ? [link({ token: 'tok_baru', url: 'https://share.example/s/tok_baru' })] : []));
    dom()
      .daemon.on('POST', `/viewer/docs/${SLUG}/share`, () => {
        created = true;
        return { token: 'tok_baru', url: 'https://share.example/s/tok_baru', boards: 1 };
      });
    renderUi(<ShareDialog slug={SLUG} onClose={vi.fn()} />);
    expect(await screen.findByDisplayValue('https://share.example/s/tok_baru')).toBeInTheDocument();
    expect(dom().daemon.find('POST', `/viewer/docs/${SLUG}/share`)).toHaveLength(1);
  });

  it('toggle Can comment → PATCH permissions; failure → revert + error message', async () => {
    stubList(() => link());
    let patchOk = true;
    dom()
      .daemon.on('PATCH', /^\/viewer\/shares\/tok_a$/, () => {
        if (!patchOk) throw new Error('service down');
        return {};
      });
    const { user } = renderUi(<ShareDialog slug={SLUG} onClose={vi.fn()} />);
    const sw = await screen.findByRole('switch', { name: 'Can comment' });
    expect(sw).toHaveAttribute('aria-checked', 'true');
    await user.click(sw);
    await waitFor(() => expect(dom().daemon.find('PATCH', /^\/viewer\/shares\/tok_a$/)).toHaveLength(1));
    expect(dom().daemon.find('PATCH', /^\/viewer\/shares\/tok_a$/)[0]!.body).toEqual({ permissions: { comment: false } });
    expect(sw).toHaveAttribute('aria-checked', 'false');
    // Failure → back to false + the error shows.
    patchOk = false;
    await user.click(sw);
    await waitFor(() => expect(dom().daemon.find('PATCH', /^\/viewer\/shares\/tok_a$/)).toHaveLength(2));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(sw).toHaveAttribute('aria-checked', 'false');
  });

  it('Expires "Never" → PATCH expiresAt:null', async () => {
    stubList(() => link());
    dom()
      .daemon.on('PATCH', /^\/viewer\/shares\//, () => ({}));
    renderUi(<ShareDialog slug={SLUG} onClose={vi.fn()} />);
    const sel = await screen.findByLabelText('Link expiry');
    pickOption(sel, 'never');
    await waitFor(() => expect(dom().daemon.find('PATCH', /^\/viewer\/shares\//)[0]?.body).toEqual({ expiresAt: null }));
  });

  it('expired link → the Expires select shows "Expired" (not a misleading bucket)', async () => {
    stubList(() => link({ expiresAt: new Date(Date.now() - 1000).toISOString() }));
    renderUi(<ShareDialog slug={SLUG} onClose={vi.fn()} />);
    const sel = await screen.findByLabelText('Link expiry');
    expect(selectValue(sel)).toBe('expired');
    expect(sel).toHaveTextContent('Expired');
    fireEvent.click(sel);
    expect(screen.getByRole('option', { name: 'Expired' })).toHaveAttribute('aria-disabled', 'true');
    // The "Expired" chip on the link row still shows.
    expect(screen.getAllByText('Expired').length).toBeGreaterThan(0);
  });

  it('two-step Revoke → DELETE → the row goes; the other link becomes "this link"', async () => {
    let revoked = false;
    stubList(() => [link(), link({ token: 'tok_b', url: 'https://share.example/s/tok_b' })].filter((s) => !(revoked && s.token === 'tok_a')));
    dom()
      .daemon.on('DELETE', /^\/viewer\/shares\/tok_a$/, () => {
        revoked = true;
        return { token: 'tok_a', revoked: true };
      });
    const { user } = renderUi(<ShareDialog slug={SLUG} onClose={vi.fn()} />);
    const revoke = (await screen.findAllByRole('button', { name: 'Revoke' }))[0]!;
    await user.click(revoke);
    await user.click(screen.getByRole('button', { name: 'Yes, revoke' }));
    await waitFor(() => expect(dom().daemon.find('DELETE', /^\/viewer\/shares\/tok_a$/)).toHaveLength(1));
    // List reload: tok_b becomes the first remaining "this link".
    expect(await screen.findByDisplayValue('https://share.example/s/tok_b')).toBeInTheDocument();
  });

  it('Update snapshot → POST refresh {slug}; the note changes to "updated just now"', async () => {
    stubList(() => link());
    dom()
      .daemon.on('POST', /^\/viewer\/shares\/tok_a\/refresh$/, () => ({ token: 'tok_a', url: 'https://share.example/s/tok_a', boards: 1 }));
    const { user } = renderUi(<ShareDialog slug={SLUG} onClose={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: /Update snapshot/ }));
    await waitFor(() => expect(dom().daemon.find('POST', /^\/viewer\/shares\/tok_a\/refresh$/)).toHaveLength(1));
    expect(dom().daemon.find('POST', /^\/viewer\/shares\/tok_a\/refresh$/)[0]!.body).toEqual({ slug: SLUG });
    expect(await screen.findByText('Snapshot updated just now')).toBeInTheDocument();
  });
});

// ---- Sign-in CTA (story D): cloud configured but not signed in → the CTA replaces "not configured". ----

describe('ShareDialog — sign-in CTA', () => {
  const USER = { id: 'u-1', email: 'adi@example.com', name: 'Adi' };

  const authStatus = (status: () => unknown) => dom().daemon.on('GET', '/viewer/auth/status', status);
  /** The share list is rejected by the service for credentials — what triggers the `signin` phase when signed out. */
  const AUTH_FAIL = () => fail('EXPORT_FAILED', 502, 'share service rejected GET /api/shares: HTTP 401 — check LAKAR_CLOUD_KEY');
  /** Fake blank window for `window.open('about:blank')` — the OAuth URL is filled in after the fetch. */
  const popup = () => {
    const w = { location: { href: '' }, close: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(w as unknown as Window);
    return w;
  };

  it('signed out + share list rejected by auth → CTA; 1 provider → click opens a blank window → fill URL → waiting', async () => {
    dom().daemon.on('GET', `/viewer/docs/${SLUG}/shares`, () => {
      throw AUTH_FAIL();
    });
    authStatus(() => ({ signedIn: false, configured: true, host: 'cloud.example', providers: ['google'] }));
    const w = popup();
    dom().daemon.on('POST', '/viewer/auth/start', () => ({ url: 'https://cloud.example/oauth/google/start?return_to=x' }));
    const { user } = renderUi(<ShareDialog slug={SLUG} onClose={vi.fn()} />);
    const cta = await screen.findByRole('button', { name: 'Sign in to create share links' });
    await user.click(cta);
    await waitFor(() => expect(dom().daemon.find('POST', '/viewer/auth/start')).toHaveLength(1));
    expect(dom().daemon.find('POST', '/viewer/auth/start')[0]!.body).toEqual({ provider: 'google' });
    // A blank window opens synchronously (user activation) then is sent to the OAuth URL.
    expect(window.open).toHaveBeenCalledWith('about:blank', '_blank');
    expect(w.location.href).toBe('https://cloud.example/oauth/google/start?return_to=x');
    expect(await screen.findByText(/Waiting for sign-in in your browser/)).toBeInTheDocument();
    // No auto-create while not signed in.
    expect(dom().daemon.find('POST', `/viewer/docs/${SLUG}/share`)).toHaveLength(0);
  });

  it('signed out but the share list still answers (admin key era) → normal share flow, no CTA', async () => {
    stubList(() => link());
    authStatus(() => ({ signedIn: false, configured: true, providers: ['google'] }));
    renderUi(<ShareDialog slug={SLUG} onClose={vi.fn()} />);
    expect(await screen.findByLabelText('Share link')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Sign in/ })).toBeNull();
  });

  it('POST start fails → the error shows + the blank window is closed (not stuck waiting)', async () => {
    dom().daemon.on('GET', `/viewer/docs/${SLUG}/shares`, () => {
      throw AUTH_FAIL();
    });
    authStatus(() => ({ signedIn: false, configured: true, providers: ['google'] }));
    const w = popup();
    dom().daemon.on('POST', '/viewer/auth/start', () => {
      throw fail('EXPORT_FAILED', 502, 'service auth tidak bisa dihubungi');
    });
    const { user } = renderUi(<ShareDialog slug={SLUG} onClose={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Sign in to create share links' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('service auth tidak bisa dihubungi');
    expect(w.close).toHaveBeenCalled();
    expect(screen.queryByText(/Waiting for sign-in/)).toBeNull();
  });

  it('window.open blocked (null) → "Allow pop-ups" error, stays on the CTA without a start fetch', async () => {
    dom().daemon.on('GET', `/viewer/docs/${SLUG}/shares`, () => {
      throw AUTH_FAIL();
    });
    authStatus(() => ({ signedIn: false, configured: true, providers: ['google'] }));
    vi.spyOn(window, 'open').mockReturnValue(null);
    const { user } = renderUi(<ShareDialog slug={SLUG} onClose={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Sign in to create share links' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Allow pop-ups to sign in');
    expect(screen.getByRole('button', { name: 'Sign in to create share links' })).toBeInTheDocument();
    expect(dom().daemon.find('POST', '/viewer/auth/start')).toHaveLength(0);
  });

  it('>1 OAuth provider → the CTA opens the inline chooser (Continue with Google/GitHub)', async () => {
    dom().daemon.on('GET', `/viewer/docs/${SLUG}/shares`, () => {
      throw AUTH_FAIL();
    });
    authStatus(() => ({ signedIn: false, configured: true, providers: ['google', 'github', 'email'] }));
    const { user } = renderUi(<ShareDialog slug={SLUG} onClose={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Sign in to create share links' }));
    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue with GitHub' })).toBeInTheDocument();
  });

  it('cloud workspace (/status cloud:true) → web app note, no sign-in CTA / provider buttons', async () => {
    dom().daemon.on('GET', `/viewer/docs/${SLUG}/shares`, () => {
      throw AUTH_FAIL();
    });
    dom().daemon.on('GET', '/status', () => ({ version: '0.0.0-test', host: '0.0.0.0', port: 7466, dataDir: '/data', cloud: true }));
    authStatus(() => ({ signedIn: false, configured: true, providers: ['google', 'github', 'email'] }));
    renderUi(<ShareDialog slug={SLUG} onClose={vi.fn()} />);
    expect(await screen.findByText(/signed in with on the web/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Sign in/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Continue with/ })).toBeNull();
    expect(dom().daemon.find('POST', '/viewer/auth/start')).toHaveLength(0);
  });

  it('no OAuth advertised (email only) → the CTA points to Settings → Connections', async () => {
    dom().daemon.on('GET', `/viewer/docs/${SLUG}/shares`, () => {
      throw AUTH_FAIL();
    });
    authStatus(() => ({ signedIn: false, configured: true, providers: ['email'] }));
    const onClose = vi.fn();
    const { user } = renderUi(<ShareDialog slug={SLUG} onClose={onClose} />);
    await user.click(await screen.findByRole('button', { name: 'Sign in from Settings' }));
    expect(onClose).toHaveBeenCalled();
    expect(location.hash).toBe('#/settings/connections');
  });

  it('SSE auth{signedIn:true} while the CTA is open → refetch → normal share flow (auto-create)', async () => {
    let signedIn = false;
    let created = false;
    authStatus(() => (signedIn ? { signedIn: true, configured: true, host: 'cloud.example', user: USER } : { signedIn: false, configured: true, providers: ['google'] }));
    dom().daemon.on('GET', `/viewer/docs/${SLUG}/shares`, () => {
      if (!signedIn) throw AUTH_FAIL();
      return { configured: true, host: 'share.example', shares: created ? [link()] : [] };
    });
    dom()
      .daemon.on('POST', `/viewer/docs/${SLUG}/share`, () => {
        created = true;
        return { token: 'tok_a', url: 'https://share.example/s/tok_a', boards: 1 };
      });
    renderUi(<ShareDialog slug={SLUG} onClose={vi.fn()} />);
    expect(await screen.findByRole('button', { name: 'Sign in to create share links' })).toBeInTheDocument();
    signedIn = true;
    stream.event('auth', { auth: { signedIn: true, user: USER } });
    expect(await screen.findByDisplayValue('https://share.example/s/tok_a')).toBeInTheDocument();
    expect(dom().daemon.find('POST', `/viewer/docs/${SLUG}/share`)).toHaveLength(1);
  });

  it('SSE auth{signedIn:false} while ready → boot again → list rejected by auth → back to the CTA', async () => {
    let authed = true;
    authStatus(() => (authed ? { signedIn: true, configured: true, host: 'cloud.example', user: USER } : { signedIn: false, configured: true, providers: ['google'] }));
    dom().daemon.on('GET', `/viewer/docs/${SLUG}/shares`, () => {
      if (!authed) throw AUTH_FAIL();
      return { configured: true, host: 'share.example', shares: [link()] };
    });
    renderUi(<ShareDialog slug={SLUG} onClose={vi.fn()} />);
    expect(await screen.findByLabelText('Share link')).toBeInTheDocument();
    authed = false;
    stream.event('auth', { auth: { signedIn: false } });
    expect(await screen.findByRole('button', { name: 'Sign in to create share links' })).toBeInTheDocument();
  });
});
