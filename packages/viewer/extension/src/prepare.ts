// Prepares the page right before it is read, then puts it back exactly as it was: animations at their final state, boxes
// without transforms, in-flow pseudo-elements as real elements, and canvas contents. Every DOM change is applied and
// undone in one synchronous step, so neither the user nor the page's scripts get to see it.
export type ShadowOf = (el: Element) => ShadowRoot | null;

const MAX_ELEMENTS = 20_000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Every element under `root`, including shadow DOM content. */
export function elementsIn(root: Element, shadowOf: ShadowOf): Element[] {
  const out: Element[] = [];
  const visit = (el: Element) => {
    if (out.length >= MAX_ELEMENTS) return;
    out.push(el);
    const shadow = shadowOf(el);
    if (shadow) for (const c of shadow.children) visit(c);
    for (const c of el.children) visit(c);
  };
  visit(root);
  return out;
}

/** Wait for script-driven (not CSS) motion to stop: two equal readings, at most `max` ms. */
export async function calm(max = 2500): Promise<void> {
  const end = performance.now() + max;
  let last = '';
  while (performance.now() < end) {
    const now = [document.documentElement.scrollHeight, ...[...document.querySelectorAll<HTMLElement>('[style]')].slice(0, 600).map((e) => `${e.style.opacity}|${e.style.transform}|${e.style.filter}|${e.style.clipPath}`)].join(';');
    if (now === last) return;
    last = now;
    await wait(160);
  }
}

/** Finite animations jump to their final state, endless ones pause at the start. Returns the undo function. */
export function freezeAnimations(): () => void {
  const paused: { a: Animation; at: CSSNumberish | null }[] = [];
  for (const a of document.getAnimations()) {
    try {
      // Scroll-driven animations are already in place.
      if (a.timeline && a.timeline !== document.timeline) continue;
      const t = a.effect?.getComputedTiming();
      if (t && Number.isFinite(t.endTime as number)) a.finish();
      else if (a.playState === 'running') {
        paused.push({ a, at: a.currentTime });
        a.pause();
        a.currentTime = Math.max(0, Number(t?.delay ?? 0));
      }
    } catch {
      // Animations that cannot be stopped are read as they are.
    }
  }
  return () => {
    for (const { a, at } of paused) {
      try {
        a.currentTime = at;
        a.play();
      } catch {
        // The element is gone.
      }
    }
  };
}

const num = (s: string) => Number.parseFloat(s) || 0;
/** A `translate` length (px, or percent of the element's own size). */
const along = (s: string | undefined, size: number) => (!s ? 0 : s.endsWith('%') ? (num(s) / 100) * size : num(s));

/** `translate`, `rotate`, `scale` and `transform` combined in CSS order. */
export function matrixOf(el: Element, cs: CSSStyleDeclaration, box?: { w: number; h: number }): DOMMatrix {
  const m = new DOMMatrix();
  const size = box ?? { w: (el as HTMLElement).offsetWidth ?? el.clientWidth, h: (el as HTMLElement).offsetHeight ?? el.clientHeight };
  if (cs.translate && cs.translate !== 'none') {
    const [x, y, z] = cs.translate.split(' ');
    m.translateSelf(along(x, size.w), along(y, size.h), num(z ?? '0'));
  }
  if (cs.rotate && cs.rotate !== 'none') {
    const p = cs.rotate.split(' ');
    const deg = num(p[p.length - 1]!);
    const axis = p.length === 2 ? { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[p[0]!] : p.length === 4 ? p.slice(0, 3).map(num) : [0, 0, 1];
    m.rotateAxisAngleSelf(axis?.[0], axis?.[1], axis?.[2], deg);
  }
  if (cs.scale && cs.scale !== 'none') {
    const [x, y, z] = cs.scale.split(' ').map(num);
    m.scaleSelf(x, y ?? x, z ?? 1);
  }
  if (cs.transform !== 'none') m.multiplySelf(new DOMMatrix(cs.transform));
  return m;
}

const PROPS = ['transform', 'translate', 'rotate', 'scale'] as const;
const flat = (m: DOMMatrix) => m.m14 === 0 && m.m24 === 0 && m.m34 === 0 && m.m44 === 1;

/**
 * Remove transforms so boxes are read before rotation or scaling. Pure translations stay because they already are the
 * position. An identity matrix (not `none`) keeps the element the containing block of its absolute children.
 */
export function flattenTransforms(elements: readonly Element[]): { transforms: Map<Element, string>; hidden: Set<Element>; restore: () => void } {
  const transforms = new Map<Element, string>();
  const hidden = new Set<Element>();
  const undo: (() => void)[] = [];
  const held: { style: CSSStyleDeclaration; value: string; priority: string; el: Element }[] = [];
  const todo: { el: HTMLElement; m: DOMMatrix; origin: number[] }[] = [];
  for (const el of elements) {
    // The snapshot bakes SVG content itself; only the outermost <svg> takes part.
    if (!('style' in el) || (el as SVGElement).ownerSVGElement) continue;
    const cs = getComputedStyle(el);
    if (PROPS.every((p) => (cs[p] || 'none') === 'none') || cs.display === 'inline' || cs.display === 'none' || cs.display === 'contents') continue;
    const m = matrixOf(el, cs);
    if (cs.backfaceVisibility === 'hidden' && m.m33 < 0) {
      hidden.add(el);
      continue;
    }
    todo.push({ el: el as HTMLElement, m, origin: cs.transformOrigin.split(' ').map(num) });
  }
  for (const t of todo) {
    const { el, m } = t;
    if (flat(m) && Math.abs(m.a - 1) + Math.abs(m.d - 1) + Math.abs(m.b) + Math.abs(m.c) < 1e-4) {
      transforms.set(el, 'matrix(1, 0, 0, 1, 0, 0)');
      continue;
    }
    const style = el.style;
    held.push({ el, style, value: style.getPropertyValue('transition'), priority: style.getPropertyPriority('transition') });
    style.setProperty('transition', 'none', 'important');
    for (const p of PROPS) {
      const [value, priority] = [style.getPropertyValue(p), style.getPropertyPriority(p)];
      undo.push(() => (value ? style.setProperty(p, value, priority) : style.removeProperty(p)));
    }
    style.setProperty('transform', flat(m) ? `translate(${m.e}px, ${m.f}px)` : 'matrix(1, 0, 0, 1, 0, 0)', 'important');
    for (const p of PROPS.slice(1)) style.setProperty(p, 'none', 'important');
  }
  // Parent perspective is computed once every box is back in its original place.
  for (const { el, m, origin } of todo) {
    if (transforms.has(el)) continue;
    let out = m;
    const parent = el.parentElement;
    const pcs = parent && getComputedStyle(parent);
    if (!(m.m13 === 0 && m.m23 === 0 && m.m43 === 0) && pcs && pcs.perspective && pcs.perspective !== 'none') {
      const [a, b] = [el.getBoundingClientRect(), parent.getBoundingClientRect()];
      const [px, py] = pcs.perspectiveOrigin.split(' ').map(num);
      const dx = b.left + px! - (a.left + origin[0]!);
      const dy = b.top + py! - (a.top + origin[1]!);
      const view = new DOMMatrix();
      view.m34 = -1 / Math.max(1, num(pcs.perspective));
      out = new DOMMatrix().translateSelf(dx, dy).multiplySelf(view).translateSelf(-dx, -dy).multiplySelf(m);
    }
    if (flat(out)) {
      // Without perspective depth is invisible: the result equals the 2D matrix.
      if (Math.abs(out.a * out.d - out.b * out.c) < 1e-6) hidden.add(el);
      else transforms.set(el, `matrix(${[out.a, out.b, out.c, out.d, 0, 0].join(', ')})`);
    } else transforms.set(el, `matrix3d(${[...out.toFloat64Array()].join(', ')})`);
  }
  return {
    transforms,
    hidden,
    restore: () => {
      for (const u of undo) u();
      // Old transforms return while transitions are still off, so the page does not move.
      for (const h of held) void getComputedStyle(h.el).transform;
      for (const h of held) if (h.value) h.style.setProperty('transition', h.value, h.priority);
        else h.style.removeProperty('transition');
    },
  };
}

const PSEUDO_MAX = 600;
const REPLACED = /^(img|svg|iframe|video|audio|canvas|object|embed|input|textarea|select|progress|meter|br|hr)$/;

/** A `content` value → text and image; counters and other functions → undefined. */
function contentOf(el: Element, value: string): { text: string; image?: string } | undefined {
  let text = '';
  let image: string | undefined;
  let rest = value.trim();
  while (rest && !rest.startsWith('/')) {
    const m = /^(?:"((?:[^"\\]|\\.)*)"|attr\(\s*([\w-]+)[^)]*\)|url\("((?:[^"\\]|\\.)*)"\)|(open-quote|close-quote|no-open-quote|no-close-quote))\s*/.exec(rest);
    if (!m) return undefined;
    if (m[1] !== undefined) text += m[1].replace(/\\([0-9a-f]{1,6})\s?/gi, (_x, h: string) => String.fromCodePoint(Number.parseInt(h, 16))).replace(/\\(.)/g, '$1');
    else if (m[2]) text += el.getAttribute(m[2]) ?? '';
    else if (m[3]) image = m[3].replace(/\\(.)/g, '$1');
    else text += m[4] === 'open-quote' ? '“' : m[4] === 'close-quote' ? '”' : '';
    rest = rest.slice(m[0].length);
  }
  return { text, ...(image ? { image } : {}) };
}

/**
 * In-flow `::before`/`::after` have no box that can be measured. Each is briefly replaced by an element with the same
 * style; when that shifts the content (e.g. a `:first-child` selector), that one is undone.
 */
export function materializePseudo(elements: readonly Element[], shadowOf: ShadowOf): () => void {
  type Made = { host: Element; before?: HTMLElement; after?: HTMLElement; was: number[] };
  const shape = (host: Element, own: readonly (Element | undefined)[]): number[] => {
    const r = host.getBoundingClientRect();
    const out = [r.width, r.height];
    for (const c of host.children) {
      if (own.includes(c)) continue;
      const b = c.getBoundingClientRect();
      out.push(b.left - r.left, b.top - r.top, b.width, b.height);
    }
    return out;
  };
  const plan: { host: Element; which: 'before' | 'after'; css: string; text: string; image?: string }[] = [];
  for (const host of elements) {
    if (plan.length >= PSEUDO_MAX) break;
    if (REPLACED.test(host.localName) || (host as SVGElement).ownerSVGElement || shadowOf(host) || !(host instanceof HTMLElement)) continue;
    const own = getComputedStyle(host);
    if (own.display === 'none') continue;
    for (const which of ['before', 'after'] as const) {
      const p = getComputedStyle(host, `::${which}`);
      if (!p.content || p.content === 'none' || p.content === 'normal' || p.display === 'none') continue;
      // Absolute ones inside a positioned parent are read straight from their used style.
      if (/^(absolute|fixed)$/.test(p.position) && own.position !== 'static') continue;
      const c = contentOf(host, p.content);
      if (!c) continue;
      const empty = !c.text.trim() && !c.image;
      // A space made with CSS (`h2::after { content: ' ' }`) keeps two inline parts of a sentence apart.
      if (empty && !(c.text && p.display === 'inline') && (p.display === 'inline' ? num(p.paddingLeft) + num(p.borderLeftWidth) + num(p.marginLeft) === 0 : num(p.width) === 0 || num(p.height) === 0)) continue;
      let css = '';
      for (const k of p) if (!/^(content|animation|transition|counter|block-size$|inline-size$)/.test(k)) css += `${k}:${p.getPropertyValue(k)}!important;`;
      plan.push({ host, which, css: `${css}animation:none!important;transition:none!important`, ...c });
    }
  }
  if (!plan.length) return () => undefined;
  const made = new Map<Element, Made>();
  for (const { host } of plan) if (!made.has(host)) made.set(host, { host, was: shape(host, []) });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(['before', 'after'].map((w) => `:is([data-lakar-${w}],#lakar#lakar#lakar)::${w}{content:none!important;display:none!important}`).join(''));
  const roots = new Set<Document | ShadowRoot>(plan.map((p) => p.host.getRootNode() as Document | ShadowRoot));
  for (const r of roots) r.adoptedStyleSheets = [...r.adoptedStyleSheets, sheet];
  for (const p of plan) {
    const span = document.createElement('span');
    span.style.cssText = p.css;
    span.append(p.text);
    if (p.image) {
      const img = document.createElement('img');
      img.src = p.image;
      span.append(img);
    }
    p.host.setAttribute(`data-lakar-${p.which}`, '');
    if (p.which === 'before') p.host.prepend(span);
    else p.host.append(span);
    made.get(p.host)![p.which] = span;
  }
  const drop = (m: Made) => {
    for (const w of ['before', 'after'] as const) {
      m[w]?.remove();
      m.host.removeAttribute(`data-lakar-${w}`);
    }
    made.delete(m.host);
  };
  // Deepest first: a mistake inside also changes the size of its containers.
  for (let round = 0; round < 4; round++) {
    const off = [...made.values()].filter((m) => shape(m.host, [m.before, m.after]).some((v, i) => Math.abs(v - (m.was[i] ?? Number.NaN)) > 0.6));
    const deepest = off.filter((m) => !off.some((o) => o !== m && m.host.contains(o.host)));
    if (!deepest.length) break;
    for (const m of round === 3 ? off : deepest) drop(m);
  }
  return () => {
    for (const m of [...made.values()]) drop(m);
    for (const r of roots) r.adoptedStyleSheets = r.adoptedStyleSheets.filter((s) => s !== sheet);
  };
}

const SIDE_MAX = 2048;
/** Canvas contents → data URI; empty or tainted → undefined. */
function still(el: HTMLCanvasElement): string | undefined {
  try {
    if (!el.width || !el.height) return undefined;
    const k = Math.min(1, SIDE_MAX / Math.max(el.width, el.height));
    const copy = document.createElement('canvas');
    copy.width = Math.max(1, Math.round(el.width * k));
    copy.height = Math.max(1, Math.round(el.height * k));
    copy.getContext('2d')!.drawImage(el, 0, 0, copy.width, copy.height);
    const probe = document.createElement('canvas');
    probe.width = probe.height = 24;
    const pen = probe.getContext('2d')!;
    pen.drawImage(copy, 0, 0, 24, 24);
    if (!pen.getImageData(0, 0, 24, 24).data.some((v, i) => i % 4 === 3 && v > 0)) return undefined;
    return copy.toDataURL('image/png');
  } catch {
    return undefined;
  }
}

/**
 * Contents of every canvas. WebGL buffers are cleared once a frame is shown, so read inside a `requestAnimationFrame`
 * registered after the page's own: the picture is drawn and the buffer not cleared yet.
 */
export async function readCanvases(elements: readonly Element[]): Promise<Map<Element, string>> {
  const out = new Map<Element, string>();
  let left = elements.filter((e): e is HTMLCanvasElement => e instanceof HTMLCanvasElement && e.getClientRects().length > 0);
  for (let i = 0; i < 4 && left.length; i++) {
    const frame = new Promise<void>((done) =>
      requestAnimationFrame(() => {
        for (const c of left) {
          const src = still(c);
          if (src) out.set(c, src);
        }
        done();
      }),
    );
    // Background tabs get no frames.
    await Promise.race([frame, wait(600)]);
    left = left.filter((c) => !out.has(c));
  }
  return out;
}
