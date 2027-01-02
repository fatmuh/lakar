// Token ↔ CSS in the Theme panel (code epic story 5, design 09): "Copy tokens" popover (w6iQk/SpvBC) copies
// `tokens.css` or `theme.css` identical to the Export code output (@lakar/codegen), and the "Import CSS
// variables" dialog (wvCMu/ngHGS) previews then commits tokens from the codebase stylesheet (cssImport.ts).
import { useEffect, useMemo, useRef, useState } from 'react';
import { tailwindThemeCss, tokensCss } from '@lakar/codegen';
import type { DocOp, LakarDocument } from '@lakar/schema';
import { highlight, formatBytes, TOK_CLASS, type Tok } from './codeExport';
import { copyText } from './Connections';
import { CSS_IMPORT_MAX_CHARS, importPlan, SKIPPED_BANNER_MAX, tokenVarHint, type ImportPlan, type ImportRow } from './cssImport';
import { DTCG_IMPORT_MAX_CHARS, dtcgImportPlan, type DtcgImportRow } from './dtcgImport';
import { Icon } from './icons';
import { Modal } from './NewFileDialog';
import { modeLabel } from './themeModel';

/** Highlighted code lines (no line numbers) for small snippets. */
function Snippet({ path, text, className = '', marked }: { path: string; text: string; className?: string; marked?: ReadonlySet<number> }) {
  const lines = useMemo(() => highlight(path, text), [path, text]);
  return (
    <pre className={`code-snippet ${className}`}>
      {lines.map((toks: Tok[], i) => (
        <div key={i} className={marked?.has(i + 1) ? 'skipped' : undefined}>
          {toks.length === 0
            ? '\u00a0'
            : toks.map((t, j) =>
                TOK_CLASS[t.kind] ? (
                  <span key={j} className={TOK_CLASS[t.kind]}>
                    {t.text}
                  </span>
                ) : (
                  t.text
                ),
              )}
        </div>
      ))}
    </pre>
  );
}

const modeCount = (doc: LakarDocument) => (doc.tokenModes ?? []).length;
const tokensMeta = (doc: LakarDocument) => {
  const n = Object.keys(doc.tokens ?? {}).length;
  const m = modeCount(doc);
  return `${n} ${n === 1 ? 'token' : 'tokens'}${m ? ` · ${m} ${m === 1 ? 'mode' : 'modes'}` : ''}`;
};

/** Copy tokens popover: CSS variables (`tokens.css`) or Tailwind theme (`theme.css`) format. */
export function CopyTokensPopover({ doc, onClose }: { doc: LakarDocument; onClose: () => void }) {
  const [format, setFormat] = useState<'css' | 'tailwind'>('css');
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const text = format === 'css' ? tokensCss(doc) : tailwindThemeCss(doc);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (!ref.current?.contains(t) && !t.closest('.theme-copy-btn')) onClose();
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [onClose]);
  const copy = async () => {
    try {
      await copyText(text);
      setFailed(false);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setFailed(true);
    }
  };
  return (
    <div ref={ref} className="tokens-pop" role="dialog" aria-label="Copy tokens">
      <div className="tokens-pop-head">
        <strong>Copy tokens</strong>
        <small>{tokensMeta(doc)}</small>
      </div>
      <div className="segmented" role="radiogroup" aria-label="Format">
        {(
          [
            ['css', 'CSS variables'],
            ['tailwind', 'Tailwind theme'],
          ] as const
        ).map(([f, label]) => (
          <button key={f} type="button" role="radio" aria-checked={format === f} className={`segment${format === f ? ' active' : ''}`} onClick={() => setFormat(f)}>
            {label}
          </button>
        ))}
      </div>
      <Snippet path={format === 'css' ? 'tokens.css' : 'theme.css'} text={text} className="tokens-pop-code" />
      <div className="tokens-pop-foot">
        <small className={failed ? 'danger' : undefined}>{failed ? 'Clipboard is not available.' : tokenVarHint(doc)}</small>
        <button type="button" className="btn primary small" onClick={() => void copy()}>
          <Icon name={copied ? 'check' : 'copy'} size={13} />
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );
}

const isColor = (v: string | number) => typeof v === 'string' && /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/.test(v);
const STATUS_LABEL: Record<ImportRow['status'], string> = { new: 'New', update: 'Update', skipped: 'Skipped' };

/**
 * Import CSS variables dialog. The preview is computed from the current document; Import → `onImport(build)` with an op
 * builder the caller runs on the latest document, one ops request = one rev. `onImport` returns an error message
 * (or undefined on success): the dialog closes only after the commit succeeds, errors show in the footer.
 */
/** Parse delay after paste/typing (design o5ewg spec note 2); a file is read once when picked/dropped. */
export const CSS_PARSE_DEBOUNCE_MS = 150;

export function ImportCssDialog({
  doc,
  editable,
  onImport,
  onClose,
  initialCss = '',
}: {
  doc: LakarDocument;
  editable: boolean;
  /** `counts` (optional, additive): import summary for the result toast in Viewer. */
  onImport: (build: (d: LakarDocument) => { ops: DocOp[]; label: string; counts?: ImportPlan['counts']; css?: string } | { error: string }) => Promise<string | undefined>;
  onClose: () => void;
  /** Initial CSS of the Paste tab (the import toast's Details action reopens the same summary). */
  initialCss?: string;
}) {
  const [source, setSource] = useState<'paste' | 'file'>('paste');
  const [pasted, setPasted] = useState(initialCss);
  // Parsed text: typing/paste is parsed after a short delay so a large stylesheet is not parsed per keystroke.
  const [parsed, setParsed] = useState(initialCss);
  useEffect(() => {
    if (parsed === pasted) return;
    const t = setTimeout(() => setParsed(pasted), CSS_PARSE_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [pasted, parsed]);
  const [file, setFile] = useState<{ name: string; size: number; text: string } | undefined>(undefined);
  const [fileError, setFileError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [commitError, setCommitError] = useState<string | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const css = source === 'paste' ? parsed : (file?.text ?? '');
  const plan = useMemo(() => importPlan(doc, css), [doc, css]);
  const waiting = !(source === 'paste' ? pasted : (file?.text ?? '')).trim();
  const nothing = !plan.notCss && !plan.ops.length && plan.counts.skipped > 0;
  const n = plan.counts.new + plan.counts.update;
  const columns = plan.modes.length ? plan.modes : [undefined];
  const grid = { gridTemplateColumns: `minmax(140px, 190px) minmax(120px, 1fr) 80px repeat(${columns.length}, 84px) 72px` };
  const skippedNotes = plan.rows.filter((r): r is Extract<ImportRow, { status: 'skipped' }> => r.status === 'skipped');

  const pick = async (f: File | undefined) => {
    if (!f) return;
    // The character limit is checked before reading: UTF-8 ≤ 4 bytes per character.
    if (f.size > CSS_IMPORT_MAX_CHARS * 4) {
      setFile(undefined);
      setFileError(`${f.name} is larger than ${CSS_IMPORT_MAX_CHARS / 1024} KB. Import it in parts.`);
      return;
    }
    try {
      setFile({ name: f.name, size: f.size, text: await f.text() });
      setFileError(undefined);
    } catch {
      setFileError(`Could not read ${f.name}.`);
    }
  };
  const submit = async () => {
    if (!n || !editable || busy) return;
    setBusy(true);
    setCommitError(undefined);
    const error = await onImport((d) => {
      const p = importPlan(d, css);
      return p.ops.length ? { ops: p.ops, label: p.label, counts: p.counts, css } : { error: p.error ?? 'No CSS variables to import.' };
    });
    setBusy(false);
    if (error) setCommitError(error);
    else onClose();
  };

  return (
    <Modal label="Import CSS variables" onClose={onClose} className="css-import-dialog">
      <header className="code-header">
        <Icon name="fileDown" size={16} />
        <div className="code-titles">
          <h2>Import CSS variables</h2>
          <span>Create typed tokens from a stylesheet in your codebase. Nothing changes until you import.</span>
        </div>
        <span className="code-spacer" />
        <button type="button" className="dp-icon-btn boxed" aria-label="Close" title="Close" onClick={onClose}>
          <Icon name="x" size={14} />
        </button>
      </header>
      <div
        className={`code-body${dragging ? ' drag-over' : ''}`}
        onDragOver={(e) => {
          if (![...e.dataTransfer.types].includes('Files')) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          if (!dragging) setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(e) => {
          const f = e.dataTransfer.files?.[0];
          setDragging(false);
          if (!f) return;
          e.preventDefault();
          setSource('file');
          void pick(f);
        }}
      >
        {dragging && (
          <div className="css-import-drop" aria-hidden="true">
            <Icon name="fileDown" size={18} />
            Drop the .css file to read it
          </div>
        )}
        <div className="css-import-source">
          <div className="segmented" role="radiogroup" aria-label="Source">
            {(
              [
                ['paste', 'Paste CSS', 'clipboard'],
                ['file', 'Choose file', 'file'],
              ] as const
            ).map(([s, label, icon]) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={source === s}
                className={`segment${source === s ? ' active' : ''}`}
                onClick={() => {
                  setSource(s);
                  if (s === 'file' && !file) input.current?.click();
                }}
              >
                <Icon name={icon} size={13} />
                {label}
              </button>
            ))}
          </div>
          <input
            ref={input}
            type="file"
            accept=".css,text/css"
            hidden
            onChange={(e) => {
              void pick(e.currentTarget.files?.[0]);
              // Clear it so picking the same file again (after editing it) still fires onChange.
              e.currentTarget.value = '';
            }}
          />
          {source === 'paste' ? (
            <textarea
              className="css-import-text mono"
              value={pasted}
              spellCheck={false}
              aria-label="CSS"
              placeholder={':root {\n  --colors-bg: #ffffff;\n}\n[data-theme="dark"] {\n  --colors-bg: #0f0f0f;\n}'}
              onChange={(e) => setPasted(e.currentTarget.value)}
              data-autofocus=""
            />
          ) : (
            <>
              <button type="button" className="css-import-chip" onClick={() => input.current?.click()}>
                <Icon name="fileType" size={13} />
                <span className="mono">{file?.name ?? 'Choose a .css file'}</span>
                {file && <small>{formatBytes(file.size)}</small>}
              </button>
              {fileError && (
                <small className="danger" role="alert">
                  {fileError}
                </small>
              )}
              {file && file.text.length <= CSS_IMPORT_MAX_CHARS && <Snippet path="source.css" text={file.text} className="css-import-code" marked={skippedLines(plan.rows)} />}
            </>
          )}
        </div>
        <div className="css-import-preview">
          {plan.selectors.length > 0 && (
            <div className="css-import-modes">
              <span className="field-label">Modes</span>
              {plan.selectors.map((s) => (
                <div key={s.selector} className="css-import-mode">
                  <span className="css-import-sel mono">{s.selector}</span>
                  <Icon name="arrowRight" size={13} />
                  <span className="css-import-target">
                    <small>Mode</small>
                    {s.mode}
                    {s.isDefault ? ' · default' : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="css-import-table" role="table" aria-label="Tokens to import">
            <div className="css-import-row head" role="row" style={grid}>
              <span role="columnheader">Variable</span>
              <span role="columnheader">Token</span>
              <span role="columnheader">Type</span>
              {columns.map((m) => (
                <span key={m ?? '__value'} role="columnheader">
                  {m ? modeLabel(m) : 'Value'}
                </span>
              ))}
              <span role="columnheader">Status</span>
            </div>
            {plan.rows.length === 0 && !plan.notCss && waiting && (
              <div className="css-import-empty css-import-hint">
                <Icon name="fileDown" size={18} />
                <strong>Paste a stylesheet or drop a .css file</strong>
                <span>Variables are read from :root and [data-theme="…"] blocks. Each [data-theme] becomes a mode.</span>
                <small>⌘V / Ctrl+V pastes · max {CSS_IMPORT_MAX_CHARS / 1024} KB</small>
              </div>
            )}
            {plan.rows.length === 0 && !plan.notCss && !waiting && <div className="css-import-empty">{plan.error ?? 'Paste a stylesheet or choose a .css file to preview its tokens.'}</div>}
            {plan.notCss && (
              <div className="css-import-banner" role="alert">
                <Icon name="alert" size={14} />
                <div>
                  <strong>This doesn't look like CSS</strong>
                  <span>Paste rules like :root {'{'} --brand: #3b82f6; {'}'} — JSON variables go through Theme actions → Import variables (.json).</span>
                </div>
              </div>
            )}
            {nothing && <SkippedBanner rows={skippedNotes} />}
            {!nothing && plan.rows.map((r, i) => (
              <div key={`${r.variable}-${i}`} className={`css-import-row ${r.status}`} role="row" style={grid}>
                <span className="mono var" role="cell" title={r.variable}>
                  {r.variable}
                </span>
                <span className="mono" role="cell">
                  {r.status === 'skipped' ? '—' : r.token}
                </span>
                <span role="cell">{r.status === 'skipped' ? '—' : r.type}</span>
                {columns.map((m, j) => {
                  const v = r.status === 'skipped' ? undefined : r.values[j];
                  return (
                    <span key={m ?? '__value'} className={`mono${v?.inherited ? ' inherited' : ''}`} role="cell">
                      {v && isColor(v.value) && <i className="css-import-swatch" style={{ background: String(v.value) }} />}
                      {v ? String(v.value) : '—'}
                    </span>
                  );
                })}
                <span role="cell">
                  <span className={`css-import-status ${r.status}`}>{STATUS_LABEL[r.status]}</span>
                </span>
              </div>
            ))}
            {skippedNotes.length > 0 && !nothing && (
              <div className="css-import-note">
                <Icon name="alert" size={13} />
                <span>
                  {skippedNotes.map((s) => `${s.variable}: ${s.detail}`).join(' ')} Existing tokens with the same name are updated; their layers keep the reference.
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
      <footer className="code-footer">
        {waiting ? (
          <span className="css-import-stat muted">Waiting for CSS</span>
        ) : plan.notCss ? (
          <span className="css-import-stat">
            <i className="dot warning" />0 tokens
          </span>
        ) : (
          <>
            <span className="css-import-stat">
              <i className="dot success" />
              {plan.counts.new} new
            </span>
            <span className="css-import-stat">
              <i className="dot accent" />
              {plan.counts.update} update
            </span>
            <span className="css-import-stat">
              <i className="dot warning" />
              {plan.counts.skipped} skipped
            </span>
          </>
        )}
        {(commitError ?? (plan.rows.length > 0 && !nothing ? plan.error : undefined)) && (
          <small className="danger" role="alert">
            {commitError ?? plan.error}
          </small>
        )}
        <span className="code-spacer" />
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        {editable && (
          <button type="button" className="btn primary" disabled={!n || busy} onClick={() => void submit()}>
            <Icon name="fileDown" size={14} />
            {n ? `Import ${n} ${n === 1 ? 'token' : 'tokens'}` : 'Import'}
          </button>
        )}
      </footer>
    </Modal>
  );
}

type SkippedRow = Extract<ImportRow, { status: 'skipped' }>;

/** Skipped source line numbers (markers in the file code panel). */
const skippedLines = (rows: readonly ImportRow[]): ReadonlySet<number> =>
  new Set(rows.flatMap((r) => (r.status === 'skipped' && r.line !== undefined ? [r.line] : [])));

/**
 * "Nothing to import" banner (design o5ewg card 3): the CSS was read but every entry was skipped (`parseCssVariables` →
 * 0 tokens, n skipped). At most `SKIPPED_BANNER_MAX` sources with their reasons, the rest "+n more".
 */
function SkippedBanner({ rows }: { rows: readonly SkippedRow[] }) {
  const shown = rows.slice(0, SKIPPED_BANNER_MAX);
  return (
    <div className="css-import-banner" role="alert">
      <Icon name="alert" size={14} />
      <div>
        <strong>
          Nothing to import — {rows.length} {rows.length === 1 ? 'entry' : 'entries'} skipped
        </strong>
        <ul className="css-import-skips">
          {shown.map((r, i) => (
            <li key={`${r.variable}-${i}`}>
              <span className="mono">
                {r.line !== undefined ? `line ${r.line} · ` : ''}
                {r.variable}
              </span>
              <span>{r.detail}</span>
            </li>
          ))}
        </ul>
        {rows.length > shown.length && <small>+{rows.length - shown.length} more</small>}
      </div>
    </div>
  );
}

const DTCG_STATUS_LABEL: Record<DtcgImportRow['status'], string> = { new: 'New', update: 'Update', unsupported: 'Unsupported' };

/**
 * Import DTCG tokens dialog (Section 11). Same as `ImportCssDialog`: the preview is computed from the current document and
 * `onImport` commits one set of ops (setTokenModes + setTokens) on the latest document → one rev, undoable.
 */
export function ImportDtcgDialog({
  doc,
  editable,
  onImport,
  onClose,
}: {
  doc: LakarDocument;
  editable: boolean;
  onImport: (build: (d: LakarDocument) => { ops: DocOp[]; label: string } | { error: string }) => Promise<string | undefined>;
  onClose: () => void;
}) {
  const [source, setSource] = useState<'paste' | 'file'>('paste');
  const [pasted, setPasted] = useState('');
  const [file, setFile] = useState<{ name: string; size: number; text: string } | undefined>(undefined);
  const [fileError, setFileError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [commitError, setCommitError] = useState<string | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  const json = source === 'paste' ? pasted : (file?.text ?? '');
  const plan = useMemo(() => dtcgImportPlan(doc, json), [doc, json]);
  const n = plan.counts.new + plan.counts.update;
  const columns = plan.modes.length ? plan.modes : [undefined];
  const grid = { gridTemplateColumns: `minmax(140px, 210px) 96px 88px repeat(${columns.length}, 84px) 92px` };
  const skippedNotes = plan.rows.filter((r): r is Extract<DtcgImportRow, { status: 'unsupported' }> => r.status === 'unsupported');

  const pick = async (f: File | undefined) => {
    if (!f) return;
    // The character limit is checked before reading: UTF-8 ≤ 4 bytes per character.
    if (f.size > DTCG_IMPORT_MAX_CHARS * 4) {
      setFile(undefined);
      setFileError(`${f.name} is larger than ${DTCG_IMPORT_MAX_CHARS / 1024} KB. Import it in parts.`);
      return;
    }
    try {
      setFile({ name: f.name, size: f.size, text: await f.text() });
      setFileError(undefined);
    } catch {
      setFileError(`Could not read ${f.name}.`);
    }
  };
  const submit = async () => {
    if (!n || !editable || busy) return;
    setBusy(true);
    setCommitError(undefined);
    const error = await onImport((d) => {
      const p = dtcgImportPlan(d, json);
      return p.ops.length ? { ops: p.ops, label: p.label } : { error: p.error ?? 'No DTCG tokens to import.' };
    });
    setBusy(false);
    if (error) setCommitError(error);
    else onClose();
  };

  return (
    <Modal label="Import variables" onClose={onClose} className="css-import-dialog dtcg-import-dialog">
      <header className="code-header">
        <Icon name="fileDown" size={16} />
        <div className="code-titles">
          <h2>Import variables (JSON)</h2>
          <span>Bring design tokens from a W3C DTCG JSON file. Nothing changes until you import.</span>
        </div>
        <span className="code-spacer" />
        <button type="button" className="dp-icon-btn boxed" aria-label="Close" title="Close" onClick={onClose}>
          <Icon name="x" size={14} />
        </button>
      </header>
      <div className="code-body">
        <div className="css-import-source">
          <div className="segmented" role="radiogroup" aria-label="Source">
            {(
              [
                ['paste', 'Paste JSON', 'clipboard'],
                ['file', 'Choose file', 'file'],
              ] as const
            ).map(([s, label, icon]) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={source === s}
                className={`segment${source === s ? ' active' : ''}`}
                onClick={() => {
                  setSource(s);
                  if (s === 'file' && !file) input.current?.click();
                }}
              >
                <Icon name={icon} size={13} />
                {label}
              </button>
            ))}
          </div>
          <input
            ref={input}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              void pick(e.currentTarget.files?.[0]);
              e.currentTarget.value = '';
            }}
          />
          {source === 'paste' ? (
            <textarea
              className="css-import-text mono"
              value={pasted}
              spellCheck={false}
              aria-label="DTCG JSON"
              placeholder={'{\n  "colors": {\n    "bg": {\n      "$type": "color",\n      "$value": "#FFFFFF"\n    }\n  }\n}'}
              onChange={(e) => setPasted(e.currentTarget.value)}
              data-autofocus=""
            />
          ) : (
            <>
              <button type="button" className="css-import-chip" onClick={() => input.current?.click()}>
                <Icon name="fileCode" size={13} />
                <span className="mono">{file?.name ?? 'Choose a .json file'}</span>
                {file && <small>{formatBytes(file.size)}</small>}
              </button>
              {fileError && (
                <small className="danger" role="alert">
                  {fileError}
                </small>
              )}
              {file && file.text.length <= DTCG_IMPORT_MAX_CHARS && <Snippet path="tokens.json" text={file.text} className="css-import-code" />}
            </>
          )}
        </div>
        <div className="css-import-preview">
          {plan.modes.length > 0 && (
            <div className="css-import-modes">
              <span className="field-label">Modes</span>
              {plan.modes.map((m, i) => (
                <div key={m} className="css-import-mode">
                  <span className="css-import-sel mono">$extensions.mode</span>
                  <Icon name="arrowRight" size={13} />
                  <span className="css-import-target">
                    <small>Mode</small>
                    {modeLabel(m)}
                    {i === 0 ? ' · default' : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="css-import-table" role="table" aria-label="Tokens to import">
            <div className="css-import-row head" role="row" style={grid}>
              <span role="columnheader">Path</span>
              <span role="columnheader">Alias</span>
              <span role="columnheader">Type</span>
              {columns.map((m) => (
                <span key={m ?? '__value'} role="columnheader">
                  {m ? modeLabel(m) : 'Value'}
                </span>
              ))}
              <span role="columnheader">Status</span>
            </div>
            {plan.rows.length === 0 && <div className="css-import-empty">{plan.error ?? 'Paste DTCG JSON or choose a .json file to preview its tokens.'}</div>}
            {plan.rows.map((r, i) => (
              <div key={`${r.path}-${i}`} className={`css-import-row ${r.status}`} role="row" style={grid}>
                <span className="mono var" role="cell" title={r.path}>
                  {r.path}
                </span>
                <span className="mono" role="cell">
                  {r.status === 'unsupported' ? '—' : (r.alias ?? '—')}
                </span>
                <span role="cell">{r.status === 'unsupported' ? '—' : r.type}</span>
                {columns.map((m, j) => {
                  const v = r.status === 'unsupported' ? undefined : r.values[j];
                  return (
                    <span key={m ?? '__value'} className={`mono${v?.inherited ? ' inherited' : ''}`} role="cell">
                      {v && isColor(v.value) && <i className="css-import-swatch" style={{ background: String(v.value) }} />}
                      {v ? String(v.value) : '—'}
                    </span>
                  );
                })}
                <span role="cell">
                  <span className={`css-import-status ${r.status}`}>{DTCG_STATUS_LABEL[r.status]}</span>
                </span>
              </div>
            ))}
            {skippedNotes.length > 0 && (
              <div className="css-import-note">
                <Icon name="alert" size={13} />
                <span>
                  {skippedNotes.map((s) => `${s.path}: ${s.detail}`).join(' ')} Existing tokens with the same name are updated; their layers keep the reference.
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
      <footer className="code-footer">
        <span className="css-import-stat">
          <i className="dot success" />
          {plan.counts.new} new
        </span>
        <span className="css-import-stat">
          <i className="dot accent" />
          {plan.counts.update} update
        </span>
        <span className="css-import-stat">
          <i className="dot warning" />
          {plan.counts.skipped} unsupported
        </span>
        {(commitError ?? (plan.rows.length > 0 ? plan.error : undefined)) && (
          <small className="danger" role="alert">
            {commitError ?? plan.error}
          </small>
        )}
        <span className="code-spacer" />
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        {editable && (
          <button type="button" className="btn primary" disabled={!n || busy} onClick={() => void submit()}>
            <Icon name="fileDown" size={14} />
            {n ? `Import ${n} ${n === 1 ? 'token' : 'tokens'}` : 'Import'}
          </button>
        )}
      </footer>
    </Modal>
  );
}
