// Op core breakpoint (spec-breakpoints): edit virtual menjadi override, reset, refusal struktural, guard base, undo.
import { describe, expect, it } from 'vitest';
import { LakarError, resolveDocument, SCHEMA_VERSION, zodToLakarError, LakarDocument, type BoardNode, type LakarDocument as Doc } from '@lakar/schema';
import { applyOps, beginTransaction, transact } from './index.js';

type Raw = Record<string, unknown>;
const BASE = 'Base0001';
const TABLET = 'Bp768001';
const PHONE = 'Bp390001';

const parse = (raw: unknown): Doc => {
  const r = LakarDocument.safeParse(raw);
  if (!r.success) throw zodToLakarError(r.error, 'dokumen tidak valid');
  return r.data;
};
const fixture = (): Doc =>
  parse({
    schemaVersion: SCHEMA_VERSION,
    id: 'Dddddddd',
    rev: 0,
    pages: [
      {
        id: 'Pppppppp',
        name: 'P',
        children: [
          {
            type: 'board',
            id: BASE,
            name: 'Home',
            x: 0,
            y: 0,
            width: 1440,
            height: 800,
            screen: 'landing',
            children: [
              {
                type: 'frame',
                id: 'Hero0001',
                name: 'Hero',
                x: 80,
                y: 80,
                width: 1000,
                height: 300,
                position: 'absolute',
                layout: 'row',
                gap: 24,
                children: [{ type: 'text', id: 'Title001', name: 'Title', content: 'Desktop', size: 48, color: '#111111' }],
              },
            ],
          },
          {
            type: 'board',
            id: TABLET,
            name: 'Home tablet',
            x: 1500,
            y: 0,
            width: 768,
            height: 800,
            screen: 'app',
            breakpoint: { baseId: BASE, overrides: { Hero0001: { layout: 'column' }, Title001: { color: '#FF0000' } } },
            children: [],
          },
          {
            type: 'board',
            id: PHONE,
            name: 'Home phone',
            x: 2300,
            y: 0,
            width: 390,
            height: 800,
            screen: 'mobile',
            breakpoint: { baseId: BASE, overrides: { Title001: { size: 28 } } },
            children: [],
          },
        ],
      },
    ],
  });

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(LakarError);
    return (e as LakarError).code;
  }
  return expect.unreachable('op seharusnya melempar') as never;
};
const caught = (fn: () => unknown): LakarError => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(LakarError);
    return e as LakarError;
  }
  return expect.unreachable('op seharusnya melempar') as never;
};
const board = (doc: Doc, id: string) => doc.pages[0]!.children.find((b) => b.id === id)! as BoardNode;
const effective = (doc: Doc, boardId: string, nodeId: string): Raw | undefined => {
  const resolved = resolveDocument(doc) as unknown as { pages: { children: Raw[] }[] };
  const b = resolved.pages[0]!.children.find((x) => x.id === boardId)!;
  const walk = (n: Raw): Raw | undefined => (n.id === nodeId ? n : ((n.children as Raw[] | undefined) ?? []).map(walk).find(Boolean));
  return (b.children as Raw[]).map(walk).find(Boolean);
};
const runOps = (doc: Doc, ops: unknown) => transact(doc, { sessionId: 's', description: 'ops' }, (tx) => applyOps(tx, ops));

describe('update alamat breakpoint → override tersimpan', () => {
  it('menulis override board sendiri tanpa mengubah base/tablet; nilai efektif cascade benar', async () => {
    const doc = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.update(`${PHONE}/Title001`, { content: 'Mobile', color: '#0000FF' });
    tx.update(`${PHONE}/Hero0001`, { gap: 12 });
    const r = tx.commit('breakpoint edits');
    const meta = board(r.doc, PHONE).breakpoint!;
    expect(meta.overrides).toMatchObject({ Title001: { size: 28, content: 'Mobile', color: '#0000FF' }, Hero0001: { gap: 12 } });
    expect(board(r.doc, BASE).children[0]).toMatchObject({ layout: 'row', gap: 24 });
    expect(board(r.doc, TABLET).breakpoint!.overrides!.Title001).toEqual({ color: '#FF0000' });
    expect(effective(r.doc, PHONE, `${PHONE}/Title001`)).toMatchObject({ content: 'Mobile', color: '#0000FF', size: 28 });
    expect(effective(r.doc, PHONE, `${PHONE}/Hero0001`)).toMatchObject({ layout: 'column', gap: 12 });
    // Invers op mengembalikan map override persis.
    const back = await runOps(r.doc, r.inverse);
    expect({ ...back.doc, rev: doc.rev }).toEqual(doc);
  });

  it('edit base menjangkau breakpoint kecuali properti yang di-override', () => {
    const doc = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.update('Title001', { content: 'Base baru', size: 52, color: '#333333' });
    const r = tx.commit('edit base');
    expect(effective(r.doc, PHONE, `${PHONE}/Title001`)).toMatchObject({ content: 'Base baru', size: 28, color: '#FF0000' });
    expect(effective(r.doc, TABLET, `${TABLET}/Title001`)).toMatchObject({ content: 'Base baru', size: 52, color: '#FF0000' });
  });

  it('override invalid ditolak sebelum ditulis; properti terlarang ditolak', () => {
    const doc = fixture();
    expect(code(() => beginTransaction(doc, { sessionId: 's' }).update(`${PHONE}/Title001`, { size: -1 }))).toBe('SCHEMA_INVALID');
    expect(code(() => beginTransaction(doc, { sessionId: 's' }).update(`${PHONE}/Title001`, { type: 'rect' }))).toBe('SCHEMA_INVALID');
    expect(code(() => beginTransaction(doc, { sessionId: 's' }).update(`${PHONE}/Gone0001`, { content: 'x' }))).toBe('NOT_FOUND');
  });
});

describe('resetOverride breakpoint', () => {
  it('props selektif menghapus hanya properti itu; nilai kembali mewarisi cascade', async () => {
    const doc = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.resetOverride(`${PHONE}/Title001`, ['size']);
    const r = tx.commit('reset');
    expect(board(r.doc, PHONE).breakpoint!.overrides?.Title001).toBeUndefined();
    expect(effective(r.doc, PHONE, `${PHONE}/Title001`)).toMatchObject({ size: 48, color: '#FF0000' });
    const back = await runOps(r.doc, r.inverse);
    expect({ ...back.doc, rev: doc.rev }).toEqual(doc);
  });

  it('scope subtree membersihkan key layer dan turunannya; owner membersihkan semua override board', () => {
    const doc = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.resetOverride(`${PHONE}/Hero0001`, undefined, 'subtree');
    expect(board(tx.view(), PHONE).breakpoint!.overrides).toBeUndefined();
    tx.rollback();

    const tx2 = beginTransaction(doc, { sessionId: 's' });
    tx2.resetOverride(`${PHONE}/Title001`, undefined, 'owner');
    expect(board(tx2.view(), PHONE).breakpoint!.overrides).toBeUndefined();
    tx2.rollback();
  });
});

describe('structural writes breakpoint', () => {
  it.each([
    ['add ke board breakpoint', (tx: { add: (p: string | null, n: unknown) => unknown }, ids: { phone: string }) => tx.add(ids.phone, { type: 'rect', name: 'R', width: 10, height: 10 })],
    ['add ke alamat virtual', (tx: { add: (p: string | null, n: unknown) => unknown }, ids: { phone: string }) => tx.add(`${ids.phone}/Hero0001`, { type: 'rect', name: 'R', width: 10, height: 10 })],
    ['remove alamat virtual', (tx: { remove: (id: string) => unknown }, ids: { phone: string }) => tx.remove(`${ids.phone}/Title001`)],
    ['move alamat virtual', (tx: { move: (id: string, p: string | null) => unknown }, ids: { phone: string; base: string }) => tx.move(`${ids.phone}/Title001`, ids.base)],
    ['move node ke breakpoint', (tx: { move: (id: string, p: string | null) => unknown }, ids: { phone: string }) => tx.move('Title001', ids.phone)],
    ['replace alamat virtual', (tx: { replace: (id: string, n: unknown) => unknown }, ids: { phone: string }) => tx.replace(`${ids.phone}/Title001`, { type: 'rect', name: 'R', width: 10, height: 10 })],
    ['duplicate alamat virtual', (tx: { duplicate: (id: string) => unknown }, ids: { phone: string }) => tx.duplicate(`${ids.phone}/Title001`)],
  ])('%s → refusal actionable', (_label, run) => {
    const doc = fixture();
    const e = caught(() => run(beginTransaction(doc, { sessionId: 's' }) as never, { phone: PHONE, base: BASE }));
    expect(e.code).toBe('SCHEMA_INVALID');
    expect(e.hint).toContain('Layer breakpoint berasal dari board dasar');
  });

  it('remove base yang masih dirujuk → CONFLICT; breakpoint boleh dihapus lebih dulu di transaksi sama', () => {
    const doc = fixture();
    const e = caught(() => beginTransaction(doc, { sessionId: 's' }).remove(BASE));
    expect(e.code).toBe('CONFLICT');
    expect(e.hint).toContain('hapus breakpoint');

    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.remove(PHONE);
    tx.remove(TABLET);
    tx.remove(BASE);
    const r = tx.commit('remove responsive family');
    expect(r.doc.pages[0]!.children).toEqual([]);
  });
});
