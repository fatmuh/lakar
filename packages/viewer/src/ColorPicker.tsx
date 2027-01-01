import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';

/**
 * Custom color picker (Figma parity): a popover LEFT of the right sidebar (not covering panel controls),
 * saturation/brightness area, hue + alpha sliders, hex + alpha percent, and an eyedropper when the browser supports it. The color commits after
 * each gesture (pointer release / pointer leaving the picker / hex confirmed), so the layer has already changed once
 * the mouse leaves the picker; closing the picker is not needed.
 */

type Hsva = { h: number; s: number; v: number; a: number };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** `#RGB/#RRGGBB/#RRGGBBAA` → HSVA (h 0–360, s/v/a 0–1); not hex → grey. */
export function hexToHsva(hex: string | undefined): Hsva {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex?.trim() ?? '');
  if (!m) return { h: 0, s: 0, v: 0.85, a: 1 };
  const t = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join('') : m[1]!;
  const r = parseInt(t.slice(0, 2), 16) / 255;
  const g = parseInt(t.slice(2, 4), 16) / 255;
  const b = parseInt(t.slice(4, 6), 16) / 255;
  const a = t.length === 8 ? parseInt(t.slice(6, 8), 16) / 255 : 1;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max, a };
}

/** HSVA → `#RRGGBB` (full alpha) or `#RRGGBBAA`, uppercase. */
export function hsvaToHex({ h, s, v, a }: Hsva): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  const hx = (x: number) => Math.round(clamp(x, 0, 1) * 255).toString(16).padStart(2, '0');
  const base = `#${hx(f(5))}${hx(f(3))}${hx(f(1))}`;
  return (a >= 0.999 ? base : base + hx(a)).toUpperCase();
}

const WIDTH = 240;

/** Colors used on the page (Figma "On this page"); provided by DesignPanel, empty = section hidden. */
export const DocColorsContext = createContext<readonly string[]>([]);

/** Popover position: left of the right sidebar (or left of the anchor), aligned with the anchor top, clamped to the viewport. */
function placeLeft(anchor: HTMLElement, height: number): { left: number; top: number } {
  const panel = anchor.closest<HTMLElement>('.panel-body, .bottom-sheet, aside') ?? anchor;
  const pr = panel.getBoundingClientRect();
  const ar = anchor.getBoundingClientRect();
  const vh = window.innerHeight || 800;
  const left = Math.max(8, pr.left - WIDTH - 8);
  const top = clamp(ar.top - 8, 8, Math.max(8, vh - height - 8));
  return { left, top };
}

/** Draggable 2D/1D area: 0–1 value per axis from the pointer position; `onEnd` on pointer release. */
function useDrag(onMove: (x: number, y: number) => void, onEnd: () => void) {
  const live = useRef({ onMove, onEnd });
  live.current = { onMove, onEnd };
  return (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const at = (cx: number, cy: number) => {
      const r = el.getBoundingClientRect();
      live.current.onMove(clamp((cx - r.left) / (r.width || 1), 0, 1), clamp((cy - r.top) / (r.height || 1), 0, 1));
    };
    at(e.clientX, e.clientY);
    el.setPointerCapture?.(e.pointerId);
    const move = (ev: PointerEvent) => at(ev.clientX, ev.clientY);
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      live.current.onEnd();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
}

/**
 * Floating panel left of the right sidebar (shell of the color picker and paint editor): title + close, a click outside (other than
 * the anchor) or Escape closes. `onDismiss` is called before closing (pending commit).
 */
export function FloatingPanel({ anchor, label, onClose, children, className }: { anchor: HTMLElement; label: string; onClose: () => void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: -9999, top: -9999 });
  useLayoutEffect(() => {
    const h = ref.current?.offsetHeight ?? 320;
    setPos(placeLeft(anchor, h));
  }, [anchor]);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      // Other popovers of this panel (token picker, menu) do not close it.
      if (ref.current?.contains(t) || anchor.contains(t) || (t instanceof Element && t.closest('.token-picker, [role="menu"], [role="listbox"]'))) return;
      closeRef.current();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      // Blur first: the focused input commits its value before the panel is released.
      (document.activeElement as HTMLElement | null)?.blur?.();
      closeRef.current();
      anchor.focus?.();
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('keydown', key, true);
    };
  }, [anchor]);
  return createPortal(
    <div ref={ref} className={`color-picker${className ? ` ${className}` : ''}`} role="dialog" aria-label={label} style={{ left: pos.left, top: pos.top, width: WIDTH }}>
      <div className="color-picker-head">
        <span className="color-picker-tab">{label}</span>
        <button type="button" className="color-picker-close" aria-label={`Close ${label.toLowerCase()}`} onClick={() => ((document.activeElement as HTMLElement | null)?.blur?.(), onClose())}>
          <Icon name="x" size={12} />
        </button>
      </div>
      {children}
    </div>,
    document.body,
  );
}

/**
 * Color picker content: saturation/brightness area, hue, alpha, eyedropper, hex + percent. Commits after each gesture, hex
 * confirmation, or pointer leaving the picker area (the color has changed without closing the picker).
 */
export function ColorPickerBody({ value, onChange }: { value: string | undefined; onChange: (hex: string) => void }) {
  const [hsva, setHsva] = useState<Hsva>(() => hexToHsva(value));
  const [hexText, setHexText] = useState(() => hsvaToHex(hexToHsva(value)).slice(1, 7));
  const hex = hsvaToHex(hsva);
  const committed = useRef(hsvaToHex(hexToHsva(value)));
  const latest = useRef(hex);
  latest.current = hex;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const commit = () => {
    if (latest.current === committed.current) return;
    committed.current = latest.current;
    onChangeRef.current(latest.current);
  };
  // Unmount (picker closed) with a pending change: still committed.
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => () => commitRef.current(), []);
  const set = (next: Partial<Hsva>) =>
    setHsva((cur) => {
      const n = { ...cur, ...next };
      latest.current = hsvaToHex(n);
      setHexText(hsvaToHex({ ...n, a: 1 }).slice(1));
      return n;
    });
  const sv = useDrag((x, y) => set({ s: x, v: 1 - y }), commit);
  const hue = useDrag((x) => set({ h: x * 360 }), commit);
  const alpha = useDrag((x) => set({ a: Math.round(x * 100) / 100 }), commit);
  const pure = hsvaToHex({ h: hsva.h, s: 1, v: 1, a: 1 });
  const solid = hex.slice(0, 7);
  const eye = typeof window !== 'undefined' && 'EyeDropper' in window;
  const swatches = useContext(DocColorsContext);
  const applyHex = (t: string, withAlpha = false) => {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(t.trim());
    if (!m || (m[1]!.length === 8 && !withAlpha)) {
      setHexText(solid.slice(1));
      return;
    }
    const parsed = hexToHsva(`#${m[1]}`);
    const next = withAlpha ? parsed : { ...parsed, a: hsva.a };
    // Computed directly (not an updater): the commit below reads the new value.
    latest.current = hsvaToHex(next);
    setHsva(next);
    setHexText(hsvaToHex({ ...next, a: 1 }).slice(1));
    commit();
  };
  return (
    <div className="color-picker-body" onPointerLeave={commit}>
      <div className="color-picker-sv" style={{ background: pure }} onPointerDown={sv} role="slider" aria-label="Saturation and brightness" aria-valuenow={Math.round(hsva.s * 100)}>
        <i className="color-picker-thumb" style={{ left: `${hsva.s * 100}%`, top: `${(1 - hsva.v) * 100}%`, background: solid }} />
      </div>
      <div className="color-picker-row">
        {eye && (
          <button
            type="button"
            className="color-picker-eye"
            aria-label="Pick color from screen"
            title="Pick color from screen"
            onClick={() => {
              const Dropper = (window as unknown as { EyeDropper: new () => { open(): Promise<{ sRGBHex: string }> } }).EyeDropper;
              void new Dropper().open().then(
                (r) => applyHex(r.sRGBHex),
                () => {},
              );
            }}
          >
            <Icon name="pipette" size={13} />
          </button>
        )}
        <div className="color-picker-sliders">
          <div className="color-picker-hue" onPointerDown={hue} role="slider" aria-label="Hue" aria-valuenow={Math.round(hsva.h)}>
            <i className="color-picker-knob" style={{ left: `${(hsva.h / 360) * 100}%`, background: pure }} />
          </div>
          <div className="color-picker-alpha" onPointerDown={alpha} role="slider" aria-label="Opacity" aria-valuenow={Math.round(hsva.a * 100)}>
            <span style={{ background: `linear-gradient(to right, transparent, ${solid})` }} />
            <i className="color-picker-knob" style={{ left: `${hsva.a * 100}%`, background: solid }} />
          </div>
        </div>
      </div>
      <div className="color-picker-fields">
        <span className="color-picker-mode">Hex</span>
        <input
          className="color-picker-hex"
          aria-label="Hex"
          spellCheck={false}
          value={hexText}
          onChange={(e) => setHexText(e.target.value)}
          onBlur={(e) => applyHex(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') applyHex(e.currentTarget.value);
          }}
        />
        <input
          className="color-picker-pct"
          aria-label="Opacity percent"
          inputMode="numeric"
          value={`${Math.round(hsva.a * 100)}`}
          onChange={(e) => {
            const n = Number(e.target.value.replace('%', ''));
            if (Number.isFinite(n)) set({ a: clamp(n, 0, 100) / 100 });
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
          }}
        />
        <span className="color-picker-unit">%</span>
      </div>
      {swatches.length > 0 && (
        <div className="color-picker-doc">
          <span className="color-picker-doc-label">On this page</span>
          <div className="color-picker-swatches" role="group" aria-label="Colors on this page">
            {swatches.map((c) => (
              <button key={c} type="button" className={`color-picker-swatch${c === hex ? ' active' : ''}`} title={c} aria-label={`Use ${c}`} onClick={() => applyHex(c, true)}>
                <i style={{ background: c }} />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Color picker mengambang (swatch tunggal): FloatingPanel + ColorPickerBody. */
export function ColorPicker({ anchor, value, onChange, onClose, label = 'Color picker' }: { anchor: HTMLElement; value: string | undefined; onChange: (hex: string) => void; onClose: () => void; label?: string }) {
  return (
    <FloatingPanel anchor={anchor} label={label} onClose={onClose}>
      <ColorPickerBody value={value} onChange={onChange} />
    </FloatingPanel>
  );
}
