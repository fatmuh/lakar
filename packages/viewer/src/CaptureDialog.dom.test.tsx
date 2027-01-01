// Dialog Capture from your browser (spec-browser-capture).
import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CaptureDialog } from './CaptureDialog';
import { renderUi } from './test/dom';

const tauri = globalThis as unknown as { __TAURI__?: unknown };
afterEach(() => void delete tauri.__TAURI__);

describe('CaptureDialog', () => {
  it('fokus di Download; tautannya zip yang dibundel bersama aplikasi; Done menutup', async () => {
    const onClose = vi.fn();
    const { user } = renderUi(<CaptureDialog onClose={onClose} />);
    const link = screen.getByRole('link', { name: 'Download' });
    await waitFor(() => expect(link).toHaveFocus());
    expect(link).toHaveAttribute('href', expect.stringMatching(/\/viewer\/lakar-capture\.zip$/));
    expect(link).toHaveAttribute('download', 'lakar-capture.zip');
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('aplikasi desktop: unduhan dibuka di browser sistem', async () => {
    const invoke = vi.fn(async () => undefined);
    tauri.__TAURI__ = { core: { invoke } };
    const { user } = renderUi(<CaptureDialog onClose={vi.fn()} />);
    await user.click(screen.getByRole('link', { name: 'Download' }));
    expect(invoke).toHaveBeenCalledWith('plugin:opener|open_url', { url: expect.stringMatching(/^http.*\/lakar-capture\.zip$/) });
  });
});
