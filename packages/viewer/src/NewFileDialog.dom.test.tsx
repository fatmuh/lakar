// New file dialog: the Blank preset shows first as an empty canvas, Desktop stays the compatible initial choice,
// and submit sends the chosen board shape to POST /viewer/docs.
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { NewFileDialog } from './NewFileDialog';
import { dom, renderUi } from './test/dom';

function open() {
  const onClose = vi.fn();
  dom().daemon.on('POST', '/viewer/docs', () => ({ slug: 'untitled', rev: 1 }));
  return { onClose, ...renderUi(<NewFileDialog taken={new Set()} onClose={onClose} />) };
}

const createBody = () => dom().daemon.find('POST', '/viewer/docs')[0]?.body;

describe('NewFileDialog', () => {
  it('shows five presets with Blank first; Desktop stays the initial choice', () => {
    open();
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(5);
    expect(radios.map((r) => r.querySelector('.preset-name')?.textContent)).toEqual(['Blank', 'Desktop', 'Tablet', 'Mobile', 'Custom']);
    expect(radios[0]).toHaveTextContent('Empty canvas');
    expect(radios[0]).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('radio', { name: /Desktop/ })).toHaveAttribute('aria-checked', 'true');
  });

  it('left arrow from Blank wraps to Custom; right arrow returns to Blank', async () => {
    const { user } = open();
    const blank = screen.getByRole('radio', { name: /Blank/ });
    await user.click(blank);
    expect(blank).toHaveAttribute('aria-checked', 'true');
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('radio', { name: /Custom/ })).toHaveAttribute('aria-checked', 'true');
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: /Blank/ })).toHaveAttribute('aria-checked', 'true');
  });

  it('Blank sends {preset:blank}, closes the dialog, and opens the new file', async () => {
    const { user, onClose } = open();
    await user.click(screen.getByRole('radio', { name: /Blank/ }));
    await user.click(screen.getByRole('button', { name: 'Create file' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(createBody()).toEqual({ name: 'Untitled', board: { preset: 'blank' } });
    expect(location.hash).toBe('#/d/untitled');
  });

  it('without changing the choice, submit still sends Desktop as before', async () => {
    const { user, onClose } = open();
    await user.click(screen.getByRole('button', { name: 'Create file' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(createBody()).toEqual({ name: 'Untitled', board: { preset: 'desktop' } });
  });
});
