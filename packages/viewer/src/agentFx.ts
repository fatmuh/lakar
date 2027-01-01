/// <reference lib="dom" />
// Reveal bertahap node baru dari agen di board hidup (spec-progressive-live-build, menggantikan fade-in 12 node teratas
// dari spec-canvas-agent-effects). Web Animations API langsung pada elemen di shadow root board: tidak menyuntik CSS,
// tidak mengubah dokumen, dan hanya opacity/translate/filter (tanpa layout). Pemilihan unit dan jadwal stagger ada di
// agentEffects.ts (murni).
import { BUILD_MIN_HEIGHT, buildDelay, buildSweepMs, REVEAL_SHELL_MS, revealSchedule, revealUnits, topmost, unionBox } from './agentEffects';

/** Easing, jarak naik, dan blur awal (riset §2: g-build translateY 14px, Paper cubic-bezier(.16,1,.3,1)). */
export const FADE_EASING = 'cubic-bezier(.16,1,.3,1)';
export const FADE_RISE_PX = 12;
export const FADE_BLUR_PX = 4;

const ID_ATTR = 'data-lakar-id';
const NODE_SELECTOR = (id: string) => `[${ID_ATTR}="${CSS.escape(id)}"]`;

/** Animasi reveal yang masih berjalan per host board (diselesaikan saat reveal baru dimulai). */
const running = new WeakMap<HTMLElement, Animation[]>();

/** Induk node terdekat di DOM board (elemen ber-`data-lakar-id` di atasnya). */
function domParentId(el: Element): string | undefined {
  return el.parentElement?.closest(`[${ID_ATTR}]`)?.getAttribute(ID_ATTR) ?? undefined;
}

/** Anak node langsung: elemen ber-id terdekat di bawah `el` (pembungkus tanpa id dilewati). */
function nodeKids(el: Element): Element[] {
  const out: Element[] = [];
  const walk = (p: Element) => {
    for (const c of p.children) {
      if (c.hasAttribute(ID_ATTR)) out.push(c);
      else walk(c);
    }
  };
  walk(el);
  return out;
}

const SKELETON_STYLE = 'data-lakar-skeleton';

/**
 * Pasang (atau lepas bila `css` kosong) gaya placeholder skeleton di shadow root board (spec-skeleton-live-build).
 * Satu elemen `<style>` per host, ditimpa setiap mount; dokumen dan DOM board tidak diubah.
 */
export function applySkeletonStyle(host: HTMLElement, css: string): void {
  const root = host.shadowRoot;
  if (!root) return;
  let style = root.querySelector<HTMLStyleElement>(`style[${SKELETON_STYLE}]`);
  if (!css) {
    style?.remove();
    return;
  }
  if (!style) {
    style = host.ownerDocument.createElement('style');
    style.setAttribute(SKELETON_STYLE, '');
    root.appendChild(style);
  }
  if (style.textContent !== css) style.textContent = css;
}

/** Id node yang ada di DOM board `host`. */
export const hasNode = (host: HTMLElement, id: string): boolean => !!host.shadowRoot?.querySelector(NODE_SELECTOR(id));

/** Selesaikan reveal yang masih berjalan di board `host` (elemen langsung ke keadaan akhir). */
export function finishReveal(host: HTMLElement): void {
  for (const a of running.get(host) ?? []) {
    try {
      a.finish();
    } catch {
      // Elemen sudah lepas (board di-mount ulang) atau animasi tak berujung: abaikan.
    }
  }
  running.delete(host);
}

/** Garis build yang harus digambar pemanggil: wilayah relatif board (px board) dan lama turunnya. */
export type BuildSweep = { rect: [number, number, number, number]; ms: number };

/** Kotak elemen relatif host dalam px board (skala zoom host dilepas). */
function boxIn(host: HTMLElement, el: Element): [number, number, number, number] {
  const h = host.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const z = host.offsetWidth > 0 && h.width > 0 ? h.width / host.offsetWidth : 1;
  return [(r.left - h.left) / z, (r.top - h.top) / z, r.width / z, r.height / z];
}

/**
 * Putar reveal bertahap untuk `ids` (node baru satu atau beberapa execute) yang ada di board `host` (shadow root dari
 * `mountLive`). Akar baru dipecah menjadi unit (`revealUnits`), unit masuk berurutan dari atas (urutan dokumen) dengan
 * opacity + naik + blur; wadah yang dipecah hanya fade opacity. Reveal sebelumnya di board yang sama diselesaikan
 * dulu. Wilayah cukup tinggi → jeda tiap unit mengikuti garis build yang turun (spec-agent-scan-build) dan garisnya
 * dikembalikan untuk digambar; selain itu jeda per indeks. Reduced motion → tidak ada animasi.
 */
export function animateReveal(host: HTMLElement, ids: readonly string[], reduced: boolean): BuildSweep | undefined {
  const root = host.shadowRoot;
  if (reduced || !root || !ids.length) return undefined;
  const els = new Map<string, HTMLElement>();
  for (const id of ids) {
    const el = root.querySelector<HTMLElement>(NODE_SELECTOR(id));
    if (el && typeof el.animate === 'function') els.set(id, el);
  }
  if (!els.size) return undefined;
  // Urutan dokumen (bukan urutan `created`): unit atas masuk lebih dulu.
  const present = [...root.querySelectorAll<HTMLElement>(`[${ID_ATTR}]`)].map((el) => el.getAttribute(ID_ATTR)!).filter((id) => els.has(id));
  const roots = topmost(present, (id) => {
    const el = els.get(id) ?? root.querySelector(NODE_SELECTOR(id));
    return el ? domParentId(el) : undefined;
  }).map((id) => els.get(id)!);
  const sizes = new Map<Element, number>();
  const size = (el: Element) => sizes.get(el) ?? sizes.set(el, el.querySelectorAll(`[${ID_ATTR}]`).length).get(el)!;
  const kidsOf = new Map<Element, Element[]>();
  const kids = (el: Element) => kidsOf.get(el) ?? kidsOf.set(el, nodeKids(el)).get(el)!;
  const { units, shells } = revealUnits<Element>(roots, kids, size);
  finishReveal(host);
  const { step, duration } = revealSchedule(units.length);
  // Diukur sebelum animasi dimulai (posisi akhir, tanpa geseran naik).
  const boxes = units.map((el) => boxIn(host, el));
  const region = unionBox(boxes);
  const sweep: BuildSweep | undefined = units.length > 1 && region && region[3] >= BUILD_MIN_HEIGHT ? { rect: region, ms: buildSweepMs(region[3]) } : undefined;
  const delays = boxes.map((b, i) => (sweep ? buildDelay(b, sweep.rect, sweep.ms) : i * step));
  const anims: Animation[] = [];
  for (const { node, first } of shells) {
    const opacity = getComputedStyle(node).opacity || '1';
    anims.push(node.animate([{ opacity: 0 }, { opacity }], { duration: REVEAL_SHELL_MS, easing: FADE_EASING, delay: delays[first] ?? 0, fill: 'backwards' }));
  }
  units.forEach((el, i) => {
    const cs = getComputedStyle(el);
    const opacity = cs.opacity || '1';
    // Filter milik node (mis. blur/drop-shadow dari dokumen) tidak ditimpa: tanpa blur masuk untuk elemen itu.
    const ownFilter = cs.filter && cs.filter !== 'none';
    const from: Keyframe = { opacity: 0, translate: `0 ${FADE_RISE_PX}px`, ...(ownFilter ? {} : { filter: `blur(${FADE_BLUR_PX}px)` }) };
    const to: Keyframe = { opacity, translate: '0 0', ...(ownFilter ? {} : { filter: 'blur(0px)' }) };
    anims.push(el.animate([from, to], { duration, easing: FADE_EASING, delay: delays[i]!, fill: 'backwards' }));
  });
  running.set(host, anims);
  return sweep;
}
