// Collapsible Viewer sidebars (spec-viewer-collapsible-panels): state + motion (`useSidebars`) and the toggle buttons
// on the canvas (design section 04 "Panel toggles", "Panel Toggle" component).
//
// Motion (motion table WHm4A): a panel is always floating (`position: absolute`) while moving, so the canvas is
// resized only once per toggle, not per frame.
// - Collapse: the grid column closes right away (the canvas takes the room), the panel slides out above it in 200ms.
// - Expand: the panel slides in above the canvas in 240ms, then the grid column opens.
// - The canvas toolbar and the Export/Theme group move to the new center/edge with a 240ms FLIP `translate`.
// - Curve cubic-bezier(.32,.72,0,1) (drawer). Toggling again mid-motion → the CSS transition reverses from where it is.
// - Keyboard shortcuts and prefers-reduced-motion: instant (no slide, no FLIP).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Icon } from './icons';
import { EXPAND_MS, OPEN_SIDEBARS, readSidebars, toggleBoth, toggleSide, writeSidebars, type SidebarSide, type Sidebars } from './sidebars';

export const EASE_DRAWER = 'cubic-bezier(0.32, 0.72, 0, 1)';
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
/** Canvas overlay elements whose position follows the canvas width: FLIP animated when the grid columns change. */
const FLIP_TARGETS = '.view-controls, .canvas-actions';

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia(REDUCED_MOTION).matches;

export type SidebarControl = {
  /** Collapsed sides (stored state). */
  collapsed: Sidebars;
  /** Layout classes for `.viewer`. */
  className: string;
  /** Toggle one side or both; `instant` = no motion (keyboard shortcut). */
  toggle: (side: SidebarSide | 'both', instant?: boolean) => void;
};

export function useSidebars(rootRef: RefObject<HTMLElement | null>): SidebarControl {
  const [collapsed, setCollapsed] = useState(readSidebars);
  /** Side sliding in: the panel still floats, the grid column opens only after EXPAND_MS. */
  const [opening, setOpening] = useState<Sidebars>(OPEN_SIDEBARS);
  /** The last toggle had no motion (shortcut / reduced motion): panel transitions are off. */
  const [instant, setInstant] = useState(false);
  const state = useRef(collapsed);
  const timers = useRef<Partial<Record<SidebarSide, ReturnType<typeof setTimeout>>>>({});
  /** FLIP element positions before the grid columns change; used once in the next layout effect. */
  const flipFrom = useRef<Map<Element, number> | undefined>(undefined);

  useEffect(
    () => () => {
      for (const t of Object.values(timers.current)) clearTimeout(t);
    },
    [],
  );

  const measure = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const m = new Map<Element, number>();
    for (const el of root.querySelectorAll(FLIP_TARGETS)) m.set(el, el.getBoundingClientRect().left);
    flipFrom.current = m;
  }, [rootRef]);

  // FLIP: the grid columns already changed in this render → move elements from the old to the new position (`translate` only).
  useLayoutEffect(() => {
    const from = flipFrom.current;
    if (!from) return;
    flipFrom.current = undefined;
    for (const [el, left] of from) {
      if (!el.isConnected) continue;
      const dx = left - el.getBoundingClientRect().left;
      if (Math.abs(dx) < 0.5) continue;
      el.animate({ translate: [`${dx}px 0`, '0 0'] }, { duration: EXPAND_MS, easing: EASE_DRAWER });
    }
  });

  const toggle = useCallback(
    (side: SidebarSide | 'both', viaKeyboard = false) => {
      const prev = state.current;
      const next = side === 'both' ? toggleBoth(prev) : toggleSide(prev, side);
      if (next.left === prev.left && next.right === prev.right) return;
      const skip = viaKeyboard || reducedMotion();
      state.current = next;
      writeSidebars(next);
      setInstant(skip);
      setCollapsed(next);
      for (const s of ['left', 'right'] as const) {
        if (next[s] === prev[s]) continue;
        clearTimeout(timers.current[s]);
        delete timers.current[s];
        if (next[s] || skip) {
          // Collapse (or instant expand): the grid columns change now.
          if (!skip) measure();
          setOpening((o) => (o[s] ? { ...o, [s]: false } : o));
          continue;
        }
        // Animated expand: the column opens after the slide finishes.
        setOpening((o) => ({ ...o, [s]: true }));
        timers.current[s] = setTimeout(() => {
          delete timers.current[s];
          measure();
          setOpening((o) => ({ ...o, [s]: false }));
        }, EXPAND_MS);
      }
    },
    [measure],
  );

  const cls = (s: SidebarSide) => `${collapsed[s] ? ` ${s}-collapsed` : ''}${collapsed[s] || opening[s] ? ` ${s}-float` : ''}`;
  return { collapsed, className: `${cls('left')}${cls('right')}${instant ? ' panels-instant' : ''}`, toggle };
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const SHORTCUT: Record<SidebarSide, string> = isMac ? { left: '⌥⌘[', right: '⌥⌘]' } : { left: 'Ctrl+Alt+[', right: 'Ctrl+Alt+]' };

/** Sidebar toggle button ("Panel Toggle" component): the icon shows the action (close when open, open when collapsed). */
export function SidebarToggle({ side, collapsed, onToggle }: { side: SidebarSide; collapsed: boolean; onToggle: () => void }) {
  const label = `${collapsed ? 'Show' : 'Hide'} ${side} sidebar`;
  const icon = side === 'left' ? (collapsed ? 'panelLeftOpen' : 'panelLeftClose') : collapsed ? 'panelRightOpen' : 'panelRightClose';
  return (
    <button type="button" className={`panel-toggle ${side} canvas-overlay-ui`} aria-label={label} title={`${label} (${SHORTCUT[side]})`} aria-expanded={!collapsed} onClick={onToggle}>
      <Icon name={icon} size={16} />
    </button>
  );
}
