// Panel Layers paritas Figma: dobel-klik nama → rename inline, hover baris → sorotan layer di canvas, drag baris →
// op move (urutan/parent) satu commit, Alt+klik panah → buka/tutup seluruh turunan.
import { fireEvent, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { dom, renderUi } from './test/dom';
import { BOARD, CARD, makeDoc, SLUG } from './test/fixtures';
import { Viewer } from './Viewer';

const SIDE = 'Side0001';

function routes() {
  const d = dom().daemon;
  d.on('GET', `/viewer/docs/${SLUG}`, () => ({
    doc: makeDoc(1, [{ id: SIDE, name: 'Side', x: 200, y: 20, width: 80, height: 80 }]),
  }));
  d.on('POST', '/sessions', () => ({ sessionId: 'sess-1' }));
  d.on('POST', '/docs/open', () => ({ rev: 1 }));
  d.on('POST', `/viewer/docs/${SLUG}/ops`, () => ({
    rev: 2,
    inverse: [],
    created: [],
    refs: {},
  }));
  return d;
}

async function openViewer() {
  const d = routes();
  renderUi(<Viewer slug={SLUG} />);
  await waitFor(() => expect(document.querySelector(`[data-layer="${CARD}"]`)).not.toBeNull());
  return d;
}
const row = (id: string) => document.querySelector<HTMLElement>(`[data-layer="${id}"]`)!;

describe('Viewer — panel Layers seperti Figma', () => {
  it('dobel-klik nama baris → input rename; Enter → op update name', async () => {
    const d = await openViewer();
    fireEvent.doubleClick(row(CARD).querySelector('.layer-label')!);
    const input = await waitFor(() => {
      const el = row(CARD).querySelector<HTMLInputElement>('.layer-rename');
      expect(el).not.toBeNull();
      return el!;
    });
    fireEvent.change(input, { target: { value: 'Hero card' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(d.find('POST', `/viewer/docs/${SLUG}/ops`)).toHaveLength(1));
    expect(d.find('POST', `/viewer/docs/${SLUG}/ops`)[0]!.body).toMatchObject({
      ops: [{ op: 'update', id: CARD, patch: { name: 'Hero card' } }],
    });
  });

  it('drag baris Card ke tengah baris frame Side → masuk ke Side sebagai anak absolute (satu commit)', async () => {
    const d = await openViewer();
    // Tunggu geometri canvas live (sceneRef) siap: node Side ter-mount.
    await waitFor(() =>
      expect(document.querySelector(`[data-live-board="${BOARD}"]`)?.shadowRoot?.querySelector(`[data-lakar-id="${SIDE}"]`) ?? null).not.toBeNull(),
    );
    const dataTransfer = {
      setData: () => undefined,
      getData: () => '',
      effectAllowed: 'move',
      dropEffect: 'move',
    };
    const target = row(SIDE);
    fireEvent.dragStart(row(CARD), { dataTransfer });
    fireEvent.dragOver(target, { dataTransfer });
    await waitFor(() => expect(target).toHaveClass('drop-inside'));
    fireEvent.drop(target, { dataTransfer });
    await waitFor(() => expect(d.find('POST', `/viewer/docs/${SLUG}/ops`)).toHaveLength(1));
    const ops = (d.find('POST', `/viewer/docs/${SLUG}/ops`)[0]!.body as { ops: unknown[] }).ops;
    expect(ops[0]).toEqual({ op: 'move', id: CARD, parentId: SIDE });
    expect(ops[1]).toMatchObject({
      op: 'update',
      id: CARD,
      patch: { position: 'absolute' },
    });
    expect(target).not.toHaveClass('drop-inside');
  });

  it('hover baris menyorot layer di canvas; keluar baris menghapus sorotan', async () => {
    await openViewer();
    await waitFor(() =>
      expect(document.querySelector(`[data-live-board="${BOARD}"]`)?.shadowRoot?.querySelector(`[data-lakar-id="${CARD}"]`) ?? null).not.toBeNull(),
    );
    expect(document.querySelectorAll('.edit-hover')).toHaveLength(0);
    fireEvent.mouseEnter(row(CARD));
    await waitFor(() => expect(document.querySelectorAll('.edit-hover')).toHaveLength(1));
    fireEvent.mouseLeave(row(CARD));
    await waitFor(() => expect(document.querySelectorAll('.edit-hover')).toHaveLength(0));
  });
});
