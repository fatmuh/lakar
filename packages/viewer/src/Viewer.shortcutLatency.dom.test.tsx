// spec-shortcut-latency: jalur shortcut tanpa jeda serial dan tanpa toast sukses.
// - Ctrl+C menulis text/plain (envelope $lakar) segera, tidak menunggu ekspor PNG 2x daemon (terukur ±0,8–1 dtk);
//   PNG menyusul sebagai tulis kedua (teks + PNG), dan dilewati bila sudah ada copy lain sesudahnya.
// - Ctrl+X menghapus segera (tanpa ekspor PNG) dan tanpa toast "Deleted …".
// - Paste layer Lakar sendiri tanpa yang dibuang: senyap (tanpa toast "Undo paste").
// - Ctrl+Z beruntun selama undo sebelumnya masih dikirim diantrekan, bukan dibuang.
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { dom, renderUi } from './test/dom';
import { BOARD, CARD, makeDoc, SLUG, type Extra } from './test/fixtures';
import { Viewer } from './Viewer';

const PNG = new Uint8Array([137, 80, 78, 71]);

/** `ClipboardItem` belum ada di jsdom: mencatat map mime → blob yang diberikan konstruktor. */
class FakeClipboardItem {
  constructor(readonly data: Record<string, Blob>) {}
  get types() {
    return Object.keys(this.data);
  }
}

function clipboard() {
  const write = vi.fn(async (_items: FakeClipboardItem[]) => {});
  const prev = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
  Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { write, writeText: vi.fn(async () => {}) } });
  vi.stubGlobal('ClipboardItem', FakeClipboardItem);
  // jsdom: document.hasFocus() bisa false tanpa jendela aktif; tulis PNG susulan mensyaratkan fokus.
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  onTestFinished(() => {
    focus.mockRestore();
    if (prev) Object.defineProperty(window.navigator, 'clipboard', prev);
    else delete (window.navigator as { clipboard?: unknown }).clipboard;
  });
  return write;
}

/** Promise yang dilepas manual (menahan respons route palsu). */
function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
}

const layer = (id: string) => document.querySelector<HTMLElement>(`[data-layer="${id}"]`);
const live = () => document.querySelector<HTMLElement>(`[data-live-board="${BOARD}"]`)!;
const mounted = (id: string) => waitFor(() => expect(live().shadowRoot?.querySelector(`[data-lakar-id="${id}"]`) ?? null).not.toBeNull());
const ctrl = (key: string, extra: Record<string, unknown> = {}) => fireEvent.keyDown(document.body, { key, code: `Key${key.toUpperCase()}`, ctrlKey: true, ...extra });
const types = (w: ReturnType<typeof clipboard>, i: number) => (w.mock.calls[i]![0] as unknown as FakeClipboardItem[])[0]!.types;

function paste(text: string) {
  const ev = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', { value: { files: [], getData: (t: string) => (t === 'text/plain' ? text : '') } });
  act(() => {
    document.body.dispatchEvent(ev);
  });
}

describe('Viewer — latensi shortcut', () => {
  it('Ctrl+C: text/plain ditulis sebelum ekspor PNG selesai, PNG menyusul sebagai tulis kedua, tanpa toast', async () => {
    const d = dom().daemon;
    d.on('GET', `/viewer/docs/${SLUG}`, () => ({ doc: makeDoc(1) }));
    d.on('GET', `/viewer/docs/${SLUG}/history`, () => ({ entries: [] }));
    const exp = gate();
    d.on('POST', `/viewer/docs/${SLUG}/export`, async () => {
      await exp.p;
      return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } });
    });
    const v = renderUi(<Viewer slug={SLUG} />);
    await waitFor(() => expect(layer(BOARD)).not.toBeNull());
    const write = clipboard();
    await mounted(CARD);
    await v.user.click(layer(CARD)!);

    ctrl('c');
    // Ekspor masih tertahan, tapi teks sudah di clipboard.
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(types(write, 0)).toEqual(['text/plain']);
    const text = await (write.mock.calls[0]![0] as unknown as FakeClipboardItem[])[0]!.data['text/plain']!.text();
    expect(JSON.parse(text)).toMatchObject({ $lakar: 1, nodes: [{ id: CARD }] });
    expect(d.find('POST', `/viewer/docs/${SLUG}/export`)).toHaveLength(1);

    exp.open();
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(types(write, 1)).toEqual(['text/plain', 'image/png']);
    expect(screen.queryByText(/^Copied/)).toBeNull();
  });

  it('Ctrl+C lalu copy lain sebelum PNG tiba: tulis PNG susulan dilewati (tidak menimpa clipboard)', async () => {
    const d = dom().daemon;
    d.on('GET', `/viewer/docs/${SLUG}`, () => ({ doc: makeDoc(1) }));
    d.on('GET', `/viewer/docs/${SLUG}/history`, () => ({ entries: [] }));
    const exp = gate();
    d.on('POST', `/viewer/docs/${SLUG}/export`, async () => {
      await exp.p;
      return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } });
    });
    const v = renderUi(<Viewer slug={SLUG} />);
    await waitFor(() => expect(layer(BOARD)).not.toBeNull());
    const write = clipboard();
    await mounted(CARD);
    await v.user.click(layer(CARD)!);
    ctrl('c');
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    // Copy asli (mis. dari kolom teks) sesudahnya.
    act(() => {
      document.body.dispatchEvent(new Event('copy', { bubbles: true }));
    });
    exp.open();
    await new Promise((r) => setTimeout(r, 50));
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('Ctrl+X: hapus dikirim segera tanpa ekspor PNG dan tanpa toast "Deleted"', async () => {
    const d = dom().daemon;
    let rev = 1;
    d.on('GET', `/viewer/docs/${SLUG}`, () => ({ doc: rev === 1 ? makeDoc(1) : { ...makeDoc(2), pages: [{ ...makeDoc(2).pages[0]!, children: [{ ...(makeDoc(2).pages[0]!.children[0] as object), children: [] }] }] } }));
    d.on('GET', `/viewer/docs/${SLUG}/history`, () => ({ entries: [] }));
    d.on('POST', `/viewer/docs/${SLUG}/ops`, () => {
      rev = 2;
      return { slug: SLUG, rev: 2, created: [], inverse: [{ op: 'insert', parentId: BOARD, index: 0, node: { id: CARD } }], refs: {} };
    });
    const v = renderUi(<Viewer slug={SLUG} />);
    await waitFor(() => expect(layer(BOARD)).not.toBeNull());
    const write = clipboard();
    await mounted(CARD);
    await v.user.click(layer(CARD)!);

    ctrl('x');
    await waitFor(() => expect(d.find('POST', `/viewer/docs/${SLUG}/ops`)).toHaveLength(1));
    expect(d.find('POST', `/viewer/docs/${SLUG}/ops`)[0]!.body).toMatchObject({ ops: [{ op: 'remove', id: CARD }] });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(types(write, 0)).toEqual(['text/plain']);
    await waitFor(() => expect(layer(CARD)).toBeNull());
    expect(d.find('POST', `/viewer/docs/${SLUG}/export`)).toHaveLength(0);
    expect(screen.queryByText(/^Deleted/)).toBeNull();
  });

  it('paste layer Lakar tanpa yang dibuang: senyap; Ctrl+Z beruntun selama undo berjalan diantrekan', async () => {
    const d = dom().daemon;
    const pasted: Extra[] = [];
    let rev = 1;
    d.on('GET', `/viewer/docs/${SLUG}`, () => ({ doc: makeDoc(rev, pasted) }));
    d.on('GET', `/viewer/docs/${SLUG}/history`, () => ({ entries: [] }));
    d.on('POST', `/viewer/docs/${SLUG}/paste`, () => {
      const n: Extra = { id: `Pst0000${pasted.length + 1}`, name: `Copy ${pasted.length + 1}`, x: 200, y: 20 + pasted.length * 10, width: 20, height: 20 };
      pasted.push(n);
      rev++;
      return { slug: SLUG, rev, created: [{ id: n.id, name: n.name, path: [] }], inverse: [{ op: 'remove', id: n.id }], refs: {}, nodeId: n.id, report: { kind: 'lakar', layers: 1, autoLayout: 0, texts: 0, dropped: [] } };
    });
    // Undo ditahan sampai dilepas: Ctrl+Z kedua/ketiga ditekan selama yang pertama masih dikirim.
    const undo = gate();
    d.on('POST', `/viewer/docs/${SLUG}/ops`, async (req) => {
      await undo.p;
      const id = ((req.body as { ops: { id: string }[] }).ops[0]!).id;
      pasted.splice(pasted.findIndex((p) => p.id === id), 1);
      rev++;
      return { slug: SLUG, rev, created: [], inverse: [{ op: 'insert', parentId: BOARD, index: 1, node: { id } }], refs: {} };
    });
    const v = renderUi(<Viewer slug={SLUG} />);
    await waitFor(() => expect(layer(BOARD)).not.toBeNull());
    const env = JSON.stringify({ $lakar: 1, nodes: [{ id: CARD, type: 'frame', name: 'Card' }] });
    for (let i = 1; i <= 3; i++) {
      await v.user.click(layer(BOARD)!);
      paste(env);
      await waitFor(() => expect(layer(`Pst0000${i}`)).not.toBeNull());
    }
    expect(d.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(3);
    expect(screen.queryByText('Undo paste')).toBeNull();

    ctrl('z');
    ctrl('z');
    ctrl('z');
    await waitFor(() => expect(d.find('POST', `/viewer/docs/${SLUG}/ops`)).toHaveLength(1));
    undo.open();
    await waitFor(() => expect(d.find('POST', `/viewer/docs/${SLUG}/ops`)).toHaveLength(3));
    expect(d.find('POST', `/viewer/docs/${SLUG}/ops`).map((r) => (r.body as { ops: { id: string }[] }).ops[0]!.id)).toEqual(['Pst00003', 'Pst00002', 'Pst00001']);
    await waitFor(() => expect(layer('Pst00001')).toBeNull());
  });
});
