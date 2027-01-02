import { useState } from 'react';
import type { ToastState } from './AddLayer';
import { addFromDialog, CustomPresetGroup, CustomSizeDialog, useCustomPresets } from './CustomPresets';
import { DEVICE_PRESETS, type DevicePreset } from './devicePresets';
import { Icon } from './icons';

/**
 * Frame preset panel in the right sidebar while the Frame tool is active (Figma parity: Phone/Tablet/Desktop size list in the
 * right panel, not a canvas popover). Foldable groups; the Custom group + Custom size dialog show inline in the panel.
 */
export function FramePresetsPanel({ onPick, onToast }: { onPick: (preset: DevicePreset) => void; onToast?: ((t: ToastState) => void) | undefined }) {
  const customPresets = useCustomPresets();
  const [customOpen, setCustomOpen] = useState(false);
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (group: string) =>
    setClosed((cur) => {
      const next = new Set(cur);
      if (!next.delete(group)) next.add(group);
      return next;
    });
  return (
    <div className="inspect frame-presets-panel">
      <div className="frame-presets-panel-title">Frame</div>
      <div className="frame-presets" role="group" aria-label="Frame presets">
        {DEVICE_PRESETS.map((g) => {
          const open = !closed.has(g.group);
          return (
            <div key={g.group} className="frame-presets-group">
              <button type="button" className="frame-presets-label" aria-expanded={open} onClick={() => toggle(g.group)}>
                <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
                {g.group}
              </button>
              {open &&
                g.presets.map((p) => (
                  <button key={p.name} type="button" className="frame-preset" onClick={() => onPick(p)}>
                    <span className="frame-preset-name">{p.name}</span>
                    <span className="frame-preset-size">
                      {p.width} × {p.height}
                    </span>
                  </button>
                ))}
            </div>
          );
        })}
        <CustomPresetGroup list={customPresets.list} commit={customPresets.commit} open={customOpen} onOpen={() => setCustomOpen(true)} onPick={onPick} onToast={onToast} />
        {customOpen && (
          <CustomSizeDialog
            initial={customPresets.list[0]}
            onClose={() => setCustomOpen(false)}
            onAdd={(p, save) => {
              setCustomOpen(false);
              addFromDialog(customPresets.list, customPresets.commit, p, save, onPick);
            }}
          />
        )}
      </div>
    </div>
  );
}
