/// <reference lib="dom" />
// Kompilasi model animasi bertipe (v17) menjadi CSS murni. Nilai keyframes tidak pernah berupa CSS mentah;
// properti individual translate/rotate/scale dipakai agar transform statis Lakar tetap utuh.
import type { AnyNode, KeyframeStep, KeyframesDef, LayerAnimation } from '@lakar/schema';

export type AnimationCompileMode = 'canvas' | 'present' | 'static' | 'measure';
export type PresetDef = { steps: readonly KeyframeStep[]; durationMs?: number; perspective?: number };
export type PresetTable = Readonly<Record<string, PresetDef>>;
export type ResolvedAnimation = {
  keyframesName: string;
  steps: readonly KeyframeStep[];
  durationMs: number;
  delayMs: number;
  easing: NonNullable<LayerAnimation['easing']>;
  iterations: number | 'infinite';
  direction: NonNullable<LayerAnimation['direction']>;
  fillMode: NonNullable<LayerAnimation['fillMode']>;
  trigger: NonNullable<LayerAnimation['trigger']>;
  posterTimeMs?: number;
  perspective?: number;
};

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const ident = (s: string) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return `lk-${s.replace(/[^A-Za-z0-9_-]/g, '-')}-${h.toString(36)}`;
};
const cssName = (keyframesName: string) => {
  const raw = keyframesName.startsWith('preset-') ? `lakar-${keyframesName}` : `lakar-kf-${keyframesName}`;
  return raw.replace(/[^A-Za-z0-9_-]/g, '-');
};
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** Satukan definisi custom/preset dengan default v17. Keyframes custom menang atas nama yang sama. */
export function resolveAnimation(a: LayerAnimation, keyframes: Readonly<Record<string, KeyframesDef>> | undefined, presets: PresetTable): ResolvedAnimation | undefined {
  const preset = a.presetId ? presets[a.presetId] : undefined;
  const custom = a.keyframesRef ? keyframes?.[a.keyframesRef] : undefined;
  const def = custom ?? preset;
  if (!def || !def.steps.length) return undefined;
  return {
    keyframesName: a.keyframesRef ?? `preset-${a.presetId}`,
    steps: def.steps,
    durationMs: a.durationMs ?? preset?.durationMs ?? 600,
    delayMs: a.delayMs ?? 0,
    easing: a.easing ?? 'easeOut',
    iterations: a.iterations ?? 1,
    direction: a.direction ?? 'normal',
    fillMode: a.fillMode ?? 'both',
    trigger: a.trigger ?? 'load',
    ...(a.posterTimeMs !== undefined ? { posterTimeMs: a.posterTimeMs } : {}),
    ...(a.perspective !== undefined ? { perspective: a.perspective } : finite(preset?.perspective) ? { perspective: preset.perspective } : {}),
  };
}

/** Waktu poster: eksplisit > akhir animasi finite > akhir loop pertama infinite. */
export function animationPosterTime(a: Pick<ResolvedAnimation, 'delayMs' | 'durationMs' | 'iterations' | 'posterTimeMs'>): number {
  if (finite(a.posterTimeMs)) return a.posterTimeMs;
  const n = a.iterations === 'infinite' ? 1 : Math.max(1, a.iterations);
  return a.delayMs + a.durationMs * n;
}

function easingCss(e: ResolvedAnimation['easing']): string {
  if (typeof e === 'string') {
    const named: Record<string, string> = {
      linear: 'linear',
      easeIn: 'cubic-bezier(0.42,0,1,1)',
      easeOut: 'cubic-bezier(0,0,0.58,1)',
      easeInOut: 'cubic-bezier(0.42,0,0.58,1)',
      easeInBack: 'cubic-bezier(0.36,0,0.66,-0.56)',
      easeOutBack: 'cubic-bezier(0.34,1.56,0.64,1)',
      easeInOutBack: 'cubic-bezier(0.68,-0.6,0.32,1.6)',
    };
    return named[e] ?? 'cubic-bezier(0,0,0.58,1)';
  }
  if ('cubicBezier' in e) return `cubic-bezier(${e.cubicBezier.join(',')})`;
  return `steps(${e.steps}${e.position ? `,jump-${e.position}` : ''})`;
}

function rotateCss(v: number | { x: number; y: number; z: number; angle: number }): string {
  return typeof v === 'number' ? `${v}deg` : `${v.x} ${v.y} ${v.z} ${v.angle}deg`;
}
function stepPropsCss(props: KeyframeStep['props']): string[] {
  const out: string[] = [];
  if (finite(props.opacity)) out.push(`opacity:${props.opacity}`);
  if (props.translate !== undefined) out.push(`translate:${props.translate[0]}px ${props.translate[1]}px`);
  if (props.rotate !== undefined) out.push(`rotate:${rotateCss(props.rotate)}`);
  if (props.scale !== undefined) {
    const v = Array.isArray(props.scale) ? props.scale : [props.scale, props.scale];
    out.push(`scale:${v[0]} ${v[1]}`);
  }
  return out;
}

const walk = function* (n: AnyNode): Generator<AnyNode> {
  yield n;
  for (const c of ('children' in n ? n.children : []) ?? []) yield* walk(c as AnyNode);
};

export type AnimationCompileOptions = {
  keyframes?: Readonly<Record<string, KeyframesDef>> | undefined;
  presets: PresetTable;
  mode: AnimationCompileMode;
  /** Seek global mode static; tanpa nilai ini tiap animasi memakai posterTime-nya sendiri. */
  timeMs?: number;
  /** Editor mem-pause trigger prototype; Present menjalankannya. */
  prototype?: boolean;
};

export type AnimationIndexEntry = { nodeId: string; animation: ResolvedAnimation; hash: string; order: number };
export type CompiledAnimations = {
  css: string;
  entries: AnimationIndexEntry[];
  nodes: Readonly<Record<string, readonly ResolvedAnimation[]>>;
};

/** Kompilasi satu board. Mode `measure` sengaja kosong agar geometri check/layout tetap geometri dasar. */
export function compileAnimationCss(board: AnyNode, opts: AnimationCompileOptions): CompiledAnimations {
  if (opts.mode === 'measure') return { css: '', entries: [], nodes: {} };
  const nodes: Record<string, ResolvedAnimation[]> = {};
  const entries: AnimationIndexEntry[] = [];
  const used = new Map<string, readonly KeyframeStep[]>();
  for (const n of walk(board)) {
    const list: ResolvedAnimation[] = [];
    for (const a of n.animations ?? []) {
      const r = resolveAnimation(a, opts.keyframes, opts.presets);
      if (!r) continue;
      const order = list.length;
      const hash = `${ident(n.id)}-${order}`;
      list.push(r);
      entries.push({ nodeId: n.id, animation: r, hash, order });
      used.set(r.keyframesName, r.steps);
    }
    if (list.length) nodes[n.id] = list;
  }
  if (!entries.length) return { css: '', entries: [], nodes };
  const chunks: string[] = [];
  for (const [name, steps] of [...used.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    chunks.push(`@keyframes ${cssName(name)}{${steps.map((s: KeyframeStep) => `${s.offset * 100}%{${stepPropsCss(s.props).join(';')}}`).join('')}}`);
  }
  const byNode = new Map<string, AnimationIndexEntry[]>();
  for (const e of entries) byNode.set(e.nodeId, [...(byNode.get(e.nodeId) ?? []), e]);
  for (const [nodeId, list] of byNode) {
    const sel = `[data-lakar-id="${esc(nodeId)}"]`;
    const prop = (f: (a: ResolvedAnimation, e: AnimationIndexEntry) => string) => list.map((e) => f(e.animation, e)).join(',');
    const delay = (a: ResolvedAnimation) => {
      const seek = opts.mode === 'static' ? (opts.timeMs ?? animationPosterTime(a)) : 0;
      return `${opts.mode === 'static' ? a.delayMs - seek : a.delayMs}ms`;
    };
    const rules: string[] = [];
    for (const e of list) rules.push(`--${e.hash}:${playState(e.animation, opts)}`);
    rules.push(`animation-name:${prop((a) => cssName(a.keyframesName))}`);
    rules.push(`animation-duration:${prop((a) => `${a.durationMs}ms`)}`);
    rules.push(`animation-delay:${prop(delay)}`);
    rules.push(`animation-timing-function:${prop((a) => easingCss(a.easing))}`);
    rules.push(`animation-iteration-count:${prop((a) => (a.iterations === 'infinite' ? 'infinite' : String(a.iterations)))}`);
    rules.push(`animation-direction:${prop((a) => a.direction)}`);
    rules.push(`animation-fill-mode:${prop((a) => a.fillMode)}`);
    rules.push(`animation-play-state:${list.map((e) => `var(--${e.hash})`).join(',')}`);
    chunks.push(`${sel}{${rules.join(';')}}`);
    for (const e of list) {
      if (e.animation.trigger === 'hover') chunks.push(`${sel}:hover{--${e.hash}:running}`);
      if (e.animation.trigger === 'inView') chunks.push(`${sel}[data-lakar-inview]{--${e.hash}:running}`);
    }
    if (opts.mode === 'static') chunks.push(`${sel}{animation-play-state:paused}`);
  }
  if (opts.mode === 'canvas' || opts.mode === 'present') {
    chunks.push('@media (prefers-reduced-motion:reduce){[data-lakar-id]{animation-play-state:paused!important}}');
  }
  return { css: chunks.join('\n'), entries, nodes };
}

function playState(a: ResolvedAnimation, opts: AnimationCompileOptions): string {
  if (opts.mode === 'static') return 'running';
  if (a.trigger === 'hover' || a.trigger === 'inView') return 'paused';
  if (a.trigger === 'prototype') return opts.mode === 'present' || opts.prototype ? 'running' : 'paused';
  return 'running';
}

// ---------------------------------------------------------------------------
// Evaluasi poster untuk SVG/export terbatas (bukan interpreter CSS lengkap, tetapi memodelkan timing/fill/direction).
// ---------------------------------------------------------------------------

type Pose = { opacity?: number; translate?: readonly [number, number]; rotate?: number | { x: number; y: number; z: number; angle: number }; scale?: number | readonly [number, number] };
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function cubicBezier(p1: number, p2: number, p3: number, p4: number, x: number): number {
  // Newton beberapa langkah lalu bisection fallback; cukup untuk easing CSS standar.
  const cx = 3 * p1, bx = 3 * (p3 - p1) - cx, ax = 1 - cx - bx;
  const cy = 3 * p2, by = 3 * (p4 - p2) - cy, ay = 1 - cy - by;
  const fx = (t: number) => ((ax * t + bx) * t + cx) * t;
  const fy = (t: number) => ((ay * t + by) * t + cy) * t;
  let t = clamp01(x);
  for (let i = 0; i < 6; i++) {
    const err = fx(t) - x;
    const der = (3 * ax * t + 2 * bx) * t + cx;
    if (Math.abs(err) < 1e-5 || Math.abs(der) < 1e-5) break;
    t = clamp01(t - err / der);
  }
  let lo = 0, hi = 1;
  for (let i = 0; i < 24 && Math.abs(fx(t) - x) > 1e-5; i++) {
    if (fx(t) < x) lo = t; else hi = t;
    t = (lo + hi) / 2;
  }
  return fy(t);
}
function easeValue(e: ResolvedAnimation['easing'], t: number): number {
  t = clamp01(t);
  if (typeof e === 'object' && 'steps' in e) {
    const n = Math.max(1, Math.round(e.steps));
    const jump = e.position ?? 'end';
    if (jump === 'start') return Math.min(1, (Math.floor(t * n) + 1) / n);
    return Math.floor(t * n) / n;
  }
  const arr: [number, number, number, number] =
    typeof e === 'object' ? e.cubicBezier :
    e === 'linear' ? [0, 0, 1, 1] :
    e === 'easeIn' ? [0.42, 0, 1, 1] :
    e === 'easeInOut' ? [0.42, 0, 0.58, 1] :
    e === 'easeInBack' ? [0.36, 0, 0.66, -0.56] :
    e === 'easeOutBack' ? [0.34, 1.56, 0.64, 1] :
    e === 'easeInOutBack' ? [0.68, -0.6, 0.32, 1.6] : [0, 0, 0.58, 1];
  return cubicBezier(arr[0], arr[1], arr[2], arr[3], t);
}

function activeTime(a: ResolvedAnimation, timeMs: number): { phase: 'before' | 'active' | 'after'; local: number; iteration: number; total: number } {
  const dur = a.durationMs;
  const count = a.iterations === 'infinite' ? Infinity : Math.max(1, a.iterations);
  const total = dur * count;
  const elapsed = timeMs - a.delayMs;
  if (elapsed < 0) return { phase: 'before', local: 0, iteration: 0, total };
  if (elapsed >= total && Number.isFinite(total)) return { phase: 'after', local: total, iteration: Math.max(0, count - 1), total };
  const iteration = Math.floor(elapsed / dur);
  return { phase: 'active', local: elapsed, iteration, total };
}

function directedProgress(a: ResolvedAnimation, at: { local: number; iteration: number }, exactEnd = false): number {
  let p = exactEnd ? 1 : (at.local % a.durationMs) / a.durationMs;
  if (exactEnd && p === 1) {
    // Batas akhir CSS mengikuti iterasi terakhir; alternate membalik arahnya.
  }
  const rev = a.direction === 'reverse' || (a.direction === 'alternate' && at.iteration % 2 === 1) || (a.direction === 'alternate-reverse' && at.iteration % 2 === 0);
  return rev ? 1 - p : p;
}

type PropName = keyof Pose;
function propAt(steps: readonly KeyframeStep[], prop: PropName, progress: number, ease: number): unknown {
  const keyed = steps.filter((s: KeyframeStep) => (s.props as Record<string, unknown>)[prop] !== undefined).sort((x: KeyframeStep, y: KeyframeStep) => x.offset - y.offset);
  if (!keyed.length) return undefined;
  if (progress < keyed[0]!.offset || progress > keyed[keyed.length - 1]!.offset) return undefined;
  let prev = keyed[0]!, next = keyed[keyed.length - 1]!;
  for (let i = 0; i < keyed.length; i++) {
    if (keyed[i]!.offset <= progress) prev = keyed[i]!;
    if (keyed[i]!.offset >= progress) { next = keyed[i]!; break; }
  }
  const read = (s: KeyframeStep) => (s.props as Record<string, unknown>)[prop];
  const a = read(prev), b = read(next);
  if (a === undefined || b === undefined) return a ?? b;
  if (prev.offset === next.offset || a === b) return a;
  const t = easeValue({ cubicBezier: [0, 0, 1, 1] }, 0) * 0 + ease;
  const mix = <T>(va: T, vb: T): unknown => {
    if (typeof va === 'number' && typeof vb === 'number') return lerp(va, vb, t);
    if (Array.isArray(va) && Array.isArray(vb)) return [lerp(Number(va[0]), Number(vb[0]), t), lerp(Number(va[1]), Number(vb[1]), t)];
    if (typeof va === 'object' && va && typeof vb === 'object' && vb && !Array.isArray(va) && !Array.isArray(vb)) {
      const x = va as unknown as { x: number; y: number; z: number; angle: number }, y = vb as unknown as typeof x;
      return { x: lerp(x.x, y.x, t), y: lerp(x.y, y.y, t), z: lerp(x.z, y.z, t), angle: lerp(x.angle, y.angle, t) };
    }
    if (prop === 'rotate' && typeof va === 'number' && typeof vb === 'object') return { x: 0, y: 0, z: 1, angle: lerp(va, (vb as { angle: number }).angle, t) };
    if (prop === 'rotate' && typeof va === 'object' && typeof vb === 'number') return { x: 0, y: 0, z: 1, angle: lerp((va as { angle: number }).angle, vb, t) };
    if (prop === 'scale' && typeof va === 'number' && Array.isArray(vb)) return [lerp(va, Number(vb[0]), t), lerp(va, Number(vb[1]), t)];
    if (prop === 'scale' && Array.isArray(va) && typeof vb === 'number') return [lerp(Number(va[0]), vb, t), lerp(Number(va[1]), vb, t)];
    return t < 0.5 ? va : vb;
  };
  return mix(a, b);
}

/** Evaluasi satu animasi pada waktu poster. Undefined berarti pose dasar tetap dipakai untuk properti itu. */
export function evaluateAnimation(a: ResolvedAnimation, timeMs?: number): Pose {
  const t = timeMs ?? animationPosterTime(a);
  const at = activeTime(a, t);
  const useBefore = at.phase === 'before' && (a.fillMode === 'backwards' || a.fillMode === 'both');
  const useAfter = at.phase === 'after' && (a.fillMode === 'forwards' || a.fillMode === 'both');
  if ((at.phase === 'before' && !useBefore) || (at.phase === 'after' && !useAfter)) return {};
  const exactEnd = at.phase === 'after';
  const p = at.phase === 'before' ? 0 : directedProgress(a, at, exactEnd);
  const ease = easeValue(a.easing, 0.5); // nilai global hanya fallback; easing per segmen lebih menentukan
  const out: Pose = {};
  for (const prop of ['opacity', 'translate', 'rotate', 'scale'] as const) {
    const v = propAt(a.steps, prop, p, ease);
    if (v !== undefined) (out as Record<string, unknown>)[prop] = v;
  }
  return out;
}

/** Pose gabungan beberapa animasi: urutan array menang (cascade CSS). */
export function evaluateAnimations(list: readonly ResolvedAnimation[], timeMs?: number): Pose {
  const out: Pose = {};
  for (const a of list) Object.assign(out, evaluateAnimation(a, timeMs));
  return out;
}

/** Untuk live browser: apakah node punya trigger inView yang perlu observer. */
export function hasInViewAnimations(nodes: Readonly<Record<string, readonly ResolvedAnimation[]>>): boolean {
  return Object.values(nodes).some((list) => list.some((a) => a.trigger === 'inView'));
}
