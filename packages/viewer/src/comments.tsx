// Viewer comment UI (agent-collaboration epic story 9.4, "Viewer — Comments" design 02–05):
// - Round avatar pins on the canvas (author color: user green `--avatar`, agents the harness color), resolved = faded + check mark.
// - Thread popover (CommentThreadCard): messages + Reply + Resolve/Unresolve; new comment popover (NewCommentCard).
// - Comments panel in the left sidebar: Open/Resolved/All chips, thread rows, faded "Resolved · N" group, resolved pins toggle.
// UI text is English.
import { useEffect, useRef, useState } from 'react';
import type { CommentPrototype } from '@lakar/schema';
import type { CommentAuthor, CommentThread } from './api.js';
import { harnessLabel } from './activity.js';
import { preferredColor, type AgentColor } from './agentEffects.js';
import { relativeTime } from './format.js';
import { useNow } from './hooks.js';
import { Icon } from './icons.js';

/** Comment pin/avatar color: user = avatar green; agent = its harness's chosen color (stable across sessions). */
export type CommentColor = AgentColor | 'user';
export const authorColor = (a: CommentAuthor): CommentColor => (a.kind === 'user' ? 'user' : preferredColor(a.name));

/**
 * Author display name: user = account name stored in the message (old messages/no account store "You");
 * agent = harness label (claude-code → Claude Code). In a room this name distinguishes authors between peers.
 */
export const authorName = (a: CommentAuthor): string => (a.kind === 'user' ? a.name : harnessLabel(a.name));

const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase();

/** Avatar circle with the initial letter, color `authorColor`. */
export function CommentAvatar({ author, size = 24 }: { author: CommentAuthor; size?: number }) {
  return (
    <span className={`comment-avatar ${authorColor(author)}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.44) }}>
      {initial(author.name)}
    </span>
  );
}

/** Thread location label for chip/meta line: pinned layer name (from `nameOf`/daemon), element or prototype name, page name, or "Free point". */
export function threadLocation(t: CommentThread, nameOf: (id: string) => string | undefined, pageNameOf?: (id: string) => string | undefined): string {
  if (t.nodeId !== undefined) return nameOf(t.nodeId) ?? t.nodeName ?? 'Node';
  if (t.prototype) return t.prototype.label ?? nameOf(t.prototype.id) ?? 'Prototype';
  return pageNameOf?.(t.pageId) ?? t.pageName ?? 'Free point';
}

/** Time of the thread's last message (for newest-first ordering in the panel). */
const lastAt = (t: CommentThread) => t.messages[t.messages.length - 1]!.at;

/** Page position of a thread pin: on a layer = top left of the node's current box; free point/missing node = stored (x, y). */
export const pinPoint = (t: CommentThread, nodeBox: (id: string) => { x: number; y: number } | undefined): { x: number; y: number } => {
  const box = t.nodeId !== undefined ? nodeBox(t.nodeId) : undefined;
  return box ? { x: box.x, y: box.y } : { x: t.x, y: t.y };
};

/**
 * Fix prompt (mailbox, spec-comment-to-fix): the text the daemon appends as a user message when a fix is requested,
 * copied as is by the Copy prompt button — its form must stay the same as `fixPrompt` in
 * `packages/daemon/src/comments.ts`.
 */
export const fixPromptText = (slug: string, t: CommentThread, agent?: string, appUrl?: string): string =>
  [
    `Fix request — Lakar document "${slug}"`,
    ...(agent !== undefined ? [`Agent: ${agent}`] : []),
    `Thread: ${t.id}`,
    ...(t.nodeId !== undefined ? [`Layer: ${t.nodeId}`] : []),
    ...(t.prototype ? [`Prototype: ${t.prototype.id}`] : []),
    ...(appUrl !== undefined ? [`App: ${appUrl}`] : []),
    ...(t.prototype?.path !== undefined ? [`Page: ${t.prototype.path}`] : []),
    ...(t.prototype?.selector !== undefined ? [`Element: ${t.prototype.selector}${t.prototype.label !== undefined ? ` (${t.prototype.label})` : ''}`] : []),
    `Pin: (${t.x}, ${t.y})`,
    `Comment: ${t.messages[0]!.text}`,
    ...(appUrl !== undefined
      ? ['This is a running app. Find the code in its project, change it there, and check it at that address.']
      : t.prototype
        ? ['Read the code with read_prototype, change it with write_prototype, and check it with screenshot_prototype.']
        : []),
    'Apply the change, post progress via reply_to_comment, and close via fix_comment.',
  ].join('\n');

/**
 * Canvas comment layer (`comments` prop): threads of this page, the open popover/new draft, and write
 * callbacks. `undefined` = layer hidden (version preview / no document).
 */
export type CanvasComments = {
  threads: readonly CommentThread[];
  /** Resolved pins show too (panel toggle, stored by the caller). */
  showResolved: boolean;
  /** Thread whose popover is open. */
  openId?: string | undefined;
  /** New comment draft (page coordinates; `nodeId` = pinned layer). */
  draft?: { x: number; y: number; nodeId?: string | undefined; prototype?: CommentPrototype | undefined } | undefined;
  /** A write request is in progress (popover input disabled). */
  busy?: boolean | undefined;
  /** Open the popover of thread `id` (undefined = close). */
  onOpen: (id: string | undefined) => void;
  onReply: (threadId: string, text: string) => Promise<unknown> | void;
  onResolve: (threadId: string, resolved: boolean) => Promise<unknown> | void;
  /** Delete a thread permanently. */
  onDelete: (threadId: string) => Promise<unknown> | void;
  /** Request a fix on a thread (mailbox, spec-comment-to-fix); `agent` = target harness when chosen in the menu. */
  onRequestFix: (threadId: string, agent?: string) => Promise<unknown> | void;
  /** Cancel a still open fix request. */
  onCancelFix: (threadId: string) => Promise<unknown> | void;
  /** Copy a thread's fix prompt to the clipboard (without changing the thread). */
  onCopyPrompt: (thread: CommentThread) => void;
  /** Names of Live agent harnesses on this document ("Choose agent" menu options; empty/absent = only "Any agent"). */
  fixAgents?: readonly string[] | undefined;
  onDraftSubmit: (text: string) => Promise<unknown> | void;
  onDraftCancel: () => void;
};

/**
 * Comment pin on the canvas (design 02): avatar circle at the page point; `selected` = accent ring + open popover;
 * resolved threads show faded with a check mark ("Dimmed pins with a check"). `x`,`y` = screen coordinates (camera already applied).
 */
export function CommentPin({ thread, x, y, selected, onClick }: { thread: CommentThread; x: number; y: number; selected: boolean; onClick: () => void }) {
  const resolved = thread.status === 'resolved';
  return (
    <button
      type="button"
      className={`comment-pin canvas-overlay-ui ${authorColor(thread.messages[0]!.author)}${selected ? ' selected' : ''}${resolved ? ' resolved' : ''}`}
      style={{ left: x, top: y }}
      aria-label={`Comment by ${authorName(thread.messages[0]!.author)}`}
      aria-expanded={selected}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {resolved ? <Icon name="check" size={13} /> : initial(thread.messages[0]!.author.name)}
    </button>
  );
}

/** One message bubble in the thread popover. */
function CommentMessageRow({ author, text, at, now }: { author: CommentAuthor; text: string; at: string; now: number }) {
  return (
    <div className="comment-msg">
      <CommentAvatar author={author} size={24} />
      <div className="comment-msg-body">
        <div className="comment-msg-top">
          <strong>{authorName(author)}</strong>
          {author.kind === 'agent' && <span className="comment-agent-badge">Agent</span>}
          <time>{relativeTime(at, now)}</time>
        </div>
        <p className="comment-msg-text">{text}</p>
      </div>
    </div>
  );
}

/** Input row + send button (arrow) for new comments and replies. */
function CommentInput({ placeholder, autoFocus = false, busy, onSubmit }: { placeholder: string; autoFocus?: boolean; busy: boolean; onSubmit: (text: string) => Promise<unknown> | void }) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  const send = () => {
    const t = text.trim();
    if (!t || busy) return;
    const res = onSubmit(t);
    // Text is only cleared when the write succeeds — failure (offline/error) → the text stays to be resent.
    if (res && typeof (res as Promise<unknown>).then === 'function') (res as Promise<unknown>).then(() => setText(''), () => {});
    else setText('');
  };
  return (
    <form
      className="comment-input-row"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <input ref={ref} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} maxLength={4000} disabled={busy} />
      <button type="submit" className="comment-send" aria-label="Send" title="Send" disabled={!text.trim() || busy}>
        <Icon name="sendHorizontal" size={14} />
      </button>
    </form>
  );
}

/**
 * Open thread popover on the canvas (design 03/04): title + location chip, Resolve/Unresolve button, message list,
 * Reply input, and a note that agents read the thread too.
 */
export function CommentThreadCard({
  thread,
  location,
  x,
  y,
  busy,
  fixAgents,
  onReply,
  onResolve,
  onDelete,
  onRequestFix,
  onCancelFix,
  onCopyPrompt,
  onClose,
}: {
  thread: CommentThread;
  /** Location label (`threadLocation`). */
  location: string;
  /** Pin screen coordinates. */
  x: number;
  y: number;
  /** Writing (request running): the input is disabled. */
  busy: boolean;
  /** Names of Live agent harnesses on this document ("Choose agent" menu). */
  fixAgents?: readonly string[] | undefined;
  onReply: (text: string) => Promise<unknown> | void;
  onResolve: (resolved: boolean) => void;
  onDelete: () => void;
  /** Request a fix; `agent` = target harness when chosen in the split menu. */
  onRequestFix: (agent?: string) => Promise<unknown> | void;
  /** Cancel a still open fix request (Stop button). */
  onCancelFix: () => Promise<unknown> | void;
  /** Copy the thread fix prompt to the clipboard. */
  onCopyPrompt: () => void;
  onClose: () => void;
}) {
  const now = useNow(30_000);
  const [agentMenu, setAgentMenu] = useState(false);
  const resolved = thread.status === 'resolved';
  const fix = thread.fixRequest;
  return (
    <div className="comment-card canvas-overlay-ui" role="dialog" aria-label="Comment thread" style={{ left: x + 14, top: y + 18 }} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="comment-card-head">
        <span className="comment-card-title">Comment</span>
        <span className="comment-card-chip" title={location}>
          {location}
        </span>
        <button type="button" className={`comment-resolve-btn${resolved ? ' reopen' : ''}`} onClick={() => onResolve(!resolved)} disabled={busy}>
          <Icon name="check" size={12} />
          {resolved ? 'Unresolve' : 'Resolve'}
        </button>
        <button type="button" className="comment-card-close comment-delete" aria-label="Delete comment" title="Delete comment" onClick={onDelete} disabled={busy}>
          <Icon name="trash" size={13} />
        </button>
        <button type="button" className="comment-card-close" aria-label="Close" onClick={onClose}>
          <Icon name="x" size={13} />
        </button>
      </div>
      <div className="comment-card-body">
        {thread.messages.map((m, i) => (
          <CommentMessageRow key={`${m.at}:${i}`} author={m.author} text={m.text} at={m.at} now={now} />
        ))}
      </div>
      <CommentInput placeholder="Reply…" busy={busy} onSubmit={onReply} />
      {/* "Ask agent to fix" mailbox (spec-comment-to-fix): open = status + Stop; done = closing chip;
          failed = chip + Retry; cancelled/no request = the initial action. Resolved threads do not offer fixes. */} */}
      {!resolved &&
        (fix?.status === 'open' ? (
          <div className="comment-fix-status" role="status">
            <Icon name="loaderCircle" size={12} />
            <span className="comment-fix-status-text">Waiting for {fix.agent ? harnessLabel(fix.agent) : 'an agent'} to fix…</span>
            <button type="button" className="comment-fix-stop" onClick={onCancelFix} disabled={busy}>
              Stop
            </button>
          </div>
        ) : (
          <>
            {(fix?.status === 'done' || fix?.status === 'failed') && (
              <div className={`comment-fix-chip ${fix.status}`}>
                <Icon name={fix.status === 'done' ? 'check' : 'x'} size={11} />
                {fix.status === 'done' ? `fixed by ${fix.agent ? harnessLabel(fix.agent) : 'agent'}` : `fix failed${fix.agent ? ` by ${harnessLabel(fix.agent)}` : ''}`}
              </div>
            )}
            <div className="comment-fix-actions">
              <span className="comment-fix-split">
                <button type="button" className="comment-fix-btn" onClick={() => onRequestFix()} disabled={busy}>
                  <Icon name="sparkles" size={12} />
                  {fix?.status === 'failed' ? 'Retry fix' : 'Ask agent to fix'}
                </button>
                <button
                  type="button"
                  className="comment-fix-caret"
                  aria-label="Choose agent"
                  title="Choose agent"
                  aria-expanded={agentMenu}
                  aria-haspopup="menu"
                  onClick={() => setAgentMenu((v) => !v)}
                  disabled={busy}
                >
                  <Icon name="chevronDown" size={11} />
                </button>
                {agentMenu && (
                  <div className="comment-fix-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAgentMenu(false);
                        void onRequestFix();
                      }}
                    >
                      Any agent
                    </button>
                    {(fixAgents ?? []).map((a) => (
                      <button
                        key={a}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setAgentMenu(false);
                          void onRequestFix(a);
                        }}
                      >
                        {harnessLabel(a)}
                      </button>
                    ))}
                  </div>
                )}
              </span>
              <button type="button" className="comment-fix-copy" onClick={onCopyPrompt} title="Copy the fix prompt to your clipboard">
                <Icon name="copy" size={12} />
                Copy prompt
              </button>
            </div>
          </>
        ))}
      <div className="comment-card-hint">Agents can read and reply to this thread</div>
    </div>
  );
}

/**
 * New comment popover at the comment tool click point (design 02): location chip, "Write a comment…" input,
 * and a hint about pins + mentioning agents.
 */
export function NewCommentCard({ location, x, y, busy, onSubmit, onClose }: { location: string; x: number; y: number; busy: boolean; onSubmit: (text: string) => Promise<unknown> | void; onClose: () => void }) {
  return (
    <div className="comment-card comment-new canvas-overlay-ui" role="dialog" aria-label="New comment" style={{ left: x + 14, top: y + 18 }} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="comment-card-head">
        <span className="comment-card-title">New comment</span>
        <span className="comment-card-chip" title={location}>
          {location}
        </span>
        <button type="button" className="comment-card-close" aria-label="Close" onClick={onClose}>
          <Icon name="x" size={13} />
        </button>
      </div>
      <CommentInput placeholder="Write a comment…" autoFocus busy={busy} onSubmit={onSubmit} />
      <div className="comment-card-hint">
        Pinned to {location} · <span className="comment-mention">@ mentions an agent</span>
      </div>
    </div>
  );
}

// ---- Comments panel (left sidebar, design 05) ----

type Filter = 'open' | 'resolved' | 'all';

/** Thread row in the panel: avatar, name, opening message excerpt, location + message count, relative time. */
function CommentRow({ thread, nameOf, pageNameOf, now, dimmed, disabled, onOpen }: { thread: CommentThread; nameOf: (id: string) => string | undefined; pageNameOf: (id: string) => string | undefined; now: number; dimmed: boolean; disabled?: boolean | undefined; onOpen: () => void }) {
  const first = thread.messages[0]!;
  const resolved = thread.status === 'resolved';
  return (
    <button type="button" className={`comment-row${dimmed ? ' dimmed' : ''}`} disabled={disabled} onClick={onOpen}>
      <CommentAvatar author={first.author} size={26} />
      <span className="comment-row-body">
        <span className="comment-row-top">
          <strong>{authorName(first.author)}</strong>
          {resolved && <span className="comment-resolved-badge">Resolved</span>}
          <time>{relativeTime(lastAt(thread), now)}</time>
        </span>
        <span className="comment-row-text">{first.text}</span>
        <span className="comment-row-meta">
          <Icon name="messageCircle" size={11} />
          <span className="comment-row-loc">{threadLocation(thread, nameOf, pageNameOf)}</span>
          {thread.messages.length > 1 && <span className="comment-count">{thread.messages.length}</span>}
        </span>
      </span>
    </button>
  );
}

/**
 * Comments panel (design 05): filter chips `Open · n` / `Resolved · n` / `All`, "This page" toggle, thread list
 * newest first (resolved group faded and foldable), and a "Show resolved on canvas" footer toggle.
 */
export function CommentsPanel({
  threads,
  currentPageId,
  showResolved,
  onShowResolved,
  onOpen,
  nameOf,
  pageNameOf,
  disabled,
}: {
  threads: readonly CommentThread[];
  currentPageId: string;
  /** Resolved pins show on the canvas (footer switch). */
  showResolved: boolean;
  onShowResolved: (v: boolean) => void;
  /** Open a thread on the canvas (switch page + focus the pin). */
  onOpen: (t: CommentThread) => void;
  nameOf: (id: string) => string | undefined;
  pageNameOf: (id: string) => string | undefined;
  /** Version preview: rows disabled (the canvas hides pins/popover; a click cannot open). */
  disabled?: boolean | undefined;
}) {
  const now = useNow(30_000);
  const [filter, setFilter] = useState<Filter>('open');
  const [pageOnly, setPageOnly] = useState(false);
  const [resolvedOpen, setResolvedOpen] = useState(true);
  const scoped = pageOnly ? threads.filter((t) => t.pageId === currentPageId) : threads;
  const sorted = [...scoped].sort((a, b) => (lastAt(a) < lastAt(b) ? 1 : -1));
  const open = sorted.filter((t) => t.status === 'open');
  const resolved = sorted.filter((t) => t.status === 'resolved');
  const rows =
    filter === 'all'
      ? { main: open, extra: resolved }
      : filter === 'resolved'
        ? { main: resolved, extra: [] as CommentThread[] }
        : { main: open, extra: [] as CommentThread[] };
  const chip = (f: Filter, label: string) => (
    <button type="button" className={`comment-filter${filter === f ? ' active' : ''}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>
      {label}
    </button>
  );
  return (
    <div className="comments-panel">
      <div className="comments-filters">
        {chip('open', `Open · ${open.length}`)}
        {chip('resolved', `Resolved · ${resolved.length}`)}
        {chip('all', 'All')}
        <button type="button" className={`comment-filter page${pageOnly ? ' active' : ''}`} aria-pressed={pageOnly} title="Only threads on this page" onClick={() => setPageOnly(!pageOnly)}>
          This page
        </button>
      </div>
      <div className="comments-scroll">
        {rows.main.length === 0 && rows.extra.length === 0 ? (
          <div className="panel-empty">
            <Icon name="messageCircle" size={20} />
            <strong>{filter === 'resolved' ? 'Nothing resolved yet' : 'No comments yet'}</strong>
            <span>Use the comment tool (C) or click a pin to start a thread. Agents can read and reply.</span>
          </div>
        ) : (
          <>
            {rows.main.map((t) => (
              <CommentRow key={t.id} thread={t} nameOf={nameOf} pageNameOf={pageNameOf} now={now} dimmed={filter === 'resolved'} disabled={disabled} onOpen={() => onOpen(t)} />
            ))}
            {rows.extra.length > 0 && (
              <>
                <button type="button" className="comment-resolved-head" aria-expanded={resolvedOpen} onClick={() => setResolvedOpen(!resolvedOpen)}>
                  <Icon name={resolvedOpen ? 'chevronDown' : 'chevronRight'} size={13} />
                  Resolved · {rows.extra.length}
                </button>
                {resolvedOpen &&
                  rows.extra.map((t) => <CommentRow key={t.id} thread={t} nameOf={nameOf} pageNameOf={pageNameOf} now={now} dimmed disabled={disabled} onOpen={() => onOpen(t)} />)}
              </>
            )}
          </>
        )}
      </div>
      <div className="comments-footer">
        <Icon name="messageCircle" size={15} />
        <span className="follow-info">
          <span className="follow-title">Show resolved on canvas</span>
          <span className="follow-subtitle">Dimmed pins with a check</span>
        </span>
        <button type="button" role="switch" aria-checked={showResolved} aria-label="Show resolved on canvas" className={`switch${showResolved ? ' on' : ''}`} onClick={() => onShowResolved(!showResolved)}>
          <i />
        </button>
      </div>
    </div>
  );
}
