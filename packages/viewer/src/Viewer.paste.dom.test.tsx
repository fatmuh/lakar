// Wiring paste Viewer (spec-vektor-3/4): Ctrl+V text/html atau SVG → POST /viewer/docs/:slug/paste dengan parent dari
// seleksi; HTML langsung membuka Paste Report, SVG menampilkan toast; node baru terpilih sesudah dokumen dimuat ulang.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { PasteReport } from './paste';
import { dom, renderUi } from './test/dom';
import { BOARD, CARD, makeDoc, SLUG } from './test/fixtures';
import { Viewer } from './Viewer';

const PASTED = { id: 'Html0001', name: 'Pricing', x: 10, y: 10, width: 80, height: 40 };

function daemon(report: PasteReport, doc1 = makeDoc(1), doc2 = makeDoc(2, [PASTED])) {
  const d = dom().daemon;
  let rev = 1;
  d.on('GET', `/viewer/docs/${SLUG}`, () => ({ doc: rev === 1 ? doc1 : doc2 }));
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
const mountedLive = (id: string) => waitFor(() => expect(document.querySelector<HTMLElement>(`[data-live-board="${BOARD}"]`)?.shadowRoot?.querySelector(`[data-lakar-id="${id}"]`) ?? null).not.toBeNull());
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function pngFile(name = 'screenshot.png') {
  const bytes = Uint8Array.from(atob(PNG_B64), (c) => c.charCodeAt(0));
  return new File([bytes], name, { type: 'image/png' });
}

function sizeCanvas(canvas: HTMLElement) {
  canvas.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, toJSON: () => ({}) }) as DOMRect;
}

function clickCanvas(x: number, y: number) {
  const canvas = document.querySelector<HTMLElement>('section.canvas')!;
  sizeCanvas(canvas);
  fireEvent.pointerDown(canvas, { clientX: x, clientY: y, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
  fireEvent.pointerUp(canvas, { clientX: x, clientY: y, button: 0, pointerId: 1, pointerType: 'mouse' });
  return canvas;
}

function mockLiveRects() {
  const original = Element.prototype.getBoundingClientRect;
  const rect = (left: number, top: number, width: number, height: number) => ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON: () => ({}) }) as DOMRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const id = this.getAttribute('data-lakar-id');
    if (id === BOARD) return rect(0, 0, 400, 300);
    if (id === CARD) return rect(20, 20, 120, 80);
    return original.call(this);
  };
  onTestFinished(() => {
    Element.prototype.getBoundingClientRect = original;
  });
}

async function openViewer(report: PasteReport) {
  const d = daemon(report);
  const view = renderUi(<Viewer slug={SLUG} />);
  await waitFor(() => expect(layer(BOARD)).not.toBeNull());
  return { ...view, daemon: d };
}

const HTML_REPORT: PasteReport = { kind: 'html', layers: 3, autoLayout: 1, texts: 1, images: 0, vectors: 0, dropped: [{ kind: 'element', name: 'script', count: 1 }] };

function emptyDoc(rev = 1) {
  const d = makeDoc(rev) as unknown as { pages: { children: unknown[] }[] };
  d.pages[0]!.children = [];
  return d;
}

function emptyDaemon(report: PasteReport) {
  const d = dom().daemon;
  d.on('GET', `/viewer/docs/${SLUG}`, () => ({ doc: emptyDoc(1) }));
  d.on('GET', `/viewer/docs/${SLUG}/history`, () => ({ entries: [] }));
  d.on('POST', `/viewer/docs/${SLUG}/paste`, () => ({ slug: SLUG, rev: 2, created: [{ id: PASTED.id, name: PASTED.name, path: [] }], inverse: [{ op: 'remove', id: PASTED.id }], refs: {}, nodeId: PASTED.id, report }));
  return d;
}

async function openEmptyViewer(report: PasteReport) {
  const d = emptyDaemon(report);
  const view = renderUi(<Viewer slug={SLUG} />);
  await waitFor(() => expect(document.querySelector('section.canvas')).not.toBeNull());
  return { ...view, daemon: d };
}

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

  it('baris layer hasil paste digulir ke tampilan begitu muncul di dokumen yang dimuat ulang (sidebar kiri fokus)', async () => {
    const scrolled: string[] = [];
    const orig = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      const id = this.getAttribute('data-layer');
      if (id) scrolled.push(id);
    };
    try {
      const v = await openViewer(HTML_REPORT);
      await v.user.click(layer(CARD)!);
      paste({ html: '<section><h1>Pricing</h1></section>', text: 'Pricing' });
      await waitFor(() => expect(layer(PASTED.id)).toHaveAttribute('aria-selected', 'true'));
      await waitFor(() => expect(scrolled).toContain(PASTED.id));
    } finally {
      Element.prototype.scrollIntoView = orig;
    }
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


  it('PNG clipboard bersih: kind image berisi byte base64, layer terpilih, tanpa toast; Ctrl+Z memakai inverse', async () => {
    const v = await openViewer({ kind: 'image', layers: 1, images: 1, dropped: [] });
    await v.user.click(layer(CARD)!);
    const ev = paste({ files: [pngFile()] });
    expect(ev.defaultPrevented).toBe(true);
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    const body = v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body as { content: string; kind: string; parentId: string };
    expect(body).toMatchObject({ kind: 'image', parentId: CARD });
    expect(JSON.parse(body.content)).toEqual({ images: [{ name: 'screenshot.png', type: 'image/png', dataBase64: PNG_B64 }] });
    await waitFor(() => expect(layer(PASTED.id)).toHaveAttribute('aria-selected', 'true'));
    expect(document.querySelector('.paste-toast')).toBeNull();
    expect(screen.queryByText('Undo paste')).toBeNull();
    await v.user.keyboard('{Control>}z{/Control}');
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/ops`)).toHaveLength(1));
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/ops`)[0]!.body).toMatchObject({ ops: [{ op: 'remove', id: PASTED.id }] });
  });

  it('PNG dengan item dropped: Paste Toast tetap tampil', async () => {
    const v = await openViewer({ kind: 'image', layers: 1, images: 1, dropped: [{ kind: 'element', name: 'photo.heic', count: 1, reason: 'unsupported image format' }] });
    paste({ files: [pngFile()] });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    const toast = await screen.findByText('Undo paste');
    expect(toast.closest('.paste-toast')).not.toBeNull();
    expect(screen.getByText('Pasted image')).toBeInTheDocument();
  });

  it('klik canvas di luar frame: paste image terpusat di titik klik pada board, bukan menunggu pusat viewport', async () => {
    const v = await openViewer({ kind: 'image', layers: 1, images: 1, dropped: [] });
    await mountedLive(CARD);
    clickCanvas(200, 120);
    paste({ files: [pngFile()] });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body).toMatchObject({ kind: 'image', parentId: BOARD, x: 200, y: 120, center: true });
  });

  it('klik canvas di dalam frame: paste image memakai koordinat lokal frame itu', async () => {
    mockLiveRects();
    const v = await openViewer({ kind: 'image', layers: 1, images: 1, dropped: [] });
    await mountedLive(CARD);
    clickCanvas(50, 55);
    paste({ files: [pngFile()] });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body).toMatchObject({ kind: 'image', parentId: CARD, x: 30, y: 35, center: true });
  });

  it('multi-PNG dengan satu file terlalu besar: image valid terpasang dan dropped viewer tetap bertoast', async () => {
    const v = await openViewer({ kind: 'image', layers: 1, images: 1, dropped: [] });
    const big = pngFile('too-big.png');
    Object.defineProperty(big, 'size', { value: 20 * 1024 * 1024 + 1 });
    paste({ files: [big, pngFile()] });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    const body = v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body as { content: string };
    expect(JSON.parse(body.content)).toEqual({ images: [{ name: 'screenshot.png', type: 'image/png', dataBase64: PNG_B64 }] });
    const undoPaste = await screen.findByText('Undo paste');
    expect(undoPaste.closest('.paste-toast')).not.toBeNull();
    await v.user.click(screen.getByRole('button', { name: 'Details' }));
    expect(within(screen.getByRole('region', { name: 'Paste report' })).getByText('Not imported (1)')).toBeInTheDocument();
  });

  it('kursor canvas menang atas seleksi untuk paste eksternal (paste here)', async () => {
    const v = await openViewer({ kind: 'image', layers: 1, images: 1, dropped: [] });
    await v.user.click(layer(CARD)!);
    const canvas = document.querySelector<HTMLElement>('section.canvas')!;
    sizeCanvas(canvas);
    fireEvent.pointerMove(canvas, { clientX: 200, clientY: 120, pointerId: 1, pointerType: 'mouse' });
    paste({ files: [pngFile()] });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body).toMatchObject({ kind: 'image', parentId: BOARD, x: 200, y: 120, center: true });
  });

  it('HTML juga memakai titik kursor; clipboard internal Lakar mengabaikannya', async () => {
    const v = await openViewer(HTML_REPORT);
    clickCanvas(200, 120);
    paste({ html: '<p>Hi</p>' });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body).toMatchObject({ kind: 'html', parentId: BOARD, x: 200, y: 120, center: true });
  });

  it('clipboard internal Lakar tetap memakai pasteTarget seleksi meski kursor di canvas', async () => {
    const v = await openViewer({ kind: 'lakar', layers: 1, autoLayout: 0, texts: 0, dropped: [] });
    await v.user.click(layer(CARD)!);
    const canvas = document.querySelector<HTMLElement>('section.canvas')!;
    sizeCanvas(canvas);
    fireEvent.pointerMove(canvas, { clientX: 200, clientY: 120, pointerId: 1, pointerType: 'mouse' });
    const env = JSON.stringify({ $lakar: 1, nodes: [{ id: 'Rct00001', type: 'rect', name: 'R', x: 0, y: 0, width: 10, height: 10 }] });
    paste({ text: env });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    const body = v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ kind: 'lakar', parentId: CARD });
    expect(body.x).toBeUndefined();
    expect(body.y).toBeUndefined();
  });

  it('kursor keluar canvas: paste image kembali ke pasteTarget seleksi tanpa posisi kursor', async () => {
    const v = await openViewer({ kind: 'image', layers: 1, images: 1, dropped: [] });
    await v.user.click(layer(CARD)!);
    await mountedLive(CARD);
    const canvas = document.querySelector<HTMLElement>('section.canvas')!;
    sizeCanvas(canvas);
    fireEvent.pointerMove(canvas, { clientX: 200, clientY: 120, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerLeave(canvas);
    paste({ files: [pngFile()] });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    const body = v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ kind: 'image', parentId: CARD });
    expect(body.x).toBeUndefined();
    expect(body.y).toBeUndefined();
  });

  it('copy-internal Lakar tetap menang atas PNG yang ikut di clipboard', async () => {
    const v = await openViewer({ kind: 'lakar', layers: 1, autoLayout: 0, texts: 0, dropped: [] });
    await v.user.click(layer(CARD)!);
    const env = JSON.stringify({ $lakar: 1, nodes: [{ id: 'Rct00001', type: 'rect', name: 'R', x: 0, y: 0, width: 10, height: 10 }] });
    paste({ text: env, files: [new File(['x'], 'image.png', { type: 'image/png' })] });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body).toMatchObject({ kind: 'lakar', parentId: CARD });
  });


  it('dokumen kosong: paste HTML tanpa seleksi menargetkan halaman di pusat viewport', async () => {
    const v = await openEmptyViewer(HTML_REPORT);
    paste({ html: '<p>Hi</p>' });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body).toEqual({ content: '<p>Hi</p>', parentId: 'Page0001', kind: 'html', x: 0, y: 0, center: true });
  });

  it('dokumen kosong: kursor canvas menjadi titik paste image di halaman', async () => {
    const v = await openEmptyViewer({ kind: 'image', layers: 1, images: 1, dropped: [] });
    clickCanvas(200, 120);
    paste({ files: [pngFile()] });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body).toMatchObject({ kind: 'image', parentId: 'Page0001', x: 200, y: 120, center: true });
  });

  it('tanpa seleksi dengan board di tempat lain: kursor di luar board membuat target halaman, bukan board terdekat', async () => {
    const v = await openViewer({ kind: 'image', layers: 1, images: 1, dropped: [] });
    clickCanvas(600, 500);
    paste({ files: [pngFile()] });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body).toMatchObject({ kind: 'image', parentId: 'Page0001', x: 600, y: 500, center: true });
  });

  it('tanpa kursor dengan board jauh dari pusat viewport: fallback viewport menargetkan halaman', async () => {
    const away = makeDoc(1) as unknown as { pages: { children: { x: number; y: number }[] }[] };
    away.pages[0]!.children[0]!.x = 1000;
    away.pages[0]!.children[0]!.y = 800;
    const report: PasteReport = { kind: 'image', layers: 1, images: 1, dropped: [] };
    const d = daemon(report, away as never, away as never);
    renderUi(<Viewer slug={SLUG} />);
    await waitFor(() => expect(document.querySelector('section.canvas')).not.toBeNull());
    paste({ files: [pngFile()] });
    await waitFor(() => expect(d.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    // jsdom tanpa layout: pusat viewport = (0,0), jauh di luar board pada (1000,800).
    expect(d.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body).toMatchObject({ kind: 'image', parentId: 'Page0001', x: 0, y: 0, center: true });
  });

  it('clipboard internal non-board tanpa seleksi memakai titik kursor halaman pada dokumen kosong', async () => {
    const v = await openEmptyViewer({ kind: 'lakar', layers: 1, autoLayout: 0, texts: 0, dropped: [] });
    clickCanvas(220, 140);
    const env = JSON.stringify({ $lakar: 1, nodes: [{ id: 'Rct00001', type: 'rect', name: 'R', x: 0, y: 0, width: 10, height: 10 }] });
    paste({ text: env });
    await waitFor(() => expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(1));
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)[0]!.body).toMatchObject({ kind: 'lakar', parentId: 'Page0001', x: 220, y: 140, center: true });
  });

  it('teks biasa (bukan SVG/HTML) tidak dicegat', async () => {
    const v = await openViewer(HTML_REPORT);
    await v.user.click(layer(BOARD)!);
    const ev = paste({ text: 'hello' });
    expect(ev.defaultPrevented).toBe(false);
    expect(v.daemon.find('POST', `/viewer/docs/${SLUG}/paste`)).toHaveLength(0);
  });
});
