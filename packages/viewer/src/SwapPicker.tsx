// Component picker for "Swap component" (spec-swap-instance): search + list of this file's components. Look and
// keyboard follow the Token Picker (focus stays in the search box, arrows move the choice, Enter picks, Escape closes).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MasterInfo } from './componentModel';
import { Icon } from './icons';

/** Anchor: the button in the Design panel, or the right-click menu point. */
export type SwapAnchor = HTMLElement | { x: number; y: number };

const WIDTH = 260;
const optionId = (i: number) => `swap-picker-opt-${i}`;

export function SwapPicker({ anchor, masters, current, title, onPick, onClose }: { anchor: SwapAnchor; masters: readonly MasterInfo[]; /** Komponen yang dipakai seluruh seleksi; undefined bila campuran. */ current: string | undefined; title: string; onPick: (masterId: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState<number | undefined>(undefined);
  const [pos, setPos] = useState<{ left: number; top: number } | undefined>(undefined);
  const ref = useRef<HTMLDivElement>(null);
  const before = useRef(document.activeElement);
  const q = query.trim().toLowerCase();
  const rows = masters.filter((m) => !q || m.name.toLowerCase().includes(q) || m.boardName.toLowerCase().includes(q));
  const at = active !== undefined && active < rows.length ? active : Math.max(0, rows.findIndex((m) => m.id === current));
  useLayoutEffect(
    () => () => {
      const el = before.current;
      if (el instanceof HTMLElement && el.isConnected) el.focus({ preventScroll: true });
    },
    [],
  );
  // Left of the Design panel (gap 12) aligned with its button, or at the click point; clamped to the viewport.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let left: number;
    let top: number;
    if (anchor instanceof HTMLElement) {
      const a = anchor.getBoundingClientRect();
      const panel = anchor.closest('.design-panel')?.getBoundingClientRect();
      const side = panel ? panel.left - WIDTH - 12 : -1;
      left = side >= 8 ? side : a.left;
      top = side >= 8 ? a.top - 10 : a.bottom + 4;
    } else {
      left = anchor.x;
      top = anchor.y;
    }
    setPos({ left: Math.max(8, Math.min(left, window.innerWidth - WIDTH - 8)), top: Math.max(8, Math.min(top, window.innerHeight - el.offsetHeight - 8)) });
  }, [anchor, rows.length]);
  useEffect(() => {
    ref.current?.querySelector('.token-picker-item.active')?.scrollIntoView?.({ block: 'nearest' });
  }, [at, query]);
  const pick = (id: string) => {
    onClose();
    if (id !== current) onPick(id);
  };
  return (
    <div
      className="menu-layer"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div
        ref={ref}
        className="token-picker swap-picker"
        role="dialog"
        aria-label={title}
        style={pos ?? { left: -9999, top: -9999 }}
        onKeyDown={(e) => {
          // Canvas shortcuts (delete, arrows, …) must not run while the picker is open.
          e.stopPropagation();
          if (e.key === 'Escape' || e.key === 'Tab') {
            e.preventDefault();
            onClose();
          }
        }}
      >
        <div className="token-picker-search">
          <label className="token-picker-input">
            <Icon name="search" size={13} />
            <input
              autoFocus
              value={query}
              placeholder="Search components"
              aria-label="Search components"
              spellCheck={false}
              role="combobox"
              aria-expanded
              aria-controls="swap-picker-list"
              aria-activedescendant={rows.length ? optionId(at) : undefined}
              onChange={(e) => {
                setQuery(e.currentTarget.value);
                setActive(0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  if (rows.length) setActive((at + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  const row = rows[at];
                  if (row) pick(row.id);
                }
              }}
            />
          </label>
        </div>
        <div className="token-picker-list" id="swap-picker-list" role="listbox" aria-label="Components">
          {rows.length === 0 && <div className="token-picker-empty">{masters.length ? 'No components match your search.' : 'No other components to swap to.'}</div>}
          {rows.map((m, i) => (
            <button
              key={m.id}
              id={optionId(i)}
              type="button"
              tabIndex={-1}
              role="option"
              aria-selected={m.id === current}
              className={`token-picker-item${m.id === current ? ' current' : ''}${i === at ? ' active' : ''}`}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(m.id)}
            >
              <Icon name="component" size={13} className="swap-picker-icon" />
              <span className="token-picker-name" title={m.name}>
                {m.name}
              </span>
              {m.boardName && m.boardName !== m.name && <span className="token-picker-value">{m.boardName}</span>}
              {m.id === current && <Icon name="check" size={13} className="token-picker-check" />}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
