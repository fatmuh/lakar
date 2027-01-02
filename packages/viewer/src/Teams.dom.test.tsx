// Teams (spec-teams) in the viewer: sidebar, team page per role, invite links, moving files, accepting an invite in the Join
// dialog (including one waiting for sign-in), and the Share dialog of a team file without a link.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { CollabShareDialog } from './CollabShareDialog';
import { JoinRoomDialog } from './JoinRoomDialog';
import { parseRoute } from './files';
import { parseJoinInput, teamInviteToken, teamTokenOf, webJoinLink } from './inviteLink';
import { keepPendingInvite, takePendingInvite } from './pendingInvite';
import { resetTeams } from './teamList';
import { TeamPage, TeamsNav } from './Teams';
import { dom, fail, renderUi } from './test/dom';

const SERVER = 'https://sync.lakar.dev';
const TEAM = { id: 't1', name: 'Acme', role: 'owner', members: 2, files: 1, createdAt: '2027-01-01T00:00:00.000Z' };
const ANA = { id: 'u1', name: 'Ana', avatarUrl: null, role: 'owner', joinedAt: TEAM.createdAt, you: true, email: 'ana@example.com' };
const BUDI = { id: 'u2', name: 'Budi', avatarUrl: null, role: 'editor', joinedAt: TEAM.createdAt, you: false, email: 'budi@example.com' };
const FILE = { id: 'f1', title: 'Landing', rev: 3, createdAt: TEAM.createdAt, updatedAt: new Date().toISOString(), createdBy: 'u2', canDelete: true };

function daemon({ role = 'owner', files = [FILE], teams = true }: { role?: string; files?: unknown[]; teams?: boolean } = {}) {
  const d = dom().daemon;
  const team = { ...TEAM, role };
  d.on('GET', '/viewer/teams', () => (teams ? { available: true, signedIn: true, server: SERVER, teams: [team] } : { available: false, signedIn: false, teams: [] }));
  d.on('GET', '/viewer/teams/t1', () => ({ team, members: [{ ...ANA, role: role === 'owner' ? 'owner' : role }, BUDI], files }));
  d.on('GET', '/viewer/teams/t1/invites', () => ({ invites: [] }));
  d.on('GET', '/viewer/docs', () => ({ docs: [] }));
  return d;
}

beforeEach(() => resetTeams());
afterEach(() => {
  location.hash = '';
  sessionStorage.clear();
});

describe('links and routes', () => {
  it('a team invite travels through every existing invite form', () => {
    const link = webJoinLink(SERVER, teamInviteToken('abc-123'), 'Acme')!;
    expect(link).toBe('https://app.lakar.dev/r/Acme#t=team-invite_abc-123');
    const invite = parseJoinInput(link)!;
    expect(teamTokenOf(invite)).toBe('abc-123');
    expect(teamTokenOf({ token: 'q8R_2xYz-9AbCdEfGhIjKlMnOpQrStUv' })).toBeUndefined();
  });
  it('#/team/<id> is a route', () => {
    expect(parseRoute('#/team/t1')).toEqual({ name: 'team', id: 't1' });
  });
});

describe('TeamsNav', () => {
  it('stays hidden when the sync server has no teams', async () => {
    const d = daemon({ teams: false });
    renderUi(<TeamsNav active={undefined} />);
    await waitFor(() => expect(d.find('GET', '/viewer/teams')).toHaveLength(1));
    expect(screen.queryByText('Teams')).toBeNull();
  });
  it('creates a team and opens it', async () => {
    const d = daemon();
    d.on('POST', '/viewer/teams', () => ({ team: { ...TEAM, id: 't9', name: 'Studio' } }));
    const { user } = renderUi(<TeamsNav active="t1" />);
    expect(await screen.findByRole('link', { name: /Acme/ })).toHaveAttribute('aria-current', 'page');
    await user.click(screen.getByRole('button', { name: 'New team' }));
    await user.type(screen.getByLabelText('Team name'), '  Studio ');
    await user.click(screen.getByRole('button', { name: 'Create team' }));
    await waitFor(() => expect(location.hash).toBe('#/team/t9'));
    expect(d.find('POST', '/viewer/teams')[0]!.body).toEqual({ name: 'Studio' });
  });
  it('explains the team limit in plain words', async () => {
    daemon().on('POST', '/viewer/teams', () => {
      throw fail('QUOTA_EXCEEDED', 403, 'kuota');
    });
    const { user } = renderUi(<TeamsNav active={undefined} />);
    await user.click(await screen.findByRole('button', { name: 'New team' }));
    await user.type(screen.getByLabelText('Team name'), 'X');
    await user.click(screen.getByRole('button', { name: 'Create team' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You’ve reached the team limit');
  });
});

describe('TeamPage', () => {
  it('opens a team file', async () => {
    daemon().on('POST', '/viewer/teams/t1/files/f1/open', () => ({ slug: 'room-f1' }));
    const { user } = renderUi(<TeamPage id="t1" docs={[]} />);
    expect(await screen.findByText(/Added by Budi/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Landing' }));
    await waitFor(() => expect(location.hash).toBe('#/d/room-f1'));
  });
  it('a viewer cannot invite, add, rename or delete', async () => {
    daemon({ role: 'viewer', files: [{ ...FILE, canDelete: false }] });
    const { user } = renderUi(<TeamPage id="t1" docs={[]} />);
    await screen.findByText('Landing');
    expect(screen.queryByRole('button', { name: 'Add file' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Invite people' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Actions for Landing' }));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Open']);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Team actions' }));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Leave team']);
  });
  it('shows a clear page after losing access', async () => {
    daemon().on('GET', '/viewer/teams/t1', () => {
      throw fail('NOT_FOUND', 404);
    });
    renderUi(<TeamPage id="t1" docs={[]} />);
    expect(await screen.findByText('Team not found')).toBeInTheDocument();
  });
  it('offers sign-in when the account is signed out', async () => {
    daemon().on('GET', '/viewer/teams/t1', () => {
      throw fail('UNAUTHORIZED', 401);
    });
    renderUi(<TeamPage id="t1" docs={[]} />);
    expect(await screen.findByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '#/settings/connections');
  });
  it('does not pull you back when you left the page while a file was opening', async () => {
    let finish = () => {};
    daemon().on('POST', '/viewer/teams/t1/files/f1/open', () => new Promise((r) => (finish = () => r({ slug: 'room-f1' }))) as never);
    const { user, unmount } = renderUi(<TeamPage id="t1" docs={[]} />);
    await user.click(await screen.findByRole('button', { name: 'Landing' }));
    location.hash = '#/projects';
    unmount();
    finish();
    await new Promise((r) => setTimeout(r, 20));
    expect(location.hash).toBe('#/projects');
  });
  it('moves one of my own files, never a shared one', async () => {
    const d = daemon({ files: [] });
    d.on('POST', '/viewer/teams/t1/files', () => ({ slug: 'room-f2' }));
    const base = { rev: 1, updatedAt: TEAM.createdAt, boardCount: 0, firstBoardId: null };
    const { user } = renderUi(<TeamPage id="t1" docs={[{ ...base, slug: 'mine', name: 'Mine' }, { ...base, slug: 'room-x', name: 'Shared', remote: true }] as never} />);
    await user.click((await screen.findAllByRole('button', { name: 'Add file' }))[0]!);
    const list = screen.getByRole('group', { name: 'Your files' });
    expect(within(list).queryByText('Shared')).toBeNull();
    await user.click(within(list).getByText('Mine'));
    await waitFor(() => expect(d.find('POST', '/viewer/teams/t1/files')[0]?.body).toEqual({ slug: 'mine' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
  it('the owner creates an invite link, changes a role and removes a member', async () => {
    const d = daemon();
    d.on('POST', '/viewer/teams/t1/invites', () => ({ invite: { role: 'editor', token: 'inv1', expiresAt: '2027-01-15T12:00:00.000Z' } }));
    d.on('PATCH', '/viewer/teams/t1/members/u2', () => ({ member: { ...BUDI, role: 'viewer' } }));
    d.on('DELETE', '/viewer/teams/t1/members/u2', () => ({ id: 'u2' }));
    const { user } = renderUi(<TeamPage id="t1" docs={[]} />);
    await user.click(await screen.findByRole('button', { name: 'Invite people' }));
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create invite link' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Create invite link' }));
    expect(await screen.findByLabelText<HTMLInputElement>('Invite link')).toHaveValue('https://app.lakar.dev/r/Acme#t=team-invite_inv1');
    await user.click(screen.getByRole('combobox', { name: 'Role of Budi' }));
    await user.click(screen.getByRole('option', { name: /can view/ }));
    await waitFor(() => expect(d.find('PATCH', '/viewer/teams/t1/members/u2')[0]?.body).toEqual({ role: 'viewer' }));
    await user.click(screen.getByRole('button', { name: 'Remove Budi' }));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(d.find('DELETE', '/viewer/teams/t1/members/u2')).toHaveLength(1));
  });
});

describe('joining a team', () => {
  const link = `https://app.lakar.dev/r/Acme#t=${teamInviteToken('abc')}`;
  it('shows the team and role first, then joins and opens it', async () => {
    const d = daemon();
    d.on('POST', '/viewer/team-invites/preview', () => ({ team: { id: 't1', name: 'Acme' }, role: 'editor', members: 3, joined: false }));
    d.on('POST', '/viewer/team-invites/accept', () => ({ team: TEAM }));
    const { user } = renderUi(<JoinRoomDialog onClose={vi.fn()} />);
    await user.click(screen.getByLabelText('Invite link'));
    await user.paste(link);
    expect(await screen.findByText(/Acme · 3 members · you’ll join with “can edit” access/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Join team' }));
    await waitFor(() => expect(location.hash).toBe('#/team/t1'));
    expect(d.find('POST', '/viewer/team-invites/accept')[0]!.body).toEqual({ server: 'wss://sync.lakar.dev', token: 'abc' });
    expect(d.find('POST', '/viewer/rooms/join')).toHaveLength(0);
  });
  it('an expired invite cannot be joined', async () => {
    daemon().on('POST', '/viewer/team-invites/preview', () => {
      throw fail('NOT_FOUND', 404);
    });
    const { user } = renderUi(<JoinRoomDialog onClose={vi.fn()} />);
    await user.click(screen.getByLabelText('Invite link'));
    await user.paste(link);
    expect(await screen.findByText(/expired or was turned off/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Join team' })).toBeDisabled();
  });
  it('signed out: Sign in keeps the invite for later', async () => {
    daemon().on('POST', '/viewer/team-invites/preview', () => {
      throw fail('UNAUTHORIZED', 401);
    });
    const { user } = renderUi(<JoinRoomDialog onClose={vi.fn()} />);
    await user.click(screen.getByLabelText('Invite link'));
    await user.paste(link);
    await user.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(location.hash).toBe('#/settings/connections');
    expect(takePendingInvite()).toBe(`#/join?server=${encodeURIComponent('wss://sync.lakar.dev')}&token=team-invite_abc&name=Acme`);
    expect(takePendingInvite()).toBeUndefined();
  });
  it('the app reopens an invite kept before sign-in', async () => {
    const d = daemon();
    d.on('GET', '/status', () => ({ version: '0', schemaVersion: 27, port: 7466, cloud: true }));
    d.on('GET', '/viewer/auth/status', () => ({ signedIn: true, configured: true, user: { id: 'u1', email: 'ana@example.com' } }));
    d.on('POST', '/viewer/team-invites/preview', () => ({ team: { id: 't1', name: 'Acme' }, role: 'viewer', members: 1, joined: false }));
    keepPendingInvite({ server: 'wss://sync.lakar.dev', token: teamInviteToken('abc'), name: 'Acme' });
    renderUi(<App />);
    expect(await screen.findByText(/Acme · 1 member · you’ll join with “can view” access/)).toBeInTheDocument();
    // The token does not stay in the address bar.
    expect(location.hash).toBe('#/join');
  });
});

describe('Share on a team file', () => {
  it('offers no link', async () => {
    daemon().on('GET', '/viewer/rooms/room-f1/share', () => ({ slug: 'room-f1', server: 'wss://sync.lakar.dev', access: 'edit', team: { id: 't1', name: 'Acme' } }));
    renderUi(<CollabShareDialog slug="room-f1" isRoom people={[]} onTab={vi.fn()} onClose={vi.fn()} />);
    expect(await screen.findByText('Everyone in Acme can open this file')).toBeInTheDocument();
    expect(screen.queryByLabelText('Invite link')).toBeNull();
    expect(screen.getByRole('link', { name: 'invite them to the team' })).toHaveAttribute('href', '#/team/t1');
  });
});
