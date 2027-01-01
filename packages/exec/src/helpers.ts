// Built-in sandbox design helpers (spec-skeleton-live-build): the skill core prelude that agents used to rewrite in every
// execute now exists as globals before the snippet runs. Agent documentation is in skill core
// (`packages/skills/skills/core.md`, Prelude section); the values here are their source of truth.
//
// Backward compatible (AD-4): each helper is installed as an ordinary global property (configurable, writable), so
// old snippets that still declare their own prelude (`const C={…}`, `const T=(…)=>…`) stay valid: lexical declarations
// in the snippet shadow the global properties. Built-in helpers call each other through internal names (closure),
// so `const line=…` in a snippet does not break `Btn`; only the design data `C`, `FONT`, `TY`, and `HEAD` are looked up as
// free identifiers at call time, so the snippet's own palette/scale (old prelude) is still used by built-in helpers.
//
// Per document palette: `C`/`FONT` = the default values of the Jernih archetype merged with `keep.C`/`keep.FONT` (explicit
// session state). `Palette(c, font)` writes the whole palette from the defaults (not stacked on the previous palette) and
// saves it in `keep`; the daemon removes `keep.C`/`keep.FONT` when `open_doc` switches documents, so the palette of document A
// does not leak into document B. `keep` is lost when the daemon restarts (like `keep.board`); skill core asks to repeat
// `Palette`. Document tokens (v3) are not used as a palette source: `C` values are literal hex in nodes, not
// `{$token}` references, and writing tokens would change the user's document (tokens.css export, Theme panel) unasked.
import { SKELETON_PREFIX } from '@lakar/schema';

/** Built-in helper global names (documentation order). */
export const HELPER_GLOBALS = ['C', 'FONT', 'Palette', 'R', 'TY', 'HEAD', 'fill', 'line', 'F', 'Row', 'T', 'I', 'Btn', 'Badge', 'Skel', 'Build'] as const;

/** `keep` keys of the active document palette (removed by the daemon when `open_doc` switches documents). */
export const PALETTE_KEEP_KEYS = ['C', 'FONT'] as const;

/** Default palette (Jernih archetype). */
export const DEFAULT_C = {
  bg: '#FFFFFF',
  sub: '#F6F7F9',
  line: '#E4E7EC',
  line2: '#D0D5DD',
  t1: '#101828',
  t2: '#475467',
  t3: '#667085',
  acc: '#0F766E',
  tint: '#0F766E14',
  on: '#FFFFFF',
  field: '#E6F2F1',
  deep: '#0B4F4A',
  acc2: '#CA8A04',
  data: ['#0F766E', '#5EB8AE', '#CA8A04'],
  ok: '#15803D',
  warn: '#B45309',
  bad: '#DC2626',
} as const;
export const DEFAULT_FONT = { h: 'Plus Jakarta Sans', b: 'Inter', m: 'JetBrains Mono' } as const;

/**
 * Helper JavaScript source (evaluated in QuickJS after `keep` is installed, before the snippet). Helpers call each other
 * through internal names (closure); only `C`, `FONT`, `TY`, `HEAD` (and the API `add`/`get`/`update`/`keep`) are free identifiers.
 */
export const HELPERS_JS = `(function () {
  const g = globalThis;
  const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const C0 = ${JSON.stringify(DEFAULT_C)};
  const FONT0 = ${JSON.stringify(DEFAULT_FONT)};
  const k = g.keep;
  g.C = Object.assign(JSON.parse(JSON.stringify(C0)), plain(k) && plain(k.C) ? k.C : {});
  g.FONT = Object.assign({}, FONT0, plain(k) && plain(k.FONT) ? k.FONT : {});
  // The whole palette from the defaults (not stacked), saved in keep for the next execute on this document.
  const Palette = (c = {}, font = {}) => {
    for (const key of Object.keys(C)) delete C[key];
    for (const key of Object.keys(FONT)) delete FONT[key];
    Object.assign(C, JSON.parse(JSON.stringify(C0)), c);
    Object.assign(FONT, FONT0, font);
    keep.C = JSON.parse(JSON.stringify(C));
    keep.FONT = Object.assign({}, FONT);
    return C;
  };
  const R = (size, lineHeight, weight, letterSpacing = 0) => ({ size, lineHeight, weight, letterSpacing });
  g.TY = { 'display-xl': R(64, 72, 700, -0.02), 'display-lg': R(48, 56, 700, -0.02), h1: R(40, 48, 700, -0.015), h2: R(32, 40, 700, -0.01),
    'title-lg': R(28, 36, 700, -0.01), h3: R(24, 32, 600), title: R(22, 28, 700), h4: R(20, 28, 600), 'body-lg': R(18, 28, 400), body: R(16, 24, 400),
    'body-sm': R(14, 20, 400), label: R(14, 20, 600), caption: R(12, 16, 500), tab: R(12, 16, 600), overline: R(12, 16, 600, 0.08) };
  g.HEAD = ['display-xl', 'display-lg', 'h1', 'h2', 'title-lg', 'h3', 'title', 'h4'];
  const fill = (c) => [{ type: 'solid', color: c }];
  const line = (c = C.line) => ({ color: c, width: 1, align: 'inside' });
  const F = (p, name, o = {}) => add(p, { type: 'frame', name, layout: 'column', ...o });
  const Row = (p, name, o = {}) => F(p, name, { layout: 'row', align: 'center', ...o });
  const T = (p, name, content, role = 'body', o = {}) => add(p, { type: 'text', name, content, color: C.t1, family: HEAD.includes(role) ? FONT.h : FONT.b, ...TY[role], ...o });
  const I = (p, icon, size = 20, color = C.t2, o = {}) => add(p, { type: 'icon', lib: 'lucide', icon, size, color, ...o });
  const Btn = (p, label, kind = 'primary', o = {}) => {
    const pri = kind === 'primary';
    const b = Row(p, 'Button / ' + label, { height: 48, padding: [0, 24], gap: 8, justify: 'center', radius: 8, fills: fill(pri ? C.acc : C.bg), ...(pri ? {} : { stroke: line(C.line2) }), ...o });
    T(b, 'Label', label, 'label', { color: pri ? C.on : C.t1 });
    return b;
  };
  const Badge = (p, label, tone = 'accent', icon, size = 'sm', on = C.bg) => {
    const fg = { accent: C.acc, success: C.ok, warning: C.warn, danger: C.bad, neutral: C.t2, extra: C.acc2 }[tone] ?? C.acc, sm = size === 'sm';
    const L = (c) => parseInt(c.slice(3, 5), 16) > 127, dk = L(C.bg) && !L(on);
    const ink = dk ? C.on : !L(C.bg) || tone === 'neutral' ? fg : '#' + fg.slice(1, 7).match(/../g).map((h) => (parseInt(h, 16) >> 1).toString(16).padStart(2, '0')).join('');
    const b = Row(p, 'Badge / ' + label, { width: 'hug', height: sm ? 20 : 24, padding: [0, sm ? 6 : 8], gap: 4, radius: 9999, fills: fill(dk ? C.on + '1F' : tone === 'neutral' ? C.sub : fg + '1F') });
    if (icon) I(b, icon, sm ? 12 : 14, ink);
    T(b, 'Text', label, 'caption', { color: ink });
    return b;
  };
  const SK = ${JSON.stringify(SKELETON_PREFIX)};
  const Skel = (p, name, minHeight = 240, o = {}) => F(p, SK + name, { width: 'fill', minHeight, ...o });
  // minHeight is only dropped from a placeholder (skeleton height estimate); an ordinary frame keeps its minHeight.
  const Build = (id, o = {}) => {
    const n = get(id);
    const skel = n.name.startsWith(SK);
    update(id, { ...(skel ? { name: n.name.slice(SK.length), minHeight: null } : {}), ...o });
    return id;
  };
  Object.assign(g, { Palette, R, fill, line, F, Row, T, I, Btn, Badge, Skel, Build });
})()`;