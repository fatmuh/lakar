// Dashboard "Live" badge (design 01 "File Card" / "List Row": Live badge + subtitle "Claude Code is editing…") and
// the "Connected agents" list in Settings → Connections. Derived purely from the activity stream (activity.ts); no React.
// Color = the Live session color per document (`liveSessionColors`), same as the canvas cursor and Activity panel
// (spec-agent-identity-history).
import { harnessLabel, isLive, sessionsForSlug, VIEWER_CLIENT, whoOf, type ActivitySession, type ActivityState } from './activity.js';
import { liveSessionColors, sessionColor, type AgentColor } from './agentEffects.js';

export type LiveDoc = { label: string; color: AgentColor; running: boolean };

const NO_COLORS: ReadonlyMap<string, AgentColor> = new Map();

/**
 * Session color on document `slug`: the color assignment of that document's Live sessions (computed once per slug via `cache`);
 * without a slug → the harness preferred color.
 */
function colorOn(state: ActivityState, now: number, cache: Map<string, ReadonlyMap<string, AgentColor>>, session: ActivitySession, slug: string | undefined): AgentColor {
  if (!slug) return sessionColor(NO_COLORS, session);
  let colors = cache.get(slug);
  if (!colors) {
    colors = liveSessionColors(sessionsForSlug(state, slug, now));
    cache.set(slug, colors);
  }
  return sessionColor(colors, session);
}

/** Documents Live agents are working on: slug → newest agent (running calls take priority). */
export function liveDocs(state: ActivityState, now: number): Map<string, LiveDoc> {
  const out = new Map<string, LiveDoc & { at: number }>();
  const cache = new Map<string, ReadonlyMap<string, AgentColor>>();
  for (const session of Object.values(state.sessions)) {
    if (session.client === VIEWER_CLIENT) continue;
    const calls = state.calls.filter((c) => c.session === session.id);
    if (!isLive(calls, now)) continue;
    const last = calls[calls.length - 1];
    const slug = last?.slug ?? session.activeSlug;
    if (!slug) continue;
    const running = calls.some((c) => c.status === 'running' && (c.slug ?? session.activeSlug) === slug);
    const at = last ? Date.parse(last.startedAt) : 0;
    const prev = out.get(slug);
    if (prev && ((prev.running && !running) || (prev.running === running && prev.at >= at))) continue;
    out.set(slug, { label: harnessLabel(whoOf(session)), color: colorOn(state, now, cache, session, slug), running, at });
  }
  return new Map([...out].map(([slug, { label, color, running }]) => [slug, { label, color, running }]));
}

/** `client` = harness identity (`whoOf`, optional) for the tile brand mark (`HarnessMark`). */
export type AgentRow = { id: string; label: string; client?: string; color: AgentColor; live: boolean; executes: number; activeSlug?: string; lastAt?: string };

/** Agent sessions (not the viewer) for "Connected agents": Live first, then the last active. */
export function agentRows(state: ActivityState, now: number): AgentRow[] {
  const rows: AgentRow[] = [];
  const cache = new Map<string, ReadonlyMap<string, AgentColor>>();
  for (const s of Object.values(state.sessions)) {
    if (s.client === VIEWER_CLIENT) continue;
    const calls = state.calls.filter((c) => c.session === s.id);
    const live = isLive(calls, now);
    // Document the last Live session worked on (same as liveDocs); idle sessions use the harness preferred color.
    const slug = live ? (calls[calls.length - 1]?.slug ?? s.activeSlug) : undefined;
    const who = whoOf(s);
    rows.push({
      id: s.id,
      label: harnessLabel(who),
      ...(who !== undefined ? { client: who } : {}),
      color: colorOn(state, now, cache, s, slug),
      live,
      executes: s.executes,
      ...(s.activeSlug ? { activeSlug: s.activeSlug } : {}),
      ...(s.lastAt ? { lastAt: s.lastAt } : {}),
    });
  }
  return rows.sort((a, b) => Number(b.live) - Number(a.live) || (b.lastAt ?? '').localeCompare(a.lastAt ?? ''));
}
