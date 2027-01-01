// Small inputs shared by the Animation panel: text that commits on Enter or blur, a select, an on/off row, and the easing
// picker of a single step.
import { useState } from 'react';
import type { AnimationEasing } from '@lakar/schema';
import { formatCubicBezier, NAMED_EASINGS, parseCubicBezier } from './animationModel';
import { parseNumber } from './designValues';
import { Icon } from './icons';
import { Select } from './Select';

/** Small text input: commits on Enter/blur; an invalid value is rejected by the caller and the draft returns to the document value. */
export function TextEdit({ label, value, placeholder, onCommit, disabled, mono }: { label: string; value: string; placeholder?: string; onCommit: (text: string) => boolean; disabled?: boolean; mono?: boolean }) {
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const shown = draft ?? value;
  const commit = () => {
    if (draft !== undefined && draft !== value) onCommit(draft);
    setDraft(undefined);
  };
  return (
    <label className={`dp-field anim-field${mono ? ' anim-mono' : ''}`}>
      <span className="dp-field-label">{label}</span>
      <input
        className="dp-inline"
        aria-label={label}
        value={shown}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          } else if (e.key === 'Escape') setDraft(undefined);
        }}
      />
    </label>
  );
}

export function SelectEdit({ label, value, mixed, options, onPick, disabled }: { label: string; value: string; mixed?: boolean; options: readonly (readonly [string, string])[]; onPick: (value: string) => void; disabled?: boolean }) {
  const cur = mixed ? '__mixed' : value;
  return (
    <label className={`dp-select anim-select${disabled ? ' disabled' : ''}`}>
      <span className="dp-field-label">{label}</span>
      <Select
        size="sm"
        className="bare"
        aria-label={label}
        value={cur.startsWith('__') ? undefined : cur}
        placeholder="Mixed"
        disabled={disabled}
        onChange={onPick}
        options={[...(!options.some(([v]) => v === cur) && !cur.startsWith('__') ? [{ value: cur, label: cur }] : []), ...options.map(([v, l]) => ({ value: v, label: l }))]}
      />
      <Icon name="chevronDown" size={12} className="dp-select-chevron" />
    </label>
  );
}

export function SwitchEdit({ label, on, disabled, onChange }: { label: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="anim-switch">
      <span>{label}</span>
      <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`switch${on ? ' on' : ''}`} onClick={() => onChange(!on)}>
        <i />
      </button>
    </div>
  );
}

const CURVE = 'curve';
const STEPS = 'steps';

/** Easing from one step to the next; empty = the animation's own easing. */
export function StepEasingEdit({ value, disabled, onChange, onError }: { value: AnimationEasing | undefined; disabled: boolean; onChange: (easing: AnimationEasing | undefined) => void; onError: (message: string) => void }) {
  const curve = typeof value === 'object' && 'cubicBezier' in value ? value : undefined;
  const steps = typeof value === 'object' && 'steps' in value ? value : undefined;
  return (
    <>
      <SelectEdit
        label="Easing to next"
        value={curve ? CURVE : steps ? STEPS : ((value as string | undefined) ?? '')}
        disabled={disabled}
        options={[['', 'Same as animation'], ...NAMED_EASINGS.map((e): [string, string] => [e, e]), [CURVE, 'Cubic bezier'], [STEPS, 'Steps']]}
        onPick={(v) => onChange(v === '' ? undefined : v === CURVE ? { cubicBezier: [0.4, 0, 0.2, 1] } : v === STEPS ? { steps: 2 } : (v as AnimationEasing))}
      />
      {curve && (
        <TextEdit
          label="Curve to next"
          value={formatCubicBezier(curve)}
          mono
          disabled={disabled}
          onCommit={(text) => {
            const parsed = parseCubicBezier(text);
            if (parsed) onChange(parsed);
            else onError('Cubic bezier must be four numbers; the first and third must be 0–1.');
            return !!parsed;
          }}
        />
      )}
      {steps && (
        <TextEdit
          label="Steps to next"
          value={String(steps.steps)}
          disabled={disabled}
          onCommit={(text) => {
            const n = parseNumber(text, { min: 1, max: 1000, int: true });
            if (n === undefined) onError('Steps must be a whole number from 1 to 1000.');
            else onChange({ ...steps, steps: n });
            return n !== undefined;
          }}
        />
      )}
    </>
  );
}
