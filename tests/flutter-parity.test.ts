// Flutter target parity test (spec-flutter-codegen story 2): the @lakar/codegen `target:'flutter'` output for every
// corpus board is written into a working Flutter project (template tests/flutter-parity/), then `flutter analyze` (0 errors and 0
// warnings) and `flutter test` renders each widget at DPR 1 to PNG. The PNG is compared with the Chromium reference render
// (`renderBoard`, same as tests/codegen-parity.test.ts) using the R5 threshold (channel difference > 24 on < 1% of the area),
// except cases in FLUTTER_KNOWN that record their own threshold and reason.
// Skips cleanly when Flutter (`LAKAR_FLUTTER` or `flutter` on PATH) or chromium-headless-shell is missing; the CI job
// flutter-parity installs both and sets LAKAR_FLUTTER_REQUIRED=1 so a missing SDK becomes a failure.
// Diagnosis: LAKAR_PARITY_LOG=1 prints ratios; failing cases write reference/flutter/diff PNGs in packages/render/test/out/flutter-parity/.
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
 * Cases that do not meet the R5 threshold yet, with a temporary threshold and reason. Each entry should shrink as things
 * are fixed; entries that pass R5 are reported so they can be removed.
 */
const FLUTTER_KNOWN: Readonly<Record<string, { maxRatio: number; reason: string }>> = {
  'v2-fill-efek Galeri fill (BrdFx001)': { maxRatio: 0.1, reason: 'fill siblings with different padding (flutter-approximated warning): Expanded splits evenly' },
  'v26-web-page-styles Web page styles (V26Brd01)': {
    maxRatio: 0.225,
    reason: 'one layer per v26 style; clip shapes, multi-layer masks, tiled gradients, dashed strokes and exact image sizes have no Flutter equivalent (each layer has its flutter-unsupported/flutter-approximated warning; Linux 21.3%)',
  },
  'v27-interactive-states Interactive states / 390 (V27Brd02)': { maxRatio: 0.02, reason: 'a layer with a fixed width wider than its parent: CSS lets it overflow, a Flutter Column holds it to the width of the parent' },
  'v6-ikon-vektor Ikon / zigzag (BrdZig01)': { maxRatio: 0.04, reason: 'flutter_svg does not apply stroke-dashoffset (flutter-approximated warning)' },
  'landing Landing / Mobile gelap (BrdLnd02)': { maxRatio: 0.025, reason: 'Skia vs Chromium glyph rasterization of light text on a dark background (antialiased edges; Linux 1.9%)' },
  'v7-html-paste Card sample (Sv0jOb4h)': { maxRatio: 0.02, reason: 'antialiased glyph and stroke edges, Skia vs Chromium on Linux (1.3%; macOS < 1%)' },
  'v7-html-paste Pricing sample (UwrGw3xt)': { maxRatio: 0.02, reason: 'antialiased glyph and stroke edges, Skia vs Chromium on Linux (1.2%; macOS < 1%)' },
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

/** Icons of the expanded document + those the export asks for, glyphs from the real catalog (same as the reference render). */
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

// All page roots: boards and v20 free nodes. The Flutter harness gives hug roots roomy layout space;
// the PNG is still taken from the widget RepaintBoundary, so its size is intrinsic like a Chromium element screenshot.
const cases: Case[] = docs.flatMap(({ label, doc }) =>
  doc.pages
    .flatMap((p) => p.children)
    .map((b) => ({ id: '', label: `${label} ${b.name} (${b.id})`, doc, boardId: b.id, icons: glyphsFor(doc, b.id) })),
);
cases.forEach((c, i) => (c.id = `c${String(i + 1).padStart(3, '0')}`));

const dartStr = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\$/g, '\\$')}'`;

/** Working project: template + fonts + corpus assets + one `lib/cases/<id>/` folder per case + the `lib/cases.dart` registry. */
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
  // The same faces as the reference render, from WOFF 1.0 converted to TTF (Flutter Linux FreeType does not load WOFF/WOFF2).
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
  // Mesh and noise are skipped by the flutter target (mesh-fill / flutter-approximated warnings): the reference lacks both.
  const { result, png } = await render(resolveDocument(withoutFillTypes(c.doc, ['mesh', 'noise'])), c.boardId, faces, currentPage(), { icons: c.icons });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  return png!;
}

const required = process.env.LAKAR_FLUTTER_REQUIRED === '1';

describe('flutter parity: prerequisites', () => {
  it.runIf(required)('Flutter SDK and chromium-headless-shell installed (LAKAR_FLUTTER_REQUIRED=1)', () => {
    expect(flutterAvailable, `${FLUTTER} --version failed`).toBe(true);
    expect(browserInstalled, 'chromium-headless-shell is not installed').toBe(true);
  });
});

describe.skipIf(!flutterAvailable || !browserInstalled)('flutter parity: corpus output passes analyze and matches the Chromium render in pixels', () => {
  let rendered = { status: null as number | null, out: '' };
  beforeAll(async () => {
    writeProject();
    expect(run(['pub', 'get', '--offline']).status === 0 || run(['pub', 'get']).status === 0, 'flutter pub get failed').toBe(true);
    rendered = run(['test', 'test/render_test.dart', '--reporter', 'expanded']);
    await start();
    for (const f of readdirSync(DOC_CORPUS_ASSETS_DIR).filter((n) => n.endsWith('.png'))) addAsset(readFileSync(join(DOC_CORPUS_ASSETS_DIR, f)));
  }, 20 * 60_000);
  afterAll(async () => {
    await stop();
  });

  it('flutter analyze: 0 errors and 0 warnings on all outputs', () => {
    const r = run(['analyze', '--no-fatal-infos', 'lib']);
    const issues = r.out.split('\n').filter((l) => /^\s*(error|warning) •/.test(l));
    expect(issues, r.out).toEqual([]);
    expect(r.status, r.out).toBe(0);
  }, 10 * 60_000);

  it('flutter test renders all cases', () => {
    expect(rendered.status, rendered.out.slice(-8000)).toBe(0);
  });

  it.each(cases.map((c): [string, Case] => [c.label, c]))('%s', async (_label, c) => {
    const png = join(WORK, 'build', 'parity', `${c.id}.png`);
    expect(existsSync(png), `PNG ${c.id} does not exist`).toBe(true);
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
    expect(ok, `${c.label}: ${(ratio * 100).toFixed(3)}% of pixels differ (limit < ${(max * 100).toFixed(2)}%) ${r.reason ?? ''}${known ? ` — known: ${known.reason}` : ''}`).toBe(true);
    if (known && ratio < PARITY_MAX_RATIO) console.warn(`${c.label} now passes R5; remove it from FLUTTER_KNOWN`);
  }, 60_000);
});
