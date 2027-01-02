// DOM snapshot for the HTML importer: the data shape, the properties read, and the script that reads them. Two users:
// - the daemon (`paste/html-page.ts`) in an isolated Chromium page for HTML paste and URL import;
// - the Lakar Capture extension (`packages/viewer/extension`) on the user's own page (the `capture` option).
/** Element and depth limits of a snapshot (the rest is cut, `truncated`). */
export const SNAPSHOT_ELEMENTS_MAX = 5000;
export const SNAPSHOT_DEPTH_MAX = 256;

/** Document box `[x, y, w, h]` (CSS px, 2 decimals). */
export type SnapBox = [x: number, y: number, w: number, h: number];
export type SnapStyle = Record<string, string>;

/** A text range with another style: only the properties that differ from its element. */
export type SnapRun = { start: number; length: number; style: SnapStyle };
export type SnapText = { k: 'text'; content: string; box: SnapBox; lines: number };
/** Extra style name on capture text runs: baseline shift (px, positive = up). */
export const RUN_SHIFT = 'baseline-shift';
export type SnapElement = {
  k: 'el';
  tag: string;
  /** Capture with motion: number of the element in the recording (`CaptureAnimation.ref`). */
  ref?: string;
  /** Capture with controls: name of the element in `CaptureClicks`. */
  spot?: string;
  id?: string;
  cls?: string;
  label?: string;
  box: SnapBox;
  /** Subset computed style (`STYLE_PROPS`). */
  style: SnapStyle;
  /** Declared values (`SPEC_PROPS`): inline style, then the winning stylesheet rule; empty = not declared. */
  spec: SnapStyle;
  children: SnapNode[];
  /** Text candidate: only text, `<br>` and inline elements without a box. `mixed` = inline tags with other text styles. */
  text?: { content: string; lines: number; mixed: string[]; /** Capture: laid out text width (the element box can be wider). */ w?: number; /** Capture: computed styles that differ per range. */ runs?: SnapRun[]; /** Capture: text cut off by an ellipsis (`text-overflow`). */ cut?: true; /** Capture: where the lines really are (centred in a button, for instance). */ at?: SnapBox; /** Capture: an inline box over several lines paints each line: [space above and below the letters, space beside them]. */ line?: [number, number] };
  /**
   * The element's picture: `<img>` (`src` only for a data URI). Captures also set it for `<video>`/`<canvas>`, and `url`
   * holds the absolute address until the extension has fetched the picture. `raster` = replacement PNG for a complex SVG.
   */
  img?: { src?: string; url?: string; raster?: string; /** `mask-image` icon: the picture is tinted with this color. */ tint?: string };
  /** Inline `<svg>`: XML with the display size and computed paint baked in. */
  svg?: string;
  /** Capture: the SVG has gradients, filters, text or images that cannot become Lakar vectors. */
  svgComplex?: true;
  /** Capture: what a form field shows (passwords written as dots) and its color. */
  field?: { content: string; color: string };
  /** `on*` attributes (never run). */
  handlers?: string[];
  /** `::before`/`::after` pseudo-elements with `content` that are not imported (captures import absolute ones). */
  pseudo?: string[];
};
export type SnapNode = SnapElement | SnapText;
export type BlockedRequest = { type: string; url: string };
export type HtmlSnapshot = { width: number; body: SnapElement; scripts: number; requests: BlockedRequest[]; truncated: boolean };

/** Computed properties read (kebab-case, `getPropertyValue`). */
export const STYLE_PROPS = [
  'display',
  'position',
  'top',
  'left',
  'right',
  'bottom',
  'flex-direction',
  'flex-wrap',
  'flex-grow',
  'flex-basis',
  'justify-content',
  'align-items',
  'align-content',
  'align-self',
  'justify-items',
  'justify-self',
  'row-gap',
  'column-gap',
  'grid-template-columns',
  'grid-template-rows',
  'grid-template-areas',
  'grid-auto-flow',
  'grid-column-start',
  'grid-column-end',
  'grid-row-start',
  'grid-row-end',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'border-top-style',
  'border-right-style',
  'border-bottom-style',
  'border-left-style',
  'border-top-color',
  'border-right-color',
  'border-bottom-color',
  'border-left-color',
  'border-top-left-radius',
  'border-top-right-radius',
  'border-bottom-right-radius',
  'border-bottom-left-radius',
  'background-color',
  'background-image',
  'background-size',
  'background-repeat',
  'background-position',
  'box-shadow',
  'opacity',
  'mix-blend-mode',
  'filter',
  'backdrop-filter',
  'transform',
  'overflow-x',
  'overflow-y',
  'visibility',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-align',
  'color',
  'text-shadow',
  'text-decoration-line',
  'text-overflow',
  'font-variant-numeric',
  'white-space',
  'object-fit',
  'min-width',
  'max-width',
  'min-height',
  'max-height',
  'z-index',
  'outline-style',
  'clip-path',
  'mask-image',
] as const;
/**
 * Extra computed properties for captures. Kept apart from `STYLE_PROPS` so pasted-HTML snapshots stay the same. In a
 * capture, `transform` has no 2D translation (the box already moved) and boxes are read without the transform.
 */
export const CAPTURE_STYLE_PROPS = [
  ...STYLE_PROPS,
  'transform-origin',
  'object-position',
  'outline-width',
  'outline-color',
  'outline-offset',
  'mask-size',
  'mask-position',
  'mask-repeat',
  'mask-composite',
  'background-clip',
  'border-image-source',
  '-webkit-text-fill-color',
  '-webkit-text-stroke-width',
  '-webkit-text-stroke-color',
  '-webkit-line-clamp',
  'text-wrap-style',
  'text-indent',
  'font-feature-settings',
  'font-variation-settings',
] as const;
/** Properties read as declared values (their computed value is always the used px). */
export const SPEC_PROPS = ['width', 'height', 'grid-template-columns', 'grid-template-rows'] as const;

/**
 * Snapshot script (JavaScript, run in the page through `page.evaluate`). Written as a string because this package does
 * not use the DOM lib. Arguments: `{styleProps, specProps, maxElements, maxDepth}`.
 *
 * `capture: true` (extension, the user's own page) adds: a free root (`root`), declared values from CSS Typed OM
 * (cross-origin stylesheets cannot be read), shadow DOM content (`shadowOf` optional), form field values,
 * canvas/video, SVG `<use>`, layer names without utility classes, and removal of invisible floating elements.
 * Captures also read inline backgrounds as text runs and CSS inside SVG. The caller prepares the page first and passes
 * `transforms` (element → its original transform without translation) and `frames` (canvas → picture already read).
 * `refs` (element → number in a motion recording, or nothing) marks elements, also those inside an SVG.
 * `made(element, its snapshot)` is called for every element that is read.
 * Without `capture` the result is exactly the same as before.
 */
export const SNAPSHOT_FN = String.raw`(opts) => {
  const SKIP = new Set(['head', 'style', 'link', 'meta', 'title', 'template', 'base', 'script']);
  const TEXT_PROPS = ['font-family', 'font-size', 'font-weight', 'font-style', 'color', 'letter-spacing', 'text-decoration-line', 'line-height'];
  const REPLACED = new Set(['img', 'svg', 'iframe', 'video', 'audio', 'canvas', 'object', 'embed', 'input', 'textarea', 'select', 'button', 'progress', 'meter']);
  const r2 = (n) => Math.round(n * 100) / 100;
  const sx = window.scrollX, sy = window.scrollY;
  const boxOf = (r) => [r2(r.left + sx), r2(r.top + sy), r2(r.width), r2(r.height)];
  const root = opts.root || document.body;
  let count = 0, scripts = 0, truncated = false;

  // Stylesheet rules (including matching @media, @supports, @layer) for declared values.
  const rules = [];
  const collect = (list) => {
    for (const r of list) {
      if (r.selectorText !== undefined && r.style) rules.push(r);
      else if (r.cssRules) {
        if (r.media && r.media.mediaText && !window.matchMedia(r.media.mediaText).matches) continue;
        collect(r.cssRules);
      }
    }
  };
  if (!opts.capture) for (const sh of document.styleSheets) { try { collect(sh.cssRules); } catch (e) {} }
  const splitSel = (s) => { const out = []; let d = 0, cur = ''; for (const ch of s) { if (ch === '(' || ch === '[') d++; else if (ch === ')' || ch === ']') d--; if (ch === ',' && d === 0) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out.map((x) => x.trim()).filter(Boolean); };
  const specificity = (sel) => {
    const s = sel.replace(/\[[^\]]*\]/g, ' .a ').replace(/::[\w-]+/g, ' z ');
    const a = (s.match(/#[\w-]+/g) || []).length;
    const b = (s.match(/\.[\w-]+|:[\w-]+/g) || []).length;
    const c = (s.match(/(^|[\s>+~(])[a-zA-Z][\w-]*/g) || []).length;
    return a * 10000 + b * 100 + c;
  };
  const specified = (el, prop) => {
    if (opts.capture) { try { return String(el.computedStyleMap().get(prop) ?? ''); } catch (e) { return ''; } }
    let best = undefined, bestKey = -1;
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      const v = r.style.getPropertyValue(prop);
      if (!v) continue;
      let spec = -1;
      for (const part of splitSel(r.selectorText)) { try { if (el.matches(part)) spec = Math.max(spec, specificity(part)); } catch (e) {} }
      if (spec < 0) continue;
      const key = (r.style.getPropertyPriority(prop) ? 2e9 : 0) + spec * 1000 + i;
      if (key >= bestKey) { bestKey = key; best = v; }
    }
    const inline = el.style ? el.style.getPropertyValue(prop) : '';
    if (inline && (el.style.getPropertyPriority(prop) || bestKey < 2e9)) best = inline;
    return best || '';
  };

  const hasBox = (cs) =>
    !/^rgba\(\d+, \d+, \d+, 0\)$|^transparent$/.test(cs.getPropertyValue('background-color')) ||
    cs.getPropertyValue('background-image') !== 'none' ||
    cs.getPropertyValue('box-shadow') !== 'none' ||
    ['top', 'right', 'bottom', 'left'].some((s) => parseFloat(cs.getPropertyValue('border-' + s + '-width')) > 0 || parseFloat(cs.getPropertyValue('padding-' + s)) > 0);
  // Capture: inline backgrounds, padding and gradient letters become run styles; borders, shadows and images cannot.
  const clipsText = (cs) => /(^|,\s*)text/.test(cs.getPropertyValue('background-clip')) && cs.getPropertyValue('background-image') !== 'none';
  const num = (cs, k) => parseFloat(cs.getPropertyValue(k)) || 0;
  // A link underlined with its bottom border, wrapped over several lines: no single box fits it, an underline does.
  const ruled = (el, cs) => num(cs, 'border-bottom-width') > 0 && !['top', 'right', 'left'].some((s) => num(cs, 'border-' + s + '-width') > 0) && num(cs, 'padding-left') === 0 && num(cs, 'padding-right') === 0 && linesOf(el.getClientRects()) > 1;
  const highlight = (el, cs) => {
    if (ruled(el, cs)) return cs.getPropertyValue('box-shadow') === 'none' && (cs.getPropertyValue('background-image') === 'none' || clipsText(cs));
    if (cs.getPropertyValue('box-shadow') !== 'none' || ['top', 'right', 'bottom', 'left'].some((s) => num(cs, 'border-' + s + '-width') > 0)) return false;
    if (cs.getPropertyValue('background-image') !== 'none' && !clipsText(cs)) return false;
    const left = num(cs, 'padding-left');
    if (Math.abs(left - num(cs, 'padding-right')) > 0.5 || Math.abs(num(cs, 'padding-top') - num(cs, 'padding-bottom')) > 1) return false;
    return left === 0 || [...el.children].every((c) => c.localName === 'br');
  };
  const plainInline = (el) => {
    if (REPLACED.has(el.localName)) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none') return true;
    if (cs.display !== 'inline' || (hasBox(cs) && !(opts.capture && highlight(el, cs)))) return false;
    return parseFloat(cs.marginLeft) === 0 && parseFloat(cs.marginRight) === 0;
  };
  // Modern colors (oklch, oklab, lab, color()) → rgba through a canvas, because the Lakar schema uses sRGB hex.
  const MODERN = /\b(?:oklch|oklab|lab|lch|hwb|color)\((?:[^()]|\([^()]*\))*\)/g;
  const rgbCache = new Map();
  let pen;
  const toRgb = (c) => {
    if (rgbCache.has(c)) return rgbCache.get(c);
    const cut = /\s*\/\s*([\d.]+)(%?)\s*\)$/.exec(c);
    const alpha = cut ? parseFloat(cut[1]) / (cut[2] ? 100 : 1) : 1;
    let out = c;
    try {
      if (!pen) { const k = document.createElement('canvas'); k.width = k.height = 1; pen = k.getContext('2d', { willReadFrequently: true }); }
      pen.fillStyle = '#000';
      pen.fillStyle = cut ? c.slice(0, cut.index) + ')' : c;
      pen.fillRect(0, 0, 1, 1);
      const d = pen.getImageData(0, 0, 1, 1).data;
      out = alpha >= 1 ? 'rgb(' + d[0] + ', ' + d[1] + ', ' + d[2] + ')' : 'rgba(' + d[0] + ', ' + d[1] + ', ' + d[2] + ', ' + alpha + ')';
    } catch (e) {}
    rgbCache.set(c, out);
    return out;
  };
  // Gradients with modern colors mix in oklab even when unwritten; note that before the colors turn into rgb.
  const modernGradient = (layer) => {
    const m = /^((?:repeating-)?(?:linear|radial|conic)-gradient)\((.*)\)$/s.exec(layer);
    if (!m || layer.search(MODERN) < 0) return layer;
    const args = splitSel(m[2]);
    if (/(^|\s)in [a-z]/.test(args[0])) return layer;
    const head = /^(to\s|from\s|at\s|-?[\d.]+(deg|turn|rad|grad)|circle|ellipse|closest|farthest|-?[\d.]+(px|%)(\s|$))/.test(args[0]) ? args.shift() + ' ' : '';
    return m[1] + '(' + head + 'in oklab, ' + args.join(', ') + ')';
  };
  const plain = (v) => {
    if (!v) return v;
    if (opts.capture && v.includes('gradient(')) return splitSel(v).map(modernGradient).join(', ').replace(MODERN, toRgb);
    const c = v.search(MODERN) < 0 ? v : v.replace(MODERN, toRgb);
    return c.includes('gradient(') ? c.replace(/ in (?:oklab|oklch|srgb|lab|lch|hsl)(?: (?:shorter|longer|increasing|decreasing) hue)?(?=,)/g, '').replace(/\(in (?:oklab|oklch|srgb|lab|lch|hsl), ?/g, '(') : c;
  };

  const shadowOf = (el) => (opts.capture ? (opts.shadowOf ? opts.shadowOf(el) : el.shadowRoot) : null);
  // Rendered tree: shadow root content, and what is actually assigned to slots.
  const kidsOf = (el) => {
    const sh = shadowOf(el);
    if (sh) return [...sh.childNodes];
    if (opts.capture && el.localName === 'slot') { const a = el.assignedNodes({ flatten: true }); if (a.length) return a; }
    return [...el.childNodes];
  };
  const inlineOnly = (el) => {
    if (opts.capture && (el.localName === 'slot' || shadowOf(el))) return false;
    for (const n of el.childNodes) {
      if (n.nodeType === 3 || n.nodeType === 8) continue;
      if (n.nodeType !== 1) return false;
      const tag = n.localName;
      if (tag === 'br' || SKIP.has(tag)) continue;
      if (!plainInline(n) || !inlineOnly(n)) return false;
    }
    return true;
  };
  const linesOf = (rects) => {
    const tops = [];
    for (const r of rects) { if (r.width <= 0 && r.height <= 0) continue; if (!tops.some((t) => Math.abs(t - r.top) < Math.max(2, r.height / 2))) tops.push(r.top); }
    return Math.max(1, tops.length);
  };
  // Capture: letter boxes only (not padded inline boxes), grouped per line even when letter sizes differ.
  const textRects = (root) => {
    const out = [];
    const walk = document.createTreeWalker(root, 4);
    for (let n = root.nodeType === 3 ? root : walk.nextNode(); n; n = root.nodeType === 3 ? null : walk.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0) out.push(r);
    }
    return out;
  };
  const rowsOf = (rects) => {
    const rows = [];
    for (const r of [...rects].sort((a, b) => a.top - b.top)) {
      const mid = r.top + r.height / 2;
      const hit = rows.find((w) => (mid > w.top && mid < w.bottom) || ((w.top + w.bottom) / 2 > r.top && (w.top + w.bottom) / 2 < r.bottom));
      if (!hit) rows.push({ top: r.top, bottom: r.bottom, left: r.left });
      else { hit.top = Math.min(hit.top, r.top); hit.bottom = Math.max(hit.bottom, r.bottom); hit.left = Math.min(hit.left, r.left); }
    }
    return rows;
  };
  const linesIn = (n) => Math.max(1, rowsOf(textRects(n)).length);
  // Text that starts mid-line (after a badge or link) does not fit in one box: split it per line.
  // Inline boxes are as tall as the letters, not as the line: widen them to whole lines so the text keeps its line height.
  // Browsers round the space above the letters down.
  const lineBox = (box, cs, lines) => {
    const line = parseFloat(cs.lineHeight);
    if (!opts.capture || !(line > 0)) return box;
    return [box[0], r2(box[1] - Math.floor((line - (box[3] - (lines - 1) * line)) / 2)), box[2], r2(lines * line)];
  };
  // Background of an inline box that wraps: it follows every line, so it belongs to the letters and not to a box.
  const perLine = (el, cs, text) => {
    if (cs.backgroundImage !== 'none' || cs.boxShadow !== 'none' || ['Top', 'Right', 'Bottom', 'Left'].some((s) => parseFloat(cs['border' + s + 'Width']) > 0)) return undefined;
    const letters = textRects(el), rows = rowsOf(letters), boxes = [...el.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (rows.length < 2 || boxes.length !== rows.length) return undefined;
    const walk = document.createTreeWalker(el, 4);
    let first = walk.nextNode();
    while (first && !first.data.trim()) first = walk.nextNode();
    const line = first && parseFloat(getComputedStyle(first.parentElement).lineHeight);
    const pitch = (rows[rows.length - 1].top - rows[0].top) / (rows.length - 1);
    if (!(line > 0) || Math.abs(pitch - line) > 1) return undefined;
    const high = rows[0].bottom - rows[0].top;
    text.line = [r2(Math.max(0, (boxes[0].height - high) / 2)), r2(num(cs, 'padding-left'))];
    const left = Math.min(...rows.map((r) => r.left)), right = Math.max(...letters.map((r) => r.right));
    return [r2(left + sx), r2(rows[0].top + sy - Math.floor((line - high) / 2)), r2(right - left), r2(line * rows.length)];
  };
  const brokenLines = (n, how) => {
    const rows = rowsOf(textRects(n));
    if (rows.length < 2 || n.data.length > 4000 || rows[0].left <= Math.min(...rows.map((r) => r.left)) + 1) return undefined;
    const out = [];
    for (const m of n.data.matchAll(/\S+/g)) {
      const range = document.createRange();
      range.setStart(n, m.index);
      range.setEnd(n, m.index + m[0].length);
      const r = range.getBoundingClientRect();
      const last = out[out.length - 1];
      if (last && Math.abs(last.top - r.top) < r.height / 2) { last.end = m.index + m[0].length; continue; }
      out.push({ start: m.index, end: m.index + m[0].length, top: r.top });
    }
    return out.map((l) => {
      const range = document.createRange();
      range.setStart(n, l.start);
      range.setEnd(n, l.end);
      return { content: cased(n.data.slice(l.start, l.end).replace(/\s+/g, ' '), how), box: boxOf(range.getBoundingClientRect()) };
    });
  };
  const mixedOf = (el) => {
    const base = getComputedStyle(el);
    const out = new Set();
    for (const d of el.querySelectorAll('*')) {
      if (d.localName === 'br' || SKIP.has(d.localName)) continue;
      const cs = getComputedStyle(d);
      if (cs.display === 'none' || !(d.textContent || '').trim()) continue;
      if (TEXT_PROPS.some((p) => cs.getPropertyValue(p) !== base.getPropertyValue(p))) out.add(d.localName);
    }
    return [...out];
  };
  const SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);
  const BAKED = { 'fill-opacity': '1', 'stroke-opacity': '1', 'fill-rule': 'nonzero', 'stroke-linecap': 'butt', 'stroke-linejoin': 'miter', 'stroke-dasharray': 'none' };
  const HOLDERS = 'defs, symbol, clipPath, mask, pattern, marker, linearGradient, radialGradient, filter';
  const GEOMETRY = { rect: ['x', 'y', 'width', 'height', 'rx', 'ry'], circle: ['cx', 'cy', 'r'], ellipse: ['cx', 'cy', 'rx', 'ry'] };
  // CSS inside SVG becomes attributes: transform (the browser resolves the origin), opacity, shape geometry, and
  // filter/mask references. Invisible elements are marked for removal.
  const bakeSvg = (from, to) => {
    const cs = getComputedStyle(from);
    const tag = from.localName;
    if (tag === 'stop') {
      to.setAttribute('stop-color', plain(cs.getPropertyValue('stop-color')));
      to.setAttribute('stop-opacity', cs.getPropertyValue('stop-opacity'));
      return;
    }
    if (from.closest(HOLDERS) || !from.getCTM) return;
    if (cs.display === 'none' || parseFloat(cs.opacity) === 0) { to.setAttribute('display', 'none'); return; }
    if (['transform', 'translate', 'rotate', 'scale'].some((k) => (cs.getPropertyValue(k) || 'none') !== 'none')) {
      const own = from.getCTM(), up = from.parentNode.getCTM && from.parentNode.getCTM();
      if (own && up && Math.abs(up.a * up.d - up.b * up.c) > 1e-9) {
        const m = up.inverse().multiply(own);
        if (Math.abs(m.a * m.d - m.b * m.c) < 1e-6) { to.setAttribute('display', 'none'); return; }
        const n = (v) => Math.round(v * 1e5) / 1e5;
        to.setAttribute('transform', 'matrix(' + [m.a, m.b, m.c, m.d, m.e, m.f].map(n).join(' ') + ')');
      }
    }
    if (cs.opacity !== '1') to.setAttribute('opacity', cs.opacity); else to.removeAttribute('opacity');
    for (const k of GEOMETRY[tag] || []) { const v = cs.getPropertyValue(k); if (/^-?[\d.]+px$/.test(v)) to.setAttribute(k, v.slice(0, -2)); }
    if (tag === 'path') { const d = /^path\("([^"]+)"\)$/.exec(cs.getPropertyValue('d') || ''); if (d) to.setAttribute('d', d[1]); }
    for (const k of ['filter', 'mask', 'clip-path']) { const v = /url\(["']?[^"')]*(#[^"')]+)["']?\)/.exec(cs.getPropertyValue(k) || ''); if (v) to.setAttribute(k, 'url(' + v[1] + ')'); }
    if (tag === 'text' || tag === 'tspan') for (const k of ['font-family', 'font-size', 'font-weight', 'font-style', 'letter-spacing', 'text-anchor', 'dominant-baseline', 'fill']) to.setAttribute(k, plain(cs.getPropertyValue(k)));
  };
  const svgOf = (el, box) => {
    const clone = el.cloneNode(true);
    const src = [el, ...el.querySelectorAll('*')];
    const dst = [clone, ...clone.querySelectorAll('*')];
    if (opts.capture) for (let i = 1; i < src.length; i++) bakeSvg(src[i], dst[i]);
    if (opts.refs) for (let i = 1; i < src.length; i++) { const ref = opts.refs(src[i]); if (ref) dst[i].setAttribute('data-lakar-ref', ref); }
    for (let i = 0; i < src.length; i++) {
      if (!SHAPES.has(src[i].localName) && !(opts.capture && src[i].localName === 'use')) {
        // Inherited colors (<svg fill="var(--x)">, <g stroke="currentColor">) are baked in too.
        if (opts.capture) for (const k of ['fill', 'stroke']) if (/var\(|currentcolor/i.test(src[i].getAttribute(k) || '')) dst[i].setAttribute(k, plain(getComputedStyle(src[i]).getPropertyValue(k)));
        continue;
      }
      const cs = getComputedStyle(src[i]);
      dst[i].setAttribute('fill', opts.capture && src[i].localName === 'line' ? 'none' : plain(cs.getPropertyValue('fill')));
      dst[i].setAttribute('stroke', plain(cs.getPropertyValue('stroke')));
      dst[i].setAttribute('stroke-width', cs.getPropertyValue('stroke-width').replace(/px$/, ''));
      if (opts.capture) {
        const dash = parseFloat(cs.getPropertyValue('stroke-dashoffset'));
        if (dash) dst[i].setAttribute('stroke-dashoffset', String(dash));
        for (const k in BAKED) { const v = cs.getPropertyValue(k); if (v && v !== BAKED[k]) dst[i].setAttribute(k, v); }
        if (cs.display === 'none' || cs.visibility === 'hidden') dst[i].setAttribute('display', 'none');
      }
      dst[i].removeAttribute('style');
      dst[i].removeAttribute('class');
    }
    if (opts.capture) {
      clone.querySelectorAll('[display="none"]').forEach((n) => n.remove());
      inlineUses(clone, 0, getComputedStyle(el), box);
      borrowDefs(clone);
    }
    clone.setAttribute('width', String(box[2]));
    clone.setAttribute('height', String(box[3]));
    clone.setAttribute('color', plain(getComputedStyle(el).color));
    clone.removeAttribute('style');
    clone.removeAttribute('class');
    const xml = new XMLSerializer().serializeToString(clone);
    return opts.capture ? plain(xml) : xml;
  };

  const SVG = 'http://www.w3.org/2000/svg';
  // <use href="#icon"> → a copy of its content. A symbol or <svg> with a viewBox is scaled into the place of the <use>, and
  // gives its viewBox to an <svg> that has none. Variables in it get their value where the icon is used, not where it is defined.
  const inlineUses = (clone, level, site, box) => {
    const resolved = (v) => {
      let s = v.replace(/\/\*[^*]*\*\//g, '').trim();
      for (let i = 0; i < 8 && s.includes('var('); i++) s = s.replace(/var\(\s*(--[\w-]+)\s*(?:,((?:[^()]|\([^()]*\))*))?\)/g, (_, name, other) => site.getPropertyValue(name).trim() || (other || '').trim());
      return plain(s);
    };
    const size = (v, full) => { const n = parseFloat(v || ''); return n > 0 ? (/%\s*$/.test(v) ? (n / 100) * full : n) : full; };
    for (const use of clone.querySelectorAll('use')) {
      const ref = use.getAttribute('href') || use.getAttribute('xlink:href') || '';
      const target = ref.startsWith('#') && level < 4 ? document.getElementById(ref.slice(1)) : null;
      if (!target) continue;
      const g = document.createElementNS(SVG, 'g');
      for (const a of use.attributes) if (!/^(href|xlink:href|x|y|width|height|style|class)$/.test(a.name)) g.setAttribute(a.name, a.value);
      const x = parseFloat(use.getAttribute('x')) || 0, y = parseFloat(use.getAttribute('y')) || 0;
      const moves = [g.getAttribute('transform') || ''];
      if (x || y) moves.push('translate(' + x + ' ' + y + ')');
      if (target.localName === 'symbol' || target.localName === 'svg') {
        const vb = target.getAttribute('viewBox');
        if (vb && !clone.getAttribute('viewBox') && !use.getAttribute('width') && !use.getAttribute('height')) clone.setAttribute('viewBox', vb);
        else if (vb) {
          const [vx, vy, vw, vh] = vb.trim().split(/[\s,]+/).map(Number);
          const outer = (clone.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
          const own = (k) => use.getAttribute(k) || (target.localName === 'svg' ? target.getAttribute(k) : '');
          const w = size(own('width'), outer[2] || box[2]), h = size(own('height'), outer[3] || box[3]);
          if (vw > 0 && vh > 0 && w > 0 && h > 0) {
            const k = Math.min(w / vw, h / vh), n = (v) => Math.round(v * 1e5) / 1e5;
            const m = [n((w - vw * k) / 2 - vx * k), n((h - vh * k) / 2 - vy * k), n(k)];
            if (m[0] || m[1]) moves.push('translate(' + m[0] + ' ' + m[1] + ')');
            if (m[2] !== 1) moves.push('scale(' + m[2] + ')');
          }
        }
        for (const a of ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin']) if (target.hasAttribute(a) && !/currentcolor/i.test(target.getAttribute(a))) g.setAttribute(a, resolved(target.getAttribute(a)));
        for (const c of target.childNodes) g.appendChild(c.cloneNode(true));
      } else g.appendChild(target.cloneNode(true));
      const transform = moves.join(' ').trim();
      if (transform) g.setAttribute('transform', transform);
      for (const d of g.querySelectorAll('*')) for (const a of [...d.attributes]) if (/var\(|\/\*/.test(a.value)) d.setAttribute(a.name, resolved(a.value));
      // Attributes without effect would be reported as lost.
      for (const d of g.querySelectorAll('path, g')) { d.removeAttribute('width'); d.removeAttribute('height'); }
      for (const d of g.querySelectorAll('[stroke-dasharray]')) if (!/[1-9]/.test(d.getAttribute('stroke-dasharray'))) d.removeAttribute('stroke-dasharray');
      use.replaceWith(g);
      if (g.querySelector('use')) inlineUses(clone, level + 1, site, box);
    }
  };
  // url(#id) pointing to a definition in another SVG on the page is copied too.
  const borrowDefs = (clone) => {
    const ids = new Set((clone.outerHTML.match(/url\((?:&quot;|["'])?#[^)"'&]+/g) || []).map((m) => m.replace(/^.*#/, '')));
    for (const id of ids) {
      if (clone.querySelector('#' + CSS.escape(id))) continue;
      const def = document.getElementById(id);
      if (def && def.namespaceURI === SVG) clone.insertBefore(def.cloneNode(true), clone.firstChild);
    }
  };
  // Layer names: utility classes (Tailwind) and random classes (CSS-in-JS) are useless as names.
  const UTILITY = /^(-?(m|p|w|h|z|gap|top|left|right|bottom|inset|min|max|size|space|text|font|bg|border|rounded|shadow|flex|grid|col|row|items|justify|content|self|place|order|overflow|object|opacity|leading|tracking|transition|duration|ease|delay|animate|cursor|select|pointer|divide|ring|outline|translate|scale|rotate|origin|from|via|to|line|whitespace|break|align|float|clear|aspect|basis|grow|shrink|fill|stroke|sr|not|group|peer|snap|scroll|touch|will|backdrop|blur|filter|table|decoration|underline|list|container|block|inline|hidden|relative|absolute|fixed|sticky|static|contents|isolate|visible|invisible|truncate|uppercase|lowercase|capitalize|italic|antialiased|d|ml|mr|mt|mb|mx|my|pl|pr|pt|pb|px|py))(-|$)/;
  const readable = (c) => {
    if (c.length < 3 || c.length > 48 || /[:[\]/.!@]/.test(c)) return false;
    const head = c.replace(/(__|--|_)[A-Za-z0-9+/=-]{5,}$/, '');
    return /^[A-Za-z][A-Za-z]{2,}([-_]{1,2}[A-Za-z]+)*$/.test(head) && !UTILITY.test(head) && !/^(css|jsx|sc|svelte|styles?|emotion|chakra)[-_]/.test(head) && !/[bcdfghjklmnpqrstvwxz]{5,}/i.test(head);
  };
  const classOf = (el) => {
    if (!opts.capture) return el.classList[0];
    const c = [...el.classList].find(readable);
    return c && c.replace(/(__|--|_)[A-Za-z0-9+/=-]{5,}$/, '');
  };
  const fieldOf = (el, tag, cs) => {
    if (tag === 'select') { const o = el.selectedOptions[0]; return o ? { content: o.text.trim(), color: cs.color } : undefined; }
    if (tag === 'input' && /^(checkbox|radio|range|color|file|image|hidden)$/.test(el.type)) return undefined;
    if (tag !== 'input' && tag !== 'textarea') return undefined;
    const value = el.type === 'password' ? '\u2022'.repeat(Math.min(12, el.value.length)) : el.value;
    if (value) return { content: value.slice(0, 2000), color: cs.color };
    return el.placeholder ? { content: el.placeholder.slice(0, 2000), color: getComputedStyle(el, '::placeholder').color } : undefined;
  };
  const frameOf = (el, tag) => {
    const ready = opts.frames && opts.frames.get(el);
    if (ready) return { src: ready };
    try {
      let source = el, w = el.width, h = el.height;
      if (tag === 'video') { w = el.videoWidth; h = el.videoHeight; }
      if (!w || !h) throw new Error('empty');
      const k = Math.min(1, 2048 / Math.max(w, h));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * k));
      c.height = Math.max(1, Math.round(h * k));
      c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
      // A WebGL canvas is usually cleared after display: better to report it than to get an empty picture.
      const s = document.createElement('canvas');
      s.width = s.height = 24;
      const sc = s.getContext('2d');
      sc.drawImage(c, 0, 0, 24, 24);
      if (!sc.getImageData(0, 0, 24, 24).data.some((v, i) => i % 4 === 3 && v > 0)) throw new Error('empty');
      return { src: c.toDataURL('image/webp', 0.85) };
    } catch (e) {
      return tag === 'video' && el.poster ? { url: el.poster } : undefined;
    }
  };
  const cased = (s, how) => (how === 'uppercase' ? s.toUpperCase() : how === 'lowercase' ? s.toLowerCase() : how === 'capitalize' ? s.replace(/(^|\s)(\S)/g, (m, a, b) => a + b.toUpperCase()) : s);
  // Invisible floating elements (closed menus, screen reader text) are left out; flow elements stay, because they take
  // space.
  const unseen = (el, cs) => {
    if (!/^(absolute|fixed)$/.test(cs.position)) return false;
    if (cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return true;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 && r.height <= 1 && cs.overflow !== 'visible') return true;
    return r.width > 0 && (r.right + sx <= 0 || r.bottom + sy <= 0 || r.left + sx >= document.documentElement.scrollWidth);
  };

  // Text content with per-range styles. Spaces are collapsed like the browser does; the result is compared with
  // innerText, and if they differ (e.g. unusual CSS) the text stays without ranges.
  const RUN_PROPS = [...TEXT_PROPS, '-webkit-text-fill-color'];
  const MARK = ['background-color', 'background-image', 'background-size', 'background-position', 'background-repeat', 'background-clip', 'padding-top', 'padding-left', 'border-top-left-radius'];
  // Baseline shift as in Chromium: super = 1/3 and sub = 1/5 of the parent font size.
  const shiftOf = (cs, size) => {
    const v = cs.getPropertyValue('vertical-align');
    if (v === 'super') return size / 3 + 1;
    if (v === 'sub') return -(size / 5 + 1);
    return /^-?[\d.]+px$/.test(v) ? parseFloat(v) : 0;
  };
  const runsOf = (el, content) => {
    const base = getComputedStyle(el);
    const keep = /^(pre|break-spaces)/.test(base.whiteSpace);
    let text = '';
    const parts = [];
    const walk = (n, cs, deco, mark, shift) => {
      if (n.nodeType === 3) {
        let t = cased(n.data, cs.textTransform);
        if (!keep) { t = t.replace(/[ \t\n\r\f]+/g, ' '); if (!text || /[ \n]$/.test(text)) t = t.replace(/^ /, ''); }
        if (!t) return;
        const style = {};
        for (const p of RUN_PROPS) { const v = plain(p === 'text-decoration-line' ? deco : cs.getPropertyValue(p)); if (v !== plain(base.getPropertyValue(p))) style[p] = v; }
        Object.assign(style, mark);
        if (shift) style['baseline-shift'] = String(r2(shift));
        parts.push({ start: text.length, length: t.length, style });
        text += t;
      } else if (n.nodeType === 1) {
        if (n.localName === 'br') { if (getComputedStyle(n).display !== 'none') text = text.replace(/ $/, '') + '\n'; return; }
        if (SKIP.has(n.localName)) return;
        const c = getComputedStyle(n);
        if (c.display === 'none' || c.visibility !== 'visible') return;
        const own = ruled(n, c) ? 'underline' : /,\s*0\)$/.test(c.textDecorationColor) ? 'none' : c.textDecorationLine;
        const marked = hasBox(c) ? Object.fromEntries(MARK.map((k) => [k, plain(c.getPropertyValue(k))])) : mark;
        for (const k of n.childNodes) walk(k, c, own !== 'none' ? own : deco, marked, shift + shiftOf(c, num(cs, 'font-size')));
      }
    };
    for (const k of el.childNodes) walk(k, base, base.textDecorationLine, undefined, 0);
    // Block elements set to inline (<p style="display:inline">) make innerText insert empty lines.
    if (content.replace(/\s+/g, '') !== text.replace(/\s+/g, '')) return undefined;
    // A no-break space at the end is content: it keeps the next element apart.
    content = text.replace(/[ \t\n\r\f]+$/, '');
    const runs = parts.map((p) => ({ ...p, length: Math.min(p.length, content.length - p.start) })).filter((p) => p.length > 0 && Object.keys(p.style).length);
    return { content, runs: runs.length ? runs.slice(0, 500) : undefined };
  };
  // Absolute ::before/::after have a used position and size, so they can be layers. Flowing ones cannot.
  const pseudoOf = (el, which, cs, node) => {
    const p = getComputedStyle(el, which);
    if (p.display === 'none' || !/^(absolute|fixed)$/.test(p.position) || cs.position === 'static' || parseFloat(p.opacity) === 0 || p.visibility === 'hidden') return undefined;
    const content = /^"((?:[^"\\]|\\.)*)"$/.exec(p.content);
    const text = content ? content[1].replace(/\\(.)/g, '$1').trim() : '';
    if (!content) return undefined;
    const num = (k) => parseFloat(p.getPropertyValue(k));
    let w = num('width'), h = num('height'), x = num('left'), y = num('top');
    if (![w, h, x, y].every(Number.isFinite)) return undefined;
    if (p.boxSizing !== 'border-box') {
      w += num('padding-left') + num('padding-right') + num('border-left-width') + num('border-right-width');
      h += num('padding-top') + num('padding-bottom') + num('border-top-width') + num('border-bottom-width');
    }
    const move = /^matrix\(([^)]*), (-?[\d.e-]+), (-?[\d.e-]+)\)$/.exec(p.transform);
    if (move) { x += +move[2]; y += +move[3]; }
    if (w < 0.5 || h < 0.5 || (!text && !hasBox(p))) return undefined;
    const box = [r2(node.box[0] + parseFloat(cs.borderLeftWidth) + num('margin-left') + x), r2(node.box[1] + parseFloat(cs.borderTopWidth) + num('margin-top') + y), r2(w), r2(h)];
    const out = { k: 'el', tag: 'span', cls: which.slice(2), box, style: {}, spec: {}, children: [] };
    for (const k of opts.styleProps) out.style[k] = plain(p.getPropertyValue(k));
    if (move) out.style.transform = 'matrix(' + move[1] + ', 0, 0)';
    if (text) out.text = { content: text, lines: 1, mixed: [] };
    maskIcon(out, p);
    return out;
  };

  // mask-image: url(…) icon painted by its background color → a tinted picture.
  const maskIcon = (node, s) => {
    const m = /^url\("((?:[^"\\]|\\.)*)"\)$/.exec(s.getPropertyValue('mask-image') || s.getPropertyValue('-webkit-mask-image') || '');
    if (!m || node.children.length || node.text || s.getPropertyValue('background-image') !== 'none') return;
    const size = s.getPropertyValue('mask-size') || 'auto';
    if (!/^(auto|contain|cover|100%( 100%)?)$/.test(size)) return;
    if (size === 'contain' || size === 'cover') node.style['object-fit'] = size;
    node.img = { url: m[1].replace(/\\(.)/g, '$1'), tint: node.style['background-color'] };
    node.style['background-color'] = 'rgba(0, 0, 0, 0)';
    node.style['mask-image'] = 'none';
  };

  const visit = (el, depth, out) => {
    const tag = el.localName;
    if (tag === 'script') { scripts++; return; }
    if (SKIP.has(tag)) return;
    if (opts.skip && opts.skip(el)) return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none') return;
    if (opts.capture && el !== root && unseen(el, cs)) return;
    // display:contents is flattened, except body (the snapshot root must be one element).
    if (cs.display === 'contents' && el !== root) {
      if (opts.capture) kids(el, cs, depth, out);
      else for (const c of el.children) visit(c, depth, out);
      return;
    }
    if (count >= opts.maxElements || depth > opts.maxDepth) { truncated = true; return; }
    count++;
    const node = { k: 'el', tag, box: boxOf(el.getBoundingClientRect()), style: {}, spec: {}, children: [] };
    if (el.id && (!opts.capture || readable(el.id))) node.id = el.id;
    if (el.classList && el.classList.length) { const c = classOf(el); if (c) node.cls = c; }
    const ref = opts.refs && opts.refs(el);
    if (ref) node.ref = ref;
    if (opts.made) opts.made(el, node);
    const label = el.getAttribute('aria-label');
    if (label) node.label = label;
    for (const p of opts.styleProps) node.style[p] = plain(cs.getPropertyValue(p));
    const moved = opts.transforms && opts.transforms.get(el);
    if (moved) node.style.transform = moved;
    // A squircle bulges further into its corner than a circle of the same radius; layers only have circles, so take the
    // one that leaves as much of the corner open.
    if (opts.capture) for (const c of ['top-left', 'top-right', 'bottom-right', 'bottom-left']) {
      const k = /^(?:superellipse\(([\d.]+)\)|(squircle))$/.exec(cs.getPropertyValue('corner-' + c + '-shape'));
      const n = k ? 2 ** (k[2] ? 2 : +k[1]) : 2;
      if (n > 2) { const p = 'border-' + c + '-radius'; node.style[p] = (node.style[p] || '0px').replace(/[\d.]+/g, (v) => r2(+v * (1 - 2 ** (-1 / n)) / (1 - Math.SQRT1_2))); }
    }
    // A transparent underline (shows on hover) is not an underline.
    if (opts.capture && /,\s*0\)$|\/\s*0%?\)$|^transparent$/.test(cs.getPropertyValue('text-decoration-color'))) node.style['text-decoration-line'] = 'none';
    for (const p of opts.specProps) node.spec[p] = specified(el, p);
    const handlers = el.getAttributeNames().filter((a) => /^on/i.test(a));
    if (handlers.length) node.handlers = handlers.map((a) => a.toLowerCase());
    const pseudo = ['::before', '::after'].filter((p) => { const c = getComputedStyle(el, p).content; return c && c !== 'none' && c !== 'normal'; });
    const made = {};
    if (opts.capture && !REPLACED.has(tag)) for (const p of pseudo) {
      made[p] = pseudoOf(el, p, cs, node);
      const own = made[p] && opts.refs && opts.refs(el, p);
      if (own) made[p].ref = own;
    }
    // Decorations with no content and no paint (clearfix) are not a loss.
    const shown = (p) => { const c = getComputedStyle(el, p); return c.display !== 'none' && c.visibility === 'visible' && parseFloat(c.opacity) > 0 && (!/^(""|none|normal)$/.test(c.content) || hasBox(c)) && !(parseFloat(c.width) === 0 || parseFloat(c.height) === 0); };
    const left = pseudo.filter((p) => !made[p] && (!opts.capture || shown(p)));
    if (left.length) node.pseudo = left;
    const before = made['::before'], after = made['::after'];
    out.push(node);
    if (tag === 'img') {
      const src = el.currentSrc || el.getAttribute('src') || '';
      node.img = src.startsWith('data:') ? { src } : opts.capture && src ? { url: new URL(src, document.baseURI).href } : {};
      return;
    }
    if (tag === 'svg') {
      node.svg = svgOf(el, node.box);
      if (opts.capture && /<(linearGradient|radialGradient|pattern|filter|image|text|mask|clipPath|foreignObject|use)[\s>]/.test(node.svg)) node.svgComplex = true;
      return;
    }
    if (opts.capture && REPLACED.has(tag)) {
      const field = fieldOf(el, tag, cs);
      if (field) node.field = { content: field.content, color: plain(field.color) };
      const img = tag === 'canvas' || tag === 'video' ? frameOf(el, tag) : undefined;
      if (img) node.img = img;
    }
    if (REPLACED.has(tag) && tag !== 'button') return;
    // innerText (not textContent): text that only exists in display:none descendants does not become an empty layer.
    if (!before && !after && inlineOnly(el) && !(opts.capture && tag === 'details' && !el.open) && el.innerText.trim()) {
      // Text in a zero-height box (hidden table head) is not visible.
      if (opts.capture && node.box[3] < 1) return;
      const range = document.createRange();
      range.selectNodeContents(el);
      node.text = { content: el.innerText.replace(/\n+$/, ''), lines: linesOf(range.getClientRects()), mixed: mixedOf(el) };
      if (opts.capture) {
        node.text.w = r2(range.getBoundingClientRect().width);
        node.text.lines = linesIn(el);
        const letters = textRects(el);
        if (letters.length) {
          const left = Math.min(...letters.map((r) => r.left)), top = Math.min(...letters.map((r) => r.top));
          const high = Math.max(...letters.map((r) => r.bottom)) - top;
          node.text.at = lineBox([r2(left + sx), r2(top + sy), r2(Math.max(...letters.map((r) => r.right)) - left), r2(high)], cs, node.text.lines);
        }
        if (cs.textOverflow === 'ellipsis' && cs.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1) node.text.cut = true;
        const rich = runsOf(el, node.text.content);
        if (rich) { node.text.content = rich.content; if (rich.runs) node.text.runs = rich.runs; }
        const only = cs.display === 'inline' && !hasBox(cs) && el.childNodes.length === 1 && el.firstChild.nodeType === 3 ? brokenLines(el.firstChild, cs.textTransform) : undefined;
        if (cs.display === 'inline' && !only) {
          const marked = hasBox(cs) && node.text.lines > 1 ? perLine(el, cs, node.text) : undefined;
          if (marked) node.box = marked;
          else if (!hasBox(cs)) node.box = lineBox(node.box, cs, node.text.lines);
          else if (node.text.lines === 1) node.style['line-height'] = r2(node.box[3] - num(cs, 'padding-top') - num(cs, 'padding-bottom') - num(cs, 'border-top-width') - num(cs, 'border-bottom-width')) + 'px';
        }
        if (only) {
          out.pop();
          for (const l of only) out.push({ ...node, box: lineBox(l.box, cs, 1), style: { ...node.style }, text: { content: l.content, lines: 1, mixed: [], w: l.box[2] } });
        }
      }
      return;
    }
    if (before) node.children.push(before);
    kids(el, cs, depth, node.children);
    if (after) node.children.push(after);
    if (opts.capture) maskIcon(node, cs);
  };
  // What a closed <details> or hidden=until-found holds has boxes but is not drawn.
  const drawnKids = (el, cs) => {
    if (!opts.capture) return kidsOf(el);
    if (cs.contentVisibility === 'hidden') return [];
    if (el.localName !== 'details' || el.open) return kidsOf(el);
    const first = [...el.children].find((c) => c.localName === 'summary');
    return first ? [first] : [];
  };
  const kids = (el, cs, depth, list) => {
    const pre = /^pre/.test(cs.whiteSpace) || cs.whiteSpace === 'break-spaces';
    for (const n of drawnKids(el, cs)) {
      if (n.nodeType === 3) {
        const raw = opts.capture ? cased(n.data, cs.textTransform) : n.data;
        const content = pre ? raw : opts.capture ? raw.replace(/[ \t\n\r\f]+/g, ' ').replace(/^ | $/g, '') : raw.replace(/\s+/g, ' ').trim();
        if (!content.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        // Spaces at the edges are not part of the content, so they are not part of its box either.
        if (opts.capture && !pre) { range.setStart(n, n.data.search(/[^ \t\n\r\f]/)); range.setEnd(n, n.data.replace(/[ \t\n\r\f]+$/, '').length); }
        const r = range.getBoundingClientRect();
        if (r.width <= 0 && r.height <= 0) continue;
        const broken = opts.capture && !pre ? brokenLines(n, cs.textTransform) : undefined;
        if (broken) for (const l of broken) list.push({ k: 'text', content: l.content, box: lineBox(l.box, cs, 1), lines: 1 });
        else {
          const lines = opts.capture ? linesIn(n) : linesOf(range.getClientRects());
          list.push({ k: 'text', content, box: lineBox(boxOf(r), cs, lines), lines });
        }
      } else if (n.nodeType === 1) visit(n, depth + 1, list);
    }
  };
  const out = [];
  visit(root, 0, out);
  return { body: out[0], scripts, truncated };
}`;
