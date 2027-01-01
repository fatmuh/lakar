// Animasi per-layer (v17): keyframes bertipe level dokumen, entri animasi node, preset immutable,
// dan pemindaian referensi. Murni: tanpa IO; kompilasi CSS/evaluasi poster ada di @lakar/render.
import { z } from 'zod';
import { visitStored } from './component-issues.js';
import { LakarError } from './errors.js';

export const KEYFRAME_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** v26: 512 (impor halaman web membawa banyak gerakan); sebelumnya 128. */
export const KEYFRAMES_MAX = 512;
export const KEYFRAME_STEPS_MAX = 100;
/** v26: 16; sebelumnya 8. */
export const LAYER_ANIMATIONS_MAX = 16;
export const ANIMATION_TIME_MAX = 600_000;
export const ANIMATION_STEPS_MAX = 1000;
export const ANIMATION_ITERATIONS_MAX = 1000;

/** Nama keyframes: referensi stabil sekaligus label agent-facing (slug-safe untuk nama CSS). */
export const KeyframeName = z.string().regex(KEYFRAME_NAME_PATTERN, `nama keyframes harus cocok ${KEYFRAME_NAME_PATTERN.source}`);
export type KeyframeName = z.infer<typeof KeyframeName>;

const Finite = z.number().finite();

/** Rotasi sumbu 3D + sudut (derajat). Vektor nol tidak punya arah putar. */
export const RotateAxisAngle = z
  .object({ x: Finite, y: Finite, z: Finite, angle: Finite })
  .strict()
  .refine((r) => r.x !== 0 || r.y !== 0 || r.z !== 0, { message: 'rotate 3D: vektor sumbu tidak boleh [0,0,0]' });
export type RotateAxisAngle = z.infer<typeof RotateAxisAngle>;

const NonNegative = Finite.min(0);
/** Warna keyframe: hex saja (keyframes dipakai bersama semua mode tema, jadi token tidak bisa di-resolve di sini). */
const KeyframeColor = z.string().regex(/^#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?$/, 'warna harus #RRGGBB atau #RRGGBBAA');
/** Angka = px, `{pct}` = pecahan kotak; sama dengan `BoxLength` di nodes.ts. */
const Length = z.union([Finite, z.object({ pct: Finite }).strict()]);
const KeyframeShadow = z.object({ type: z.enum(['drop', 'inner']).optional(), x: Finite, y: Finite, blur: NonNegative, spread: Finite.optional(), color: KeyframeColor }).strict();

/** Properti yang dapat dianimasikan, semuanya bertipe (tanpa CSS mentah). Baris v26 ditandai di bawah. */
export const KeyframeProps = z
  .object({
    opacity: z.number().finite().min(0).max(1).optional(),
    /** Translasi px `[x,y]` (bukan persen/unit string). */
    translate: z.tuple([Finite, Finite]).optional(),
    /** Angka = derajat sumbu z; objek = sumbu 3D + derajat. */
    rotate: z.union([Finite, RotateAxisAngle]).optional(),
    /** Faktor seragam atau `[x,y]`; boleh 0/negatif untuk flip matematis. */
    scale: z.union([Finite, z.tuple([Finite, Finite])]).optional(),
    // --- v26 (spec-import-exact) ---
    /** Derajat `[x,y]`. */
    skew: z.tuple([Finite, Finite]).optional(),
    /** Transform penuh (`matrix()`/`matrix3d()`) untuk gerak yang tidak terurai; dikomposisi sesudah transform statis node. */
    matrix: z.union([z.tuple([Finite, Finite, Finite, Finite, Finite, Finite]), z.array(Finite).length(16)]).optional(),
    /** Filter node; 1 = tanpa perubahan (`grayscale`: 0). */
    blur: NonNegative.optional(),
    brightness: NonNegative.optional(),
    contrast: NonNegative.optional(),
    saturate: NonNegative.optional(),
    grayscale: NonNegative.optional(),
    hueRotate: Finite.optional(),
    /** Warna isi: latar kotak/bentuk. */
    fill: KeyframeColor.optional(),
    /** Warna huruf atau ikon. */
    color: KeyframeColor.optional(),
    strokeColor: KeyframeColor.optional(),
    /** Menggantikan seluruh `shadows` node; `[]` = tanpa bayangan. */
    shadows: z.array(KeyframeShadow).max(8).optional(),
    radius: z.union([NonNegative, z.tuple([NonNegative, NonNegative, NonNegative, NonNegative])]).optional(),
    /** Ukuran px; memengaruhi tata letak saudaranya. */
    width: NonNegative.optional(),
    height: NonNegative.optional(),
    /** Potongan tepi `[atas, kanan, bawah, kiri]` (CSS clip-path inset). */
    clip: z.tuple([Length, Length, Length, Length]).optional(),
    /** Pecahan ukuran font, sama dengan `letterSpacing` teks. */
    letterSpacing: Finite.optional(),
    /** Bagian garis path yang tampil `[awal, akhir]` 0–1 (garis yang menggambar dirinya). */
    trim: z.tuple([Finite.min(0).max(1), Finite.min(0).max(1)]).optional(),
    /** Posisi lapisan fill teratas (kilau yang bergerak). */
    fillPosition: z.tuple([Length, Length]).optional(),
  })
  .strict()
  .refine((p) => Object.keys(p).length > 0, { message: 'step keyframes harus berisi minimal satu properti animasi' });
export type KeyframeProps = z.infer<typeof KeyframeProps>;


const CubicBezier = z
  .object({ cubicBezier: z.tuple([Finite, Finite, Finite, Finite]) })
  .strict()
  .superRefine((e, ctx) => {
    const [x1, , x2] = e.cubicBezier;
    if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) {
      ctx.addIssue({ code: 'custom', path: ['cubicBezier'], message: 'cubicBezier: komponen x pertama dan ketiga harus dalam 0..1' });
    }
  });

const StepsEasing = z.object({ steps: z.number().int().min(1).max(ANIMATION_STEPS_MAX), position: z.enum(['start', 'end']).optional() }).strict();

/** Easing bertipe (bukan string CSS bebas). */
export const AnimationEasing = z.union([
  z.enum(['linear', 'easeIn', 'easeOut', 'easeInOut', 'easeInBack', 'easeOutBack', 'easeInOutBack']),
  CubicBezier,
  StepsEasing,
]);
export type AnimationEasing = z.infer<typeof AnimationEasing>;

/** `easing` (v26) = gerak dari langkah ini ke langkah berikutnya; tanpa nilai memakai `easing` animasinya. */
export const KeyframeStep = z.object({ offset: z.number().finite().min(0).max(1), props: KeyframeProps, easing: AnimationEasing.optional() }).strict();
export type KeyframeStep = z.infer<typeof KeyframeStep>;

/** Definisi keyframes bersama. Offset wajib urut naik ketat; 0/1 boleh tidak ada (semantik CSS). */
export const KeyframesDef = z
  .object({ steps: z.array(KeyframeStep).min(1).max(KEYFRAME_STEPS_MAX) })
  .strict()
  .superRefine((def, ctx) => {
    let prev = -1;
    def.steps.forEach((s, i) => {
      if (s.offset <= prev) ctx.addIssue({ code: 'custom', path: ['steps', i, 'offset'], message: 'offset keyframes harus urut naik ketat tanpa duplikat' });
      prev = s.offset;
    });
  });
export type KeyframesDef = z.infer<typeof KeyframesDef>;

/** Tabel keyframes level dokumen; objek root membuat nama unik. */
export const KeyframesTable = z.record(KeyframeName, KeyframesDef).superRefine((table, ctx) => {
  if (Object.keys(table).length > KEYFRAMES_MAX) ctx.addIssue({ code: 'custom', message: `keyframes maks ${KEYFRAMES_MAX} definisi per dokumen` });
});
export type KeyframesTable = z.infer<typeof KeyframesTable>;

export const ANIMATION_PRESET_IDS = ['fade', 'slide-up', 'slide-down', 'slide-left', 'slide-right', 'scale', 'spin', 'float', 'pulse', 'shake', 'flip3d', 'tilt3d'] as const;
export const AnimationPresetId = z.enum(ANIMATION_PRESET_IDS);
export type AnimationPresetId = z.infer<typeof AnimationPresetId>;

export const AnimationDirection = z.enum(['normal', 'reverse', 'alternate', 'alternate-reverse']);
export type AnimationDirection = z.infer<typeof AnimationDirection>;
export const AnimationFillMode = z.enum(['none', 'forwards', 'backwards', 'both']);
export type AnimationFillMode = z.infer<typeof AnimationFillMode>;
/**
 * v26: `scroll` = progres mengikuti gulir (`scroll`), `pointer` = progres mengikuti kursor (`pointer`); keduanya tidak
 * memakai waktu, jadi `durationMs`/`delayMs`/`iterations` diabaikan.
 */
export const AnimationTrigger = z.enum(['load', 'hover', 'inView', 'prototype', 'scroll', 'pointer']);
export type AnimationTrigger = z.infer<typeof AnimationTrigger>;

/**
 * Pemetaan gulir (v26). `view`: `range` pecahan perjalanan layer melewati layar (0 = tepi atasnya masuk dari bawah,
 * 1 = tepi bawahnya keluar di atas). `page`: `range` px gulir dari atas halaman. `smoothMs` = kelambatan mengejar.
 */
export const AnimationScroll = z
  .object({ source: z.enum(['view', 'page']).optional(), range: z.tuple([Finite, Finite]).optional(), smoothMs: NonNegative.max(5000).optional() })
  .strict();
export type AnimationScroll = z.infer<typeof AnimationScroll>;
/** Pemetaan kursor (v26): keyframes 0→1 sepanjang `axis` dari tepi awal ke tepi akhir `area`; di luar area kembali ke 0.5. */
export const AnimationPointer = z.object({ axis: z.enum(['x', 'y']), area: z.enum(['self', 'board']).optional(), smoothMs: NonNegative.max(5000).optional() }).strict();
export type AnimationPointer = z.infer<typeof AnimationPointer>;
/** Jarak leluhur pemicu hover. */
export const HOVER_UP_MAX = 32;

/**
 * Satu animasi pada node. `perspective` = kedalaman px untuk rotate 3D (dipetakan compiler tanpa menimpa
 * transform statis); nilai lain mengikuti default compiler bila tidak diisi.
 */
export const LayerAnimation = z
  .object({
    keyframesRef: KeyframeName.optional(),
    presetId: AnimationPresetId.optional(),
    durationMs: z.number().int().min(1).max(ANIMATION_TIME_MAX).optional(),
    delayMs: z.number().int().min(0).max(ANIMATION_TIME_MAX).optional(),
    easing: AnimationEasing.optional(),
    iterations: z.union([z.number().finite().min(0.01).max(ANIMATION_ITERATIONS_MAX), z.literal('infinite')]).optional(),
    direction: AnimationDirection.optional(),
    fillMode: AnimationFillMode.optional(),
    trigger: AnimationTrigger.optional(),
    posterTimeMs: z.number().finite().min(0).max(ANIMATION_TIME_MAX).optional(),
    /** Kedalaman perspektif px untuk rotasi 3D; harus positif agar matriks proyeksi terdefinisi. */
    perspective: z.number().finite().positive().optional(),
    /** v26, hover: kembali mulus ke keadaan semula saat kursor pergi (CSS transition), memakai langkah terakhir keyframes. */
    revert: z.boolean().optional(),
    /** v26, hover: pemicunya leluhur ke-n (1 = parent), mis. ikon yang bergerak saat kartunya di-hover. */
    hoverUp: z.number().int().min(1).max(HOVER_UP_MAX).optional(),
    /** v26: hanya bersama trigger `scroll` / `pointer`. */
    scroll: AnimationScroll.optional(),
    pointer: AnimationPointer.optional(),
    /** v26: `add` = ditambahkan ke animasi lain pada properti yang sama (gerak kursor sumbu x + y). */
    composition: z.enum(['replace', 'add']).optional(),
    /** v26: titik tumpu rotate/scale/skew; default tengah. */
    origin: z.tuple([Length, Length]).optional(),
  })
  .strict()
  .superRefine((a, ctx) => {
    if (a.scroll && a.trigger !== 'scroll') ctx.addIssue({ code: 'custom', path: ['scroll'], message: 'scroll hanya untuk trigger "scroll"' });
    if (a.pointer && a.trigger !== 'pointer') ctx.addIssue({ code: 'custom', path: ['pointer'], message: 'pointer hanya untuk trigger "pointer"' });
    if (a.trigger === 'pointer' && !a.pointer) ctx.addIssue({ code: 'custom', path: ['pointer'], message: 'trigger "pointer" butuh pointer {axis}' });
    if ((a.revert !== undefined || a.hoverUp !== undefined) && a.trigger !== 'hover') ctx.addIssue({ code: 'custom', message: 'revert dan hoverUp hanya untuk trigger "hover"' });
    const refs = Number(a.keyframesRef !== undefined) + Number(a.presetId !== undefined);
    if (refs !== 1) ctx.addIssue({ code: 'custom', message: 'animasi harus memakai tepat satu dari keyframesRef atau presetId' });
  });
export type LayerAnimation = z.infer<typeof LayerAnimation>;

/** Daftar animasi satu node (maksimum deterministik v1). */
export const LayerAnimations = z.array(LayerAnimation).max(LAYER_ANIMATIONS_MAX);
export type LayerAnimations = z.infer<typeof LayerAnimations>;

/** Definisi preset immutable: dokumen menyimpan id, bukan salinan langkahnya. */
export type AnimationPreset = {
  id: AnimationPresetId;
  label: string;
  durationMs: number;
  easing: AnimationEasing;
  iterations: number | 'infinite';
  direction: AnimationDirection;
  fillMode: AnimationFillMode;
  trigger: AnimationTrigger;
  perspective?: number;
  steps: readonly KeyframeStep[];
};

const axisY = (angle: number) => ({ x: 0, y: 1, z: 0, angle });
const tiltAxis = (angle: number) => ({ x: 0.7, y: -0.7, z: 0, angle });

/** Preset bawaan v17. Nilai yang sudah dirilis tidak boleh diubah artinya; perubahan besar memakai id baru. */
export const ANIMATION_PRESETS: Readonly<Record<AnimationPresetId, AnimationPreset>> = Object.freeze({
  fade: {
    id: 'fade',
    label: 'Fade',
    durationMs: 500,
    easing: 'easeOut',
    iterations: 1,
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { opacity: 0 } },
      { offset: 1, props: { opacity: 1 } },
    ],
  },
  'slide-up': {
    id: 'slide-up',
    label: 'Slide up',
    durationMs: 600,
    easing: 'easeOut',
    iterations: 1,
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { opacity: 0, translate: [0, 24] } },
      { offset: 1, props: { opacity: 1, translate: [0, 0] } },
    ],
  },
  'slide-down': {
    id: 'slide-down',
    label: 'Slide down',
    durationMs: 600,
    easing: 'easeOut',
    iterations: 1,
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { opacity: 0, translate: [0, -24] } },
      { offset: 1, props: { opacity: 1, translate: [0, 0] } },
    ],
  },
  'slide-left': {
    id: 'slide-left',
    label: 'Slide left',
    durationMs: 600,
    easing: 'easeOut',
    iterations: 1,
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { opacity: 0, translate: [24, 0] } },
      { offset: 1, props: { opacity: 1, translate: [0, 0] } },
    ],
  },
  'slide-right': {
    id: 'slide-right',
    label: 'Slide right',
    durationMs: 600,
    easing: 'easeOut',
    iterations: 1,
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { opacity: 0, translate: [-24, 0] } },
      { offset: 1, props: { opacity: 1, translate: [0, 0] } },
    ],
  },
  scale: {
    id: 'scale',
    label: 'Scale',
    durationMs: 600,
    easing: 'easeOutBack',
    iterations: 1,
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { opacity: 0, scale: 0.82 } },
      { offset: 1, props: { opacity: 1, scale: 1 } },
    ],
  },
  spin: {
    id: 'spin',
    label: 'Spin',
    durationMs: 1200,
    easing: 'linear',
    iterations: 'infinite',
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { rotate: 0 } },
      { offset: 1, props: { rotate: 360 } },
    ],
  },
  float: {
    id: 'float',
    label: 'Float',
    durationMs: 3000,
    easing: 'easeInOut',
    iterations: 'infinite',
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { translate: [0, 0] } },
      { offset: 0.5, props: { translate: [0, -8] } },
      { offset: 1, props: { translate: [0, 0] } },
    ],
  },
  pulse: {
    id: 'pulse',
    label: 'Pulse',
    durationMs: 1600,
    easing: 'easeInOut',
    iterations: 'infinite',
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { scale: 1 } },
      { offset: 0.5, props: { scale: 1.06 } },
      { offset: 1, props: { scale: 1 } },
    ],
  },
  shake: {
    id: 'shake',
    label: 'Shake',
    durationMs: 500,
    easing: 'easeInOut',
    iterations: 1,
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { translate: [0, 0] } },
      { offset: 0.1, props: { translate: [-8, 0] } },
      { offset: 0.2, props: { translate: [8, 0] } },
      { offset: 0.3, props: { translate: [-6, 0] } },
      { offset: 0.4, props: { translate: [6, 0] } },
      { offset: 0.5, props: { translate: [-4, 0] } },
      { offset: 0.6, props: { translate: [4, 0] } },
      { offset: 0.7, props: { translate: [-2, 0] } },
      { offset: 0.8, props: { translate: [2, 0] } },
      { offset: 1, props: { translate: [0, 0] } },
    ],
  },
  flip3d: {
    id: 'flip3d',
    label: 'Flip 3D',
    durationMs: 900,
    easing: 'easeInOut',
    iterations: 1,
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    perspective: 800,
    steps: [
      { offset: 0, props: { opacity: 0, rotate: axisY(90) } },
      { offset: 1, props: { opacity: 1, rotate: axisY(0) } },
    ],
  },
  tilt3d: {
    id: 'tilt3d',
    label: 'Tilt 3D',
    durationMs: 4000,
    easing: 'easeInOut',
    iterations: 'infinite',
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    perspective: 800,
    steps: [
      { offset: 0, props: { rotate: tiltAxis(0) } },
      { offset: 0.25, props: { rotate: tiltAxis(8) } },
      { offset: 0.5, props: { rotate: tiltAxis(0) } },
      { offset: 0.75, props: { rotate: tiltAxis(-8) } },
      { offset: 1, props: { rotate: tiltAxis(0) } },
    ],
  },
});

export type KeyframeUse = { name: string; path: (string | number)[]; nodeId?: string };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Semua referensi `keyframesRef` dalam satu nilai `animations` (toleran input mentah). */
function scanAnimations(value: unknown, path: (string | number)[], nodeId: string | undefined, out: KeyframeUse[]): void {
  if (!Array.isArray(value)) return;
  value.forEach((a, i) => {
    if (isObj(a) && typeof a.keyframesRef === 'string') out.push({ name: a.keyframesRef, path: [...path, i, 'keyframesRef'], ...(nodeId ? { nodeId } : {}) });
  });
}

/** Semua referensi keyframes custom di node tersimpan/board/slot/override instance (urut dokumen). */
export function findKeyframeUses(doc: unknown): KeyframeUse[] {
  const out: KeyframeUse[] = [];
  const scanNode = (node: Obj, path: (string | number)[]) => {
    const id = typeof node.id === 'string' ? node.id : undefined;
    scanAnimations(node.animations, [...path, 'animations'], id, out);
    if (isObj(node.overrides)) {
      for (const [key, patch] of Object.entries(node.overrides)) {
        if (isObj(patch)) scanAnimations(patch.animations, [...path, 'overrides', key, 'animations'], id, out);
      }
    }
  };
  if (isObj(doc) && Array.isArray(doc.pages)) {
    doc.pages.forEach((p, pi) => {
      if (!isObj(p) || !Array.isArray(p.children)) return;
      p.children.forEach((b, bi) => {
        if (isObj(b)) scanNode(b, ['pages', pi, 'children', bi]);
      });
    });
  }
  visitStored(doc, ({ node, path }) => scanNode(node, path));
  return out;
}

/** Validasi referensi keyframes sebelum ekspansi/resolusi; nama hilang → KEYFRAME_UNKNOWN. */
export function assertKeyframesKnown(doc: unknown): void {
  const table = isObj(doc) && isObj(doc.keyframes) ? doc.keyframes : {};
  const unknown = [...new Set(findKeyframeUses(doc).filter((u) => !Object.hasOwn(table, u.name)).map((u) => u.name))];
  if (!unknown.length) return;
  throw new LakarError('KEYFRAME_UNKNOWN', `keyframes tidak dikenal: ${unknown.join(', ')}`, {
    hint: 'definisikan keyframes itu dengan setKeyframes, atau hapus/ganti keyframesRef pada animations node',
  });
}

/**
 * Ganti setiap properti `keyframesRef` bernilai `from` di dalam JSON (in place). Mengembalikan jumlah referensi
 * yang ditulis ulang; dipakai rename atomically dan paste lintas dokumen.
 */
export function renameKeyframeRefs(value: unknown, from: string, to: string): number {
  if (Array.isArray(value)) return value.reduce<number>((n, v) => n + renameKeyframeRefs(v, from, to), 0);
  if (!isObj(value)) return 0;
  let n = 0;
  for (const [k, v] of Object.entries(value)) {
    if (k === 'keyframesRef' && v === from) {
      value[k] = to;
      n++;
    } else n += renameKeyframeRefs(v, from, to);
  }
  return n;
}
