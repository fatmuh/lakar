// Single column Join room dialog: paste an invite link (or a bare token) → server/token/title come from the link,
// without Server and Your name fields (participant name = cloud account, filled by lakard).
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JoinRoomDialog } from './JoinRoomDialog';
import { dom, renderUi } from './test/dom';

const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';

afterEach(() => {
  location.hash = '';
});

describe('JoinRoomDialog', () => {
  it('pasting a web invite link joins the hosted room with the file name as title', async () => {
    dom().daemon.on('POST', '/viewer/rooms/join', () => ({ slug: 'room-abcdef', server: 'wss://sync.lakar.dev', name: 'Shady Coffee', rev: 0, peers: 1, connected: true }));
    const onClose = vi.fn();
    renderUi(<JoinRoomDialog onClose={onClose} />);
    expect(screen.queryByLabelText(/Server/)).toBeNull();
    expect(screen.queryByLabelText(/Your name/)).toBeNull();
    const join = screen.getByRole('button', { name: 'Join' });
    expect(join).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Invite link'), { target: { value: `https://app.lakar.dev/r/Shady-Coffee#t=${TOKEN}` } });
    expect(screen.getByText('“Shady Coffee”')).toBeInTheDocument();
    fireEvent.click(join);
    await waitFor(() => expect(location.hash).toBe('#/d/room-abcdef'));
    expect(dom().daemon.find('POST', '/viewer/rooms/join')[0]?.body).toEqual({ server: 'wss://sync.lakar.dev', token: TOKEN, title: 'Shady Coffee' });
    expect(onClose).toHaveBeenCalled();
  });

  it('a bare token joins on the default sync server; junk shows an inline error', () => {
    renderUi(<JoinRoomDialog onClose={vi.fn()} />);
    const input = screen.getByLabelText('Invite link');
    fireEvent.change(input, { target: { value: 'not a link' } });
    expect(screen.getByText(/doesn’t look like a Lakar invite link/)).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: 'Join' })).toBeDisabled();
    fireEvent.change(input, { target: { value: TOKEN } });
    expect(screen.getByRole('button', { name: 'Join' })).toBeEnabled();
  });

  it('a deep-link prefill shows as a ready invite link', () => {
    renderUi(<JoinRoomDialog initialServer="wss://sync.lakar.dev" initialToken={TOKEN} initialTitle="Shady Coffee" onClose={vi.fn()} />);
    expect(screen.getByLabelText<HTMLInputElement>('Invite link').value).toBe(`https://app.lakar.dev/r/Shady-Coffee#t=${TOKEN}`);
    expect(screen.getByRole('button', { name: 'Join' })).toBeEnabled();
  });
});
