// Export button at the canvas top right + popover (design `Viewer — Desktop — Export`): pick a board, scale 1x/2x,
// size info, then "Export PNG". "Export code…" opens the Export code dialog (code epic story 5) for that board. PNG bytes from POST /viewer/docs/:slug/export are downloaded through `<a download>`;
// in the desktop app the Tauri `on_download` handler catches the download and saves it to the OS Downloads folder.
import { useEffect, useRef, useState } from 'react';
import { Select } from './Select';
import { api, errorText } from './api';
import type { CanvasBoard } from './Canvas';
import { Icon } from './icons';

type Status = { state: 'idle' } | { state: 'busy' } | { state: 'saved'; filename: string } | { state: 'error'; message: string };

/** Trigger a blob download with name `filename` (browser: downloads folder; desktop: on_download handler). */
export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Give the webview time to start reading the blob before the URL is revoked.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function ExportButton({
  slug,
  boards,
  selectedBoardId,
  onExportCode,
}: {
  slug: string;
  boards: readonly CanvasBoard[];
  selectedBoardId: string | undefined;
  onExportCode?: ((boardId: string) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [boardId, setBoardId] = useState<string | undefined>(undefined);
  // Default 2x as in the design (`Viewer — Desktop — Export`).
  const [scale, setScale] = useState<1 | 2>(2);
  const [status, setStatus] = useState<Status>({ state: 'idle' });
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  /** On every open: default to the selected board, or the first board. */
  const toggle = () => {
    if (!open) {
      setBoardId(selectedBoardId && boards.some((b) => b.id === selectedBoardId) ? selectedBoardId : boards[0]?.id);
      setStatus({ state: 'idle' });
    }
    setOpen(!open);
  };
  const board = boards.find((b) => b.id === boardId) ?? boards[0];
  const run = async () => {
    if (!board || status.state === 'busy') return;
    setStatus({ state: 'busy' });
    try {
      const { blob, filename } = await api.exportPng(slug, board.id, scale);
      download(blob, filename);
      setStatus({ state: 'saved', filename });
    } catch (e) {
      setStatus({ state: 'error', message: errorText(e) });
    }
  };

  return (
    <div ref={root} className="export canvas-overlay-ui">
      <button type="button" className="btn export-btn" aria-expanded={open} aria-haspopup="dialog" disabled={boards.length === 0} onClick={toggle}>
        <Icon name="download" size={14} />
        Export
      </button>
      {open && (
        <div className="export-popover" role="dialog" aria-label="Export board">
          <strong className="export-title">Export board</strong>
          <div className="field">
            <span className="field-label">Board</span>
            <Select
              aria-label="Board"
              value={board?.id}
              onChange={(id) => {
                setBoardId(id);
                setStatus({ state: 'idle' });
              }}
              options={boards.map((b) => ({ value: b.id, label: b.name }))}
            />
          </div>
          <div className="field">
            <span className="field-label">Scale</span>
            <div className="segmented" role="radiogroup" aria-label="Scale">
              {([1, 2] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  role="radio"
                  aria-checked={scale === s}
                  className={`segment${scale === s ? ' active' : ''}`}
                  onClick={() => {
                    setScale(s);
                    setStatus({ state: 'idle' });
                  }}
                >
                  {s}x
                </button>
              ))}
            </div>
          </div>
          {board && (
            <span className="export-size">
              PNG · {Math.round(board.width * scale)} × {Math.round(board.height * scale)} px
            </span>
          )}
          <button type="button" className="btn primary export-run" disabled={!board || status.state === 'busy'} onClick={run}>
            {status.state === 'busy' ? <div className="spinner small" /> : <Icon name="download" size={14} />}
            {status.state === 'busy' ? 'Exporting…' : 'Export PNG'}
          </button>
          {onExportCode && (
            <button
              type="button"
              className="btn export-run"
              disabled={!board}
              onClick={() => {
                if (!board) return;
                setOpen(false);
                onExportCode(board.id);
              }}
            >
              <Icon name="codeXml" size={14} />
              Export code…
            </button>
          )}
          {status.state === 'saved' && (
            <div className="export-note" role="status">
              <Icon name="circleCheck" size={13} />
              <span>
                Download started: <span className="mono">{status.filename}</span>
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
