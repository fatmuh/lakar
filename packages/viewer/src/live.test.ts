// Dashboard Live badge + Connected agents list: derived purely from the activity stream.
import { describe, expect, it } from 'vitest';
import { activityReducer, initialActivity, LIVE_WINDOW_MS, type ActivityCall, type ActivitySession, type ActivityState } from './activity.ts';
import { agentRows, liveDocs } from './live.ts';

const T0 = Date.parse('2026-11-22T10:00:00.000Z');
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

const claude: ActivitySession = { id: 's1', client: 'claude-code', activeSlug: 'a', createdAt: iso(T0), lastAt: iso(T0), executes: 3 };
const codex: ActivitySession = { id: 's2', client: 'codex-cli', activeSlug: 'b', createdAt: iso(T0), lastAt: iso(T0 - 600_000), executes: 1 };
const viewer: ActivitySession = { id: 's3', client: 'lakar-viewer', activeSlug: 'a', createdAt: iso(T0), executes: 9 };

describe('liveDocs', () => {
  it('running call → running; finished < Live window → Live without running; past the window → not shown', () => {
    const running = state([claude], [{ status: 'running', slug: 'a' }]);
    expect(liveDocs(running, T0 + 1000).get('a')).toEqual({ label: 'Claude Code', color: 'lakar', running: true });
    const done = state([claude], [{ slug: 'a' }]);
    expect(liveDocs(done, T0 + 1000).get('a')).toEqual({ label: 'Claude Code', color: 'lakar', running: false });
    expect(liveDocs(done, T0 + LIVE_WINDOW_MS + 1000).size).toBe(0);
  });
  it('a call without slug uses the session\'s active document; viewer sessions are ignored', () => {
    const s = state([claude, viewer], [{ slug: undefined, tool: 'read_skill' }, { session: 's3', client: 'lakar-viewer', slug: 'a', status: 'running' }]);
    expect([...liveDocs(s, T0 + 1000).keys()]).toEqual(['a']);
    expect(liveDocs(s, T0 + 1000).get('a')?.running).toBe(false);
  });
});

describe('agentRows', () => {
  it('Live first, then last active; viewer excluded; harness label and colour', () => {
    const s = state([codex, viewer, claude], [{ slug: 'a' }]);
    expect(agentRows(s, T0 + 1000)).toEqual([
      // The activity reducer moves lastAt to the end of the last call and counts finished executes (3 + 1).
      { id: 's1', label: 'Claude Code', client: 'claude-code', color: 'lakar', live: true, executes: 4, activeSlug: 'a', lastAt: iso(T0 + 100) },
      { id: 's2', label: 'Codex', client: 'codex-cli', color: 'lakar', live: false, executes: 1, activeSlug: 'b', lastAt: iso(T0 - 600_000) },
    ]);
  });
});
