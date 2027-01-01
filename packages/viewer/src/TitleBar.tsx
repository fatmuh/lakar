// Title bar (design "Title Bar" Dashboard/Viewer): menu (mobile) · Dashboard tab · document tabs · "+" · spacer
// (drag region) · window buttons. Window buttons only in the desktop app (`window.__TAURI__.window`, without
// a @tauri-apps/api dependency); macOS uses native traffic lights (titleBarStyle Overlay) → left padding.
// The file is TitleBar.tsx (not Tabs.tsx): tabs.ts already exists and Windows/macOS file systems ignore letter case.
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { useDocName } from './docNames';
import { docHash } from './files';
import { Icon } from './icons';

/** The part of the Tauri window API used (global `window.__TAURI__.window`, `withGlobalTauri`). */
type TauriWindow = {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  isMaximized(): Promise<boolean>;
};

function tauriWindow(): TauriWindow | undefined {
  const g = (window as unknown as { __TAURI__?: { window?: { getCurrentWindow?: () => TauriWindow } } }).__TAURI__;
  try {
    return g?.window?.getCurrentWindow?.();
  } catch {
    return undefined;
  }
}

const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.userAgent);

/** Window control style: browser (none), macOS (native traffic lights), Windows/Linux (own buttons). */
function chromeKind(): { win: TauriWindow | undefined; mac: boolean } {
  const win = tauriWindow();
  return { win: win && !isMac ? win : undefined, mac: !!win && isMac };
}

/** A window command failed (e.g. missing capability permission): ignore, do not break the UI. */
const ignore = (p: Promise<unknown>) => void p.catch(() => {});

function WindowControls({ win }: { win: TauriWindow }) {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    let live = true;
    // No event listen permission: check again each time the window size changes.
    const check = () => win.isMaximized().then((m) => live && setMaximized(m), () => {});
    check();
    window.addEventListener('resize', check);
    return () => {
      live = false;
      window.removeEventListener('resize', check);
    };
  }, [win]);
  return (
    <div className="window-controls">
      <button type="button" className="window-btn" aria-label="Minimize" onClick={() => ignore(win.minimize())}>
        <Icon name="minus" size={16} />
      </button>
      <button type="button" className="window-btn" aria-label={maximized ? 'Restore' : 'Maximize'} onClick={() => ignore(win.toggleMaximize())}>
        <Icon name={maximized ? 'copy' : 'square'} size={13} />
      </button>
      <button type="button" className="window-btn close" aria-label="Close" onClick={() => ignore(win.close())}>
        <Icon name="x" size={16} />
      </button>
    </div>
  );
}

/** Document tab: label = file display name (case-sensitive), slug as fallback. */
function DocTab({ slug, active, onClose, onAuxClick }: { slug: string; active: boolean; onClose: (slug: string) => void; onAuxClick: (e: MouseEvent<HTMLElement>) => void }) {
  const name = useDocName(slug);
  return (
    <span
      className={`tab doc${active ? ' active' : ''}`}
      title={name}
      // Middle click: prevent autoscroll on mousedown, close on auxclick.
      onMouseDown={(e) => e.button === 1 && e.preventDefault()}
      onAuxClick={onAuxClick}
    >
      <a className="tab-link" href={docHash(slug)} aria-current={active ? 'page' : undefined}>
        <Icon name="file" size={14} />
        <span className="tab-label">{name}</span>
      </a>
      <button type="button" className="tab-close" aria-label={`Close ${name}`} onClick={() => onClose(slug)}>
        <Icon name="x" size={12} />
      </button>
    </span>
  );
}

export function TitleBar({
  tabs,
  active,
  onMenu,
  onClose,
  onNew,
  minimal,
}: {
  tabs: readonly string[];
  /** Slug of the shown document; `undefined` = Dashboard. */
  active: string | undefined;
  onMenu: () => void;
  onClose: (slug: string) => void;
  onNew: () => void;
  /** First-run gate mode: no menu/tabs/"+" — drag region and window buttons stay (spec-first-run-signin). */
  minimal?: boolean;
}) {
  const [{ win, mac }] = useState(chromeKind);
  const navRef = useRef<HTMLElement>(null);
  // The active tab is always visible in the horizontally scrollable strip.
  useEffect(() => {
    navRef.current?.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, tabs]);
  const middleClose = (slug: string) => (e: MouseEvent) => {
    if (e.button !== 1) return;
    e.preventDefault();
    onClose(slug);
  };
  return (
    <header className={`titlebar${mac ? ' mac' : ''}${minimal ? ' minimal' : ''}`} data-tauri-drag-region>
      {!minimal && (
        <button className="titlebar-menu" type="button" aria-label="Menu" onClick={onMenu}>
          <Icon name="menu" size={18} />
        </button>
      )}
      {!minimal && (
        <nav ref={navRef} className="tabs" aria-label="Open tabs" data-tauri-drag-region>
          <a className={`tab${active === undefined ? ' active' : ''}`} href="#/" aria-current={active === undefined ? 'page' : undefined}>
            <Icon name="layoutGrid" size={14} />
            <span>Dashboard</span>
          </a>
          {tabs.map((slug) => (
            <DocTab key={slug} slug={slug} active={slug === active} onClose={onClose} onAuxClick={middleClose(slug)} />
          ))}
        </nav>
      )}
      {!minimal && (
        <button type="button" className="tab-new" aria-label="New file" title="New file" onClick={onNew}>
          <Icon name="plus" size={16} />
        </button>
      )}
      <div className="titlebar-spacer" data-tauri-drag-region />
      {win && <WindowControls win={win} />}
    </header>
  );
}
