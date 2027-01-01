// Version history (Figma parity): a list of versions, not every revision. Shown: Current version, named versions (title +
// description, made with "Save version" or from an autosave), and autosave checkpoints — the last revision before an
// idle gap of AUTOSAVE_IDLE_MS (30 minutes); other revisions are merged into the version above ("N changes"). Data from
// GET /viewer/docs/:slug/history. Click a version → preview on the canvas; Compare (current version: inline against the previous one;
// others: the Compare with current dialog), Restore (confirmed in Viewer), Name/Edit info, Delete version.
import { useEffect, useState } from 'react';
import type { LakarDocument } from '@lakar/schema';
import { harnessColor, harnessLabel, whoOf } from './activity';
import { api, errorText, type HistoryEntry } from './api';
import { CompareDialog } from './CompareDialog';
import { canRestore, changedBoards, groupByDay, hasVersion, NO_SNAPSHOT, versionItems, type BoardChange, type VersionItem } from './history';
import { useRetry } from './hooks';
import { Icon } from './icons';
import { Modal } from './NewFileDialog';

type Loaded = { state: 'loading' } | { state: 'ok'; entries: HistoryEntry[] } | { state: 'error'; message: string };

export const timeOf = (at: string) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
};

/** Number of Before/After pairs shown per Compare. */
const COMPARE_MAX = 3;

/** Unique authors of a version (harness label, or session) in order of appearance. */
function authorsOf(revs: readonly HistoryEntry[]): { label: string; color: string }[] {
  const seen = new Map<string, string>();
  for (const e of revs) {
    const a = whoOf(e);
    const label = a ? harnessLabel(a) : `Session ${e.session}`;
    if (!seen.has(label)) seen.set(label, harnessColor(a));
  }
  return [...seen].map(([label, color]) => ({ label, color }));
}

/** Save version / Edit version info dialog: required title (≤100) + optional description (≤1000). */
export function VersionDialog({
  heading,
  initialTitle = '',
  initialDescription = '',
  busy,
  error,
  onSave,
  onClose,
}: {
  heading: string;
  initialTitle?: string;
  initialDescription?: string;
  busy: boolean;
  error?: string | undefined;
  onSave: (title: string, description: string) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState(initialDescription);
  const ok = title.trim().length > 0 && !busy;
  return (
    <Modal label={heading} onClose={() => !busy && onClose()} className="small version-dialog">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) onSave(title.trim(), description.trim());
        }}
      >
        <div className="modal-text">
          <h2>{heading}</h2>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="version-title">
            Title
          </label>
          <input id="version-title" className="input" data-autofocus value={title} maxLength={100} placeholder="e.g. Ready for review" disabled={busy} onChange={(e) => setTitle(e.currentTarget.value)} />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="version-description">
            Description
          </label>
          <textarea
            id="version-description"
            className="input version-description"
            value={description}
            maxLength={1000}
            rows={4}
            placeholder="What changed in this version?"
            disabled={busy}
            onChange={(e) => setDescription(e.currentTarget.value)}
          />
        </div>
        {error && (
          <div className="modal-error" role="alert">
            {error}
          </div>
        )}
        <div className="modal-buttons">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!ok}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function HistoryPanel({
  slug,
  rev,
  previewRev,
  onPreview,
  onRestore,
  canSave = true,
  saveRequest,
}: {
  slug: string;
  /** Current document rev. */
  rev: number;
  /** Rev being previewed on the canvas. */
  previewRev?: number | undefined;
  /** Preview an entry (old version) or return to current (`undefined`). */
  onPreview: (entry: HistoryEntry | undefined) => void;
  onRestore: (entry: HistoryEntry) => void;
  /** Save version button enabled (false: preview/offline/read-only). */
  canSave?: boolean;
  /** Changes → open the Save version dialog (⌥⌘S shortcut from Viewer). */
  saveRequest?: number | undefined;
}) {
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [comparing, setComparing] = useState<number | undefined>(undefined);
  // "Compare with current" dialog (spec-design-batch item 3): old version vs current document.
  const [vsCurrent, setVsCurrent] = useState<HistoryEntry | undefined>(undefined);
  // Hovered/focused version: its actions show.
  const [hot, setHot] = useState<number | undefined>(undefined);
  // Title + description dialog: `save` = new version at the current rev; `edit` = set/change version info at that rev.
  const [dialog, setDialog] = useState<{ mode: 'save' } | { mode: 'edit'; entry: HistoryEntry } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | undefined>(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  useRetry(() => setAttempt((a) => a + 1));
  useEffect(() => {
    let live = true;
    api.getHistory(slug).then(
      (entries) => live && setLoaded({ state: 'ok', entries }),
      (e) => live && setLoaded((prev) => (prev.state === 'ok' ? prev : { state: 'error', message: errorText(e) })),
    );
    return () => {
      live = false;
    };
  }, [slug, rev, attempt]);
  useEffect(() => {
    if (saveRequest === undefined || !canSave) return;
    setDialogError(undefined);
    setDialog({ mode: 'save' });
    // Only a new request opens the dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveRequest]);

  const saveInfo = async (title: string, description: string) => {
    if (!dialog || busy) return;
    setBusy(true);
    setDialogError(undefined);
    try {
      await api.nameVersion(slug, title, dialog.mode === 'edit' ? dialog.entry.rev : undefined, description || undefined);
      setDialog(undefined);
      setAttempt((a) => a + 1);
    } catch (err) {
      setDialogError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const removeInfo = async (e: HistoryEntry) => {
    if (busy) return;
    setBusy(true);
    setActionError(undefined);
    try {
      await api.unnameVersion(slug, e.rev);
      setAttempt((a) => a + 1);
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const saveButton = (
    <button
      type="button"
      className="btn small primary history-save"
      disabled={!canSave}
      title={canSave ? 'Save this version with a title and description (⌥⌘S)' : 'Not available while previewing or offline'}
      onClick={() => {
        setDialogError(undefined);
        setDialog({ mode: 'save' });
      }}
    >
      <Icon name="plus" size={13} /> Save version
    </button>
  );
  const dialogEl = dialog && (
    <VersionDialog
      heading={dialog.mode === 'save' ? 'Save version' : dialog.entry.label ? 'Edit version info' : 'Name this version'}
      initialTitle={dialog.mode === 'edit' ? (dialog.entry.label ?? '') : ''}
      initialDescription={dialog.mode === 'edit' ? (dialog.entry.versionDescription ?? '') : ''}
      busy={busy}
      error={dialogError}
      onSave={(t, d) => void saveInfo(t, d)}
      onClose={() => setDialog(undefined)}
    />
  );

  if (loaded.state === 'loading')
    return (
      <div className="panel-loading">
        <div className="spinner small" /> Loading history…
      </div>
    );
  if (loaded.state === 'error')
    return (
      <div className="panel-empty">
        <Icon name="alert" size={20} />
        <strong>Couldn't load history</strong>
        <span>{loaded.message}</span>
        <button type="button" className="btn small" onClick={() => setAttempt((a) => a + 1)}>
          <Icon name="refresh" size={13} /> Try again
        </button>
      </div>
    );
  if (loaded.entries.length === 0)
    return (
      <div className="panel-empty">
        <Icon name="clock" size={20} />
        <strong>No versions yet</strong>
        <span>Lakar saves a version automatically after 30 minutes without changes. Use Save version to mark a milestone.</span>
      </div>
    );

  const entries = loaded.entries;
  const top = entries[0]!.rev;
  const latest = Math.max(rev, top);
  const items = versionItems(entries);
  const groups = groupByDay(items.map((it) => ({ ...it, at: it.entry.at })));
  return (
    <div className="history">
      <div className="history-toolbar">
        {/* The "Version history" title is already on the panel tab; the toolbar only needs the version count + Save version. */}
        <span className="history-toolbar-title">
          {items.length} {items.length === 1 ? 'version' : 'versions'}
        </span>
        {saveButton}
      </div>
      {actionError && (
        <div className="export-note danger" role="alert">
          <span>{actionError}</span>
        </div>
      )}
      {groups.map((g, i) => (
        <div key={`${i}:${g.label}`} className="history-group">
          <div className="history-day">{g.label.toUpperCase()}</div>
          {g.entries.map((item: VersionItem<HistoryEntry>) => {
            const e = item.entry;
            const current = item.kind === 'current';
            const previewing = previewRev === e.rev;
            const authors = authorsOf(item.revs);
            const color = authors[0]?.color ?? '';
            const readable = hasVersion(e, latest);
            const restorable = canRestore(e, latest);
            const open = comparing === e.rev;
            const older = items[items.indexOf(item) + 1]?.entry;
            const title = e.label ?? (current ? 'Current version' : 'Autosave');
            const select = () => {
              if (current || previewing) onPreview(undefined);
              else if (readable) onPreview(e);
            };
            return (
              <div
                key={e.rev}
                className={`history-entry ${item.kind}${e.label ? ' named' : ''}${previewing ? ' previewing' : ''}${hot === e.rev ? ' hot' : ''}`}
                onMouseEnter={() => setHot(e.rev)}
                onMouseLeave={() => setHot((h) => (h === e.rev ? undefined : h))}
                onFocus={() => setHot(e.rev)}
                onBlur={(ev) => {
                  if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setHot((h) => (h === e.rev ? undefined : h));
                }}
              >
                <div className="history-rail">
                  <i className={`history-node${current ? ` ${color}` : ''}`} />
                  <span className="history-line" />
                </div>
                <div className="history-body">
                  <div
                    className={`history-select${readable && !current ? ' clickable' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-pressed={previewing}
                    aria-disabled={!readable && !current}
                    title={current ? 'Latest version' : readable ? (previewing ? 'Back to live' : 'Preview this version') : NO_SNAPSHOT}
                    onClick={select}
                    onKeyDown={(k) => {
                      if (k.key === 'Enter' || k.key === ' ') {
                        k.preventDefault();
                        select();
                      } else if ((k.key === 'c' || k.key === 'C') && !k.metaKey && !k.ctrlKey && !k.altKey && !current && readable) {
                        // C on a focused version opens Compare with current.
                        k.preventDefault();
                        setVsCurrent(e);
                      }
                    }}
                  >
                    <div className="history-head">
                      {e.label !== undefined && <Icon name="tag" size={12} className="history-tag" />}
                      <span className="history-version-title">{title}</span>
                      {current && e.label !== undefined && <span className={`history-current ${color}`}>Current</span>}
                      {previewing && <span className="history-previewing">Previewing</span>}
                      <span className="history-time" title={e.at}>
                        {timeOf(e.at)}
                      </span>
                    </div>
                    {e.versionDescription ? (
                      <div className="history-description">{e.versionDescription}</div>
                    ) : (
                      // Version without a description: summary of the last change (revision description from the agent/editor).
                      <div className="history-summary" title={item.revs.map((r) => r.description).join('\n')}>
                        {e.description}
                      </div>
                    )}
                    <div className="history-meta">
                      {authors.map((a) => a.label).join(', ')} · {item.revs.length} {item.revs.length === 1 ? 'change' : 'changes'}
                    </div>
                  </div>
                  {open && readable && <ComparePanel slug={slug} pair={older && hasVersion(older, latest) ? { before: older.rev, after: e.rev } : { after: e.rev }} />}
                  {(current || previewing || open || hot === e.rev) && (
                    <div className="history-actions">
                      {current ? (
                        <button
                          type="button"
                          className={`btn small${open ? ' active' : ''}`}
                          disabled={!readable}
                          title={readable ? (open ? 'Hide comparison' : 'Compare with the previous version') : NO_SNAPSHOT}
                          aria-expanded={open}
                          onClick={() => setComparing(open ? undefined : e.rev)}
                        >
                          <Icon name="columns2" size={13} /> Compare
                        </button>
                      ) : (
                        <button type="button" className="btn small" disabled={!readable} title={readable ? 'Compare this version with the current document (C)' : NO_SNAPSHOT} aria-haspopup="dialog" onClick={() => setVsCurrent(e)}>
                          <Icon name="gitCompare" size={13} /> Compare
                        </button>
                      )}
                      {!current && (
                        <button type="button" className="btn small ghost" disabled={!restorable} title={restorable ? 'Restore this version as a new revision' : NO_SNAPSHOT} onClick={() => onRestore(e)}>
                          <Icon name="rotateCcw" size={13} /> Restore
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn small"
                        disabled={busy}
                        title={e.label ? 'Edit the title and description' : 'Give this version a title and description'}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setDialogError(undefined);
                          setDialog({ mode: 'edit', entry: e });
                        }}
                      >
                        <Icon name="tag" size={13} /> {e.label ? 'Edit info' : 'Name'}
                      </button>
                      {e.label !== undefined && (
                        <button
                          type="button"
                          className="btn small ghost"
                          disabled={busy}
                          title="Remove the title and description. Autosaved versions stay in the list."
                          aria-label={`Delete version ${e.label}`}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            void removeInfo(e);
                          }}
                        >
                          <Icon name="trash" size={13} />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ))}
      {vsCurrent && <CompareDialog slug={slug} entry={vsCurrent} latest={latest} onRestore={onRestore} onClose={() => setVsCurrent(undefined)} />}
      {dialogEl}
    </div>
  );
}

type CompareState = { state: 'loading' } | { state: 'ok'; changes: BoardChange[] } | { state: 'error'; message: string };

/** Before/After thumbnails for boards changed between `pair.before` and `pair.after`. */
function ComparePanel({ slug, pair }: { slug: string; pair: { before?: number; after: number } }) {
  const [st, setSt] = useState<CompareState>({ state: 'loading' });
  useEffect(() => {
    let live = true;
    setSt({ state: 'loading' });
    const before: Promise<LakarDocument | undefined> = pair.before !== undefined ? api.getRevision(slug, pair.before) : Promise.resolve(undefined);
    Promise.all([before, api.getRevision(slug, pair.after)]).then(
      ([b, a]) => live && setSt({ state: 'ok', changes: changedBoards(b, a) }),
      (e) => live && setSt({ state: 'error', message: errorText(e) }),
    );
    return () => {
      live = false;
    };
  }, [slug, pair.before, pair.after]);

  if (st.state === 'loading')
    return (
      <div className="history-compare muted">
        <div className="spinner small" /> Comparing…
      </div>
    );
  if (st.state === 'error') return <div className="history-compare muted">{st.message}</div>;
  if (st.changes.length === 0) return <div className="history-compare muted">No board changed in this version.</div>;
  const shown = st.changes.slice(0, COMPARE_MAX);
  return (
    <div className="history-compare">
      {shown.map((c) => (
        <div key={c.id} className="compare-board">
          {st.changes.length > 1 && <div className="compare-name">{c.name}</div>}
          <div className="compare-pair">
            <figure>
              <Thumb slug={slug} rev={pair.before} boardId={c.id} empty={pair.before === undefined ? 'No earlier snapshot' : c.change === 'added' ? 'New board' : undefined} />
              <figcaption>Before</figcaption>
            </figure>
            <figure>
              <Thumb slug={slug} rev={pair.after} boardId={c.id} empty={c.change === 'removed' ? 'Removed' : undefined} />
              <figcaption>After</figcaption>
            </figure>
          </div>
        </div>
      ))}
      {st.changes.length > shown.length && <div className="compare-more">+{st.changes.length - shown.length} more boards changed</div>}
    </div>
  );
}

function Thumb({ slug, rev, boardId, empty }: { slug: string; rev: number | undefined; boardId: string; empty?: string | undefined }) {
  const [st, setSt] = useState<{ url?: string; error?: string }>({});
  useEffect(() => {
    if (empty !== undefined || rev === undefined) return;
    let live = true;
    setSt({});
    api.revScreenshot(slug, rev, boardId).then(
      (s) => live && setSt({ url: s.url }),
      (e) => live && setSt({ error: errorText(e) }),
    );
    return () => {
      live = false;
    };
  }, [slug, rev, boardId, empty]);
  if (empty !== undefined || rev === undefined) return <div className="compare-thumb empty">{empty ?? 'No snapshot'}</div>;
  if (st.url) return <img className="compare-thumb" src={st.url} alt="" draggable={false} />;
  if (st.error)
    return (
      <div className="compare-thumb empty" title={st.error}>
        <Icon name="alert" size={14} />
      </div>
    );
  return <div className="compare-thumb skeleton" />;
}

