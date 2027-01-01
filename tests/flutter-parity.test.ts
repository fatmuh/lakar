// Uji paritas target flutter (spec-flutter-codegen story 2): keluaran @lakar/codegen `target:'flutter'` untuk setiap
// board korpus ditulis ke proyek Flutter kerja (template tests/flutter-parity/), lalu `flutter analyze` (0 error dan 0
// warning) dan `flutter test` merender tiap widget pada DPR 1 ke PNG. PNG dibandingkan dengan render acuan Chromium
// (`renderBoard`, sama dengan tests/codegen-parity.test.ts) memakai ambang R5 (selisih kanal > 24 pada < 1% luas),
// kecuali kasus di FLUTTER_KNOWN yang mencatat ambang dan alasannya sendiri.
// Skip bersih bila Flutter (`LAKAR_FLUTTER` atau `flutter` di PATH) atau chromium-headless-shell tidak ada; CI job
// flutter-parity memasang keduanya dan menyetel LAKAR_FLUTTER_REQUIRED=1 agar ketiadaan SDK menjadi kegagalan.
// Diagnosis: LAKAR_PARITY_LOG=1 mencetak rasio; kasus gagal menulis PNG acuan/flutter/diff di packages/render/test/out/flutter-parity/.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseDocument } from '../packages/core/src/index.ts';
import { IconCatalog } from '../packages/icons/src/index.ts';
import { expandInstances, resolveDocument, type BoardNode, type IconGlyph, type LakarDocument } from '../packages/schema/src/index.ts';
import { generateCode, iconRefs } from '../packages/codegen/src/index.ts';
import { addAsset, browserInstalled, comparePngs, currentPage, INTER_FILES, interFaces, OUT_DIR, render, start, stop } from '../packages/render/test/harness.ts';
import { DOC_CORPUS_ASSETS_DIR, loadDocCorpus } from './support/doc-corpus.ts';
import { woffToSfnt } from './support/woff.ts';
import { PARITY_MAX_RATIO, PARITY_TOLERANCE, withoutFillTypes } from './support/parity.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const TEMPLATE = join(root, 'tests', 'flutter-parity');
const WORK = join(root, 'tests', '.flutter-parity');
const FLUTTER_OUT = join(OUT_DIR, 'flutter-parity');
const FLUTTER = process.env.LAKAR_FLUTTER ?? 'flutter';
const flutterAvailable = spawnSync(FLUTTER, ['--version'], { encoding: 'utf8' }).status === 0;

/**
 * Kasus yang belum memenuhi ambang R5 beserta ambang sementara dan alasannya. Tiap entri harus mengecil seiring
 * perbaikan; entri yang lolos R5 dilaporkan agar dihapus.
 */
const FLUTTER_KNOWN: Readonly<Record<string, { maxRatio: number; reason: string }>> = {
  'v2-fill-efek Galeri fill (BrdFx001)': { maxRatio: 0.1, reason: 'saudara fill dengan padding berbeda (warning flutter-approximated): Expanded membagi rata' },
  'v6-ikon-vektor Ikon / zigzag (BrdZig01)': { maxRatio: 0.04, reason: 'flutter_svg tidak menerapkan stroke-dashoffset (warning flutter-approximated)' },
  'landing Landing / Mobile gelap (BrdLnd02)': { maxRatio: 0.025, reason: 'rasterisasi glyph Skia vs Chromium pada teks terang di atas latar gelap (tepi antialias; Linux 1.9%)' },
  'v7-html-paste Card sample (Sv0jOb4h)': { maxRatio: 0.02, reason: 'tepi antialias glyph dan stroke Skia vs Chromium di Linux (1.3%; macOS < 1%)' },
  'v7-html-paste Pricing sample (UwrGw3xt)': { maxRatio: 0.02, reason: 'tepi antialias glyph dan stroke Skia vs Chromium di Linux (1.2%; macOS < 1%)' },
};

const faces = [...[400, 500, 600, 700].flatMap((w) => interFaces(w, 'normal')), ...interFaces(400, 'italic')];
const catalog = IconCatalog.load();
const fixture = (name: string) => parseDocument(JSON.parse(readFileSync(join(root, 'tests', 'fixtures', 'codegen', name), 'utf8'))) as LakarDocument;
const docs: { label: string; doc: LakarDocument }[] = [
  ...loadDocCorpus().map((d) => ({ label: `v${d.version}-${d.name}`, doc: parseDocument(d.raw) as LakarDocument })),
  { label: 'komponen', doc: fixture('komponen.lakar.json') },
  { label: 'landing', doc: fixture('landing.lakar.json') },
  { label: 'interaksi', doc: fixture('interaksi.lakar.json') },
];

type Case = { id: string; label: string; doc: LakarDocument; boardId: string; icons: IconGlyph[] };

/** Ikon dokumen ter-ekspansi + yang diminta ekspor, glyph dari katalog asli (sama dengan render acuan). */
function glyphsFor(doc: LakarDocument, nodeId: string): IconGlyph[] {
  const refs = new Map<string, { lib: string; icon: string }>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (o.type === 'icon' && typeof o.lib === 'string' && typeof o.icon === 'string') refs.set(`${o.lib}:${o.icon}`, { lib: o.lib, icon: o.icon });
      Object.values(o).forEach(walk);
    }
  };
  walk(expandInstances(doc));
  for (const r of iconRefs(doc, { nodeId })) refs.set(`${r.lib}:${r.icon}`, r);
  return catalog.glyphs([...refs.values()]);
}

// Semua akar halaman: board dan node bebas v20. Harness Flutter memberi ruang layout lapang untuk akar hug;
// PNG tetap diambil dari RepaintBoundary widget sehingga ukurannya intrinsik seperti screenshot elemen Chromium.
const cases: Case[] = docs.flatMap(({ label, doc }) =>
  doc.pages
    .flatMap((p) => p.children)
    .map((b) => ({ id: '', label: `${label} ${b.name} (${b.id})`, doc, boardId: b.id, icons: glyphsFor(doc, b.id) })),
);
cases.forEach((c, i) => (c.id = `c${String(i + 1).padStart(3, '0')}`));

const dartStr = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\$/g, '\\$')}'`;

/** Proyek kerja: template + font + aset korpus + satu folder `lib/cases/<id>/` per kasus + registri `lib/cases.dart`. */
function writeProject(): void {
  mkdirSync(WORK, { recursive: true });
  for (const d of ['lib', 'build/parity', 'assets', 'fonts']) rmSync(join(WORK, d), { recursive: true, force: true });
  for (const f of ['pubspec.yaml', 'pubspec.lock', 'analysis_options.yaml', 'test/render_test.dart']) {
    mkdirSync(dirname(join(WORK, f)), { recursive: true });
    copyFileSync(join(TEMPLATE, f), join(WORK, f));
  }
  mkdirSync(join(WORK, 'assets'), { recursive: true });
  for (const f of readdirSync(DOC_CORPUS_ASSETS_DIR).filter((n) => n.endsWith('.png'))) copyFileSync(join(DOC_CORPUS_ASSETS_DIR, f), join(WORK, 'assets', f.replace(/\.png$/, '')));
  mkdirSync(join(WORK, 'fonts'), { recursive: true });
  const fontFiles: string[] = [];
  // Face yang sama dengan render acuan, dari WOFF 1.0 yang dikonversi ke TTF (FreeType Flutter Linux tidak memuat WOFF/WOFF2).
  for (const f of faces) {
    const woff = f.url.split('/').at(-1)!.replace(/\.woff2$/, '.woff');
    const name = woff.replace(/\.woff$/, '.ttf');
    if (!fontFiles.includes(name)) {
      writeFileSync(join(WORK, 'fonts', name), woffToSfnt(readFileSync(join(INTER_FILES, woff))));
      fontFiles.push(name);
    }
  }
  const imports: string[] = [];
  const entries: string[] = [];
  for (const c of cases) {
    const out = generateCode(c.doc, { nodeId: c.boardId, target: 'flutter', icons: c.icons, assetBase: 'assets/' });
    for (const f of out.files) {
      const p = join(WORK, 'lib', 'cases', c.id, f.path);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, f.contents);
    }
    const main = out.files[0]!;
    const cls = /^class (\w+) extends StatelessWidget/m.exec(main.contents)![1]!;
    const board = c.doc.pages.flatMap((p) => p.children).find((b) => b.id === c.boardId)! as BoardNode;
    const assets = [...new Set([...main.contents.matchAll(/AssetImage\('([^']+)'\)/g)].map((m) => m[1]!))];
    imports.push(`import 'cases/${c.id}/${main.path}' as ${c.id};`);
    const width = typeof (board as { width?: unknown }).width === 'number' ? String((board as { width: number }).width) : 'null';
    const height = typeof board.height === 'number' ? String(board.height) : 'null';
    entries.push(
      `  ParityCase(${dartStr(c.id)}, ${width}, ${height}, <String>[${assets.map(dartStr).join(', ')}], () => const ${c.id}.${cls}()),`,
    );
  }
  const registry = [
    '// Generated by tests/flutter-parity.test.ts. Do not edit.',
    "import 'package:flutter/widgets.dart';",
    '',
    ...imports,
    '',
    'class ParityCase {',
    '  const ParityCase(this.name, this.width, this.height, this.assets, this.build);',
    '  final String name;',
    '  final double? width;',
    '  final double? height;',
    '  final List<String> assets;',
    '  final Widget Function() build;',
    '}',
    '',
    `const parityFonts = <String, List<String>>{'Inter': <String>[${fontFiles.map((f) => dartStr(`fonts/${f}`)).join(', ')}]};`,
    '',
    'final parityCases = <ParityCase>[',
    ...entries,
    '];',
    '',
  ].join('\n');
  writeFileSync(join(WORK, 'lib', 'cases.dart'), registry);
}

function run(args: string[]): { status: number | null; out: string } {
  const r = spawnSync(FLUTTER, args, { cwd: WORK, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 15 * 60_000 });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

async function reference(c: Case): Promise<Buffer> {
  // Mesh dan noise dilewati target flutter (warning mesh-fill / flutter-approximated): acuan tanpa keduanya.
  const { result, png } = await render(resolveDocument(withoutFillTypes(c.doc, ['mesh', 'noise'])), c.boardId, faces, currentPage(), { icons: c.icons });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  return png!;
}

const required = process.env.LAKAR_FLUTTER_REQUIRED === '1';

describe('flutter parity: prasyarat', () => {
  it.runIf(required)('Flutter SDK dan chromium-headless-shell terpasang (LAKAR_FLUTTER_REQUIRED=1)', () => {
    expect(flutterAvailable, `${FLUTTER} --version gagal`).toBe(true);
    expect(browserInstalled, 'chromium-headless-shell tidak terpasang').toBe(true);
  });
});

describe.skipIf(!flutterAvailable || !browserInstalled)('flutter parity: keluaran korpus lolos analyze dan cocok piksel dengan render Chromium', () => {
  let rendered = { status: null as number | null, out: '' };
  beforeAll(async () => {
    writeProject();
    expect(run(['pub', 'get', '--offline']).status === 0 || run(['pub', 'get']).status === 0, 'flutter pub get gagal').toBe(true);
    rendered = run(['test', 'test/render_test.dart', '--reporter', 'expanded']);
    await start();
    for (const f of readdirSync(DOC_CORPUS_ASSETS_DIR).filter((n) => n.endsWith('.png'))) addAsset(readFileSync(join(DOC_CORPUS_ASSETS_DIR, f)));
  }, 20 * 60_000);
  afterAll(async () => {
    await stop();
  });

  it('flutter analyze: 0 error dan 0 warning pada semua keluaran', () => {
    const r = run(['analyze', '--no-fatal-infos', 'lib']);
    const issues = r.out.split('\n').filter((l) => /^\s*(error|warning) •/.test(l));
    expect(issues, r.out).toEqual([]);
    expect(r.status, r.out).toBe(0);
  }, 10 * 60_000);

  it('flutter test merender semua kasus', () => {
    expect(rendered.status, rendered.out.slice(-8000)).toBe(0);
  });

  it.each(cases.map((c): [string, Case] => [c.label, c]))('%s', async (_label, c) => {
    const png = join(WORK, 'build', 'parity', `${c.id}.png`);
    expect(existsSync(png), `PNG ${c.id} tidak ada`).toBe(true);
    const exp = readFileSync(png);
    const ref = await reference(c);
    const r = await comparePngs(exp, ref, PARITY_TOLERANCE, 0);
    const ratio = r.ratio ?? 1;
    const known = FLUTTER_KNOWN[c.label];
    const max = known?.maxRatio ?? PARITY_MAX_RATIO;
    if (process.env.LAKAR_PARITY_LOG === '1') console.info(`flutter ${c.id} ${c.label}: ${(ratio * 100).toFixed(3)}% ${r.reason ?? ''}`);
    const ok = r.ratio !== undefined && ratio < max;
    if (!ok || process.env.LAKAR_PARITY_KEEP === '1') {
      mkdirSync(FLUTTER_OUT, { recursive: true });
      const safe = `${c.id}-${c.label.replace(/[^A-Za-z0-9.-]+/g, '_')}`;
      writeFileSync(join(FLUTTER_OUT, `${safe}.ref.png`), ref);
      writeFileSync(join(FLUTTER_OUT, `${safe}.flutter.png`), exp);
      if (r.diff) writeFileSync(join(FLUTTER_OUT, `${safe}.diff.png`), Buffer.from(r.diff, 'base64'));
    }
    expect(ok, `${c.label}: ${(ratio * 100).toFixed(3)}% piksel berbeda (ambang < ${(max * 100).toFixed(2)}%) ${r.reason ?? ''}${known ? ` — known: ${known.reason}` : ''}`).toBe(true);
    if (known && ratio < PARITY_MAX_RATIO) console.warn(`${c.label} kini lolos R5; hapus dari FLUTTER_KNOWN`);
  }, 60_000);
});
