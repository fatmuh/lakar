/// <reference lib="dom" />
// Render fonts (AD-6, AD-10): faces ONLY from the caller input (the daemon resolves them to local URLs),
// loaded explicitly; missing/failed → FONT_MISSING. No silent fallback.
import type { DocumentFont, DocumentFontFace, DocumentFonts, ResolvedBoardNode as BoardNode, ResolvedChildNode as ChildNode, ResolvedTextNode as TextNode } from '@lakar/schema';

export type FontStyle = 'normal' | 'italic';

/** Font variant used by text: `{family, weight, style}` after defaults are applied. */
export type FontRequest = { family: string; weight: number; style: FontStyle };

/**
 * One face resolved by the caller (a local URL, e.g. `/fonts/inter/inter-latin-400-normal.woff2`).
 * `family`/`weight`/`style` = the variant the text asks for; `document` (v26) = the document font file picked for it.
 */
export type FontFaceSource = FontRequest & { url: string; unicodeRange?: string | undefined; document?: DocumentFaceSource | undefined };

/** The document font file's own description: its CSS name, weight range, format and metrics. */
export type DocumentFaceSource = Omit<DocumentFontFace, 'assetId' | 'unicodeRange'> & { cssFamily: string };

/** Default for text without family/weight/style. */
export const DEFAULT_FONT: FontRequest = { family: 'Inter', weight: 400, style: 'normal' };

export const fontKey = (r: FontRequest): string => `${r.family.toLowerCase()}|${r.weight}|${r.style}`;

/** Text variant after defaults are applied. */
export function textFont(n: { family?: string | undefined; weight?: number | undefined; style?: FontStyle | undefined }): FontRequest {
  return { family: n.family ?? DEFAULT_FONT.family, weight: n.weight ?? DEFAULT_FONT.weight, style: n.style ?? DEFAULT_FONT.style };
}

/** Pieces of text with their font variant: the node's content, and each `runs[]` range that changes family, weight or style. */
function textSegments(n: TextNode): { text: string; request: FontRequest }[] {
  const base = textFont(n);
  const out = [{ text: n.runs?.length ? '' : n.content, request: base }];
  let pos = 0;
  for (const r of n.runs ?? []) {
    out[0]!.text += n.content.slice(pos, r.start);
    pos = r.start + r.length;
    const request = { family: r.style.family ?? base.family, weight: r.style.weight ?? base.weight, style: r.style.style ?? base.style };
    const text = n.content.slice(r.start, pos);
    if (fontKey(request) === fontKey(base)) out[0]!.text += text;
    else out.push({ text, request });
  }
  if (n.runs?.length) out[0]!.text += n.content.slice(pos);
  return out;
}

/** Every text node in the board, in document order. */
function textNodes(board: BoardNode): TextNode[] {
  const out: TextNode[] = [];
  const walk = (nodes: readonly ChildNode[]) => {
    for (const n of nodes) {
      if (n.type === 'text') out.push(n);
      else if (n.type === 'frame') walk(n.children);
    }
  };
  walk(board.children);
  return out;
}

/** Unique `{family, weight, style}` used by text in the board, including runs (in order of appearance). */
export function fontRequests(board: BoardNode): FontRequest[] {
  const out = new Map<string, FontRequest>();
  for (const n of textNodes(board)) {
    for (const { request } of textSegments(n)) {
      const k = fontKey(request);
      if (!out.has(k)) out.set(k, request);
    }
  }
  return [...out.values()];
}

/**
 * Variants that only formatted ranges (`runs`) ask for. When such a variant is not installed the browser uses the nearest
 * one of the family, as it always has; only the font of the text itself is required.
 */
export function runOnlyFonts(board: BoardNode): Set<string> {
  const base = new Set<string>();
  const runs = new Set<string>();
  for (const n of textNodes(board)) {
    base.add(fontKey(textFont(n)));
    for (const { request } of textSegments(n).slice(1)) runs.add(fontKey(request));
  }
  return new Set([...runs].filter((k) => !base.has(k)));
}

// ---- Document fonts (v26): they win over a registered font with the same name. Their CSS name is unique per file content,
// so two documents with the same family name (or the app's own fonts) never replace each other in `document.fonts`.

const documentFont = (fonts: DocumentFonts | undefined, family: string): [string, DocumentFont] | undefined => {
  if (!fonts) return undefined;
  if (Object.hasOwn(fonts, family)) return [family, fonts[family]!];
  const k = family.toLowerCase();
  return Object.entries(fonts).find(([name]) => name.toLowerCase() === k);
};

/** `font-family` name for rendering: document font → a name unique to its file content; anything else as is. */
export function documentFamily(fonts: DocumentFonts | undefined, family: string): string {
  const hit = documentFont(fonts, family);
  if (!hit) return family;
  let a = 5381;
  let b = 52711;
  for (const ch of JSON.stringify(hit[1].faces)) {
    a = (Math.imul(a, 33) ^ ch.charCodeAt(0)) >>> 0;
    b = (Math.imul(b, 31) + ch.charCodeAt(0)) >>> 0;
  }
  return `${hit[0]} ${a.toString(36)}${b.toString(36)}`;
}

/** CSS weight matching distance (css-fonts-4 §5.2) from `want` to the range `[lo, hi]`; smaller = picked first. */
function weightRank(want: number, [lo, hi]: readonly [number, number]): number {
  if (want >= lo && want <= hi) return 0;
  const lighter = hi < want;
  const gap = lighter ? want - hi : lo - want;
  // 400–500: up to 500 first, then down, then above 500. < 400: down first. > 500: up first.
  const first = want >= 400 && want <= 500 ? !lighter && lo <= 500 : want < 400 ? lighter : !lighter;
  const second = want >= 400 && want <= 500 ? lighter : true;
  return gap + (first ? 1 : second ? 1001 : 2001);
}

/**
 * Document font faces for each request by the CSS matching rules: style first, then the nearest weight (with every
 * `unicodeRange` slice of that weight). A missing weight or style is synthesised by the browser, as on the original site.
 * `rest` = requests whose family the document does not own. Pure; used by lakard, the canvas and the web client.
 */
export function documentFaces(requests: readonly FontRequest[], fonts: DocumentFonts | undefined, assetBase: string): { faces: FontFaceSource[]; rest: FontRequest[] } {
  const faces: FontFaceSource[] = [];
  const rest: FontRequest[] = [];
  for (const req of requests) {
    const hit = documentFont(fonts, req.family);
    if (!hit) {
      rest.push(req);
      continue;
    }
    const cssName = documentFamily(fonts, req.family);
    const own = hit[1].faces.filter((f) => f.style === req.style);
    const pool = own.length ? own : hit[1].faces;
    const rank = (f: DocumentFontFace) => weightRank(req.weight, typeof f.weight === 'number' ? [f.weight, f.weight] : [Math.min(...f.weight), Math.max(...f.weight)]);
    const best = Math.min(...pool.map(rank));
    for (const { assetId, unicodeRange, ...face } of pool.filter((f) => rank(f) === best)) {
      faces.push({ ...req, url: `${assetBase}${assetId}`, ...(unicodeRange ? { unicodeRange } : {}), document: { ...face, cssFamily: cssName } });
    }
  }
  return { faces, rest };
}

/**
 * Drops document font `unicodeRange` slices that no character in the board uses: one site family can have dozens of
 * slices. Registered faces are not filtered (existing behaviour).
 */
export function usedFaces(board: BoardNode, faces: readonly FontFaceSource[]): FontFaceSource[] {
  if (!faces.some((f) => f.document && f.unicodeRange)) return [...faces];
  const chars = new Map<string, Set<number>>();
  for (const n of textNodes(board)) {
    for (const { text, request } of textSegments(n)) {
      const set = chars.get(fontKey(request)) ?? new Set<number>();
      for (const ch of text) set.add(ch.codePointAt(0)!);
      chars.set(fontKey(request), set);
    }
  }
  return faces.filter((f) => {
    if (!f.document || !f.unicodeRange) return true;
    const ranges = parseUnicodeRange(f.unicodeRange);
    return [...(chars.get(fontKey(f)) ?? [])].some((cp) => ranges.some(([lo, hi]) => cp >= lo && cp <= hi));
  });
}

/** Arguments of `new FontFace(…)` for one face, and its unique key (the same face for two requests = one key). */
export function fontFaceInit(src: FontFaceSource): { key: string; family: string; source: string; descriptors: FontFaceDescriptors } {
  const doc = src.document;
  const range = src.unicodeRange ? { unicodeRange: src.unicodeRange } : {};
  if (!doc) {
    return {
      key: `${fontKey(src)}|${src.url}|${src.unicodeRange ?? ''}`,
      family: src.family,
      source: `url(${JSON.stringify(src.url)}) format("woff2")`,
      descriptors: { weight: String(src.weight), style: src.style, ...range },
    };
  }
  const pct = (k: 'ascentOverride' | 'descentOverride' | 'lineGapOverride' | 'sizeAdjust') => (doc[k] === undefined ? {} : { [k]: `${+(doc[k] * 100).toFixed(4)}%` });
  const weight = typeof doc.weight === 'number' ? String(doc.weight) : doc.weight.join(' ');
  return {
    key: `${doc.cssFamily}|${weight}|${doc.style}|${src.url}|${src.unicodeRange ?? ''}`,
    family: doc.cssFamily,
    source: `url(${JSON.stringify(src.url)}) format("${doc.format}")`,
    descriptors: { weight, style: doc.style, ...range, ...pct('ascentOverride'), ...pct('descentOverride'), ...pct('lineGapOverride'), ...pct('sizeAdjust') },
  };
}

/** Requests without a single face in the input. */
export function missingFaces(requests: readonly FontRequest[], faces: readonly FontFaceSource[]): FontRequest[] {
  const have = new Set(faces.map(fontKey));
  return requests.filter((r) => !have.has(fontKey(r)));
}

// Cache per page: the daemon page is reused between renders; the same face is not added twice.
const cache = new Map<string, FontFace>();

/** Family name for CSS: quoted, without generic fallback. */
export const cssFamily = (family: string): string => `"${family.replace(/["\\]/g, '\\$&')}"`;

/**
 * Register + load (await `load()`) all faces. Returns the requests whose face failed to load,
 * along with the FontFace per request for re-verification after mount.
 */
export async function loadFaces(
  d: Document,
  faces: readonly FontFaceSource[],
): Promise<{ failed: FontRequest[]; byRequest: Map<string, FontFace[]> }> {
  const byRequest = new Map<string, FontFace[]>();
  const failed = new Map<string, FontRequest>();
  await Promise.all(
    faces.map(async (src) => {
      const { key: k, family, source, descriptors } = fontFaceInit(src);
      let face = cache.get(k);
      if (!face || face.status === 'error') {
        face = new FontFace(family, source, descriptors);
        cache.set(k, face);
      }
      if (!d.fonts.has(face)) d.fonts.add(face);
      const list = byRequest.get(fontKey(src)) ?? [];
      list.push(face);
      byRequest.set(fontKey(src), list);
      try {
        await face.load();
      } catch {
        failed.set(fontKey(src), { family: src.family, weight: src.weight, style: src.style });
        // A broken face must not stay in use; the next render tries again.
        d.fonts.delete(face);
        cache.delete(k);
      }
    }),
  );
  return { failed: [...failed.values()], byRequest };
}

// ---- Glyph coverage (AD-6): characters outside the face `unicode-range` → FONT_MISSING, not a system fallback.

/** Parse CSS `unicode-range` (`U+X`, `U+X-Y`, wildcard `U+4??`) → inclusive [lo, hi] list. */
export function parseUnicodeRange(range: string): [number, number][] {
  const out: [number, number][] = [];
  for (const raw of range.split(',')) {
    const part = raw.trim().toUpperCase();
    if (!part) continue;
    const m = /^U\+([0-9A-F?]{1,6})(?:-([0-9A-F]{1,6}))?$/.exec(part);
    if (!m) continue; // invalid token ignored, like the browser
    const a = m[1]!;
    if (a.includes('?')) {
      if (m[2] !== undefined || !/^[0-9A-F]*\?+$/.test(a)) continue;
      out.push([parseInt(a.replace(/\?/g, '0'), 16), parseInt(a.replace(/\?/g, 'F'), 16)]);
    } else {
      const lo = parseInt(a, 16);
      const hi = m[2] !== undefined ? parseInt(m[2], 16) : lo;
      if (hi >= lo) out.push([lo, hi]);
    }
  }
  return out;
}

/** Text characters not covered by their variant's faces. */
export type UncoveredGlyph = { nodeId: string; char: string; codePoint: number; request: FontRequest };

export const codePointLabel = (cp: number): string => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;

/**
 * Check every code point of every text `content`: it must be in the `unicodeRange` of one of the faces for the
 * `{family, weight, style}` of that text. A face without `unicodeRange` covers everything.
 * Returns the unique uncovered characters per node (in order of appearance). Requests without a face are skipped
 * (already handled by `missingFaces`). `allowGlyphs` = code points to skip (LC-01a/b findings already
 * reported by check; only for measuring geometry, AD-8).
 */
export function uncoveredGlyphs(board: BoardNode, faces: readonly FontFaceSource[], allowGlyphs: readonly number[] = []): UncoveredGlyph[] {
  const allow = new Set(allowGlyphs);
  const ranges = new Map<string, [number, number][] | 'all'>();
  for (const f of faces) {
    const k = fontKey(f);
    if (ranges.get(k) === 'all') continue;
    if (f.unicodeRange === undefined || f.unicodeRange.trim() === '') {
      ranges.set(k, 'all');
      continue;
    }
    const list = (ranges.get(k) as [number, number][] | undefined) ?? [];
    list.push(...parseUnicodeRange(f.unicodeRange));
    ranges.set(k, list);
  }
  const out: UncoveredGlyph[] = [];
  // Line breaks, other control characters, and invisible format characters draw nothing, whatever the font covers.
  const blank = /[\p{Cc}\p{Cf}\u00A0\u2028\u2029]/u;
  for (const n of textNodes(board)) {
    if ((n as { fallback?: unknown }).fallback === 'system') continue;
    const byFont = new Map<string, Set<number>>();
    for (const { text, request } of textSegments(n)) {
      const r = ranges.get(fontKey(request)) ?? ranges.get(fontKey(textFont(n)));
      if (r === undefined || r === 'all') continue;
      const seen = byFont.get(fontKey(request)) ?? new Set<number>();
      byFont.set(fontKey(request), seen);
      for (const ch of text) {
        const cp = ch.codePointAt(0)!;
        if (seen.has(cp) || allow.has(cp) || blank.test(ch)) continue;
        seen.add(cp);
        if (!r.some(([lo, hi]) => cp >= lo && cp <= hi)) out.push({ nodeId: n.id, char: ch, codePoint: cp, request });
      }
    }
  }
  return out;
}
