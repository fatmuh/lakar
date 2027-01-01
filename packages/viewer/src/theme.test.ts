// Viewer theme: stored value, system resolution, and applying the `data-theme` attribute (DOM globals faked).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { desktopInvoke, parseTheme, resolveTheme } from './theme.ts';

describe('desktopInvoke', () => {
  it('only when __TAURI__.core.invoke is a function', () => {
    const invoke = () => Promise.resolve();
    expect(desktopInvoke({ __TAURI__: { core: { invoke } } })).toBe(invoke);
    for (const g of [undefined, null, {}, { __TAURI__: {} }, { __TAURI__: { core: { invoke: 'x' } } }]) {
      expect(desktopInvoke(g)).toBeUndefined();
    }
  });
});

describe('parseTheme / resolveTheme', () => {
  it('a valid value is used, otherwise system', () => {
    expect(parseTheme('light')).toBe('light');
    expect(parseTheme('dark')).toBe('dark');
    expect(parseTheme('system')).toBe('system');
    for (const v of ['blue', '', null, undefined, 1, 'Dark']) expect(parseTheme(v)).toBe('system');
  });
  it('system follows the OS; light/dark do not', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });
});

describe('initTheme / setTheme', () => {
  let store: Map<string, string>;
  let throwOnAccess: boolean;
  let osDark: boolean;
  let mqListeners: (() => void)[];
  let winListeners: Map<string, ((e: unknown) => void)[]>;
  const html = { dataset: {} as Record<string, string> };

  beforeEach(() => {
    vi.resetModules();
    store = new Map();
    throwOnAccess = false;
    osDark = false;
    mqListeners = [];
    winListeners = new Map();
    html.dataset = {};
    const guard = () => {
      if (throwOnAccess) throw new Error('SecurityError');
    };
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (guard(), store.get(k) ?? null),
      setItem: (k: string, v: string) => (guard(), void store.set(k, v)),
    });
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return osDark;
      },
      addEventListener: (_: string, l: () => void) => mqListeners.push(l),
    }));
    vi.stubGlobal('document', { documentElement: html });
    vi.stubGlobal('window', {
      addEventListener: (t: string, l: (e: unknown) => void) => winListeners.set(t, [...(winListeners.get(t) ?? []), l]),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const load = () => import('./theme.ts');

  it('stored light → light even if the OS is dark', async () => {
    store.set('lakar.viewer.theme', 'light');
    osDark = true;
    const t = await load();
    t.initTheme();
    expect(html.dataset.theme).toBe('light');
    expect(t.getThemePref()).toBe('light');
  });

  it('broken value or throwing access → system', async () => {
    store.set('lakar.viewer.theme', 'blue');
    osDark = true;
    let t = await load();
    t.initTheme();
    expect(t.getThemePref()).toBe('system');
    expect(html.dataset.theme).toBe('dark');

    vi.resetModules();
    throwOnAccess = true;
    t = await load();
    t.initTheme();
    expect(t.getThemePref()).toBe('system');
    t.setTheme('dark'); // save fails → still applied
    expect(html.dataset.theme).toBe('dark');
  });

  it('system follows OS changes; setTheme saves and notifies', async () => {
    const t = await load();
    t.initTheme();
    expect(html.dataset.theme).toBe('light');
    osDark = true;
    for (const l of mqListeners) l();
    expect(html.dataset.theme).toBe('dark');

    expect(t.getThemePref()).toBe('system');
    t.setTheme('light');
    expect(t.getThemePref()).toBe('light');
    expect(store.get('lakar.viewer.theme')).toBe('light');
    expect(html.dataset.theme).toBe('light');
    for (const l of mqListeners) l(); // an OS change does not affect a fixed choice
    expect(html.dataset.theme).toBe('light');
  });

  it('subscribeTheme: once per change, including a null storage key', async () => {
    const t = await load();
    t.initTheme();
    let calls = 0;
    const stop = t.subscribeTheme(() => calls++);
    t.setTheme('dark');
    expect(calls).toBe(1);
    t.setTheme('dark');
    expect(calls).toBe(1);
    store.set('lakar.viewer.theme', 'light');
    for (const l of winListeners.get('storage') ?? []) l({ key: null });
    expect(calls).toBe(2);
    expect(t.getThemePref()).toBe('light');
    stop();
    t.setTheme('dark');
    expect(calls).toBe(2);
  });

  it('desktop app: the choice is sent to set_ui_theme at start and on change', async () => {
    const calls: unknown[] = [];
    const win = globalThis.window as unknown as Record<string, unknown>;
    win.__TAURI__ = { core: { invoke: (cmd: string, args: unknown) => (calls.push([cmd, args]), Promise.resolve()) } };
    store.set('lakar.viewer.theme', 'dark');
    const t = await load();
    t.initTheme();
    expect(calls).toEqual([['set_ui_theme', { theme: 'dark' }]]);
    t.setTheme('dark'); // unchanged → not sent again
    t.setTheme('system');
    expect(calls).toEqual([
      ['set_ui_theme', { theme: 'dark' }],
      ['set_ui_theme', { theme: 'system' }],
    ]);
  });

  it('desktop app: invoke rejects or throws → theme still applied', async () => {
    const win = globalThis.window as unknown as Record<string, unknown>;
    win.__TAURI__ = {
      core: {
        invoke: (_: string, args: { theme: string }) => {
          if (args.theme === 'light') throw new Error('IPC');
          return Promise.reject(new Error('not allowed'));
        },
      },
    };
    const t = await load();
    t.initTheme();
    t.setTheme('light');
    expect(html.dataset.theme).toBe('light');
    t.setTheme('dark');
    expect(html.dataset.theme).toBe('dark');
  });

  it('changes from another tab (storage) are applied too', async () => {
    const t = await load();
    t.initTheme();
    store.set('lakar.viewer.theme', 'dark');
    for (const l of winListeners.get('storage') ?? []) l({ key: 'lakar.viewer.theme' });
    expect(t.getThemePref()).toBe('dark');
    expect(html.dataset.theme).toBe('dark');
    // other keys are ignored
    store.set('lakar.viewer.theme', 'light');
    for (const l of winListeners.get('storage') ?? []) l({ key: 'lakar.viewer.view' });
    expect(t.getThemePref()).toBe('dark');
  });
});
