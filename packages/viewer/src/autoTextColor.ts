/**
 * Automatic text color (Text tool): the background actually shown at the insert point decides dark or light text —
 * dark background → white, light background → near black. The background is read from the rendered DOM (tokens, theme
 * mode, and page background already resolved), from the topmost element under the point with a non-transparent background.
 */

export const DARK_INK = '#111111';
export const LIGHT_INK = '#FFFFFF';

/** `rgb()/rgba()` from getComputedStyle → [r, g, b, a] (0–255, a 0–1); other formats → undefined. */
export function parseRgb(css: string): [number, number, number, number] | undefined {
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$/.exec(css.trim());
  if (!m) return undefined;
  const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
  return [Number(m[1]), Number(m[2]), Number(m[3]), a];
}

/** WCAG relative luminance (0 = black, 1 = white). */
export function luminance([r, g, b]: readonly number[]): number {
  const ch = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r!) + 0.7152 * ch(g!) + 0.0722 * ch(b!);
}

/**
 * Ink for background `rgb`: luminance < 0.35 (dark and mid colors like blue #3B82F6) → white; otherwise
 * near black. The threshold above the pure WCAG crossover (~0.18) follows design custom: white text on saturated
 * accent colors.
 */
export function inkFor(rgb: readonly number[]): string {
  return luminance(rgb) < 0.35 ? LIGHT_INK : DARK_INK;
}

/**
 * Color of the top `background-image` gradient layer (Lakar fills render as `linear-gradient(c, c)` or a real
 * gradient): average of the colors in the first layer; no gradient → undefined.
 */
export function gradientColor(image: string): [number, number, number, number] | undefined {
  const start = image.indexOf('gradient(');
  if (start < 0) return undefined;
  let depth = 0;
  let end = -1;
  for (let i = start + 'gradient'.length; i < image.length; i++) {
    if (image[i] === '(') depth++;
    else if (image[i] === ')' && --depth === 0) {
      end = i;
      break;
    }
  }
  const layer = image.slice(start, end < 0 ? undefined : end + 1);
  const colors = (layer.match(/rgba?\([^)]*\)/g) ?? []).map(parseRgb).filter((c): c is [number, number, number, number] => c !== undefined);
  if (!colors.length) return undefined;
  const avg = (k: number) => colors.reduce((a, c) => a + c[k]!, 0) / colors.length;
  return [avg(0), avg(1), avg(2), avg(3)];
}

/** First visible background in a list of elements (topmost first): gradient/fill layer then background color; alpha < 0.5 skipped. */
function firstBackground(els: readonly Element[], win: Window): [number, number, number, number] | undefined {
  for (const el of els) {
    const style = win.getComputedStyle(el);
    for (const c of [gradientColor(style.backgroundImage), parseRgb(style.backgroundColor)]) if (c && c[3] >= 0.5) return c;
  }
  return undefined;
}

/**
 * Text ink for the screen point (clientX, clientY) on canvas `section`: the live element (board/free node) under the point
 * first, then the canvas background (including the page background). No readable background → undefined (use default).
 */
export function inkAt(section: HTMLElement, clientX: number, clientY: number): string | undefined {
  const doc = section.ownerDocument;
  const win = doc.defaultView;
  if (!win) return undefined;
  const hosts = [...section.querySelectorAll<HTMLElement>('[data-live-board]')].reverse();
  for (const host of hosts) {
    const r = host.getBoundingClientRect();
    if (clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) continue;
    // Live content has `pointer-events: none` (elementsFromPoint skips it): elements are searched by hand, reverse
    // document order ≈ paint order (later siblings and descendants are above their parent).
    const els = [...(host.shadowRoot?.querySelectorAll('*') ?? [])].reverse().filter((el) => {
      const b = el.getBoundingClientRect();
      return b.width > 0 && b.height > 0 && clientX >= b.left && clientX <= b.right && clientY >= b.top && clientY <= b.bottom;
    });
    const bg = firstBackground(els, win);
    if (bg) return inkFor(bg);
  }
  const bg = firstBackground([section], win);
  return bg ? inkFor(bg) : undefined;
}
