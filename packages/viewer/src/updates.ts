// Desktop app updater (spec story 8.10; design Section 11 "Settings — Updates" + Recents banner): state
// machine + theme.ts-style store. The viewer calls app commands (`app_version`, `check_update`,
// `download_update`, `install_update`, `relaunch_app`) through `__TAURI__.core.invoke` — not the updater JS
// plugin, because the viewer is a remote origin and gets no JS plugin injection. In a browser (without
// `__TAURI__`) the whole Updates UI is hidden (`isDesktop` = false).
// Downloaded bytes are kept by the app (PendingUpdate in Rust): "Restart now" installs without downloading again.
// `UPDATED_KEY` is saved BEFORE install: on Windows install quits the app midway, so
// the "just updated" marker cannot be written afterwards (removed again if the install fails).
// No relative imports (theme.ts/files.ts pattern): this file is tested directly in Node through tsconfig.test.json
// (moduleResolution nodenext), while the viewer bundle uses moduleResolution bundler.
import { useSyncExternalStore } from 'react';

export type UpdatePolicy = 'auto' | 'ask';
export type UpdateStatus = 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready' | 'installing' | 'failed';

/** Update metadata from the `check_update`/`download_update` commands (camelCase of the Rust UpdateMetadata). */
export interface UpdateInfo {
  version: string;
  currentVersion: string;
  notes?: string;
  pubDate?: string;
  /** Channel that found this update (additive in Rust; absent in old app versions). */
  channel?: string;
}

export type UpdateChannel = 'stable' | 'nightly';

export interface UpdateState {
  status: UpdateStatus;
  /** Update pending in the app; null in a browser/not checked/up to date. */
  update: UpdateInfo | null;
  /** Details of the last failure (shown in the Settings card). */
  error: string | undefined;
  downloaded: number;
  total: number | undefined;
  /** Phase while status is `installing`: `download` while bytes flow (manual path), `install` afterwards / bytes path. */
  installPhase: 'download' | 'install' | undefined;
  /** Running app version (`app_version`); undefined in a browser/on failure. */
  appVersion: string | undefined;
  /** The app was just updated ("Updated to Lakar x.y" banner until dismissed). */
  justUpdated: { version: string; notes?: string } | undefined;
  /** Effective update channel (`update_channel`); undefined = not loaded/command failed → section hidden. */
  channel: UpdateChannel | undefined;
  /** The channel comes from a saved choice (not derived from the running version). */
  channelSaved: boolean;
  /** `set_update_channel` failed — the choice is reverted to the old channel. */
  channelError: 'save' | undefined;
  /** Kapan check terakhir selesai (ms epoch; kartu status Changelog "Checked 2 minutes ago"). */
  checkedAt: number | undefined;
}

export const UPDATE_POLICY_KEY = 'lakar.viewer.updatePolicy';
export const UPDATED_KEY = 'lakar.viewer.updatedTo';

/** Stored value → policy; anything but `auto`/`ask` → `auto` (download in background, install still needs approval). */
export function parseUpdatePolicy(v: unknown): UpdatePolicy {
  return v === 'auto' || v === 'ask' ? v : 'auto';
}

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/** Tauri IPC `invoke` (global `window.__TAURI__.core`, `withGlobalTauri`); copy of `desktopInvoke` in theme.ts. */
function desktopInvoke(g: unknown): Invoke | undefined {
  const invoke = (g as { __TAURI__?: { core?: { invoke?: unknown } } } | undefined)?.__TAURI__?.core?.invoke;
  return typeof invoke === 'function' ? (invoke as Invoke) : undefined;
}
type DownloadEvent =
  | { event: 'started'; data?: { contentLength?: number } }
  | { event: 'progress'; data?: { chunkLength?: number } }
  | { event: 'finished'; data?: unknown };
type Channel = { onmessage: (e: DownloadEvent) => void };
type ChannelCtor = new () => Channel;

function win(): unknown {
  return typeof window !== 'undefined' ? window : undefined;
}

function invoke(): Invoke | undefined {
  return desktopInvoke(win());
}

function newChannel(onmessage: (e: DownloadEvent) => void): Channel | undefined {
  const ctor = (win() as { __TAURI__?: { core?: { Channel?: unknown } } } | undefined)?.__TAURI__?.core?.Channel;
  if (typeof ctor !== 'function') return undefined;
  const channel = new (ctor as ChannelCtor)();
  channel.onmessage = onmessage;
  return channel;
}

/** True when the viewer runs in the Tauri desktop app (the Updates UI only means something there). */
export function isDesktop(g: unknown = win()): boolean {
  return desktopInvoke(g) !== undefined;
}

let state: UpdateState = { status: 'idle', update: null, error: undefined, downloaded: 0, total: undefined, installPhase: undefined, appVersion: undefined, justUpdated: undefined, channel: undefined, channelSaved: false, channelError: undefined, checkedAt: undefined };
const listeners = new Set<() => void>();

function set(partial: Partial<UpdateState>) {
  state = { ...state, ...partial };
  for (const l of listeners) l();
}

export function subscribeUpdates(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export const getUpdateState = (): UpdateState => state;

/** State updater reaktif (Settings → Updates, banner Recents). */
export function useUpdateState(): UpdateState {
  return useSyncExternalStore(subscribeUpdates, getUpdateState, getUpdateState);
}

export function getUpdatePolicy(): UpdatePolicy {
  try {
    return parseUpdatePolicy(localStorage.getItem(UPDATE_POLICY_KEY));
  } catch {
    return 'auto';
  }
}

export function setUpdatePolicy(p: UpdatePolicy): void {
  try {
    localStorage.setItem(UPDATE_POLICY_KEY, p);
  } catch {
    // storage unavailable
  }
}

function readUpdated(): { version: string; notes?: string } | undefined {
  try {
    const raw = localStorage.getItem(UPDATED_KEY);
    if (!raw) return undefined;
    const v = JSON.parse(raw) as { version?: unknown; notes?: unknown };
    return typeof v.version === 'string' && v.version ? { version: v.version, ...(typeof v.notes === 'string' ? { notes: v.notes } : {}) } : undefined;
  } catch {
    return undefined;
  }
}

/** Save the "just updated to this version" marker (read on init after restart). */
function rememberUpdated(u: UpdateInfo) {
  try {
    localStorage.setItem(UPDATED_KEY, JSON.stringify({ version: u.version, ...(u.notes ? { notes: u.notes } : {}) }));
  } catch {
    // storage unavailable
  }
}

function clearUpdated() {
  try {
    localStorage.removeItem(UPDATED_KEY);
  } catch {
    // storage unavailable
  }
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const busy = () => state.status === 'checking' || state.status === 'downloading' || state.status === 'installing';

/** Version pattern `<x.y.z>-nightly.<UTC YYYYMMDDHHmm>` → `{x.y.z} Nightly ({YYYY-MM-DD})`; otherwise raw. */
export function displayVersion(v: string): string {
  const m = /^(\d+\.\d+\.\d+)-nightly\.(\d{4})(\d{2})(\d{2})\d{4}$/.exec(v);
  return m ? `${m[1]} Nightly (${m[2]}-${m[3]}-${m[4]})` : v;
}

/** Whether `v` is a nightly build version (`-nightly` or `-nightly.<ts>`). */
export function isNightlyVersion(v: string | undefined): boolean {
  return v !== undefined && /-nightly(\.|$)/.test(v);
}

/** Map a check error → UI text: `RELEASE_NOT_FOUND` differs per channel, `CHANNEL_CHANGED` is not
 * shown (channel changed mid-check — stale result, a new check is already running). */ */
export function updateErrorText(error: string | undefined, channel: UpdateChannel | undefined): string | undefined {
  if (error === undefined) return undefined;
  if (error.startsWith('CHANNEL_CHANGED')) return undefined;
  if (error.startsWith('RELEASE_NOT_FOUND')) {
    return channel === 'nightly' ? 'No nightly build is available right now. Try again later, or switch to Stable.' : 'Couldn’t find the latest release. Try again later.';
  }
  return error;
}

/** `check_update`: null → "up-to-date", metadata → "available" (the update is kept pending in the app).
 * `CHANNEL_CHANGED` (channel changed mid-check) is ignored — a new check is already running. */ */
export async function checkForUpdate(): Promise<void> {
  const call = invoke();
  if (!call || busy()) return;
  set({ status: 'checking', error: undefined });
  try {
    const meta = (await call('check_update')) as UpdateInfo | null;
    if (meta) set({ status: 'available', update: meta, downloaded: 0, total: undefined, checkedAt: Date.now() });
    else set({ status: 'up-to-date', update: null, checkedAt: Date.now() });
  } catch (e) {
    if (errText(e).startsWith('CHANNEL_CHANGED')) return;
    set({ status: 'failed', error: errText(e) });
  }
}

/** `set_update_channel` + re-check: saves the choice on the app side (`update-channel` file), drops
 * the pending update (bytes go too), then checks the new channel at once — without a restart.
 * Blocked while checking/downloading/installing; `ready` is allowed (the discard line explains it).
 * Policy `auto` downloads a found update right away, same as the startup check. */ */
export async function changeUpdateChannel(c: UpdateChannel): Promise<void> {
  const call = invoke();
  if (!call || c === state.channel || busy()) return;
  set({ channelError: undefined });
  try {
    await call('set_update_channel', { channel: c });
  } catch {
    // The old choice is kept (UI goes back to the previous channel).
    set({ channelError: 'save' });
    return;
  }
  set({ channel: c, channelSaved: true, status: 'idle', update: null, error: undefined, downloaded: 0, total: undefined, installPhase: undefined });
  await checkForUpdate();
  if (state.status === 'available' && getUpdatePolicy() === 'auto') void downloadUpdate();
}

/** `download_update`: background download (policy `auto`); success → "ready" ("Restart now" banner on Recents). */
export async function downloadUpdate(): Promise<void> {
  const call = invoke();
  if (!call || state.status !== 'available') return;
  set({ status: 'downloading', error: undefined, downloaded: 0, total: undefined });
  try {
    // The channel is created inside try: a throwing constructor (no core.Channel) → status `failed`.
    const channel = newChannel(onDownloadEvent);
    await call('download_update', { onProgress: channel });
    set({ status: 'ready' });
  } catch (e) {
    set({ status: 'failed', error: errText(e) });
  }
}

/** `install_update` + `relaunch_app`: from "ready" installs the already downloaded bytes; from "available" downloads +
 * installs in one step (progress through a Channel). On Windows install quits by itself; relaunch is called
 * for macOS/Linux. The UPDATED_KEY marker is written before install (see the file comment). */ */
export async function installAndRelaunch(): Promise<void> {
  const call = invoke();
  const update = state.update;
  if (!call || !update || (state.status !== 'available' && state.status !== 'ready')) return;
  // downloaded/total are reset: the bytes path (ready) sends no channel events, and the manual path starts from zero
  // — without a reset the card shows stale progress of the previous download. `installPhase` distinguishes the two paths
  // for the card label (download → install).
  set({ status: 'installing', error: undefined, downloaded: 0, total: undefined, installPhase: state.status === 'available' ? 'download' : 'install' });
  rememberUpdated(update);
  try {
    const channel = newChannel(onDownloadEvent);
    await call('install_update', { onProgress: channel });
    await call('relaunch_app');
  } catch (e) {
    clearUpdated();
    set({ status: 'failed', error: errText(e) });
  }
}

/** Close the "Updated to Lakar x.y" banner for good (marker removed, does not come back). */
export function dismissUpdated(): void {
  clearUpdated();
  set({ justUpdated: undefined });
}

function onDownloadEvent(e: DownloadEvent) {
  if (e.event === 'started') set({ total: e.data?.contentLength, downloaded: 0 });
  else if (e.event === 'progress') set({ downloaded: state.downloaded + (e.data?.chunkLength ?? 0) });
  else if (e.event === 'finished') set({ downloaded: state.total ?? state.downloaded, installPhase: 'install' });
}

let inited = false;

/**
 * Once on App mount (idempotent): read the app version + "just updated" marker, then check for updates.
 * Policy `auto` downloads the update in the background (banner appears when ready; install still through a button).
 * Does nothing in a browser.
 */
export function initUpdates(): void {
  if (inited) return;
  inited = true;
  const call = invoke();
  if (!call) return;
  void (async () => {
    try {
      const appVersion = (await call('app_version')) as string;
      const saved = readUpdated();
      // Banner only when the saved version == the running one; a different version (failed/rollback) → marker dropped.
      const justUpdated = saved && saved.version === appVersion ? saved : undefined;
      if (saved && !justUpdated) clearUpdated();
      set({ appVersion, justUpdated });
    } catch {
      // version unknown: still try the update check
    }
    try {
      const info = (await call('update_channel')) as { channel?: unknown; saved?: unknown };
      set({
        channel: info.channel === 'nightly' ? 'nightly' : 'stable',
        channelSaved: info.saved === true,
      });
    } catch {
      // command missing (old app) / failed: channel undefined → section hidden
    }
    await checkForUpdate();
    if (state.status === 'available' && getUpdatePolicy() === 'auto') void downloadUpdate();
  })();
}
