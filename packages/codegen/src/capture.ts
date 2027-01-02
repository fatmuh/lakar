// Lakar Capture clipboard format (spec-browser-capture): a page read by the browser extension → paste into Lakar.
// The clipboard holds text/html `<span data-lakar-capture="…" data-mode="…">`; its value is the `CaptureData` JSON,
// gzipped, then base64. The extension writes it, the viewer only recognizes it, the daemon opens and validates it
// (`daemon/src/paste/capture.ts`). Pure, no IO: each side does its own gzip.
import type { SnapElement, SnapNode, SnapStyle } from './html-snapshot.js';

export const CAPTURE_VERSION = 1;
export const CAPTURE_ATTR = 'data-lakar-capture';
/** Prefix of image references inside a capture: `capture:0` points to `images[0]`. */
export const CAPTURE_IMAGE = 'capture:';
/** Maximum base64 length of one capture; the same as the daemon's image paste limit. */
export const CAPTURE_CONTENT_MAX = 28_000_000;
/** JSON size after unzipping (gzip bomb guard). */
export const CAPTURE_JSON_MAX = 96 * 1024 * 1024;

export type CaptureMode = 'page' | 'element';
export type CaptureImage = { src: string; /** Replacement PNG when an SVG `src` cannot become a complete vector. */ raster?: string; /** Natural size (CSS px) before downscaling. */ size?: [width: number, height: number] };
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
/**
 * What the page's controls do (plan-import-clicks), in the terms of switches and state looks. Elements are named by
 * `SnapElement.spot`, in `body` as well as in `added`.
 */
export type CaptureLook = {
  on: string;
  /** Keyframe values relative to the page as it was read. */
  props?: Record<string, unknown>;
  /** How far it moved against the element around it, px. */
  move?: [x: number, y: number];
  /** It moved by itself, not because the content around it did. */
  own?: true;
  /** Size it has now, px. */
  size?: [width: number, height: number];
  hidden?: true;
  durationMs?: number;
  delayMs?: number;
  easing?: unknown;
};
/** `adds`: indexes into `added` of the content that only shows here. The first state is the page as it was read. */
export type CaptureState = { name: string; looks: CaptureLook[]; adds: number[] };
export type CaptureSwitch = { name: string; kind: 'slides' | 'tabs' | 'open'; states: CaptureState[]; loop?: true; autoMs?: number };
/** Content that is not on the page as it was read. Its boxes are where it shows, on the page. The times say how it appears. */
export type CaptureAdded = {
  parent: string;
  /** In the flow of `parent`, before this element (nothing: at the end); otherwise it floats. */
  flow?: true;
  before?: string;
  /** It stands in for `before`, which is hidden meanwhile. */
  instead?: true;
  /** In the flow: space above it and below it. */
  space?: [above: number, below: number];
  durationMs?: number;
  delayMs?: number;
  easing?: unknown;
  body: SnapElement;
};
/** `back`: in state `to`, the same control goes to this state instead (it closes what it opened). */
export type CaptureControl = { on: string; switch: number; to?: number; back?: number; step?: 'next' | 'previous' };
/** A link to a place on this page (`to`) or to another page (`url`). */
export type CaptureLink = { on: string; to?: string; url?: string };
/**
 * Why a control of the page does nothing on the board. Captures carry the key; the words are written here, never by the
 * page that was read.
 */
export const CLICK_REASONS = {
  acts: 'it could do something outside the page, so it was not clicked',
  form: 'it belongs to a form, so it was not clicked',
  consent: 'it answers a cookie or privacy question, so it was not clicked',
  address: 'it opens something other than a web page, so it was not clicked',
  unsure: 'the page does not say what it does, so it was not clicked',
  time: 'there was no time left',
  scripts: 'it needs the scripts of the site, which did not run during this import',
  count: 'more controls than Lakar tries on one page',
  left: 'it opens another page or window',
  error: 'the page showed an error when it was clicked',
  loads: 'it loads its content from the site',
  large: 'what it opens is too large',
  many: 'all controls together open more than one import can hold',
  wide: 'it changes too much of the page at once',
  gone: 'it replaces the whole page, so nothing after it was tried',
  rule: 'what it does follows no rule Lakar can keep',
  text: 'it is a link inside a longer text',
  ends: 'its address could sign someone out or delete something',
  secret: 'its address only works with a secret in it',
  custom: 'it is part of a web component, which would notice being read',
  stopped: 'the page stopped answering when they were tried',
  size: 'the page and what its controls do are too large together',
} as const;
export type ClickReason = keyof typeof CLICK_REASONS;
export type ClickSkipped = { name: string; reason: ClickReason; count: number };
/** What one capture may say about controls; the page side keeps to it, the daemon enforces it. */
export const CLICKS_MAX = { pieces: 200, looks: 1000, controls: 2000, links: 2000, skipped: 200 } as const;

export type CaptureClicks = {
  switches: CaptureSwitch[];
  added: CaptureAdded[];
  /** Like `CaptureData.base` and `images`, for `added`. */
  base: SnapStyle;
  images: CaptureImage[];
  controls: CaptureControl[];
  links: CaptureLink[];
  skipped: ClickSkipped[];
};
export type CaptureData = {
  v: typeof CAPTURE_VERSION;
  mode: CaptureMode;
  url: string;
  title: string;
  /** Width of the window's content area when captured, and the page height. */
  width: number;
  height: number;
  /** Color behind the content: the page background, or the nearest background behind the element. */
  background?: string;
  /** The most common style values; elements only store what differs. */
  base: SnapStyle;
  body: SnapElement;
  scripts: number;
  truncated: boolean;
  images: CaptureImage[];
  /** Number of images the browser could not read. */
  missing: number;
  /** Site fonts. Older Lakar versions ignore this field, so the version stays 1. */
  fonts?: CaptureFonts;
  /** The user's choice, with what was recorded for it. Older Lakar versions ignore both and give the still page. */
  motion?: MotionMode;
  recording?: CaptureRecording;
  /** With `motion`: what the controls do. Older Lakar versions ignore it. */
  clicks?: CaptureClicks;
};

const isEl = (n: SnapNode): n is SnapElement => n.k === 'el';
const walk = (n: SnapElement, f: (e: SnapElement) => void): void => {
  f(n);
  for (const c of n.children) if (isEl(c)) walk(c, f);
};

/** Moves the most frequent style values to `base` and drops empty declared values (mutates `body`). */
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

/** Clipboard HTML. Its text shows when pasted into an older Lakar that does not know captures. */
export const captureHtml = (payload: string, mode: CaptureMode, note: string): string => `<span ${CAPTURE_ATTR}="${payload}" data-mode="${mode}">${escapeHtml(note)}</span>`;

/** The capture in clipboard HTML (the browser/OS may wrap it); otherwise undefined. */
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
