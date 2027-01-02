// Picks the font for each piece of captured text the way the browser did: the first family in the CSS list that can draw
// the letter. Site fonts become document fonts, common system fonts become an installed font with the same letter widths,
// and the rest falls back to Lakar's own fonts and is reported.
import { createHash } from 'node:crypto';
import type { CaptureFont, CaptureFonts } from '@lakar/codegen/capture';
import { DOCUMENT_FONT_FACES_MAX, DOCUMENT_FONT_NAME_MAX, DOCUMENT_FONTS_MAX, DocumentFont, type DocOp, type DocumentFontFace, type LakarDocument } from '@lakar/schema';
import { FONTS_UNPACKED_MAX, covers, mergeRanges, readFontFile, unicodeRangeCss, type CharRanges, type FontFile } from '../font-file.js';
import type { SystemFontLookup } from '../system-fonts.js';
import { UI_FAMILY, UI_MONO_FAMILY } from './generic-names.js';
import type { FontLookup, ImportedNode } from './html.js';

export type FontAsset = { sha: string; bytes: Buffer };
/** A family that can draw text. `own` = its files travel with the document, so any weight and style is fine. */
export type FontLink = { family: string; own: boolean; chars: CharRanges | undefined };
export type FontPart = { start: number; length: number; link: FontLink };
export type PageFonts = {
  /** Font per piece of `text` for a CSS family list; `main` draws most of it. */
  assign(families: readonly string[], text: string): { main: FontLink; parts: FontPart[] };
  /** Can any family in the list (or a fallback) draw this character? */
  draws(families: readonly string[], code: number): boolean;
  /** Does this family travel with the document? */
  owns(family: string): boolean;
  /** Document fonts used so far, with their files. */
  used(): { fonts: Record<string, DocumentFont>; files: FontAsset[] };
  /** System fonts that were swapped, and site fonts that could not be loaded. */
  swapped(): { from: string; to?: string }[];
};

const SANS = /^(sans-serif|system-ui|ui-sans-serif|ui-rounded|-apple-system|blinkmacsystemfont)$/;
const MONO = /^(monospace|ui-monospace)$/;
const GENERIC = /^(serif|ui-serif|cursive|fantasy|math|emoji|inherit|initial)$/;
/** Characters without a shape of their own never decide the font. */
const BLANK = /[\s\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufe00-\ufe0f\ufeff]/;
const LIMIT = 60_000;
/** Line breaks, joiners and direction marks: fonts have no glyph for them, but text in the font contains them. */
const INVISIBLE = 'U+9-D,U+20,U+A0,U+AD,U+200B-200F,U+2028-202E,U+2060-2064,U+FE00-FE0F,U+FEFF';
/** Each weight and style of a family also has to accept line breaks when its faces limit their letters. */
function withBreaks(faces: readonly DocumentFontFace[]): DocumentFontFace[] {
  const cut = (f: DocumentFontFace) => `${String(f.weight)} ${f.style}`;
  const fine = new Set(faces.filter((f) => f.unicodeRange === undefined || covers(rangesOf(f.unicodeRange), 10)).map(cut));
  return faces.map((f) => {
    if (fine.has(cut(f)) || f.unicodeRange!.length + INVISIBLE.length >= 8000) return f;
    fine.add(cut(f));
    return { ...f, unicodeRange: `${f.unicodeRange},${INVISIBLE}` };
  });
}

const rangesOf = (css: string): CharRanges =>
  mergeRanges(
    [...css.matchAll(/U\+([0-9a-f?]{1,6})(?:-([0-9a-f]{1,6}))?/gi)].map((m): [number, number] => [
      Number.parseInt(m[1]!.replaceAll('?', '0'), 16),
      m[2] ? Number.parseInt(m[2], 16) : Number.parseInt(m[1]!.replaceAll('?', 'f'), 16),
    ]),
  );
/** Overlap of two sorted, merged lists. */
function common(a: CharRanges, b: CharRanges): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    const [lo, hi] = [Math.max(a[i]![0], b[j]![0]), Math.min(a[i]![1], b[j]![1])];
    if (lo <= hi) out.push([lo, hi]);
    if (a[i]![1] < b[j]![1]) i++;
    else j++;
  }
  return out;
}
const RANGE = /^U\+[0-9A-Fa-f?]+(?:-[0-9A-Fa-f]+)?(?:,\s*U\+[0-9A-Fa-f?]+(?:-[0-9A-Fa-f]+)?)*$/;

/** `__Inter_a1b2c3` (Next.js) → `Inter`; characters the schema refuses are removed. */
export function cleanFamily(name: string): string {
  const plain = /^__(.+?)(?:_Fallback)?_[0-9a-f]{6}$/.exec(name)?.[1]?.replaceAll('_', ' ') ?? name;
  const clean = plain.replace(/["\\<>{};\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, DOCUMENT_FONT_NAME_MAX - 40).trim();
  return clean && clean !== '__proto__' ? clean : 'Site font';
}

const weightOf = (w: string): number | [number, number] => {
  const n = (w.match(/\d+(\.\d+)?/g) ?? []).slice(0, 2).map((x) => Math.min(1000, Math.max(1, Math.round(Number(x)))));
  return n.length === 2 && n[0] !== n[1] ? [Math.min(n[0]!, n[1]!), Math.max(n[0]!, n[1]!)] : (n[0] ?? 400);
};

type Loaded = FontAsset & { info: FontFile };
type Family = { link: FontLink; faces: DocumentFontFace[]; files: Map<string, Loaded>; source?: string };

export function pageFonts(capture: CaptureFonts, opts: { host?: string; system: SystemFontLookup; registered: FontLookup; fallback: { sans: string; mono: string } }): PageFonts {
  const files = new Map<number, Loaded | undefined>();
  const budget = { left: FONTS_UNPACKED_MAX };
  const load = (bytes: Buffer): Loaded | undefined => {
    const info = readFontFile(bytes, budget);
    return info && { sha: createHash('sha256').update(bytes).digest('hex'), bytes, info };
  };
  const fileAt = (i: number): Loaded | undefined => {
    if (!files.has(i)) files.set(i, capture.files[i] ? load(Buffer.from(capture.files[i], 'base64')) : undefined);
    return files.get(i);
  };
  const names = new Map<string, string>();
  const nameFor = (key: string, family: string): string => {
    const taken = (n: string) => [...names.values()].some((x) => x.toLowerCase() === n.toLowerCase());
    const base = cleanFamily(family);
    // A site's own file never hides behind the name of a font Lakar ships.
    let name = opts.registered(base) ? `${base} (${(opts.host ?? 'site').slice(-32)})` : base;
    for (let i = 2; taken(name); i++) name = `${base} ${i}`;
    names.set(key, name);
    return name;
  };

  const system = new Map<string, Family | undefined>();
  const systemFamily = (name: string): Family | undefined => {
    const hit = opts.system(name);
    if (!hit) return undefined;
    if (!system.has(hit.family)) {
      const faces: DocumentFontFace[] = [];
      const own = new Map<string, Loaded>();
      const chars: [number, number][] = [];
      for (const f of hit.files) {
        const l = load(f.bytes);
        if (!l) continue;
        own.set(l.sha, l);
        chars.push(...l.info.chars);
        faces.push({ assetId: l.sha, format: l.info.format, weight: f.weight, style: f.style, unicodeRange: unicodeRangeCss(l.info.chars) });
      }
      system.set(hit.family, faces.length ? { link: { family: hit.family, own: true, chars: mergeRanges(chars) }, faces, files: own } : undefined);
    }
    return system.get(hit.family);
  };

  const site = new Map<string, Family | undefined>();
  const siteFamily = (key: string, list: readonly CaptureFont[]): Family | undefined => {
    if (site.has(key)) return site.get(key);
    const faces: DocumentFontFace[] = [];
    const own = new Map<string, Loaded>();
    const chars: [number, number][] = [];
    for (const f of list) {
      if (faces.length >= DOCUMENT_FONT_FACES_MAX) break;
      const weight = weightOf(f.weight);
      const style = /^(italic|oblique)/.test(f.style) ? 'italic' : 'normal';
      // `src: local(…)` points at a system font: use the same replacement as elsewhere.
      const swap = f.file === undefined ? f.local?.map((n) => opts.system(n)).find(Boolean) : undefined;
      const bold = (typeof weight === 'number' ? weight : weight[1]) >= 600 ? 700 : 400;
      const swapped = swap?.files.find((x) => x.style === style && x.weight === bold) ?? swap?.files[0];
      const l = f.file !== undefined ? fileAt(f.file) : swapped && load(swapped.bytes);
      if (!l) continue;
      const written = f.range && f.range.length <= 8000 && RANGE.test(f.range.trim()) ? f.range.trim() : undefined;
      const limit = written && rangesOf(written);
      own.set(l.sha, l);
      chars.push(...(limit ? common(l.info.chars, limit) : l.info.chars));
      const metric = (k: string, v: number | undefined) => (v !== undefined && Number.isFinite(v) && v >= 0 && v <= 10 ? { [k]: v } : {});
      faces.push({
        assetId: l.sha,
        format: l.info.format,
        weight,
        style,
        ...(written ? { unicodeRange: written } : l.info.chars.length ? { unicodeRange: unicodeRangeCss(l.info.chars) } : {}),
        ...metric('ascentOverride', f.ascent),
        ...metric('descentOverride', f.descent),
        ...metric('lineGapOverride', f.gap),
        ...metric('sizeAdjust', f.size),
      });
    }
    const made = faces.length ? { link: { family: nameFor(key, list[0]!.family), own: true, chars: mergeRanges(chars) }, faces, files: own, ...(opts.host ? { source: opts.host } : {}) } : undefined;
    site.set(key, made);
    return made;
  };

  const registered = (family: string): FontLink | undefined => {
    const e = opts.registered(family);
    return e && { family: e.family, own: false, chars: e.unicodeRange ? rangesOf(Object.values(e.unicodeRange).join(',')) : undefined };
  };
  const faces = new Map<string, CaptureFont[]>();
  for (const f of capture.faces) faces.set(f.family.toLowerCase(), [...(faces.get(f.family.toLowerCase()) ?? []), f]);
  const failed = new Set(capture.failed.map((f) => f.toLowerCase()));
  const last: FontLink = registered(opts.fallback.sans) ?? { family: opts.fallback.sans, own: false, chars: undefined };

  type Step = { link?: FontLink; asked: string; /** The page drew with this font but we cannot. */ lost?: boolean };
  const chains = new Map<string, Step[]>();
  const chainOf = (families: readonly string[]): Step[] => {
    const id = families.join('\0');
    const hit = chains.get(id);
    if (hit) return hit;
    const steps: Step[] = [];
    for (const asked of families) {
      const key = asked.toLowerCase();
      const own = faces.has(key) ? siteFamily(key, faces.get(key)!) : undefined;
      if (own) {
        steps.push({ link: own.link, asked });
        continue;
      }
      const broken = failed.has(key) || faces.has(key);
      // Browsers draw plain `sans-serif` with Arial or Helvetica; `system-ui` is closer to Inter.
      if (key === UI_FAMILY.toLowerCase()) steps.push({ link: last, asked: 'system-ui' });
      else if (key === UI_MONO_FAMILY.toLowerCase()) steps.push({ link: registered(opts.fallback.mono) ?? last, asked: 'ui-monospace' });
      else if (key === 'sans-serif') steps.push({ link: systemFamily('arial')?.link ?? last, asked });
      else if (SANS.test(key)) steps.push({ link: last, asked });
      else if (!broken && capture.system[key] === false) continue;
      else {
        const link = (broken ? undefined : systemFamily(key)?.link) ?? registered(asked) ?? (MONO.test(key) ? (registered(opts.fallback.mono) ?? last) : undefined);
        if (link) steps.push({ link, asked });
        else if (!GENERIC.test(key)) steps.push({ asked, lost: true });
      }
    }
    steps.push({ link: last, asked: last.family });
    // Arrows and symbols the page took from the computer's fonts.
    const extra = systemFamily('arial')?.link;
    if (extra) steps.push({ link: extra, asked: extra.family });
    chains.set(id, steps);
    return steps;
  };

  const usedLinks = new Set<FontLink>();
  const swaps = new Map<string, { from: string; to?: string }>();
  const can = (l: FontLink, code: number) => l.chars === undefined || covers(l.chars, code);
  const note = (from: string, to?: string) => {
    if (swaps.size < 200) swaps.set(from.toLowerCase(), { from, ...(to ? { to } : {}) });
  };

  return {
    draws: (families, code) => chainOf(families).some((s) => s.link && can(s.link, code)),
    assign(families, text) {
      const steps = chainOf(families);
      const first = steps.find((s) => s.link)!;
      const parts: FontPart[] = [];
      const weight = new Map<FontLink, number>();
      for (let i = 0; i < text.length && i < LIMIT; ) {
        const ch = String.fromCodePoint(text.codePointAt(i)!);
        const link = BLANK.test(ch) ? undefined : (steps.find((s) => s.link && can(s.link, ch.codePointAt(0)!))?.link ?? first.link!);
        const prev = parts[parts.length - 1];
        if (link) weight.set(link, (weight.get(link) ?? 0) + 1);
        if (prev && (!link || prev.link === link)) prev.length += ch.length;
        else parts.push({ start: i, length: ch.length, link: link ?? first.link! });
        i += ch.length;
      }
      const main = [...weight].reduce<[FontLink, number]>((a, b) => (b[1] > a[1] ? b : a), [first.link!, 0])[0];
      usedLinks.add(main);
      for (const p of parts) usedLinks.add(p.link);
      const at = steps.findIndex((s) => s.link === main);
      for (const s of steps.slice(0, at)) if (s.lost) note(s.asked);
      const asked = steps[at]!.asked;
      if (main.family.toLowerCase() !== asked.toLowerCase() && system.get(main.family)?.link === main && !GENERIC.test(asked.toLowerCase()) && !SANS.test(asked.toLowerCase()) && !MONO.test(asked.toLowerCase())) note(asked, main.family);
      return { main, parts };
    },
    owns: (family) => [...site.values(), ...system.values()].some((f) => f?.link.family === family),
    used() {
      const fonts: Record<string, DocumentFont> = {};
      const out = new Map<string, FontAsset>();
      for (const f of [...site.values(), ...system.values()]) {
        if (!f || !usedLinks.has(f.link) || Object.keys(fonts).length >= DOCUMENT_FONTS_MAX) continue;
        const loaded = [...f.files.values()];
        const open = loaded.every((l) => l.info.open);
        const text = (loaded.find((l) => !l.info.open) ?? loaded[0])?.info.license;
        fonts[f.link.family] = { faces: withBreaks(f.faces), license: open ? 'open' : 'check', ...(text ? { licenseNote: text } : {}), ...(f.source ? { source: f.source } : {}) };
        for (const l of loaded) out.set(l.sha, { sha: l.sha, bytes: l.bytes });
      }
      return { fonts, files: [...out.values()] };
    },
    swapped: () => [...swaps.values()],
  };
}

const faceId = (f: DocumentFontFace) => JSON.stringify([f.assetId, f.weight, f.style, f.unicodeRange ?? '']);

/** `doc` as it is after these font ops: a second board of the same import adds to what the first one brought. */
export const withFonts = (doc: LakarDocument, ops: readonly DocOp[]): LakarDocument => ({ ...doc, fonts: Object.assign({}, doc.fonts, ...ops.map((o) => (o as { fonts?: object }).fonts)) });

/**
 * Document op for imported fonts. The same family from the same place is extended; a different font with the same name gets
 * `<Family> (<host>)`, and the imported text (changed in place) follows.
 */
export function fontOps(node: ImportedNode, fonts: Readonly<Record<string, DocumentFont>> | undefined, doc: LakarDocument): DocOp[] {
  if (!fonts || !Object.keys(fonts).length) return [];
  const have = new Map(Object.entries(doc.fonts ?? {}).map(([k, v]) => [k.toLowerCase(), [k, v] as const]));
  const patch: Record<string, DocumentFont> = {};
  const renamed = new Map<string, string>();
  for (const [family, font] of Object.entries(fonts)) {
    let name = family;
    for (let i = 1; ; i++) {
      const old = have.get(name.toLowerCase());
      if (!old) {
        patch[name] = font;
        break;
      }
      const ids = new Set(old[1].faces.map(faceId));
      const fresh = font.faces.filter((f) => !ids.has(faceId(f)));
      const same = old[1].source === font.source && old[1].faces.length + fresh.length <= DOCUMENT_FONT_FACES_MAX;
      if (!fresh.length || same) {
        name = old[0];
        if (fresh.length) patch[name] = { ...old[1], faces: [...old[1].faces, ...fresh], license: old[1].license === 'open' && font.license === 'open' ? 'open' : 'check' };
        break;
      }
      name = `${family.replace(/ \([^)]*\)$/, '')} (${font.source ?? 'import'}${i > 1 ? ` ${i}` : ''})`.slice(0, DOCUMENT_FONT_NAME_MAX);
    }
    have.set(name.toLowerCase(), [name, patch[name] ?? have.get(name.toLowerCase())![1]]);
    if (name !== family) renamed.set(family, name);
  }
  // Too many fonts for one document: keep the import and let the rest use Lakar's default font.
  let room = DOCUMENT_FONTS_MAX - Object.keys(doc.fonts ?? {}).length;
  const list: [string, DocumentFont][] = [];
  const left = new Set<string>();
  for (const [name, font] of Object.entries(patch)) {
    if (doc.fonts?.[name] !== undefined || room-- > 0) list.push([name, font]);
    else left.add(name);
  }
  const fix = (style: Record<string, unknown>) => {
    if (typeof style.family !== 'string') return;
    style.family = renamed.get(style.family) ?? style.family;
    if (!left.has(style.family as string)) return;
    delete style.family;
    if (typeof style.weight === 'number') style.weight = Math.min(900, Math.max(100, Math.round(style.weight / 100) * 100));
  };
  // Ranges, children, and what an instance changes in its master.
  const visit = (v: unknown): void => {
    if (!v || typeof v !== 'object') return;
    if (!Array.isArray(v)) fix(v as Record<string, unknown>);
    for (const x of Object.values(v)) visit(x);
  };
  if (renamed.size || left.size) visit(node);
  return list.length ? [{ op: 'setFonts', fonts: Object.fromEntries(list) }] : [];
}
