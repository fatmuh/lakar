// Select kustom pengganti `<select>` native (spec-cloud-share-polish; desain: komponen "Select" di lakar-ui.pen).
// Pola ARIA "select-only combobox": fokus tetap di tombol pemicu (role=combobox), opsi aktif ditunjuk lewat
// aria-activedescendant, sehingga trap fokus Modal dan pintasan panel tidak terganggu. Listbox dirender lewat portal ke
// <body> (position: fixed) supaya tidak terpotong overflow panel/dialog, dan dibalik ke atas bila ruang di bawah kurang.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './icons';

export type SelectOption<V extends string = string> = {
  value: V;
  /** Teks/isi opsi (juga tampil di pemicu bila terpilih, kecuali `triggerLabel`). */
  label: ReactNode;
  /** Baris kedua kecil di bawah label (hanya di menu). */
  description?: ReactNode;
  disabled?: boolean;
  /** Teks untuk type-ahead bila `label` bukan string. */
  textValue?: string;
  /** Ikon lucide di depan label opsi. */
  icon?: IconName;
};

/** Entri menu: opsi atau judul bagian. */
export type SelectItem<V extends string = string> = SelectOption<V> | { section: string };

export type SelectProps<V extends string> = {
  value: V | undefined;
  options: readonly SelectItem<V>[];
  onChange: (value: V) => void;
  'aria-label'?: string;
  id?: string;
  /** `md` (32px, dialog/pengaturan) atau `sm` (24px, panel Design). */
  size?: 'md' | 'sm';
  disabled?: boolean;
  /** Teks pemicu saat tidak ada opsi yang cocok dengan `value` (mis. "Mixed"). */
  placeholder?: ReactNode;
  className?: string;
  title?: string;
  /** Ikon di depan nilai pada pemicu. */
  leadingIcon?: IconName;
  /** Isi pemicu khusus (default: label opsi terpilih). */
  renderValue?: (option: SelectOption<V> | undefined) => ReactNode;
  /** Perataan menu terhadap pemicu. */
  align?: 'start' | 'end';
  /** Lebar minimum menu (px) bila lebih lebar dari pemicu, mis. opsi berdeskripsi di dialog Share (264). */
  menuWidth?: number;
  onFocus?: () => void;
  onBlur?: () => void;
};

const isOption = <V extends string>(i: SelectItem<V>): i is SelectOption<V> => !('section' in i);
const textOf = <V extends string>(o: SelectOption<V>): string => o.textValue ?? (typeof o.label === 'string' || typeof o.label === 'number' ? String(o.label) : o.value);

/** Jarak menu dari pemicu dan dari tepi viewport. */
const GAP = 4;
const EDGE = 8;
/** Tinggi maksimum menu sebelum menggulir. */
const MENU_MAX = 320;
/** Jeda pengetikan type-ahead. */
const TYPEAHEAD_MS = 600;

type Placement = { left: number; top?: number; bottom?: number; minWidth: number; maxHeight: number };

export function Select<V extends string>({
  value,
  options,
  onChange,
  'aria-label': ariaLabel,
  id,
  size = 'md',
  disabled = false,
  placeholder,
  className = '',
  title,
  leadingIcon,
  renderValue,
  align = 'start',
  menuWidth,
  onFocus,
  onBlur,
}: SelectProps<V>) {
  const autoId = useId();
  const triggerId = id ?? `${autoId}-trigger`;
  const listId = `${triggerId}-list`;
  const optId = (i: number) => `${listId}-${i}`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [place, setPlace] = useState<Placement | undefined>(undefined);
  const typed = useRef({ text: '', at: 0 });

  const items = options;
  const selectedIndex = items.findIndex((i) => isOption(i) && i.value === value);
  const selected = selectedIndex >= 0 ? (items[selectedIndex] as SelectOption<V>) : undefined;
  const enabled = (i: number) => {
    const it = items[i];
    return it !== undefined && isOption(it) && !it.disabled;
  };
  const step = (from: number, dir: 1 | -1): number => {
    for (let i = from + dir; i >= 0 && i < items.length; i += dir) if (enabled(i)) return i;
    return from;
  };
  const firstEnabled = () => step(-1, 1);
  const lastEnabled = () => step(items.length, -1);

  const openMenu = (at?: number) => {
    if (disabled) return;
    setActive(at ?? (selectedIndex >= 0 && enabled(selectedIndex) ? selectedIndex : firstEnabled()));
    setOpen(true);
  };
  const close = useCallback(() => {
    setOpen(false);
    setPlace(undefined);
  }, []);
  const choose = (i: number) => {
    const it = items[i];
    if (!it || !isOption(it) || it.disabled) return;
    close();
    if (it.value !== value) onChange(it.value);
  };

  // Posisi menu: di bawah pemicu, dibalik ke atas bila ruang bawah < ruang atas dan tidak muat.
  const measure = useCallback(() => {
    const t = triggerRef.current;
    if (!t) return;
    const r = t.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - GAP - EDGE;
    const above = r.top - GAP - EDGE;
    const want = Math.min(MENU_MAX, listRef.current?.scrollHeight ?? MENU_MAX);
    const up = below < want && above > below;
    const minWidth = Math.max(r.width, menuWidth ?? 0);
    const listW = listRef.current?.offsetWidth ?? minWidth;
    const width = Math.max(minWidth, listW);
    let left = align === 'end' ? r.right - width : r.left;
    left = Math.max(EDGE, Math.min(left, window.innerWidth - width - EDGE));
    setPlace(
      up
        ? { left, bottom: window.innerHeight - r.top + GAP, minWidth, maxHeight: Math.max(120, Math.min(MENU_MAX, above)) }
        : { left, top: r.bottom + GAP, minWidth, maxHeight: Math.max(120, Math.min(MENU_MAX, below)) },
    );
  }, [align, menuWidth]);

  useLayoutEffect(() => {
    if (!open) return;
    measure();
    const onMove = () => measure();
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [open, measure]);

  // Klik di luar pemicu/menu menutup.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || listRef.current?.contains(target)) return;
      close();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open, close]);

  // Opsi aktif selalu terlihat.
  useEffect(() => {
    if (!open || active < 0) return;
    document.getElementById(optId(active))?.scrollIntoView?.({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, active, place !== undefined]);

  /** Type-ahead: awalan yang diketik (diakumulasi selama jeda) → opsi aktif yang cocok. Satu huruf berulang = opsi berikutnya. */
  const typeahead = (key: string): number | undefined => {
    const now = Date.now();
    const t = typed.current;
    t.text = now - t.at > TYPEAHEAD_MS ? key : t.text + key;
    t.at = now;
    const q = t.text.toLowerCase();
    const current = open ? active : selectedIndex;
    const begin = current < 0 ? 0 : current + (t.text.length === 1 ? 1 : 0);
    for (let n = 0; n < items.length; n++) {
      const idx = (begin + n) % items.length;
      const it = items[idx];
      if (it && isOption(it) && !it.disabled && textOf(it).toLowerCase().startsWith(q)) return idx;
    }
    return undefined;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const key = e.key;
    if (!open) {
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') {
        e.preventDefault();
        openMenu(key === 'ArrowUp' && selectedIndex < 0 ? lastEnabled() : undefined);
        return;
      }
      if (key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const hit = typeahead(key);
        if (hit !== undefined) openMenu(hit);
      }
      return;
    }
    switch (key) {
      case 'ArrowDown':
        e.preventDefault();
        setActive((a) => step(a, 1));
        return;
      case 'ArrowUp':
        e.preventDefault();
        setActive((a) => step(a, -1));
        return;
      case 'Home':
      case 'PageUp':
        e.preventDefault();
        setActive(firstEnabled());
        return;
      case 'End':
      case 'PageDown':
        e.preventDefault();
        setActive(lastEnabled());
        return;
      case 'Enter':
      case ' ':
        e.preventDefault();
        choose(active);
        return;
      case 'Escape':
        // Hanya menutup menu, bukan Modal/dialog di sekelilingnya.
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      case 'Tab':
        close();
        return;
      default:
        if (key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
          const hit = typeahead(key);
          if (hit !== undefined) setActive(hit);
        }
    }
  };

  const shown = renderValue ? renderValue(selected) : selected ? selected.label : placeholder;
  const style: CSSProperties | undefined = place
    ? { left: place.left, top: place.top, bottom: place.bottom, minWidth: place.minWidth, maxHeight: place.maxHeight }
    : { left: -9999, top: 0, visibility: 'hidden' };

  return (
    <>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? optId(active) : undefined}
        aria-label={ariaLabel}
        title={title}
        disabled={disabled}
        data-value={value ?? ''}
        className={`select-trigger ${size}${open ? ' open' : ''}${selected ? '' : ' placeholder'} ${className}`.trim()}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={() => {
          close();
          onBlur?.();
        }}
      >
        {leadingIcon && <Icon name={leadingIcon} size={size === 'sm' ? 12 : 14} className="select-lead" />}
        <span className="select-value">{shown}</span>
        <Icon name="chevronDown" size={size === 'sm' ? 12 : 14} className="select-chevron" />
      </button>
      {open &&
        createPortal(
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-labelledby={triggerId}
            className={`select-menu ${size}`}
            style={style}
            // Fokus tetap di pemicu; klik di menu (portal di luar popover pemilik) tidak dianggap "klik di luar"
            // oleh popover yang mendengarkan pointerdown di window (Export, Theme, Tokens CSS).
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {items.map((it, i) =>
              isOption(it) ? (
                <div
                  key={`o-${it.value}`}
                  id={optId(i)}
                  role="option"
                  data-value={it.value}
                  aria-selected={it.value === value}
                  aria-disabled={it.disabled || undefined}
                  className={`select-option${i === active ? ' active' : ''}${it.value === value ? ' selected' : ''}${it.disabled ? ' disabled' : ''}`}
                  onMouseEnter={() => !it.disabled && setActive(i)}
                  onClick={() => choose(i)}
                >
                  {/* Slot centang di kiri selalu ada supaya label sejajar (desain Select Option). */}
                  <Icon name="check" size={14} className="select-check" />
                  {it.icon && <Icon name={it.icon} size={14} className="select-option-icon" />}
                  <span className="select-option-text">
                    <span className="select-option-label">{it.label}</span>
                    {it.description && <span className="select-option-desc">{it.description}</span>}
                  </span>
                </div>
              ) : (
                <div key={`s-${i}`} role="presentation" className="select-section">
                  {it.section}
                </div>
              ),
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
