// Agent undo/redo (spec-agent-undo): POST /viewer/undo|redo reverts/repeats the session's own execute/paste steps
// as a new rev ("Undo: …"), and refuses (CONFLICT) when there is another rev after that session's step: a user edit,
// another agent, or a restore. A stack per session per document, memory only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_UNDO_MAX, AgentSteps } from './agent-undo.js';
import { buildServer, loadConfig } from './index.js';
import type { Session } from './sessions.js';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const fakeRender = {
  screenshot: async () => new Uint8Array(PNG_1x1),
  measure: async (doc: any, boardId: string) => {
    const b = doc.pages.flatMap((p: any) => p.children).find((x: any) => x.id === boardId);
    return { width: b.width, height: b.height, nodes: [], texts: [] };
  },
} as never;

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-agent-undo-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function server(dataDir?: string) {
  const dir = dataDir ?? (await mkdtemp(join(root, 'data-')));
  const daemon = buildServer({ config: { ...baseConfig, port: 0, dataDir: dir }, render: fakeRender });
  const { app } = daemon;
  const post = (url: string, payload: unknown, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url, payload: payload as object, headers });
  const doc = async (slug: string) => (await app.inject({ method: 'GET', url: `/viewer/docs/${slug}` })).json().data.doc as any;
  const boards = async (slug: string) => ((await doc(slug)).pages[0].children as { id: string; name: string }[]).map((b) => b.name);
  const history = async (slug: string) => (await app.inject({ method: 'GET', url: `/viewer/docs/${slug}/history` })).json().data.entries as Record<string, any>[];
  const create = async (name: string) => expect((await post('/viewer/docs', { name, board: { preset: 'mobile' } })).statusCode).toBe(200);
  const session = async (slug: string, agent = 'claude-code') => {
    const s = (await post('/sessions', { client: 'lakar-mcp' }, { 'x-lakar-agent': agent })).json().data.sessionId as string;
    await open(s, slug);
    return s;
  };
  const open = async (s: string, slug: string) => expect((await post('/docs/open', { slug }, { 'x-lakar-session': s })).statusCode).toBe(200);
  let n = 0;
  /** Agent execute: new board "Extra N"; returns the rev. */
  const execute = async (s: string) => {
    n++;
    const r = await post('/execute', { code: `add(null,{type:'board',name:'Extra ${n}',x:${n * 500},y:0,width:390,height:844,screen:'mobile'})`, description: `add extra board number ${n}` }, { 'x-lakar-session': s });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data.rev as number;
  };
  /** User edit through the viewer ops route: rename the first board. */
  const userEdit = async (slug: string, name: string) => {
    const id = (await doc(slug)).pages[0].children[0].id as string;
    const r = await post(`/viewer/docs/${slug}/ops`, { ops: [{ op: 'update', id, patch: { name } }] });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data as { rev: number; inverse: unknown[] };
  };
  const step = (dir: 'undo' | 'redo', s: string, body: unknown = {}) => post(`/viewer/${dir}`, body, { 'x-lakar-session': s });
  return { daemon, app, dir, post, doc, boards, history, create, session, open, execute, userEdit, step };
}

describe('undo/redo agen', () => {
  it('undo reverts the last execute as a new rev; redo repeats it; history is labelled; Activity records it', async () => {
    const t = await server();
    try {
      await t.create('Doc');
      const s = await t.session('doc');
      await t.execute(s);
      const r2 = await t.execute(s);
      expect(await t.boards('doc')).toEqual(['Mobile', 'Extra 1', 'Extra 2']);

      const u = await t.step('undo', s);
      expect(u.statusCode, u.body).toBe(200);
      expect(u.json().data).toMatchObject({ slug: 'doc', rev: r2 + 1, undone: [{ description: 'add extra board number 2', rev: r2 + 1 }], available: { undo: 1, redo: 1 } });
      expect(Array.isArray(u.json().data.boards)).toBe(true);
      expect(await t.boards('doc')).toEqual(['Mobile', 'Extra 1']);
      expect((await t.history('doc'))[0]).toMatchObject({ rev: r2 + 1, description: 'Undo: add extra board number 2', client: 'lakar-mcp', agent: 'claude-code' });

      const r = await t.step('redo', s);
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data).toMatchObject({ rev: r2 + 2, redone: [{ description: 'add extra board number 2' }], available: { undo: 2, redo: 0 } });
      expect(await t.boards('doc')).toEqual(['Mobile', 'Extra 1', 'Extra 2']);
      expect((await t.history('doc'))[0]).toMatchObject({ description: 'Redo: add extra board number 2' });

      // Activity: the undo/redo call finishes with rev, title from the history label (the viewer reloads via revChange).
      const calls = t.daemon.activity
        .recent()
        .flatMap((e) => (e.type === 'call' && e.call.status !== 'running' && (e.call.tool === 'undo' || e.call.tool === 'redo') ? [e.call] : []));
      expect(calls.map((c) => [c.tool, c.rev, c.description, c.slug])).toEqual([
        ['undo', r2 + 1, 'Undo: add extra board number 2', 'doc'],
        ['redo', r2 + 2, 'Redo: add extra board number 2', 'doc'],
      ]);

      // steps: two steps = two revs; asking for more than exist → NOT_FOUND without changes.
      const many = await t.step('undo', s, { steps: 3 });
      expect(many.statusCode).toBe(404);
      expect(many.json().error.message).toContain('only 2 undo steps');
      const two = await t.step('undo', s, { steps: 2 });
      expect(two.json().data).toMatchObject({ rev: r2 + 4, undone: [{ rev: r2 + 3 }, { rev: r2 + 4 }], available: { undo: 0, redo: 2 } });
      expect(await t.boards('doc')).toEqual(['Mobile']);
      expect((await t.step('undo', s)).json().error.code).toBe('NOT_FOUND');
      expect((await t.step('undo', s, { steps: 0 })).json().error.code).toBe('SCHEMA_INVALID');
      expect((await t.step('undo', s, { steps: 1, x: 1 })).json().error.code).toBe('SCHEMA_INVALID');
    } finally {
      await t.app.close();
    }
  });

  it('user edit after an agent step → undo and redo refused (CONFLICT), document unchanged; viewer undo still works', async () => {
    const t = await server();
    try {
      await t.create('User');
      const s = await t.session('user');
      await t.execute(s);
      const edit = await t.userEdit('user', 'Renamed by user');
      const before = await t.doc('user');
      const r = await t.step('undo', s);
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toMatchObject({ code: 'CONFLICT', retryable: false });
      expect(r.json().error.message).toContain('the user (Lakar app)');
      expect(r.json().error.message).toContain(`rev ${edit.rev}, "Edited in app"`);
      expect(r.json().error.hint).toContain('fix forward with execute');
      expect(await t.doc('user')).toEqual(before);
      // CONFLICT drops the session stack for that document (review 31-1): even after the user undoes their own edit
      // the old steps do not come back → an honest NOT_FOUND, not a repeated CONFLICT.
      const own = await t.post('/viewer/docs/user/ops', { ops: edit.inverse, description: 'Undo Rename' });
      expect(own.statusCode).toBe(200);
      expect((await t.step('undo', s)).json().error.code).toBe('NOT_FOUND');

      // Redo: agent undo, then user edit → redo refused.
      const s2 = await t.session('user');
      await t.execute(s2);
      expect((await t.step('undo', s2)).statusCode).toBe(200);
      await t.userEdit('user', 'Again');
      const redo = await t.step('redo', s2);
      expect(redo.statusCode).toBe(409);
      expect(redo.json().error.message).toContain('redo rejected');
    } finally {
      await t.app.close();
    }
  });

  it('broken chain: agent → user → agent; undo only the last step, steps before the user edit are not included', async () => {
    const t = await server();
    try {
      await t.create('Chain');
      const s = await t.session('chain');
      await t.execute(s);
      await t.userEdit('chain', 'User name');
      await t.execute(s);
      expect((await t.step('undo', s)).statusCode).toBe(200);
      const again = await t.step('undo', s);
      expect(again.statusCode).toBe(404);
      expect(await t.boards('chain')).toEqual(['User name', 'Extra 1']);
    } finally {
      await t.app.close();
    }
  });

  it('two agents: another agent\'s later step → CONFLICT naming the harness; each session only its own steps', async () => {
    const t = await server();
    try {
      await t.create('Two');
      const a = await t.session('two', 'claude-code');
      const b = await t.session('two', 'codex-mcp-client');
      await t.execute(a);
      await t.execute(b);
      const r = await t.step('undo', a);
      expect(r.statusCode).toBe(409);
      expect(r.json().error.message).toContain('another agent (codex-mcp-client)');
      const ub = await t.step('undo', b);
      expect(ub.statusCode).toBe(200);
      expect(await t.boards('two')).toEqual(['Mobile', 'Extra 1']);
      // The first CONFLICT drops stack A (review 31-1): the next undo by A is NOT_FOUND, not a revived step.
      expect((await t.step('undo', a)).json().error.code).toBe('NOT_FOUND');
    } finally {
      await t.app.close();
    }
  });

  it('a new execute clears redo; across documents: undo only on the active document', async () => {
    const t = await server();
    try {
      await t.create('One');
      await t.create('Other');
      const s = await t.session('one');
      await t.execute(s);
      expect((await t.step('undo', s)).statusCode).toBe(200);
      await t.execute(s);
      const redo = await t.step('redo', s);
      expect(redo.statusCode).toBe(404);
      expect(redo.json().error.hint).toContain('a new execute/paste empties redo');

      await t.open(s, 'other');
      const none = await t.step('undo', s);
      expect(none.statusCode).toBe(404);
      expect(none.json().error.message).toContain('document other');
      await t.open(s, 'one');
      expect((await t.step('undo', s)).statusCode).toBe(200);
      expect(await t.boards('one')).toEqual(['Mobile']);
    } finally {
      await t.app.close();
    }
  });

  it('agent paste = one step; no session/active document → 401/NO_ACTIVE_DOC', async () => {
    const t = await server();
    try {
      await t.create('Paste');
      const s = await t.session('paste');
      const board = (await t.doc('paste')).pages[0].children[0].id as string;
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#f00"/></svg>';
      const p = await t.post('/viewer/paste', { content: svg, parentId: board }, { 'x-lakar-session': s });
      expect(p.statusCode, p.body).toBe(200);
      const nodeId = p.json().data.nodeId as string;
      const u = await t.step('undo', s);
      expect(u.statusCode, u.body).toBe(200);
      expect(u.json().data.undone).toEqual([{ description: 'Paste SVG', rev: 3 }]);
      expect(JSON.stringify(await t.doc('paste'))).not.toContain(nodeId);
      expect((await t.step('redo', s)).statusCode).toBe(200);
      expect(JSON.stringify(await t.doc('paste'))).toContain(nodeId);

      expect((await t.post('/viewer/undo', {})).statusCode).toBe(401);
      const fresh = (await t.post('/sessions', { client: 'lakar-mcp' })).json().data.sessionId as string;
      expect((await t.step('undo', fresh)).json().error.code).toBe('NO_ACTIVE_DOC');
    } finally {
      await t.app.close();
    }
  });

  it('daemon restart: stacks are lost with the sessions → NOT_FOUND, document stays', async () => {
    const t = await server();
    await t.create('Restart');
    const s = await t.session('restart');
    await t.execute(s);
    await t.app.close();
    const again = await server(t.dir);
    try {
      const s2 = await again.session('restart');
      const r = await again.step('undo', s2);
      expect(r.statusCode).toBe(404);
      expect(r.json().error.hint).toContain('since the daemon started');
      expect(await again.boards('restart')).toEqual(['Mobile', 'Extra 1']);
    } finally {
      await again.app.close();
    }
  });
});

describe('agent write hook: the visual_diff base follows undo/redo (spec-agent-visual-diff X1)', () => {
  it('after undo, visual_diff {} compares with the rev before the undo (not before the undone step)', async () => {
    const t = await server();
    try {
      await t.create('Vd');
      const s = await t.session('vd');
      const r1 = await t.execute(s);
      const r2 = await t.execute(s);
      const diff = async () => (await t.post('/viewer/visual-diff', {}, { 'x-lakar-session': s })).json().data;
      expect(await diff()).toMatchObject({ base: 'lastWrite', fromRev: r1, toRev: r2 });
      const u = (await t.step('undo', s)).json().data;
      expect(await diff()).toMatchObject({ base: 'lastWrite', fromRev: r2, toRev: u.rev });
      const r = (await t.step('redo', s)).json().data;
      expect(await diff()).toMatchObject({ fromRev: u.rev, toRev: r.rev });
      // Undoing several steps at once = one write: base = rev before the call.
      const before = r.rev;
      const multi = (await t.step('undo', s, { steps: 2 })).json().data;
      expect(await diff()).toMatchObject({ fromRev: before, toRev: multi.rev });
      expect((await t.post('/viewer/visual-diff', { since: 'session' }, { 'x-lakar-session': s })).json().data.fromRev).toBe(r1 - 1);
    } finally {
      await t.app.close();
    }
  });
});

describe('AgentSteps', () => {
  const session = () => ({ id: 's', createdAt: '', executes: 0, keep: {}, failed: new Map(), log: [] }) as Session;
  const op = (id: string) => [{ op: 'remove', id }] as never[];
  it('a broken chain drops old steps; an empty inverse advances head without a step; AGENT_UNDO_MAX limit', () => {
    const steps = new AgentSteps();
    const s = session();
    steps.onAgentWrite(s, 'D', 0, 1, op('a'), 'a');
    steps.onAgentWrite(s, 'D', 1, 2, [], 'noop');
    steps.onAgentWrite(s, 'D', 2, 3, op('b'), 'b');
    expect(steps.of(s, 'D')).toMatchObject({ head: 3, undo: [{ description: 'a' }, { description: 'b' }], redo: [] });
    steps.onAgentWrite(s, 'D', 5, 6, op('c'), 'c');
    expect(steps.of(s, 'D')).toMatchObject({ head: 6, undo: [{ description: 'c' }] });
    expect(steps.of(session(), 'D')).toBeUndefined();
    for (let i = 0; i < AGENT_UNDO_MAX + 5; i++) steps.onAgentWrite(s, 'E', i, i + 1, op(`n${i}`), `n${i}`);
    expect(steps.of(s, 'E')!.undo).toHaveLength(AGENT_UNDO_MAX);
    expect(steps.of(s, 'E')!.undo[0]!.description).toBe('n5');
  });

  it('onAgentWrite: every kind advances the visual_diff base; only steps enter the stack; a broken chain drops redo; drop', () => {
    const steps = new AgentSteps();
    const s = session();
    steps.onAgentWrite(s, 'D', 3, 4, op('a'), 'a');
    steps.onAgentWrite(s, 'D', 4, 5, [], 'Undo', 'undo');
    expect(s.bases!.get('D')).toEqual({ first: 3, last: 4 });
    expect(steps.of(s, 'D')).toMatchObject({ head: 4, undo: [{ description: 'a' }] });
    steps.of(s, 'D')!.redo.push({ ops: op('x'), description: 'x' } as never);
    steps.onAgentWrite(s, 'D', 9, 10, op('b'), 'b');
    expect(steps.of(s, 'D')).toMatchObject({ head: 10, undo: [{ description: 'b' }], redo: [] });
    steps.drop(s, 'D');
    expect(steps.of(s, 'D')).toBeUndefined();
  });
});
