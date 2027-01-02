// CollabShareDialog (Figma-like Share button): local file → Create link moves the file to a room and reopens the dialog in that
// room; room → invite link per access (edit/view), view-only participants can only share view links.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CollabShareDialog, REOPEN_SHARE_KEY } from './CollabShareDialog';
import { joinLink } from './files';
import { dom, fail, pickOption, renderUi, selectValue } from './test/dom';

const SERVER = 'wss://sync.example.com';

afterEach(() => {
  sessionStorage.clear();
  location.hash = '';
});

describe('CollabShareDialog', () => {
  it('local file: Create link moves it to a room and reopens Share there with the chosen access', async () => {
    dom().daemon.on('POST', '/viewer/rooms/create', () => ({ slug: 'room-abc123', server: SERVER, access: 'edit', editToken: 'edit-tok', viewToken: 'view-tok' }));
    renderUi(<CollabShareDialog slug="my-file" isRoom={false} people={[]} onTab={vi.fn()} onClose={vi.fn()} />);
    pickOption(screen.getByLabelText('Link access'), 'view');
    expect(screen.getByText(/without editing/)).toBeInTheDocument();
    expect(screen.getByText(/Rooms don’t keep version history yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
    await waitFor(() => expect(location.hash).toBe('#/d/room-abc123'));
    expect(dom().daemon.find('POST', '/viewer/rooms/create')[0]?.body).toEqual({ slug: 'my-file' });
    expect(sessionStorage.getItem(REOPEN_SHARE_KEY)).toBe('room-abc123\nview');
  });

  it('local file without sign-in: shows the sign-in prompt instead of Create link', async () => {
    dom().daemon.on('POST', '/viewer/rooms/create', () => {
      throw fail('EXPORT_FAILED', 500, 'sync server rejected room creation: sign in to Lakar Cloud is required');
    });
    renderUi(<CollabShareDialog slug="my-file" isRoom={false} people={[]} onTab={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
    expect(await screen.findByText('Sign in to Lakar Cloud to invite people to this file.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('room: switches the invite link between edit and view tokens and lists people', async () => {
    dom().daemon.on('GET', '/viewer/rooms/room-abc123/share', () => ({ slug: 'room-abc123', server: SERVER, access: 'edit', editToken: 'edit-tok', viewToken: 'view-tok' }));
    renderUi(
      <CollabShareDialog
        slug="room-abc123"
        isRoom
        people={[
          { key: 'self', name: 'You', access: 'edit', kind: 'human', self: true },
          { key: 'p1', name: 'Rina', access: 'view', kind: 'human', color: 'pink' },
        ]}
        onTab={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const input = await screen.findByLabelText<HTMLInputElement>('Invite link');
    await waitFor(() => expect(input.value).toBe(joinLink(SERVER, 'edit-tok')));
    pickOption(screen.getByLabelText('Link access'), 'view');
    expect(input.value).toBe(joinLink(SERVER, 'view-tok'));
    expect(screen.getByText('Rina')).toBeInTheDocument();
    expect(screen.getAllByText('can view').length).toBeGreaterThan(0);
  });

  it('room joined with a view link: only the view link can be shared', async () => {
    dom().daemon.on('GET', '/viewer/rooms/room-v/share', () => ({ slug: 'room-v', server: SERVER, access: 'view', viewToken: 'view-tok' }));
    renderUi(<CollabShareDialog slug="room-v" isRoom people={[]} onTab={vi.fn()} onClose={vi.fn()} />);
    const input = await screen.findByLabelText<HTMLInputElement>('Invite link');
    await waitFor(() => expect(input.value).toBe(joinLink(SERVER, 'view-tok')));
    expect(selectValue(screen.getByLabelText('Link access'))).toBe('view');
    fireEvent.click(screen.getByRole('combobox', { name: 'Link access' }));
    expect(screen.getByRole('option', { name: /can edit/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(/you can only share a view link/)).toBeInTheDocument();
  });

  it('Snapshot link tab hands over to the snapshot dialog', () => {
    const onTab = vi.fn();
    renderUi(<CollabShareDialog slug="my-file" isRoom={false} people={[]} onTab={onTab} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Snapshot link' }));
    expect(onTab).toHaveBeenCalledWith('snapshot');
  });
});
