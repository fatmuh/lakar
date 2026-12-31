// Aplikasi berjalan di canvas (spec-app-preview): izin per origin, status alamat, bingkai, dialog, dan menu.
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodePrototype } from '@lakar/schema';
import { allowApp, AppPreviewDialog, normalizeAppUrl, RETRY_MS } from './AppPreview';
import { api, ApiError, type AppCheck } from './api';
import { Canvas } from './Canvas';
import { fixPromptText } from './comments';
import { installViewerHost, viewerHost } from './host';
import { renderUi } from './test/dom';
import { BOARDS, makeDoc, SLUG } from './test/fixtures';

const URL_ = 'http://localhost:4000/';
const APP: CodePrototype = { id: 'Proto001', pageId: 'Page0001', name: 'localhost:4000', x: 480, y: 40, width: 800, height: 500, url: URL_ };
type Props = ComponentProps<typeof Canvas>;
const canvas = (over: Partial<Props> = {}, app: CodePrototype = APP) => {
  const doc = { ...makeDoc(1), codePrototypes: [app] };
  const props: Props = { slug: SLUG, rev: 1, boards: BOARDS, doc, pageId: 'Page0001', camera: { x: 0, y: 40, z: 1 }, highlight: undefined, onSelect: vi.fn(), editable: true, onCommit: vi.fn(async () => 2), ...over };
  return { ...renderUi(<Canvas {...props} />), props };
};
const root = () => document.querySelector<HTMLElement>('[data-code-prototype]')!;
const frame = () => root().querySelector('iframe');
const spyCheck = () => vi.spyOn(api, 'checkApp');
let check: ReturnType<typeof spyCheck>;
const answer = (r: AppCheck) => check.mockResolvedValue(r);

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900);
  check = spyCheck();
  answer({ state: 'ok' });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  installViewerHost(undefined);
});

it('normalizeAppUrl', () => {
  for (const [raw, want] of [['4000', URL_], [':4000', URL_], ['localhost:4000', URL_], [' http://localhost:4000 ', URL_], ['127.0.0.1:5173/a?b', 'http://127.0.0.1:5173/a?b'], ['shop.localhost:4000', 'http://shop.localhost:4000/'], ['example.com', 'https://example.com/'], ['192.168.1.5:3000', 'http://192.168.1.5:3000/'], ['http://0.0.0.0:3000', 'http://localhost:3000/']]) expect(normalizeAppUrl(raw!), raw).toBe(want);
  for (const raw of ['', 'foo', 'file:///etc/passwd', 'javascript:alert(1)', 'http://u:p@localhost:4000', 'ftp://a.example']) expect(normalizeAppUrl(raw), raw).toBeUndefined();
});

describe('bingkai', () => {
  it('alamat yang belum diizinkan tidak disentuh sampai Load app; izin diingat', async () => {
    const { user, unmount } = canvas();
    expect(await screen.findByText('Load localhost:4000?')).toBeInTheDocument();
    expect(check).not.toHaveBeenCalled();
    expect(frame()).toBeNull();
    expect(screen.queryByText('Click to use')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Load app' }));
    await waitFor(() => expect(frame()).not.toBeNull());
    unmount();
    canvas();
    await waitFor(() => expect(frame()).not.toBeNull());
  });

  it('lewat halaman wadah: alamat dikirim ke origin sendiri; klik memakai, klik di luar berhenti; Reload memeriksa ulang', async () => {
    allowApp(URL_);
    const { user } = canvas();
    await waitFor(() => expect(frame()).not.toBeNull());
    const f = frame()!;
    expect(f.getAttribute('src')).toBe('/viewer/app-frame');
    const post = vi.spyOn(f.contentWindow!, 'postMessage');
    fireEvent.load(f);
    expect(post).toHaveBeenCalledWith({ lakarApp: URL_ }, location.origin);
    await user.click(screen.getByRole('button', { name: 'Use localhost:4000' }));
    expect(root()).toHaveClass('playing');
    fireEvent.pointerDown(document.body);
    expect(root()).not.toHaveClass('playing');
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(check).toHaveBeenCalledTimes(2));
  });

  it('belum jalan: dicoba lagi sendiri sampai hidup', async () => {
    vi.useFakeTimers();
    allowApp(URL_);
    answer({ state: 'down' });
    canvas();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText('Nothing is running at localhost:4000')).toBeInTheDocument();
    answer({ state: 'ok' });
    await act(() => vi.advanceTimersByTimeAsync(RETRY_MS));
    expect(frame()).not.toBeNull();
    const calls = check.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(RETRY_MS * 3));
    expect(check.mock.calls.length).toBe(calls);
  });

  it('server lambat: percobaan baru menunggu jawaban sebelumnya', async () => {
    vi.useFakeTimers();
    allowApp(URL_);
    answer({ state: 'down' });
    canvas();
    await act(() => vi.advanceTimersByTimeAsync(0));
    let reply!: (r: AppCheck) => void;
    check.mockImplementation(() => new Promise((ok) => (reply = ok)));
    await act(() => vi.advanceTimersByTimeAsync(RETRY_MS * 4));
    expect(check).toHaveBeenCalledTimes(2);
    await act(async () => reply({ state: 'ok' }));
    expect(frame()).not.toBeNull();
  });

  it('workspace cloud: langsung pesan desktop, tanpa Load dan tanpa request', async () => {
    canvas({ appsSupported: false });
    expect(await screen.findByText('Running apps need the desktop app')).toBeInTheDocument();
    expect(check).not.toHaveBeenCalled();
  });

  it('menolak dibingkai: header disebut; workspace cloud dan klien web: butuh desktop', async () => {
    allowApp(URL_);
    answer({ state: 'blocked', header: 'X-Frame-Options' });
    const a = canvas();
    expect(await screen.findByText('X-Frame-Options')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open in browser' })).toBeInTheDocument();
    a.unmount();
    check.mockRejectedValue(new ApiError('NOT_SUPPORTED', 'x', '', 501));
    const b = canvas();
    expect(await screen.findByText('Running apps need the desktop app')).toBeInTheDocument();
    b.unmount();
    check.mockClear();
    installViewerHost({ ...viewerHost(), kind: 'web' });
    canvas();
    expect(await screen.findByText('Running apps need the desktop app')).toBeInTheDocument();
    expect(check).not.toHaveBeenCalled();
  });

  it('alamat Lakar sendiri tidak pernah dimuat, walau diizinkan', async () => {
    const own = `${location.origin}/app/`;
    allowApp(own);
    canvas({}, { ...APP, url: own });
    expect(await screen.findByText('This address is Lakar itself')).toBeInTheDocument();
    expect(frame()).toBeNull();
    expect(check).not.toHaveBeenCalled();
  });

  it('Phone di zoom jauh: tombol kembali ke lebar penuh tetap ada', async () => {
    allowApp(URL_);
    const { user } = canvas({ camera: { x: 0, y: 40, z: 0.4 } });
    await user.click(await screen.findByRole('button', { name: 'Phone width' }));
    await user.click(screen.getByRole('button', { name: 'Full width' }));
    expect(root().style.width).toBe('320px');
  });

  it('menu: Change address menyerahkan prototype; tanpa Copy code', async () => {
    const onEditApp = vi.fn();
    const { user } = canvas({ onEditApp });
    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('menuitem', { name: /Copy code/ })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: /Change address/ }));
    expect(onEditApp).toHaveBeenCalledWith(APP);
  });
});

describe('AppPreviewDialog', () => {
  it('mengirim alamat yang dirapikan dan ukuran; alamat salah atau Lakar sendiri menonaktifkan tombol', async () => {
    const onSubmit = vi.fn();
    const onClose = vi.fn();
    const { user } = renderUi(<AppPreviewDialog onSubmit={onSubmit} onClose={onClose} />);
    const input = screen.getByLabelText('App address');
    const ok = screen.getByRole('button', { name: 'Show app' });
    expect(ok).toBeDisabled();
    for (const bad of ['foo', location.origin]) {
      await user.clear(input);
      await user.type(input, bad);
      expect(ok, bad).toBeDisabled();
    }
    await user.clear(input);
    await user.type(input, 'localhost:4000');
    await user.click(screen.getByRole('radio', { name: /Phone/ }));
    await user.click(ok);
    expect(onSubmit).toHaveBeenCalledWith({ url: URL_, width: 390, height: 844 });
    expect(onClose).toHaveBeenCalled();
  });
});

it('prompt fix untuk aplikasi menunjuk ke project, bukan write_prototype', () => {
  const t = { id: 'Thread01', pageId: 'Page0001', prototype: { id: 'Proto001' }, x: 1, y: 2, status: 'open', messages: [{ author: { kind: 'user', name: 'You' }, text: 'rounder', at: '' }] } as Parameters<typeof fixPromptText>[1];
  const text = fixPromptText(SLUG, t, undefined, URL_);
  expect(text).toContain(`App: ${URL_}`);
  expect(text).not.toContain('write_prototype');
});
