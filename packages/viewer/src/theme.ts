// Viewer theme (Settings → General → Appearance): `system | light | dark` choice in localStorage, applied as the
// `data-theme="light|dark"` attribute on <html> (dark tokens in tokens.css). `system` follows prefers-color-scheme
// and changes with the OS; a choice from another tab follows through the `storage` event. No relative imports: tested in Node.
import { useSyncExternalStore } from 'react';

export type ThemePref = 'system' | 'light' | 'dark';
export type Theme = 'light' | 'dark';

export const THEME_KEY = 'lakar.viewer.theme';
export const THEME_PREFS: readonly ThemePref[] = ['light', 'dark', 'system'];
const DARK_QUERY = '(prefers-color-scheme: dark)';

/** Stored value → choice; anything but `light`/`dark`/`system` (broken, empty) → `system`. */
export function parseTheme(v: unknown): ThemePref {
  return v === 'light' || v === 'dark' || v === 'system' ? v : 'system';
}

/** Choice + OS preference → theme used. */
export function resolveTheme(pref: ThemePref, systemDark: boolean): Theme {
  return pref === 'system' ? (systemDark ? 'dark' : 'light') : pref;
}

function readPref(): ThemePref {
  try {
    return parseTheme(localStorage.getItem(THEME_KEY));
  } catch {
    return 'system';
  }
}

function darkQuery(): MediaQueryList | undefined {
  try {
    return typeof matchMedia === 'function' ? matchMedia(DARK_QUERY) : undefined;
  } catch {
    return undefined;
  }
}

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/** Tauri IPC `invoke` (global `window.__TAURI__.core`, `withGlobalTauri`) when the viewer runs in the desktop app. */
export function desktopInvoke(g: unknown): Invoke | undefined {
  const invoke = (g as { __TAURI__?: { core?: { invoke?: unknown } } } | undefined)?.__TAURI__?.core?.invoke;
  return typeof invoke === 'function' ? (invoke as Invoke) : undefined;
}

/** Send the choice to the desktop app (`set_ui_theme` command): the next start screen uses the same theme,
 * since the start screen has a different origin and cannot read the viewer's localStorage. Failure → ignored. */
function syncDesktop(next: ThemePref) {
  const invoke = desktopInvoke(typeof window !== 'undefined' ? window : undefined);
  if (!invoke) return;
  try {
    invoke('set_ui_theme', { theme: next }).catch(() => {});
  } catch {
    // IPC unavailable
  }
}

let pref: ThemePref = 'system';
let started = false;
const listeners = new Set<() => void>();

function apply() {
  const theme = resolveTheme(pref, darkQuery()?.matches ?? false);
  if (typeof document !== 'undefined') document.documentElement.dataset.theme = theme;
}

function update(next: ThemePref) {
  const changed = next !== pref;
  pref = next;
  apply();
  if (!changed) return;
  syncDesktop(next);
  for (const l of listeners) l();
}

/** Apply the stored theme before the first render and start following the OS + other tabs. Safe to call repeatedly. */
export function initTheme(): void {
  pref = readPref();
  apply();
  // Also copies an old choice (from before this sync existed) to the desktop app on the viewer's first load.
  syncDesktop(pref);
  if (started) return;
  started = true;
  const mq = darkQuery();
  // OS changed: only matters when the choice is `system`, but apply() is cheap and always right.
  mq?.addEventListener?.('change', apply);
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (e: StorageEvent) => {
      if (e.key === THEME_KEY || e.key === null) update(readPref());
    });
  }
}

/** Save + apply the choice. Storage failure → still applied for this session. */
export function setTheme(next: ThemePref): void {
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    // storage unavailable
  }
  update(next);
}

export const getThemePref = (): ThemePref => pref;

/** Daftarkan pendengar perubahan pilihan tema; mengembalikan fungsi berhenti. */
export function subscribeTheme(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** Current theme choice + setter (also changes from other tabs). */
export function useTheme(): [ThemePref, (next: ThemePref) => void] {
  return [useSyncExternalStore(subscribeTheme, getThemePref, getThemePref), setTheme];
}
