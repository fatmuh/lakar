// Agent identity and color outside the canvas (spec-agent-identity-history): the same Live session color for the canvas,
// Activity panel, Live badge, and Connections; harness name from `agent` for History, Last agent, and file header.
import { describe, expect, it } from 'vitest';
import { activityReducer, initialActivity, sessionsForSlug, type ActivityCall, type ActivitySession, type ActivityState } from './activity.ts';
import { liveSessionColors, sessionColor } from './agentEffects.ts';
import { fileMeta } from './history.ts';
import { lastAgentView } from './listColumns.ts';
import { agentRows, liveDocs } from './live.ts';
import { agentPresence } from './presence.ts';
import type { NodeInfo } from './format.ts';

const T0 = Date.parse('2026-11-23T10:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

function state(sessions: ActivitySession[], calls: Partial<ActivityCall>[]): ActivityState {
  let s = activityReducer(initialActivity, { type: 'hello', hello: { sessions, recent: [] } });
  calls.forEach((c, i) => {
    s = activityReducer(s, {
      type: 'event',
      event: { seq: i + 1, type: 'call', call: { callId: `c${i}`, session: 's1', tool: 'execute', status: 'done', startedAt: iso(T0), durationMs: 100, ...c } },
    });
  });
  return s;
}

// Two Claude Code sessions on document `a` (the older is Lakar color, the second violet) + Codex on document `b`.
const first: ActivitySession = { id: 's1', client: 'lakar-mcp', agent: 'claude-code', activeSlug: 'a', createdAt: iso(T0 - 2000), executes: 0 };
const second: ActivitySession = { id: 's2', client: 'lakar-mcp', agent: 'claude-code', activeSlug: 'a', createdAt: iso(T0 - 1000), executes: 0 };
const codex: ActivitySession = { id: 's3', client: 'lakar-mcp', agent: 'codex-mcp-client', activeSlug: 'b', createdAt: iso(T0), executes: 0 };
const twoClaudes = () =>
  state(
    [first, second, codex],
    [
      { session: 's1', slug: 'a', tool: 'inspect', target: 'B1' },
      { session: 's2', slug: 'a', tool: 'inspect', target: 'B1' },
      { session: 's2', slug: 'a', status: 'running' },
      { session: 's3', slug: 'b' },
    ],
  );

/** Same without the still running call (can become idle). */
const finished = () =>
  state(
    [first, second, codex],
    [
      { session: 's1', slug: 'a' },
      { session: 's2', slug: 'a' },
      { session: 's3', slug: 'b' },
    ],
  );

describe('liveSessionColors / sessionColor', () => {
  it('the second Claude session is violet; idle sessions are not shared and use the Lakar color', () => {
    const s = twoClaudes();
    const colors = liveSessionColors(sessionsForSlug(s, 'a', T0 + 1000));
    expect(colors).toEqual(
      new Map([
        ['s1', 'lakar'],
        ['s2', 'violet'],
      ]),
    );
    // Codex is not a session of document `a`: Lakar color.
    expect(sessionColor(colors, codex)).toBe('lakar');
    // All idle → empty map; sessions still get the Lakar color.
    expect(liveSessionColors(sessionsForSlug(finished(), 'a', T0 + 3_600_000)).size).toBe(0);
    expect(sessionColor(new Map(), { id: 'x' })).toBe('lakar');
  });

  it('panel/badge color equals the canvas cursor', () => {
    const s = twoClaudes();
    const now = T0 + 1000;
    const index = new Map<string, NodeInfo>([['B1', { id: 'B1', name: 'Home', type: 'board', boardId: 'B1', pageIndex: 0, path: [], parentId: undefined }]]);
    const presence = agentPresence(sessionsForSlug(s, 'a', now), index, now);
    const live = liveDocs(s, now);
    const byId = new Map(presence.map((p) => [p.session, p.color]));
    expect(byId.get('s2')).toBe('violet');
    // Live badge of document `a` = the running session (s2), same color as its cursor.
    expect(live.get('a')).toEqual({ label: 'Claude Code', color: byId.get('s2'), running: true });
    expect(live.get('b')).toEqual({ label: 'Codex', color: 'lakar', running: false });
  });

  it('Connections: Live sessions use their document session color, idle sessions the Lakar color', () => {
    const rows = agentRows(twoClaudes(), T0 + 1000);
    expect(Object.fromEntries(rows.map((r) => [r.id, r.color]))).toEqual({ s1: 'lakar', s2: 'violet', s3: 'lakar' });
    const idle = agentRows(finished(), T0 + 3_600_000);
    expect(Object.fromEntries(idle.map((r) => [r.id, r.color]))).toEqual({ s1: 'lakar', s2: 'lakar', s3: 'lakar' });
  });
});

describe('harness name in History, Last agent, and file header', () => {
  it('lastAgentView: agent takes priority over client; viewer stays You; without both → unknown', () => {
    expect(lastAgentView('lakar-mcp', 'claude-code')).toEqual({ label: 'Claude Code', initial: 'C', kind: 'agent' });
    expect(lastAgentView('lakar-mcp', 'codex-mcp-client')).toEqual({ label: 'Codex', initial: 'X', kind: 'codex' });
    // Old entries without agent: old behavior.
    expect(lastAgentView('lakar-mcp')).toEqual({ label: 'MCP agent', initial: 'M', kind: 'agent' });
    expect(lastAgentView('lakar-mcp', undefined)).toEqual({ label: 'MCP agent', initial: 'M', kind: 'agent' });
    expect(lastAgentView('lakar-viewer', 'claude-code')).toEqual({ label: 'You', initial: 'Y', kind: 'user' });
    expect(lastAgentView(undefined, 'claude-code')).toEqual({ label: 'Claude Code', initial: 'C', kind: 'agent' });
    expect(lastAgentView(undefined, undefined)).toBeUndefined();
  });

  it('fileMeta: agent takes priority over client', () => {
    const label = (c: string | undefined) => (c === 'claude-code' ? 'Claude Code' : c === 'lakar-mcp' ? 'MCP agent' : (c ?? 'Agent'));
    const ago = () => 'just now';
    expect(fileMeta({ count: 2, top: { at: 'x', client: 'lakar-mcp', agent: 'claude-code' } }, 1, 0, ago, label)).toBe('Updated just now by Claude Code');
    expect(fileMeta({ count: 2, top: { at: 'x', client: 'lakar-mcp' } }, 1, 0, ago, label)).toBe('Updated just now by MCP agent');
  });
});
