// Dialog New file: preset Blank tampil pertama sebagai kanvas kosong, Desktop tetap pilihan awal yang kompatibel,
// dan submit mengirim bentuk board yang dipilih ke POST /viewer/docs.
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
  it('menampilkan lima preset dengan Blank pertama; Desktop tetap pilihan awal', () => {
    open();
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(5);
    expect(radios.map((r) => r.querySelector('.preset-name')?.textContent)).toEqual(['Blank', 'Desktop', 'Tablet', 'Mobile', 'Custom']);
    expect(radios[0]).toHaveTextContent('Empty canvas');
    expect(radios[0]).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('radio', { name: /Desktop/ })).toHaveAttribute('aria-checked', 'true');
  });

  it('panah kiri dari Blank melingkar ke Custom; panah kanan kembali ke Blank', async () => {
    const { user } = open();
    const blank = screen.getByRole('radio', { name: /Blank/ });
    await user.click(blank);
    expect(blank).toHaveAttribute('aria-checked', 'true');
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('radio', { name: /Custom/ })).toHaveAttribute('aria-checked', 'true');
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: /Blank/ })).toHaveAttribute('aria-checked', 'true');
  });

  it('Blank mengirim {preset:blank}, menutup dialog, dan membuka file baru', async () => {
    const { user, onClose } = open();
    await user.click(screen.getByRole('radio', { name: /Blank/ }));
    await user.click(screen.getByRole('button', { name: 'Create file' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(createBody()).toEqual({ name: 'Untitled', board: { preset: 'blank' } });
    expect(location.hash).toBe('#/d/untitled');
  });

  it('tanpa mengubah pilihan, submit tetap mengirim Desktop seperti sebelumnya', async () => {
    const { user, onClose } = open();
    await user.click(screen.getByRole('button', { name: 'Create file' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(createBody()).toEqual({ name: 'Untitled', board: { preset: 'desktop' } });
  });
});
