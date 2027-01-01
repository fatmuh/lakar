// File transport `lakar --file` (spec-collab-cloud story 2): FileTransport maps the same tool routes
// as lakard directly to DocStore + core transactions on one `.lakar.json` — no HTTP, session, or render.
// Render/network/viewer tools → NOT_SUPPORTED; missing/broken file → clear start error.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDocument } from '@lakar/core';
import type { IconCatalogPort } from '@lakar/ports';
import type { IconGlyph } from '@lakar/schema';
import { FileTransport } from './file-transport.js';

const DESC = 'file transport test step';

/** Fake icon catalog: canonical passes everything, search has one result, no data files. */
const fakeIcons: IconCatalogPort<string, IconGlyph> = {
  versions: { lucide: '0.test' },
  canonical: (_lib, icon) => ({ icon, version: '0.test' }),
  search: (query) => [{ lib: 'lucide', icon: query }],
  glyph: () => undefined,
};

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-filetransport-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Write a `<slug>.lakar.json` fixture document in a new directory; returns {dir, file, slug}. */
async function fixture(slug: string, doc: unknown = createDocument()): Promise<{ dir: string; file: string; slug: string }> {
  const dir = await mkdtemp(join(root, 'ft-'));
  const file = join(dir, `${slug}.lakar.json`);
  await writeFile(file, JSON.stringify(doc), 'utf8');
  return { dir, file, slug };
}

const transport = (file: string) => new FileTransport(file, { icons: fakeIcons, skillsDir: join(root, 'skills') });

describe('FileTransport: start', () => {
  it('missing file → clear start error', async () => {
    const { dir } = await fixture('here');
    expect(() => new FileTransport(join(dir, 'absent.lakar.json'))).toThrow(/cannot read/);
  });

  it('not .lakar.json → start error', async () => {
    const dir = await mkdtemp(join(root, 'ft-suffix-'));
    const f = join(dir, 'doc.json');
    await writeFile(f, '{}');
    expect(() => new FileTransport(f)).toThrow(/\.lakar\.json/);
  });

  it('broken JSON → error start', async () => {
    const dir = await mkdtemp(join(root, 'ft-badjson-'));
    const f = join(dir, 'broken.lakar.json');
    await writeFile(f, '{not-json', 'utf8');
    expect(() => new FileTransport(f)).toThrow(/is not valid JSON/);
  });

  it('broken schema → start error', async () => {
    const { file } = await fixture('bad', { not: 'a document' });
    expect(() => new FileTransport(file)).toThrow(/is broken/);
  });
});

describe('FileTransport: session, status, open_doc', () => {
  it('/sessions no-op; /status menandai transport file', async () => {
    const { file, slug } = await fixture('status-doc');
    const t = transport(file);
    const s = await t.call<{ sessionId: string }>('/sessions', {});
    expect(s.ok && typeof s.data.sessionId === 'string').toBe(true);
    const st = await t.status<{ transport: string; file: string; slug: string; sessions: { count: number } }>();
    expect(st.ok).toBe(true);
    if (!st.ok) return;
    expect(st.data.transport).toBe('file');
    expect(st.data.file).toBe(file);
    expect(st.data.slug).toBe(slug);
    expect(st.data.sessions.count).toBe(1);
  });

  it('open_doc is idempotent: same rev, other slug → NOT_FOUND', async () => {
    const { file, slug } = await fixture('doc-active');
    const t = transport(file);
    const a = await t.call<{ slug: string; rev: number; source: string; viewerOpen: boolean }>('/docs/open', {});
    expect(a.ok).toBe(true);
    expect(a.ok && a.data).toMatchObject({ slug, rev: 0, source: 'file', viewerOpen: false });
    const b = await t.call<{ slug: string; rev: number }>('/docs/open', { slug });
    expect(b.ok && b.data.rev).toBe(0);
    const other = await t.call('/docs/open', { slug: 'some-other' });
    expect(!other.ok && other.error.code).toBe('NOT_FOUND');
  });

  it('list_documents: one entry, the active file', async () => {
    const { file, slug } = await fixture('doc-list');
    const t = transport(file);
    const r = await t.call<{ documents: { slug: string; active: boolean }[]; active: string }>('/viewer/documents', {});
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.documents).toHaveLength(1);
    expect(r.data.documents[0]).toMatchObject({ slug, active: true });
    expect(r.data.active).toBe(slug);
  });
});

describe('FileTransport: execute writes the file', () => {
  it('execute adds a board → rev+1, file and history written, no check', async () => {
    const { file, slug, dir } = await fixture('eksek');
    const t = transport(file);
    const r = await t.call<{ rev: number; created: { id: string }[]; target: { slug: string } }>('/execute', {
      code: `add(null,{type:'board',name:'Hero',x:0,y:0,width:390,height:844,screen:'mobile'})`,
      description: 'add a hero landing board',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.rev).toBe(1);
    expect(r.data.created).toHaveLength(1);
    expect(r.data.target.slug).toBe(slug);
      // The file is written atomically by DocStore (rev + board).
    const onDisk = JSON.parse(await readFile(file, 'utf8')) as { rev: number; pages: { children: { name: string }[] }[] };
    expect(onDisk.rev).toBe(1);
    expect(onDisk.pages[0]!.children[0]!.name).toBe('Hero');
      // History + snapshot sidecars exist.
    const hist = await readFile(join(dir, `${slug}.history.jsonl`), 'utf8');
    const entry = JSON.parse(hist.trim()) as { rev: number; client: string; description: string };
    expect(entry).toMatchObject({ rev: 1, client: 'lakar-mcp', description: 'add a hero landing board' });
  });

  it('read-only (no op) → rev unchanged, value returned', async () => {
    const { file } = await fixture('read-only');
    const t = transport(file);
    const r = await t.call<{ rev: number; value: number }>('/execute', { code: '1+1', description: DESC });
    expect(r.ok).toBe(true);
    expect(r.ok && r.data.rev).toBe(0);
    expect(r.ok && r.data.value).toBe(2);
  });

  it('missing description → SCHEMA_INVALID + editId; the fix through editId succeeds', async () => {
    const { file } = await fixture('editid');
    const t = transport(file);
    const bad = await t.call('/execute', { code: `add(null,{type:'board',name:'B',x:0,y:0,width:10,height:10,screen:'app'})` });
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.error.code).toBe('SCHEMA_INVALID');
    expect(bad.error.editId).toEqual(expect.any(String));
    const fixed = await t.call<{ rev: number }>('/execute', { editId: bad.error.editId, description: 'board from the editId test' });
    expect(fixed.ok && fixed.data.rev).toBe(1);
  });

  it('dryRun: changes returned without commit/history', async () => {
    const { file, dir, slug } = await fixture('dryrun');
    const t = transport(file);
    const r = await t.call<{ rev: number; dryRun: boolean; changes: { counts: { added: number } } }>('/execute', {
      code: `add(null,{type:'board',name:'B',x:0,y:0,width:10,height:10,screen:'app'})`,
      description: 'dry run test preview',
      dryRun: true,
    });
    expect(r.ok).toBe(true);
    expect(r.ok && r.data.dryRun).toBe(true);
    expect(r.ok && r.data.changes.counts.added).toBe(1);
    const onDisk = JSON.parse(await readFile(file, 'utf8')) as { rev: number };
    expect(onDisk.rev).toBe(0);
    await expect(readFile(join(dir, `${slug}.history.jsonl`), 'utf8')).rejects.toThrow();
  });

  it('setTokens through execute; getTokens reads it back', async () => {
    const { file } = await fixture('tokens');
    const t = transport(file);
    const r = await t.call('/execute', {
      code: `setTokens({'colors.brand':{type:'color',value:'#FF6B60'}})`,
      description: 'set the brand colour token',
    });
    expect(r.ok).toBe(true);
    const read = await t.call<{ value: { tokens: Record<string, unknown> } }>('/execute', { code: 'getTokens()', description: 'read the brand colour token' });
    expect(read.ok).toBe(true);
    expect(read.ok && read.data.value.tokens['colors.brand']).toMatchObject({ type: 'color', value: '#FF6B60' });
  });

  it('photo() in code → NOT_SUPPORTED (needs lakard network)', async () => {
    const { file } = await fixture('photo');
    const t = transport(file);
    const r = await t.call('/execute', { code: `photo('unsplash:abc')`, description: 'import a lakar test photo' });
    expect(!r.ok && r.error.code).toBe('NOT_SUPPORTED');
  });
});

describe('FileTransport: write_html', () => {
  it('writes HTML without a renderer: real board/layers, dropped report, undo hook, file changes', async () => {
    const { file, slug } = await fixture('write-html-file');
    const t = transport(file);
    const r = await t.call<{ rev: number; rootIds: string[]; createdNodes: { type: string }[]; report: { kind: string; dropped: unknown[] } }>('/viewer/write-html', {
      html: '<div style="display:flex;flex-direction:column;padding:16px"><h1>Hello</h1><p style="margin:0 auto">Body</p></div>',
      name: 'HTML board',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.rev).toBe(1);
    expect(r.data.rootIds).toHaveLength(1);
    expect(r.data.createdNodes[0]).toMatchObject({ type: 'frame' });
    expect(r.data.report).toMatchObject({ kind: 'write-html', layers: 3, texts: 2 });
    expect(r.data.report.dropped).toEqual([expect.objectContaining({ kind: 'property', name: 'margin' })]);
    const onDisk = JSON.parse(await readFile(file, 'utf8')) as { rev: number; pages: { children: { name: string; children?: { layout?: string }[] }[] }[] };
    expect(onDisk.rev).toBe(1);
    expect(onDisk.pages[0]!.children[0]!.name).toBe('HTML board');
    expect(onDisk.pages[0]!.children[0]!.children?.[0]?.layout).toBe('column');
    const undo = await t.call<{ rev: number }>('/viewer/undo', {});
    expect(undo.ok).toBe(true);
    expect((JSON.parse(await readFile(file, 'utf8')) as { rev: number }).rev).toBe(2);
    void slug;
  });
});

describe('FileTransport: route NOT_SUPPORTED', () => {
  it.each(['/screenshot', '/export', '/layout-check', '/viewer/fix-check', '/viewer/paste', '/viewer/import-url', '/viewer/visual-diff', '/viewer/selection', '/photos/search', '/photos/import', '/route/ngawur'])(
    '%s → NOT_SUPPORTED with a lakard hint',
    async (path) => {
      const { file } = await fixture('nsup');
      const t = transport(file);
      const r = await t.call(path, {});
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error.code).toBe('NOT_SUPPORTED');
      expect(r.error.hint).toMatch(/lakard/);
    },
  );
});

describe('FileTransport: reading the document', () => {
  const withBoard = async (slug: string) => {
    const f = await fixture(slug);
    const t = transport(f.file);
    const r = await t.call<{ created: { id: string }[] }>('/execute', {
      code: `const b=add(null,{type:'board',name:'Hero',x:0,y:0,width:390,height:844,screen:'mobile'}); add(b,{type:'text',name:'Title',content:'Hello',size:24,position:'absolute',x:20,y:20})`,
      description: 'hero board with a title',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error('withBoard: execute failed');
    return { ...f, t, boardId: r.data.created[0]!.id };
  };

  it('list_boards after execute', async () => {
    const { t, boardId, slug } = await withBoard('boards');
    const r = await t.call<{ slug: string; boards: { id: string; name: string; childCount: number }[] }>('/boards', {});
    expect(r.ok).toBe(true);
    expect(r.ok && r.data.slug).toBe(slug);
    expect(r.ok && r.data.boards).toEqual([expect.objectContaining({ id: boardId, name: 'Hero', childCount: 1 })]);
  });

  it('inspect returns a tree without bounds (no render)', async () => {
    const { t, boardId } = await withBoard('insp');
    const r = await t.call<{ boardId: string; node: Record<string, unknown> }>('/inspect', { id: boardId, depth: 2 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.boardId).toBe(boardId);
    expect(r.data.node.name).toBe('Hero');
    expect(JSON.stringify(r.data.node)).not.toContain('"bounds"');
    const nope = await t.call('/inspect', { id: 'ZZZZZZZZ' });
    expect(!nope.ok && nope.error.code).toBe('NOT_FOUND');
  });

  it('inspect a v20 free node and its descendants (list_boards parity)', async () => {
    const { file } = await fixture('free-inspect');
    const t = transport(file);
    const e = await t.call<{ created: { id: string }[] }>('/execute', {
      code: `const fr=add(null,{type:'frame',name:'Free Frame',position:'absolute',x:1500,y:0,width:200,height:150}); add(fr,{type:'rect',name:'Inside',position:'absolute',x:10,y:10,width:50,height:40})`,
      description: 'free node for inspect',
    });
    expect(e.ok).toBe(true);
    if (!e.ok) return;
    const [freeId, childId] = e.data.created.map((c) => c.id);
    const boards = await t.call<{ freeNodes?: { id: string }[] }>('/boards', {});
    expect(boards.ok && boards.data.freeNodes?.some((b) => b.id === freeId)).toBe(true);
    for (const id of [freeId, childId]) {
      const r = await t.call<{ boardId: string; node: { id: string; name: string } }>('/inspect', { id, depth: 2 });
      expect(r.ok, `${id}: ${!r.ok && JSON.stringify(r.error)}`).toBe(true);
      if (r.ok) {
        expect(r.data.boardId).toBe(freeId);
        expect(r.data.node.id).toBe(id);
      }
    }
  });

  it('pages: list, create, switch, tree', async () => {
    const { t, boardId } = await withBoard('page');
    const list = await t.call<{ pages: { name: string }[]; active: { name: string } }>('/pages', {});
    expect(list.ok && list.data.active.name).toBe('Page 1');
    const created = await t.call<{ page: { id: string; name: string; index: number } }>('/pages/create', { name: 'Page Two' });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.data.page).toMatchObject({ name: 'Page Two', index: 1, boards: 0 });
    const sw = await t.call<{ page: { name: string }; previous: { id: string } }>('/pages/switch', { page: 'Page 1' });
    expect(sw.ok && sw.data.previous.id).toBe(created.data.page.id);
    const tree = await t.call<{ page: { name: string }; children: { id: string; name: string }[] }>('/pages/tree', { page: 'Page 1' });
    expect(tree.ok && tree.data.children).toEqual([expect.objectContaining({ id: boardId, name: 'Hero' })]);
  });

  it('commentCount: open threads on a node show in tree and inspect (daemon parity)', async () => {
    const { t, boardId } = await withBoard('comment-node');
    const c = await t.call('/comments/create', { text: 'check the hero', nodeId: boardId });
    expect(c.ok).toBe(true);
    const tree = await t.call<{ children: { id: string; commentCount?: number }[] }>('/pages/tree', {});
    expect(tree.ok && tree.data.children[0]).toMatchObject({ id: boardId, commentCount: 1 });
    const ins = await t.call<{ node: { commentCount?: number } }>('/inspect', { id: boardId });
    expect(ins.ok && ins.data.node.commentCount).toBe(1);
  });

  it('analyze/colors reads the colours nodes use', async () => {
    const { file } = await fixture('colour');
    const t = transport(file);
    const e = await t.call('/execute', {
      code: `const b=add(null,{type:'board',name:'B',x:0,y:0,width:100,height:100,screen:'app'}); add(b,{type:'text',name:'T',content:'x',size:12,color:'#FF6B60'})`,
      description: 'coloured text for the audit',
    });
    expect(e.ok).toBe(true);
    const r = await t.call<{ colors: { value: string }[] }>('/analyze/colors', {});
    expect(r.ok && r.data.colors.length).toBeGreaterThan(0);
    expect(r.ok && r.data.colors[0]!.value).toBe('#FF6B60');
  });

  it('icons/search uses the injected catalog', async () => {
    const { file } = await fixture('icons');
    const t = transport(file);
    const r = await t.call<{ results: { icon: string }[] }>('/icons/search', { query: 'dumbbell' });
    expect(r.ok && r.data.results[0]).toMatchObject({ lib: 'lucide', icon: 'dumbbell' });
  });

  it('skills/read: empty list without a directory; nonsense name → NOT_FOUND', async () => {
    const { file } = await fixture('skill');
    const t = transport(file);
    const list = await t.call<{ skills: { name: string; available: boolean }[] }>('/skills/read', {});
    expect(list.ok && list.data.skills.every((s) => !s.available)).toBe(true);
    const nope = await t.call('/skills/read', { name: 'ngawur' });
    expect(!nope.ok && nope.error.code).toBe('NOT_FOUND');
  });

  it('export_code dtcg (tokens.json) and react-tailwind without render', async () => {
    const { t, boardId } = await withBoard('export-code');
    await t.call('/execute', { code: `setTokens({'colors.brand':{type:'color',value:'#123456'}})`, description: 'set a token for export' });
    const dtcg = await t.call<{ files: { path: string }[] }>('/viewer/export-code', { target: 'dtcg' });
    expect(dtcg.ok && dtcg.data.files).toEqual([expect.objectContaining({ path: 'tokens.json' })]);
    const react = await t.call<{ target: string; id: string; files: { path: string }[] }>('/viewer/export-code', { id: boardId });
    expect(react.ok).toBe(true);
    expect(react.ok && react.data.target).toBe('react-tailwind');
    expect(react.ok && react.data.files.some((f) => f.path.endsWith('.tsx'))).toBe(true);
    const flutter = await t.call<{ target: string; files: { path: string }[] }>('/viewer/export-code', { id: boardId, target: 'flutter' });
    expect(flutter.ok && flutter.data.target).toBe('flutter');
    expect(flutter.ok && flutter.data.files.map((f) => f.path).at(-1)).toBe('lakar_tokens.dart');
  });

  it('export_svg without render: board → standalone SVG; non-vector node → EXPORT_FAILED', async () => {
    const { t, boardId } = await withBoard('export-svg');
    const ex = await t.call('/execute', { code: `add('${boardId}',{type:'path',name:'V',position:'absolute',x:0,y:0,width:24,height:24,d:'M0 0h24v24z',viewBox:[0,0,24,24],fills:[{type:'solid',color:'#000000'}]})`, description: 'add a test vector path' });
    expect(ex.ok, JSON.stringify(ex)).toBe(true);
    const r = await t.call<{ id: string; type: string; svg: string; dropped: string[] }>('/viewer/export-svg', { id: boardId });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(r.ok && r.data.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), r.ok ? r.data.svg : '').toBe(true);
    expect(r.ok && r.data.svg.includes('d="M0 0h24v24z"'), r.ok ? r.data.svg : '').toBe(true);
  });
});

describe('FileTransport: comments', () => {
  it('create/reply/resolve/delete with the session agent as author', async () => {
    const { file, slug, dir } = await fixture('komen');
    const t = transport(file);
    t.setAgent(() => 'claude-code');
    const c = await t.call<{ rev: number; thread: { id: string; status: string; messages: { author: { kind: string; name: string } }[] } }>('/comments/create', { text: 'make the title bigger', x: 10, y: 20 });
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(c.data.rev).toBe(1);
    const thread = c.data.thread;
    expect(thread.status).toBe('open');
    expect(thread.messages[0]!.author).toEqual({ kind: 'agent', name: 'claude-code' });
    const list = await t.call<{ total: number; open: number }>('/comments', {});
    expect(list.ok && list.data.total).toBe(1);
    expect(list.ok && list.data.open).toBe(1);
    const rep = await t.call('/comments/reply', { threadId: thread.id, text: 'made it bigger' });
    expect(rep.ok).toBe(true);
    const res = await t.call<{ status: string }>('/comments/resolve', { threadId: thread.id });
    expect(res.ok && res.data.status).toBe('resolved');
    const del = await t.call('/comments/delete', { threadId: thread.id });
    expect(del.ok).toBe(true);
    const empty = await t.call<{ total: number }>('/comments', {});
    expect(empty.ok && empty.data.total).toBe(0);
    // The history next to the file records the comment rev under the agent.
    const lines = (await readFile(join(dir, `${slug}.history.jsonl`), 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as { opsSummary: string; agent?: string });
    expect(lines.every((e) => e.opsSummary === 'comments')).toBe(true);
    expect(lines[0]!.agent).toBe('claude-code');
  });
});

describe('FileTransport: undo/redo', () => {
  it('undo reverts the execute (rev goes up, board gone); redo restores it', async () => {
    const { file } = await fixture('undo');
    const t = transport(file);
    await t.call('/execute', { code: `add(null,{type:'board',name:'B1',x:0,y:0,width:10,height:10,screen:'app'})`, description: 'first board for undo' });
    await t.call('/execute', { code: `add(null,{type:'board',name:'B2',x:100,y:0,width:10,height:10,screen:'app'})`, description: 'second board for undo' });
    const u = await t.call<{ rev: number; undone: { description: string }[]; available: { undo: number; redo: number } }>('/viewer/undo', {});
    expect(u.ok).toBe(true);
    expect(u.ok && u.data.rev).toBe(3);
    expect(u.ok && u.data.undone).toEqual([expect.objectContaining({ description: 'second board for undo' })]);
    const doc = JSON.parse(await readFile(file, 'utf8')) as { rev: number; pages: { children: unknown[] }[] };
    expect(doc.rev).toBe(3);
    expect(doc.pages[0]!.children).toHaveLength(1);
    const r = await t.call<{ rev: number; redone: { description: string }[] }>('/viewer/redo', {});
    expect(r.ok && r.data.rev).toBe(4);
    const doc2 = JSON.parse(await readFile(file, 'utf8')) as { pages: { children: unknown[] }[] };
    expect(doc2.pages[0]!.children).toHaveLength(2);
  });

  it('undo without steps → NOT_FOUND', async () => {
    const { file } = await fixture('undo-empty');
    const t = transport(file);
    const r = await t.call('/viewer/undo', {});
    expect(!r.ok && r.error.code).toBe('NOT_FOUND');
  });

  it('steps beyond the stack → NOT_FOUND', async () => {
    const { file } = await fixture('undo-lebih');
    const t = transport(file);
    await t.call('/execute', { code: `add(null,{type:'board',name:'B',x:0,y:0,width:10,height:10,screen:'app'})`, description: 'just one test step' });
    const r = await t.call('/viewer/undo', { steps: 5 });
    expect(!r.ok && r.error.code).toBe('NOT_FOUND');
  });
});

describe('FileTransport: cross-process write gate', () => {
  it('rev on disk changes after load → the next commit is CONFLICT, repeatedly (execute + comments)', async () => {
    const { file } = await fixture('konflik');
    const t = transport(file);
    await t.call('/boards', {});
    // Another process writes a newer rev.
    const disk = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    await writeFile(file, JSON.stringify({ ...disk, rev: 5 }), 'utf8');
    const e = await t.call('/execute', { code: `add(null,{type:'board',name:'B',x:0,y:0,width:10,height:10,screen:'app'})`, description: 'write after an outside edit' });
    expect(!e.ok && e.error.code).toBe('CONFLICT');
    // Repeated conflict (not marked "seen"): comments are rejected too.
    const c = await t.call('/comments/create', { text: 'conflict test comment', x: 1, y: 2 });
    expect(!c.ok && c.error.code).toBe('CONFLICT');
    // The external edit is not overwritten.
    expect((JSON.parse(await readFile(file, 'utf8')) as { rev: number }).rev).toBe(5);
  });

  it('external rewrite at the same rev → cache refreshed, commit continues', async () => {
    const { file } = await fixture('rewrite');
    const t = transport(file);
    await t.call('/boards', {});
    const disk = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    await writeFile(file, JSON.stringify({ ...disk, rev: 0 }), 'utf8');
    const e = await t.call<{ rev: number }>('/execute', { code: `add(null,{type:'board',name:'B',x:0,y:0,width:10,height:10,screen:'app'})`, description: 'continue after the rewrite' });
    expect(e.ok && e.data.rev).toBe(1);
  });

  it('file deleted after load → list_documents/execute NOT_FOUND (not EXEC_ERROR)', async () => {
    const { file } = await fixture('terhapus');
    const t = transport(file);
    await t.call('/boards', {});
    await rm(file);
    const docs = await t.call('/viewer/documents', {});
    expect(!docs.ok && docs.error.code).toBe('NOT_FOUND');
    const e = await t.call('/execute', { code: `add(null,{type:'board',name:'B',x:0,y:0,width:10,height:10,screen:'app'})`, description: 'write to a missing file' });
    expect(!e.ok && e.error.code).toBe('NOT_FOUND');
  });
});

describe('FileTransport: non-slug file names', () => {
  it('`My Design.lakar.json` → slug my-design; writes still go to the original file + history under the original name', async () => {
    const dir = await mkdtemp(join(root, 'ft-name-'));
    const f = join(dir, 'My Design.lakar.json');
    await writeFile(f, JSON.stringify(createDocument()), 'utf8');
    const t = transport(f);
    expect(t.slug).toBe('my-design');
    const e = await t.call<{ rev: number; target: { slug: string } }>('/execute', { code: `add(null,{type:'board',name:'B',x:0,y:0,width:10,height:10,screen:'app'})`, description: 'write to a non-slug name' });
    expect(e.ok && e.data.target.slug).toBe('my-design');
    expect(e.ok && e.data.rev).toBe(1);
    // The original file is written (not a new my-design.lakar.json) and history uses the original name.
    const disk = JSON.parse(await readFile(f, 'utf8')) as { rev: number };
    expect(disk.rev).toBe(1);
    const hist = await readFile(join(dir, 'My Design.history.jsonl'), 'utf8');
    expect(JSON.parse(hist.trim())).toMatchObject({ rev: 1 });
    const open = await t.call<{ slug: string }>('/docs/open', { slug: 'my-design' });
    expect(open.ok).toBe(true);
  });

  it('name without any slug character → clear start error', async () => {
    const dir = await mkdtemp(join(root, 'ft-noname-'));
    const f = join(dir, '!!!.lakar.json');
    await writeFile(f, '{}', 'utf8');
    expect(() => new FileTransport(f)).toThrow(/valid slug/);
  });
});
