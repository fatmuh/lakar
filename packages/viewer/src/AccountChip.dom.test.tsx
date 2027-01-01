// Account chip in the Dashboard sidebar (spec-first-run-signin task E): four states — signed-in
// (initials avatar + name/email, Connections link), signed-out+configured (old block + Sign in),
// session expired (last user + warning dot + "Session expired"), and fallback (old block)
// for cloud off / failed status / daemon without auth. The SSE `auth` event refreshes the state.
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AccountChip } from './AccountChip';
import type { AuthStatus, CloudUser } from './api';
import { dom, fail, renderUi, stream } from './test/dom';

const USER: CloudUser = { id: 'u1', email: 'ana@studio.id', name: 'Ana Putri' };

function daemonAuth(status: Partial<AuthStatus> | 'fail') {
  const d = dom().daemon;
  d.on('GET', '/viewer/auth/status', () => {
    if (status === 'fail') throw fail('EXPORT_FAILED', 500);
    return { signedIn: false, configured: true, ...status };
  });
  return d;
}

const chip = () => document.querySelector<HTMLAnchorElement>('a.account-chip')!;

describe('AccountChip — four states', () => {
  it('signed in → initials avatar + name + email, the row links to Connections', async () => {
    daemonAuth({ signedIn: true, user: USER });
    renderUi(<AccountChip />);
    await waitFor(() => expect(screen.getByText('Ana Putri')).toBeInTheDocument());
    expect(screen.getByText('ana@studio.id')).toBeInTheDocument();
    expect(document.querySelector('.cloud-avatar')?.textContent).toBe('AP');
    expect(chip().getAttribute('aria-label')).toBe('Lakar Cloud account: Ana Putri');
    expect(chip().getAttribute('href')).toBe('#/settings/connections');
  });

  it('signed out + configured → old block + Sign in button to Connections', async () => {
    daemonAuth({ signedIn: false });
    renderUi(<AccountChip />);
    await waitFor(() => expect(screen.getByText('Sign in')).toBeInTheDocument());
    expect(screen.getByText('Lakar')).toBeInTheDocument();
    expect(chip().getAttribute('href')).toBe('#/settings/connections');
  });

  it('cloud off / failed status → the exact old block, no Sign in button', async () => {
    daemonAuth({ configured: false });
    const { unmount } = renderUi(<AccountChip />);
    await waitFor(() => expect(screen.getByText('Lakar')).toBeInTheDocument());
    await waitFor(() => expect(dom().daemon.find('GET', '/viewer/auth/status')).toHaveLength(1));
    expect(screen.queryByText('Sign in')).not.toBeInTheDocument();
    unmount();

    daemonAuth('fail');
    renderUi(<AccountChip />);
    await waitFor(() => expect(dom().daemon.find('GET', '/viewer/auth/status')).toHaveLength(2));
    expect(screen.queryByText('Sign in')).not.toBeInTheDocument();
    expect(screen.getByText('Lakar')).toBeInTheDocument();
  });

  it('session expired (E4) → last user + warning dot + "Session expired"; a new sign-in clears it', async () => {
    // sign in first so the last profile is recorded, then the expired event.
    daemonAuth({ signedIn: true, user: USER });
    renderUi(<AccountChip />);
    stream.hello();
    await waitFor(() => expect(screen.getByText('Ana Putri')).toBeInTheDocument());

    // The service revokes the session: the daemon deletes session.json → the next status is signed-out.
    daemonAuth({ signedIn: false });
    stream.event('auth', { auth: { signedIn: false, reason: 'expired' } });
    await waitFor(() => expect(screen.getByText('Session expired')).toBeInTheDocument());
    expect(document.querySelector('.account-chip-dot')).not.toBeNull();
    expect(screen.getByText('Ana Putri')).toBeInTheDocument();
    expect(screen.queryByText('Sign in')).not.toBeInTheDocument();

    // New sign-in → back to the signed-in state.
    daemonAuth({ signedIn: true, user: USER });
    stream.event('auth', { auth: { signedIn: true, user: USER } });
    await waitFor(() => expect(screen.getByText('ana@studio.id')).toBeInTheDocument());
    expect(screen.queryByText('Session expired')).not.toBeInTheDocument();
  });
});
