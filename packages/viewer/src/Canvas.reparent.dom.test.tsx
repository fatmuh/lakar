// Reparent hasil geser di canvas live (spec-figma-parity-next §D): node yang diseret ke kontainer lain di-commit
// sebagai {op:'move',parentId} + update x/y di ruang parent baru; Space menekan reparent dua arah; board yang dilepas
// di wilayah section mengirim update {section}; Shift+marquee menambah seleksi. jsdom tanpa layout → kotak anak
// board degenerate {0,0,0,0} di titik (0,0), jadi node dipilih dengan menekan tepat di (0,0).
import { fireEvent, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LakarDocument } from '@lakar/schema';
import { Canvas } from './Canvas';
import { renderUi } from './test/dom';
import { BOARD, CARD, makeDoc, SLUG } from './test/fixtures';

type Props = ComponentProps<typeof Canvas>;

const B1 = 'Board001';
const B2 = 'Board002';

/** Dua board berdampingan: Hero 400×300 di x=0, Beta 400×300 di x=440 (celah 40). */
const BOARDS2 = [
  { id: B1, name: 'Hero', x: 0, y: 0, width: 400, height: 300 },
  { id: B2, name: 'Beta', x: 440, y: 0, width: 400, height: 300 },
];
const docTwo = (rev = 1): LakarDocument => {
  const doc = makeDoc(rev);
  (doc.pages[0]!.children as unknown[]).push({ type: 'board', id: B2, name: 'Beta', x: 440, y: 0, width: 400, height: 300, screen: 'landing', children: [] });
  return doc;
};

function baseProps(over: Partial<Props> = {}): Props {
  const doc = over.doc ?? docTwo(1);
  return {
    slug: SLUG,
    rev: doc.rev,
    boards: BOARDS2,
    doc,
    camera: { x: 0, y: 0, z: 1 },
    highlight: undefined,
    onSelect: vi.fn(),
    ...over,
  };
}

const section = () => document.querySelector('section.canvas')!;
/** Host board live (shadow root berisi DOM hasil mountBoard). */
const host = () => document.querySelector<HTMLElement>(`[data-live-board="${BOARD}"]`)!;
/** Tunggu sampai node `id` ada di shadow root board. */
const mounted = (id: string) => waitFor(() => expect(host().shadowRoot?.querySelector(`[data-lakar-id="${id}"]`) ?? null).not.toBeNull());
const label = (id: string) => document.querySelector<HTMLElement>(`[data-board-label="${id}"]`)!;

const down = (x: number, y: number, init: PointerEventInit = {}) => fireEvent.pointerDown(section(), { clientX: x, clientY: y, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', ...init });
const move = (x: number, y: number, init: PointerEventInit = {}) => fireEvent.pointerMove(section(), { clientX: x, clientY: y, buttons: 1, pointerId: 1, pointerType: 'mouse', ...init });
const up = (x: number, y: number, init: PointerEventInit = {}) => fireEvent.pointerUp(section(), { clientX: x, clientY: y, button: 0, pointerId: 1, pointerType: 'mouse', ...init });

describe('Canvas — reparent hasil geser (spec-figma-parity-next §D)', () => {
  it('anak absolute diseret ke board lain: pratinjau drop-target lalu commit move + update x/y ruang board baru', async () => {
    const onCommit = vi.fn(async () => 2);
    renderUi(<Canvas {...baseProps({ editable: true, selection: [CARD], onCommit })} />);
    await mounted(CARD);
    down(0, 0);
    move(300, 100);
    // Masih di board sendiri: hasil sama → tanpa outline target.
    expect(document.querySelector('.edit-drop-target')).toBeNull();
    move(600, 150);
    await waitFor(() => expect(document.querySelector('.edit-drop-target')).not.toBeNull());
    up(600, 150);
    // Kotak drop = {600,150} → x/y di ruang Beta (x−440): {position:'absolute', x:160, y:150}.
    await waitFor(() =>
      expect(onCommit).toHaveBeenCalledWith(
        [
          { op: 'move', id: CARD, parentId: B2 },
          { op: 'update', id: CARD, patch: { position: 'absolute', x: 160, y: 150 } },
        ],
        'Move Card to Beta',
      ),
    );
  });

  it('Space ditahan di tengah drag: reparent ditekan — node bergerak di parent lama (update x/y saja)', async () => {
    const onCommit = vi.fn(async () => 2);
    renderUi(<Canvas {...baseProps({ editable: true, selection: [CARD], onCommit })} />);
    await mounted(CARD);
    down(0, 0);
    move(300, 100);
    fireEvent.keyDown(document.body, { key: ' ', code: 'Space' });
    move(600, 150);
    await waitFor(() => expect(document.querySelector('section.canvas')).toHaveClass('hand'));
    expect(document.querySelector('.edit-drop-target')).toBeNull();
    up(600, 150);
    // Posisi tersimpan 20,20 + Δ(600,150) → x/y baru di parent lama; tanpa op move.
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: CARD, patch: { x: 620, y: 170 } }], 'Move Card'));
  });

  it('board dilepas di wilayah section board lain: update {section} di samping update x/y', async () => {
    const onCommit = vi.fn(async () => 2);
    const boards = [BOARDS2[0]!, { ...BOARDS2[1]!, section: 'Beta group' }];
    renderUi(<Canvas {...baseProps({ boards, editable: true, onCommit })} />);
    await mounted(CARD);
    // Wilayah 'Beta group' = union board Beta + pad 40 (x ≥ 400); label Hero diseret ke titik (470,220) di dalamnya.
    fireEvent.pointerDown(label(B1), { clientX: 50, clientY: 20, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    move(400, 200);
    move(470, 220);
    fireEvent.pointerUp(section(), { clientX: 470, clientY: 220, button: 0, pointerId: 1, pointerType: 'mouse' });
    await waitFor(() =>
      expect(onCommit).toHaveBeenCalledWith(
        [
          { op: 'update', id: B1, patch: { x: 420, y: 200 } },
          { op: 'update', id: B1, patch: { section: 'Beta group' } },
        ],
        'Move Hero',
      ),
    );
  });

  it('Shift+marquee menambah node yang kena ke seleksi (seperti Figma); tanpa Shift mengganti seleksi', async () => {
    const onSelectIds = vi.fn();
    const first = renderUi(<Canvas {...baseProps({ editable: true, selection: [B2], onSelectIds })} />);
    await mounted(CARD);
    // Rect dari kanvas kosong di tepi melintasi Hero saja: B1 ditambahkan ke seleksi [B2].
    down(430, 350, { shiftKey: true });
    move(10, 10, { shiftKey: true });
    up(10, 10, { shiftKey: true });
    await waitFor(() => expect(onSelectIds).toHaveBeenLastCalledWith([B2, B1]));
    first.unmount();

    onSelectIds.mockClear();
    renderUi(<Canvas {...baseProps({ editable: true, selection: [B2], onSelectIds })} />);
    await mounted(CARD);
    down(430, 350);
    move(10, 10);
    up(10, 10);
    await waitFor(() => expect(onSelectIds).toHaveBeenLastCalledWith([B1]));
  });
});

describe('Canvas — modifier geser dan resize seperti Figma', () => {
  const handle = (h: string) => document.querySelector<HTMLElement>(`[data-handle="${h}"]`)!;

  it('Shift saat geser: gerak terkunci ke sumbu dominan', async () => {
    const onCommit = vi.fn(async () => 2);
    renderUi(<Canvas {...baseProps({ editable: true, selection: [CARD], onCommit })} />);
    await mounted(CARD);
    down(0, 0);
    move(300, 100, { shiftKey: true });
    up(300, 100, { shiftKey: true });
    // Posisi tersimpan 20,20 + Δ(300, 0): sumbu y terkunci.
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: CARD, patch: { x: 320, y: 20 } }], 'Move Card'));
  });

  it('Alt saat geser: salinan asli tampil di tempat, lepas → op duplicate di posisi baru (asli tidak dipindah)', async () => {
    const onCommit = vi.fn(async () => 2);
    const onCommitDuplicate = vi.fn(async () => 2);
    renderUi(
      <Canvas
        {...baseProps({
          editable: true,
          selection: [CARD],
          onCommit,
          onCommitDuplicate,
        })}
      />,
    );
    await mounted(CARD);
    down(0, 0);
    move(100, 50, { altKey: true });
    expect(document.querySelector('.edit-dup-ghost')).not.toBeNull();
    up(100, 50, { altKey: true });
    await waitFor(() =>
      expect(onCommitDuplicate).toHaveBeenCalledWith([{ op: 'duplicate', id: CARD, patch: { x: 120, y: 70 }, ref: 'dup0' }], 'Duplicate Card'),
    );
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('Alt ditekan lalu dilepas di tengah geser lewat keyboard: salinan muncul lalu hilang, commit jadi geser biasa', async () => {
    const onCommit = vi.fn(async () => 2);
    const onCommitDuplicate = vi.fn(async () => 2);
    renderUi(
      <Canvas
        {...baseProps({
          editable: true,
          selection: [CARD],
          onCommit,
          onCommitDuplicate,
        })}
      />,
    );
    await mounted(CARD);
    down(0, 0);
    move(100, 50);
    fireEvent.keyDown(window, { key: 'Alt', altKey: true });
    await waitFor(() => expect(document.querySelector('.edit-dup-ghost')).not.toBeNull());
    fireEvent.keyUp(window, { key: 'Alt', altKey: false });
    await waitFor(() => expect(document.querySelector('.edit-dup-ghost')).toBeNull());
    up(100, 50);
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: CARD, patch: { x: 120, y: 70 } }], 'Move Card'));
    expect(onCommitDuplicate).not.toHaveBeenCalled();
  });

  it('Shift saat resize: rasio dijaga (400×300 → 480×360)', async () => {
    const onCommit = vi.fn(async () => 2);
    renderUi(<Canvas {...baseProps({ editable: true, selection: [B1], onCommit })} />);
    await mounted(CARD);
    fireEvent.pointerDown(handle('se'), {
      clientX: 400,
      clientY: 300,
      button: 0,
      buttons: 1,
      pointerId: 1,
      pointerType: 'mouse',
    });
    move(480, 305, { shiftKey: true });
    up(480, 305, { shiftKey: true });
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: B1, patch: { width: 480, height: 360 } }], 'Resize Hero'));
  });

  it('Alt saat resize: dari pusat — kedua sisi bergerak, pusat tetap', async () => {
    const onCommit = vi.fn(async () => 2);
    renderUi(<Canvas {...baseProps({ editable: true, selection: [B1], onCommit })} />);
    await mounted(CARD);
    fireEvent.pointerDown(handle('se'), {
      clientX: 400,
      clientY: 300,
      button: 0,
      buttons: 1,
      pointerId: 1,
      pointerType: 'mouse',
    });
    move(440, 330, { altKey: true });
    up(440, 330, { altKey: true });
    await waitFor(() =>
      expect(onCommit).toHaveBeenCalledWith(
        [
          {
            op: 'update',
            id: B1,
            patch: { x: -40, y: -30, width: 480, height: 360 },
          },
        ],
        'Resize Hero',
      ),
    );
  });
});

describe('Canvas — edit teks inline seperti Figma', () => {
  // jsdom tanpa execCommand/innerText: stub minimal (innerText = textContent) hanya untuk describe ini.
  const hadInner = 'innerText' in HTMLElement.prototype;
  const hadExec = 'execCommand' in Document.prototype;
  beforeAll(() => {
    if (!hadInner)
      Object.defineProperty(HTMLElement.prototype, 'innerText', {
        configurable: true,
        get(this: HTMLElement) {
          return this.textContent ?? '';
        },
      });
    if (!hadExec)
      Object.defineProperty(Document.prototype, 'execCommand', {
        configurable: true,
        value: () => true,
      });
  });
  afterAll(() => {
    if (!hadInner) delete (HTMLElement.prototype as { innerText?: unknown }).innerText;
    if (!hadExec) delete (Document.prototype as { execCommand?: unknown }).execCommand;
  });
  const TEXT = 'Text0001';
  const docText = (): LakarDocument => {
    const doc = docTwo(1);
    (doc.pages[0]!.children[0] as unknown as { children: unknown[] }).children.push({
      type: 'text',
      id: TEXT,
      name: 'Title',
      content: 'Hello',
      size: 16,
      position: 'absolute',
      x: 10,
      y: 10,
    });
    return doc;
  };
  const textEl = () => host().shadowRoot!.querySelector<HTMLElement>(`[data-lakar-id="${TEXT}"]`)!;
  async function startEdit() {
    const onCommit = vi.fn(async () => 2);
    renderUi(
      <Canvas
        {...baseProps({
          editable: true,
          doc: docText(),
          selection: [TEXT],
          onCommit,
        })}
      />,
    );
    await mounted(TEXT);
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(textEl().hasAttribute('data-lakar-editing')).toBe(true));
    return onCommit;
  }

  it('teks baru dari alat Text (`editText`): edit inline langsung aktif begitu ter-mount, lalu permintaan dibersihkan', async () => {
    const onEditTextStarted = vi.fn();
    renderUi(
      <Canvas
        {...baseProps({
          editable: true,
          doc: docText(),
          selection: [TEXT],
          onCommit: vi.fn(async () => 2),
          editText: TEXT,
          onEditTextStarted,
        })}
      />,
    );
    await waitFor(() => expect(textEl()?.hasAttribute('data-lakar-editing')).toBe(true));
    expect(onEditTextStarted).toHaveBeenCalledTimes(1);
  });

  it('Escape keluar dari edit dan MENYIMPAN teks (bukan membatalkan)', async () => {
    const onCommit = await startEdit();
    textEl().textContent = 'Hello world';
    fireEvent.input(textEl());
    const esc = fireEvent.keyDown(textEl(), { key: 'Escape' });
    expect(esc).toBe(false);
    await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(1));
    expect((onCommit.mock.calls[0] as unknown[])[0]).toEqual([{ op: 'update', id: TEXT, patch: { content: 'Hello world' } }]);
    expect(textEl().hasAttribute('data-lakar-editing')).toBe(false);
  });

  it('Enter = baris baru (tetap mengedit, tanpa commit); ⌘+Enter menyimpan', async () => {
    const onCommit = await startEdit();
    const enter = fireEvent.keyDown(textEl(), { key: 'Enter' });
    expect(enter).toBe(false);
    expect(textEl().hasAttribute('data-lakar-editing')).toBe(true);
    expect(onCommit).not.toHaveBeenCalled();
    textEl().textContent = 'Hi';
    fireEvent.input(textEl());
    fireEvent.keyDown(textEl(), { key: 'Enter', metaKey: true });
    await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(1));
    expect(textEl().hasAttribute('data-lakar-editing')).toBe(false);
  });
});