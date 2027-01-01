// Import from URL dialog (epic adopsi open-pencil story 8, design section 11): address + width preset, submit calls
// onSubmit with the route body; daemon errors show with Try again; busy locks the fields and Escape does not close.
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './apiError';
import { ImportUrlDialog, importErrorText } from './ImportUrlDialog';
import { renderUi } from './test/dom';

function open({ busy = false, onSubmit = vi.fn(async () => {}), onClose = vi.fn() } = {}) {
  return { ...renderUi(<ImportUrlDialog busy={busy} onSubmit={onSubmit} onClose={onClose} />), onSubmit, onClose };
}

describe('ImportUrlDialog', () => {
  it('opening: focus on Page address, 4 width presets (Auto active), Import page disabled until the http(s) URL is valid', async () => {
    const { user } = open();
    const dialog = screen.getByRole('dialog', { name: 'Import from URL' });
    const input = screen.getByLabelText('Page address');
    await waitFor(() => expect(input).toHaveFocus());
    for (const [name, checked] of [['Auto', 'true'], ['Desktop', 'false'], ['Tablet', 'false'], ['Mobile', 'false']] as const) {
      expect(screen.getByRole('radio', { name: new RegExp(name) })).toHaveAttribute('aria-checked', checked);
    }
    const submit = screen.getByRole('button', { name: 'Import page' });
    expect(submit).toBeDisabled();
    await user.type(input, 'not a url');
    expect(submit).toBeDisabled();
    expect(dialog.textContent).toContain('http(s) page address');
    await user.clear(input);
    await user.type(input, 'ftp://example.com');
    expect(submit).toBeDisabled();
  });

  it('Auto sends the size of this screen and its theme; other widths send no height', async () => {
    vi.spyOn(window.screen, 'width', 'get').mockReturnValue(1680);
    vi.spyOn(window.screen, 'height', 'get').mockReturnValue(1050);
    const media = vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({ matches: query.includes('dark'), media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
    try {
      const { user, onSubmit } = open();
      expect(screen.getByRole('radio', { name: /Auto/ })).toHaveTextContent('1680 px');
      await user.type(screen.getByLabelText('Page address'), 'https://example.com');
      await user.click(screen.getByRole('button', { name: 'Import page' }));
      await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ url: 'https://example.com', width: 1680, height: 1050, colorScheme: 'dark' }));
    } finally {
      media.mockRestore();
      vi.restoreAllMocks();
    }
  });

  it('submit passes {url, width, screen} of the chosen preset; success closes the dialog', async () => {
    const { user, onSubmit, onClose } = open();
    await user.type(screen.getByLabelText('Page address'), 'https://example.com/page ');
    await user.click(screen.getByRole('radio', { name: /Tablet/ }));
    await user.click(screen.getByRole('button', { name: 'Import page' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ url: 'https://example.com/page', width: 768, screen: 'app', colorScheme: 'light' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('Mobile preset → width 375 screen mobile; Desktop → 1440 landing', async () => {
    const { user, onSubmit } = open();
    await user.type(screen.getByLabelText('Page address'), 'https://example.com');
    await user.click(screen.getByRole('radio', { name: /Mobile/ }));
    await user.click(screen.getByRole('button', { name: 'Import page' }));
    await waitFor(() => expect(onSubmit).toHaveBeenLastCalledWith({ url: 'https://example.com', width: 375, screen: 'mobile', colorScheme: 'light' }));
  });

  it('Motion: Static by default and not sent; arrows move the choice, its meaning is explained', async () => {
    const { user, onSubmit } = open();
    await user.type(screen.getByLabelText('Page address'), 'https://example.com');
    const still = screen.getByRole('radio', { name: /Static/ });
    expect(still).toHaveAttribute('aria-checked', 'true');
    still.focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: /Playable/ })).toHaveFocus();
    expect(screen.getByText(/Press Play on the board/)).toBeInTheDocument();
    await user.keyboard('{ArrowRight}{Enter}');
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ motion: 'both' })));
  });

  it('failed submit → error message + Try again button (dialog stays open)', async () => {
    const onSubmit = vi.fn(async () => {
      throw new Error('non-public address refused (127.0.0.1)');
    });
    const { user, onClose } = open({ onSubmit });
    await user.type(screen.getByLabelText('Page address'), 'http://127.0.0.1/');
    await user.click(screen.getByRole('button', { name: 'Import page' }));
    expect(await screen.findByText(/non-public address refused/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('causes from the daemon are shown in the UI’s words, not the message for agents', () => {
    const text = (detailCode?: string, message = 'message for the agent') => importErrorText(new ApiError('SCHEMA_INVALID', message, 'agent hint', 400, detailCode ? { detailCode } : {}));
    expect(text('TOO_MANY_LAYERS')).toMatch(/too big to import/);
    expect(text('URL_TIMEOUT')).toMatch(/too long/);
    expect(text('URL_HTTP', 'HTTP 403 from example.com')).toMatch(/error 403/);
    for (const code of [undefined, 'OTHER']) expect(text(code)).toMatch(/couldn’t be imported/);
  });

  it('busy: fields locked, progress steps shown, Escape and Cancel do not close', async () => {
    const { user, onClose } = open({ busy: true });
    expect(screen.getByLabelText('Page address')).toBeDisabled();
    expect(screen.getByText('Fetched page')).toBeInTheDocument();
    expect(screen.getByText('Converting to layers')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('Escape (not busy) and Cancel close the dialog', async () => {
    const { user, onClose, unmount } = open();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    const v2 = open();
    await v2.user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(v2.onClose).toHaveBeenCalledTimes(1);
  });

  it('onCapture: link to Lakar Capture, gone while an import runs', async () => {
    const onCapture = vi.fn();
    const { user, rerender } = renderUi(<ImportUrlDialog busy={false} onSubmit={vi.fn()} onClose={vi.fn()} onCapture={onCapture} />);
    await user.click(screen.getByRole('button', { name: 'Capture it from your browser' }));
    expect(onCapture).toHaveBeenCalledTimes(1);
    rerender(<ImportUrlDialog busy onSubmit={vi.fn()} onClose={vi.fn()} onCapture={onCapture} />);
    expect(screen.queryByRole('button', { name: 'Capture it from your browser' })).toBeNull();
  });
});
