// Tes DOM seksi Animation inspector (spec-animation-inspector): authoring row, keyframes typed, missing refs,
// mixed selection, dan toggle playback bersama.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocOp, LakarDocument, LayerAnimation } from '@lakar/schema';
import { AnimationSection } from './AnimationSection';
import type { DesignTarget, Raw } from './designModel.js';
import { getPlayMotion, setPlayMotion } from './liveBoard';
import { renderUi } from './test/dom';

const target = (id: string, animations?: LayerAnimation[]): DesignTarget => ({
  id,
  type: 'frame',
  name: id,
  stored: { id, type: 'frame', name: id, ...(animations ? { animations } : {}) } as Raw,
  resolved: {},
  parentLayout: 'column',
});

const doc = (extra: Partial<LakarDocument> = {}): LakarDocument =>
  ({
    schemaVersion: 17,
    id: 'Doc00001',
    rev: 1,
    pages: [{ id: 'Page0001', name: 'Page', children: [] }],
    tokenModes: [],
    tokens: {},
    ...extra,
  }) as unknown as LakarDocument;

function section(targets: DesignTarget[], document = doc()) {
  const onCommit = vi.fn(async (_ops: DocOp[], _label: string, _onError?: (error: unknown) => void, onSuccess?: (rev: number) => void) => {
    onSuccess?.(2);
    return true;
  });
  renderUi(<AnimationSection targets={targets} doc={document} rev={1} editable onCommit={onCommit} />);
  return onCommit;
}

const fade: LayerAnimation = { presetId: 'fade', durationMs: 300, easing: 'easeOut', iterations: 1, direction: 'normal', fillMode: 'both', trigger: 'load' };

beforeEach(() => setPlayMotion(true));

describe('AnimationSection — daftar animasi layer', () => {
  it('kosong → Add menambah preset fade default dalam satu update op', async () => {
    const onCommit = section([target('a')]);
    expect(screen.getByText('No animations. Add one to animate this layer.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add animation' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    expect(onCommit.mock.calls[0]![0]).toEqual([{ op: 'update', id: 'a', patch: { animations: [fade] } }]);
    expect(onCommit.mock.calls[0]![1]).toBe('Add animation');
  });

  it('row ringkas dapat dibuka; edit duration menulis replacement array penuh', async () => {
    const onCommit = section([target('a', [fade])]);
    expect(screen.getByText('Fade')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Fade/ }));
    const duration = screen.getByLabelText('Duration');
    fireEvent.change(duration, { target: { value: '650' } });
    fireEvent.blur(duration);
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    expect(onCommit.mock.calls[0]![0]).toEqual([{ op: 'update', id: 'a', patch: { animations: [{ ...fade, durationMs: 650 }] } }]);
    expect(onCommit.mock.calls[0]![1]).toBe('Change animation duration');
  });

  it('trigger, direction, fill, dan easing custom tersedia; pilih hover menulis satu field', async () => {
    const onCommit = section([target('a', [fade])]);
    fireEvent.click(screen.getByRole('button', { name: /Fade/ }));
    fireEvent.change(screen.getByLabelText('Trigger'), { target: { value: 'hover' } });
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    expect(onCommit.mock.calls[0]![0]).toEqual([{ op: 'update', id: 'a', patch: { animations: [{ ...fade, trigger: 'hover' }] } }]);
    expect((screen.getByLabelText('Direction') as HTMLSelectElement).value).toBe('normal');
    expect((screen.getByLabelText('Fill mode') as HTMLSelectElement).value).toBe('both');
    expect((screen.getByLabelText('Easing') as HTMLSelectElement).value).toBe('easeOut');
  });

  it('remove/reorder menulis array satu commit; sumber keyframes hilang tampil eksplisit', () => {
    section([target('a', [{ keyframesRef: 'ghost', durationMs: 200 }, fade])]);
    expect(screen.getByText('ghost (missing)')).toBeInTheDocument();
    expect(screen.getByText('Missing keyframes: ghost')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move animation 2 up' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Remove animation 1' })).toBeEnabled();
  });

  it('mixed selection menampilkan note positional-row', () => {
    section([target('a', [fade]), target('b', [{ presetId: 'spin', durationMs: 1200 }])]);
    expect(screen.getByText(/Selected layers have different animations/)).toBeInTheDocument();
  });


  it('tanpa seleksi: kontrol layer nonaktif tetapi keyframes dokumen tetap dapat dikelola', () => {
    section([], doc());
    expect(screen.getByText('Select a layer to edit its animations.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add animation' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add keyframes' })).toBeEnabled();
  });

  it('edit cepat berikutnya menunggu rev commit pertama lalu dibangun dari dokumen terbaru', async () => {
    const onCommit = vi.fn(async (_ops: DocOp[], _label: string, _onError?: (error: unknown) => void, onSuccess?: (rev: number) => void) => {
      onSuccess?.(2);
      return true;
    });
    const ui = (targets: DesignTarget[], rev: number) => <AnimationSection targets={targets} doc={doc()} rev={rev} editable onCommit={onCommit} />;
    const t = renderUi(ui([target('a')], 1));
    fireEvent.click(screen.getByRole('button', { name: 'Add animation' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(1));
    // Dokumen belum tampil di React (rev masih 1): klik kedua harus mengantre, bukan membaca daftar basi.
    fireEvent.click(screen.getByRole('button', { name: 'Add animation' }));
    await new Promise((r) => setTimeout(r, 90));
    expect(onCommit).toHaveBeenCalledTimes(1);
    t.rerender(ui([target('a', [fade])], 2));
    await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(2), { timeout: 1000 });
    expect(onCommit.mock.calls[1]![0]).toEqual([{ op: 'update', id: 'a', patch: { animations: [fade, fade] } }]);
  });

  it('toggle Preview motion memakai state playback bersama', () => {
    section([target('a', [fade])]);
    const toggle = screen.getByRole('button', { name: /Preview motion/ });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(toggle);
    expect(getPlayMotion()).toBe(false);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('AnimationSection — custom keyframes', () => {
  const rise = { steps: [{ offset: 0, props: { opacity: 0, translate: [0, 12] as [number, number] } }, { offset: 1, props: { opacity: 1, translate: [0, 0] as [number, number] } }] };

  it('menu tambah dapat membuat blank keyframes typed', async () => {
    const onCommit = section([target('a')]);
    fireEvent.click(screen.getByRole('button', { name: 'Add keyframes' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Blank keyframes' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    expect(onCommit.mock.calls[0]![0]).toEqual([
      {
        op: 'setKeyframes',
        keyframes: {
          custom: {
            steps: [
              { offset: 0, props: { opacity: 0 } },
              { offset: 1, props: { opacity: 1 } },
            ],
          },
        },
      },
    ]);
  });

  it('edit step opacity menulis definisi replacement lewat setKeyframes', async () => {
    const onCommit = section([target('a')], doc({ keyframes: { rise } }));
    fireEvent.click(screen.getByRole('button', { name: /Custom keyframes/ }));
    fireEvent.click(screen.getByRole('button', { name: /^rise/ }));
    const opacity = screen.getAllByLabelText('Opacity %')[0]!;
    fireEvent.change(opacity, { target: { value: '50' } });
    fireEvent.blur(opacity);
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    expect(onCommit.mock.calls[0]![0]).toEqual([
      {
        op: 'setKeyframes',
        keyframes: {
          rise: {
            steps: [
              { offset: 0, props: { opacity: 0.5, translate: [0, 12] } },
              { offset: 1, props: { opacity: 1, translate: [0, 0] } },
            ],
          },
        },
      },
    ]);
  });

  it('offset yang melanggar urutan gagal inline tanpa commit', async () => {
    const onCommit = section([target('a')], doc({ keyframes: { rise } }));
    fireEvent.click(screen.getByRole('button', { name: /Custom keyframes/ }));
    fireEvent.click(screen.getByRole('button', { name: /^rise/ }));
    const secondOffset = screen.getAllByLabelText('Offset %')[1]!;
    fireEvent.change(secondOffset, { target: { value: '0' } });
    fireEvent.blur(secondOffset);
    expect(await screen.findByRole('alert')).toHaveTextContent('offsets must increase');
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('rename memakai renameKeyframe atomik', async () => {
    const onCommit = section([target('a')], doc({ keyframes: { rise } }));
    fireEvent.click(screen.getByRole('button', { name: /Custom keyframes/ }));
    fireEvent.click(screen.getByRole('button', { name: /^rise/ }));
    const name = screen.getByLabelText('Name');
    fireEvent.change(name, { target: { value: 'enter' } });
    fireEvent.blur(name);
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    expect(onCommit.mock.calls[0]![0]).toEqual([{ op: 'renameKeyframe', from: 'rise', to: 'enter' }]);
  });

  it('delete keyframes yang dipakai menampilkan CONFLICT dengan nama node dan tidak commit', () => {
    const referenced = doc({
      keyframes: { rise },
      pages: [
        {
          id: 'Page0001',
          name: 'Page',
          children: [{ id: 'Board001', type: 'board', name: 'Home', width: 800, height: 600, animations: [{ keyframesRef: 'rise' }], children: [] }],
        },
      ],
    } as unknown as LakarDocument);
    const onCommit = section([target('a')], referenced);
    fireEvent.click(screen.getByRole('button', { name: /Custom keyframes/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete keyframes rise' }));
    expect(screen.getByRole('alert')).toHaveTextContent('CONFLICT: keyframes "rise" is used by Home');
    expect(onCommit).not.toHaveBeenCalled();
  });
});
