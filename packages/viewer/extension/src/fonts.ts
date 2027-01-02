// Site fonts the text really uses: `@font-face` rules from every stylesheet (own, cross-origin, @import,
// adoptedStyleSheets) with their files. The daemon picks the family per text because it can read inside the font.
import type { CaptureFont, CaptureFonts } from '@lakar/codegen/capture';
import type { SnapElement, SnapStyle } from '@lakar/codegen/html-snapshot';
import { fetchBytes } from './images';
import { toBase64, type ImageAnswer } from './messages';

const FACES_MAX = 160;
const SHEETS_MAX = 80;
const FILE_MAX = 4 * 1024 * 1024;
const TOTAL_MAX = 9 * 1024 * 1024;
const PARALLEL = 6;
const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z-]+|math|emoji|-apple-system|blinkmacsystemfont|inherit|initial)$/;

type Ask = (url: string, plain?: boolean) => Promise<ImageAnswer>;
/** A page names any address it likes as a font, so only what starts like a font file is copied. */
async function isFont(blob: Blob): Promise<boolean> {
  const head = String.fromCharCode(...new Uint8Array(await blob.slice(0, 4).arrayBuffer()));
  return ['wOF2', 'wOFF', 'OTTO', 'true', 'ttcf', '\0\x01\0\0'].includes(head);
}
type Face = { family: string; weight: string; style: string; range: string; /** Files in the order of `src`. */ urls: string[]; local: string[]; over: Partial<Pick<CaptureFont, 'ascent' | 'descent' | 'gap' | 'size'>> };

const unquote = (s: string) => s.trim().replace(/^(["'])(.*)\1$/, '$2').trim();
/** Split a comma-separated list outside brackets and quotes. */
export function listOf(s: string): string[] {
  return (s.match(/(?:[^,"'(]|"[^"]*"|'[^']*'|\((?:[^()"']|"[^"]*"|'[^']*')*\))+/g) ?? []).map((x) => x.trim()).filter(Boolean);
}
const weightOf = (w: string) => w.trim().replace(/\bnormal\b/g, '400').replace(/\bbold\b/g, '700') || '400';
const span = (w: string): [number, number] => {
  const [a = 400, b = a] = weightOf(w).split(/\s+/).map(Number);
  return [Math.min(a, b), Math.max(a, b)];
};
const styleOf = (s: string) => (/^(italic|oblique)/.test(s.trim()) ? 'italic' : 'normal');

type Range = [number, number][];
function rangeOf(s: string): Range {
  const out: Range = [];
  for (const m of s.matchAll(/U\+([0-9a-f?]+)(?:-([0-9a-f]+))?/gi)) {
    const a = Number.parseInt(m[1]!.replaceAll('?', '0'), 16);
    out.push([a, m[2] ? Number.parseInt(m[2], 16) : Number.parseInt(m[1]!.replaceAll('?', 'f'), 16)]);
  }
  return out.length ? out : [[0, 0x10ffff]];
}
const rangeKey = (s: string) => rangeOf(s).map((r) => r.join('-')).sort().join();

/** Every `@font-face` rule that applies to the document. */
async function faces(ask: Ask): Promise<Face[]> {
  const out: Face[] = [];
  const seen = new Set<string>();
  let sheets = 0;
  const add = (style: CSSStyleDeclaration, base: string) => {
    const get = (k: string) => style.getPropertyValue(k);
    const family = unquote(get('font-family'));
    const local: string[] = [];
    const urls: string[] = [];
    for (const part of listOf(get('src'))) {
      const own = /^local\((.*?)\)/.exec(part);
      if (own) {
        local.push(unquote(own[1]!));
        continue;
      }
      const m = /^url\((?:"([^"]*)"|'([^']*)'|([^)]*))\)/.exec(part);
      const format = /format\(\s*["']?([\w-]+)/.exec(part)?.[1] ?? '';
      if (!m || !/^(|woff2?|truetype|opentype|collection)(-variations)?$/.test(format)) continue;
      try {
        urls.push(new URL((m[1] ?? m[2] ?? m[3] ?? '').trim(), base).href);
      } catch {
        // Broken address: try the next source.
      }
    }
    if (!family || (!urls.length && !local.length)) return;
    const pct = (k: string) => (/^[\d.]+%$/.test(get(k)) ? Number.parseFloat(get(k)) / 100 : undefined);
    const over = Object.fromEntries(([['ascent', 'ascent-override'], ['descent', 'descent-override'], ['gap', 'line-gap-override'], ['size', 'size-adjust']] as const).map(([k, p]) => [k, pct(p)] as const).filter(([, v]) => v !== undefined));
    out.push({ family, weight: weightOf(get('font-weight')), style: styleOf(get('font-style')), range: get('unicode-range'), local, over, urls });
  };
  const list = async (rules: CSSRuleList, base: string, depth: number): Promise<void> => {
    for (const r of rules) {
      if (r instanceof CSSFontFaceRule) add(r.style, base);
      else if (r instanceof CSSImportRule) {
        if (r.media.mediaText && !matchMedia(r.media.mediaText).matches) continue;
        if (r.styleSheet) await sheet(r.styleSheet, depth + 1);
        else await remote(new URL(r.href, base).href, depth + 1);
      } else if ('cssRules' in r && !('selectorText' in r)) {
        if (r instanceof CSSMediaRule && !matchMedia(r.media.mediaText).matches) continue;
        await list((r as CSSGroupingRule).cssRules, base, depth);
      }
    }
  };
  const sheet = async (s: CSSStyleSheet, depth = 0): Promise<void> => {
    if (s.disabled || ++sheets > SHEETS_MAX || depth > 5) return;
    let rules: CSSRuleList | undefined;
    try {
      rules = s.cssRules;
    } catch {
      // A stylesheet from another site: fetch its text ourselves.
    }
    if (rules) await list(rules, s.href ?? document.baseURI, depth);
    else if (s.href) await remote(s.href, depth);
  };
  const remote = async (url: string, depth: number): Promise<void> => {
    if (seen.has(url) || seen.size > SHEETS_MAX || depth > 5) return;
    seen.add(url);
    const text = (await (await fetchBytes(url, ask))?.text())?.replace(/\/\*[\s\S]*?\*\//g, '');
    if (!text) return;
    for (const m of text.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?\s*([^;]*);/g)) {
      const media = m[2]!.replace(/\b(layer|supports)(\([^)]*\))?/g, '').trim();
      if (!media || matchMedia(media).matches) await remote(new URL(m[1]!, url).href, depth + 1);
    }
    const parsed = new CSSStyleSheet();
    parsed.replaceSync(text);
    await list(parsed.cssRules, url, depth);
  };
  for (const s of [...document.styleSheets, ...document.adoptedStyleSheets]) await sheet(s).catch(() => undefined);
  return out;
}

type Use = { families: string[]; weight: number; style: string; chars: Set<number> };

/** Font styles used by text in the snapshot tree, with their letters. */
function uses(body: SnapElement): Use[] {
  const out = new Map<string, Use>();
  const note = (s: SnapStyle, text: string) => {
    const key = `${s['font-family']}|${s['font-weight']}|${s['font-style']}`;
    let u = out.get(key);
    if (!u) out.set(key, (u = { families: listOf(s['font-family'] ?? '').map(unquote), weight: Number(s['font-weight']) || 400, style: styleOf(s['font-style'] ?? ''), chars: new Set() }));
    for (const ch of text) u.chars.add(ch.codePointAt(0)!);
  };
  const walk = (el: SnapElement) => {
    if (el.text) {
      note(el.style, el.text.content);
      for (const r of el.text.runs ?? []) note({ ...el.style, ...r.style }, el.text.content.slice(r.start, r.start + r.length));
    }
    if (el.field) note(el.style, el.field.content);
    for (const c of el.children) if (c.k === 'el') walk(c);
      else note(el.style, c.content);
  };
  walk(body);
  return [...out.values()];
}

/** The faces a browser picks for this weight and style (CSS font matching). */
function match(all: readonly Face[], weight: number, style: string): Face[] {
  const same = all.filter((f) => f.style === style);
  const pool = same.length ? same : all;
  const far = (f: Face) => {
    const [lo, hi] = span(f.weight);
    if (weight >= lo && weight <= hi) return 0;
    const d = weight < lo ? lo - weight : weight - hi;
    // 400–500 looks up to 500 first, then down; lighter looks down, bolder looks up.
    const wrong = weight > 500 ? hi < weight : weight < 400 ? lo > weight : lo > weight && lo > 500;
    return d + (wrong ? 1000 : 0);
  };
  const best = Math.min(...pool.map(far));
  return pool.filter((f) => far(f) === best);
}

let pen: CanvasRenderingContext2D | null | undefined;
/** Installed on this computer (including aliases the system knows, e.g. Helvetica). */
function installed(family: string): boolean {
  pen ??= document.createElement('canvas').getContext('2d');
  if (!pen) return false;
  const width = (font: string) => {
    pen!.font = `72px ${font}`;
    return pen!.measureText('mmmwwwiillQ@0123').width;
  };
  const name = JSON.stringify(family);
  return ['monospace', 'serif'].some((g) => width(`${name}, ${g}`) !== width(g));
}

/** Fonts used by `body` → capture data. */
export async function collectFonts(body: SnapElement, askAny: Ask): Promise<CaptureFonts> {
  const ask = (url: string) => askAny(url, true);
  const all = await faces(ask);
  const named = new Map<string, Face[]>();
  for (const f of all) named.set(f.family.toLowerCase(), [...(named.get(f.family.toLowerCase()) ?? []), f]);
  // Browsers load a font only when its letters are needed, so this status filters out unused ones.
  const status = new Map<string, Set<string>>();
  const keyOf = (family: string, weight: string, style: string, range: string) => [unquote(family).toLowerCase(), span(weight).join('-'), styleOf(style), rangeKey(range)].join('|');
  for (const f of document.fonts) {
    const k = keyOf(f.family, f.weight, f.style, f.unicodeRange);
    status.set(k, (status.get(k) ?? new Set()).add(f.status));
  }
  const wanted = new Set<Face>();
  const failed = new Set<string>();
  const system: Record<string, boolean> = {};
  for (const u of uses(body)) {
    for (const family of u.families) {
      const own = named.get(family.toLowerCase());
      if (!own) {
        if (!GENERIC.test(family.toLowerCase())) system[family.toLowerCase()] ??= installed(family);
        continue;
      }
      for (const f of match(own, u.weight, u.style)) {
        if (wanted.has(f)) continue;
        const range = rangeOf(f.range);
        if (![...u.chars].some((c) => c > 32 && range.some(([a, b]) => c >= a && c <= b))) continue;
        const known = status.get(keyOf(f.family, f.weight, f.style, f.range));
        if (known?.has('error')) failed.add(f.family);
        if (known && !known.has('loaded')) continue;
        wanted.add(f);
      }
    }
  }
  const files: string[] = [];
  const byUrl = new Map<string, number>();
  let total = 0;
  const asked = new Map<string, Promise<void>>();
  const get = async (url: string) => {
    const blob = await fetchBytes(url, ask).catch(() => undefined);
    if (!blob?.size || blob.size > FILE_MAX || total + blob.size > TOTAL_MAX || !(await isFont(blob))) return;
    total += blob.size;
    const data = await toBase64(blob);
    byUrl.set(url, files.length);
    files.push(data);
  };
  const queue = [...wanted].slice(0, FACES_MAX);
  const fileOf = (f: Face) => f.urls.map((u) => byUrl.get(u)).find((n) => n !== undefined);
  // The browser uses the first source that works, so later ones are only fetched when the earlier ones fail.
  const worker = async () => {
    for (let f = queue.shift(); f; f = queue.shift())
      for (const url of f.urls.slice(0, 4)) {
        if (!asked.has(url)) asked.set(url, get(url));
        await asked.get(url);
        if (byUrl.has(url)) break;
      }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  const list: CaptureFont[] = [];
  for (const f of [...wanted].slice(0, FACES_MAX)) {
    const file = fileOf(f);
    if (file === undefined && (f.urls.length || !f.local.length)) {
      failed.add(f.family);
      continue;
    }
    list.push({ family: f.family, weight: f.weight, style: f.style, ...(f.range && f.range !== 'U+0-10FFFF' ? { range: f.range } : {}), ...f.over, ...(file !== undefined ? { file } : { local: f.local }) });
  }
  return { faces: list, files, system, failed: [...failed] };
}
