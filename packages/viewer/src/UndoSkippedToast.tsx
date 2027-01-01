// "Undo skipped" toast (agent-on-canvas epic story 3, design Toast r69qO in section 06): an undo/redo entry whose
// inverse ops are rejected because of other changes (e.g. the agent deleted the target node) is dropped without a partial undo (AD-8).
// Rises 8px in 200ms, goes away by itself after 6 s (pauses while the cursor is over it).
import { useEffect, useState } from 'react';
import { Icon } from './icons';

/** How long the toast shows (motion card c8ILCm: 200ms / 6s). */
export const UNDO_SKIPPED_MS = 6000;

export type UndoSkipped = { key: number; title: string; description: string };

export function UndoSkippedToast({ toast, onHistory, onClose }: { toast: UndoSkipped; onHistory: () => void; onClose: () => void }) {
  const [hover, setHover] = useState(false);
  useEffect(() => {
    if (hover) return;
    const t = setTimeout(onClose, UNDO_SKIPPED_MS);
    return () => clearTimeout(t);
  }, [toast.key, hover, onClose]);
  return (
    <div className="undo-skipped canvas-overlay-ui" role="alert" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <span className="undo-skipped-icon">
        <Icon name="undo2" size={14} />
      </span>
      <div className="undo-skipped-body">
        <strong>{toast.title}</strong>
        <span className="undo-skipped-text">{toast.description}</span>
        <span className="undo-skipped-actions">
          <button
            type="button"
            className="link-btn accent"
            onClick={() => {
              onHistory();
              onClose();
            }}
          >
            View in History
          </button>
          <button type="button" className="link-btn" onClick={onClose}>
            Dismiss
          </button>
        </span>
      </div>
      <button type="button" className="toast-close" aria-label="Close" onClick={onClose}>
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}
