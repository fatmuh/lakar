// Deps render web client (spec-web-client): font dan glyph ikon disajikan STATIS dari origin web client
// (di-generate scripts/build-assets.mjs dari paket Fontsource + @lakar/icons yang sama dengan lakard), jadi
// `GET /viewer/render-deps` dijawab di browser tanpa daemon. Bentuk respons sama dengan render-deps.ts lakard.
//   /fonts/manifest.json                     keluarga + bobot + gaya + unicode-range per subset
//   /fonts/<id>/<id>-<subset>-<w>-<style>.woff2
//   /icons/<lib>/<kanonik>.json              glyph (IconGlyph, `icon` = nama kanonik)
//   /icons/aliases.json                      {lucide: {alias: kanonik}}
//   /icons/search.json                       indeks pencarian (lib, icon, names, tags, title?)
//   /icons/svg/<lib>/<nama>.svg              pratinjau pemilih ikon (kanonik + alias)
import { ICON_LIBS, type IconGlyph, type IconLib } from '@lakar/schema';

export type FontStyle = 'normal' | 'italic';
type FontFamilyEntry = { id: string; family: string; weights: number[]; styles: FontStyle[]; unicodeRange: Record<'latin' | 'latin-ext', string> };
export type FontFaceSource = { family: string; weight: number; style: FontStyle; url: string; unicodeRange?: string };
export type RenderDeps = { fonts: FontFaceSource[]; icons: IconGlyph[]; missing: { fonts: string[]; icons: string[] } };
type SearchEntry = { lib: IconLib; icon: string; names: string[]; tags: string[]; title?: string };
export type IconResult = { lib: IconLib; icon: string; title?: string; aliasOf?: string; tags?: string[] };

const SUBSETS = ['latin', 'latin-ext'] as const;

/** `family:weight:style` (weight dan style dari kanan; family boleh berisi titik dua). */
export function parseFontKey(key: string): { family: string; weight: number; style: FontStyle } | undefined {
  const parts = key.split(':');
  if (parts.length < 3) return undefined;
  const style = parts.pop()!;
  const weight = parts.pop()!;
  const family = parts.join(':');
  if (!family.trim() || !/^(?:[1-9]\d{0,2}|1000)$/.test(weight) || (style !== 'normal' && style !== 'italic')) return undefined;
  return { family, weight: Number(weight), style };
}

/** `lib/nama` dengan lib dari ICON_LIBS. */
export function parseIconKey(key: string): { lib: IconLib; icon: string } | undefined {
  const at = key.indexOf('/');
  if (at <= 0) return undefined;
  const lib = key.slice(0, at);
  const icon = key.slice(at + 1);
  if (!icon || !/^[a-z0-9][a-z0-9-]*$/i.test(icon) || !(ICON_LIBS as readonly string[]).includes(lib)) return undefined;
  return { lib: lib as IconLib, icon };
}

const SCORE = { exact: 100, prefix: 80, token: 60, tagExact: 40, tagPartial: 20 } as const;
const tokensOf = (s: string) => s.split(/[\s_-]+/).filter(Boolean);
const normalize = (q: string) => q.trim().toLowerCase().replace(/\s+/g, ' ');

/** Skor pencarian ikon (port IconCatalog.search @lakar/icons — urutan hasil sama). */
export function searchEntries(entries: readonly SearchEntry[], query: string, limit: number): IconResult[] {
  const q = normalize(query);
  const qName = q.replace(/ /g, '-');
  const tokens = tokensOf(q);
  if (!tokens.length) return [];
  const hits: { m: IconResult; score: number }[] = [];
  for (const e of entries) {
    let score = 0;
    let via: string | undefined;
    const consider = (s: number, name?: string) => {
      if (s > score) {
        score = s;
        via = name;
      }
    };
    for (const name of e.names) {
      if (name === q || name === qName) consider(SCORE.exact, name);
      else if (name.startsWith(q) || name.startsWith(qName)) consider(SCORE.prefix, name);
      else if (tokens.every((t) => tokensOf(name).includes(t))) consider(SCORE.token, name);
    }
    const titleKey = e.title?.toLowerCase();
    if (titleKey !== undefined) {
      if (titleKey === q) consider(SCORE.exact);
      else if (titleKey.startsWith(q)) consider(SCORE.prefix);
      else if (tokens.every((t) => tokensOf(titleKey).includes(t))) consider(SCORE.token);
    }
    if (score < SCORE.tagExact && e.tags.includes(q)) consider(SCORE.tagExact);
    if (score < SCORE.tagPartial && e.tags.some((t) => t.includes(q) || (tokens.length > 1 && tokens.every((x) => tokensOf(t).includes(x))))) consider(SCORE.tagPartial);
    if (!score) continue;
    const m: IconResult = { lib: e.lib, icon: e.icon };
    if (via !== undefined && via !== e.icon) {
      m.icon = via;
      m.aliasOf = e.icon;
    }
    if (e.title !== undefined) m.title = e.title;
    if (e.tags.length) m.tags = e.tags.slice(0, 8);
    hits.push({ m, score });
  }
  const libOrder = (lib: IconLib) => ICON_LIBS.indexOf(lib);
  hits.sort((a, b) => b.score - a.score || libOrder(a.m.lib) - libOrder(b.m.lib) || a.m.icon.length - b.m.icon.length || (a.m.icon < b.m.icon ? -1 : a.m.icon > b.m.icon ? 1 : 0));
  return hits.slice(0, Math.max(1, Math.min(limit, 200))).map((h) => h.m);
}

export class WebAssets {
  readonly #base: string;
  readonly #fetch: (url: string) => Promise<Response>;
  #fonts: Promise<FontFamilyEntry[]> | undefined;
  #aliases: Promise<Record<string, Record<string, string>>> | undefined;
  #search: Promise<SearchEntry[]> | undefined;
  readonly #glyphs = new Map<string, Promise<IconGlyph | undefined>>();

  /** `base` = origin/prefiks aset statis (default origin halaman). */
  constructor(base = '', fetchImpl: (url: string) => Promise<Response> = (u) => globalThis.fetch(u)) {
    this.#base = base.replace(/\/+$/, '');
    this.#fetch = fetchImpl;
  }

  async #json<T>(path: string): Promise<T | undefined> {
    const res = await this.#fetch(`${this.#base}${path}`);
    if (res.status === 404) return undefined;
    if (!res.ok) throw new Error(`HTTP ${res.status} untuk ${path}`);
    return (await res.json()) as T;
  }

  #manifest(): Promise<FontFamilyEntry[]> {
    this.#fonts ??= this.#json<{ families: FontFamilyEntry[] }>('/fonts/manifest.json').then(
      (m) => m?.families ?? [],
      (e) => {
        this.#fonts = undefined;
        throw e;
      },
    );
    return this.#fonts;
  }

  /** Keluarga font untuk pemilih font panel Design (bentuk `GET /viewer/fonts`). */
  async families(): Promise<{ family: string; weights: number[]; styles: FontStyle[] }[]> {
    return (await this.#manifest()).map((f) => ({ family: f.family, weights: [...f.weights], styles: [...f.styles] })).sort((a, b) => a.family.localeCompare(b.family));
  }

  #glyph(lib: IconLib, icon: string): Promise<IconGlyph | undefined> {
    const key = `${lib}/${icon}`;
    let p = this.#glyphs.get(key);
    if (!p) {
      p = (async () => {
        this.#aliases ??= this.#json<Record<string, Record<string, string>>>('/icons/aliases.json').then((a) => a ?? {});
        const aliases = await this.#aliases;
        const canon = Object.hasOwn(aliases[lib] ?? {}, icon) ? aliases[lib]![icon]! : icon;
        const g = await this.#json<IconGlyph>(`/icons/${lib}/${encodeURIComponent(canon)}.json`);
        return g ? { ...g, icon } : undefined;
      })();
      // Gagal jaringan tidak di-cache (dicoba lagi di render berikutnya); 404 (= tidak dikenal) di-cache.
      p.catch(() => this.#glyphs.delete(key));
      this.#glyphs.set(key, p);
    }
    return p;
  }

  /** Bentuk `GET /viewer/render-deps`; kunci tidak dikenal → `missing`, bukan error. */
  async renderDeps(fontKeys: readonly string[], iconKeys: readonly string[]): Promise<RenderDeps> {
    const out: RenderDeps = { fonts: [], icons: [], missing: { fonts: [], icons: [] } };
    const families = fontKeys.length ? await this.#manifest() : [];
    for (const key of new Set(fontKeys)) {
      const req = parseFontKey(key);
      const e = req && families.find((f) => f.family.toLowerCase() === req.family.toLowerCase());
      if (!req || !e || !e.weights.includes(req.weight) || !e.styles.includes(req.style)) {
        out.missing.fonts.push(key);
        continue;
      }
      for (const subset of SUBSETS) {
        out.fonts.push({ family: req.family, weight: req.weight, style: req.style, url: `${this.#base}/fonts/${e.id}/${e.id}-${subset}-${req.weight}-${req.style}.woff2`, unicodeRange: e.unicodeRange[subset] });
      }
    }
    const refs = [...new Set(iconKeys)].map((k) => ({ k, ref: parseIconKey(k) }));
    const glyphs = await Promise.all(refs.map(({ ref }) => (ref ? this.#glyph(ref.lib, ref.icon) : Promise.resolve(undefined))));
    refs.forEach(({ k }, i) => {
      const g = glyphs[i];
      if (g) out.icons.push(g);
      else out.missing.icons.push(k);
    });
    return out;
  }

  /** Pencarian ikon (bentuk `/icons/search`); indeks dimuat saat pertama dipakai. */
  async searchIcons(query: string, limit: number): Promise<IconResult[]> {
    if (!query.trim()) return [];
    this.#search ??= this.#json<SearchEntry[]>('/icons/search.json').then(
      (s) => s ?? [],
      (e) => {
        this.#search = undefined;
        throw e;
      },
    );
    return searchEntries(await this.#search, query, limit);
  }
}

/** URL pratinjau ikon statis web client (pengganti `/viewer/icons/:lib/:icon` daemon). */
export const webIconPreviewUrl = (lib: string, icon: string) => `/icons/svg/${encodeURIComponent(lib)}/${encodeURIComponent(icon)}.svg`;
