// Flutter export asset bundle (spec-flutter-export-assets): the font registry and the images referenced by
// `export_code {target:'flutter'}` are written to `<dataDir>/exports/<slug>/flutter-<id>-r<rev>/` so the Flutter project
// uses exactly the same faces as the design render. Flutter only reads TTF/OTF, so Fontsource `.woff` faces
// (latin subset, the same one Chromium loads for latin text) are unpacked back into TrueType sfnt.
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { documentFaces } from '@lakar/render';
import { LakarError, errorMessage, type DocumentFonts } from '@lakar/schema';
import type { FlutterFontFace } from '@lakar/codegen';
import { readAsset, writeFileAtomic } from './assets.js';
import type { FontRegistry } from './fonts.js';

/** Fontsource subset that is bundled (Basic Latin + Latin-1 + common punctuation). */
export const BUNDLE_SUBSET = 'latin';
/** Site fonts end up here too: how much one may unpack to, bytes. */
const UNPACKED_MAX = 64 * 1024 * 1024;

/**
 * WOFF 1.0 → sfnt (TTF/OTF) as is: tables are inflated when compressed, the table directory is rewritten in tag order,
 * data is 4-byte aligned, original table checksums are kept. Not WOFF 1.0 / broken → Error.
 */
export function woffToSfnt(woff: Buffer): Buffer {
  if (woff.length < 44 || woff.toString('latin1', 0, 4) !== 'wOFF') throw new Error('not WOFF 1.0');
  const flavor = woff.readUInt32BE(4);
  const num = woff.readUInt16BE(12);
  if (woff.length < 44 + num * 20) throw new Error('WOFF table directory is truncated');
  const tables: { tag: string; checksum: number; data: Buffer }[] = [];
  let total = 0;
  for (let i = 0; i < num; i++) {
    const o = 44 + i * 20;
    const tag = woff.toString('latin1', o, o + 4);
    const off = woff.readUInt32BE(o + 4);
    const comp = woff.readUInt32BE(o + 8);
    const orig = woff.readUInt32BE(o + 12);
    if (off + comp > woff.length) throw new Error(`table ${tag} is truncated`);
    const raw = woff.subarray(off, off + comp);
    if ((total += Math.max(comp, orig)) > UNPACKED_MAX) throw new Error('WOFF font is too large');
    const data = comp < orig ? inflateSync(raw, { maxOutputLength: orig }) : Buffer.from(raw);
    if (data.length !== orig) throw new Error(`table ${tag} length mismatch`);
    tables.push({ tag, checksum: woff.readUInt32BE(o + 16), data });
  }
  tables.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  const pow = 2 ** Math.floor(Math.log2(num));
  const head = Buffer.alloc(12 + num * 16);
  head.writeUInt32BE(flavor, 0);
  head.writeUInt16BE(num, 4);
  head.writeUInt16BE(pow * 16, 6);
  head.writeUInt16BE(Math.log2(pow), 8);
  head.writeUInt16BE(num * 16 - pow * 16, 10);
  const parts: Buffer[] = [head];
  let offset = head.length;
  tables.forEach((t, i) => {
    const r = 12 + i * 16;
    head.write(t.tag, r, 'latin1');
    head.writeUInt32BE(t.checksum, r + 4);
    head.writeUInt32BE(offset, r + 8);
    head.writeUInt32BE(t.data.length, r + 12);
    const pad = (4 - (t.data.length % 4)) % 4;
    parts.push(t.data, Buffer.alloc(pad));
    offset += t.data.length + pad;
  });
  return Buffer.concat(parts);
}

/** `U+0000-00FF,U+0131,…` → codepoint predicate. */
export function unicodeRangeTest(range: string): (cp: number) => boolean {
  const spans = range.split(',').map((s) => {
    const [a, b] = s.trim().replace(/^U\+/i, '').split('-');
    const lo = parseInt(a!, 16);
    return [lo, b === undefined ? lo : parseInt(b, 16)] as const;
  });
  return (cp) => spans.some(([lo, hi]) => cp >= lo && cp <= hi);
}

export type BundleWarning = { code: string; message: string };

export type FlutterBundle = {
  /** Absolute bundle folder: copy `fonts/` and `assets/` to the Flutter project root. */
  dir: string;
  fonts: { family: string; weight: number; style: 'normal' | 'italic'; path: string }[];
  assets: { id: string; path: string }[];
  /** `pubspec.yaml` snippet (`flutter:` section) that registers the bundled fonts and assets. */
  pubspec: string;
};

export const fileSafe = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '_');

/** A name as YAML reads it back: plain when it is an ordinary name, quoted otherwise. */
const yamlName = (s: string) => (/^[a-z][\w-]*( [\w-]+)*$/i.test(s) && !/^(true|false|null|yes|no|on|off|y|n)$/i.test(s) ? s : JSON.stringify(s));

/** Pubspec snippet for fonts (grouped per family, input order) and the asset folder. */
export function pubspecSnippet(fonts: FlutterBundle['fonts'], assetBase: string | undefined): string {
  const L = ['flutter:'];
  if (assetBase) L.push('  assets:', `    - ${assetBase}`);
  if (fonts.length) {
    L.push('  fonts:');
    const families = [...new Set(fonts.map((f) => f.family))];
    for (const fam of families) {
      L.push(`    - family: ${yamlName(fam)}`, '      fonts:');
      for (const f of fonts.filter((x) => x.family === fam)) {
        L.push(`        - asset: fonts/${f.path.split('/').pop()}`, `          weight: ${f.weight}`);
        if (f.style === 'italic') L.push('          style: italic');
      }
    }
  }
  return `${L.join('\n')}\n`;
}

/**
 * One document font (v26) for Flutter: the face the canvas picks, written as TTF/OTF. Flutter can't read WOFF2 and has no
 * `unicode-range`, so those cases become warnings instead of a font that silently looks different.
 */
async function bundleDocumentFont(dataDir: string, dir: string, f: FlutterFontFace, documentFonts: DocumentFonts | undefined): Promise<{ font?: FlutterBundle['fonts'][number]; warnings: BundleWarning[] }> {
  const what = `${f.family} ${f.weight} ${f.style}`;
  const chars = [...new Set(f.text)].filter((ch) => !/\s/.test(ch));
  const covered = (range: string | undefined) => (range ? chars.filter((ch) => unicodeRangeTest(range)(ch.codePointAt(0)!)) : chars);
  // Several slices of one weight: only one file can be bundled per weight, so take the one that covers most of the text.
  const face = documentFaces([f], documentFonts, '').faces.sort((a, b) => covered(b.unicodeRange).length - covered(a.unicodeRange).length)[0]!;
  const source = face.document!;
  const asset = await readAsset(dataDir, face.url);
  if (!asset) return { warnings: [{ code: 'font-not-bundled', message: `The font file for ${what} can't be found, so it was not bundled. Add it to the Flutter project yourself.` }] };
  if (source.format === 'woff2') {
    return { warnings: [{ code: 'font-not-bundled', message: `${what} is a WOFF2 file, which Flutter can't read, so it was not bundled. Convert ${join(dataDir, 'assets', face.url)} to TTF and add it to pubspec.yaml as "${f.family}".` }] };
  }
  const italic = source.style === 'italic';
  const own = typeof source.weight === 'number' ? source.weight : undefined;
  // pubspec weights are hundreds; a variable file is listed at the weight the text uses (`fontVariations` sets the exact one).
  const weight = Math.min(900, Math.max(100, Math.round((own ?? f.weight) / 100) * 100));
  const name = `${fileSafe(f.family.toLowerCase())}-${own ?? `variable-${(source.weight as readonly number[]).join('-')}`}-${source.style}-${face.url.slice(0, 8)}.${source.format === 'opentype' ? 'otf' : 'ttf'}`;
  const path = join(dir, 'fonts', name);
  await mkdir(join(dir, 'fonts'), { recursive: true });
  await writeFileAtomic(path, source.format === 'woff' ? woffToSfnt(asset.body) : asset.body);
  const missed = chars.filter((ch) => !covered(face.unicodeRange).includes(ch));
  return {
    font: { family: f.family, weight, style: italic ? 'italic' : 'normal', path },
    warnings: missed.length ? [{ code: 'font-subset-glyphs', message: `Characters ${missed.join(' ')} in ${what} are in another file of that font; Flutter draws them with a fallback font.` }] : [],
  };
}

/**
 * Write the font + image bundle of one Flutter export. Faces outside the registry, missing variants, characters outside
 * the latin subset, and missing assets do not fail the export: they are reported as warnings (English code).
 */
export async function writeFlutterBundle(args: {
  dataDir: string;
  registry: FontRegistry;
  slug: string;
  id: string;
  rev: number;
  fonts: readonly FlutterFontFace[];
  /** The document's own fonts (v26); they win over the registry, as on the canvas. */
  documentFonts?: DocumentFonts | undefined;
  assets: readonly string[];
  assetBase?: string;
}): Promise<{ bundle: FlutterBundle; warnings: BundleWarning[] }> {
  const { dataDir, registry, slug, id, rev } = args;
  const assetBase = args.assetBase ?? 'assets/';
  const dir = join(dataDir, 'exports', slug, `flutter-${fileSafe(id)}-r${rev}`);
  const warnings: BundleWarning[] = [];
  const fonts: FlutterBundle['fonts'] = [];
  const assets: FlutterBundle['assets'] = [];
  try {
    for (const f of args.fonts) {
      if (documentFaces([f], args.documentFonts, '').faces.length) {
        const own = await bundleDocumentFont(dataDir, dir, f, args.documentFonts);
        if (own.font && !fonts.some((x) => x.path === own.font!.path && x.weight === own.font!.weight)) fonts.push(own.font);
        for (const w of own.warnings) if (!warnings.some((x) => x.message === w.message)) warnings.push(w);
        continue;
      }
      const e = registry.entry(f.family);
      const what = `${f.family} ${f.weight} ${f.style}`;
      if (!e || !e.weights.includes(f.weight) || !e.styles.includes(f.style)) {
        warnings.push({ code: 'font-not-bundled', message: `${what} is not in the Lakar font registry; install it in the Flutter project yourself.` });
        continue;
      }
      const name = `${e.id}-${f.weight}-${f.style}.ttf`;
      const woff = await readFile(join(e.dir, `${e.id}-${BUNDLE_SUBSET}-${f.weight}-${f.style}.woff`));
      await mkdir(join(dir, 'fonts'), { recursive: true });
      const path = join(dir, 'fonts', name);
      await writeFileAtomic(path, woffToSfnt(woff));
      fonts.push({ family: e.family, weight: f.weight, style: f.style, path });
      const inRange = unicodeRangeTest(e.unicodeRange[BUNDLE_SUBSET]);
      const outside = [...f.text].filter((ch) => !/\s/.test(ch) && !inRange(ch.codePointAt(0)!));
      if (outside.length) {
        warnings.push({
          code: 'font-subset-glyphs',
          message: `Characters ${outside.join(' ')} in ${what} are outside the bundled ${BUNDLE_SUBSET} subset; Flutter draws them with a fallback font.`,
        });
      }
    }
    for (const a of args.assets) {
      const asset = await readAsset(dataDir, a);
      if (!asset) {
        warnings.push({ code: 'asset-missing', message: `Image asset ${a} is not in the Lakar asset store and was not bundled.` });
        continue;
      }
      await mkdir(join(dir, 'assets'), { recursive: true });
      const path = join(dir, 'assets', a);
      await writeFileAtomic(path, asset.body);
      assets.push({ id: a, path });
    }
  } catch (e) {
    throw new LakarError('EXPORT_FAILED', `failed to write the Flutter bundle ${dir}: ${errorMessage(e)}`, {
      hint: `check permissions and disk space of ${join(dataDir, 'exports')}; try again`,
      retryable: true,
    });
  }
  return { bundle: { dir, fonts, assets, pubspec: pubspecSnippet(fonts, assets.length ? assetBase : undefined) }, warnings };
}
