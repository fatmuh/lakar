// Activity tab (design section 03, frame "Viewer — Desktop — Activity"): sessions per harness (Live/Idle) with
// a Tool Call Row list (running, done, warning, error), and a "Follow agent" bar at the bottom.
// Design parity: failed execute → "failed · rolled back" meta + mono error message block under the row (frame
// "Viewer — Desktop — Error"); lakard offline → "Disconnected" badge and still running calls marked
// "interrupted · no response" (frame "… — Offline").
import { useMemo, useRef, useState } from 'react';
import { callMeta, callTitle, harnessLabel, shortAgo, whoOf, type ActivityCall, type SessionView } from './activity';
import { liveSessionColors, sessionColor, type AgentColor } from './agentEffects';
import { relativeTime } from './format';
import { useNow } from './hooks';
import { HarnessMark, Icon, type IconName } from './icons';
import { commitRow, selectionRead } from './liveChanges';

const STATUS_ICON: Record<ActivityCall['status'], IconName> = { running: 'loaderCircle', done: 'circleCheck', warning: 'alert', error: 'circleX' };
/** Rows shown per session. */
const CALLS_SHOWN = 50;

export function ToolCallRow({
  call,
  now,
  nameOf,
  offline = false,
  fresh = false,
}: {
  call: ActivityCall;
  now: number;
  nameOf: (id: string) => string | undefined;
  offline?: boolean;
  /** New rows since the panel opened: enter with `terminal-chunk-in` (spec-canvas-agent-effects). */
  fresh?: boolean;
}) {
  const at = call.status === 'running' ? Date.parse(call.startedAt) : Date.parse(call.startedAt) + (call.durationMs ?? 0);
  // Offline: a running call will get no answer from the stream → shown as interrupted.
  const interrupted = offline && call.status === 'running';
  const rolledBack = call.status === 'error' && call.tool === 'execute';
  // Error design: a rolled back execute uses the yellow triangle icon, red meta.
  const status = interrupted || rolledBack ? 'warning' : call.status;
  const meta = interrupted ? 'interrupted · no response' : rolledBack ? 'failed · rolled back' : callMeta(call, now);
  return (
    <>
      <div className={`tool-call ${status}${call.summary?.error || interrupted || rolledBack ? ' has-error' : ''}${fresh ? ' chunk-in' : ''}`} title={call.error ? `${call.error.code}: ${call.error.message}` : undefined}>
        <span className="tool-call-status">
          <Icon name={STATUS_ICON[status]} size={14} className={status === 'running' ? 'spin' : undefined} />
        </span>
      <span className="tool-call-body">
        <span className="tool-call-title">{callTitle(call, nameOf)}</span>
        <span className="tool-call-meta">
          <span className="tool-call-tool">{call.tool}</span>
          {meta && <span className="tool-call-detail">{meta}</span>}
        </span>
      </span>
      <span className="tool-call-time">{shortAgo(at, now)}</span>
      </div>
      {call.status === 'error' && call.error && (
        <div className="tool-call-error">
          {/* First line only: the rest of the daemon message holds the snippet quote. */}
          {call.tool} error: {call.error.message.split('\n')[0]}
          {rolledBack ? ' No changes were applied.' : ''}
        </div>
      )}
    </>
  );
}

/**
 * Agent Commit Row (design b53rG, section 06): the session's latest call that is a successful execute with a rev. Locate selects
 * that call's main node (or board) on the canvas. 180ms slide-in from the top of the list.
 */
function AgentCommitRow({ call, color, meta, locate, now, nameOf, onLocate }: { call: ActivityCall; color: AgentColor; meta: string; locate: string | undefined; now: number; nameOf: (id: string) => string | undefined; onLocate?: ((id: string) => void) | undefined }) {
  const at = Date.parse(call.startedAt) + (call.durationMs ?? 0);
  return (
    <div className={`agent-commit ${color}`} title={shortAgo(at, now)}>
      <span className="agent-commit-status">
        <Icon name="gitCommit" size={14} />
      </span>
      <span className="tool-call-body">
        <span className="tool-call-title">{callTitle(call, nameOf)}</span>
        <span className="tool-call-meta">
          <span className="agent-commit-tool">{call.tool}</span>
          <span className="tool-call-detail">{meta}</span>
        </span>
      </span>
      {locate && onLocate && (
        <button type="button" className="agent-commit-locate" aria-label="Locate on canvas" title="Locate on canvas" onClick={() => onLocate(locate)}>
          <Icon name="crosshair" size={13} />
        </button>
      )}
    </div>
  );
}

function SessionCard({
  view,
  color,
  now,
  nameOf,
  offline,
  onLocate,
  isOld,
}: {
  view: SessionView;
  /** Session color (same as the canvas and Layers cursors; spec-agent-identity-history). */
  color: AgentColor;
  now: number;
  nameOf: (id: string) => string | undefined;
  offline: boolean;
  onLocate?: ((id: string) => void) | undefined;
  /** Calls that already existed when the panel opened (no enter animation). */
  isOld: (callId: string) => boolean;
}) {
  const [open, setOpen] = useState<boolean | undefined>(undefined);
  const { session, calls, live, lastCallAt } = view;
  const expanded = open ?? live;
  const callCount = calls.length;
  const commit = commitRow(calls[0]);
  // Context line (design RIpNN "Context"): the agent reads the user's selection through get_selection.
  const read = selectionRead(view);
  // AD-12 composite address (`instance/node`): name from the last segment when the full address is unknown.
  const readName = read?.target ? (nameOf(read.target) ?? nameOf(read.target.split('/').pop()!)) : undefined;
  const subtitle = live
    ? `Started ${relativeTime(session.createdAt, now)} · ${callCount} call${callCount === 1 ? '' : 's'}`
    : lastCallAt !== undefined
      ? `Idle · last call ${relativeTime(lastCallAt, now)}`
      : `Idle · session ${session.id}`;
  return (
    <section className={`session-card${expanded ? ' open' : ''}`}>
      <button type="button" className="session-header" aria-expanded={expanded} onClick={() => setOpen(!expanded)}>
        <span className={`harness-icon ${live ? color : 'idle'}`}>
          <HarnessMark client={whoOf(session)} size={15} />
        </span>
        <span className="session-info">
          <span className="session-title-row">
            <span className="session-title">{harnessLabel(whoOf(session))}</span>
            {live && (
              <span className={`live-badge ${offline ? 'disconnected' : color}`}>
                <i />
                {offline ? 'Disconnected' : 'Live'}
              </span>
            )}
          </span>
          <span className="session-subtitle">{subtitle}</span>
        </span>
        <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} className="session-chevron" />
      </button>
      {expanded && read && (
        <div className="session-context">
          <Icon name="eye" size={13} />
          <span className="session-context-text">
            {harnessLabel(whoOf(session))} read your selection {relativeTime(Date.parse(read.startedAt) + (read.durationMs ?? 0), now)}
            {readName ? ':' : ''}
          </span>
          {readName && <strong>{readName}</strong>}
          {readName && read.nodes !== undefined && read.nodes > 1 && <span className="session-context-text">+{read.nodes - 1}</span>}
        </div>
      )}
      {expanded && (
        <div className="session-calls">
          {calls.length === 0 ? (
            <div className="muted-note">No tool calls on this document yet.</div>
          ) : (
            calls
              .slice(0, CALLS_SHOWN)
              .map((c, i) =>
                i === 0 && commit ? (
                  <AgentCommitRow key={`commit:${c.callId}`} call={c} color={color} meta={commit.meta} locate={commit.locate} now={now} nameOf={nameOf} onLocate={onLocate} />
                ) : (
                  <ToolCallRow key={c.callId} call={c} now={now} nameOf={nameOf} offline={offline} fresh={!isOld(c.callId)} />
                ),
              )
          )}
          {/* Waiting design: a Live session that has not run an execute on this file yet. */}
          {live && !offline && !calls.some((c) => c.tool === 'execute') && (
            <div className="tool-call-waiting">
              <Icon name="hourglass" size={14} />
              Waiting for the first execute…
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function ActivityPanel({
  views,
  connected,
  offline = false,
  follow,
  onFollow,
  nameOf,
  onLocate,
}: {
  /** Locate in the Agent Commit Row: select the node/board on the canvas. */
  onLocate?: (id: string) => void;
  views: SessionView[];
  connected: boolean;
  /** lakard unreachable ("Viewer — … — Offline" design). */
  offline?: boolean;
  follow: boolean;
  onFollow: (v: boolean) => void;
  nameOf: (id: string) => string | undefined;
}) {
  const now = useNow(views.some((v) => v.running) ? 1000 : 10_000);
  // Calls that exist when the panel opens or arrive through a snapshot (not/just connected) are not animated; only
  // rows arriving afterwards (including the first row of a new session card) enter with `chunk-in`. A snapshot is recognised by
  // the first connected render (on mount or after a drop): `hello` and `connected` arrive in the same render.
  // Not from an empty list, so that the first call in a panel opened empty is still animated.
  const old = useRef(new Set<string>());
  const wasConnected = useRef(false);
  if (!connected || !wasConnected.current) for (const v of views) for (const c of v.calls) old.current.add(c.callId);
  wasConnected.current = connected;
  const isOld = (id: string) => old.current.has(id);
  // Color per Live session, same as canvas presence (the same `views` from Viewer).
  const colors = useMemo(() => liveSessionColors(views), [views]);
  return (
    <div className="activity">
      <div className="activity-scroll">
        {!connected && !offline && (
          <div className="activity-reconnect">
            <div className="spinner small" /> Connecting to live activity…
          </div>
        )}
        {views.length === 0 ? (
          <div className="panel-empty">
            <Icon name="activity" size={20} />
            <strong>No agent activity yet</strong>
            <span>Tool calls from Claude Code, Codex, or another MCP client show up here as they run.</span>
          </div>
        ) : (
          <>
            <div className="section-label activity-label">LIVE SESSIONS</div>
            {views.map((v) => (
              <SessionCard key={v.session.id} view={v} color={sessionColor(colors, v.session)} now={now} nameOf={nameOf} offline={offline} onLocate={onLocate} isOld={isOld} />
            ))}
          </>
        )}
      </div>
      <div className="follow-bar">
        <Icon name="crosshair" size={15} />
        <span className="follow-info">
          <span className="follow-title">Follow agent</span>
          <span className="follow-subtitle">Pan to changes as they land</span>
        </span>
        <button type="button" role="switch" aria-checked={follow} aria-label="Follow agent" className={`switch${follow ? ' on' : ''}`} onClick={() => onFollow(!follow)}>
          <i />
        </button>
      </div>
    </div>
  );
}
