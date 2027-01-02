// The parts of the extension API in use (no @types/chrome dependency).
type Listener<A extends unknown[], R = void> = { addListener(f: (...a: A) => R): void };
declare const chrome: {
  runtime: {
    onInstalled: Listener<[{ reason: string }]>;
    onMessage: Listener<[unknown, { tab?: { id?: number } }, (answer: unknown) => void], boolean | void>;
    sendMessage(message: unknown): Promise<unknown>;
    openOptionsPage(): Promise<void>;
  };
  action: {
    onClicked: Listener<[{ id?: number }]>;
    setBadgeText(o: { tabId?: number; text: string }): Promise<void>;
    setBadgeBackgroundColor(o: { tabId?: number; color: string }): Promise<void>;
    setTitle(o: { tabId?: number; title: string }): Promise<void>;
  };
  scripting: { executeScript(o: { target: { tabId: number }; files: string[]; world?: 'MAIN' | 'ISOLATED'; injectImmediately?: boolean }): Promise<unknown> };
  tabs: { reload(tabId: number): Promise<void>; onUpdated: Listener<[number, { status?: string }, unknown]> & { removeListener(f: (tabId: number, info: { status?: string }, tab: unknown) => void): void } };
  permissions: {
    contains(o: { origins: string[] }): Promise<boolean>;
    request(o: { origins: string[] }): Promise<boolean>;
    remove(o: { origins: string[] }): Promise<boolean>;
  };
  commands: { getAll(): Promise<{ name?: string; shortcut?: string }[]> };
  dom?: { openOrClosedShadowRoot(el: Element): ShadowRoot | null };
};

/** Shared DOM reader script (`@lakar/codegen/html-snapshot` SNAPSHOT_FN), turned into a function at build time. */
declare module 'virtual:snapshot' {
  const snapshot: (opts: Record<string, unknown>) => { body?: import('@lakar/codegen/html-snapshot').SnapElement; scripts: number; truncated: boolean };
  export default snapshot;
}

/** Asset embedded as a data URI at build time. */
declare module '*?inline' {
  const uri: string;
  export default uri;
}
