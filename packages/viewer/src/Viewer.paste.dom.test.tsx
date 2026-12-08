// Wiring paste Viewer (spec-vektor-3/4): Ctrl+V text/html atau SVG → POST /viewer/docs/:slug/paste dengan parent dari
// seleksi; HTML langsung membuka Paste Report, SVG menampilkan toast; node baru terpilih sesudah dokumen dimuat ulang.
import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PasteReport } from './paste';
import { dom, renderUi } from './test/dom';
import { BOARD, CARD, makeDoc, SLUG } from './test/fixtures';
import { Viewer } from './Viewer';

const PASTED = { id: 'Html0001', name: 'Pricing', x: 10, y: 10, width: 80, height: 40 };

function daemon(report: PasteReport) {
  const d = dom().daemon;
  let rev = 1;
  d.on('GET', `/viewer/docs/${SLUG}`, () => ({ doc: rev === 1 ? makeDoc(1) : makeDoc(2, [PASTED]) }));
  d.on('GET', `/viewer/docs/${SLUG}/history`, () => ({ entries: [] }));
  d.on('POST', `/viewer/docs/${SLUG}/paste`, () => {
    rev = 2;
    return { slug: SLUG, rev: 2, created: [{ id: PASTED.id, name: PASTED.name, path: [] }], inverse: [{ op: 'remove', id: PASTED.id }], refs: {}, nodeId: PASTED.id, report };
  });
  d.on('POST', `/viewer/docs/${SLUG}/ops`, () => ({ slug: SLUG, rev: 3, created: [], inverse: [], refs: {} }));
  return d;
}

/** Event `paste` jendela dengan isi clipboard (jsdom tidak punya ClipboardEvent/DataTransfer). */
function paste(data: { html?: string; text?: string; files?: File[] }) {
  const ev = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', {
    value: { files: data.files ?? [], getData: (t: string) => (t === 'text/html' ? (data.html ?? '') : t === 'text/plain' ? (data.text ?? '') : '') },
  });
  act(() => {
    document.body.dispatchEvent(ev);
  });
  return ev;
}

const layer = (id: string) => document.querySelector<HTMLElement>(`[data-layer="${id}"]`);

async function openViewer(report: PasteReport) {
  const d = daemon(report);
  const view = renderUi(<Viewer slug={SLUG} />);
  await waitFor(() => expect(layer(BOARD)).not.toBeNull());
  return { ...view, daemon: d };
}

const HTML_REPORT: PasteReport = { kind: 'html', layers: 3, autoLayout: 1, texts: 1, images: 0, vectors: 0, dropped: [{ kind: 'element', name: 'script', count: 1 }] };

describe('Viewer — paste', () => {
  it('HTML ke frame terpilih: body kind html + parent frame, Paste Report terbuka, node baru terpilih', async () => {
    const v = await openViewer(HTML_REPORT);
    // Pilih Card lewat Layers (buka board bila tertutup).
    expect(layer(CARD)).not.toBeNull();
    await v.user.click(layer(CARD)!);
    expect(layer(CARD)).toHaveAttribute('aria-selected', 'true');

    const ev = paste({ html: '<section><h1>Pricing</h1><script>x()</script></section>', text: 'Pricing' });
    expect(ev.defaultPrevented).toBe(true);
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body).toEqual({ content: '<section><h1>Pricing</h1><script>x()</script></section>', parentId: CARD, kind: 'html' });

    const report = await screen.findByRole('region', { name: 'Paste report' });
    expect(within(report).getByText('Not imported (1)')).toBeInTheDocument();
    await waitFor(() => expect(layer(PASTED.id)).toHaveAttribute('aria-selected', 'true'));
    // Pasted Tag (desain rkIyP) di bawah node baru selama terpilih.
    expect(await screen.findByText('Pasted · Pricing')).toBeInTheDocument();
  });

  it('SVG: toast dengan Undo paste dan Details (tanpa kind di body)', async () => {
    const v = await openViewer({ kind: 'svg', paths: 2, kept: [], dropped: [] });
    expect(layer(CARD)).not.toBeNull();
    await v.user.click(layer(CARD)!);
    paste({ text: '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h10v10z"/></svg>' });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body).toEqual({ content: '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h10v10z"/></svg>', parentId: CARD });
    const toast = await screen.findByText('Undo paste');
    expect(toast.closest('.paste-toast')).not.toBeNull();
    await v.user.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByRole('region', { name: 'Paste report' })).toBeInTheDocument();
  });

  it('tanpa seleksi: paste mendarat di board di bawah pusat viewport dengan center', async () => {
    const v = await openViewer(HTML_REPORT);
    paste({ html: '<p>Hi</p>' });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    // jsdom tanpa layout → titik pusat viewport = (0,0) halaman, di dalam board (0,0,400,300).
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body).toEqual({ content: '<p>Hi</p>', parentId: BOARD, kind: 'html', x: 0, y: 0, center: true });
  });

  it('envelope clipboard internal Lakar: isi slot + id dikirim utuh sebagai kind lakar (daemon yang memberi ID baru)', async () => {
    const v = await openViewer({ kind: 'lakar', layers: 3, autoLayout: 1, texts: 1, dropped: [] });
    await v.user.click(layer(CARD)!);
    // spec-paste-id-uniqueness: instance ber-slot disalin dengan ID sumber; viewer tidak menyentuhnya.
    const env = JSON.stringify({ $lakar: 1, nodes: [{ id: 'Inst0001', type: 'instance', name: 'Kartu A', componentId: 'Mast0001', slots: { body: [{ id: 'Slot0001', type: 'frame', name: 'Wrap', layout: 'column', children: [{ id: 'Slot0002', type: 'text', name: 'Teks', content: 'Isi' }] }] } }] });
    const ev = paste({ text: env });
    expect(ev.defaultPrevented).toBe(true);
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    const body = v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body as { content: string; kind: string; parentId: string };
    expect(body).toMatchObject({ kind: 'lakar', parentId: CARD });
    expect(JSON.parse(body.content)).toEqual(JSON.parse(env));
  });

  it('envelope berisi board tanpa seleksi: tujuan board teratas + titik drop (daemon menaruhnya sebagai sibling halaman)', async () => {
    const v = await openViewer({ kind: 'lakar', layers: 1, autoLayout: 0, texts: 0, vectors: 0, dropped: [] });
    // spec-board-drop-sibling: board tidak pernah dikirim ke frame terdalam; x/y = titik drop relatif board + center.
    const env = JSON.stringify({ $lakar: 1, nodes: [{ id: 'Brd00009', type: 'board', name: 'Kartu', x: 900, y: 0, width: 200, height: 100, children: [] }] });
    paste({ text: env });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    const body = v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body;
    expect(body).toMatchObject({ kind: 'lakar', parentId: BOARD, x: 0, y: 0, center: true });
  });


  it('PNG clipboard: kind image berisi byte base64, layer terpilih, dan Undo paste memakai inverse', async () => {
    const v = await openViewer({ kind: 'image', layers: 1, images: 1, dropped: [] });
    await v.user.click(layer(CARD)!);
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const ev = paste({ files: [new File([bytes], 'screenshot.png', { type: 'image/png' })] });
    expect(ev.defaultPrevented).toBe(true);
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    const body = v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body as { content: string; kind: string; parentId: string };
    expect(body).toMatchObject({ kind: 'image', parentId: CARD });
    expect(JSON.parse(body.content)).toEqual({ images: [{ name: 'screenshot.png', type: 'image/png', dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' }] });
    const undoPaste = await screen.findByRole('button', { name: 'Undo paste' });
    await v.user.click(undoPaste);
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/ops`)).toHaveLength(1));
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/ops`)[0]!.body).toMatchObject({ ops: [{ op: 'remove', id: PASTED.id }] });
  });

  it('copy-internal Lakar tetap menang atas PNG yang ikut di clipboard', async () => {
    const v = await openViewer({ kind: 'lakar', layers: 1, autoLayout: 0, texts: 0, dropped: [] });
    await v.user.click(layer(CARD)!);
    const env = JSON.stringify({ $lakar: 1, nodes: [{ id: 'Rct00001', type: 'rect', name: 'R', x: 0, y: 0, width: 10, height: 10 }] });
    paste({ text: env, files: [new File(['x'], 'image.png', { type: 'image/png' })] });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body).toMatchObject({ kind: 'lakar', parentId: CARD });
  });


  it('teks biasa (bukan SVG/HTML) tidak dicegat', async () => {
    const v = await openViewer(HTML_REPORT);
    await v.user.click(layer(BOARD)!);
    const ev = paste({ text: 'hello' });
    expect(ev.defaultPrevented).toBe(false);
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(0);
  });
});
