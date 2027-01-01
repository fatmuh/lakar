// Ikon milik dokumen (v25, spec-custom-icons): op core + undo, deteksi perubahan board, render, codegen, dan migrasi.
import { describe, expect, it } from 'vitest';
import { findCustomIconUses, resolveDocument, searchCustomIcons, type CustomIcon, type DocOp, type LakarDocument } from '../packages/schema/src/index.ts';
import { applyOps, createDocument, parseDocument, transact } from '../packages/core/src/index.ts';
import { customIconGlyph, iconSvgSpec } from '../packages/render/src/index.ts';
import { touchedRoots } from '../packages/check/src/touched.ts';
import { generateCode } from '../packages/codegen/src/index.ts';

const MONO: CustomIcon = { viewBox: [0, 0, 24, 24], paths: [{ d: 'M5 12h14', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }] };
const MULTI: CustomIcon = { viewBox: [0, 0, 32, 16], paths: [{ d: 'M0 0h4v4z', fill: '#FF0000' }, { d: 'M8 0h4v4z', fill: '#0000FF' }] };
const run = (doc: LakarDocument, ops: DocOp[]) => transact(doc, { sessionId: 's', description: 'ops' }, (tx) => applyOps(tx, ops));
const body = ({ rev: _rev, ...rest }: LakarDocument) => rest;
const code = (p: Promise<unknown>) => p.then(() => 'OK', (e) => e.code);

/** Dua board; yang pertama memakai ikon `kopi`. */
async function fixture() {
  const r = await run(createDocument(), [
    { op: 'setIcons', icons: { kopi: MONO, pita: MULTI } },
    { op: 'add', parentId: null, ref: 'a', node: { type: 'board', name: 'A', x: 0, y: 0, width: 200, height: 200, screen: 'app' } },
    { op: 'add', parentId: null, ref: 'b', node: { type: 'board', name: 'B', x: 300, y: 0, width: 200, height: 200, screen: 'app' } },
    { op: 'add', parentId: '@a', ref: 'i', node: { type: 'icon', name: 'Icon / custom / kopi', lib: 'custom', icon: 'kopi', size: 24, color: '#123456' } },
  ] as DocOp[]);
  return { doc: r.doc, a: r.value.refs.a!, b: r.value.refs.b!, i: r.value.refs.i! };
}

describe('op setIcons', () => {
  it('tambah, ganti, hapus; undo memulihkan persis', async () => {
    const { doc } = await fixture();
    const r = await run(doc, [{ op: 'setIcons', icons: { kopi: MULTI, pita: null, baru: MONO } }]);
    expect(Object.keys(r.doc.icons!)).toEqual(['kopi', 'baru']);
    expect(body((await run(r.doc, r.inverse)).doc).icons).toEqual(doc.icons);
  });

  it('ikon terakhir dihapus → field hilang', async () => {
    const one = (await run(createDocument(), [{ op: 'setIcons', icons: { a: MONO } }])).doc;
    expect('icons' in (await run(one, [{ op: 'setIcons', icons: { a: null } }])).doc).toBe(false);
  });

  it('hapus yang masih dipakai → CONFLICT dan dokumen utuh; nama/gambar tidak sah → SCHEMA_INVALID', async () => {
    const { doc, i } = await fixture();
    await expect(run(doc, [{ op: 'setIcons', icons: { kopi: null } }])).rejects.toMatchObject({ code: 'CONFLICT', hint: expect.stringContaining(i) });
    expect(await code(run(doc, [{ op: 'setIcons', icons: { 'Nama Salah': MONO } }]))).toBe('SCHEMA_INVALID');
    expect(await code(run(doc, [{ op: 'setIcons', icons: { x: { ...MONO, paths: [{ d: 'url(javascript:1)' }] } } }]))).toBe('SCHEMA_INVALID');
    expect(await code(run(doc, [{ op: 'setIcons', icons: { x: '<svg/>' } }]))).toBe('SCHEMA_INVALID');
    // Node dihapus lebih dulu dalam transaksi yang sama → boleh.
    expect(await code(run(doc, [{ op: 'remove', id: i }, { op: 'setIcons', icons: { kopi: null } }] as DocOp[]))).toBe('OK');
  });

  it('ganti gambar hanya menyentuh board yang memakainya', async () => {
    const { doc, a } = await fixture();
    const next = (await run(doc, [{ op: 'setIcons', icons: { kopi: MULTI } }])).doc;
    expect(touchedRoots(resolveDocument(doc), resolveDocument(next))).toEqual([a]);
    const other = (await run(doc, [{ op: 'setIcons', icons: { pita: MONO } }])).doc;
    expect(touchedRoots(resolveDocument(doc), resolveDocument(other))).toEqual([]);
  });
});

it('pemakaian dihitung juga di override yang hanya menulis `icon`; pencarian memakai semua kata', () => {
  expect(findCustomIconUses({ pages: [{ children: [{ type: 'instance', id: 'Inst0001', overrides: { Icon0001: { icon: 'kopi' } } }, { type: 'icon', id: 'Icon0002', lib: 'lucide', icon: 'house' }] }] })).toEqual([{ name: 'kopi', nodeId: 'Inst0001' }]);
  const doc = { icons: { 'logo-kopi': MONO, kopi: MONO, teh: MONO } };
  expect(searchCustomIcons(doc, 'kopi').map((m) => m.icon)).toEqual(['kopi', 'logo-kopi']);
  expect(searchCustomIcons(doc, 'kopi logo').map((m) => m.icon)).toEqual(['logo-kopi']);
  expect(searchCustomIcons(doc, '*')).toHaveLength(3);
});

describe('gambar', () => {
  const attrs = (icon: CustomIcon, node: object) => iconSvgSpec(node, customIconGlyph('x', icon)).children!.map((c) => Object.fromEntries(c.attrs));
  it('satu warna mengikuti `color` dan `strokeWidth`; multiwarna tidak', () => {
    expect(attrs(MONO, { color: '#123456' })[0]).toEqual({ d: 'M5 12h14', fill: 'none', stroke: '#123456', 'stroke-width': '1.5', 'stroke-linecap': 'round' });
    expect(attrs(MONO, { strokeWidth: 3 })[0]).toMatchObject({ stroke: '#000000', 'stroke-width': '3' });
    expect(attrs({ ...MONO, color: '#0A84FF' }, {})[0]).toMatchObject({ stroke: '#0A84FF' });
    expect(attrs(MULTI, { color: '#123456' }).map((a) => a.fill)).toEqual(['#FF0000', '#0000FF']);
  });

  it('ekspor kode mengambil gambar dari dokumen tanpa glyph dari pemanggil', async () => {
    const { doc, a } = await fixture();
    for (const target of ['react-css', 'react-tailwind', 'flutter'] as const) {
      const r = generateCode(doc, { nodeId: a, target });
      expect(r.files.map((f) => f.contents).join('\n'), target).toContain('M5 12h14');
      expect(r.warnings.map((w) => w.code), target).not.toContain('icon-glyph-missing');
    }
  });
});

it('dokumen v24 terbuka sebagai v25 tanpa perubahan isi', () => {
  const doc = createDocument();
  const old = parseDocument({ ...doc, schemaVersion: 24 });
  expect(old).toEqual(doc);
});
