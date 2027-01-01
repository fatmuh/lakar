// Canvas effects while the agent works (spec-canvas-agent-effects): pure logic without DOM.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { activityReducer, harnessLabel, initialActivity, sessionsForSlug, whoOf, type ActivityCall, type ActivityEvent, type ActivityState } from './activity.ts';
import {
  AGENT_COLORS,
  FadeQueue,
  REVEAL_MAX_UNITS,
  REVEAL_MS,
  REVEAL_STEP_MS,
  REVEAL_TOTAL_MAX_MS,
  agentVar,
  assignAgentColors,
  buildDelay,
  buildSweepMs,
  followCamera,
  generatingBoards,
  generatingText,
  outerChanges,
  preferredColor,
  regionVisible,
  revealSchedule,
  revealUnits,
  scanMs,
  topmost,
  unionBox,
  withExiting,
} from './agentEffects.ts';
import type { NodeInfo } from './format.ts';
import { agentPresence, fadePlans, followRect, pendingAgents } from './presence.ts';

const T0 = Date.parse('2026-11-23T10:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

describe('agent identity and color', () => {
  it('whoOf: agent comes before client; harnessLabel knows the common harnesses', () => {
    expect(whoOf({ client: 'lakar-mcp', agent: 'claude-code' })).toBe('claude-code');
    expect(whoOf({ client: 'lakar-mcp' })).toBe('lakar-mcp');
    expect(harnessLabel(whoOf({ client: 'lakar-mcp', agent: 'claude-code' }))).toBe('Claude Code');
    expect(harnessLabel('codex-mcp-client')).toBe('Codex');
    expect(harnessLabel('gemini-cli-mcp-client')).toBe('Gemini CLI');
    expect(harnessLabel('zed')).toBe('zed');
  });

  it('preferredColor: Claude/MCP/unnamed → lakar, Codex → codex, others stable from a hash', () => {
    expect(preferredColor('claude-code')).toBe('lakar');
    expect(preferredColor('lakar-mcp')).toBe('lakar');
    expect(preferredColor(undefined)).toBe('lakar');
    expect(preferredColor('codex-mcp-client')).toBe('codex');
    const z = preferredColor('zed');
    expect(['violet', 'emerald', 'pink']).toContain(z);
    expect(preferredColor('zed')).toBe(z);
  });

  it('assignAgentColors: the oldest agent is always lakar, next ones take free colors in palette order; palette exhausted → lakar', () => {
    const at = (s: number) => iso(T0 + s * 1000);
    const m = assignAgentColors([
      { id: 'b', createdAt: at(2) },
      { id: 'a', createdAt: at(1) },
      { id: 'c', createdAt: at(3) },
    ]);
    expect(Object.fromEntries(m)).toEqual({ a: 'lakar', b: 'violet', c: 'emerald' });
    const many = assignAgentColors(Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, createdAt: at(i) })));
    expect([...many.values()]).toEqual([...AGENT_COLORS, 'lakar']);
    // Deterministic: input order has no effect.
    expect(assignAgentColors([{ id: 'y', createdAt: at(1) }, { id: 'x', createdAt: at(1) }]).get('x')).toBe('lakar');
  });

  it('agentVar: CSS token per color', () => {
    expect(AGENT_COLORS.map(agentVar)).toEqual(['var(--agent-lakar)', 'var(--agent-violet)', 'var(--agent-emerald)', 'var(--agent-pink)', 'var(--codex)']);
  });
});

describe('no orange (spec-no-orange)', () => {
  it('the agent token follows accent', () => {
    const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');
    expect(css).toMatch(/--agent: var\(--accent\);/);
    expect(css.toLowerCase()).not.toContain('f97316');
  });

  it('every agent color has a comment pin class (no class → user green)', () => {
    const css = readFileSync(new URL('./app.css', import.meta.url), 'utf8');
    for (const c of AGENT_COLORS) expect(css).toContain(`.comment-pin.${c},`);
  });
});

describe('scan and build (spec-agent-scan-build)', () => {
  it('build line + one unit do not exceed the total reveal limit; a tall region takes longer', () => {
    expect(buildSweepMs(100)).toBeLessThan(buildSweepMs(500));
    expect(buildSweepMs(10_000) + REVEAL_MS).toBe(REVEAL_TOTAL_MAX_MS);
    expect(scanMs(100)).toBeLessThan(scanMs(900));
    expect(scanMs(10_000)).toBe(4200);
  });

  it('unit delay = when the line passes its center, clamped to the sweep duration', () => {
    const region = [0, 100, 400, 200] as const;
    expect(buildDelay([0, 100, 400, 0], region, 500)).toBe(0);
    expect(buildDelay([0, 150, 100, 100], region, 500)).toBe(250);
    expect(buildDelay([0, 900, 100, 100], region, 500)).toBe(500);
    expect(buildDelay([0, 0, 0, 0], [0, 0, 0, 0], 500)).toBe(0);
  });

  it('unionBox: union of boxes; empty → undefined', () => {
    expect(unionBox([[10, 20, 30, 10], [0, 25, 5, 40]])).toEqual([0, 20, 40, 45]);
    expect(unionBox([])).toBeUndefined();
  });

  it('outerChanges: nodes inside new nodes are skipped, except those tagged Added; other boards and old parents do not count', () => {
    const c = (id: string, rect: [number, number, number, number], created = true, boardId = 'B1') => ({ id, boardId, rect, created });
    const all = [c('sec', [0, 0, 100, 100]), c('t', [10, 10, 20, 20]), c('other', [10, 10, 20, 20], true, 'B2'), c('old', [200, 0, 50, 50], false), c('in', [210, 10, 10, 10], false)];
    expect(outerChanges(all).map((x) => x.id)).toEqual(['sec', 'other', 'old', 'in']);
    expect(outerChanges(all, 't').map((x) => x.id)).toEqual(['sec', 't', 'other', 'old', 'in']);
    // Two nodes with the same box do not remove each other.
    expect(outerChanges([c('a', [0, 0, 10, 10]), c('b', [0, 0, 10, 10])]).map((x) => x.id)).toEqual(['a']);
  });
});

describe('new node fade-in', () => {
  const parent: Record<string, string | undefined> = { B: undefined, card: 'B', title: 'card', icon: 'title', other: 'B', deep: 'other' };
  const parentOf = (id: string) => parent[id];

  it('topmost: a child of a node also new follows its parent; order kept; max', () => {
    expect(topmost(['card', 'title', 'icon', 'deep'], parentOf)).toEqual(['card', 'deep']);
    expect(topmost(['icon', 'card'], parentOf)).toEqual(['card']);
    expect(topmost(['B', 'card', 'other'], parentOf)).toEqual(['B']);
    expect(topmost(['card', 'deep', 'other'], parentOf, 1)).toEqual(['card']);
    expect(topmost(['card', 'card'], parentOf)).toEqual(['card']);
  });

  it('topmost: no default limit (reveal picks its own units)', () => {
    const ids = Array.from({ length: 40 }, (_, i) => `n${i}`);
    expect(topmost(ids, () => undefined)).toHaveLength(40);
  });

  it('FadeQueue: only executes after the canvas opened; played when the board loads from that rev, once per board', () => {
    const q = new FadeQueue(T0);
    // Finished 3 s before the canvas opened (document opened / reconnect) → not played.
    expect(q.offer({ key: 'old', rev: 1, endMs: T0 - 3000, ids: ['a'] }, T0)).toBe(false);
    expect(q.offer({ key: 'x1', rev: 3, endMs: T0 + 500, ids: ['card', 'title'] }, T0 + 600)).toBe(true);
    // The same key arrives again (event reprocessed) → ignored.
    expect(q.offer({ key: 'x1', rev: 3, endMs: T0 + 500, ids: ['card'] }, T0 + 700)).toBe(false);
    // Board still from the old rev → not yet.
    expect(q.take('B', 2, T0 + 800)).toEqual([]);
    expect(q.take('B', 3, T0 + 900)).toEqual([['card', 'title']]);
    // Remounting the same board (e.g. the next edit) → not played again.
    expect(q.take('B', 4, T0 + 1000)).toEqual([]);
    // Another board mounted from that rev may receive it (the DOM filters existing ids).
    expect(q.take('B2', 4, T0 + 1000)).toEqual([['card', 'title']]);
    // Two executes before the board remounts → two groups (Canvas merges them into one reveal).
    expect(q.offer({ key: 'x4', rev: 7, endMs: T0 + 1100, ids: ['p'] }, T0 + 1100)).toBe(true);
    expect(q.offer({ key: 'x5', rev: 8, endMs: T0 + 1200, ids: ['q'] }, T0 + 1200)).toBe(true);
    expect(q.take('B', 8, T0 + 1300)).toEqual([['p'], ['q']]);
    // Snapshot after reconnect: recorded without playing.
    q.prime([{ key: 'x6', rev: 9, endMs: T0 + 1400, ids: ['r'] }]);
    expect(q.offer({ key: 'x6', rev: 9, endMs: T0 + 1400, ids: ['r'] }, T0 + 1500)).toBe(false);
    // Empty → not recorded; expired → dropped.
    expect(q.offer({ key: 'x2', rev: 5, endMs: T0 + 2000, ids: [] }, T0 + 2000)).toBe(false);
    expect(q.offer({ key: 'x3', rev: 6, endMs: T0 + 3000, ids: ['n'] }, T0 + 3000)).toBe(true);
    expect(q.take('C', 6, T0 + 3000 + 20_000)).toEqual([]);
    expect(q.size).toBe(0);
  });

  it('fadePlans: latest finished execute per session that creates nodes and has a rev; failed/running/no created → none', () => {
    let seq = 0;
    const ev = (call: Partial<ActivityCall> & Pick<ActivityCall, 'callId' | 'status'>, session = 'sess0001'): ActivityEvent => ({
      seq: ++seq,
      type: 'call',
      call: { session, client: 'lakar-mcp', agent: 'claude-code', tool: 'execute', slug: 'a', startedAt: iso(T0), ...call },
    });
    const state = [
      ev({ callId: 'x1', status: 'done', durationMs: 400, rev: 2, created: ['card'] }),
      ev({ callId: 'y1', status: 'error', durationMs: 100 }, 'sess0002'),
      ev({ callId: 'z1', status: 'done', durationMs: 100, rev: 3 }, 'sess0003'),
    ].reduce<ActivityState>((s, event) => activityReducer(s, { type: 'event', event }), initialActivity);
    const views = sessionsForSlug(state, 'a', T0 + 1000);
    expect(fadePlans(views)).toEqual([{ key: 'x1', rev: 2, endMs: T0 + 400, ids: ['card'] }]);
    // The session inherits the agent from the call (the session event may be missed).
    expect(state.sessions.sess0001?.agent).toBe('claude-code');
  });
});

describe('presence per agent', () => {
  const node = (id: string, boardId: string): [string, NodeInfo] => [id, { id, name: `N ${id}`, type: id === boardId ? 'board' : 'frame', boardId, pageIndex: 0, path: [], parentId: id === boardId ? undefined : boardId }];
  const index = new Map<string, NodeInfo>([node('B1', 'B1'), node('B2', 'B2'), node('c1', 'B1'), node('c2', 'B2')]);

  it('two Claude Code sessions + Codex: different colors, harness name from agent, Generating board from the working session', () => {
    let seq = 0;
    const ev = (session: string, agent: string, call: Partial<ActivityCall> & Pick<ActivityCall, 'callId' | 'status'>): ActivityEvent => ({
      seq: ++seq,
      type: 'call',
      call: { session, client: 'lakar-mcp', agent, tool: 'inspect', slug: 'a', startedAt: iso(T0 + seq), ...call },
    });
    const state = [
      ev('s1', 'claude-code', { callId: 'a1', status: 'done', target: 'c1', durationMs: 5 }),
      ev('s2', 'claude-code', { callId: 'b1', status: 'done', target: 'c2', durationMs: 5 }),
      ev('s3', 'codex-mcp-client', { callId: 'c1', status: 'done', target: 'B2', durationMs: 5 }),
      ev('s1', 'claude-code', { callId: 'a2', status: 'running', tool: 'execute', description: 'Add cards' }),
    ].reduce<ActivityState>((s, event) => activityReducer(s, { type: 'event', event }), initialActivity);
    const ps = agentPresence(sessionsForSlug(state, 'a', T0 + 1000), index, T0 + 1000);
    const by = new Map(ps.map((p) => [p.session, p]));
    expect(by.get('s1')).toMatchObject({ label: 'Claude Code', color: 'lakar', working: true, boardId: 'B1' });
    expect(by.get('s2')).toMatchObject({ label: 'Claude Code', color: 'violet', working: false });
    expect(by.get('s3')).toMatchObject({ label: 'Codex', color: 'emerald' });
    const gen = generatingBoards(ps);
    expect([...gen.keys()]).toEqual(['B1']);
    expect(gen.get('B1')?.session).toBe('s1');
    expect(generatingText('Home')).toBe('✦ Generating · Home');
  });
});

describe('withExiting (leaving cursors)', () => {
  const key = (s: string) => s;
  it('a gone item stays shown for exitMs with goneAt; coming back → active again', () => {
    let shown = withExiting<string>([], ['a', 'b'], key, 0, 180);
    expect(shown).toEqual([{ key: 'a', value: 'a' }, { key: 'b', value: 'b' }]);
    shown = withExiting(shown, ['a'], key, 100, 180);
    expect(shown).toEqual([{ key: 'a', value: 'a' }, { key: 'b', value: 'b', goneAt: 100 }]);
    // goneAt is not reset on the next render.
    shown = withExiting(shown, ['a'], key, 200, 180);
    expect(shown[1]).toEqual({ key: 'b', value: 'b', goneAt: 100 });
    shown = withExiting(shown, ['a'], key, 280, 180);
    expect(shown).toEqual([{ key: 'a', value: 'a' }]);
    shown = withExiting(withExiting(shown, [], key, 300, 180), ['a'], key, 350, 180);
    expect(shown).toEqual([{ key: 'a', value: 'a' }]);
  });
});

describe('colors are shared among Live sessions only', () => {
  it('an old idle Claude session does not take the Lakar color from a new Claude session', () => {
    let seq = 0;
    const ev = (session: string, at: number, call: Partial<ActivityCall> & Pick<ActivityCall, 'callId' | 'status'>): ActivityEvent => ({
      seq: ++seq,
      type: 'call',
      call: { session, client: 'lakar-mcp', agent: 'claude-code', tool: 'inspect', slug: 'a', target: 'B1', startedAt: iso(at), durationMs: 5, ...call },
    });
    const state = [ev('old1', T0 - 600_000, { callId: 'o1', status: 'done' }), ev('new1', T0, { callId: 'n1', status: 'done' })].reduce<ActivityState>(
      (s, event) => activityReducer(s, { type: 'event', event }),
      initialActivity,
    );
    const index = new Map<string, NodeInfo>([['B1', { id: 'B1', name: 'Home', type: 'board', boardId: 'B1', pageIndex: 0, path: [], parentId: undefined }]]);
    const ps = agentPresence(sessionsForSlug(state, 'a', T0 + 1000), index, T0 + 1000);
    expect(ps.map((p) => [p.session, p.color])).toEqual([['new1', 'lakar']]);
  });
});

// ---- spec-progressive-live-build ----

/** Test tree: id + children. */
type Tree = { id: string; children: Tree[] };
const t = (id: string, ...children: Tree[]): Tree => ({ id, children });
const leaf = (id: string) => t(id);
const count = (n: Tree): number => n.children.reduce((a, c) => a + 1 + count(c), 0);
const pick = (roots: Tree[], opts?: Parameters<typeof revealUnits>[3]) => {
  const r = revealUnits(roots, (n) => n.children, count, opts);
  return { units: r.units.map((u) => u.id), shells: r.shells.map((s) => [s.node.id, s.first] as const) };
};

/** Small landing board: Page → navbar (logo, 3 links, 2 buttons) + hero (text + CTA, 3 row mockup). */
function landing(): Tree {
  const btn = (id: string) => t(id, leaf(`${id}/label`));
  const row = (id: string) => t(id, leaf(`${id}/icon`), leaf(`${id}/text`), leaf(`${id}/status`));
  const nav = t('nav', t('logo', leaf('mark'), leaf('word')), t('links', leaf('l1'), leaf('l2'), leaf('l3')), t('act', btn('b1'), btn('b2')));
  const copy = t('copy', leaf('over'), leaf('h1'), leaf('sub'), t('cta', btn('c1'), btn('c2')), leaf('penguat'));
  const mock = t('mock', t('head', leaf('title'), leaf('meta')), t('rows', row('r1'), row('r2'), row('r3')));
  return t('board', t('page', nav, t('hero', copy, mock)));
}

describe('progressive reveal: unit selection', () => {
  it('a new board is split into blocks in document order (top → bottom); split containers become shells', () => {
    const { units, shells } = pick([landing()]);
    expect(units.length).toBeGreaterThan(5);
    expect(units.length).toBeLessThanOrEqual(REVEAL_MAX_UNITS);
    // Document order is kept: navbar first, then the hero text, then the mockup.
    expect(units.indexOf('h1')).toBeLessThan(units.indexOf('sub'));
    expect(units.findIndex((u) => ['logo', 'links', 'act', 'nav'].includes(u))).toBe(0);
    expect(units.at(-1)).toMatch(/^(rows|r3|mock)$/);
    // Board, Page, and hero never become one big block.
    for (const big of ['board', 'page', 'hero']) expect(units).not.toContain(big);
    // Shells start with the first unit inside them.
    const first = new Map(shells);
    expect(first.get('board')).toBe(0);
    expect(first.get('page')).toBe(0);
    expect(first.get('hero')).toBe(units.findIndex((u) => !['logo', 'links', 'act', 'nav', 'mark', 'word', 'l1', 'l2', 'l3', 'b1', 'b2'].includes(u)));
  });

  it('small budget: stops splitting before exceeding max; atoms (buttons, badges) are not split', () => {
    expect(pick([landing()], { max: 3 }).units).toEqual(['nav', 'copy', 'mock']);
    // A button with one label = atom (descendants ≤ 3) even with budget left.
    expect(pick([t('cta', t('b1', leaf('l')), t('b2', leaf('l2')))]).units).toEqual(['b1', 'b2']);
    expect(pick([t('b1', leaf('l'))]).units).toEqual(['b1']);
  });

  it('the max depth from the root is respected; a simple root stays one unit', () => {
    const deep = t('a', t('b', t('c', t('d', t('e', leaf('f'), leaf('g'), leaf('h'), leaf('i'))))));
    expect(pick([deep], { maxDepth: 2 }).units).toEqual(['c']);
    expect(pick([leaf('x'), leaf('y')]).units).toEqual(['x', 'y']);
  });

  it('a new section on an existing board: the section content becomes blocks, not one section block', () => {
    const card = (id: string, n: number) => t(id, ...Array.from({ length: n }, (_, i) => leaf(`${id}.${i}`)));
    const sec = t('fitur', card('head', 3), t('grid', card('big', 6), t('side', card('k1', 4), card('k2', 4))));
    const { units } = pick([sec]);
    expect(units).not.toContain('fitur');
    expect(units.slice(0, 1)).toEqual(['head']);
    for (const w of ['grid', 'side']) expect(units).not.toContain(w);
    expect(units.indexOf('big.0')).toBeLessThan(units.indexOf('k1.0'));
    expect(units.indexOf('k1.0')).toBeLessThan(units.indexOf('k2.3'));
  });

  it('roots exceed the budget: only the first max roots', () => {
    const roots = Array.from({ length: 40 }, (_, i) => leaf(`n${i}`));
    expect(pick(roots).units).toHaveLength(REVEAL_MAX_UNITS);
  });
});

describe('progressive reveal: schedule', () => {
  it('60ms delay for few units; compressed so the total ≤ limit; one unit has no delay', () => {
    expect(revealSchedule(0).total).toBe(0);
    expect(revealSchedule(1)).toEqual({ step: 0, duration: REVEAL_MS, total: REVEAL_MS });
    expect(revealSchedule(6)).toMatchObject({ step: REVEAL_STEP_MS, total: REVEAL_MS + 5 * REVEAL_STEP_MS });
    for (const n of [16, 32, 200]) {
      const s = revealSchedule(n);
      expect(s.step).toBeLessThanOrEqual(REVEAL_STEP_MS);
      expect(s.total).toBeLessThanOrEqual(REVEAL_TOTAL_MAX_MS + 1e-9);
    }
    expect(revealSchedule(32).total).toBeCloseTo(REVEAL_TOTAL_MAX_MS);
    expect(REVEAL_TOTAL_MAX_MS).toBeGreaterThanOrEqual(1200);
    expect(REVEAL_TOTAL_MAX_MS).toBeLessThanOrEqual(1800);
  });
});

describe('Follow agent to a new section', () => {
  const zoom = { min: 0.05, max: 8 };
  type R = [number, number, number, number];
  it('followRect: union of new node bounds without boards; no new node or several boards → undefined', () => {
    const bounds: Record<string, R> = { B: [0, 0, 1440, 2800], sec: [0, 948, 1440, 780], card: [80, 1100, 600, 300], old: [0, 0, 1440, 72] };
    const c = { boards: ['B'], created: ['sec', 'card', 'B'], bounds };
    expect(followRect(c)).toEqual([0, 948, 1440, 780]);
    expect(followRect({ ...c, created: [] })).toBeUndefined();
    expect(followRect({ ...c, boards: ['B', 'B2'] })).toBeUndefined();
    // New nodes without bounds (cut by the 60 limit) are ignored.
    expect(followRect({ ...c, created: ['card', 'x'] })).toEqual([80, 1100, 600, 300]);
  });

  it('followCamera: a short section is centered at the same zoom; a tall one → its top edge above the viewport; too wide → zoom out', () => {
    const cam = { x: 0, y: 0, z: 0.5 };
    const sec = { x: 0, y: 948, width: 1440, height: 780 };
    const to = followCamera(sec, cam, 1200, 800, zoom);
    expect(to.z).toBe(0.5);
    expect(regionVisible(sec, to, 1200, 800)).toBe(true);
    expect(to.x + (sec.x + sec.width / 2) * to.z).toBeCloseTo(600);
    const tall = { x: 0, y: 948, width: 1440, height: 3000 };
    const t2 = followCamera(tall, cam, 1200, 800, zoom);
    expect(t2.z).toBe(0.5);
    expect(t2.y + tall.y * t2.z).toBe(56 + 24);
    const t3 = followCamera(sec, { x: 0, y: 0, z: 1 }, 1200, 800, zoom);
    expect(t3.z).toBeCloseTo((1200 - 112) / 1440);
    expect(regionVisible(sec, { x: 0, y: -1000, z: 0.5 }, 1200, 800)).toBe(false);
  });
});

describe('Generating label between executes and on the first execute', () => {
  const index = new Map<string, NodeInfo>([
    ['W1', { id: 'W1', name: '[WIP] Coffee / Home · landing', type: 'board', boardId: 'W1', pageIndex: 0, path: [], parentId: undefined }],
    ['s1', { id: 's1', name: 'Section / Hero', type: 'frame', boardId: 'W1', pageIndex: 0, path: [], parentId: 'W1' }],
  ]);
  let seq = 0;
  const ev = (call: Partial<ActivityCall> & Pick<ActivityCall, 'callId' | 'status'>, session = 'sx'): ActivityEvent => ({
    seq: ++seq,
    type: 'call',
    call: { session, client: 'lakar-mcp', agent: 'claude-code', tool: 'execute', slug: 'a', startedAt: iso(T0), ...call },
  });
  const sessionEv = (id: string, activeSlug: string): ActivityEvent => ({
    seq: ++seq,
    type: 'session',
    session: { id, client: 'lakar-mcp', agent: 'claude-code', createdAt: iso(T0 - 1000), activeSlug, executes: 0 },
  });
  const reduce = (events: ActivityEvent[]) => events.reduce<ActivityState>((s, event) => activityReducer(s, { type: 'event', event }), initialActivity);
  const built = (session = 'sx') => ev({ callId: `e1${session}`, status: 'done', durationMs: 900, rev: 3, created: ['W1', 's1'], boards: ['W1'], bounds: { W1: [0, 0, 1440, 960], s1: [0, 72, 1440, 876] } }, session);

  it('[WIP] board from the last execute: building between calls → Generating stays; done (without [WIP]) or document switch → no', () => {
    const st = reduce([sessionEv('sx', 'a'), built()]);
    const ps = agentPresence(sessionsForSlug(st, 'a', T0 + 20_000), index, T0 + 20_000);
    expect(ps[0]).toMatchObject({ working: false, building: true, boardId: 'W1' });
    expect([...generatingBoards(ps).keys()]).toEqual(['W1']);
    // Board done (without [WIP]) → not building.
    const done = new Map(index);
    done.set('W1', { ...index.get('W1')!, name: 'Coffee / Home · landing' });
    expect(agentPresence(sessionsForSlug(st, 'a', T0 + 20_000), done, T0 + 20_000)[0]?.building).toBeUndefined();
    // Session moved to another document → not building.
    const moved = reduce([sessionEv('sx', 'a'), built(), sessionEv('sx', 'b')]);
    expect(agentPresence(sessionsForSlug(moved, 'a', T0 + 20_000), index, T0 + 20_000)[0]?.building).toBeUndefined();
    // Session idle (> 60 s) → no presence.
    expect(agentPresence(sessionsForSlug(st, 'a', T0 + 120_000), index, T0 + 120_000)).toEqual([]);
  });

  it('working wins over building when two sessions point at the same board', () => {
    const st = reduce([sessionEv('sx', 'a'), sessionEv('sz', 'a'), built('sx'), built('sz'), ev({ callId: 'r', status: 'running' }, 'sz')]);
    const ps = agentPresence(sessionsForSlug(st, 'a', T0 + 2000), index, T0 + 2000);
    expect(generatingBoards(ps).get('W1')?.session).toBe('sz');
  });

  it('pendingAgents: first execute running without a location → document level label without guessing the board; once located → no', () => {
    const first = reduce([sessionEv('sy', 'a'), ev({ callId: 'p1', status: 'running', description: 'Build navbar and hero' }, 'sy')]);
    const views = sessionsForSlug(first, 'a', T0 + 500);
    expect(pendingAgents(views, index)).toEqual([{ session: 'sy', label: 'Claude Code', color: 'lakar', action: 'Build navbar and hero' }]);
    expect(agentPresence(views, index, T0 + 500)).toEqual([]);
    const later = reduce([
      sessionEv('sy', 'a'),
      ev({ callId: 'p1', status: 'done', durationMs: 900, rev: 3, created: ['s1'], boards: ['W1'], bounds: { s1: [0, 72, 1440, 876] } }, 'sy'),
      ev({ callId: 'p2', status: 'running', description: 'Add features' }, 'sy'),
    ]);
    expect(pendingAgents(sessionsForSlug(later, 'a', T0 + 1500), index)).toEqual([]);
    expect(agentPresence(sessionsForSlug(later, 'a', T0 + 1500), index, T0 + 1500)[0]).toMatchObject({ working: true, boardId: 'W1' });
    // Not an execute (e.g. first screenshot) → no label.
    const shot = reduce([sessionEv('sq', 'a'), ev({ callId: 'q1', status: 'running', tool: 'screenshot' }, 'sq')]);
    expect(pendingAgents(sessionsForSlug(shot, 'a', T0 + 500), index)).toEqual([]);
  });
});
