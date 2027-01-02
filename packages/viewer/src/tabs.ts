// Pure logic of the title bar document tab list (no React/DOM, no relative imports: tested directly in Node).
// List = ordered slugs, no duplicates; App stores it in localStorage (`TABS_KEY`) as a JSON array.

export const TABS_KEY = 'lakar.viewer.tabs';

/** localStorage content → tab list. Broken JSON / not a string array → `[]`; duplicates removed. */
export function readTabs(raw: string | null | undefined): string[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed) || !parsed.every((s): s is string => typeof s === 'string' && s.length > 0)) return [];
  return [...new Set(parsed)];
}

export const serializeTabs = (tabs: readonly string[]): string => JSON.stringify(tabs);

/** Open `slug`: present → same list (same reference), otherwise appended. */
export function openTab(tabs: readonly string[], slug: string): string[] {
  return tabs.includes(slug) ? (tabs as string[]) : [...tabs, slug];
}

/**
 * Close `slug`. `next` = slug shown afterwards (`undefined` = Dashboard): closing the active tab →
 * right neighbor, then left, then Dashboard; otherwise `active` stays.
 */
export function closeTab(tabs: readonly string[], slug: string, active: string | undefined): { tabs: string[]; next: string | undefined } {
  const i = tabs.indexOf(slug);
  const rest = tabs.filter((s) => s !== slug);
  if (slug !== active) return { tabs: rest, next: active };
  if (i < 0) return { tabs: rest, next: undefined };
  return { tabs: rest, next: tabs[i + 1] ?? tabs[i - 1] };
}

/** Rename `from` → `to` in place; a `to` already at another position is dropped (no duplicates). */
export function renameTab(tabs: readonly string[], from: string, to: string): string[] {
  if (from === to || !tabs.includes(from)) return tabs as string[];
  return tabs.filter((s) => s !== to).map((s) => (s === from ? to : s));
}

/** Drop tabs whose slug is not in `existing`; `keep` (e.g. the shown document) is kept. */
export function pruneTabs(tabs: readonly string[], existing: ReadonlySet<string>, keep?: string): string[] {
  const next = tabs.filter((s) => s === keep || existing.has(s));
  return next.length === tabs.length ? (tabs as string[]) : next;
}

/** File management event from the app (same shape as api.ts `FileEvent`; copied so tabs.ts has no relative imports). */
export type TabFileEvent = ({ type: 'rename'; from: string; to: string } | { type: 'archive'; slug: string } | { type: 'delete'; slug: string; archived: boolean }) & {
  /** Happened in another window. */
  remote?: boolean;
};

export type FileEventResult = {
  tabs: string[];
  /** Active route changed: `next` = shown slug (`undefined` = Dashboard). */
  navigate: boolean;
  next: string | undefined;
  /** View state action (viewState.ts). */
  view: { type: 'move'; from: string; to: string } | { type: 'drop'; slug: string } | { type: 'none' };
};

/**
 * Effect of rename/archive/delete on tabs. Rename → the tab is replaced in place, view state moves, the route follows if
 * active. Archive / delete of the active file (not archived) → the tab closes like `closeTab`, view state dropped.
 * Deleting an archived copy → no change (an archive slug is not a tab). Archive/delete from another window on the active
 * tab → the tab stays: Viewer shows a message with a way back (`requestCloseTab`), instead of silently moving.
 */
export function applyFileEvent(tabs: readonly string[], active: string | undefined, e: TabFileEvent): FileEventResult {
  if (e.type === 'rename') {
    const moving = active === e.from;
    return { tabs: renameTab(tabs, e.from, e.to), navigate: moving, next: moving ? e.to : active, view: { type: 'move', from: e.from, to: e.to } };
  }
  if (e.type === 'delete' && e.archived) return { tabs: tabs as string[], navigate: false, next: active, view: { type: 'none' } };
  if (e.remote && e.slug === active) return { tabs: tabs as string[], navigate: false, next: active, view: { type: 'none' } };
  const r = closeTab(tabs, e.slug, active);
  return { tabs: r.tabs, navigate: active === e.slug, next: r.next, view: { type: 'drop', slug: e.slug } };
}

// ---- "Open in new tab": a small bus without React (FileMenu emits, App listens) ----

const newTabListeners = new Set<(slug: string) => void>();

/** Add a document tab without switching pages (card context menu). */
export function openInNewTab(slug: string) {
  for (const l of newTabListeners) l(slug);
}

/** Listen for "Open in new tab" requests; returns the unsubscribe function. */
export function onOpenInNewTab(l: (slug: string) => void): () => void {
  newTabListeners.add(l);
  return () => {
    newTabListeners.delete(l);
  };
}

// ---- "Close tab then open X": a small bus without React (Viewer emits, App listens) ----

const closeListeners = new Set<(slug: string, hash: string) => void>();

/** Close tab `slug` then show `hash` (e.g. `#/` Dashboard, `#/archive`). */
export function requestCloseTab(slug: string, hash: string) {
  for (const l of closeListeners) l(slug, hash);
}

/** Listen for close tab requests; returns the remover. */
export function onRequestCloseTab(l: (slug: string, hash: string) => void): () => void {
  closeListeners.add(l);
  return () => {
    closeListeners.delete(l);
  };
}
