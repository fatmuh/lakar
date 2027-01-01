// Quick actions (Figma ⌘/ parity): search palette for edit, view, selection, page and layer actions. The item list is
// built by Viewer; this component only filters (every word must match), navigates with arrows, and runs on Enter.
import { useMemo, useRef, useState } from 'react';
import { Modal } from './NewFileDialog';
import { filterQuick, type QuickItem } from './quickFilter';

export type { QuickItem } from './quickFilter';

export function QuickActions({ items, onClose }: { items: readonly QuickItem[]; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => filterQuick(items, query), [items, query]);
  const cur = Math.min(active, Math.max(0, shown.length - 1));
  const run = (it: QuickItem | undefined) => {
    if (!it || it.disabled) return;
    onClose();
    it.run();
  };
  const move = (d: number) => {
    if (!shown.length) return;
    const next = (cur + d + shown.length) % shown.length;
    setActive(next);
    list.current?.querySelector(`[data-index="${next}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  let lastGroup = '';
  return (
    <Modal label="Quick actions" onClose={onClose} className="quick-actions">
      <input
        data-autofocus
        className="quick-input"
        role="combobox"
        aria-expanded="true"
        aria-controls="quick-list"
        aria-activedescendant={shown[cur] ? `quick-${cur}` : undefined}
        placeholder="Search actions and layers…"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            move(e.key === 'ArrowDown' ? 1 : -1);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            run(shown[cur]);
          }
        }}
      />
      <div ref={list} id="quick-list" role="listbox" aria-label="Results" className="quick-list">
        {shown.length === 0 && <div className="quick-empty">No matching actions</div>}
        {shown.map((it, i) => {
          const head = it.group !== lastGroup ? it.group : undefined;
          lastGroup = it.group;
          return (
            <div key={it.id} role="presentation">
              {head && <div className="quick-group">{head}</div>}
              <div
                id={`quick-${i}`}
                data-index={i}
                role="option"
                aria-selected={i === cur}
                aria-disabled={it.disabled || undefined}
                className={`quick-item${i === cur ? ' active' : ''}${it.disabled ? ' disabled' : ''}`}
                onMouseMove={() => i !== cur && setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => run(it)}
              >
                <span className="quick-label">{it.label}</span>
                {it.hint && <span className="quick-hint">{it.hint}</span>}
              </div>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
