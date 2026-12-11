// Seksi "Export" dan "Code" di tab Design (spec-design-panel-figma, desain design-panel-figma.pen): preset baris
// ala Figma (skala ▾ + format ▾ + sufiks + −, "+" tambah preset). Desktop tanpa form Folder/Name — nama file disusun
// otomatis dari nama layer + timestamp; browser mempertahankan field Name sebagai override basis, dengan timestamp
// tetap ditambahkan saat Export. Tombol "Export" sekunder penuh, row "Preview" (thumbnail lewat export PNG), dan
// seksi Code (select target + tombol "Export…" → dialog Export code). Bekerja pada layer terpilih (seleksi tunggal);
// tanpa seleksi → dinonaktifkan. Menu "···" FIGMA-ONLY (tak ada aksi nyata) — dihilangkan.
// Dua mode tujuan (spec-viewer-export-download): desktop (`__TAURI__`) langsung membuka picker direktori native OS
// lalu menulis ke disk lewat loop POST /viewer/docs/:slug/export-file per preset; browser mengunduh lewat satu POST
// /viewer/docs/:slug/export-download (zip untuk multi) dan `<a download>`.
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

/** Timestamp kompak lokal untuk nama file otomatis: `YYYYMMDD-HHmmss`. */
const compactTimestamp = (at: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${String(at.getFullYear()).padStart(4, '0')}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
};

/** Basis nama bersama untuk semua preset dalam satu klik Export. */
const exportBaseName = (baseName: string, at: Date) => `${baseName}-${compactTimestamp(at)}`;

/** Folder export desktop terakhir yang dipilih lewat picker; teks polos mengikuti pola updatePolicy/theme. */
export const EXPORT_DIR_KEY = 'lakar.viewer.exportDir';

/** Baca folder picker terakhir; storage kosong/rusak/tidak tersedia → dialog memakai default OS. */
function loadExportDir(): string | undefined {
  try {
    const saved = localStorage.getItem(EXPORT_DIR_KEY);
    return saved?.trim() ? saved : undefined;
  } catch {
    return undefined;
  }
}

/** Simpan folder pilihan picker; storage diblokir → diabaikan (export tetap jalan). */
function saveExportDir(dir: string): void {
  try {
    const clean = dir.trim();
    if (clean) localStorage.setItem(EXPORT_DIR_KEY, clean);
  } catch {
    // penyimpanan tidak tersedia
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
  /** Seleksi tunggal yang bisa diekspor; undefined = tanpa seleksi sah (dinonaktifkan). */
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
  // Ref karena state React belum tentu ter-render sebelum klik kedua; picker native tidak boleh re-entrant.
  const pickerOpen = useRef(false);

  // Nama default browser mengikuti layer terpilih; perubahan seleksi mereset status dan pratinjau.
  useEffect(() => {
    setName(sel ? slugifyName(sel.name) : '');
    setStatus({ state: 'idle' });
    setPreviewUrl((u) => {
      if (u) URL.revokeObjectURL(u);
      return undefined;
    });
  }, [sel?.nodeId, sel?.name]);

  // Mode tujuan tetap selama hidup jendela: __TAURI__ disuntik sebelum skrip jalan.
  const desktop = isDesktop();
  const hasVideo = presets.some((p) => isVideoFormat(p.format));
  const durationSeconds = Number(durationText);
  const fps = Number(fpsText);
  const videoValid = !hasVideo || (Number.isFinite(durationSeconds) && durationSeconds >= 1 && durationSeconds <= 150 && Number.isInteger(fps) && fps >= 1 && fps <= 60);
  const videoTiming = () => ({ durationSeconds, fps });

  const run = async () => {
    if (!sel || (!desktop && !name.trim()) || !videoValid || status.state === 'busy' || pickerOpen.current) return;

    // Desktop: klik Export langsung membuka picker direktori native. Batal → no-op sunyi; status lama tidak disentuh.
    let destination: string | undefined;
    if (desktop) {
      pickerOpen.current = true;
      setPickerBusy(true);
      try {
        const remembered = loadExportDir();
        // Memori dari versi sebelumnya bisa berisi `~/Downloads` ketikan manual; viewer tidak memperluas `~`,
        // jadi hanya path non-tilde yang menjadi defaultPath native.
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
      // Satu timestamp untuk seluruh batch, sehingga semua file dari klik ini terlihat sebagai satu kumpulan.
      // Desktop selalu memakai slug layer; browser memakai field Name (default slug layer) sebagai override basis lama.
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
      /* pratinjau gagal → biarkan row tertutup */
    }
  };

  const summary = presets.map((p) => `${p.format.toUpperCase()} ${p.scale}x`).join(' · ');
  // Browser mempertahankan kolom Name lama, termasuk sufiks ekstensi redup; campuran format → tanpa sufiks.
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
          {/* Tombol Export (desain: sekunder netral penuh, bukan primary putih). */}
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
 * Seksi "Code" (desain badge 9): satu baris — select target ("React + Tailwind ▾") + tombol "Export…" membuka
 * dialog Export code dengan target awal pilihan. Tersembunyi bila tak ada penjalan `onExportCode` (preview).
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
