// The Viewer right panel, which on mobile (<768px, "Viewer — Mobile — …" design) becomes a bottom sheet: the same
// `aside.side-panel` element (desktop/tablet unchanged; grabber and mini check summary hidden by CSS).
// Controlled state collapsed / half / full (sheet.ts); dragging the grabber or tab strip → height follows the finger, release →
// snap to the nearest state, pointercancel → back to the start state; tapping the grabber → collapsed ↔ half (full → half). The visible height is written to `--sheet-h` on
// the parent element (.viewer) so the canvas toolbar and toast sit above the sheet.
import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Icon } from './icons';
import { grabberTap, sheetHeights, snapSheet, type SheetState } from './sheet';

/** Same as the mobile media query in app.css (see also the height constants in sheet.ts). */
export const MOBILE_QUERY = '(max-width: 767.98px)';
const isMobile = () => typeof matchMedia === 'function' && matchMedia(MOBILE_QUERY).matches;
/** Minimum movement (px) before a touch on the tab strip counts as a drag (below it it is still a tab tap). */
const DRAG_SLOP = 6;

export type SheetTab<T extends string> = { id: T; label: string };

export function BottomSheet<T extends string>({
  state,
  onState,
  tabs,
  tab,
  onTab,
  onClose,
  closeLabel = 'Close',
  children,
}: {
  state: SheetState;
  onState: (s: SheetState) => void;
  tabs: readonly SheetTab<T>[];
  tab: T;
  onTab: (t: T) => void;
  /** Present → × button at the end of the tab strip (focus panels such as Comments/Version history; Esc also closes). */
  onClose?: (() => void) | undefined;
  closeLabel?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const drag = useRef<{ y: number; h0: number; viewerH: number; moved: boolean; fromTabs: boolean } | null>(null);
  const [dragH, setDragH] = useState<number | undefined>(undefined);
  /** A drag from the tab strip just ended: the following click (the tab under the finger) is ignored. */
  const suppressClick = useRef(false);

  // Visible sheet height (including during transitions) → `--sheet-h` on .viewer.
  useLayoutEffect(() => {
    const el = ref.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    const write = () => parent.style.setProperty('--sheet-h', `${el.offsetHeight}px`);
    const ro = new ResizeObserver(write);
    ro.observe(el);
    write();
    return () => {
      ro.disconnect();
      parent.style.removeProperty('--sheet-h');
    };
  }, []);

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    const el = ref.current;
    if (!el || !isMobile() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    // Sheet area = viewer minus the mobile top bar (a full sheet does not cover Back/History).
    const parent = el.parentElement;
    const topbar = parent?.querySelector<HTMLElement>(':scope > .viewer-topbar')?.offsetHeight ?? 0;
    drag.current = { y: e.clientY, h0: el.getBoundingClientRect().height, viewerH: (parent?.clientHeight ?? 0) - topbar, moved: false, fromTabs: e.currentTarget.classList.contains('panel-tabs') };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    // Mouse released outside before passing the slop (no pointerup here): the stale drag is dropped.
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      drag.current = null;
      return;
    }
    const d = drag.current;
    if (!d) return;
    const dy = e.clientY - d.y;
    if (!d.moved) {
      if (Math.abs(dy) <= DRAG_SLOP) return;
      d.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const h = sheetHeights(d.viewerH);
    setDragH(Math.min(h.full, Math.max(h.collapsed, d.h0 - dy)));
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (!d.moved) {
      if (!d.fromTabs) onState(grabberTap(state));
      return;
    }
    suppressClick.current = d.fromTabs;
    setDragH(undefined);
    onState(snapSheet(d.h0 - (e.clientY - d.y), d.viewerH));
  };
  const onPointerCancel = () => {
    drag.current = null;
    setDragH(undefined);
  };
  const dragProps = { onPointerDown, onPointerMove, onPointerUp, onPointerCancel };

  return (
    <aside ref={ref} className={`side-panel sheet-${state}${dragH !== undefined ? ' dragging' : ''}`} style={dragH !== undefined ? { height: dragH } : undefined}>
      <div className="sheet-grabber" aria-hidden="true" {...dragProps}>
        <i />
      </div>
      <div
        className="panel-tabs"
        role="tablist"
        {...dragProps}
        onClickCapture={(e) => {
          if (!suppressClick.current) return;
          suppressClick.current = false;
          // A keyboard click (Enter/Space, detail 0) is not a drag leftover.
          if (e.detail !== 0) e.stopPropagation();
        }}
        onPointerDownCapture={() => {
          suppressClick.current = false;
        }}
      >
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`panel-tab tab-${t.id}${tab === t.id ? ' active' : ''}`} onClick={() => onTab(t.id)}>
            {t.label}
          </button>
        ))}
        {onClose && (
          <button type="button" className="icon-btn panel-tabs-close" aria-label={closeLabel} title={`${closeLabel} (Esc)`} onClick={onClose}>
            <Icon name="x" size={14} />
          </button>
        )}
      </div>
      {children}
    </aside>
  );
}
