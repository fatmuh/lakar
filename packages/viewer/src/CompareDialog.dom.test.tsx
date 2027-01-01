// Dialog "Compare with current" (spec-design-batch item 3, desain kT7CL + L9M0S6): aksi Compare entri lama membuka
// dialog; ringkasan jumlah, daftar board, daftar perubahan, pane screenshot (GET screenshot?rev=&board=), state
// E_NO_SNAPSHOT, identik → Restore nonaktif, ⌘/Ctrl+Enter memulihkan.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HistoryPanel } from './HistoryPanel';
import { dom, fail, renderUi } from './test/dom';
import type { HistoryEntry } from './api';

// Slug unik per tes: cache revisi/screenshot api adalah singleton modul per file tes.
let SLUG = 'doc';
let n = 0;
const ENTRIES: HistoryEntry[] = [
  { rev: 3, description: 'Add cards', opsSummary: 'add×3', opCount: 3, at: '2026-01-02T10:00:00Z', session: 'sess-111', snapshot: true },
  { rev: 2, description: 'Tightened headline tracking', opsSummary: 'update×1', opCount: 1, at: '2026-01-02T09:00:00Z', session: 'sess-111', snapshot: true },
];
const board = (kids: unknown[]) => ({ id: 'B1', type: 'board', name: 'Feature grid', width: 400, height: 300, children: kids });
const doc = (rev: number, boards: unknown[]) => ({ schemaVersion: 8, id: 'Doc00001', rev, pages: [{ id: 'P1', name: 'Page', children: boards }] });
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0x90, 0, 0, 1, 0x2c, 8, 6, 0, 0, 0]);

function setup(revs: Record<number, unknown>, shot: (rev: number) => Response | never = () => new Response(PNG, { status: 200, headers: { 'content-type': 'image/png', 'x-lakar-board': 'B1' } })) {
  SLUG = `doc-${++n}`;
  const onRestore = vi.fn();
  const d = dom().daemon;
  d.on('GET', `/viewer/docs/${SLUG}/history`, () => ({ entries: ENTRIES }));
  d.on('GET', new RegExp(`^/viewer/docs/${SLUG}/revs/(\\d+)$`), (_r, m) => ({ doc: revs[Number(m[1])] }));
  d.on('GET', `/viewer/docs/${SLUG}/screenshot`, (r) => shot(Number(r.query.get('rev'))));
  const ui = renderUi(<HistoryPanel slug={SLUG} rev={3} onPreview={vi.fn()} onRestore={onRestore} />);
  return { onRestore, ...ui };
}

const openCompare = async () => {
  const title = await screen.findByText('Tightened headline tracking');
  // Aksi entri lama tampil saat entri di-hover (desain L9M0S6 kartu a).
  expect(screen.getAllByRole('button', { name: 'Compare' })).toHaveLength(1);
  fireEvent.mouseEnter(title.closest('.history-entry')!);
  const compare = screen.getAllByRole('button', { name: 'Compare' }).find((b) => b.getAttribute('aria-haspopup') === 'dialog')!;
  fireEvent.click(compare);
  return screen.findByRole('dialog', { name: 'Compare with current' });
};

describe('CompareDialog', () => {
  it('jumlah tambah/ubah/hapus, daftar board, daftar perubahan; pane memuat GET screenshot?rev=&board=', async () => {
    setup({
      2: doc(2, [board([{ id: 'T1', type: 'text', name: 'Headline', letterSpacing: -0.2 }, { id: 'P1', type: 'rect', name: 'Placeholder' }])]),
      3: doc(3, [board([{ id: 'T1', type: 'text', name: 'Headline', letterSpacing: -0.5 }, { id: 'C1', type: 'frame', name: 'Card', children: [] }])]),
    });
    const dlg = await openCompare();
    await within(dlg).findByText('BOARDS CHANGED · 1');
    expect(within(dlg).getByText(/^\+1 added$/)).toBeTruthy();
    expect(within(dlg).getByText(/^~1 changed$/)).toBeTruthy();
    expect(within(dlg).getByText(/^−1 removed$/)).toBeTruthy();
    expect(within(dlg).getByText('letterSpacing −0.2 → −0.5')).toBeTruthy();
    expect(within(dlg).getByText('Restoring adds a new revision — rev 2 becomes rev 4. Nothing is lost.')).toBeTruthy();
    await waitFor(() => expect(dlg.querySelectorAll('.compare-shot img')).toHaveLength(2));
    const shots = dom().daemon.find('GET', `/viewer/docs/${SLUG}/screenshot`);
    expect(shots.map((r) => `${r.query.get('rev')}:${r.query.get('board')}`).sort()).toEqual(['2:B1', '3:B1']);
  });

  it('snapshot tidak ada (E_NO_SNAPSHOT) → "No snapshot for rev n"; jumlah tetap tampil', async () => {
    setup(
      { 2: doc(2, [board([])]), 3: doc(3, [board([{ id: 'X', type: 'rect', name: 'X' }])]) },
      (rev) => {
        if (rev === 2) throw fail('E_NO_SNAPSHOT', 404);
        return new Response(PNG, { status: 200 });
      },
    );
    const dlg = await openCompare();
    expect(await within(dlg).findByText('No snapshot for rev 2')).toBeTruthy();
    expect(within(dlg).getByText(/^\+1 added$/)).toBeTruthy();
  });

  it('render gagal → "Couldn’t render rev n" + Retry memuat ulang', async () => {
    let calls = 0;
    setup({ 2: doc(2, [board([])]), 3: doc(3, [board([{ id: 'X', type: 'rect', name: 'X' }])]) }, (rev) => {
      if (rev === 2 && calls++ === 0) throw fail('RENDER_FAILED', 503);
      return new Response(PNG, { status: 200 });
    });
    const dlg = await openCompare();
    fireEvent.click(await within(dlg).findByRole('button', { name: /Retry/ }));
    await waitFor(() => expect(dlg.querySelectorAll('.compare-shot img')).toHaveLength(2));
  });

  it('identik dengan dokumen kini → Restore nonaktif ("Already current"); selain itu ⌘/Ctrl+Enter memulihkan', async () => {
    const same = doc(2, [board([])]);
    const first = setup({ 2: same, 3: { ...same, rev: 3 } });
    const dlg = await openCompare();
    await within(dlg).findByText('Identical to the current document');
    const restore = within(dlg).getByRole('button', { name: /Restore this version/ }) as HTMLButtonElement;
    expect(restore.disabled).toBe(true);
    expect(restore.title).toBe('Already current');
    first.unmount();

    const second = setup({ 2: doc(2, [board([])]), 3: doc(3, [board([{ id: 'X', type: 'rect', name: 'X' }])]) });
    const dlg2 = await openCompare();
    await within(dlg2).findByText('BOARDS CHANGED · 1');
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    expect(second.onRestore).toHaveBeenCalledWith(ENTRIES[1]);
    expect(screen.queryByRole('dialog', { name: 'Compare with current' })).toBeNull();
  });

  it('tombol C pada entri lama terfokus membuka dialog', async () => {
    setup({ 2: doc(2, [board([])]), 3: doc(3, [board([])]) });
    await screen.findByText('Tightened headline tracking');
    const entry = screen.getByText('Tightened headline tracking').closest('[role="button"]') as HTMLElement;
    fireEvent.keyDown(entry, { key: 'c' });
    expect(await screen.findByRole('dialog', { name: 'Compare with current' })).toBeTruthy();
  });
});
