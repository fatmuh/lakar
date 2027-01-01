// Host viewer: sumber `fetch` dan `EventSource` yang dipakai api.ts/activity.ts. Default (aplikasi desktop dan
// `/app/` di lakard) = global browser yang bicara ke daemon. Web client `app.lakar.dev` (packages/web) memasang
// host `web` SEBELUM modul viewer lain dipakai: route `/viewer/*` dijawab backend in-browser (replika room lewat
// WebSocket ke sync server), bukan daemon. Viewer tidak bergantung pada core/exec — backend itu tinggal di
// packages/web, viewer hanya melihat seam ini.

/** EventSource minimal yang dipakai `connectActivity` (activity.ts). */
export type HostEventSource = {
  onopen: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  addEventListener(type: string, listener: (ev: { data: string }) => void): void;
  close(): void;
};

export type ViewerHost = {
  /** `daemon` = lakard lokal (desktop/`/app/`); `web` = web client tanpa daemon (fitur khusus-daemon disembunyikan). */
  kind: 'daemon' | 'web';
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** Konstruktor stream `/viewer/events`; undefined → `globalThis.EventSource`. */
  EventSource?: new (url: string) => HostEventSource;
  /** Prefiks URL gambar dokumen (`<assetBase><sha256>`); undefined → `/assets/` milik daemon. */
  assetBase?: string;
  /** URL pratinjau ikon pemilih ikon; undefined → `/viewer/icons/:lib/:icon` milik daemon. */
  iconPreviewUrl?: (lib: string, icon: string) => string;
  /**
   * Halaman kosong untuk iframe prototype kode bila CSP aplikasi melarang skrip inline (diwarisi `srcdoc`); isinya
   * dikirim lewat postMessage `{lakarHtml}`. undefined → `srcdoc`.
   */
  prototypeFrameUrl?: string;
};

const daemonHost: ViewerHost = { kind: 'daemon', fetch: (input, init) => globalThis.fetch(input, init) };
let host: ViewerHost = daemonHost;

/** Host aktif. */
export const viewerHost = (): ViewerHost => host;

/** true bila viewer berjalan sebagai web client (`app.lakar.dev`) tanpa lakard. */
export const isWebHost = (): boolean => host.kind === 'web';

/** Pasang host (web client memanggilnya sekali sebelum render). `undefined` → kembali ke daemon (tes). */
export function installViewerHost(next: ViewerHost | undefined): void {
  host = next ?? daemonHost;
}
