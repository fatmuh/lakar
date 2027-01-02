/// <reference lib="dom" />
// "Compare with current" dialog in the History tab (spec-design-batch item 3, design ui-polish-batch.pen kT7CL + L9M0S6):
// version `entry` (left) vs the current document (right) per changed board, counts of added/changed/removed nodes (diff of that
// version's document against the current one, history.ts `compareDocs`), board list, change list of the selected board, highlight
// toggle, and one-click Restore. Left image from `GET /viewer/docs/:slug/screenshot?rev=&board=`; no snapshot
// (E_NO_SNAPSHOT) → "No snapshot" state, the counts still apply.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { LakarDocument } from '@lakar/schema';
import { api, ApiError, errorText, type HistoryEntry, type Screenshot } from './api';
import { acrossBoards, compareDocs, type BoardDiff, type DocDiff, type NodeChange } from './history';
import { timeOf } from './HistoryPanel';
import { Icon, NODE_ICON } from './icons';
import { liveElement } from './liveGeometry';
import { Modal } from './NewFileDialog';

/** The pane skeleton shimmer shows after this delay (design L9M0S6 card b). */
export const SKELETON_DELAY_MS = 150;

type Loaded = { state: 'loading' } | { state: 'ok'; diff: DocDiff } | { state: 'error'; message: string };

/** Box of node `id` in the live canvas board `boardId` as a percentage of the board size (highlight in the Current pane). */
export function liveBoxPercent(boardId: string, id: string): { left: number; top: number; width: number; height: number } | undefined {
  const host = document.querySelector<HTMLElement>(`[data-live-board="${CSS.escape(boardId)}"]`);
  if (!host || !host.offsetWidth || !host.offsetHeight) return undefined;
  const el = liveElement(host, id);
  if (!el) return undefined;
  const hr = host.getBoundingClientRect();
  const k = hr.width / host.offsetWidth;
  if (!k) return undefined;
  const r = el.getBoundingClientRect();
  const pct = (v: number, of: number) => (v / k / of) * 100;
  return { left: pct(r.left - hr.left, host.offsetWidth), top: pct(r.top - hr.top, host.offsetHeight), width: pct(r.width, host.offsetWidth), height: pct(r.height, host.offsetHeight) };
}

const SIGN: Record<NodeChange['change'], string> = { added: '+', changed: '~', removed: '−' };

function Counts({ c, compact = false }: { c: BoardDiff['counts']; compact?: boolean }) {
  const parts = (['added', 'changed', 'removed'] as const).filter((k) => !compact || c[k] > 0);
  return (
    <>
      {parts.map((k) => (
        <span key={k} className={`compare-count ${k}`}>
          {SIGN[k]}
          {c[k]}
          {!compact && ` ${k}`}
        </span>
      ))}
    </>
  );
}

/** One side's image pane: loading (skeleton after 150 ms) → image (120 ms fade) / No snapshot / failed + Retry. */
function ShotPane({
  slug,
  rev,
  boardId,
  missing,
  caption,
  highlights,
}: {
  slug: string;
  rev: number;
  boardId: string;
  /** Board missing on this side: placeholder text (stage height fixed so the panes line up). */
  missing?: { title: string; sub: string } | undefined;
  caption: string;
  highlights?: { id: string; change: NodeChange['change']; box: { left: number; top: number; width: number; height: number } }[] | undefined;
}) {
  const [st, setSt] = useState<{ shot?: Screenshot; error?: unknown; slow?: boolean }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (missing) return;
    let live = true;
    setSt({});
    const slow = setTimeout(() => live && setSt((s) => (s.shot || s.error ? s : { ...s, slow: true })), SKELETON_DELAY_MS);
    api.compareShot(slug, rev, boardId).then(
      (shot) => live && setSt({ shot }),
      (error) => live && setSt({ error }),
    );
    return () => {
      live = false;
      clearTimeout(slow);
    };
  }, [slug, rev, boardId, missing, attempt]);
  const noSnap = st.error instanceof ApiError && st.error.code === 'E_NO_SNAPSHOT';
  return (
    <figure className="compare-pane">
      <figcaption>{caption}</figcaption>
      <div className={`compare-stage${missing ? ' missing' : ''}`}>
        {missing ? (
          <div className="compare-stage-note">
            <strong>{missing.title}</strong>
            <span>{missing.sub}</span>
          </div>
        ) : st.shot ? (
          <div className="compare-shot">
            <img src={st.shot.url} alt={caption} draggable={false} />
            {highlights?.map((h) => (
              <i key={h.id} className={`compare-hl ${h.change}`} style={{ left: `${h.box.left}%`, top: `${h.box.top}%`, width: `${h.box.width}%`, height: `${h.box.height}%` }} />
            ))}
          </div>
        ) : noSnap ? (
          <div className="compare-stage-note">
            <Icon name="alert" size={16} />
            <strong>No snapshot for rev {rev}</strong>
            <span>This revision kept ops only · counts still apply</span>
          </div>
        ) : st.error ? (
          <div className="compare-stage-note" role="alert">
            <Icon name="alert" size={16} />
            <strong>Couldn’t render rev {rev}</strong>
            <span>{errorText(st.error)}</span>
            <button type="button" className="btn small" onClick={() => setAttempt((a) => a + 1)}>
              <Icon name="refresh" size={13} /> Retry
            </button>
          </div>
        ) : (
          <div className={`compare-skeleton${st.slow ? ' on' : ''}`} aria-label={`${caption} · rendering…`} />
        )}
      </div>
    </figure>
  );
}

/**
 * Compare with current dialog. `latest` = current document rev; `onRestore` forwards to the Viewer Restore confirmation.
 * Keys: ↑/↓ move the selected board, Esc closes (Modal), ⌘/Ctrl+Enter restores.
 */
export function CompareDialog({ slug, entry, latest, onRestore, onClose }: { slug: string; entry: HistoryEntry; latest: number; onRestore: (e: HistoryEntry) => void; onClose: () => void }) {
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [highlight, setHighlight] = useState(true);
  useEffect(() => {
    let live = true;
    setLoaded({ state: 'loading' });
    Promise.all([api.getRevision(slug, entry.rev), api.getRevision(slug, latest)]).then(
      ([before, after]: [LakarDocument, LakarDocument]) => live && setLoaded({ state: 'ok', diff: compareDocs(before, after) }),
      (e) => live && setLoaded({ state: 'error', message: errorText(e) }),
    );
    return () => {
      live = false;
    };
  }, [slug, entry.rev, latest, attempt]);

  const diff = loaded.state === 'ok' ? loaded.diff : undefined;
  const changedBoards = useMemo(() => diff?.boards.filter((b) => b.change !== 'unchanged') ?? [], [diff]);
  const unchanged = useMemo(() => diff?.boards.filter((b) => b.change === 'unchanged') ?? [], [diff]);
  const current = diff ? (diff.boards.find((b) => b.id === picked) ?? changedBoards[0] ?? diff.boards[0]) : undefined;
  const restorable = !!diff && !diff.identical && entry.snapshot === true && entry.rev !== latest;
  const restore = useCallback(() => {
    if (!restorable) return;
    onClose();
    onRestore(entry);
  }, [restorable, onClose, onRestore, entry]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        restore();
        return;
      }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && diff && current) {
        const t = e.target;
        if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return;
        e.preventDefault();
        const all = [...changedBoards, ...unchanged];
        const i = all.findIndex((b) => b.id === current.id);
        const next = all[Math.min(all.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (next) setPicked(next.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [restore, diff, current, changedBoards, unchanged]);

  // Highlight in the Current pane: added/changed nodes measured on the live canvas board.
  const highlights = useMemo(() => {
    if (!highlight || !current || current.change === 'removed') return undefined;
    return current.nodes.flatMap((n) => {
      if (n.change === 'removed' || n.id === current.id) return [];
      const box = liveBoxPercent(current.id, n.id);
      return box ? [{ id: n.id, change: n.change, box }] : [];
    });
  }, [highlight, current]);

  const when = timeOf(entry.at);
  return (
    <Modal label="Compare with current" onClose={onClose} className="compare-dialog">
      <header className="compare-head">
        <Icon name="gitCompare" size={16} />
        <div className="compare-titles">
          <h2>Compare with current</h2>
          <span>
            {when ? `${when} · ` : ''}
            {entry.description}
          </span>
        </div>
        <span className="compare-revs">
          <span className="compare-rev">rev {entry.rev}</span>
          <Icon name="arrowRight" size={12} />
          <span className="compare-rev current">Current · rev {latest}</span>
        </span>
        <button type="button" className="dp-icon-btn boxed" aria-label="Close" title="Close" onClick={onClose}>
          <Icon name="x" size={14} />
        </button>
      </header>
      {loaded.state === 'loading' && (
        <div className="compare-body loading">
          <div className="spinner small" /> Comparing…
        </div>
      )}
      {loaded.state === 'error' && (
        <div className="compare-body loading" role="alert">
          <Icon name="alert" size={16} />
          <span>{loaded.message}</span>
          <button type="button" className="btn small" onClick={() => setAttempt((a) => a + 1)}>
            <Icon name="refresh" size={13} /> Try again
          </button>
        </div>
      )}
      {diff && current && (
        <>
          <div className="compare-summary">
            <Counts c={diff.counts} />
            <span className="compare-across">{acrossBoards(diff)} since this version</span>
            <span className="code-spacer" />
            <label className="compare-toggle">
              <button type="button" role="switch" aria-checked={highlight} aria-label="Highlight changes" className={`switch${highlight ? ' on' : ''}`} onClick={() => setHighlight(!highlight)}>
                <i />
              </button>
              Highlight changes
            </label>
          </div>
          <div className="compare-body">
            <nav className="compare-boards" aria-label="Boards">
              {changedBoards.length > 0 && <div className="compare-boards-label">BOARDS CHANGED · {changedBoards.length}</div>}
              {changedBoards.map((b) => (
                <button key={b.id} type="button" className={`compare-board-row${b.id === current.id ? ' active' : ''}`} aria-current={b.id === current.id} onClick={() => setPicked(b.id)}>
                  <span className="compare-board-name">{b.name}</span>
                  <span className="compare-board-counts">
                    <Counts c={b.counts} compact />
                  </span>
                </button>
              ))}
              {unchanged.length > 0 && <div className="compare-boards-label">UNCHANGED · {unchanged.length}</div>}
              {unchanged.map((b) => (
                <button key={b.id} type="button" className={`compare-board-row muted${b.id === current.id ? ' active' : ''}`} aria-current={b.id === current.id} onClick={() => setPicked(b.id)}>
                  <span className="compare-board-name">{b.name}</span>
                </button>
              ))}
            </nav>
            <div className="compare-main">
              {diff.identical ? (
                <div className="compare-empty">
                  <strong>Identical to the current document</strong>
                  <span>
                    This version and rev {latest} have the same content. Restore is disabled.
                  </span>
                </div>
              ) : diff.invisibleOnly ? (
                <div className="compare-empty">
                  <strong>No visible difference</strong>
                  <span>
                    {diff.counts.changed} {diff.counts.changed === 1 ? 'node' : 'nodes'} changed properties that don't render (name, locked). See them in the change list below.
                  </span>
                </div>
              ) : (
                <div className="compare-panes">
                  <ShotPane
                    slug={slug}
                    rev={entry.rev}
                    boardId={current.id}
                    caption={`This version · rev ${entry.rev}${when ? ` · ${when}` : ''}`}
                    missing={current.change === 'added' ? { title: `Not in rev ${entry.rev}`, sub: 'Created after this version' } : undefined}
                  />
                  <ShotPane
                    slug={slug}
                    rev={latest}
                    boardId={current.id}
                    caption={`Current · rev ${latest}`}
                    missing={current.change === 'removed' ? { title: 'Not in the current document', sub: 'Deleted since this version' } : undefined}
                    highlights={highlights}
                  />
                </div>
              )}
              <div className="compare-changes">
                <div className="compare-changes-head">
                  <strong>Changes in {current.name}</strong>
                  <small>
                    {current.nodes.length} {current.nodes.length === 1 ? 'node' : 'nodes'}
                  </small>
                  {highlight && (
                    <span className="compare-legend">
                      <i className="added" />
                      Added
                      <i className="changed" />
                      Changed
                      <i className="removed" />
                      Removed
                    </span>
                  )}
                </div>
                {current.nodes.length === 0 ? (
                  <div className="compare-changes-empty">Nothing changed on this board.</div>
                ) : (
                  <ul>
                    {current.nodes.map((n) => (
                      <li key={`${n.change}:${n.id}`} className={`compare-change ${n.change}`}>
                        <span className="compare-change-sign">{SIGN[n.change]}</span>
                        <Icon name={NODE_ICON[n.type] ?? 'square'} size={12} />
                        <span className="compare-change-name">{n.name}</span>
                        <span className="compare-change-type">{n.type}</span>
                        <span className="compare-change-detail">{n.detail}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </>
      )}
      <footer className="compare-foot">
        <span className="compare-note">
          {restorable ? `Restoring adds a new revision — rev ${entry.rev} becomes rev ${latest + 1}. Nothing is lost.` : diff?.identical ? 'Already current.' : ''}
        </span>
        <span className="code-spacer" />
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
        <button type="button" className="btn primary" disabled={!restorable} title={diff?.identical ? 'Already current' : 'Restore this version as a new revision'} onClick={restore} data-autofocus="">
          <Icon name="rotateCcw" size={14} />
          Restore this version
        </button>
      </footer>
    </Modal>
  );
}
