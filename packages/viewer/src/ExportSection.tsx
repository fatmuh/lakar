// "Export" and "Code" sections in the Design tab (spec-design-panel-figma, design design-panel-figma.pen): Figma-style
// preset rows (scale ▾ + format ▾ + suffix + −, "+" adds a preset). Desktop without a Folder/Name form — file names are built
// automatically from layer name + timestamp; the browser keeps the Name field as a base override, with the timestamp
// still added on Export. Full-width secondary "Export" button, a "Preview" row (thumbnail through PNG export), and the
// Code section (target select + "Export…" button → Export code dialog). Works on the selected layer (single selection);
// no selection → disabled. The FIGMA-ONLY "···" menu (no real action) is omitted.
// Two target modes (spec-viewer-export-download): desktop (`__TAURI__`) opens the OS native directory picker right away,
// then writes to disk through a loop of POST /viewer/docs/:slug/export-file per preset; the browser downloads with one POST
// /viewer/docs/:slug/export-download (zip for several) and `<a download>`.
import { useEffect, useRef, useState } from 'react';
import { api, errorText, type ExportFormat } from './api';
import { Select } from './Select';
import { TARGET_LABEL, type CodegenTarget } from './codeExport';
import { isDesktop, pickDirectory } from './desktop';
import { download } from './ExportPopover';
import { Icon } from './icons';

export type ExportSel = { boardId: string; nodeId: string; name: string };

type Preset = { id: number; scale: 1 | 2; format: ExportFormat; suffix: string };

let presetSeq = 0;
const newPreset = (format: ExportFormat): Preset => ({ id: ++presetSeq, scale: format === 'svg' ? 1 : 2, format, suffix: format === 'svg' ? '' : '@2x' });
const isVideoFormat = (format: ExportFormat) => format === 'mp4' || format === 'webm';

const slugifyName = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'export';

/** Compact local timestamp for automatic file names: `YYYYMMDD-HHmmss`. */
const compactTimestamp = (at: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${String(at.getFullYear()).padStart(4, '0')}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
};

/** Base name shared by all presets of one Export click. */
const exportBaseName = (baseName: string, at: Date) => `${baseName}-${compactTimestamp(at)}`;

/** Last desktop export folder chosen in the picker; plain text like updatePolicy/theme. */
export const EXPORT_DIR_KEY = 'lakar.viewer.exportDir';

/** Read the last picker folder; empty/broken/unavailable storage → the dialog uses the OS default. */
function loadExportDir(): string | undefined {
  try {
    const saved = localStorage.getItem(EXPORT_DIR_KEY);
    return saved?.trim() ? saved : undefined;
  } catch {
    return undefined;
  }
}

/** Save the chosen folder; blocked storage → ignored (export still works). */
function saveExportDir(dir: string): void {
  try {
    const clean = dir.trim();
    if (clean) localStorage.setItem(EXPORT_DIR_KEY, clean);
  } catch {
    // storage unavailable
  }
}

type Status =
  | { state: 'idle' }
  | { state: 'busy' }
  | { state: 'saved'; count: number; dir: string }
  | { state: 'downloaded'; filename: string; unfinished?: number; total?: number }
  | { state: 'error'; message: string };

export function ExportSection({
  slug,
  sel,
}: {
  slug: string;
  /** The single selection that can be exported; undefined = no valid selection (disabled). */
  sel: ExportSel | undefined;
}) {
  const [open, setOpen] = useState(true);
  const [presets, setPresets] = useState<readonly Preset[]>([newPreset('png'), newPreset('svg')]);
  const [name, setName] = useState('');
  const [pickerBusy, setPickerBusy] = useState(false);
  const [status, setStatus] = useState<Status>({ state: 'idle' });
  const [durationText, setDurationText] = useState('10');
  const [fpsText, setFpsText] = useState('30');
  const [previewUrl, setPreviewUrl] = useState<string | undefined>(undefined);
  const [previewOpen, setPreviewOpen] = useState(false);
  // A ref because React state may not have rendered before a second click; the native picker must not be re-entrant.
  const pickerOpen = useRef(false);

  // The browser default name follows the selected layer; a selection change resets status and preview.
  useEffect(() => {
    setName(sel ? slugifyName(sel.name) : '');
    setStatus({ state: 'idle' });
    setPreviewUrl((u) => {
      if (u) URL.revokeObjectURL(u);
      return undefined;
    });
  }, [sel?.nodeId, sel?.name]);

  // The target mode is fixed for the window's life: __TAURI__ is injected before scripts run.
  const desktop = isDesktop();
  const hasVideo = presets.some((p) => isVideoFormat(p.format));
  const durationSeconds = Number(durationText);
  const fps = Number(fpsText);
  const videoValid = !hasVideo || (Number.isFinite(durationSeconds) && durationSeconds >= 1 && durationSeconds <= 150 && Number.isInteger(fps) && fps >= 1 && fps <= 60);
  const videoTiming = () => ({ durationSeconds, fps });

  const run = async () => {
    if (!sel || (!desktop && !name.trim()) || !videoValid || status.state === 'busy' || pickerOpen.current) return;

    // Desktop: clicking Export opens the native directory picker right away. Cancel → silent no-op; the old status is untouched.
    let destination: string | undefined;
    if (desktop) {
      pickerOpen.current = true;
      setPickerBusy(true);
      try {
        const remembered = loadExportDir();
        // Memory from an older version may hold a hand-typed `~/Downloads`; the viewer does not expand `~`,
        // so only non-tilde paths become the native defaultPath.
        destination = await pickDirectory({ title: 'Choose export folder', ...(remembered && remembered !== '~' && !remembered.startsWith('~/') ? { defaultPath: remembered } : {}) });
      } catch (e) {
        setStatus({ state: 'error', message: errorText(e) });
        return;
      } finally {
        pickerOpen.current = false;
        setPickerBusy(false);
      }
      if (!destination) return;
      saveExportDir(destination);
    }

    setStatus({ state: 'busy' });
    try {
      // One timestamp for the whole batch, so all files of this click read as one set.
      // Desktop always uses the layer slug; the browser uses the Name field (default layer slug) as the old base override.
      const at = new Date();
      const base = exportBaseName(desktop ? slugifyName(sel.name) : name.trim(), at);
      if (desktop && destination) {
        let saved = 0;
        for (const p of presets) {
          await api.exportFile(slug, { boardId: sel.boardId, nodeId: sel.nodeId, scale: p.scale, format: p.format, dir: destination, name: `${base}${p.suffix}`, ...(isVideoFormat(p.format) ? videoTiming() : {}) });
          saved += 1;
        }
        setStatus({ state: 'saved', count: saved, dir: destination });
      } else {
        const { blob, filename, outOfTime, unfinished } = await api.exportDownload(slug, {
          boardId: sel.boardId,
          nodeId: sel.nodeId,
          name: base,
          exports: presets.map((p) => ({ scale: p.scale, format: p.format, suffix: p.suffix, ...(isVideoFormat(p.format) ? videoTiming() : {}) })),
        });
        download(blob, filename);
        setStatus({ state: 'downloaded', filename, ...(outOfTime ? { unfinished: unfinished.length, total: presets.length } : {}) });
      }
    } catch (e) {
      setStatus({ state: 'error', message: errorText(e) });
    }
  };

  const showPreview = async () => {
    if (!sel) return;
    if (previewUrl) {
      setPreviewOpen((o) => !o);
      return;
    }
    try {
      const { blob } = await api.exportPng(slug, sel.boardId, 1, sel.nodeId);
      setPreviewUrl(URL.createObjectURL(blob));
      setPreviewOpen(true);
    } catch {
      /* preview failed → leave the row closed */
    }
  };

  const summary = presets.map((p) => `${p.format.toUpperCase()} ${p.scale}x`).join(' · ');
  // The browser keeps the old Name field, including the dimmed extension suffix; mixed formats → no suffix.
  const ext = presets.every((p) => p.format === presets[0]?.format) ? `.${presets[0]?.format ?? 'png'}` : undefined;
  return (
    <div className="export-section">
      <div className="dp-section-head">
        <button type="button" className="dp-section-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="chevronDown" size={11} className={`dp-section-caret${open ? ' open' : ''}`} />
          <span className="dp-section-title">Export</span>
          <span className="dp-section-summary">{summary}</span>
        </button>
        <button
          type="button"
          className="dp-icon-btn boxed"
          title="Add export preset"
          aria-label="Add export preset"
          onClick={() => {
            setOpen(true);
            setPresets((p) => [...p, newPreset('png')]);
          }}
        >
          <Icon name="plus" size={13} />
        </button>
      </div>
      {open && (
        <div className="export-section-body">
          {presets.map((p) => (
            <div key={p.id} className="export-preset">
              <label className="dp-select export-scale">
                <Select<'1' | '2'>
                  size="sm"
                  className="bare"
                  aria-label="Scale"
                  value={p.scale === 2 ? '2' : '1'}
                  disabled={p.format === 'svg'}
                  onChange={(v) => {
                    const scale = v === '2' ? 2 : 1;
                    setPresets((ps) => ps.map((q) => (q.id === p.id ? { ...q, scale, suffix: scale === 1 ? '' : '@2x' } : q)));
                  }}
                  options={[
                    { value: '1', label: '1x' },
                    { value: '2', label: '2x' },
                  ]}
                />
                <Icon name="chevronDown" size={12} className="dp-select-chevron" />
              </label>
              <label className="dp-select export-format">
                <Select<ExportFormat>
                  size="sm"
                  className="bare"
                  aria-label="Format"
                  value={p.format}
                  onChange={(format) => setPresets((ps) => ps.map((q) => (q.id === p.id ? { ...q, format } : q)))}
                  options={[
                    { value: 'png', label: 'PNG' },
                    { value: 'svg', label: 'SVG' },
                    { value: 'mp4', label: 'MP4' },
                    { value: 'webm', label: 'WebM' },
                  ]}
                />
                <Icon name="chevronDown" size={12} className="dp-select-chevron" />
              </label>
              <input
                className="input export-suffix"
                value={p.suffix}
                placeholder="Suffix"
                aria-label="File suffix"
                spellCheck={false}
                onChange={(e) => setPresets((ps) => ps.map((q) => (q.id === p.id ? { ...q, suffix: e.currentTarget.value } : q)))}
              />
              <button
                type="button"
                className="dp-icon-btn"
                title="Remove preset"
                aria-label="Remove preset"
                disabled={presets.length <= 1}
                onClick={() => setPresets((ps) => ps.filter((q) => q.id !== p.id))}
              >
                <Icon name="minus" size={14} />
              </button>
            </div>
          ))}
          {(!desktop || hasVideo) && (
            <div className="export-dest">
              {!desktop && (
                <label className="export-dest-row">
                  <span className="export-dest-label">Name</span>
                  <span className="export-dest-input">
                    <input className="input" value={name} placeholder="file name" spellCheck={false} aria-label="File name" onChange={(e) => setName(e.currentTarget.value)} />
                    {ext && <span className="export-ext">{ext}</span>}
                  </span>
                </label>
              )}
              {hasVideo && (
                <div className="export-dest-row">
                  <span className="export-dest-label">Video</span>
                  <span className="export-dest-input">
                    <input className="input" type="number" min={1} max={150} step={0.1} value={durationText} aria-label="Video duration in seconds" onChange={(e) => setDurationText(e.currentTarget.value)} />
                    <span className="export-ext">sec</span>
                  </span>
                  <span className="export-dest-input">
                    <input className="input" type="number" min={1} max={60} step={1} value={fpsText} aria-label="Video frames per second" onChange={(e) => setFpsText(e.currentTarget.value)} />
                    <span className="export-ext">fps</span>
                  </span>
                </div>
              )}
            </div>
          )}
          {/* Export button (design: full neutral secondary, not white primary). */}
          <button
            type="button"
            className="btn export-run"
            disabled={!sel || (!desktop && !name.trim()) || !videoValid || status.state === 'busy' || pickerBusy}
            onClick={run}
            title={!sel ? 'Select a layer to export' : undefined}
          >
            {status.state === 'busy' ? <div className="spinner small" /> : <Icon name="download" size={14} />}
            {status.state === 'busy' ? 'Exporting…' : 'Export'}
          </button>
          <button type="button" className="export-preview-toggle" aria-expanded={previewOpen} onClick={showPreview} disabled={!sel}>
            <Icon name="chevronDown" size={11} className={`dp-section-caret${previewOpen ? ' open' : ''}`} />
            Preview
          </button>
          {previewOpen && previewUrl && <img className="export-preview-img" src={previewUrl} alt={`Preview of ${sel?.name ?? 'selection'}`} />}
          {status.state === 'saved' && (
            <div className="export-note" role="status">
              <Icon name="circleCheck" size={13} />
              <span>
                Saved {status.count === 1 ? '1 file' : `${status.count} files`} to <span className="mono">{status.dir}</span>
              </span>
            </div>
          )}
          {status.state === 'downloaded' && status.unfinished === undefined && (
            <div className="export-note" role="status">
              <Icon name="circleCheck" size={13} />
              <span>
                Download started: <span className="mono">{status.filename}</span>
              </span>
            </div>
          )}
          {status.state === 'downloaded' && status.unfinished !== undefined && (
            <div className="export-note warning" role="status">
              <Icon name="alert" size={13} />
              <span>
                Partial download started: <span className="mono">{status.filename}</span>
                {status.unfinished} of {status.total} presets ran out of time; export them again in a smaller batch.
              </span>
            </div>
          )}
          {status.state === 'error' && (
            <div className="export-note danger" role="alert">
              <Icon name="alert" size={13} />
              <span>{status.message}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const CODE_TARGETS: readonly CodegenTarget[] = ['react-tailwind', 'react-css'];

/**
 * "Code" section (design badge 9): one row — target select ("React + Tailwind ▾") + "Export…" button opening
 * the Export code dialog with the chosen initial target. Hidden when there is no `onExportCode` runner (preview).
 */
export function CodeSection({ sel, onExportCode }: { sel: ExportSel | undefined; onExportCode?: ((id: string, target?: CodegenTarget) => void) | undefined }) {
  const [target, setTarget] = useState<CodegenTarget>('react-tailwind');
  if (!onExportCode) return null;
  return (
    <section className="dp-group code-section">
      <div className="dp-group-header">
        <h3>Code</h3>
      </div>
      <div className="dp-row code-row">
        <label className="dp-select dp-grow">
          <Select<CodegenTarget> size="sm" className="bare" aria-label="Code target" value={target} onChange={setTarget} options={CODE_TARGETS.map((t) => ({ value: t, label: TARGET_LABEL[t] }))} />
          <Icon name="chevronDown" size={12} className="dp-select-chevron" />
        </label>
        <button type="button" className="btn code-export-btn" disabled={!sel} title={!sel ? 'Select a layer to export code' : undefined} onClick={() => sel && onExportCode(sel.nodeId, target)}>
          <Icon name="code" size={13} /> Export…
        </button>
      </div>
    </section>
  );
}
