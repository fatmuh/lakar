// Tool kelola file untuk agen (spec-mcp-file-tools): /viewer/documents/{rename,move,folders,folders/rename} dalam sesi
// MCP, serta folder dan nama tampilan di list_documents. Render palsu; data di folder sementara.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer, loadConfig } from './index.js';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-agent-files-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setup() {
  const dataDir = await mkdtemp(join(root, 'data-'));
  const config = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/u', pexelsKeyFile: '/nonexistent/lakar-test/p', port: 0, dataDir };
  const daemon = buildServer({ config, render: {} as never });
  const raw = (url: string, payload: object, headers: Record<string, string> = {}) => daemon.app.inject({ method: 'POST', url, payload, headers });
  const sid = (await raw('/sessions', { client: 'lakar-mcp' })).json().data.sessionId as string;
  /** Panggil route sebagai agen; mengembalikan `[status, data | error]`. */
  const call = async (path: string, body: object = {}): Promise<[number, any]> => {
    const r = await raw(path, body, { 'x-lakar-session': sid });
    const j = r.json();
    return [r.statusCode, j.data ?? j.error];
  };
  const create = async (name: string) => (await raw('/viewer/docs', { name })).json().data.slug as string;
  const list = async () => (await call('/viewer/documents'))[1] as { documents: any[]; folders: any[]; active?: string };
  const doc = async (slug: string) => (await list()).documents.find((d) => d.slug === slug);
  const calls = (tool: string) => daemon.activity.recent().flatMap((e) => (e.type === 'call' && e.call.tool === tool ? [e.call] : []));
  return { ...daemon, raw, call, create, list, doc, calls };
}

describe('kelola file oleh agen', () => {
  it('folder: buat (diulang → folder yang sama), ganti nama, dan muncul di list_documents', async () => {
    const t = await setup();
    const [status, made] = await t.call('/viewer/documents/folders', { name: ' Client work ' });
    expect([status, made]).toEqual([200, { folder: { id: expect.any(String), name: 'Client work' }, created: true }]);
    expect((await t.call('/viewer/documents/folders', { name: 'client WORK' }))[1]).toEqual({ folder: made.folder, created: false });
    expect((await t.call('/viewer/documents/folders', { name: '  ' }))[0]).toBe(400);
    expect((await t.call('/viewer/documents/folders/rename', { folder: 'CLIENT work', name: 'Klien' }))[1]).toEqual({ folder: { id: made.folder.id, name: 'Klien' }, from: 'Client work' });
    await t.call('/viewer/documents/folders', { name: 'Arsip' });
    expect((await t.call('/viewer/documents/folders/rename', { folder: 'Arsip', name: 'klien' }))[1]).toMatchObject({ code: 'CONFLICT' });
    expect((await t.list()).folders).toEqual([{ id: expect.any(String), name: 'Arsip', documents: 0 }, { id: made.folder.id, name: 'Klien', documents: 0 }]);
    await t.app.close();
  });

  it('pindah beberapa file sekaligus lewat nama atau id folder; null → keluar', async () => {
    const t = await setup();
    const [a, b] = [await t.create('Landing Kopi'), await t.create('Dasbor')];
    const { folder } = (await t.call('/viewer/documents/folders', { name: 'Klien' }))[1];
    expect((await t.call('/viewer/documents/move', { slugs: [a, b, a], folder: 'klien' }))[1]).toEqual({ slugs: [a, b], folder });
    expect(await t.doc(a)).toMatchObject({ name: a, title: 'Landing Kopi', folder: 'Klien' });
    expect((await t.list()).folders).toEqual([{ ...folder, documents: 2 }]);
    expect(t.calls('move_documents').at(-1)).toMatchObject({ status: 'done', description: 'Move 2 files to Klien' });
    expect((await t.call('/viewer/documents/move', { slugs: [a], folder: null }))[1]).toEqual({ slugs: [a], folder: null });
    expect(await t.doc(a)).not.toHaveProperty('folder');
    expect((await t.call('/viewer/documents/move', { slugs: [a], folder: folder.id }))[0]).toBe(200);
    await t.app.close();
  });

  it('satu slug tidak ada → tidak ada yang dipindah; folder tidak ada → hint menyebut folder yang ada', async () => {
    const t = await setup();
    const a = await t.create('Satu');
    await t.call('/viewer/documents/folders', { name: 'Klien' });
    expect(await t.call('/viewer/documents/move', { slugs: [a, 'hilang'], folder: 'Klien' })).toEqual([404, expect.objectContaining({ code: 'NOT_FOUND', message: expect.stringContaining('hilang') })]);
    expect(await t.doc(a)).not.toHaveProperty('folder');
    expect(await t.call('/viewer/documents/move', { slugs: [a], folder: 'Lain' })).toEqual([404, expect.objectContaining({ hint: 'folder yang ada: "Klien"; buat baru lewat create_folder' })]);
    expect((await t.call('/viewer/documents/move', { slugs: [], folder: null }))[0]).toBe(400);
    expect((await t.call('/viewer/documents/move', { slugs: ['../x'], folder: null }))[0]).toBe(400);
    await t.app.close();
  });

  it('ganti nama: default dokumen aktif, sesi ikut pindah, folder tetap; nama terpakai → CONFLICT', async () => {
    const t = await setup();
    const [a, b] = [await t.create('Lama'), await t.create('Dipakai')];
    expect(await t.call('/viewer/documents/rename', { name: 'X' })).toEqual([409, expect.objectContaining({ code: 'NO_ACTIVE_DOC' })]);
    await t.call('/docs/open', { slug: a });
    await t.call('/viewer/documents/folders', { name: 'Klien' });
    await t.call('/viewer/documents/move', { slugs: [a], folder: 'Klien' });
    expect((await t.call('/viewer/documents/rename', { name: 'Dipakai' }))[1]).toMatchObject({ code: 'CONFLICT' });
    expect((await t.call('/viewer/documents/rename', { name: 'Landing Kopi' }))[1]).toEqual({ slug: 'landing-kopi', from: a, name: 'Landing Kopi' });
    expect(t.calls('rename_document').at(-1)).toMatchObject({ status: 'done', slug: 'landing-kopi', target: 'Landing Kopi' });
    expect(await t.list()).toMatchObject({ active: 'landing-kopi' });
    expect(await t.doc('landing-kopi')).toMatchObject({ title: 'Landing Kopi', folder: 'Klien', active: true });
    // Sesi tetap bisa menulis sesudah ganti nama.
    expect((await t.call('/boards'))[0]).toBe(200);
    expect((await t.call('/viewer/documents/rename', { slug: b, name: 'Dasbor' }))[1]).toMatchObject({ slug: 'dasbor', from: b });
    expect((await t.call('/viewer/documents/rename', { slug: 'hilang', name: 'Apa' }))[0]).toBe(404);
    await t.app.close();
  });

  it('jendela lain diberi tahu; tanpa sesi → 401; origin asing → 403', async () => {
    const t = await setup();
    const a = await t.create('Satu');
    const seen: string[] = [];
    t.activity.subscribeAll((e) => e.type === 'change' && seen.push(e.change.kind));
    await t.call('/viewer/documents/folders', { name: 'Klien' });
    await t.call('/viewer/documents/folders', { name: 'Klien' });
    await t.call('/viewer/documents/move', { slugs: [a], folder: 'Klien' });
    await t.call('/viewer/documents/rename', { slug: a, name: 'Dua' });
    expect(seen).toEqual(['folders', 'folders', 'rename']);
    for (const [path, body] of [['rename', { slug: 'dua', name: 'Z' }], ['move', { slugs: ['dua'], folder: null }], ['folders', { name: 'Z' }], ['folders/rename', { folder: 'Klien', name: 'Z' }]] as const) {
      expect((await t.raw(`/viewer/documents/${path}`, body)).statusCode, path).toBe(401);
      expect((await t.raw(`/viewer/documents/${path}`, body, { origin: 'https://evil.example' })).statusCode, path).toBe(403);
    }
    await t.app.close();
  });
});
