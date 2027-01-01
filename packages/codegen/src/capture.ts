// Format clipboard Lakar Capture (spec-browser-capture): halaman yang dibaca ekstensi browser → tempel di Lakar.
// Clipboard memuat text/html `<span data-lakar-capture="…" data-mode="…">`; isinya JSON `CaptureData` yang di-gzip lalu
// base64. Ekstensi menulis, viewer hanya mengenali, daemon membuka dan memvalidasi (`daemon/src/paste/capture.ts`).
// Murni tanpa IO: gzip dikerjakan masing-masing pihak.
import type { SnapElement, SnapNode, SnapStyle } from './html-snapshot.js';

export const CAPTURE_VERSION = 1;
export const CAPTURE_ATTR = 'data-lakar-capture';
/** Awalan rujukan gambar di dalam capture: `capture:0` menunjuk `images[0]`. */
export const CAPTURE_IMAGE = 'capture:';
/** Panjang base64 maksimum satu capture; sama dengan batas paste gambar daemon. */
export const CAPTURE_CONTENT_MAX = 28_000_000;
/** Ukuran JSON sesudah dibuka (penjaga bom gzip). */
export const CAPTURE_JSON_MAX = 96 * 1024 * 1024;

export type CaptureMode = 'page' | 'element';
export type CaptureImage = { src: string; /** PNG pengganti bila `src` SVG tidak bisa menjadi vektor utuh. */ raster?: string; /** Natural size (CSS px) before downscaling. */ size?: [width: number, height: number] };
/** One `@font-face` the page uses. Descriptors as written in CSS; metric overrides as fractions. */
export type CaptureFont = {
  family: string;
  /** `400` or a range like `200 800`. */
  weight: string;
  style: string;
  range?: string;
  ascent?: number;
  descent?: number;
  gap?: number;
  size?: number;
  /** Index into `files`; without a file, `local` lists the system fonts it points to. */
  file?: number;
  local?: string[];
};
export type CaptureFonts = {
  faces: CaptureFont[];
  /** Base64 font files. */
  files: string[];
  /** Families without `@font-face` (lower case) → installed on the computer that read the page. */
  system: Record<string, boolean>;
  /** Families whose file failed to load. */
  failed: string[];
};
/** What an import keeps of a page's motion: nothing, one board that plays, or a still and a playing one side by side. */
export const MOTION_MODES = ['static', 'playable', 'both'] as const;
export type MotionMode = (typeof MOTION_MODES)[number];
/** One recorded animation, in the terms of `LayerAnimation`. Values are relative to the pose the page was read in. */
export type CaptureAnimation = {
  /** Element (`SnapElement.ref`, or an element inside its `<svg>`). */
  ref: string;
  /** `exact` = copied from a declaration; `near` = measured, within tolerance; `rough` = measured, further off. */
  how: 'exact' | 'near' | 'rough';
  trigger: 'load' | 'hover' | 'inView' | 'scroll' | 'pointer';
  steps: { offset: number; props: Record<string, unknown>; easing?: unknown }[];
  durationMs?: number;
  delayMs?: number;
  easing?: unknown;
  iterations?: number | 'infinite';
  direction?: string;
  fillMode?: string;
  posterTimeMs?: number;
  revert?: boolean;
  /** Hover: the element the pointer is on, then the elements around it, in case it did not become a layer. */
  from?: string[];
  scroll?: { source: 'view' | 'page'; range: [number, number]; smoothMs?: number };
  pointer?: { axis: 'x' | 'y'; area: 'self' | 'board'; smoothMs?: number };
  composition?: 'add';
  origin?: [number, number];
};
export type CaptureSkipped = { name: string; reason: string; count: number };
export type CaptureRecording = {
  /** Most visible motion first. */
  animations: CaptureAnimation[];
  skipped: CaptureSkipped[];
  /** Drawings that keep moving: a still picture stands in for them. */
  live: { ref: string; kind: 'canvas' | 'webgl' | 'video' }[];
};
export type CaptureData = {
  v: typeof CAPTURE_VERSION;
  mode: CaptureMode;
  url: string;
  title: string;
  /** Lebar area isi jendela saat diambil, dan tinggi halaman. */
  width: number;
  height: number;
  /** Warna di belakang isi: latar halaman, atau latar terdekat di belakang elemen. */
  background?: string;
  /** Nilai gaya paling umum; elemen hanya menyimpan yang berbeda. */
  base: SnapStyle;
  body: SnapElement;
  scripts: number;
  truncated: boolean;
  images: CaptureImage[];
  /** Jumlah gambar yang tidak bisa dibaca browser. */
  missing: number;
  /** Site fonts. Older Lakar versions ignore this field, so the version stays 1. */
  fonts?: CaptureFonts;
  /** The user's choice, with what was recorded for it. Older Lakar versions ignore both and give the still page. */
  motion?: MotionMode;
  recording?: CaptureRecording;
};

const isEl = (n: SnapNode): n is SnapElement => n.k === 'el';
const walk = (n: SnapElement, f: (e: SnapElement) => void): void => {
  f(n);
  for (const c of n.children) if (isEl(c)) walk(c, f);
};

/** Pindahkan nilai gaya terbanyak ke `base` dan buang nilai tertulis yang kosong (mutasi `body`). */
export function packStyles(body: SnapElement): SnapStyle {
  const counts = new Map<string, Map<string, number>>();
  walk(body, (e) => {
    for (const [k, v] of Object.entries(e.style)) {
      const m = counts.get(k) ?? new Map<string, number>();
      m.set(v, (m.get(v) ?? 0) + 1);
      counts.set(k, m);
    }
  });
  const base: SnapStyle = {};
  for (const [k, m] of counts) base[k] = [...m].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  walk(body, (e) => {
    e.style = Object.fromEntries(Object.entries(e.style).filter(([k, v]) => base[k] !== v));
    e.spec = Object.fromEntries(Object.entries(e.spec).filter(([, v]) => v && v !== 'auto' && v !== 'none'));
  });
  return base;
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** HTML clipboard. Teksnya tampil bila ditempel ke Lakar lama yang belum mengenal capture. */
export const captureHtml = (payload: string, mode: CaptureMode, note: string): string => `<span ${CAPTURE_ATTR}="${payload}" data-mode="${mode}">${escapeHtml(note)}</span>`;

/** Capture di HTML clipboard (browser/OS boleh membungkusnya); selain itu undefined. */
export function readCapture(html: string | undefined): { payload: string; mode: CaptureMode } | undefined {
  const at = html?.indexOf(`${CAPTURE_ATTR}="`) ?? -1;
  if (!html || at < 0) return undefined;
  const from = at + CAPTURE_ATTR.length + 2;
  const to = html.indexOf('"', from);
  if (to <= from) return undefined;
  const payload = html.slice(from, to);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload.slice(0, 64)) && payload.length > 64) return undefined;
  const tagEnd = html.indexOf('>', to);
  return { payload, mode: /data-mode="?page/.test(html.slice(Math.max(0, at - 200), at) + html.slice(to, tagEnd < 0 ? to + 200 : tagEnd)) ? 'page' : 'element' };
}
