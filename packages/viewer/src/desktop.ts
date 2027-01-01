// Desktop app (Tauri) bridge: the viewer detects `window.__TAURI__.core.invoke` (`withGlobalTauri`),
// the same pattern as theme.ts `desktopInvoke` and updates.ts. In the desktop webview `window.open` is a
// no-op (new windows are denied by default), so external URLs — e.g. the OAuth sign-in flow — are opened in the
// system browser through the opener plugin (`plugin:opener|open_url`; `opener:default` permission in viewer-window.json).
// No relative imports: this module is safe to test directly in Node.

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/** Tauri IPC `invoke` when the viewer runs in the desktop app; `undefined` in a plain browser. */
export function tauriInvoke(): Invoke | undefined {
  const g = typeof window !== 'undefined' ? window : undefined;
  const invoke = (g as { __TAURI__?: { core?: { invoke?: unknown } } } | undefined)?.__TAURI__?.core?.invoke;
  return typeof invoke === 'function' ? (invoke as Invoke) : undefined;
}

/** `true` in the Tauri desktop app — `window.open` is a no-op there, so do not open a blank window. */
export const isDesktop = (): boolean => tauriInvoke() !== undefined;

/**
 * Open `url` in the system browser from the desktop app (opener plugin; only schemes allowed by
 * `opener:default` — http/https/mailto/tel). Without `__TAURI__` → no-op (the browser caller uses
 * `window.open` itself to stay within user activation).
 */
export async function openExternal(url: string): Promise<void> {
  await tauriInvoke()?.('plugin:opener|open_url', { url });
}

/**
 * Pick one folder through the OS native dialog (tauri-plugin-dialog). The command is invoked raw through
 * `__TAURI__.core.invoke` because the viewer is a remote origin and does not use the `@tauri-apps/*` JS packages.
 * Cancel/dialog closed without a choice → `undefined`; permission/plugin errors are still thrown to the caller.
 */
export async function pickDirectory(options: { title?: string; defaultPath?: string } = {}): Promise<string | undefined> {
  const invoke = tauriInvoke();
  if (!invoke) return undefined;
  const openOptions: Record<string, unknown> = { directory: true, multiple: false };
  if (options.title) openOptions.title = options.title;
  if (options.defaultPath) openOptions.defaultPath = options.defaultPath;
  const picked = await invoke('plugin:dialog|open', { options: openOptions });
  return typeof picked === 'string' && picked.trim() ? picked : undefined;
}

/**
 * Return focus to the Lakar window after OAuth sign-in finishes in the browser (spec-first-run-signin
 * S5) — the user does not have to find the window. Best-effort: without `__TAURI__` or the
 * `core:window:allow-set-focus` permission → no-op, errors ignored.
 */
export async function focusWindow(): Promise<void> {
  try {
    const g = typeof window !== 'undefined' ? (window as { __TAURI__?: { window?: { getCurrentWindow?: () => { setFocus(): Promise<void> } } } }) : undefined;
    await g?.__TAURI__?.window?.getCurrentWindow?.().setFocus();
  } catch {
    // capability permission missing on old builds / platform refuses — ignore
  }
}
