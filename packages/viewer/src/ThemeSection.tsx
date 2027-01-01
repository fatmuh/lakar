// "Theme" section in the Design tab (spec-viewer-merged-design-tab, design viewer-panel-redesign.pen): replaces the
// floating ThemePanel + Theme button in the top bar. Collapsible header with a `<count> · <mode>` summary; content: active
// mode switch, filter, one collapsible group per token type (row: swatch/name + active mode value + delete), and a
// "⋯" menu (Import CSS/DTCG, Copy tokens as CSS, Export/Copy DTCG JSON, add/rename mode).
// Each action = one ops request through Viewer's `onCommit` (History + per window undo, AD-7/AD-8); op builders are in
// themeModel.ts (pure). Edits queue until the previous commit's rev is shown (same queue as the old ThemePanel).
import { Select } from './Select';
import { ColorPicker } from './ColorPicker';
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { TOKEN_TYPES, type DocOp, type LakarDocument, type TokenType } from '@lakar/schema';
import { dtcgTokensJson, tokensCss } from '@lakar/codegen';
import type { ToastState } from './AddLayer';
import { copyText } from './Connections';
import { copiedTokensLabel } from './cssImport';
import { withHex } from './designValues';
import { Icon } from './icons';
import { CopyTokensPopover } from './TokensCss';
import { VariablesModal } from './VariablesModal';
import {
  addModeOps,
  addTokenOps,
  cellOf,
  deleteTokenOps,
  modeIcon,
  modeLabel,
  newTokenName,
  readThemeMode,
  renameModeOps,
  renameTokenOps,
  setCellOps,
  tokenGroups,
  TYPE_META,
  usageCounts,
  type Built,
  type ThemeDoc,
  type TokenDefLike,
} from './themeModel';
import type { DesignTarget } from './designModel';

type Commit = (ops: DocOp[], description: string) => Promise<boolean>;
/** Time limit for the previous commit's rev before the queue continues (document failed to reload). */
const PENDING_MAX_MS = 3000;
/** Row limit per type before "Show N more" (design: the Color group shows a part). */
const ROW_CAP = 6;

/**
 * Commit queue: `run(build)` builds ops from the latest document when its turn comes (after the previous commit's rev
 * is shown). A build that now fails or changes nothing is skipped; a failed commit drops the queue.
 */
export function useCommitQueue(doc: ThemeDoc, rev: number, editable: boolean, onCommit: Commit) {
  const live = useRef({ doc, rev, editable, onCommit });
  live.current = { doc, rev, editable, onCommit };
  const queue = useRef<((d: ThemeDoc) => Built)[]>([]);
  const pending = useRef<{ rev: number; timer: ReturnType<typeof setTimeout> } | undefined>(undefined);
  const flush = useRef(() => {});
  flush.current = () => {
    if (pending.current) return;
    for (let job = queue.current.shift(); job; job = queue.current.shift()) {
      const cur = live.current;
      if (!cur.editable) {
        queue.current = [];
        return;
      }
      const built = job(cur.doc);
      if ('error' in built || built.ops.length === 0) continue;
      const timer = setTimeout(() => {
        if (pending.current?.timer !== timer) return;
        pending.current = undefined;
        flush.current();
      }, PENDING_MAX_MS);
      pending.current = { rev: cur.rev, timer };
      void cur.onCommit(built.ops, built.label).then((ok) => {
        if (ok || pending.current?.timer !== timer) return;
        clearTimeout(timer);
        pending.current = undefined;
        queue.current = [];
      });
      return;
    }
  };
  useEffect(() => {
    const p = pending.current;
    if (!p || p.rev === rev) return;
    clearTimeout(p.timer);
    pending.current = undefined;
    flush.current();
  }, [rev]);
  useEffect(() => () => clearTimeout(pending.current?.timer), []);
  return (build: (d: ThemeDoc) => Built) => {
    if (!live.current.editable) return;
    queue.current.push(build);
    flush.current();
  };
}

/** Validate immediately against the shown document: error → string (input stays open), valid → queue, undefined. */
type Submit = (text: string) => string | undefined;

/** Cell/name input: Enter commits (error → stays open), blur commits, Escape cancels. */
export function CellInput({
  initial,
  placeholder,
  label,
  onSubmit,
  onClose,
  className,
  invalid,
  submitUnchanged,
}: {
  initial: string;
  placeholder?: string;
  label: string;
  onSubmit: Submit;
  onClose: () => void;
  className?: string;
  invalid?: boolean;
  submitUnchanged?: boolean;
}) {
  const [text, setText] = useState(initial);
  const done = useRef(false);
  const finish = (commit: boolean, keepOnError: boolean) => {
    if (done.current) return;
    if (commit && (text !== initial || (submitUnchanged && keepOnError))) {
      const err = onSubmit(text);
      if (err && keepOnError) return;
    }
    done.current = true;
    onClose();
  };
  return (
    <input
      className={`theme-input${invalid ? ' invalid' : ''}${className ? ` ${className}` : ''}`}
      value={text}
      placeholder={placeholder}
      aria-label={label}
      spellCheck={false}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setText(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(true, true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(false, false);
        }
      }}
      onBlur={() => finish(true, false)}
    />
  );
}

/** Token color swatch: custom color picker to the left of the sidebar (commits on each finished move / when the pointer leaves the picker). */
export function TokenSwatch({ color, disabled, label, onPick }: { color: string; disabled: boolean; label: string; onPick: (hex: string) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const pick = useRef(onPick);
  pick.current = onPick;
  const hex = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color) ? color : undefined;
  return (
    <>
      <button ref={ref} type="button" className={`dp-swatch${disabled ? ' disabled' : ''}`} title={label} aria-label={label} aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => setOpen((o) => !o)}>
        <i style={{ background: color }} />
      </button>
      {open && ref.current && <ColorPicker anchor={ref.current} value={hex} label={label} onChange={(h) => pick.current(h)} onClose={() => setOpen(false)} />}
    </>
  );
}

type Editing =
  | { kind: 'cell'; name: string }
  | { kind: 'name'; name: string }
  | { kind: 'mode'; mode: string | undefined }
  | { kind: 'draft'; type: TokenType; name: string }
  | undefined;

/**
 * Theme section (design: header `› Theme · 48 · Dark`, expanded: mode switch + filter + groups per type + Import footer).
 * `onImportCss`/`onImportDtcg` open Viewer owned dialogs (modal portalled to body; `.canvas-overlay-ui` is checked in the DOM).
 */
export function ThemeSection({
  doc,
  rev,
  editable,
  onCommit,
  boardTheme,
  onImportCss,
  onImportDtcg,
  importOpen = false,
  onToast,
}: {
  doc: LakarDocument;
  rev: number;
  editable: boolean;
  onCommit: Commit;
  /**
   * "Board theme" (design badge 7, spec-design-panel-figma): theme mode of the selected board — sun/moon segmented control +
   * helper; written through the caller's `onPick` (one commit). undefined = the selection is not a board.
   */
  boardTheme?: { targets: readonly DesignTarget[]; modes: readonly string[]; onPick: (mode: string) => void } | undefined;
  onImportCss?: (() => void) | undefined;
  onImportDtcg?: (() => void) | undefined;
  importOpen?: boolean;
  /** Header action result toast (design o5ewg card 5): Copy tokens as CSS success/failure. Without it → Copy tokens popover. */
  onToast?: ((toast: ToastState) => void) | undefined;
}) {
  const head = doc as unknown as ThemeDoc;
  const tokens = head.tokens ?? {};
  const modes = head.tokenModes ?? [];
  const run = useCommitQueue(head, rev, editable, onCommit);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<string | undefined>(modes[0]);
  const active = modes.includes(mode ?? '') ? mode : modes[0];
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState<Editing>(undefined);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [expandedRows, setExpandedRows] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirm, setConfirm] = useState<string | undefined>(undefined);
  const [copyOpen, setCopyOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [copiedDtcg, setCopiedDtcg] = useState(false);
  /** Variables manager (Figma-like Collections/Groups) — modal portalled to body. */
  const [varsOpen, setVarsOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const usage = useMemo(() => usageCounts(head), [head]);
  const count = Object.keys(tokens).length;

  // A click outside the menu/confirm closes it.
  useEffect(() => {
    if (!menu && !confirm) return;
    const onDown = (e: PointerEvent) => {
      const el = e.target as HTMLElement;
      if (menu && !el.closest('.theme-menu-wrap')) setMenu(false);
      if (confirm && !el.closest('.theme-confirm')) setConfirm(undefined);
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [menu, confirm]);
  // Escape inside the section: close the popover (inputs handle it themselves; import dialogs have their own Escape).
  useEffect(() => {
    if (importOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const t = e.target;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t instanceof HTMLElement && t.getAttribute('role') === 'combobox')) return;
      const el = root.current;
      if (!el || !(t instanceof Node) || (t !== document.body && !el.contains(t))) return;
      e.stopPropagation();
      if (confirm) setConfirm(undefined);
      else if (menu) setMenu(false);
      else if (copyOpen) setCopyOpen(false);
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [confirm, copyOpen, menu, importOpen]);
  // Read only (offline): close all edits.
  useEffect(() => {
    if (editable) return;
    setEditing(undefined);
    setConfirm(undefined);
    setMenu(false);
  }, [editable]);

  const startEdit = (e: NonNullable<Editing>) => {
    setError(undefined);
    setEditing(e);
  };
  const submit = (build: (d: ThemeDoc) => Built): string | undefined => {
    const now = build(head);
    if ('error' in now) {
      setError(now.error);
      return now.error;
    }
    setError(undefined);
    if (now.ops.length) run(build);
    return undefined;
  };
  const startDraft = (type: TokenType) => {
    if (!editable) return;
    setEditing(undefined);
    setFilter('');
    setFolded((f) => {
      const n = new Set(f);
      n.delete(type);
      return n;
    });
    setEditing({ kind: 'draft', type, name: newTokenName(tokens, type) });
    setError(undefined);
  };

  /** Token value cell for the active mode: color → swatch + hex, others → format button; inherits the default mode → `= …`. */
  const valueCell = (name: string, def: TokenDefLike): ReactNode => {
    const cell = cellOf(def, active, modes);
    const colLabel = active ? modeLabel(active) : 'Value';
    const isEditing = editing?.kind === 'cell' && editing.name === name;
    if (isEditing) {
      return (
        <CellInput
          label={`${name} ${colLabel}`}
          initial={TYPE_META[def.type].format(cell.value)}
          onSubmit={(t) => void submit((d) => setCellOps(d.tokens, name, active, t, d.tokenModes))}
          onClose={() => setEditing(undefined)}
        />
      );
    }
    const openEdit = () => editable && startEdit({ kind: 'cell', name });
    if (cell.inherited) {
      return (
        <button type="button" className="theme-inherited" disabled={!editable} title={`Uses the ${modeLabel(modes[0] ?? '')} value. Click to set a ${colLabel} value.`} onClick={openEdit}>
          = {modeLabel(modes[0] ?? '')}
        </button>
      );
    }
    if (def.type === 'color') {
      const color = String(cell.value);
      return (
        <>
          <TokenSwatch
            color={color}
            disabled={!editable}
            label={`${name} ${colLabel} color`}
            onPick={(hex) => submit((d) => setCellOps(d.tokens, name, active, withHex(cellOf(d.tokens?.[name] ?? def, active, d.tokenModes).value, hex), d.tokenModes))}
          />
          <button type="button" className="theme-value plain" disabled={!editable} onClick={openEdit} aria-label={`Edit ${name} ${colLabel}`}>
            {TYPE_META[def.type].format(color)}
          </button>
        </>
      );
    }
    return (
      <button type="button" className="theme-value" disabled={!editable} onClick={openEdit} aria-label={`Edit ${name} ${colLabel}`}>
        {TYPE_META[def.type].format(cell.value)}
      </button>
    );
  };

  const confirmUses = confirm ? (usage.get(confirm) ?? 0) : 0;
  // Header summary (design badge 7): token count only ("3 tokens"); the mode is in the Board theme row/body.
  const summary = `${count} ${count === 1 ? 'token' : 'tokens'}`;
  const boardMode = boardTheme ? readThemeMode(boardTheme.targets, boardTheme.modes) : undefined;

  return (
    <div ref={root} className="theme-section">
      <div className="dp-section-head">
        <button type="button" className="dp-section-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="chevronDown" size={11} className={`dp-section-caret${open ? ' open' : ''}`} />
          <span className="dp-section-title">Theme</span>
          <span className="dp-section-summary">{summary}</span>
        </button>
        <span className="theme-menu-wrap">
          <button
            type="button"
            className={`dp-icon-btn boxed${menu ? ' active' : ''}`}
            title="Theme actions"
            aria-label="Theme actions"
            aria-expanded={menu}
            aria-haspopup="menu"
            onClick={() => {
              setCopyOpen(false);
              setMenu((m) => !m);
            }}
          >
            <Icon name="ellipsis" size={14} />
          </button>
          {menu && (
            <div className="theme-menu" role="menu" aria-label="Theme actions">
              {editable && onImportCss && (
                <button type="button" role="menuitem" className="theme-menu-item" onClick={() => { setMenu(false); onImportCss(); }}>
                  Import CSS variables…
                </button>
              )}
              {editable && onImportDtcg && (
                <button type="button" role="menuitem" className="theme-menu-item" onClick={() => { setMenu(false); onImportDtcg(); }}>
                  Import variables (.json)…
                </button>
              )}
              {(onImportCss || onImportDtcg) && <span className="theme-menu-sep" />}
              <button type="button" role="menuitem" className="theme-menu-item" disabled={count === 0} onClick={() => { setMenu(false); setCopyOpen(true); }}>
                Copy tokens as CSS
              </button>
              <button
                type="button"
                role="menuitem"
                className="theme-menu-item"
                disabled={count === 0}
                onClick={() => {
                  setMenu(false);
                  const blob = new Blob([dtcgTokensJson(doc)], { type: 'application/json' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = 'tokens.json';
                  a.click();
                  URL.revokeObjectURL(url);
                }}
              >
                Export DTCG JSON
              </button>
              <button
                type="button"
                role="menuitem"
                className="theme-menu-item"
                disabled={count === 0}
                onClick={() => {
                  setMenu(false);
                  void copyText(dtcgTokensJson(doc))
                    .then(() => {
                      setCopiedDtcg(true);
                      setTimeout(() => setCopiedDtcg(false), 1500);
                    })
                    .catch(() => {});
                }}
              >
                {copiedDtcg ? 'Copied' : 'Copy DTCG JSON'}
              </button>
              {editable && (
                <>
                  <span className="theme-menu-sep" />
                  <button type="button" role="menuitem" className="theme-menu-item" onClick={() => { setMenu(false); startEdit({ kind: 'mode', mode: undefined }); }}>
                    Add mode…
                  </button>
                  {active !== undefined && (
                    <button type="button" role="menuitem" className="theme-menu-item" onClick={() => { setMenu(false); startEdit({ kind: 'mode', mode: active }); }}>
                      Rename {modeLabel(active)}…
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </span>
        {copyOpen && <CopyTokensPopover doc={doc} onClose={() => setCopyOpen(false)} />}
        {varsOpen && <VariablesModal doc={doc} rev={rev} editable={editable} onCommit={onCommit} onToast={onToast} onClose={() => setVarsOpen(false)} />}
      </div>
      {/*
        Theme header actions (design o5ewg card 1): two 28 px secondary buttons, icon 13, gap 8, right aligned. Copy = instant
        (serialize all modes → clipboard → toast); failure → sticky toast with "Show CSS" (Copy tokens popover).
      */}
      <div className="theme-header" role="group" aria-label="Theme tokens as CSS">
        <button type="button" className="theme-header-btn theme-vars-btn" onClick={() => { setMenu(false); setVarsOpen(true); }}>
          <Icon name="variables" size={13} />
          Open variables
        </button>
        {editable && onImportCss && (
          <button type="button" className="theme-header-btn" aria-describedby="theme-import-tip" onClick={() => { setMenu(false); onImportCss(); }}>
            <Icon name="fileDown" size={13} />
            Import CSS variables
            <span id="theme-import-tip" role="tooltip" className="theme-tip">
              Create tokens from a .css file — nothing changes until you import
            </span>
          </button>
        )}
        <button
          type="button"
          className="theme-header-btn theme-copy-btn"
          disabled={count === 0}
          title={count === 0 ? 'No tokens to copy yet' : undefined}
          onClick={() => {
            setMenu(false);
            if (!onToast) {
              setCopyOpen(true);
              return;
            }
            void copyText(tokensCss(doc)).then(
              () => onToast({ message: copiedTokensLabel(doc), kind: 'info', duration: 4000 }),
              () =>
                onToast({
                  message: "Couldn't copy — clipboard access was blocked",
                  kind: 'error',
                  duration: 0,
                  action: { label: 'Show CSS', run: () => setCopyOpen(true) },
                }),
            );
          }}
        >
          <Icon name="copy" size={13} />
          Copy tokens as CSS
        </button>
      </div>
      {/* Board theme (design badge 7): theme mode segmented control of the selected board + helper; always shown while a board is selected. */}
      {boardTheme && (
        <div className="theme-board">
          <div className="dp-row">
            <span className="dp-field-label">Board theme</span>
            {boardTheme.modes.length <= 3 ? (
              <div className="segmented dp-grow" role="radiogroup" aria-label="Board theme">
                {boardTheme.modes.map((m) => (
                  <button key={m} type="button" role="radio" aria-checked={m === boardMode} className={`segment${m === boardMode ? ' active' : ''}`} disabled={!editable} onClick={() => boardTheme.onPick(m)}>
                    <Icon name={modeIcon(m)} size={12} />
                    {modeLabel(m)}
                  </button>
                ))}
              </div>
            ) : (
              <Select
                size="sm"
                className="dp-grow"
                aria-label="Board theme"
                value={boardMode}
                placeholder="Mixed"
                disabled={!editable}
                onChange={(m) => boardTheme.onPick(m)}
                options={boardTheme.modes.map((m) => ({ value: m, label: modeLabel(m), icon: modeIcon(m) }))}
              />
            )}
          </div>
          <span className="dp-helper">Applies to every layer on this board, including instances.</span>
        </div>
      )}
      {open && (
        <div className="theme-section-body">
          {modes.length > 0 && (
            <div className="theme-mode-row">
              {editing?.kind === 'mode' ? (
                <CellInput
                  className="mode"
                  label={editing.mode === undefined ? 'New mode name' : `Rename mode ${modeLabel(editing.mode)}`}
                  initial={editing.mode === undefined ? '' : modeLabel(editing.mode)}
                  placeholder="New mode"
                  onSubmit={(t) =>
                    submit((d) => (editing.mode === undefined ? addModeOps(d, t) : renameModeOps(d, editing.mode as string, t)))
                  }
                  onClose={() => setEditing(undefined)}
                  invalid={error !== undefined}
                />
              ) : modes.length <= 3 ? (
                <div className="segmented" role="radiogroup" aria-label="Token mode">
                  {modes.map((m) => (
                    <button key={m} type="button" role="radio" aria-checked={m === active} className={`segment${m === active ? ' active' : ''}`} onClick={() => setMode(m)}>
                      <Icon name={modeIcon(m)} size={12} />
                      {modeLabel(m)}
                    </button>
                  ))}
                </div>
              ) : (
                <Select size="sm" aria-label="Token mode" value={active} onChange={setMode} options={modes.map((m) => ({ value: m, label: modeLabel(m), icon: modeIcon(m) }))} />
              )}
            </div>
          )}
          <label className="theme-filter">
            <Icon name="search" size={13} />
            <input value={filter} placeholder="Filter tokens" aria-label="Filter tokens" spellCheck={false} onChange={(e) => setFilter(e.currentTarget.value)} />
          </label>
          {TOKEN_TYPES.map((type) => {
            const meta = TYPE_META[type];
            const groups = tokenGroups(tokens, type, filter);
            const rows = groups.flatMap((g) => g.rows);
            const isFolded = folded.has(type);
            const shown = expandedRows.has(type) ? rows : rows.slice(0, ROW_CAP);
            const hidden = rows.length - shown.length;
            return (
              <Fragment key={type}>
                <div className="theme-type-head">
                  <button
                    type="button"
                    className={`theme-type-toggle${isFolded ? ' folded' : ''}`}
                    aria-expanded={!isFolded}
                    onClick={() =>
                      setFolded((f) => {
                        const n = new Set(f);
                        if (!n.delete(type)) n.add(type);
                        return n;
                      })
                    }
                  >
                    <Icon name="chevronDown" size={11} />
                    <span>{meta.label}</span>
                    <span className="theme-type-count">{rows.length}</span>
                  </button>
                  <button type="button" className="theme-icon-btn" title={`New ${meta.label.toLowerCase()} token`} aria-label={`New ${meta.label.toLowerCase()} token`} disabled={!editable} onClick={() => startDraft(type)}>
                    <Icon name="plus" size={13} />
                  </button>
                </div>
                {!isFolded && (
                  <>
                    {rows.length === 0 && editing?.kind !== 'draft' && <div className="theme-empty">{filter ? `No ${meta.label.toLowerCase()} tokens match “${filter}”.` : `No ${meta.label.toLowerCase()} tokens yet.`}</div>}
                    {shown.map(({ name, def }) => (
                      <div key={name} className={`theme-token${confirm === name ? ' selected' : ''}`} data-token={name}>
                        {def.type !== 'color' && <Icon name={meta.icon} size={12} className="theme-name-icon" />}
                        {editing?.kind === 'name' && editing.name === name ? (
                          <CellInput label={`Rename ${name}`} initial={name} onSubmit={(t) => submit((d) => renameTokenOps(d.tokens, name, t))} onClose={() => setEditing(undefined)} invalid={error !== undefined} />
                        ) : (
                          <button type="button" className="theme-name-text" disabled={!editable} title={editable ? 'Rename token' : name} onClick={() => startEdit({ kind: 'name', name })}>
                            {name}
                          </button>
                        )}
                        <span className="theme-spacer" />
                        {valueCell(name, def)}
                        <button
                          type="button"
                          className="theme-icon-btn danger theme-del"
                          title="Delete token"
                          aria-label={`Delete ${name}`}
                          disabled={!editable}
                          onClick={() => setConfirm(name)}
                        >
                          <Icon name="trash" size={13} />
                        </button>
                      </div>
                    ))}
                    {editing?.kind === 'draft' && editing.type === type && (
                      <div className="theme-token draft">
                        {type !== 'color' && <Icon name={meta.icon} size={12} className="theme-name-icon" />}
                        <CellInput
                          label="New token name"
                          initial={editing.name}
                          submitUnchanged
                          onSubmit={(t) => submit((d) => addTokenOps(d.tokens, t, type))}
                          onClose={() => setEditing(undefined)}
                          invalid={error !== undefined}
                        />
                        <span className="theme-spacer" />
                        <span className="theme-value static">{meta.format(meta.initial)}</span>
                      </div>
                    )}
                    {hidden > 0 && (
                      <button type="button" className="theme-more" onClick={() => setExpandedRows((x) => new Set(x).add(type))}>
                        Show {hidden} more
                      </button>
                    )}
                  </>
                )}
              </Fragment>
            );
          })}
          <footer className="theme-footer">
            {error ? (
              <span className="theme-error" role="alert">
                {error}
              </span>
            ) : !editable ? (
              <span className="theme-hint">
                <Icon name="lock" size={12} /> Read only while lakard is offline.
              </span>
            ) : (
              modes.length > 1 && <span className="theme-hint">Empty cells use the default mode value.</span>
            )}
          </footer>
        </div>
      )}
      {confirm && tokens[confirm] && (
        <div className="theme-confirm" role="alertdialog" aria-label={`Delete ${confirm}`}>
          <strong>Delete {confirm}?</strong>
          <p>{confirmUses === 0 ? 'No layers use this token. You can undo this from History.' : `Used by ${confirmUses === 1 ? '1 layer' : `${confirmUses} layers`} — they fall back to a literal value.`}</p>
          <div className="theme-confirm-actions">
            <button type="button" className="btn small" onClick={() => setConfirm(undefined)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn small danger"
              onClick={() => {
                submit((d) => deleteTokenOps(d, confirm));
                setConfirm(undefined);
              }}
            >
              Delete
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
