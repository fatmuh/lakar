// Editor track grid di panel Design (spec-design-batch item 2, desain T1eNQ8 + e1lVR): baris per track, pemilih
// jenis, validasi, batas, mixed, dan sorotan track (store → overlay canvas).
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GRID_TRACKS_MAX, type DocOp } from '@lakar/schema';
import type { DesignTarget, Raw } from './designModel.js';
import { getGridFocus, GridTrackList } from './GridTracks';
import { renderUi } from './test/dom';

const t = (id: string, stored: Raw): DesignTarget => ({ id, type: 'frame', name: id, stored: { id, type: 'frame', layout: 'grid', ...stored }, resolved: { id, ...stored }, parentLayout: 'column' });

function list(targets: DesignTarget[], axis: 'gridTemplateColumns' | 'gridTemplateRows' = 'gridTemplateColumns') {
  const calls: { ops: DocOp[]; label: string }[] = [];
  const run = vi.fn((build: (ts: DesignTarget[]) => DocOp[], label: string) => calls.push({ ops: build(targets), label }));
  const ui = renderUi(<GridTrackList axis={axis} targets={targets} disabled={false} run={run} />);
  return { calls, run, ...ui };
}

describe('GridTrackList', () => {
  it('satu baris per track dengan nomor, jenis, nilai + pratinjau CSS', () => {
    list([t('g', { gridTemplateColumns: [{ fr: 1 }, 200, { minmax: [120, { fr: 1 }] }] })]);
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByText('1')).toBeTruthy();
    expect((screen.getByLabelText('Columns 2 type') as HTMLSelectElement).value).toBe('px');
    expect((screen.getByLabelText('Columns 2 size') as HTMLInputElement).value).toBe('200');
    expect((screen.getByLabelText('Columns 3 min') as HTMLInputElement).value).toBe('120');
    expect((screen.getByLabelText('Columns 3 max') as HTMLInputElement).value).toBe('1fr');
    expect(screen.getByText('1fr 200px minmax(120px, 1fr)')).toBeTruthy();
  });

  it('mengetik unit mengganti jenis; Enter menulis seluruh array sumbu dalam satu op', () => {
    const { calls } = list([t('g', { gridTemplateColumns: [{ fr: 1 }, 200] })]);
    const input = screen.getByLabelText('Columns 2 size');
    fireEvent.change(input, { target: { value: '2fr' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(calls).toEqual([{ ops: [{ op: 'update', id: 'g', patch: { gridTemplateColumns: [{ fr: 1 }, { fr: 2 }] } }], label: 'Change grid column 2' }]);
  });

  it('fr = 0: field merah + hint, tidak ada commit; blur memulihkan nilai sah', () => {
    const { calls } = list([t('g', { gridTemplateColumns: [{ fr: 1 }] })]);
    const input = screen.getByLabelText('Columns 1 size') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toBe('fr must be greater than 0.');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    fireEvent.blur(input);
    expect(input.value).toBe('1');
    expect(calls).toEqual([]);
  });

  it('pemilih jenis menulis track baru; ↑ menaikkan px', () => {
    const { calls } = list([t('g', { gridTemplateColumns: [200, { fr: 1 }] })]);
    fireEvent.change(screen.getByLabelText('Columns 1 type'), { target: { value: 'auto' } });
    fireEvent.keyDown(screen.getByLabelText('Columns 1 size'), { key: 'ArrowUp', shiftKey: true });
    expect(calls.map((c) => c.ops[0])).toEqual([
      { op: 'update', id: 'g', patch: { gridTemplateColumns: ['auto', { fr: 1 }] } },
      { op: 'update', id: 'g', patch: { gridTemplateColumns: [210, { fr: 1 }] } },
    ]);
  });

  it('kolom terakhir: Remove nonaktif; Add menambah 1fr; 24 track → Add nonaktif "24 tracks max"', () => {
    const { calls } = list([t('g', { gridTemplateColumns: [{ fr: 1 }] })]);
    expect((screen.getByRole('button', { name: 'Remove column 1' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Add column' }));
    expect(calls[0]!.ops).toEqual([{ op: 'update', id: 'g', patch: { gridTemplateColumns: [{ fr: 1 }, { fr: 1 }] } }]);
  });

  it('24 track: Add nonaktif dengan title', () => {
    list([t('g', { gridTemplateColumns: Array.from({ length: GRID_TRACKS_MAX }, () => ({ fr: 1 })) })]);
    const add = screen.getByRole('button', { name: 'Add column' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    expect(add.title).toBe('24 tracks max');
  });

  it('Rows tanpa template: state Auto; hapus baris terakhir mengosongkan template', () => {
    const empty = list([t('g', {})], 'gridTemplateRows');
    expect(screen.getByText('Rows size to their content. Add a track to fix a row height.')).toBeTruthy();
    empty.unmount();
    const { calls } = list([t('g', { gridTemplateRows: [40] })], 'gridTemplateRows');
    fireEvent.click(screen.getByRole('button', { name: 'Remove row 1' }));
    expect(calls[0]!.ops).toEqual([{ op: 'update', id: 'g', patch: { gridTemplateRows: null } }]);
  });

  it('dua grid beda kolom → Mixed + tombol "Use Row’s 3 tracks for all"', () => {
    const { calls } = list([t('Row', { gridTemplateColumns: [{ fr: 1 }, 200, 'auto'] }), t('Cards', { gridTemplateColumns: [{ fr: 1 }, { fr: 1 }] })]);
    expect(screen.getByText('Mixed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use Row’s 3 tracks for all' }));
    expect(calls[0]!.ops).toEqual([{ op: 'update', id: 'Cards', patch: { gridTemplateColumns: [{ fr: 1 }, 200, 'auto'] } }]);
  });

  it('hover baris menerbitkan track yang disorot ke overlay canvas; unmount membersihkannya', async () => {
    const ui = list([t('g', { gridTemplateColumns: [{ fr: 1 }, 200] })]);
    await waitFor(() => expect(getGridFocus()).toMatchObject({ nodeId: 'g', axis: 'gridTemplateColumns', hover: undefined }));
    fireEvent.mouseEnter(screen.getAllByRole('listitem')[1]!);
    await waitFor(() => expect(getGridFocus()?.hover).toBe(1));
    ui.unmount();
    expect(getGridFocus()).toBeUndefined();
  });
});
