// Terjemahan HTML inline-style agen → forest node Lakar. Murni/deterministik; byte gambar data URI dikembalikan
// sebagai aset tertunda. Tidak ada Chromium, JavaScript, atau jaringan. Keputusan subset mengikuti spec-write-html.
import { createHash } from 'node:crypto';
import { parseFragment, serializeOuter, type DefaultTreeAdapterTypes as P5 } from 'parse5';
import {
  alignFromCss,
  blendFromCss,
  blurFromFilterCss,
  isClearHex,
  cssColorHex,
  justifyFromCss,
  splitTopLevel as splitCss,
  textAlignFromCss,
} from '@lakar/render';
import { HTML_TAGS } from '@lakar/schema';
import { imageSize, rasterType } from '../assets.js';
import { PASTE_NAME_MAX, SvgImportError, importSvg } from '../paste/svg.js';
import {
  consume,
  cssColor,
  cssLength,
  cssSize,
  expandBox,
  fontWeightValue,
  gradientValue,
  gridTemplateValue,
  hasDecl,
  lookupCssVarToken,
  opacityValue,
  paddingValue,
  parseVarWhole,
  placementValue,
  reportUnhandled,
  shadowsValue,
  styleData,
  substituteVars,
  take,
  type StyleData,
  type TokenRef,
} from './css.js';
import { Report, WriteHtmlError, type FontLookup, type ImportedNode, type TokenMap, type WriteHtmlImport, type WriteNode } from './types.js';

type El = P5.Element;
type Child = P5.ChildNode;

type Ctx = {
  report: Report;
  fonts: FontLookup;
  tokens: TokenMap;
  assets: Map<string, Buffer>;
  styles: Map<El, StyleData>;
  cloneType?: (id: string) => string | undefined;
};

const TAGS = new Set<string>(HTML_TAGS);
const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'data', 'dfn', 'em', 'i', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var']);
const REFUSED = new Set(['script', 'iframe', 'object', 'embed']);
const BOX_ONLY = new Set(['video', 'audio', 'canvas', 'input', 'textarea', 'select', 'progress', 'meter', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'form', 'fieldset', 'legend', 'label']);
const IGNORED = new Set(['#comment', '#documentType']);
const TEXT_NAME_MAX = 40;
const DEFAULT_FAMILY = 'Inter';
const MONO_FAMILY = 'JetBrains Mono';
const SANS_GENERIC = new Set(['sans-serif', 'system-ui', 'ui-sans-serif', '-apple-system', 'blinkmacsystemfont']);
const MONO_GENERIC = new Set(['monospace', 'ui-monospace']);
const SIDES = ['top', 'right', 'bottom', 'left'] as const;

const r2 = (n: number) => {
  const v = Math.round(n * 100) / 100;
  return Object.is(v, -0) ? 0 : v;
};
const attr = (el: El, name: string): string | undefined => el.attrs.find((a) => a.name === name)?.value;
const isEl = (n: Child): n is El => typeof (n as El).tagName === 'string';
const isText = (n: Child): n is P5.TextNode => n.nodeName === '#text';

function styleOf(el: El, ctx: Ctx): StyleData {
  let hit = ctx.styles.get(el);
  if (!hit) {
    hit = styleData(attr(el, 'style'));
    ctx.styles.set(el, hit);
  }
  return hit;
}

function humanize(s: string): string | undefined {
  const w = s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').trim().toLowerCase();
  return w ? (w[0]!.toUpperCase() + w.slice(1)).slice(0, PASTE_NAME_MAX) : undefined;
}
const TAG_NAMES: Record<string, string> = {
  nav: 'Nav', header: 'Header', footer: 'Footer', main: 'Main', section: 'Section', article: 'Article', aside: 'Aside', figure: 'Figure', figcaption: 'Caption', blockquote: 'Quote', ul: 'List', ol: 'List', li: 'List item', button: 'Button', a: 'Link', img: 'Image', svg: 'SVG', form: 'Form', p: 'Paragraph', div: 'Frame',
};
function nameOf(el: El): string {
  const raw = attr(el, 'aria-label')?.trim() || attr(el, 'layer-name')?.trim() || attr(el, 'id')?.trim();
  if (raw) return raw.slice(0, PASTE_NAME_MAX);
  return humanize(attr(el, 'class')?.split(/\s+/)[0] ?? '') || TAG_NAMES[el.tagName] || (/^h[1-6]$/.test(el.tagName) ? 'Heading' : 'Frame');
}
const textName = (content: string) => content.replace(/\s+/g, ' ').trim().slice(0, TEXT_NAME_MAX) || 'Text';

function decodeDataUri(src: string): { mime: string; bytes: Buffer } | undefined {
  const m = /^data:([^,]*?),(.*)$/s.exec(src.trim());
  if (!m) return undefined;
  const meta = m[1]!.split(';');
  const mime = (meta[0] || 'text/plain').toLowerCase();
  try {
    return { mime, bytes: meta.includes('base64') ? Buffer.from(m[2]!, 'base64') : Buffer.from(decodeURIComponent(m[2]!), 'utf8') };
  } catch {
    return undefined;
  }
}
function rasterAsset(bytes: Buffer, ctx: Ctx): string | undefined {
  if (!rasterType(bytes)) return undefined;
  const sha = createHash('sha256').update(bytes).digest('hex');
  ctx.assets.set(sha, bytes);
  return sha;
}
const urlOf = (layer: string) => /^url\((['"]?)(.*)\1\)$/s.exec(layer.trim())?.[2];

// ---------------------------------------------------------------------------
// Teks dan rich text
// ---------------------------------------------------------------------------

type TStyle = {
  family?: string | TokenRef;
  weight?: number | TokenRef;
  style?: 'normal' | 'italic';
  size?: number | TokenRef;
  lineHeight?: number | TokenRef;
  letterSpacing?: number | TokenRef;
  align?: 'left' | 'center' | 'right' | 'justify';
  color?: string | TokenRef;
  decoration?: 'none' | 'underline' | 'strikethrough';
  numeric?: 'tabular';
};

const HEADING_SIZE: Record<string, number> = { h1: 32, h2: 24, h3: 18.72, h4: 16, h5: 13.28, h6: 10.72 };

function tokenTextRef(raw: string, type: 'fontFamily' | 'fontWeight' | 'fontSize' | 'lineHeight' | 'letterSpacing', ctx: Ctx, path: string, prop: string): TokenRef | undefined | null {
  const v = parseVarWhole(raw);
  if (!v) return undefined;
  const hit = lookupCssVarToken(ctx.tokens, v.name);
  if (!hit) {
    if (v.fallback !== undefined) return null;
    ctx.report.drop('value', prop, `CSS variable ${v.name} does not match a document token`, { value: raw, path });
    return undefined;
  }
  if (hit.def.type !== type) {
    ctx.report.drop('value', prop, `token ${hit.name} has type ${hit.def.type}, expected ${type}`, { value: raw, path });
    return undefined;
  }
  return { $token: hit.name };
}

function fontFamilyValue(raw: string, ctx: Ctx, path: string): string | TokenRef | undefined {
  const ref = tokenTextRef(raw, 'fontFamily', ctx, path, 'font-family');
  if (ref !== undefined && ref !== null) return ref;
  const source = ref === null ? (parseVarWhole(raw)?.fallback ?? '') : raw;
  const sub = substituteVars(source, ctx.tokens);
  if (sub === undefined) {
    ctx.report.drop('value', 'font-family', 'font-family uses an unknown token reference', { value: raw, path });
    return undefined;
  }
  const list = splitCss(sub, ',').map((f) => f.replace(/^(["'])(.*)\1$/, '$2').trim()).filter(Boolean);
  const known = (f: string): string | undefined => {
    const low = f.toLowerCase();
    if (SANS_GENERIC.has(low)) return DEFAULT_FAMILY;
    if (MONO_GENERIC.has(low)) return ctx.fonts(MONO_FAMILY) ? MONO_FAMILY : DEFAULT_FAMILY;
    return ctx.fonts(f)?.family;
  };
  let family: string | undefined;
  for (const f of list) {
    family = known(f);
    if (family) break;
  }
  if (list[0] && !known(list[0])) ctx.report.drop('font', list[0], 'font family is not registered in Lakar; falling back to the next available family or Inter', { value: raw, path });
  return family ?? DEFAULT_FAMILY;
}

function numberTokenOr(raw: string, type: 'fontWeight' | 'fontSize' | 'lineHeight' | 'letterSpacing', ctx: Ctx, path: string, prop: string, parse: (s: string) => number | undefined): number | TokenRef | undefined {
  const ref = tokenTextRef(raw, type, ctx, path, prop);
  if (ref !== undefined && ref !== null) return ref;
  const source = ref === null ? (parseVarWhole(raw)?.fallback ?? '') : raw;
  const sub = substituteVars(source, ctx.tokens);
  const n = sub === undefined ? undefined : parse(sub);
  if (n === undefined) {
    ctx.report.drop('value', prop, 'unsupported numeric typography value', { value: raw, path });
    return undefined;
  }
  return n;
}

function textStyleFor(el: El, inherited: TStyle, ctx: Ctx, path: string): TStyle {
  const st = styleOf(el, ctx);
  const out: TStyle = { ...inherited };
  // Default tag heading/strong/em diterapkan sebelum inline style; inheritance CSS tetap menang bila tidak ditulis.
  if (HEADING_SIZE[el.tagName] !== undefined) {
    out.size = HEADING_SIZE[el.tagName];
    out.weight = 700;
  }
  if (el.tagName === 'b' || el.tagName === 'strong') out.weight = 700;
  if (el.tagName === 'i' || el.tagName === 'em' || el.tagName === 'cite' || el.tagName === 'dfn' || el.tagName === 'var') out.style = 'italic';
  if (el.tagName === 'u' || el.tagName === 'ins') out.decoration = 'underline';
  if (el.tagName === 's' || el.tagName === 'del') out.decoration = 'strikethrough';
  if (el.tagName === 'code' || el.tagName === 'kbd' || el.tagName === 'samp') out.family = MONO_FAMILY;
  if (el.tagName === 'small') out.size = typeof inherited.size === 'number' ? r2(inherited.size * 0.83) : 13.28;

  const fam = take(st, 'font-family');
  if (fam !== undefined) out.family = fontFamilyValue(fam, ctx, path);
  const fs = take(st, 'font-size');
  if (fs !== undefined) {
    out.size = numberTokenOr(fs, 'fontSize', ctx, path, 'font-size', (s) => {
      const px = cssLength(s, {}, ctx.report, path, 'font-size');
      return typeof px === 'number' && px > 0 ? px : undefined;
    });
  }
  const fw = take(st, 'font-weight');
  if (fw !== undefined) {
    const ref = tokenTextRef(fw, 'fontWeight', ctx, path, 'font-weight');
    if (ref !== undefined && ref !== null) out.weight = ref;
    else {
      const source = ref === null ? (parseVarWhole(fw)?.fallback ?? '') : fw;
      const sub = substituteVars(source, ctx.tokens);
      const w = sub === undefined ? undefined : fontWeightValue(sub);
      if (w === undefined) ctx.report.drop('value', 'font-weight', 'font-weight must be 100..900, normal, bold, or a fontWeight token', { value: fw, path });
      else out.weight = w;
    }
  }
  const fst = take(st, 'font-style');
  if (fst !== undefined) {
    if (/^(italic|oblique)/.test(fst.trim())) out.style = 'italic';
    else if (fst.trim() === 'normal') out.style = 'normal';
    else ctx.report.drop('value', 'font-style', 'only normal and italic font styles are supported', { value: fst, path });
  }
  const lh = take(st, 'line-height');
  if (lh !== undefined) {
    out.lineHeight = numberTokenOr(lh, 'lineHeight', ctx, path, 'line-height', (s) => {
      const t = s.trim();
      if (/^\d*\.?\d+$/.test(t)) {
        const base = typeof out.size === 'number' ? out.size : 16;
        return r2(Number(t) * base);
      }
      const px = cssLength(t, {}, ctx.report, path, 'line-height');
      return typeof px === 'number' && px > 0 ? px : undefined;
    });
  }
  const ls = take(st, 'letter-spacing');
  if (ls !== undefined && ls.trim() !== 'normal') {
    out.letterSpacing = numberTokenOr(ls, 'letterSpacing', ctx, path, 'letter-spacing', (s) => {
      const t = s.trim();
      const em = /^(-?(?:\d+\.?\d*|\.\d+))em$/i.exec(t);
      if (em) return Number(em[1]);
      const px = cssLength(t, {}, ctx.report, path, 'letter-spacing', { negative: true });
      const base = typeof out.size === 'number' ? out.size : 16;
      return typeof px === 'number' && base > 0 ? r2(px / base) : undefined;
    });
  } else if (ls !== undefined) consume(st, 'letter-spacing');
  const align = take(st, 'text-align');
  if (align !== undefined) {
    const a = textAlignFromCss(align);
    if (a) out.align = a;
    else if (!/^(start|left|auto)$/.test(align.trim())) ctx.report.drop('value', 'text-align', 'only left/start, center, right, and justify are supported', { value: align, path });
  }
  const col = take(st, 'color');
  if (col !== undefined) out.color = cssColor(col, ctx.tokens, ctx.report, path, 'color');
  const deco = take(st, 'text-decoration') ?? take(st, 'text-decoration-line');
  consume(st, 'text-decoration', 'text-decoration-line', 'text-decoration-color', 'text-decoration-style', 'text-decoration-thickness');
  if (deco !== undefined) {
    if (deco.includes('underline')) out.decoration = 'underline';
    else if (deco.includes('line-through')) out.decoration = 'strikethrough';
    else if (deco.trim() === 'none') out.decoration = 'none';
    else ctx.report.drop('value', 'text-decoration', 'only underline, line-through, and none are supported', { value: deco, path });
  }
  const numeric = take(st, 'font-variant-numeric');
  if (numeric !== undefined) {
    if (/tabular-nums/.test(numeric)) out.numeric = 'tabular';
    else if (numeric.trim() !== 'normal') ctx.report.drop('value', 'font-variant-numeric', 'only tabular-nums is supported', { value: numeric, path });
  }
  return out;
}

type Piece = { text: string; style: TStyle };

function appendCollapsed(buf: { text: string }, raw: string): void {
  let v = raw.replace(/\s+/g, ' ');
  if (!v) return;
  if (!buf.text || /\s$/.test(buf.text)) v = v.trimStart();
  if (!v.trim()) {
    if (buf.text && !/\s$/.test(buf.text)) buf.text += ' ';
    return;
  }
  buf.text += v;
}

function collectPieces(node: Child, style: TStyle, ctx: Ctx, path: string, out: Piece[]): void {
  if (isText(node)) {
    const buf = { text: '' };
    appendCollapsed(buf, node.value);
    if (buf.text) out.push({ text: buf.text, style });
    return;
  }
  if (!isEl(node)) return;
  const el = node;
  const p = `${path}/${el.tagName}[1]`;
  if (el.tagName === 'br') {
    out.push({ text: '\n', style });
    return;
  }
  if (!INLINE.has(el.tagName) && el.tagName !== 'del' && el.tagName !== 'ins') {
    ctx.report.drop('element', el.tagName, 'non-inline content cannot be flattened into this text node', { path: p });
    return;
  }
  const next = textStyleFor(el, style, ctx, p);
  for (const c of el.childNodes) collectPieces(c, next, ctx, p, out);
  reportUnhandled(styleOf(el, ctx), p, ctx.report);
}

function flattenPieces(pieces: Piece[]): { content: string; runs: { start: number; length: number; style: Record<string, unknown> }[] } {
  // Satukan potongan whitespace dengan benar, lalu tulis run hanya untuk rentang yang berbeda dari gaya dasar.
  let content = '';
  const spans: { start: number; end: number; style: TStyle }[] = [];
  for (const piece of pieces) {
    for (const ch of piece.text) {
      if (ch === '\n') {
        content += '\n';
      } else if (/\s/.test(ch)) {
        if (content && !/[\s\n]$/.test(content)) content += ' ';
        else continue;
      } else content += ch;
      if (/\S/.test(ch) || ch === '\n') {
        const last = spans[spans.length - 1];
        if (last && last.end === content.length - 1 && JSON.stringify(last.style) === JSON.stringify(piece.style)) last.end = content.length;
        else spans.push({ start: content.length - 1, end: content.length, style: piece.style });
      }
    }
  }
  content = content.replace(/[ \t]+$/g, '');
  const base = pieces[0]?.style ?? {};
  const keys: (keyof TStyle)[] = ['family', 'weight', 'style', 'size', 'lineHeight', 'letterSpacing', 'color', 'decoration'];
  const runs: { start: number; length: number; style: Record<string, unknown> }[] = [];
  for (const s of spans) {
    if (s.start >= content.length) continue;
    const end = Math.min(s.end, content.length);
    if (end <= s.start) continue;
    const diff: Record<string, unknown> = {};
    for (const k of keys) {
      if (JSON.stringify(s.style[k]) !== JSON.stringify(base[k]) && s.style[k] !== undefined) diff[k] = s.style[k];
    }
    if (Object.keys(diff).length) runs.push({ start: s.start, length: end - s.start, style: diff });
  }
  return { content, runs };
}

function canFlatten(node: Child, ctx: Ctx): boolean {
  if (isText(node)) return true;
  if (!isEl(node)) return true;
  if (node.tagName === 'br') return true;
  if (!INLINE.has(node.tagName) && node.tagName !== 'del' && node.tagName !== 'ins') return false;
  const display = styleOf(node, ctx).values.get('display')?.trim();
  if (display && !/^inline(-block)?$/.test(display)) return false;
  return node.childNodes.every((c) => canFlatten(c, ctx));
}

function meaningfulChildren(el: El): Child[] {
  return el.childNodes.filter((c) => !IGNORED.has(c.nodeName) && (!isText(c) || /\S/.test(c.value)));
}

function visualBox(st: StyleData): boolean {
  return ['display', 'flex-direction', 'flex-wrap', 'gap', 'row-gap', 'column-gap', 'grid-template-columns', 'grid-template-rows', 'background', 'background-color', 'background-image', 'border', 'border-width', 'border-color', 'border-style', 'box-shadow', 'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'position', 'overflow', 'overflow-x', 'overflow-y'].some((p) => st.values.has(p));
}

function makeText(el: El, inherited: TStyle, ctx: Ctx, path: string): WriteNode {
  const base = textStyleFor(el, inherited, ctx, path);
  const pieces: Piece[] = [];
  for (const c of el.childNodes) collectPieces(c, base, ctx, path, pieces);
  const flat = flattenPieces(pieces);
  if (!flat.content) throw new WriteHtmlError(`elemen ${path} tidak berisi teks`);
  const node: ImportedNode = { type: 'text', name: textName(flat.content), content: flat.content, size: base.size ?? 16 };
  if (TAGS.has(el.tagName)) node.tag = el.tagName;
  if (base.family !== undefined && base.family !== DEFAULT_FAMILY) node.family = base.family;
  if (base.weight !== undefined && base.weight !== 400) node.weight = base.weight;
  if (base.style === 'italic') node.style = 'italic';
  if (base.lineHeight !== undefined) node.lineHeight = base.lineHeight;
  if (base.letterSpacing !== undefined) node.letterSpacing = base.letterSpacing;
  if (base.align !== undefined) node.align = base.align;
  if (base.color !== undefined) node.color = base.color;
  if (base.decoration !== undefined) node.decoration = base.decoration;
  if (base.numeric !== undefined) node.numeric = base.numeric;
  if (flat.runs.length) node.runs = flat.runs;
  ctx.report.texts++;
  ctx.report.layers++;
  return { kind: 'node', node, children: [], sourcePath: path };
}

// ---------------------------------------------------------------------------
// Box, layout, paint, efek
// ---------------------------------------------------------------------------

function applySizing(node: ImportedNode, st: StyleData, ctx: Ctx, path: string): void {
  for (const [prop, key] of [
    ['width', 'width'], ['height', 'height'], ['min-width', 'minWidth'], ['max-width', 'maxWidth'], ['min-height', 'minHeight'], ['max-height', 'maxHeight'],
  ] as const) {
    const raw = take(st, prop);
    if (raw === undefined) continue;
    const v = cssSize(raw, ctx.tokens, ctx.report, path, prop);
    if (v !== undefined) node[key] = v;
  }
}

function lengthSilent(raw: string): number | undefined {
  const s = raw.trim().toLowerCase();
  if (s === '0') return 0;
  const px = /^(-?(?:\d+\.?\d*|\.\d+))px$/.exec(s);
  if (px) return Number(px[1]);
  const rem = /^(-?(?:\d+\.?\d*|\.\d+))rem$/.exec(s);
  return rem ? Number(rem[1]) * 16 : undefined;
}

function marginsOf(el: El, ctx: Ctx): [number, number, number, number] | undefined {
  const st = styleOf(el, ctx);
  const vals: (number | undefined)[] = [undefined, undefined, undefined, undefined];
  for (const d of st.entries) {
    if (!d.prop.startsWith('margin')) continue;
    if (d.prop === 'margin') {
      const box = expandBox(d.value);
      if (!box) return undefined;
      const nums = box.map(lengthSilent);
      if (nums.some((n) => n === undefined)) return undefined;
      for (let i = 0; i < 4; i++) vals[i] = nums[i];
    } else {
      const side = SIDES.indexOf(d.prop.slice('margin-'.length) as (typeof SIDES)[number]);
      if (side < 0) return undefined;
      const n = lengthSilent(d.value);
      if (n === undefined) return undefined;
      vals[side] = n;
    }
  }
  // Tidak ada deklarasi margin sama sekali = nol; deklarasi yang ada tetapi tidak terurai → undefined.
  return vals.map((v) => v ?? 0) as [number, number, number, number];
}

function consumeMargins(st: StyleData): boolean {
  const props = ['margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left'];
  const hit = props.some((p) => hasDecl(st, p) && !st.consumed.has(p));
  consume(st, ...props);
  return hit;
}

function reportMargins(st: StyleData, ctx: Ctx, path: string): void {
  const pending = st.entries.filter((x) => (x.prop === 'margin' || x.prop.startsWith('margin-')) && !st.consumed.has(x.prop));
  if (!consumeMargins(st) || !pending.length) return;
  for (const d of pending) {
    ctx.report.drop('property', d.prop, 'individual margins are not represented in the Lakar model; use gap on the parent or padding when possible', { value: d.value, path });
  }
}

function tryMarginToGap(node: ImportedNode, el: El, ctx: Ctx): void {
  const layout = node.layout;
  if (layout !== 'row' && layout !== 'column') return;
  const elems = meaningfulChildren(el).filter(isEl).filter((c) => c.tagName !== 'x-lakar-clone');
  const margins = elems.map((c) => marginsOf(c, ctx));
  if (margins.some((m) => m === undefined)) return;
  const horizontal = layout === 'row';
  const lead = horizontal ? 3 : 0; // left/top
  const trail = horizontal ? 1 : 2; // right/bottom
  const crossA = horizontal ? 0 : 3;
  const crossB = horizontal ? 2 : 1;
  const gaps = margins.slice(0, -1).map((m) => m![trail]);
  const first = gaps[0] ?? 0;
  const safe = first > 0 && gaps.every((g) => g === first) && margins.every((m) => m![lead] === 0 && m![crossA] === 0 && m![crossB] === 0) && margins[margins.length - 1]![trail] === 0;
  if (!safe) return;
  if (node.gap !== undefined || node.rowGap !== undefined || node.columnGap !== undefined) return;
  if (horizontal) node.columnGap = first;
  else node.rowGap = first;
  for (const c of elems) consumeMargins(styleOf(c, ctx));
}

function applyLayout(node: ImportedNode, el: El, st: StyleData, ctx: Ctx, path: string): void {
  const display = take(st, 'display') ?? (el.tagName === 'span' ? 'inline' : 'block');
  const d = display.trim().toLowerCase();
  let layout: 'row' | 'column' | 'grid' = 'column';
  if (d === 'flex' || d === 'inline-flex') {
    const dir = (take(st, 'flex-direction') ?? 'row').trim().toLowerCase();
    if (dir.endsWith('reverse')) ctx.report.drop('value', 'flex-direction', 'reverse directions are not represented in Lakar; children are kept in source order', { value: dir, path });
    layout = dir.startsWith('column') ? 'column' : 'row';
  } else if (d === 'grid' || d === 'inline-grid') {
    layout = 'grid';
  } else if (d === 'inline' || d === 'inline-block') {
    ctx.report.drop('value', 'display', 'display:inline has no separate inline box model in Lakar; the element was imported as a layer', { value: d, path });
  } else if (!/^(block|flow-root|contents)?$/.test(d)) {
    ctx.report.drop('value', 'display', 'only flex, grid, block, and inline-ish display values are supported in v1', { value: d, path });
  }
  node.layout = layout;
  ctx.report.autoLayout++;

  const align = take(st, 'align-items');
  if (align !== undefined) {
    const a = alignFromCss(align);
    if (a) node.align = a;
    else ctx.report.drop('value', 'align-items', 'only start, center, end, and stretch alignment are supported', { value: align, path });
  }
  const justify = take(st, 'justify-content');
  if (justify !== undefined) {
    const j = justifyFromCss(justify);
    if (j) node.justify = j;
    else ctx.report.drop('value', 'justify-content', 'only start, center, end, and space-between are supported', { value: justify, path });
  }
  const wrap = take(st, 'flex-wrap');
  if (wrap !== undefined) {
    if (wrap.trim() === 'wrap') node.wrap = true;
    else if (wrap.trim() !== 'nowrap') ctx.report.drop('value', 'flex-wrap', 'only wrap and nowrap are supported', { value: wrap, path });
  }
  const gap = take(st, 'gap');
  if (gap !== undefined) {
    const parts = splitCss(gap, ' ');
    const row = parts[0] ? cssLength(parts[0], ctx.tokens, ctx.report, path, 'row-gap') : undefined;
    const col = (parts[1] ?? parts[0]) ? cssLength(parts[1] ?? parts[0]!, ctx.tokens, ctx.report, path, 'column-gap') : undefined;
    if (parts.length > 2) ctx.report.drop('value', 'gap', 'gap accepts at most row and column values', { value: gap, path });
    if (row !== undefined) node.rowGap = row;
    if (col !== undefined) node.columnGap = col;
  }
  for (const [prop, key] of [['row-gap', 'rowGap'], ['column-gap', 'columnGap']] as const) {
    const raw = take(st, prop);
    if (raw !== undefined) {
      const v = cssLength(raw, ctx.tokens, ctx.report, path, prop);
      if (v !== undefined) node[key] = v;
    }
  }
  if (node.rowGap !== undefined && node.columnGap !== undefined && JSON.stringify(node.rowGap) === JSON.stringify(node.columnGap)) {
    node.gap = node.rowGap;
    delete node.rowGap;
    delete node.columnGap;
  }

  for (const [prop, key] of [['grid-template-columns', 'gridTemplateColumns'], ['grid-template-rows', 'gridTemplateRows']] as const) {
    const raw = take(st, prop);
    if (raw !== undefined) {
      const v = gridTemplateValue(raw);
      if (v) node[key] = v;
      else ctx.report.drop('value', prop, 'grid templates support px, fr, auto, minmax(), and numeric repeat() only', { value: raw, path });
    }
  }

  // Padding shorthand dan longhand diproses berurutan kaskade sederhana.
  const pad: (number | TokenRef | undefined)[] = [undefined, undefined, undefined, undefined];
  let padSeen = false;
  for (const entry of st.entries) {
    if (entry.prop === 'padding') {
      const box = expandBox(entry.value);
      if (!box) {
        ctx.report.drop('value', 'padding', 'padding accepts one to four length values', { value: entry.value, path });
        continue;
      }
      box.forEach((raw, i) => {
        pad[i] = cssLength(raw, ctx.tokens, ctx.report, path, 'padding');
      });
      padSeen = true;
    } else if (entry.prop.startsWith('padding-')) {
      const side = SIDES.indexOf(entry.prop.slice('padding-'.length) as (typeof SIDES)[number]);
      if (side >= 0) {
        pad[side] = cssLength(entry.value, ctx.tokens, ctx.report, path, entry.prop);
        padSeen = true;
      }
    }
  }
  consume(st, 'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left');
  if (padSeen) {
    const vals = pad.map((v) => v ?? 0) as (number | TokenRef)[];
    const zero = vals.every((v) => v === 0);
    if (!zero) node.padding = paddingValue(vals, false);
  }
}

function applyPaint(node: ImportedNode, st: StyleData, ctx: Ctx, path: string): void {
  const fills: Record<string, unknown>[] = [];
  const bgc = take(st, 'background-color');
  if (bgc !== undefined) {
    const c = cssColor(bgc, ctx.tokens, ctx.report, path, 'background-color');
    if (c !== undefined && !(typeof c === 'string' && isClearHex(c))) fills.push({ type: 'solid', color: c });
  }
  const bg = take(st, 'background');
  if (bg !== undefined) {
    // Shorthand aman v1: satu warna atau satu gradien/url sederhana. Bentuk multi-layer/position kompleks dilaporkan.
    const trimmed = bg.trim();
    if (/^(linear|conic)-gradient\(/.test(trimmed)) {
      const g = gradientValue(trimmed, ctx.tokens);
      if (g) fills.push(g);
      else ctx.report.drop('value', 'background', 'only simple linear/conic gradients are supported in background shorthand', { value: bg, path });
    } else {
      const substituted = substituteVars(trimmed, ctx.tokens);
      const simpleColor = substituted !== undefined ? cssColorHex(substituted) : undefined;
      if (simpleColor !== undefined || trimmed.startsWith('var(')) {
        const color = cssColor(trimmed, ctx.tokens, ctx.report, path, 'background');
        if (color !== undefined && fills.length === 0) fills.push({ type: 'solid', color });
      } else ctx.report.drop('value', 'background', 'complex background shorthand is not supported in v1; use background-color and background-image longhands', { value: bg, path });
    }
  }
  const images = take(st, 'background-image');
  if (images !== undefined && images.trim() !== 'none') {
    const layers = splitCss(images, ',');
    const sizes = splitCss(take(st, 'background-size') ?? 'auto', ',');
    const repeats = splitCss(take(st, 'background-repeat') ?? 'repeat', ',');
    const own: Record<string, unknown>[] = [];
    layers.forEach((layer, i) => {
      const url = urlOf(layer);
      if (url !== undefined) {
        if (!url.startsWith('data:')) {
          ctx.report.drop('request', 'background-image', 'external images are never fetched by write_html; embed a raster data URI', { value: url.slice(0, 120), path });
          return;
        }
        const data = decodeDataUri(url);
        const sha = data && rasterAsset(data.bytes, ctx);
        if (!sha) {
          ctx.report.drop('value', 'background-image', 'only raster PNG/JPEG/WebP/GIF data URIs can become image fills', { value: 'data URI', path });
          return;
        }
        const size = (sizes[i] ?? sizes[0] ?? 'auto').trim();
        const repeat = (repeats[i] ?? repeats[0] ?? 'repeat').trim();
        let fit: string | undefined;
        if (size === 'cover' || size === 'contain') fit = size;
        else if (size === '100% 100%') fit = 'fill';
        else if (/^auto( auto)?$/.test(size) && /^repeat( repeat)?$/.test(repeat)) fit = 'tile';
        if (!fit) {
          ctx.report.drop('value', 'background-size', 'only cover, contain, 100% 100%, and auto repeat tiling are supported; using cover', { value: size, path });
          fit = 'cover';
        }
        own.push({ type: 'image', assetId: sha, fit });
        ctx.report.images++;
        return;
      }
      const g = gradientValue(layer, ctx.tokens);
      if (g) own.push(g);
      else ctx.report.drop('value', 'background-image', 'only linear-gradient, conic-gradient, and raster data URI images are supported', { value: layer.slice(0, 120), path });
    });
    fills.push(...own.reverse());
  } else {
    consume(st, 'background-size', 'background-repeat');
  }
  consume(st, 'background-position', 'background-origin', 'background-clip', 'background-attachment');
  if (fills.length) node.fills = fills;

  // Border: parsing shorthand sederhana + longhand per sisi.
  const bw: (number | TokenRef | undefined)[] = [undefined, undefined, undefined, undefined];
  const bc: (string | TokenRef | undefined)[] = [undefined, undefined, undefined, undefined];
  const bs: (string | undefined)[] = [undefined, undefined, undefined, undefined];
  const applyBorderWords = (raw: string) => {
    const parts = splitCss(raw, ' ');
    for (const p of parts) {
      const len = lengthSilent(p);
      if (len !== undefined) for (let i = 0; i < 4; i++) bw[i] = len;
      else if (/^(none|solid|dashed|dotted|double|hidden)$/.test(p)) for (let i = 0; i < 4; i++) bs[i] = p;
      else {
        const c = cssColor(p, ctx.tokens, ctx.report, path, 'border-color');
        if (c !== undefined) for (let i = 0; i < 4; i++) bc[i] = c;
      }
    }
  };
  for (const entry of st.entries) {
    if (entry.prop === 'border') applyBorderWords(entry.value);
    else if (entry.prop === 'border-width') {
      const box = expandBox(entry.value)?.map((x) => cssLength(x, ctx.tokens, ctx.report, path, entry.prop));
      if (box) for (let i = 0; i < 4; i++) bw[i] = box[i];
    } else if (entry.prop === 'border-color') {
      const box = expandBox(entry.value)?.map((x) => cssColor(x, ctx.tokens, ctx.report, path, entry.prop));
      if (box) for (let i = 0; i < 4; i++) bc[i] = box[i];
    } else if (entry.prop === 'border-style') {
      const parts = expandBox(entry.value);
      if (parts) for (let i = 0; i < 4; i++) bs[i] = parts[i];
    } else if (/^border-(top|right|bottom|left)$/.test(entry.prop)) {
      const side = SIDES.indexOf(entry.prop.slice('border-'.length) as (typeof SIDES)[number]);
      const beforeW = bw[side];
      const beforeC = bc[side];
      const beforeS = bs[side];
      // Terapkan kata-kata hanya ke sisi ini.
      for (const p of splitCss(entry.value, ' ')) {
        const len = cssLength(p, ctx.tokens, ctx.report, path, entry.prop);
        if (len !== undefined) bw[side] = len;
        else if (/^(none|solid|dashed|dotted|double|hidden)$/.test(p)) bs[side] = p;
        else {
          const c = cssColor(p, ctx.tokens, ctx.report, path, entry.prop);
          if (c !== undefined) bc[side] = c;
        }
      }
      void beforeW; void beforeC; void beforeS;
    } else if (/^border-(top|right|bottom|left)-(width|color|style)$/.test(entry.prop)) {
      const [, sideName, kind] = /^border-(top|right|bottom|left)-(width|color|style)$/.exec(entry.prop)!;
      const side = SIDES.indexOf(sideName as (typeof SIDES)[number]);
      if (kind === 'width') bw[side] = cssLength(entry.value, ctx.tokens, ctx.report, path, entry.prop);
      else if (kind === 'color') bc[side] = cssColor(entry.value, ctx.tokens, ctx.report, path, entry.prop);
      else bs[side] = entry.value.trim();
    }
  }
  consume(st, 'border', 'border-width', 'border-color', 'border-style', ...SIDES.map((s) => `border-${s}`), ...SIDES.flatMap((s) => [`border-${s}-width`, `border-${s}-color`, `border-${s}-style`]));
  const active = SIDES.map((side, i) => ({ side, w: bw[i], color: bc[i], style: bs[i] ?? 'solid' })).filter((b) => typeof b.w === 'object' || (typeof b.w === 'number' && b.w > 0));
  if (active.length) {
    const first = active[0]!;
    const same = active.filter((b) => JSON.stringify(b.w) === JSON.stringify(first.w) && JSON.stringify(b.color) === JSON.stringify(first.color));
    if (same.length !== active.length) ctx.report.drop('value', 'border', 'conflicting per-side border widths/colors cannot be represented exactly; the first active side is used', { path });
    if (!active.every((b) => b.style === 'solid')) ctx.report.drop('value', 'border-style', 'only solid borders are supported', { path });
    if (first.color !== undefined) node.stroke = { color: first.color, width: first.w ?? 1, align: 'inside', ...(same.length < 4 ? { sides: same.map((b) => b.side) } : {}) };
  }

  const radiusRaw = take(st, 'border-radius');
  const cornerProps = ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'] as const;
  const corners: (number | TokenRef | undefined)[] = [undefined, undefined, undefined, undefined];
  let radiusSeen = false;
  if (radiusRaw !== undefined) {
    if (radiusRaw.includes('/')) ctx.report.drop('value', 'border-radius', 'elliptical slash radii are not supported', { value: radiusRaw, path });
    else {
      const box = expandBox(radiusRaw);
      if (!box) ctx.report.drop('value', 'border-radius', 'border-radius accepts one to four values', { value: radiusRaw, path });
      else {
        box.forEach((raw, i) => {
          corners[i] = cssLength(raw, ctx.tokens, ctx.report, path, 'border-radius');
        });
        radiusSeen = true;
      }
    }
  }
  cornerProps.forEach((prop, i) => {
    const raw = take(st, prop);
    if (raw !== undefined) {
      corners[i] = cssLength(raw, ctx.tokens, ctx.report, path, prop);
      radiusSeen = true;
    }
  });
  if (radiusSeen) {
    const vals = corners.map((v) => v ?? 0) as (number | TokenRef)[];
    const same = vals.every((v) => JSON.stringify(v) === JSON.stringify(vals[0]));
    node.radius = same ? vals[0]! : vals;
  }

  const sh = take(st, 'box-shadow');
  if (sh !== undefined) {
    const v = shadowsValue(sh, ctx.tokens, ctx.report, path, 'box-shadow');
    if (v?.length) node.shadows = v;
  }
}

type Mat2 = [number, number, number, number, number, number];
const MAT_IDENTITY: Mat2 = [1, 0, 0, 1, 0, 0];
const matMul = (m: Mat2, n: Mat2): Mat2 => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

function angleDeg(raw: string, unit: string): number | undefined {
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  const u = unit.toLowerCase();
  return u === 'deg' ? n : u === 'turn' ? n * 360 : u === 'grad' ? n * 0.9 : u === 'rad' ? (n * 180) / Math.PI : undefined;
}

function lengthArg(raw: string | undefined, ctx: Ctx): number | undefined {
  if (raw === undefined) return undefined;
  return lengthSilent(substituteVars(raw, ctx.tokens) ?? raw);
}

/**
 * Urai daftar fungsi transform 2D yang masih punya padanan skema v16. Fungsi scale/skew/3D membuat seluruh
 * transform ditolak (jangan mengambil sebagian secara diam-diam); rotate+translate boleh digabung.
 */
function transformMatrix2d(raw: string, ctx: Ctx): Mat2 | undefined {
  let m = MAT_IDENTITY;
  let seen = false;
  const re = /([a-zA-Z][\w-]*)\(((?:[^()]|\([^()]*\))*)\)/g;
  for (const hit of raw.matchAll(re)) {
    seen = true;
    const fn = hit[1]!.toLowerCase();
    const inner = hit[2]!.trim();
    const comma = inner.includes(',');
    const args = splitCss(inner, comma ? ',' : ' ');
    let n: Mat2 | undefined;
    if (fn === 'rotate' && args.length === 1) {
      const a = /^(-?(?:\d+\.?\d*|\.\d+))(deg|turn|rad|grad)$/i.exec(args[0]!);
      const deg = a ? angleDeg(a[1]!, a[2]!) : undefined;
      if (deg === undefined) return undefined;
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      n = [cos, sin, -sin, cos, 0, 0];
    } else if ((fn === 'translate' || fn === 'translatex' || fn === 'translatey')) {
      const tx = fn === 'translatey' ? 0 : lengthArg(args[0], ctx);
      const ty = fn === 'translate' ? (args.length === 1 ? 0 : lengthArg(args[1], ctx)) : fn === 'translatex' ? 0 : lengthArg(args[0], ctx);
      if (tx === undefined || ty === undefined || (fn === 'translate' && args.length > 2) || (fn !== 'translate' && args.length !== 1)) return undefined;
      n = [1, 0, 0, 1, tx, ty];
    } else if (fn === 'matrix' && args.length === 6) {
      const vals = args.map((x) => Number(x.trim()));
      if (vals.some((v) => !Number.isFinite(v))) return undefined;
      n = vals as Mat2;
    } else return undefined;
    m = matMul(m, n);
  }
  const stripped = raw.replace(re, '').trim();
  if (!seen || stripped) return undefined;
  return m;
}

function applyPositionAndEffects(node: ImportedNode, st: StyleData, ctx: Ctx, path: string): void {
  const pos = take(st, 'position');
  let absolute = false;
  if (pos !== undefined) {
    const p = pos.trim().toLowerCase();
    if (p === 'absolute') absolute = true;
    else if (p === 'fixed' || p === 'sticky') ctx.report.drop('value', 'position', `position:${p} is viewport/scroll dependent and is not supported`, { value: pos, path });
    else if (p === 'relative') {
      // relative tanpa offset tidak mengubah model; offsetnya butuh layout engine.
    } else if (p !== 'static' && p !== 'initial' && p !== 'inherit') ctx.report.drop('value', 'position', 'only absolute, relative, and static positioning are supported', { value: pos, path });
  }
  const left = take(st, 'left');
  const top = take(st, 'top');
  const right = take(st, 'right');
  const bottom = take(st, 'bottom');
  let x: number | undefined;
  let y: number | undefined;
  if (left !== undefined) {
    const v = cssLength(left, ctx.tokens, ctx.report, path, 'left', { negative: true });
    if (typeof v === 'number') x = v;
    else if (v !== undefined) ctx.report.drop('value', 'left', 'position offsets cannot be token references in schema v16', { value: left, path });
  }
  if (top !== undefined) {
    const v = cssLength(top, ctx.tokens, ctx.report, path, 'top', { negative: true });
    if (typeof v === 'number') y = v;
    else if (v !== undefined) ctx.report.drop('value', 'top', 'position offsets cannot be token references in schema v16', { value: top, path });
  }
  if (right !== undefined) ctx.report.drop('property', 'right', 'right/bottom positioning requires resolved parent bounds and is not supported in v1', { value: right, path });
  if (bottom !== undefined) ctx.report.drop('property', 'bottom', 'right/bottom positioning requires resolved parent bounds and is not supported in v1', { value: bottom, path });
  if (absolute) {
    node.position = 'absolute';
    if (x !== undefined) node.x = x;
    if (y !== undefined) node.y = y;
  } else if (x !== undefined || y !== undefined) {
    ctx.report.drop('value', 'position', 'left/top offsets on non-absolute elements require layout engine resolution', { path });
  }

  const transform = take(st, 'transform');
  if (transform !== undefined && transform.trim() !== 'none') {
    const t = transform.trim();
    const m = transformMatrix2d(t, ctx);
    if (m) {
      const [a, b, c, d, tx, ty] = m;
      const eps = 1e-4;
      const pureRotation = Math.abs(a - d) <= eps && Math.abs(b + c) <= eps && Math.abs(a * a + b * b - 1) <= 1e-3;
      if (!pureRotation) {
        ctx.report.drop('transform', 'transform', 'scale/skew/3D transforms are not representable in schema v16; only rotation (and absolute px translate) are preserved', { value: transform, path });
      } else {
        const rot = r2((Math.atan2(b, a) * 180) / Math.PI);
        if (rot !== 0) node.rotation = rot;
        if (Math.abs(tx) > eps || Math.abs(ty) > eps) {
          if (absolute) {
            node.x = r2((typeof node.x === 'number' ? node.x : 0) + tx);
            node.y = r2((typeof node.y === 'number' ? node.y : 0) + ty);
          } else ctx.report.drop('transform', 'transform', 'translate() is only preserved for absolutely positioned elements with px lengths', { value: transform, path });
        }
      }
    } else ctx.report.drop('transform', 'transform', 'scale/skew/3D transforms are not representable in schema v16; only rotation (and absolute px translate) are preserved', { value: transform, path });
  }
  const origin = take(st, 'transform-origin');
  if (origin !== undefined && origin.trim() !== '50% 50%') ctx.report.drop('transform', 'transform-origin', 'custom transform origins are not representable in schema v16', { value: origin, path });

  const op = take(st, 'opacity');
  if (op !== undefined) {
    const v = opacityValue(op);
    if (v === undefined) ctx.report.drop('value', 'opacity', 'opacity must be a number 0..1 or percentage', { value: op, path });
    else if (v < 1) node.opacity = v;
  }
  const vis = take(st, 'visibility');
  if (vis !== undefined && (vis.trim() === 'hidden' || vis.trim() === 'collapse')) {
    node.opacity = 0;
    ctx.report.drop('value', 'visibility', 'visibility:hidden is approximated as opacity 0', { value: vis, path });
  }
  const blend = take(st, 'mix-blend-mode');
  if (blend !== undefined && blend.trim() !== 'normal') {
    if (blendFromCss(blend)) node.blend = blend.trim();
    else ctx.report.drop('value', 'mix-blend-mode', 'blend mode is not in the Lakar blend enum', { value: blend, path });
  }
  const filter = take(st, 'filter');
  if (filter !== undefined && filter.trim() !== 'none') {
    const b = blurFromFilterCss(filter);
    if (b === undefined) ctx.report.drop('property', 'filter', 'only blur(px) filters are supported', { value: filter, path });
    else if (b > 0) node.blur = b;
  }
  const backdrop = take(st, 'backdrop-filter');
  if (backdrop !== undefined && backdrop.trim() !== 'none') {
    const b = blurFromFilterCss(backdrop);
    if (b === undefined) ctx.report.drop('property', 'backdrop-filter', 'only blur(px) backdrop filters are supported', { value: backdrop, path });
    else if (b > 0) node.backdropBlur = b;
  }
  const overflow = take(st, 'overflow');
  const ox = take(st, 'overflow-x');
  const oy = take(st, 'overflow-y');
  const ovs = [overflow, ox, oy].filter((v): v is string => v !== undefined);
  if (ovs.length) {
    if (ovs.some((v) => /^(hidden|clip)$/.test(v.trim()))) node.clip = true;
    else if (ovs.some((v) => /^(auto|scroll)$/.test(v.trim()))) {
      node.clip = true;
      ctx.report.drop('value', 'overflow', 'scrolling overflow is clipped in the static document model; scroll interaction is not imported', { value: ovs.join(' '), path });
    }
  }
  consume(st, 'z-index', 'outline', 'outline-color', 'outline-style', 'outline-width', 'clip-path', 'mask-image', 'float', 'clear', 'box-sizing');
  if (hasDecl(st, 'z-index') && absolute) ctx.report.drop('property', 'z-index', 'Lakar z-order is child order; use element order instead', { value: st.values.get('z-index'), path });
  for (const p of ['outline', 'outline-color', 'outline-style', 'outline-width']) if (hasDecl(st, p)) ctx.report.drop('property', 'outline', 'outlines are not part of the Lakar paint model', { value: st.values.get(p), path });
  if (hasDecl(st, 'clip-path')) ctx.report.drop('property', 'clip-path', 'clip-path is not supported in schema v16', { value: st.values.get('clip-path'), path });
  if (hasDecl(st, 'mask-image')) ctx.report.drop('property', 'mask-image', 'masks are not supported in schema v16', { value: st.values.get('mask-image'), path });
  if (hasDecl(st, 'float')) ctx.report.drop('property', 'float', 'float layout is not supported; use flex or grid', { value: st.values.get('float'), path });
  if (hasDecl(st, 'clear')) ctx.report.drop('property', 'clear', 'float layout is not supported; use flex or grid', { value: st.values.get('clear'), path });
  if (hasDecl(st, 'box-sizing')) ctx.report.drop('property', 'box-sizing', 'Lakar boxes always use border-box sizing; the declaration is unnecessary', { value: st.values.get('box-sizing'), path });
}

function applyChildPlacement(node: ImportedNode, st: StyleData, parentLayout: string | undefined, ctx: Ctx, path: string): void {
  const grow = take(st, 'flex-grow');
  const shrink = take(st, 'flex-shrink');
  const basis = take(st, 'flex-basis');
  const flex = take(st, 'flex');
  const mainKey = parentLayout === 'row' ? 'width' : parentLayout === 'column' ? 'height' : undefined;
  const crossKey = parentLayout === 'row' ? 'height' : parentLayout === 'column' ? 'width' : undefined;
  if (flex !== undefined) {
    const parts = splitCss(flex, ' ');
    const g = Number(parts[0]);
    if (mainKey && Number.isFinite(g) && g > 0) node[mainKey] = 'fill';
    const b = parts.find((p) => lengthSilent(p) !== undefined);
    if (mainKey && b) {
      const v = lengthSilent(b);
      if (v !== undefined && g <= 0) node[mainKey] = v;
    }
    if (!mainKey || (!Number.isFinite(g) && !b)) ctx.report.drop('value', 'flex', 'only flex-grow and px flex-basis can be mapped, and only inside a flex parent', { value: flex, path });
  } else {
    if (grow !== undefined) {
      const g = Number(grow);
      if (mainKey && Number.isFinite(g) && g > 0) node[mainKey] = 'fill';
      else ctx.report.drop('value', 'flex-grow', 'flex-grow only maps inside a row/column flex parent', { value: grow, path });
    }
    if (basis !== undefined && basis.trim() !== 'auto') {
      const v = cssLength(basis, ctx.tokens, ctx.report, path, 'flex-basis');
      if (mainKey && typeof v === 'number') node[mainKey] = v;
      else if (v !== undefined) ctx.report.drop('value', 'flex-basis', 'flex-basis only maps to fixed sizes inside a flex parent', { value: basis, path });
    }
  }
  if (shrink !== undefined && shrink.trim() !== '1') ctx.report.drop('property', 'flex-shrink', 'flex-shrink behavior is not represented in the Lakar model', { value: shrink, path });
  const self = take(st, 'align-self');
  if (self !== undefined && crossKey) {
    const a = alignFromCss(self);
    if (a === 'start' || a === 'end' || a === 'center') node[crossKey] = 'hug';
    else if (a === 'stretch') node[crossKey] = 'fill';
    else ctx.report.drop('value', 'align-self', 'align-self only supports start/center/end/stretch', { value: self, path });
  } else if (self !== undefined) ctx.report.drop('property', 'align-self', 'align-self only maps inside a row/column flex parent', { value: self, path });

  const gridCol = take(st, 'grid-column');
  const gridRow = take(st, 'grid-row');
  const splitLine = (raw: string): [string, string] => {
    const parts = splitCss(raw, ' ').join(' ').split('/').map((x) => x.trim());
    return [parts[0] || 'auto', parts[1] || 'auto'];
  };
  const cs = take(st, 'grid-column-start');
  const ce = take(st, 'grid-column-end');
  const rs = take(st, 'grid-row-start');
  const re = take(st, 'grid-row-end');
  if (gridCol !== undefined || cs !== undefined || ce !== undefined) {
    const [a, b] = gridCol !== undefined ? splitLine(gridCol) : [cs ?? 'auto', ce ?? 'auto'];
    const p = placementValue(a, b);
    if (p && Object.keys(p).length) node.gridColumn = p;
    else ctx.report.drop('value', 'grid-column', 'grid placement supports numeric lines and span N only', { value: gridCol ?? `${a} / ${b}`, path });
  }
  if (gridRow !== undefined || rs !== undefined || re !== undefined) {
    const [a, b] = gridRow !== undefined ? splitLine(gridRow) : [rs ?? 'auto', re ?? 'auto'];
    const p = placementValue(a, b);
    if (p && Object.keys(p).length) node.gridRow = p;
    else ctx.report.drop('value', 'grid-row', 'grid placement supports numeric lines and span N only', { value: gridRow ?? `${a} / ${b}`, path });
  }
}

function applyBox(node: ImportedNode, el: El, ctx: Ctx, path: string, parentLayout?: string): void {
  const st = styleOf(el, ctx);
  applySizing(node, st, ctx, path);
  applyChildPlacement(node, st, parentLayout, ctx, path);
  applyPositionAndEffects(node, st, ctx, path);
  applyPaint(node, st, ctx, path);
  if (node.type === 'frame') applyLayout(node, el, st, ctx, path);
  reportMargins(st, ctx, path);
}

function reportAttributes(el: El, ctx: Ctx, path: string): void {
  for (const a of el.attrs) {
    if (a.name.startsWith('on')) ctx.report.drop('attribute', a.name, 'event handlers are never imported or executed', { value: a.value.slice(0, 80), path });
  }
}

// ---------------------------------------------------------------------------
// Elemen khusus
// ---------------------------------------------------------------------------

function importImage(el: El, ctx: Ctx, path: string, parentLayout?: string): WriteNode | undefined {
  const src = attr(el, 'src') ?? '';
  const name = attr(el, 'alt')?.trim() || nameOf(el);
  if (!src.startsWith('data:')) {
    ctx.report.drop('request', 'img', 'external images are never fetched by write_html; embed a raster data URI or import the image first', { value: src.slice(0, 120) || '(missing src)', path });
    return undefined;
  }
  const data = decodeDataUri(src);
  const sha = data && rasterAsset(data.bytes, ctx);
  if (!data || !sha) {
    ctx.report.drop('value', 'img', 'only raster PNG/JPEG/WebP/GIF data URIs can become image fills', { path });
    return undefined;
  }
  const dim = imageSize(data.bytes);
  const node: ImportedNode = { type: 'rect', name: name.slice(0, PASTE_NAME_MAX) || 'Image', width: dim?.width ?? 100, height: dim?.height ?? 100, fills: [{ type: 'image', assetId: sha, fit: 'cover' }] };
  applyBox(node, el, ctx, path, parentLayout);
  if (!hasDecl(styleOf(el, ctx), 'width') && dim) node.width = dim.width;
  if (!hasDecl(styleOf(el, ctx), 'height') && dim) node.height = dim.height;
  const fit = take(styleOf(el, ctx), 'object-fit');
  if (fit !== undefined) {
    const f = fit.trim();
    if (f === 'cover' || f === 'contain' || f === 'fill') (node.fills as Record<string, unknown>[])[0]!.fit = f;
    else if (f === 'scale-down') {
      (node.fills as Record<string, unknown>[])[0]!.fit = 'contain';
      ctx.report.drop('value', 'object-fit', 'scale-down is approximated as contain', { value: fit, path });
    } else if (f !== 'none') ctx.report.drop('value', 'object-fit', 'only cover, contain, fill, and scale-down are supported', { value: fit, path });
  }
  reportUnhandled(styleOf(el, ctx), path, ctx.report);
  ctx.report.images++;
  ctx.report.layers++;
  return { kind: 'node', node, children: [], sourcePath: path };
}

function importInlineSvg(el: El, ctx: Ctx, path: string, parentLayout?: string): WriteNode | undefined {
  let imported;
  try {
    imported = importSvg(serializeOuter(el), { name: nameOf(el) });
  } catch (e) {
    if (e instanceof SvgImportError) ctx.report.drop('element', 'svg', `inline SVG could not be converted: ${e.message}`, { path });
    else throw e;
    return undefined;
  }
  for (const d of imported.dropped) ctx.report.drop(d.kind === 'element' ? 'element' : d.kind === 'attribute' ? 'attribute' : 'value', d.name, 'SVG feature is not supported by the Lakar vector importer', { path });
  const node = imported.node as ImportedNode;
  applyBox(node, el, ctx, path, parentLayout);
  // Koordinat SVG adalah sistem vektor absolutnya sendiri; jangan ubah frame hasil importer menjadi auto-layout HTML.
  if (node.type === 'frame' && !hasDecl(styleOf(el, ctx), 'display')) {
    delete node.layout;
    delete node.gap;
    delete node.rowGap;
    delete node.columnGap;
    delete node.align;
    delete node.justify;
    delete node.wrap;
  }
  reportUnhandled(styleOf(el, ctx), path, ctx.report);
  ctx.report.vectors += imported.paths;
  const wrap = (c: ImportedNode): WriteNode => ({ kind: 'node', node: c, children: (c.children ?? []).map(wrap), sourcePath: path });
  const children = (node.children ?? []).map(wrap);
  const count = (w: WriteNode): number => 1 + (w.kind === 'node' ? w.children.reduce((n, c) => n + count(c), 0) : 0);
  ctx.report.layers += count({ kind: 'node', node, children, sourcePath: path });
  return { kind: 'node', node, children, sourcePath: path };
}

function cloneNode(el: El, ctx: Ctx, path: string): WriteNode | undefined {
  const id = attr(el, 'node-id')?.trim();
  if (!id) {
    ctx.report.drop('element', 'x-lakar-clone', 'clone tag requires node-id="…" and was skipped', { path });
    return undefined;
  }
  const sourceType = ctx.cloneType?.(id);
  const patch: Record<string, unknown> = {};
  const customName = attr(el, 'layer-name')?.trim();
  if (customName) patch.name = customName.slice(0, PASTE_NAME_MAX);
  applyBox(patch as ImportedNode, el, ctx, path);
  // Patch clone divalidasi terhadap tipe sumber. Properti layout/paint yang tidak cocok tipe tidak dikirim.
  const allowed: Record<string, Set<string>> = {
    frame: new Set(['name', 'layout', 'gap', 'padding', 'align', 'justify', 'gridTemplateColumns', 'gridTemplateRows', 'columnGap', 'rowGap', 'wrap', 'width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'clip', 'position', 'x', 'y', 'fills', 'stroke', 'radius', 'opacity', 'blend', 'blur', 'backdropBlur', 'rotation', 'shadows', 'gridColumn', 'gridRow']),
    rect: new Set(['name', 'width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'position', 'x', 'y', 'fills', 'stroke', 'radius', 'opacity', 'blend', 'blur', 'backdropBlur', 'rotation', 'shadows', 'gridColumn', 'gridRow']),
    text: new Set(['name', 'width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'position', 'x', 'y', 'opacity', 'blend', 'blur', 'backdropBlur', 'rotation', 'shadows', 'gridColumn', 'gridRow']),
    ellipse: new Set(['name', 'width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'position', 'x', 'y', 'fills', 'stroke', 'opacity', 'blend', 'blur', 'backdropBlur', 'rotation', 'shadows', 'gridColumn', 'gridRow']),
    path: new Set(['name', 'width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'position', 'x', 'y', 'fills', 'stroke', 'opacity', 'blend', 'blur', 'backdropBlur', 'rotation', 'shadows', 'gridColumn', 'gridRow']),
    icon: new Set(['name', 'width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'position', 'x', 'y', 'opacity', 'blend', 'blur', 'backdropBlur', 'rotation', 'shadows', 'gridColumn', 'gridRow']),
    instance: new Set(['name', 'width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'position', 'x', 'y', 'gridColumn', 'gridRow']),
  };
  if (sourceType && allowed[sourceType]) {
    for (const k of Object.keys(patch)) {
      if (!allowed[sourceType]!.has(k)) {
        delete patch[k];
        ctx.report.drop('value', 'x-lakar-clone style', `style override ${k} is not valid on a cloned ${sourceType}`, { path });
      }
    }
  }
  reportMargins(styleOf(el, ctx), ctx, path);
  reportUnhandled(styleOf(el, ctx), path, ctx.report);
  reportAttributes(el, ctx, path);
  ctx.report.clones++;
  return { kind: 'clone', sourceId: id, patch, sourcePath: path };
}

// ---------------------------------------------------------------------------
// Rekursi struktur
// ---------------------------------------------------------------------------

function childPath(parent: string, el: El, counts: Map<string, number>): string {
  const key = `${parent}/${el.tagName}`;
  const n = (counts.get(key) ?? 0) + 1;
  counts.set(key, n);
  return `${parent}/${el.tagName}[${n}]`;
}

function translateElement(el: El, inherited: TStyle, ctx: Ctx, path: string, parentLayout?: string): WriteNode | undefined {
  const tag = el.tagName;
  const st = styleOf(el, ctx);
  reportAttributes(el, ctx, path);
  if (tag === 'x-lakar-clone') return cloneNode(el, ctx, path);
  if (REFUSED.has(tag)) {
    ctx.report.drop('element', tag, tag === 'script' || tag === 'iframe' ? 'refused for security/sandboxing; scripts and embedded documents are never imported' : 'replaced embedded content is not supported in v1', { path });
    consume(st, ...st.entries.map((d) => d.prop));
    return undefined;
  }
  if (tag === 'style') {
    ctx.report.drop('element', 'style', 'style blocks are not executed or imported in v1; write equivalent declarations inline', { path });
    return undefined;
  }
  if (tag === 'template' || tag === 'slot' || tag === 'noscript') {
    ctx.report.drop('element', tag, 'this HTML element is not supported in write_html v1', { path });
    return undefined;
  }
  if (BOX_ONLY.has(tag)) {
    ctx.report.drop('element', tag, tag === 'table' || tag.startsWith('t') ? 'table layout is not supported in v1; use grid or flex' : 'form/media controls are not editable design layers in v1', { path });
    return undefined;
  }
  if (tag === 'img') return importImage(el, ctx, path, parentLayout);
  if (tag === 'svg') return importInlineSvg(el, ctx, path, parentLayout);

  const display = st.values.get('display')?.trim().toLowerCase();
  if (display === 'none') {
    ctx.report.drop('element', tag, 'display:none subtree is intentionally omitted', { path });
    consume(st, 'display');
    reportUnhandled(st, path, ctx.report);
    return undefined;
  }

  const kids = meaningfulChildren(el);
  const flattenable = kids.length > 0 && kids.every((c) => canFlatten(c, ctx));
  const forceFrame = tag === 'button' || tag === 'ul' || tag === 'ol' || tag === 'form';
  if (flattenable && !visualBox(st) && !forceFrame) {
    const text = makeText(el, inherited, ctx, path);
    if (text.kind === 'node') applyBox(text.node, el, ctx, path, parentLayout);
    reportUnhandled(st, path, ctx.report);
    return text;
  }

  const ownText = textStyleFor(el, inherited, ctx, path);
  const node: ImportedNode = { type: 'frame', name: nameOf(el) };
  if (TAGS.has(tag) && !/^h[1-6]$/.test(tag) && tag !== 'p') node.tag = tag;
  applyBox(node, el, ctx, path, parentLayout);
  tryMarginToGap(node, el, ctx);

  const children: WriteNode[] = [];
  const counts = new Map<string, number>();
  const layout = typeof node.layout === 'string' ? node.layout : undefined;
  const textBase = ownText;
  const inlineBuf: Child[] = [];
  const flushInline = () => {
    if (!inlineBuf.length) return;
    const pieces: Piece[] = [];
    for (const c of inlineBuf) collectPieces(c, textBase, ctx, path, pieces);
    const flat = flattenPieces(pieces);
    inlineBuf.length = 0;
    if (!flat.content) return;
    const t: ImportedNode = { type: 'text', name: textName(flat.content), content: flat.content, size: textBase.size ?? 16 };
    if (textBase.family !== undefined && textBase.family !== DEFAULT_FAMILY) t.family = textBase.family;
    if (textBase.weight !== undefined && textBase.weight !== 400) t.weight = textBase.weight;
    if (textBase.style === 'italic') t.style = 'italic';
    if (textBase.lineHeight !== undefined) t.lineHeight = textBase.lineHeight;
    if (textBase.letterSpacing !== undefined) t.letterSpacing = textBase.letterSpacing;
    if (textBase.align !== undefined) t.align = textBase.align;
    if (textBase.color !== undefined) t.color = textBase.color;
    if (textBase.decoration !== undefined) t.decoration = textBase.decoration;
    if (textBase.numeric !== undefined) t.numeric = textBase.numeric;
    if (flat.runs.length) t.runs = flat.runs;
    ctx.report.texts++;
    ctx.report.layers++;
    children.push({ kind: 'node', node: t, children: [], sourcePath: `${path}/#text` });
  };

  for (const c of kids) {
    if (isText(c) || (isEl(c) && canFlatten(c, ctx) && INLINE.has(c.tagName))) {
      inlineBuf.push(c);
      continue;
    }
    flushInline();
    if (!isEl(c)) continue;
    const cp = childPath(path, c, counts);
    const translated = translateElement(c, ownText, ctx, cp, layout);
    if (translated) children.push(translated);
  }
  flushInline();
  if (!children.length && !visualBox(st) && node.width === undefined && node.height === undefined) {
    // Elemen kosong tanpa geometri tetap menjadi spacer kecil yang terlihat di struktur, bukan dihapus diam-diam.
    node.width = 0;
    node.height = 0;
  }
  reportUnhandled(st, path, ctx.report);
  ctx.report.layers++;
  return { kind: 'node', node, children, sourcePath: path };
}

function translateTextRoot(node: P5.TextNode, inherited: TStyle, ctx: Ctx, path: string): WriteNode | undefined {
  const buf = { text: '' };
  appendCollapsed(buf, node.value);
  const content = buf.text.trimEnd();
  if (!content.trim()) return undefined;
  const t: ImportedNode = { type: 'text', name: textName(content), content, size: inherited.size ?? 16 };
  if (inherited.family !== undefined && inherited.family !== DEFAULT_FAMILY) t.family = inherited.family;
  if (inherited.weight !== undefined && inherited.weight !== 400) t.weight = inherited.weight;
  if (inherited.style === 'italic') t.style = 'italic';
  if (inherited.color !== undefined) t.color = inherited.color;
  ctx.report.texts++;
  ctx.report.layers++;
  return { kind: 'node', node: t, children: [], sourcePath: path };
}

function fragmentChildren(html: string): Child[] {
  const frag = parseFragment(html, { sourceCodeLocationInfo: false });
  const kids = frag.childNodes.filter((c) => !IGNORED.has(c.nodeName));
  // Dokumen utuh: buka html/head/body. meta/title/link diabaikan; style/script tetap dilaporkan saat traversal.
  if (kids.length === 1 && isEl(kids[0]!) && kids[0]!.tagName === 'html') {
    const htmlEl = kids[0]!;
    const body = htmlEl.childNodes.filter(isEl).find((c) => c.tagName === 'body');
    const head = htmlEl.childNodes.filter(isEl).find((c) => c.tagName === 'head');
    const out: Child[] = [];
    if (head) out.push(...head.childNodes.filter((c) => isEl(c) && (c.tagName === 'style' || c.tagName === 'script')));
    if (body) out.push(...body.childNodes);
    return out.filter((c) => !IGNORED.has(c.nodeName));
  }
  return kids;
}

export type ImportWriteHtmlOptions = {
  tokens?: TokenMap;
  fonts?: FontLookup;
  cloneType?: (id: string) => string | undefined;
};

/** Parse + terjemahkan HTML. Mengembalikan forest; error hanya untuk input tanpa satu pun node yang dapat dibuat. */
export function importWriteHtml(html: string, opts: ImportWriteHtmlOptions = {}): WriteHtmlImport {
  const report = new Report();
  const ctx: Ctx = {
    report,
    fonts: opts.fonts ?? (() => undefined),
    tokens: opts.tokens ?? {},
    assets: new Map(),
    styles: new Map(),
    ...(opts.cloneType ? { cloneType: opts.cloneType } : {}),
  };
  const inherited: TStyle = { family: DEFAULT_FAMILY, weight: 400, style: 'normal', size: 16, color: '#000000' };
  const roots: WriteNode[] = [];
  const counts = new Map<string, number>();
  for (const c of fragmentChildren(html)) {
    if (isText(c)) {
      const t = translateTextRoot(c, inherited, ctx, '/#text');
      if (t) roots.push(t);
      continue;
    }
    if (!isEl(c)) continue;
    const p = childPath('', c, counts);
    const n = translateElement(c, inherited, ctx, p);
    if (n) roots.push(n);
  }
  if (!roots.length) throw new WriteHtmlError('HTML tidak menghasilkan satu pun layer yang dapat dibuat');
  return { roots, report: report.finish(), assets: [...ctx.assets.entries()].map(([sha, bytes]) => ({ sha, bytes })) };
}
