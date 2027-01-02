// Collapsible Viewer sidebars (spec-viewer-collapsible-panels, design section 03 "Viewer — Desktop — … collapsed"
// and section 04 "Panel toggles" + motion row "Panel expand/collapse"). Pure logic: stored state, shortcuts,
// and the "toggle both" rule. Motion and layout are in Viewer.tsx + app.css.
import type { ShortcutKey } from './editActions.js';

/** `true` = sidebar collapsed. Left = file header + Pages + Layers/Assets; right = Activity/Design/Checks/History. */
export type Sidebars = { left: boolean; right: boolean };
export type SidebarSide = keyof Sidebars;

export const SIDEBARS_KEY = 'lakar.viewer.sidebars';
export const OPEN_SIDEBARS: Sidebars = { left: false, right: false };

/** Slide duration (ms), same as app.css and motion table WHm4A: expand 240, collapse 200. */
export const EXPAND_MS = 240;
export const COLLAPSE_MS = 200;

/** Stored state (localStorage, shared by all app windows); broken/unavailable → both sidebars open. */
export function readSidebars(): Sidebars {
  try {
    const raw = localStorage.getItem(SIDEBARS_KEY);
    if (!raw) return OPEN_SIDEBARS;
    const v = JSON.parse(raw) as Partial<Record<SidebarSide, unknown>>;
    return { left: v.left === true, right: v.right === true };
  } catch {
    return OPEN_SIDEBARS;
  }
}

export function writeSidebars(s: Sidebars) {
  try {
    localStorage.setItem(SIDEBARS_KEY, JSON.stringify(s));
  } catch {
    // storage unavailable: the state still applies in this session
  }
}

/** Flip one sidebar. */
export const toggleSide = (s: Sidebars, side: SidebarSide): Sidebars => ({ ...s, [side]: !s[side] });

/** Ctrl/⌘+\ (Figma-like "Show/Hide UI"): any open → collapse both; both collapsed → open both. */
export const toggleBoth = (s: Sidebars): Sidebars => (s.left && s.right ? OPEN_SIDEBARS : { left: true, right: true });

/**
 * Sidebar shortcuts (by `code`, so independent of keyboard layout): Ctrl/⌘+\ = both,
 * Ctrl/⌘+Alt+[ = left, Ctrl/⌘+Alt+] = right. No clash with Ctrl/⌘+[ / ] (z order) or Ctrl/⌘+Alt+K/B
 * (components) in editActions.ts.
 */
export function sidebarShortcut(e: ShortcutKey): SidebarSide | 'both' | undefined {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey) return undefined;
  if (!e.altKey) return e.code === 'Backslash' ? 'both' : undefined;
  if (e.code === 'BracketLeft') return 'left';
  if (e.code === 'BracketRight') return 'right';
  return undefined;
}
