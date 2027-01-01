// Prototype kode di canvas (spec-code-prototype): main/beku, Esc dari iframe, klik di luar, lebar Phone, seleksi,
// geser, ganti nama, hapus, izin lihat-saja, dan muatan ulang hanya saat kodenya berubah.
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodePrototype, LakarDocument } from '@lakar/schema';
import { Canvas } from './Canvas';
import { createPrototypePrompt, duplicateSpot, fixPrototypePrompt, prototypePin, updatePrototypePrompt } from './CodePrototypeLayer';
import type { CanvasComments } from './comments';
import { installViewerHost } from './host';
import { renderUi } from './test/dom';
import { BOARD, BOARDS, makeDoc, SLUG } from './test/fixtures';

type Props = ComponentProps<typeof Canvas>;
const PROTO: CodePrototype = { id: 'Proto001', pageId: 'Page0001', name: 'Hero prototype', x: 480, y: 40, width: 800, height: 500, html: '<h1>Hi</h1>' };
const withProto = (rev: number, ...list: CodePrototype[]): LakarDocument => ({ ...makeDoc(rev), codePrototypes: list });
const commit = () => vi.fn<NonNullable<Props['onCommit']>>(async () => 2);
function props(over: Partial<Props> = {}): Props {
  const doc = over.doc ?? withProto(1, PROTO);
  return { slug: SLUG, rev: doc.rev, boards: BOARDS, doc, pageId: 'Page0001', camera: { x: 0, y: 40, z: 1 }, highlight: undefined, onSelect: vi.fn(), editable: true, onCommit: commit(), ...over };
}
const frame = () => {
  const f = document.querySelector<HTMLIFrameElement>('[data-code-prototype="Proto001"] iframe');
  if (!f) throw new Error('iframe belum terpasang');
  return f;
};
const root = () => document.querySelector<HTMLElement>('[data-code-prototype]')!;
const name = () => root().querySelector<HTMLElement>('.code-proto-name')!;
const playing = () => root().classList.contains('playing');
const drag = (el: Element, dx: number, dy: number) => {
  fireEvent.pointerDown(el, { pointerId: 1, button: 0, clientX: 500, clientY: 100, pointerType: 'mouse' });
  fireEvent.pointerMove(el, { pointerId: 1, clientX: 500 + dx, clientY: 100 + dy, pointerType: 'mouse' });
  fireEvent.pointerUp(el, { pointerId: 1, clientX: 500 + dx, clientY: 100 + dy, pointerType: 'mouse' });
};

/** Pesan dari halaman prototype (jendela iframe-nya). */
const say = (data: unknown) => act(() => void window.dispatchEvent(new MessageEvent('message', { data, source: frame().contentWindow })));
const comments = (over: Partial<CanvasComments> = {}): CanvasComments => ({
  threads: [], showResolved: false, onOpen: vi.fn(), onReply: vi.fn(), onResolve: vi.fn(), onDelete: vi.fn(), onRequestFix: vi.fn(), onCancelFix: vi.fn(), onCopyPrompt: vi.fn(), onDraftSubmit: vi.fn(), onDraftCancel: vi.fn(), ...over,
});

// jsdom tanpa layout: canvas diberi ukuran supaya prototype dianggap dekat layar.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900);
});
afterEach(() => {
  vi.restoreAllMocks();
  installViewerHost(undefined);
});

describe('prototype kode di canvas', () => {
  it('iframe terisolasi, beku sampai diklik; Esc dari iframe dan klik di luar membekukannya lagi', async () => {
    renderUi(<Canvas {...props()} />);
    const f = await waitFor(frame);
    expect(f.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
    expect(f.getAttribute('srcdoc')).toContain('Content-Security-Policy');
    expect(f.hasAttribute('inert')).toBe(true);
    const post = vi.spyOn(f.contentWindow!, 'postMessage');

    fireEvent.click(screen.getByRole('button', { name: 'Play Hero prototype' }));
    expect(playing()).toBe(true);
    expect(f.hasAttribute('inert')).toBe(false);
    expect(post).toHaveBeenLastCalledWith({ lakar: 'play' }, '*');
    // Pesan dari jendela lain diabaikan.
    act(() => void window.dispatchEvent(new MessageEvent('message', { data: { lakar: 'stop' }, source: window })));
    expect(playing()).toBe(true);
    act(() => void window.dispatchEvent(new MessageEvent('message', { data: { lakar: 'stop' }, source: f.contentWindow })));
    expect(playing()).toBe(false);
    expect(post).toHaveBeenLastCalledWith({ lakar: 'pause' }, '*');

    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(playing()).toBe(true);
    fireEvent.pointerDown(screen.getByRole('region', { name: 'Canvas' }), { pointerId: 2, button: 0, clientX: 5, clientY: 5 });
    expect(playing()).toBe(false);
    // Esc dengan fokus di bar, dan klik di luar canvas (panel samping).
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    fireEvent.click(screen.getByRole('button', { name: 'Phone width' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Phone width' }), { key: 'Escape' });
    expect(playing()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    fireEvent.pointerDown(document.body, { button: 0 });
    expect(playing()).toBe(false);
    // Tidak dimuat ulang: iframe yang sama.
    expect(frame()).toBe(f);
  });

  it('Phone mengubah lebar tampilan saja; Restart memuat ulang', async () => {
    const onCommit = commit();
    renderUi(<Canvas {...props({ onCommit })} />);
    const f = await waitFor(frame);
    fireEvent.click(screen.getByRole('button', { name: 'Phone width' }));
    expect(f.style.width).toBe('390px');
    expect(frame()).toBe(f);
    fireEvent.click(screen.getByRole('button', { name: 'Full width' }));
    expect(f.style.width).toBe('800px');
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    expect(frame()).not.toBe(f);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('judul memilih dan menggeser; sudut mengubah ukuran; panah dan Delete lewat op', async () => {
    const onCommit = commit();
    renderUi(<Canvas {...props({ onCommit })} />);
    await waitFor(frame);
    drag(name(), 30, 20);
    expect(onCommit).toHaveBeenLastCalledWith([{ op: 'updateCodePrototype', id: PROTO.id, patch: { x: 510, y: 60 } }], 'Move prototype Hero prototype');
    expect(root().classList.contains('selected')).toBe(true);
    drag(root().querySelector('.code-proto-resize')!, -100, 50);
    expect(onCommit).toHaveBeenLastCalledWith([{ op: 'updateCodePrototype', id: PROTO.id, patch: { width: 700, height: 550 } }], 'Resize prototype Hero prototype');
    fireEvent.keyDown(document.body, { key: 'Delete' });
    expect(onCommit).toHaveBeenLastCalledWith([{ op: 'removeCodePrototype', id: PROTO.id }], 'Delete prototype Hero prototype');
  });

  it('klik judul tanpa gerak hanya memilih; Esc dan memilih layer melepasnya', async () => {
    const onCommit = commit();
    const p = props({ onCommit });
    const { rerender } = renderUi(<Canvas {...p} />);
    await waitFor(frame);
    drag(name(), 0, 0);
    expect(root().classList.contains('selected')).toBe(true);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(root().classList.contains('selected')).toBe(false);
    drag(name(), 0, 0);
    rerender(<Canvas {...p} selection={[BOARD]} />);
    expect(root().classList.contains('selected')).toBe(false);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('ganti nama lewat klik ganda', async () => {
    const onCommit = commit();
    renderUi(<Canvas {...props({ onCommit })} />);
    await waitFor(frame);
    fireEvent.doubleClick(name());
    const input = screen.getByRole('textbox', { name: 'Prototype name' });
    fireEvent.change(input, { target: { value: ' Landing ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenLastCalledWith([{ op: 'updateCodePrototype', id: PROTO.id, patch: { name: 'Landing' } }], 'Rename prototype Landing');
  });

  it('lihat-saja: bisa dimainkan, tidak bisa digeser, diganti nama, atau dihapus', async () => {
    const onCommit = commit();
    renderUi(<Canvas {...props({ editable: false, onCommit })} />);
    await waitFor(frame);
    drag(name(), 30, 20);
    fireEvent.keyDown(document.body, { key: 'Delete' });
    fireEvent.doubleClick(name());
    expect(screen.queryByRole('textbox', { name: 'Prototype name' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getAllByRole('menuitem').map((e) => e.textContent)).toEqual(['Copy code']);
    fireEvent.click(screen.getByRole('button', { name: 'Play Hero prototype' }));
    expect(playing()).toBe(true);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('rev baru tanpa perubahan kode tidak memuat ulang; kode baru memuat ulang dengan reveal; muncul baru = reveal', async () => {
    const p = props();
    const { rerender } = renderUi(<Canvas {...p} />);
    const f = await waitFor(frame);
    fireEvent.click(screen.getByRole('button', { name: 'Play Hero prototype' }));
    rerender(<Canvas {...p} rev={2} doc={withProto(2, { ...PROTO, x: 500 })} />);
    expect(frame()).toBe(f);
    expect(document.querySelector('.reveal')).toBeNull();
    rerender(<Canvas {...p} rev={3} doc={withProto(3, { ...PROTO, html: '<h1>New</h1>' })} />);
    await waitFor(() => expect(frame().getAttribute('srcdoc')).toContain('New'));
    expect(document.querySelectorAll('.reveal')).toHaveLength(1);
    expect(playing()).toBe(true);
    rerender(<Canvas {...p} rev={4} doc={withProto(4, { ...PROTO, html: '<h1>New</h1>' }, { ...PROTO, id: 'Proto002', name: 'Second', y: 700 })} />);
    await waitFor(() => expect(document.querySelectorAll('.reveal')).toHaveLength(2));
    // Dihapus selagi jalan: state main ikut dilepas.
    rerender(<Canvas {...p} rev={5} doc={withProto(5)} />);
    // Yang pertama di halaman kosong juga dianggap baru.
    rerender(<Canvas {...p} rev={6} doc={withProto(6, { ...PROTO, id: 'Proto003' })} />);
    await waitFor(() => expect(document.querySelectorAll('.reveal')).toHaveLength(1));
    rerender(<Canvas {...p} rev={7} doc={withProto(7)} />);
    expect(document.querySelector('[data-code-prototype]')).toBeNull();
  });

  it('hanya prototype halaman ini; pratinjau versi tidak menjalankannya', async () => {
    const p = props({ doc: withProto(1, PROTO, { ...PROTO, id: 'Proto002', pageId: 'Page0002' }) });
    const { rerender } = renderUi(<Canvas {...p} />);
    await waitFor(frame);
    expect(document.querySelectorAll('[data-code-prototype]')).toHaveLength(1);
    rerender(<Canvas {...p} preview={{ rev: 1, label: 'v1', canRestore: false, onBack: vi.fn(), onRestore: vi.fn() }} />);
    expect(document.querySelector('[data-code-prototype]')).toBeNull();
  });

  it('aset dokumen menjadi data URI (origin opaque tanpa cookie)', async () => {
    const sha = 'b'.repeat(64);
    const fetch = vi.fn(async () => new Response(new Blob(['x'], { type: 'image/png' })));
    installViewerHost({ kind: 'daemon', fetch: fetch as never });
    renderUi(<Canvas {...props({ doc: withProto(1, { ...PROTO, html: `<img src="/assets/${sha}">` }) })} />);
    await waitFor(() => expect(frame().getAttribute('srcdoc')).toMatch(/<img src="data:[^"]*;base64,/));
    expect(fetch).toHaveBeenCalledWith(`/assets/${sha}`);
  });

  it('host dengan CSP ketat: isi dikirim ke halaman wadah sesudah dimuat, sekali per iframe', async () => {
    installViewerHost({ kind: 'web', fetch: vi.fn() as never, prototypeFrameUrl: '/r/_prototype' });
    renderUi(<Canvas {...props()} />);
    const f = await waitFor(frame);
    expect(f.getAttribute('src')).toBe('/r/_prototype');
    expect(f.hasAttribute('srcdoc')).toBe(false);
    expect(f.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
    const post = vi.spyOn(f.contentWindow!, 'postMessage');
    fireEvent.load(f);
    fireEvent.load(f);
    const sent = post.mock.calls.filter(([m]) => typeof (m as { lakarHtml?: unknown }).lakarHtml === 'string');
    expect(sent).toHaveLength(1);
    expect((sent[0]![0] as { lakarHtml: string }).lakarHtml).toContain('<h1>Hi</h1>');
  });

  it('error: baris dengan aksi, unik, dan kosong lagi sesudah Restart; Ask agent to fix menghentikan dan menutupnya', async () => {
    const onPrototypeError = vi.fn();
    renderUi(<Canvas {...props({ onCommentAt: vi.fn(), onPrototypeError })} />);
    await waitFor(frame);
    say({ lakar: 'error', message: 'a is not defined' });
    say({ lakar: 'error', message: 'a is not defined' });
    say({ lakar: 'error', message: 'b failed' });
    expect(screen.getByRole('status').textContent).toBe('a is not defined+1Ask agent to fix');
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    expect(screen.queryByRole('status')).toBeNull();
    say({ lakar: 'error', message: 'c failed' });
    fireEvent.click(screen.getByRole('button', { name: 'Play Hero prototype' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ask agent to fix' }));
    expect(onPrototypeError).toHaveBeenCalledWith(PROTO, 'c failed', undefined);
    expect(playing()).toBe(false);
    expect(screen.queryByRole('status')).toBeNull();
    // Error baru sesudahnya tampil lagi, tanpa yang lama.
    say({ lakar: 'error', message: 'd failed' });
    expect(screen.getByRole('status').textContent).toContain('d failed');
    expect(screen.getByRole('status').textContent).not.toContain('+');
  });

  it('error tanpa komentar: salin prompt; lihat-saja: hanya Copy error; pesan jendela lain diabaikan', async () => {
    const p = props();
    const { rerender } = renderUi(<Canvas {...p} />);
    await waitFor(frame);
    act(() => void window.dispatchEvent(new MessageEvent('message', { data: { lakar: 'error', message: 'palsu' }, source: window })));
    expect(screen.queryByRole('status')).toBeNull();
    say({ lakar: 'error', message: 'x failed' });
    expect(screen.getByRole('button', { name: 'Copy fix prompt' })).toBeTruthy();
    rerender(<Canvas {...p} editable={false} />);
    expect(screen.queryByRole('button', { name: 'Copy fix prompt' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy error' })).toBeTruthy();
  });

  it('duplikat lewat Ctrl+D dan menu: id baru, di kanan tanpa menimpa, tanpa animasi build', async () => {
    const onCommit = commit();
    const p = props({ onCommit, doc: withProto(1, PROTO, { ...PROTO, id: 'Proto002', x: 1360 }) });
    const { rerender } = renderUi(<Canvas {...p} />);
    await waitFor(frame);
    drag(name(), 0, 0);
    fireEvent.keyDown(document.body, { key: 'd', ctrlKey: true });
    const [ops, label] = onCommit.mock.calls[0]!;
    const copy = (ops[0] as unknown as { prototype: CodePrototype }).prototype;
    expect(ops[0]!.op).toBe('addCodePrototype');
    expect(copy).toEqual({ ...PROTO, id: copy.id, name: 'Hero prototype copy', x: 2240 });
    expect(copy.id).toMatch(/^[A-Za-z0-9]{8}$/);
    expect(label).toBe('Duplicate prototype Hero prototype');
    rerender(<Canvas {...p} rev={2} doc={withProto(2, PROTO, copy)} />);
    await waitFor(() => expect(document.querySelectorAll('[data-code-prototype]')).toHaveLength(2));
    expect(document.querySelector('.reveal')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'More' })[0]!);
    fireEvent.click(screen.getByRole('menuitem', { name: /Duplicate/ }));
    expect(onCommit).toHaveBeenCalledTimes(2);
  });

  it('tool Comment menanyakan elemen ke iframe; tanpa jawaban memakai titik di prototype', async () => {
    const onCommentAt = vi.fn();
    renderUi(<Canvas {...props({ onCommentAt, comments: comments() })} />);
    const f = await waitFor(frame);
    fireEvent.load(f);
    fireEvent.click(screen.getByRole('button', { name: 'Comment (C)' }));
    const post = vi.spyOn(f.contentWindow!, 'postMessage');
    const click = () => {
      const canvas = screen.getByRole('region', { name: 'Canvas' });
      fireEvent.pointerDown(canvas, { pointerId: 3, button: 0, clientX: 880, clientY: 180, pointerType: 'mouse' });
      fireEvent.pointerUp(canvas, { pointerId: 3, button: 0, clientX: 880, clientY: 180, pointerType: 'mouse' });
    };
    click();
    expect(post).toHaveBeenLastCalledWith({ lakar: 'pick', n: 1, x: 400, y: 100 }, '*');
    say({ lakar: 'picked', n: 1, selector: '#cta', label: 'Button “Buy”', at: [0.33333, 0.5] });
    await waitFor(() => expect(onCommentAt).toHaveBeenLastCalledWith({ x: 880, y: 140, prototype: { id: PROTO.id, selector: '#cta', label: 'Button “Buy”', at: [0.333, 0.5] } }));
    click();
    await waitFor(() => expect(onCommentAt).toHaveBeenLastCalledWith({ x: 880, y: 140, prototype: { id: PROTO.id, at: [0.5, 0.2] } }));
  });

  it('pin mengikuti elemen, hilang saat di luar layar atau dimainkan; membuka thread men-scroll ke elemennya', async () => {
    const thread = { id: 'Thread01', pageId: 'Page0001', prototype: { id: PROTO.id, selector: '#cta', at: [0.5, 0.5] as [number, number] }, x: 1, y: 1, status: 'open' as const, messages: [{ author: { kind: 'user' as const, name: 'You' }, text: 'Hi', at: '2026-12-31T00:00:00Z' }] };
    const p = props({ comments: comments({ threads: [thread] }) });
    const { rerender } = renderUi(<Canvas {...p} />);
    const f = await waitFor(frame);
    const post = vi.spyOn(f.contentWindow!, 'postMessage');
    fireEvent.load(f);
    expect(post).toHaveBeenCalledWith({ lakar: 'watch', selectors: ['#cta'] }, '*');
    const pin = () => document.querySelector<HTMLElement>('.comment-pin');
    say({ lakar: 'rects', selectors: ['#cta'], rects: [[100, 200, 40, 20]] });
    expect(pin()!.style.left).toBe('600px');
    expect(pin()!.style.top).toBe('290px');
    fireEvent.click(screen.getByRole('button', { name: 'Play Hero prototype' }));
    expect(pin()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    say({ lakar: 'rects', selectors: ['#cta'], rects: [[100, -400, 40, 20]] });
    expect(pin()).toBeNull();
    rerender(<Canvas {...p} comments={comments({ threads: [thread], openId: 'Thread01' })} />);
    expect(post).toHaveBeenLastCalledWith({ lakar: 'reveal', selector: '#cta' }, '*');
  });

  it('prototypePin dan duplicateSpot', () => {
    const box = { x: 10, y: 20, width: 100, height: 50 };
    expect(prototypePin({ id: PROTO.id, at: [0.5, 1] }, box)).toEqual({ x: 60, y: 70, hidden: false });
    expect(prototypePin({ id: PROTO.id, selector: '#a', at: [0.5, 1] }, box, { '#a': null })).toEqual({ x: 10, y: 20, hidden: false });
    expect(prototypePin({ id: PROTO.id, selector: '#a' }, box, { '#a': [5, 80, 10, 10] })).toEqual({ x: 15, y: 70, hidden: true });
    expect(duplicateSpot(box, [box, { x: 180, y: 0, width: 100, height: 30 }, { x: 400, y: 500, width: 9, height: 9 }])).toEqual({ x: 360, y: 20 });
  });

  it('prompt agen memuat slug, id, dan tool yang dipakai', () => {
    expect(createPrototypePrompt('kopi', { id: BOARD, name: 'Hero' })).toMatch(/slug "kopi"[\s\S]*Board001[\s\S]*write_prototype[\s\S]*screenshot_prototype/);
    expect(fixPrototypePrompt('kopi', PROTO, ['a', 'b'])).toMatch(/Proto001[\s\S]*write_prototype[\s\S]*- a\n- b$/);
    expect(updatePrototypePrompt('kopi', PROTO)).toMatch(/Proto001[\s\S]*read_prototype[\s\S]*Change: $/);
  });
});
