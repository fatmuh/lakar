// Viewer host: the source of `fetch` and `EventSource` used by api.ts/activity.ts. Default (desktop app and
// `/app/` on lakard) = browser globals talking to the daemon. The `app.lakar.dev` web client (packages/web) installs the
// `web` host BEFORE other viewer modules are used: `/viewer/*` routes are answered by an in-browser backend (room replica over
// WebSocket to the sync server), not the daemon. The viewer does not depend on core/exec — that backend lives in
// packages/web, the viewer only sees this seam.

/** Minimal EventSource used by `connectActivity` (activity.ts). */
export type HostEventSource = {
  onopen: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  addEventListener(type: string, listener: (ev: { data: string }) => void): void;
  close(): void;
};

export type ViewerHost = {
  /** `daemon` = local lakard (desktop/`/app/`); `web` = web client without a daemon (daemon-only features are hidden). */
  kind: 'daemon' | 'web';
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** `/viewer/events` stream constructor; undefined → `globalThis.EventSource`. */
  EventSource?: new (url: string) => HostEventSource;
  /** URL prefix of document images (`<assetBase><sha256>`); undefined → the daemon's `/assets/`. */
  assetBase?: string;
  /** Icon picker preview URL; undefined → the daemon's `/viewer/icons/:lib/:icon`. */
  iconPreviewUrl?: (lib: string, icon: string) => string;
  /**
   * Empty page for the code prototype iframe when the app CSP forbids inline scripts (inherited by `srcdoc`); its content
   * is sent through postMessage `{lakarHtml}`. undefined → `srcdoc`.
   */
  prototypeFrameUrl?: string;
};

const daemonHost: ViewerHost = { kind: 'daemon', fetch: (input, init) => globalThis.fetch(input, init) };
let host: ViewerHost = daemonHost;

/** Active host. */
export const viewerHost = (): ViewerHost => host;

/** true when the viewer runs as the web client (`app.lakar.dev`) without lakard. */
export const isWebHost = (): boolean => host.kind === 'web';

/** Install the host (the web client calls it once before render). `undefined` → back to the daemon (tests). */
export function installViewerHost(next: ViewerHost | undefined): void {
  host = next ?? daemonHost;
}
