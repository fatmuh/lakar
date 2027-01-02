// SVG paste toast and Paste Report (epic paste-vektor story 3; design G0vf1/nE6dL uses Toast r69qO, Details
// opens Paste Report w2am0). HTML paste (story 4, design rkIyP/GXHxW) opens the Paste Report directly. The toast rises 8px over 200ms and goes away after 6 s (paused while hovered);
// the report stays open until closed. Text comes from paste.ts (pure).
import { useEffect, useState } from 'react';
import { copyText } from './Connections';
import { Icon } from './icons';
import { fontsToCheck, pasteClicks, pasteDescription, pasteMotion, pasteReportNotes, type PasteReportItem, pasteReportDescription, pasteReportItems, pasteReportText, pasteTitle, type PasteReport } from './paste';
import { UNDO_SKIPPED_MS } from './UndoSkippedToast';

export type PasteToastState = { key: number; report: PasteReport; layer: string; nodeId?: string | undefined; /** Replacement toast title (URL import: "Imported N layers from host"). */ title?: string; /** Replacement undo action label ("Undo import"). */ undoLabel?: string };

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const Item = ({ it }: { it: PasteReportItem }) => (
  <div className="paste-report-item">
    <Icon name={it.icon} size={13} />
    <div>
      <span className="paste-report-what">{it.what}</span>
      <span className="paste-report-why">{it.why}</span>
    </div>
  </div>
);

/** What moves or reacts on the board, with what does not folded below it. */
const Played = ({ label, text, still, items }: { label: string; text: string; still: string; items: readonly PasteReportItem[] }) => (
  <div className="paste-report-dropped">
    <div className="paste-report-label">
      <span>{label}</span>
    </div>
    <p className="undo-skipped-text">{text}</p>
    {items.length > 0 && (
      <details className="paste-report-notes">
        <summary>
          <Icon name="chevronRight" size={12} />
          <span>{still}</span>
        </summary>
        {items.map((it) => (
          <Item it={it} key={it.why} />
        ))}
      </details>
    )}
  </div>
);

export function PasteToast({ toast, onUndo, onClose }: { toast: PasteToastState; onUndo: () => void; onClose: () => void }) {
  const [hover, setHover] = useState(false);
  const [details, setDetails] = useState(toast.report.kind === 'html');
  const [copied, setCopied] = useState<'ok' | 'failed' | undefined>(undefined);
  useEffect(() => {
    if (hover || details) return;
    const t = setTimeout(onClose, UNDO_SKIPPED_MS);
    return () => clearTimeout(t);
  }, [toast.key, hover, details, onClose]);
  const { report, layer } = toast;
  const undo = () => {
    onUndo();
    onClose();
  };
  if (details) {
    const items = pasteReportItems(report);
    const check = fontsToCheck(report);
    const notes = pasteReportNotes(report);
    const motion = pasteMotion(report);
    const clicks = pasteClicks(report);
    return (
      <div className="paste-report canvas-overlay-ui canvas-scroll-ui" role="region" aria-label="Paste report">
        <div className="paste-report-head">
          <span className="undo-skipped-icon paste-icon">
            <Icon name="clipboardCheck" size={14} />
          </span>
          <div className="undo-skipped-body">
            <strong>{toast.title ?? pasteTitle(report)}</strong>
            <span className="undo-skipped-text">{pasteReportDescription(report, layer)}</span>
          </div>
          <button type="button" className="toast-close" aria-label="Close" onClick={onClose}>
            <Icon name="x" size={14} />
          </button>
        </div>
        {/* Long reports scroll here, so the title, Close and Undo stay in view. */}
        <div className="paste-report-body">
          {items.length > 0 && (
            <div className="paste-report-dropped">
              <div className="paste-report-label">
                <Icon name="alert" size={12} />
                <span>Not imported ({items.length})</span>
              </div>
              {items.map((it) => (
                <Item it={it} key={it.what} />
              ))}
            </div>
          )}
          {motion && <Played label="Motion" still="What does not move" text={motion.text} items={motion.still} />}
          {clicks && <Played label="Clicks" still="What does nothing when clicked" text={clicks.text} items={clicks.still} />}
          {check && (
            <div className="paste-report-dropped">
              <div className="paste-report-label">
                <span>Fonts to check</span>
              </div>
              <Item it={check} />
            </div>
          )}
          {notes.length > 0 && (
            <details className="paste-report-dropped paste-report-notes">
              <summary>
                <Icon name="chevronRight" size={12} />
                <span>Details</span>
              </summary>
              {notes.map((it) => (
                <Item it={it} key={it.what} />
              ))}
            </details>
          )}
        </div>
        <div className="paste-report-actions">
          <button type="button" className="link-btn accent" onClick={undo}>
            {toast.undoLabel ?? 'Undo paste'}
          </button>
          <button
            type="button"
            className="link-btn"
            onClick={() =>
              void copyText(pasteReportText(report, layer)).then(
                () => setCopied('ok'),
                () => setCopied('failed'),
              )
            }
          >
            {copied === 'ok' ? 'Copied' : copied === 'failed' ? 'Clipboard is not available' : 'Copy report'}
          </button>
          <span className="paste-report-spacer" />
          <kbd className="paste-report-shortcut">{IS_MAC ? '⌘Z' : 'Ctrl+Z'}</kbd>
        </div>
      </div>
    );
  }
  return (
    <div className="undo-skipped paste-toast canvas-overlay-ui" role="status" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <span className="undo-skipped-icon paste-icon">
        <Icon name="fileCode" size={14} />
      </span>
      <div className="undo-skipped-body">
        <strong>{toast.title ?? pasteTitle(report)}</strong>
        <span className="undo-skipped-text">{pasteDescription(report)}</span>
        <span className="undo-skipped-actions">
          <button type="button" className="link-btn accent" onClick={undo}>
            {toast.undoLabel ?? 'Undo paste'}
          </button>
          <button type="button" className="link-btn" onClick={() => setDetails(true)}>
            Details
          </button>
        </span>
      </div>
      <button type="button" className="toast-close" aria-label="Close" onClick={onClose}>
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}
