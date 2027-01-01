// Reconnects per run (pure), reported separately and not subtracted from the time (golden set, Procedure 3).
import type { DaemonState } from '../lakar/run.js';
import type { TimedLine } from '../stream-metrics.js';
import type { SystemdInfo } from '../sys.js';
import { toolEvents } from '../tool-events.js';

export type ReconnectEvent = { kind: string; detail: string };
export type ToolErrorHit = { tool: string; ms: number | undefined; snippet: string };
/** `count` = reconnect events: one service restart (pid/startedAt/NRestarts/ActiveEnterTimestamp changing together) = 1, the Chromium page created again = 1, each affected tool_result = 1. `events` = the signals in detail. */
export type Reconnect = { count: number; affectedMs: number; events: ReconnectEvent[]; toolErrors: ToolErrorHit[] };

// `lakard tidak menjawab` matches the message from packages/mcp in the transcript (and in recorded ones).
const LAKAR_ERROR = /RENDER_FAILED|VERSION_MISMATCH|lakard tidak menjawab/;
/** Broken MCP/client transport patterns (both tools). Ordinary snippet errors (e.g. a node that was not found) are not reconnects. */
export const TRANSPORT_ERROR = /not connected|disconnect|connection closed|ECONNREFUSED|ECONNRESET|EPIPE|socket hang up|MCP error -32000/i;

function resultText(c: any): string {
  if (typeof c?.content === 'string') return c.content;
  if (Array.isArray(c?.content)) return c.content.filter((x: any) => x?.type === 'text').map((x: any) => String(x.text)).join('\n');
  return '';
}

/** tool_results that match `match`, with the ms from tool_use → tool_result. */
export function toolResultHits(lines: readonly TimedLine[], match: (c: any, text: string) => boolean): ToolErrorHit[] {
  const out: ToolErrorHit[] = [];
  for (const ev of toolEvents(lines)) {
    if (ev.kind !== 'result') continue;
    const text = resultText(ev.block);
    if (!match(ev.block, text)) continue;
    const u = ev.use;
    out.push({ tool: u?.name ?? '?', ms: u ? Math.round(ev.t - u.t) : undefined, snippet: text.replace(/\s+/g, ' ').slice(0, 200) });
  }
  return out;
}

const sum = (hits: ToolErrorHit[]) => hits.reduce((s, h) => s + (h.ms ?? 0), 0);

function systemdEvents(unit: string, before: SystemdInfo | undefined, after: SystemdInfo | undefined): ReconnectEvent[] {
  if (!before || !after) return [];
  const out: ReconnectEvent[] = [];
  if (before.NRestarts !== after.NRestarts) out.push({ kind: `${unit} NRestarts`, detail: `${before.NRestarts} → ${after.NRestarts}` });
  if (before.ActiveEnterTimestamp !== after.ActiveEnterTimestamp) out.push({ kind: `${unit} ActiveEnterTimestamp`, detail: `${before.ActiveEnterTimestamp} → ${after.ActiveEnterTimestamp}` });
  return out;
}

/** Lakar: lakard restarted (pid/startedAt/NRestarts), the Chromium page was created again (`recreated` went up), a tool_result with an error code. */
export function lakarReconnect(before: DaemonState | undefined, after: DaemonState | undefined, lines: readonly TimedLine[]): Reconnect {
  const events: ReconnectEvent[] = [];
  if (before && after) {
    if (before.pid !== after.pid) events.push({ kind: 'lakard pid', detail: `${before.pid} → ${after.pid ?? '(no answer)'}` });
    if (before.startedAt !== after.startedAt) events.push({ kind: 'lakard startedAt', detail: `${before.startedAt} → ${after.startedAt ?? '(no answer)'}` });
    events.push(...systemdEvents('lakard', before.systemd, after.systemd).filter((e) => e.kind.endsWith('NRestarts')));
    if (before.recreated !== undefined && after.recreated !== undefined && after.recreated > before.recreated) {
      events.push({ kind: 'Chromium page created again', detail: `recreated ${before.recreated} → ${after.recreated}` });
    }
  }
  const toolErrors = toolResultHits(lines, (c, text) => c?.is_error === true && (LAKAR_ERROR.test(text) || TRANSPORT_ERROR.test(text)));
  const restart = events.some((e) => e.kind.startsWith('lakard ')) ? 1 : 0;
  const recreated = events.some((e) => e.kind === 'Chromium page created again') ? 1 : 0;
  return { count: restart + recreated + toolErrors.length, affectedMs: sum(toolErrors), events, toolErrors };
}

/** pen.dev: pen-desktop NRestarts/ActiveEnterTimestamp changed, a tool_result with `is_error` that matches a broken transport pattern. */
export function pendevReconnect(before: SystemdInfo | undefined, after: SystemdInfo | undefined, lines: readonly TimedLine[]): Reconnect {
  const events = systemdEvents('pen-desktop', before, after);
  const toolErrors = toolResultHits(lines, (c, text) => c?.is_error === true && TRANSPORT_ERROR.test(text));
  return { count: (events.length ? 1 : 0) + toolErrors.length, affectedMs: sum(toolErrors), events, toolErrors };
}
