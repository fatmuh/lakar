// Aplikasi berjalan di canvas (spec-app-preview): isi bingkai prototype ber-`url`, izin memuat per origin di perangkat
// ini, dan dialog alamatnya. Bingkai (judul, geser, ukuran, main) milik CodePrototypeLayer. Aplikasinya dimuat lewat
// halaman wadah lakard (`/viewer/app-frame`), satu-satunya halaman yang boleh dibingkai viewer.
import { useCallback, useEffect, useState, useSyncExternalStore, type FormEvent, type ReactNode, type Ref } from 'react';
import { CODE_PROTOTYPE_NAME_MAX } from '@lakar/schema';
import { api, ApiError } from './api';
import { isDesktop, openExternal } from './desktop';
import { isWebHost } from './host';
import { Modal } from './NewFileDialog';

export const APP_FRAME_URL = '/viewer/app-frame';
/** Jeda mencoba lagi alamat yang belum hidup. */
export const RETRY_MS = 3000;
const ALLOWED_KEY = 'lakar.viewer.appOrigins';

export const APP_SIZES = [
  { id: 'desktop', label: 'Desktop', width: 1440, height: 900 },
  { id: 'phone', label: 'Phone', width: 390, height: 844 },
] as const;

/** Alamat dev server: localhost, IP, dan `.local`. Selain itu situs online, jadi https. */
const LOCAL = /^(?:localhost|\d+\.\d+\.\d+\.\d+|\[[0-9a-f:.]+\]|[^/:]+\.local(?:host)?)(?=[:/?#]|$)/i;
/** Alamat ketikan pengguna → URL http(s); `3000` dan `localhost:3000` diterima. Tidak sah → undefined. */
export function normalizeAppUrl(raw: string): string | undefined {
  let s = raw.trim();
  if (/^:?\d{2,5}(?=[/?#]|$)/.test(s)) s = `localhost:${s.replace(/^:/, '')}`;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `${LOCAL.test(s) ? 'http' : 'https'}://${s}`;
  try {
    const u = new URL(s);
    // Dev server mencetak 0.0.0.0 (semua antarmuka); browser tidak bisa membukanya di semua OS.
    if (u.hostname === '0.0.0.0') u.hostname = 'localhost';
    const host = u.hostname;
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || !(host.includes('.') || host.includes(':') || host === 'localhost')) return undefined;
    return u.href;
  } catch {
    return undefined;
  }
}

export const appHost = (url: string): string => new URL(url).host;
/** Nama bawaan bingkai. */
export const appName = (url: string): string => appHost(url).slice(0, CODE_PROTOTYPE_NAME_MAX);

/** Alamat Lakar sendiri: memuatnya memberi halaman itu akses penuh ke aplikasi ini. */
function isOwn(url: string): boolean {
  const u = new URL(url);
  return u.host === location.host || (['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && u.port === location.port);
}

const listeners = new Set<() => void>();
let session: readonly string[] = [];
function allowedOrigins(): string {
  try {
    return localStorage.getItem(ALLOWED_KEY) ?? '[]';
  } catch {
    return JSON.stringify(session);
  }
}
const parseOrigins = (raw: string): string[] => {
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
};
/** Izinkan origin `url` dimuat di perangkat ini. */
export function allowApp(url: string): void {
  session = [...new Set([...parseOrigins(allowedOrigins()), new URL(url).origin])];
  try {
    localStorage.setItem(ALLOWED_KEY, JSON.stringify(session));
  } catch {
    // Storage diblokir: izin berlaku sampai jendela ditutup.
  }
  for (const f of listeners) f();
}
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

export function openInBrowser(url: string): void {
  if (isDesktop()) void openExternal(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
}

export type AppState = { kind: 'ask' | 'checking' | 'ok' | 'down' | 'unsupported' | 'own' | 'error' } | { kind: 'blocked'; header: string };

/** Status alamat: tidak ada request sebelum diizinkan; `down` dan `error` dicoba lagi sendiri. `attempt` berubah = periksa ulang. */
export function useAppState(url: string | undefined, enabled: boolean, attempt: number, supported = true): { state: AppState; retry: () => void } {
  const raw = useSyncExternalStore(subscribe, allowedOrigins);
  const fixed: AppState['kind'] | undefined =
    url === undefined ? 'checking' : !supported || isWebHost() ? 'unsupported' : isOwn(url) ? 'own' : parseOrigins(raw).includes(new URL(url).origin) ? undefined : 'ask';
  const [state, setState] = useState<AppState>({ kind: 'checking' });
  const [tries, setTries] = useState(0);
  useEffect(() => setState({ kind: 'checking' }), [url, attempt]);
  useEffect(() => {
    if (fixed !== undefined || !enabled || url === undefined) return;
    let alive = true;
    api.checkApp(url).then(
      (r) => alive && setState(r.state === 'blocked' ? { kind: 'blocked', header: r.header } : { kind: r.state }),
      (e) => alive && setState({ kind: e instanceof ApiError && e.code === 'NOT_SUPPORTED' ? 'unsupported' : 'error' }),
    );
    return () => {
      alive = false;
    };
  }, [url, enabled, fixed, attempt, tries]);
  const waiting = fixed === undefined && enabled && (state.kind === 'down' || state.kind === 'error');
  useEffect(() => {
    if (!waiting) return;
    // Percobaan berikutnya dijadwalkan sesudah yang sebelumnya dijawab (`state` baru), jadi server lambat tetap terbaca.
    const t = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      clearInterval(t);
      setTries((n) => n + 1);
    }, RETRY_MS);
    return () => clearInterval(t);
  }, [waiting, state]);
  const retry = useCallback(() => setTries((n) => n + 1), []);
  return { state: fixed === undefined ? state : { kind: fixed as Exclude<AppState['kind'], 'blocked'> }, retry };
}

/** Isi bingkai: aplikasinya, atau penjelasan kenapa belum tampil. */
export function AppScreen({ url, name, state, retry, frameKey, frameRef, playing, onLoad, style, size }: {
  url: string;
  name: string;
  state: AppState;
  retry: () => void;
  frameKey: number;
  frameRef: Ref<HTMLIFrameElement>;
  playing: boolean;
  onLoad: () => void;
  style: { width: number; height: number; transform: string };
  /** Ukuran bingkai di layar (px): yang kecil tanpa penjelasan panjang, yang sempit tanpa tombol. */
  size: { w: number; h: number };
}) {
  if (state.kind === 'ok') {
    return (
      <iframe
        key={frameKey}
        ref={frameRef}
        title={name}
        src={APP_FRAME_URL}
        inert={!playing}
        onLoad={(e) => {
          e.currentTarget.contentWindow?.postMessage({ lakarApp: url }, location.origin);
          onLoad();
        }}
        style={style}
      />
    );
  }
  const host = appHost(url);
  const compact = size.w < 260 || size.h < 150;
  const view: { title: string; text?: ReactNode; action?: { label: string; run: () => void } } =
    state.kind === 'ask'
      ? { title: `Load ${host}?`, text: 'This file wants to show an app from this address. Load it only if you know it.', action: { label: 'Load app', run: () => allowApp(url) } }
      : state.kind === 'checking'
        ? { title: `Connecting to ${host}…` }
        : state.kind === 'down'
          ? { title: `Nothing is running at ${host}`, text: 'Start your app and it will show up here.', action: { label: 'Try again', run: retry } }
          : state.kind === 'blocked'
            ? { title: `${host} doesn’t allow being shown here`, text: <>It sends the <code>{state.header}</code> header. Turn it off in development, then reload.</>, action: { label: 'Open in browser', run: () => openInBrowser(url) } }
            : state.kind === 'unsupported'
              ? { title: 'Running apps need the desktop app', text: `Open this file in the Lakar desktop app to use ${host} here.` }
              : state.kind === 'own'
                ? { title: 'This address is Lakar itself', text: 'Use the address of your own app.' }
                : { title: `Couldn’t check ${host}`, text: 'lakard didn’t answer. Lakar tries again by itself.', action: { label: 'Try again', run: retry } };
  return (
    <div className={`app-state${compact ? ' compact' : ''}`} role="status">
      <strong>{view.title}</strong>
      {!compact && view.text && <p>{view.text}</p>}
      {view.action && size.w >= 120 && size.h >= 80 && (
        <button type="button" className="btn small canvas-overlay-ui" onClick={view.action.run}>
          {view.action.label}
        </button>
      )}
    </div>
  );
}

/** Dialog alamat aplikasi: menambah (dengan ukuran layar) atau mengganti alamat (`initial`). */
export function AppPreviewDialog({ initial, onSubmit, onClose }: {
  initial?: string | undefined;
  onSubmit: (app: { url: string; width: number; height: number }) => void;
  onClose: () => void;
}) {
  const [raw, setRaw] = useState(initial ?? '');
  const [size, setSize] = useState<(typeof APP_SIZES)[number]>(APP_SIZES[0]);
  const url = normalizeAppUrl(raw);
  const own = url !== undefined && isOwn(url);
  const title = initial === undefined ? 'Show running app' : 'Change address';
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (url === undefined || own) return;
    onSubmit({ url, width: size.width, height: size.height });
    onClose();
  };
  return (
    <Modal label={title} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="modal-text">
          <h2>{title}</h2>
          <p>See and use your real app next to the design.</p>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="app-url-input">
            App address
          </label>
          <input id="app-url-input" className="input" type="text" inputMode="url" autoComplete="off" spellCheck={false} placeholder="localhost:3000" value={raw} data-autofocus onChange={(e) => setRaw(e.target.value)} />
          {raw.trim() !== '' && (url === undefined || own) ? (
            <p className="field-hint danger">{own ? 'This address is Lakar itself. Use the address of your own app.' : 'Enter an address like localhost:3000.'}</p>
          ) : (
            <p className="field-hint">Only the address is saved in the file. If sign-in doesn’t stick, use 127.0.0.1 instead of localhost.</p>
          )}
        </div>
        {initial === undefined && (
          <fieldset className="field app-sizes">
            <legend className="field-label">Screen</legend>
            <div className="presets">
              {APP_SIZES.map((s) => (
                <label key={s.id} className={`preset${size.id === s.id ? ' active' : ''}`}>
                  <input type="radio" name="app-size" className="sr-only" checked={size.id === s.id} onChange={() => setSize(s)} />
                  <span className="preset-name">{s.label}</span>
                  <span className="preset-size">
                    {s.width} × {s.height}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <div className="modal-buttons">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={url === undefined || own}>
            {initial === undefined ? 'Show app' : 'Save'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
