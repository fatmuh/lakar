// Target flutter @lakar/codegen (spec-flutter-codegen story 1): golden deterministik per dokumen korpus, opsi
// tokens/typescript, nama kelas/berkas, escape string Dart, dan helper hanya bila dipakai. Paritas piksel = story 2.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseDocument } from '../packages/core/src/index.ts';
import { IconCatalog } from '../packages/icons/src/index.ts';
import { type BoardNode, type LakarDocument } from '../packages/schema/src/index.ts';
import { generateCode, iconRefs, snakeName } from '../packages/codegen/src/index.ts';
import { blurRadius } from '../packages/codegen/src/flutter/widgets.ts';
import { print, str, call, list } from '../packages/codegen/src/flutter/dart.ts';
import { loadDocCorpus } from './support/doc-corpus.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const corpus = loadDocCorpus().map((d) => ({ label: `v${d.version}-${d.name}`, doc: parseDocument(d.raw) as LakarDocument }));
const fixtureOf = (name: string) => parseDocument(JSON.parse(readFileSync(join(root, 'tests', 'fixtures', 'codegen', name), 'utf8'))) as LakarDocument;
const docs = [...corpus, { label: 'komponen', doc: fixtureOf('komponen.lakar.json') }, { label: 'landing', doc: fixtureOf('landing.lakar.json') }, { label: 'interaksi', doc: fixtureOf('interaksi.lakar.json') }];
const boards = (doc: LakarDocument) => doc.pages.flatMap((p) => p.children as BoardNode[]);
const glyphsFor = (doc: LakarDocument, nodeId: string) => IconCatalog.load().glyphs(iconRefs(doc, { nodeId }));

function bundle(doc: LakarDocument, opts: { tokens?: boolean } = {}): string {
  return boards(doc)
    .map((b) => {
      const r = generateCode(doc, { nodeId: b.id, target: 'flutter', icons: glyphsFor(doc, b.id), ...opts });
      const files = r.files.map((f) => `----- ${f.path} -----\n${f.contents}`).join('\n');
      const warnings = r.warnings.map((w) => `${w.code} ${w.nodeId ?? '-'}: ${w.message}`).join('\n');
      return `===== board ${b.id} (${b.name}) =====\n${files}${warnings ? `\n----- warnings -----\n${warnings}\n` : ''}`;
    })
    .join('\n');
}

describe('codegen flutter: golden korpus', () => {
  it.each(docs.map((d): [string, LakarDocument] => [d.label, d.doc]))('%s: deterministik dan sama dengan golden', async (label, doc) => {
    const a = bundle(doc);
    expect(bundle(structuredClone(doc))).toBe(a);
    await expect(a).toMatchFileSnapshot(join(root, 'tests', 'fixtures', 'codegen', `${label}.flutter.txt`));
  });
});

describe('codegen flutter: berkas dan opsi', () => {
  const doc = corpus.find((c) => c.label === 'v3-tema-mode')!.doc;
  const [light, dark] = boards(doc);

  it('berkas utama snake_case + lakar_tokens.dart di akhir; typescript diabaikan', () => {
    const r = generateCode(doc, { nodeId: light!.id, target: 'flutter' });
    expect(r.files.map((f) => f.path)).toEqual(['kartu_terang.dart', 'lakar_tokens.dart']);
    expect(generateCode(doc, { nodeId: light!.id, target: 'flutter', typescript: false })).toEqual(r);
    expect(r.files[0]!.contents).toContain('class KartuTerang extends StatelessWidget');
    expect(r.files[0]!.contents).toContain('final t = LakarTokens.of(context);');
  });

  it('board bermode non-default memakai instance mode itu dan memasangnya lewat LakarTheme', () => {
    const main = generateCode(doc, { nodeId: dark!.id, target: 'flutter' }).files[0]!.contents;
    expect(main).toContain('const t = LakarTokens.dark;');
    expect(main).toMatch(/LakarTheme\(\s*tokens: t,/);
  });

  it('tokens:false → tanpa lakar_tokens.dart, ref token menjadi literal mode board + warning', () => {
    const r = generateCode(doc, { nodeId: dark!.id, target: 'flutter', tokens: false });
    expect(r.files.map((f) => f.path)).toEqual(['kartu_gelap.dart']);
    expect(r.files[0]!.contents).not.toMatch(/\bt\.\w/);
    expect(r.files[0]!.contents).not.toContain('lakar_tokens.dart');
    expect(r.files[0]!.contents).toContain('Color(0xFF0B0C0F)');
    expect(r.warnings.map((w) => w.code)).toContain('flutter-approximated');
  });

  it('lakar_tokens.dart: satu field per token, satu konstanta per mode, lerp/copyWith', () => {
    const tokens = generateCode(doc, { nodeId: light!.id, target: 'flutter' }).files.at(-1)!.contents;
    expect(tokens).toContain('class LakarTokens {');
    expect(tokens).toContain('class LakarTheme extends InheritedWidget {');
    expect(tokens).not.toContain('material');
    expect(tokens).toContain('static const light = LakarTokens(');
    expect(tokens).toContain('static const dark = LakarTokens(');
    expect(tokens).toContain("static const modes = <String, LakarTokens>{'light': light, 'dark': dark};");
    expect(tokens).toContain('fontWeightStrong: FontWeight.lerp(fontWeightStrong, other.fontWeightStrong, t)!,');
  });

  it('lakar_support.dart hanya ditulis bila dipakai (constraints)', () => {
    const plain = generateCode(doc, { nodeId: light!.id, target: 'flutter' });
    expect(plain.files.some((f) => f.path === 'lakar_support.dart')).toBe(false);
    const c = corpus.find((x) => x.label === 'v14-constraints')!.doc;
    const r = generateCode(c, { nodeId: boards(c)[0]!.id, target: 'flutter' });
    expect(r.files.map((f) => f.path)).toContain('lakar_support.dart');
    expect(r.files[0]!.contents).toContain("import 'lakar_support.dart';");
    expect(r.files[0]!.contents).toContain('LakarPin.end');
  });

  it('lakar_support.dart hanya memuat seksi yang dipakai; grid → LakarGrid dengan track dan penempatan', () => {
    const c = corpus.find((x) => x.label === 'v14-constraints')!.doc;
    const pinned = generateCode(c, { nodeId: boards(c)[0]!.id, target: 'flutter' }).files.find((f) => f.path === 'lakar_support.dart')!.contents;
    expect(pinned).toContain('class LakarPinned');
    expect(pinned).not.toContain('class LakarGrid');
    expect(pinned).not.toContain('LakarLinearAngle');
    const g = corpus.find((x) => x.label === 'v4-grid-galeri')!.doc;
    const out = generateCode(g, { nodeId: boards(g)[0]!.id, target: 'flutter' });
    expect(out.warnings.map((w) => w.message).join('\n')).not.toMatch(/Grid layout/);
    expect(out.files[0]!.contents).toContain('LakarGrid(');
    expect(out.files[0]!.contents).toMatch(/LakarTrack\.(fr|px|auto|minmax)\(/);
    const support = out.files.find((f) => f.path === 'lakar_support.dart')!.contents;
    expect(support).toContain('class LakarGrid extends MultiChildRenderObjectWidget');
    expect(support).toContain("import 'package:flutter/rendering.dart';");
  });

  it('komponen: variant set → satu widget dengan enum sumbu; instance setara → pemakaian; components:false → inline', () => {
    const v = corpus.find((x) => x.label === 'v16-variant-set')!.doc;
    const b = boards(v)[0]!.id;
    const r = generateCode(v, { nodeId: b, target: 'flutter' });
    expect(r.files.map((f) => f.path)).toEqual(['variant_set.dart', 'components/tombol.dart', 'lakar_tokens.dart']);
    expect(r.files[0]!.contents).toContain("import 'components/tombol.dart';");
    expect(r.files[0]!.contents).toContain("Tombol(label: 'Simpan')");
    expect(r.files[0]!.contents).toContain("Tombol(tone: TombolTone.ghost, label: 'Hapus')");
    const set = r.files.find((f) => f.path === 'components/tombol.dart')!.contents;
    expect(set).toContain('enum TombolTone { solid, ghost }');
    expect(set).toContain('final String label;');
    expect(set).toContain('child: switch (tone) {');
    expect(set).not.toContain('');
    expect(r.warnings).toEqual([]);
    const inline = generateCode(v, { nodeId: b, target: 'flutter', components: false });
    expect(inline.files.map((f) => f.path)).toEqual(['variant_set.dart', 'lakar_tokens.dart']);
    expect(inline.files[0]!.contents).not.toContain('Tombol(');
  });

  it('komponen dengan prop boolean/enum: switch berpola atas parameter, enum Dart per prop', () => {
    const k = corpus.find((x) => x.label === 'v5-komponen-kartu')!.doc;
    const r = generateCode(k, { nodeId: boards(k)[0]!.id, target: 'flutter' });
    const comps = r.files.filter((f) => f.path.startsWith('components/'));
    expect(comps.length).toBeGreaterThan(0);
    const all = comps.map((f) => f.contents).join('\n');
    expect(all).toMatch(/class \w+ extends StatelessWidget/);
    if (/\benum \w+ \{/.test(all) || /final bool \w+;/.test(all)) expect(all).toMatch(/(return|child:) switch \(/);
  });

  it('nama widget yang bentrok dengan tipe Flutter mendapat sufiks View', () => {
    const c = corpus.find((x) => x.label === 'v15-rich-text')!.doc;
    expect(generateCode(c, { nodeId: boards(c)[0]!.id, target: 'flutter' }).files[0]!.contents).toContain('class RichTextView extends StatelessWidget');
  });

  it('node anak sebagai akar ekspor; id tidak ada → NOT_FOUND', () => {
    const hero = light!.children[0]!;
    const r = generateCode(doc, { nodeId: hero.id, target: 'flutter' });
    expect(r.files[0]!.path).toBe(`${snakeName(hero.name)}.dart`);
    expect(() => generateCode(doc, { nodeId: 'Zzzzzzzz', target: 'flutter' })).toThrow(/does not exist/);
  });

  it('target React tidak berubah oleh target flutter (berkas default identik)', () => {
    const a = generateCode(doc, { nodeId: light!.id, target: 'react-tailwind' });
    generateCode(doc, { nodeId: light!.id, target: 'flutter' });
    expect(generateCode(doc, { nodeId: light!.id, target: 'react-tailwind' })).toEqual(a);
  });
});

describe('codegen flutter: helper murni', () => {
  it('snakeName: kata ASCII, awalan angka, kosong', () => {
    expect(snakeName('Kartu / Terang')).toBe('kartu_terang');
    expect(snakeName('3 Kolom')).toBe('frame_3_kolom');
    expect(snakeName('***')).toBe('frame');
  });

  it("str: escape \\, ', $, baris baru, dan kontrol", () => {
    expect(str("Rp 5$ isn't\\ok\nbaris")).toBe("'Rp 5\\$ isn\\'t\\\\ok\\nbaris'");
    expect(str('a\u0001b')).toBe("'a\\u{1}b'");
  });

  it('blurRadius: σ CSS = blur/2 ↔ σ Flutter = r·0.57735 + 0.5', () => {
    expect(blurRadius(0)).toBe('0');
    expect(+blurRadius(24) * 0.57735 + 0.5).toBeCloseTo(12, 3);
  });

  it('print: sebaris bila muat 80 kolom, selain itu satu argumen per baris dengan koma penutup', () => {
    expect(print(call('SizedBox', [['width', '10']]))).toBe('SizedBox(width: 10)');
    expect(print(call('Row', [['children', list('Widget', [call('Text', [[null, "'a'"]])])]]))).toBe("Row(\n  children: <Widget>[\n    Text('a'),\n  ],\n)");
  });
});
