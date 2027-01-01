/**
 * Warna teks otomatis (alat Text): latar yang benar-benar tampil di titik sisip menentukan teks gelap atau terang —
 * latar gelap → putih, latar terang → hampir hitam. Latar dibaca dari DOM render (token, mode tema, dan latar
 * halaman sudah ter-resolve), dari elemen teratas di bawah titik yang punya latar tidak transparan.
 */

export const DARK_INK = '#111111';
export const LIGHT_INK = '#FFFFFF';

/** `rgb()/rgba()` hasil getComputedStyle → [r, g, b, a] (0–255, a 0–1); format lain → undefined. */
export function parseRgb(css: string): [number, number, number, number] | undefined {
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$/.exec(css.trim());
  if (!m) return undefined;
  const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
  return [Number(m[1]), Number(m[2]), Number(m[3]), a];
}

/** Luminans relatif WCAG (0 = hitam, 1 = putih). */
export function luminance([r, g, b]: readonly number[]): number {
  const ch = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r!) + 0.7152 * ch(g!) + 0.0722 * ch(b!);
}

/**
 * Tinta untuk latar `rgb`: luminans < 0.35 (gelap dan warna menengah seperti biru #3B82F6) → putih; selain itu
 * hampir hitam. Ambang di atas titik silang WCAG murni (~0.18) mengikuti kebiasaan desain: teks putih di atas warna
 * aksen jenuh.
 */
export function inkFor(rgb: readonly number[]): string {
  return luminance(rgb) < 0.35 ? LIGHT_INK : DARK_INK;
}

/**
 * Warna lapisan gradien teratas `background-image` (fill Lakar dirender sebagai `linear-gradient(c, c)` atau gradien
 * sungguhan): rata-rata warna di lapisan pertama; tanpa gradien → undefined.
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

/** Latar pertama yang terlihat dari daftar elemen (teratas dulu): lapisan gradien/fill lalu warna latar; alfa < 0.5 dilewati. */
function firstBackground(els: readonly Element[], win: Window): [number, number, number, number] | undefined {
  for (const el of els) {
    const style = win.getComputedStyle(el);
    for (const c of [gradientColor(style.backgroundImage), parseRgb(style.backgroundColor)]) if (c && c[3] >= 0.5) return c;
  }
  return undefined;
}

/**
 * Tinta teks untuk titik layar (clientX, clientY) di kanvas `section`: elemen live (board/node bebas) di bawah titik
 * lebih dulu, lalu latar kanvas (termasuk latar halaman). Tanpa latar terbaca → undefined (pakai bawaan).
 */
export function inkAt(section: HTMLElement, clientX: number, clientY: number): string | undefined {
  const doc = section.ownerDocument;
  const win = doc.defaultView;
  if (!win) return undefined;
  const hosts = [...section.querySelectorAll<HTMLElement>('[data-live-board]')].reverse();
  for (const host of hosts) {
    const r = host.getBoundingClientRect();
    if (clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) continue;
    // Konten live ber-`pointer-events: none` (elementsFromPoint melewatinya): elemen dicari manual, urutan dokumen
    // terbalik ≈ urutan cat (saudara belakangan dan turunan di atas induknya).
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
