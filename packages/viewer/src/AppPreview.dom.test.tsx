// A running app on the canvas (spec-app-preview): per-origin permission, address status, frame, dialog, and menu.
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodePrototype } from '@lakar/schema';
import { allowApp, AppPreviewDialog, bridgeTag, ConnectAppDialog, normalizeAppUrl, RETRY_MS } from './AppPreview';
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
  it('an address not yet allowed is not touched until Load app; the permission is remembered', async () => {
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

  it('through the container page: the address is sent to its own origin; click to use, click outside to stop; Reload checks again', async () => {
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

  it('not running yet: retries by itself until it is up', async () => {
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

  it('slow server: a new attempt waits for the previous answer', async () => {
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

  it('cloud workspace: the desktop message right away, without Load and without a request', async () => {
    canvas({ appsSupported: false });
    expect(await screen.findByText('Running apps need the desktop app')).toBeInTheDocument();
    expect(check).not.toHaveBeenCalled();
  });

  it('refuses to be framed: the header is named; cloud workspace and web client: desktop required', async () => {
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

  it('Lakar\'s own address is never loaded, even if allowed', async () => {
    const own = `${location.origin}/app/`;
    allowApp(own);
    canvas({}, { ...APP, url: own });
    expect(await screen.findByText('This address is Lakar itself')).toBeInTheDocument();
    expect(frame()).toBeNull();
    expect(check).not.toHaveBeenCalled();
  });

  it('Phone at far zoom: the button back to full width is still there', async () => {
    allowApp(URL_);
    const { user } = canvas({ camera: { x: 0, y: 40, z: 0.4 } });
    await user.click(await screen.findByRole('button', { name: 'Phone width' }));
    await user.click(screen.getByRole('button', { name: 'Full width' }));
    expect(root().style.width).toBe('320px');
  });

  it('menu: Change address hands over the prototype; no Copy HTML or export', async () => {
    const onEditApp = vi.fn();
    const { user } = canvas({ onEditApp });
    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('menuitem', { name: /Copy HTML|Export/ })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: /Change address/ }));
    expect(onEditApp).toHaveBeenCalledWith(APP);
  });
});

describe('skrip sambungan (spec-app-bridge)', () => {
  const say = (data: object) => act(() => void window.dispatchEvent(new MessageEvent('message', { data, source: frame()!.contentWindow })));
  const open = async (over: Partial<Props> = {}) => {
    allowApp(URL_);
    const r = canvas(over);
    await waitFor(() => expect(frame()).not.toBeNull());
    return { ...r, post: vi.spyOn(frame()!.contentWindow!, 'postMessage') };
  };
  const thread = (prototype: object) => ({ id: 'Thread01', pageId: 'Page0001', prototype, x: 500, y: 60, status: 'open', messages: [{ author: { kind: 'user', name: 'You' }, text: 'rounder', at: '2027-01-01T00:00:00.000Z' }] }) as unknown as NonNullable<Props['comments']>['threads'][number];
  const comments = (over: Partial<NonNullable<Props['comments']>>): NonNullable<Props['comments']> => ({ threads: [], showResolved: false, onOpen: vi.fn(), onReply: vi.fn(), onResolve: vi.fn(), onDelete: vi.fn(), onRequestFix: vi.fn(), onCancelFix: vi.fn(), onCopyPrompt: vi.fn(), onDraftSubmit: vi.fn(), onDraftCancel: vi.fn(), ...over });

  it('without the script: an invitation while selected, can be dismissed for good; its menu stays; connected → toast', async () => {
    const onConnectApp = vi.fn();
    const onToast = vi.fn();
    const { user } = await open({ onConnectApp, onToast });
    fireEvent.pointerDown(root().querySelector('.code-proto-name')!, { button: 0, pointerId: 1 });
    expect(screen.queryByRole('button', { name: 'Connect app' })).toBeNull();
    say({ lakar: 'unlinked' });
    await user.click(screen.getByRole('button', { name: 'Connect app' }));
    expect(onConnectApp).toHaveBeenCalledWith(APP);
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('button', { name: 'Connect app' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('menuitem', { name: /Connect app/ }));
    expect(onConnectApp).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(frame()).not.toBeNull());
    say({ lakar: 'ready' });
    expect(onToast).toHaveBeenCalledWith({ message: 'App connected', kind: 'info' });
    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('menuitem', { name: /Connect app/ })).toBeNull();
  });

  it('errors show with their page; a new load clears them', async () => {
    const onPrototypeError = vi.fn();
    const { user } = await open({ onPrototypeError, onCommentAt: vi.fn(), comments: comments({}) });
    say({ lakar: 'ready' });
    say({ lakar: 'error', message: 'TypeError: x (/src/App.tsx:3)', path: '/settings' });
    await user.click(screen.getByRole('button', { name: 'Ask agent to fix' }));
    expect(onPrototypeError).toHaveBeenCalledWith(APP, 'TypeError: x (/src/App.tsx:3)', '/settings');
    say({ lakar: 'error', message: 'Error: other' });
    expect(screen.getByText('Error: other')).toBeInTheDocument();
    say({ lakar: 'ready' });
    expect(screen.queryByText('Error: other')).toBeNull();
  });

  it('a pin only on its page; opened from the panel → the app moves to the page then to the element', async () => {
    const t = thread({ id: APP.id, selector: '#save', at: [0.5, 0.5], path: '/settings' });
    const { post } = await open({ comments: comments({ threads: [t], openId: t.id }) });
    const pins = () => document.querySelectorAll('.comment-pin').length;
    say({ lakar: 'ready' });
    expect(post).toHaveBeenCalledWith({ lakar: 'watch', selectors: ['#save'] }, '*');
    say({ lakar: 'rects', selectors: ['#save'], rects: [null], path: '/' });
    expect(pins()).toBe(0);
    expect(post).toHaveBeenCalledWith({ lakar: 'reveal', selector: '#save', path: '/settings' }, '*');
    post.mockClear();
    say({ lakar: 'ready' });
    expect(post).toHaveBeenCalledWith({ lakar: 'reveal', selector: '#save' }, '*');
    say({ lakar: 'rects', selectors: ['#save'], rects: [[10, 10, 80, 30]], path: '/settings' });
    expect(pins()).toBe(1);
    post.mockClear();
    say({ lakar: 'ready' });
    expect(post.mock.calls.filter(([m]) => (m as { lakar: string }).lakar === 'reveal')).toEqual([]);
  });

  it('unknown page: the pin at the origin point; moving to a page without the script → pin and error gone, no toast on return', async () => {
    const onToast = vi.fn();
    const t = thread({ id: APP.id, selector: '#save', path: '/' });
    await open({ onToast, comments: comments({ threads: [t] }) });
    const pins = () => document.querySelectorAll('.comment-pin').length;
    expect(pins()).toBe(1);
    say({ lakar: 'ready' });
    say({ lakar: 'rects', selectors: ['#save'], rects: [[10, 10, 80, 30]], path: '/' });
    say({ lakar: 'error', message: 'Error: old', path: '/' });
    expect(pins()).toBe(1);
    say({ lakar: 'unlinked' });
    expect(pins()).toBe(0);
    expect(screen.queryByText('Error: old')).toBeNull();
    say({ lakar: 'ready' });
    expect(onToast).not.toHaveBeenCalled();
  });

  it('an error that comes back: shows after Ask agent to fix, not after being closed; different pages are named per error', async () => {
    const onPrototypeError = vi.fn();
    const { user } = await open({ onPrototypeError, onCommentAt: vi.fn(), comments: comments({}) });
    say({ lakar: 'ready' });
    say({ lakar: 'error', message: 'Error: a', path: '/a' });
    say({ lakar: 'error', message: 'Error: b', path: '/b' });
    await user.click(screen.getByRole('button', { name: 'Ask agent to fix' }));
    expect(onPrototypeError).toHaveBeenCalledWith(APP, 'Error: a on /a\nError: b on /b', undefined);
    say({ lakar: 'error', message: 'Error: a', path: '/a' });
    expect(screen.getByText('Error: a')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Dismiss error' }));
    say({ lakar: 'error', message: 'Error: a', path: '/a' });
    expect(screen.queryByText('Error: a')).toBeNull();
  });

  it('dialog: the script line and the prompt for the agent', async () => {
    const { user } = renderUi(<ConnectAppDialog url={URL_} onClose={vi.fn()} />);
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    expect(screen.getByLabelText(/First script/)).toHaveValue(bridgeTag());
    await user.click(screen.getByRole('button', { name: 'Copy prompt for agent' }));
    expect(write.mock.calls[0]![0]).toContain(bridgeTag());
    expect(write.mock.calls[0]![0]).toContain('development only');
    expect(await screen.findByText(/Prompt copied/)).toBeInTheDocument();
  });
});

describe('AppPreviewDialog', () => {
  it('sends the tidied address and size; a wrong address or Lakar\'s own disables the button', async () => {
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

it('the fix prompt for an app points at the project, not write_prototype', () => {
  const t = { id: 'Thread01', pageId: 'Page0001', prototype: { id: 'Proto001' }, x: 1, y: 2, status: 'open', messages: [{ author: { kind: 'user', name: 'You' }, text: 'rounder', at: '' }] } as Parameters<typeof fixPromptText>[1];
  const text = fixPromptText(SLUG, { ...t, prototype: { id: 'Proto001', path: '/settings' } }, undefined, URL_);
  expect(text).toContain('Page: /settings');
  expect(text).toContain(`App: ${URL_}`);
  expect(text).not.toContain('write_prototype');
});
