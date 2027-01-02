// Animation section of the Design panel (spec-animation-inspector): per-layer animation list, timing/source editor, and
// typed v17 keyframes management. All writes through the viewer's generic ops (one field = one commit; the queue waits for the rev).
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ANIMATION_PRESETS, ANIMATION_PRESET_IDS, HOVER_UP_MAX, KEYFRAMES_MAX, KEYFRAME_STEPS_MAX, LAYER_ANIMATIONS_MAX, type AnimationEasing, type AnimationPresetId, type DocOp, type KeyframeProps, type KeyframeStep, type KeyframesDef, type LakarDocument, type LayerAnimation } from '@lakar/schema';
import { ApiError } from './api';
import { SelectEdit, StepEasingEdit, SwitchEdit, TextEdit } from './AnimationFields';
import { fieldsOf, formatLength, KEYFRAME_FIELDS, parseLength, startValue, withProp } from './keyframeFields';
import { Select } from './Select';
import {
  across,
  addAnimationOps,
  addKeyframeStep,
  animationCountMax,
  animationListsDiffer,
  animationsOf,
  DEFAULT_KEYFRAMES,
  effectiveDurationMs,
  formatCubicBezier,
  keyframeUsages,
  keyframesOf,
  moveAnimationOps,
  NAMED_EASINGS,
  parseCubicBezier,
  parseIterations,
  patchAnimationOps,
  presetKeyframes,
  removeAnimationOps,
  removeKeyframeStep,
  rowEntries,
  setAnimationSourceOps,
  setKeyframeStep,
  sourceKey,
  sourceLabel,
  uniqueKeyframeName,
  validKeyframeName,
  validateKeyframes,
} from './animationModel';
import type { DesignTarget } from './designModel';
import { formatNumber, parseNumber } from './designValues';
import { Menu, type Item } from './FileMenu';
import { Icon } from './icons';
import { getPlayMotion, setPlayMotion, subscribePlayMotion } from './liveBoard';
import { DEFAULT_PAGE_RANGE, DEFAULT_VIEW_RANGE } from '@lakar/render';

type Commit = (ops: DocOp[], description: string, onError?: (error: unknown) => void, onSuccess?: (rev: number) => void) => Promise<boolean>;
type State = { targets: DesignTarget[]; doc: LakarDocument };
type Built = { ops: DocOp[]; label: string };
type Job = (state: State) => Built | undefined;

const PENDING_MAX_MS = 3000;

/** Inspector edit queue: quick input does not overwrite a stale document; jobs are evaluated on the latest document. */
function useCommitQueue(targets: DesignTarget[], doc: LakarDocument, rev: number, onCommit: Commit, onError: (error: unknown) => void) {
  const queue = useRef<Job[]>([]);
  const running = useRef(false);
  const state = useRef<State>({ targets, doc });
  state.current = { targets, doc };
  const revNow = useRef(rev);
  revNow.current = rev;
  const commit = useRef(onCommit);
  commit.current = onCommit;
  const error = useRef(onError);
  error.current = onError;
  /** The previous commit rev that must be visible before the next queued job is built. */
  const waitRev = useRef<number | undefined>(undefined);

  const pump = useCallback(async () => {
    if (running.current) return;
    const job = queue.current.shift();
    if (!job) return;
    running.current = true;
    try {
      if (waitRev.current !== undefined) {
        const targetRev = waitRev.current;
        const started = Date.now();
        while (revNow.current < targetRev && Date.now() - started < PENDING_MAX_MS) await new Promise((r) => setTimeout(r, 40));
        waitRev.current = undefined;
      }
      const built = job(state.current);
      if (built?.ops.length) {
        let committedRev: number | undefined;
        const before = revNow.current;
        const ok = await commit.current(
          built.ops,
          built.label,
          (e) => error.current(e),
          (rev) => {
            committedRev = rev;
          },
        );
        if (!ok) queue.current = [];
        else waitRev.current = committedRev ?? before + 1;
      }
    } finally {
      running.current = false;
    }
    void pump();
  }, []);

  useEffect(() => {
    void pump();
  }, [pump, rev]);

  return useCallback(
    (job: Job) => {
      queue.current.push(job);
      void pump();
    },
    [pump],
  );
}

const errorMessage = (e: unknown): string => (e instanceof ApiError ? `${e.message}${e.hint ? ` — ${e.hint}` : ''}` : e instanceof Error ? e.message : 'Commit failed.');

const num = (v: number | undefined): string => (v === undefined ? '' : formatNumber(v));
const parseTiming = (text: string, key: 'durationMs' | 'delayMs' | 'posterTimeMs' | 'perspective', min: number): number | null | undefined => {
  const t = text.trim();
  if (!t) return null;
  const integer = key === 'durationMs' || key === 'delayMs';
  return parseNumber(t, { min, ...(key === 'perspective' ? {} : { max: 600000 }), ...(integer ? { int: true } : {}) });
};

export function AnimationSection({ targets, doc, rev, editable, onCommit }: { targets: DesignTarget[]; doc: LakarDocument; rev: number; editable: boolean; onCommit: Commit }) {
  const [error, setError] = useState<string | undefined>(undefined);
  const [expanded, setExpanded] = useState<number | undefined>(undefined);
  const [keyframesOpen, setKeyframesOpen] = useState(false);
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [createMenu, setCreateMenu] = useState<{ x: number; y: number } | undefined>(undefined);
  const playMotion = useSyncExternalStore(subscribePlayMotion, getPlayMotion, getPlayMotion);
  const queue = useCommitQueue(targets, doc, rev, onCommit, (e) => setError(errorMessage(e)));
  const keyframes = keyframesOf(doc);
  const primary = targets[targets.length - 1];
  const primaryList = primary ? animationsOf(primary) : [];
  const rowCount = Math.max(animationCountMax(targets), primaryList.length);
  const differs = animationListsDiffer(targets);

  useEffect(() => {
    setEditing((name) => (name && Object.hasOwn(keyframes, name) ? name : undefined));
  }, [keyframes]);

  const run = useCallback(
    (job: Job) => {
      setError(undefined);
      queue(job);
    },
    [queue],
  );
  const patch = useCallback(
    (index: number, key: keyof LayerAnimation, value: unknown, label: string) =>
      run(({ targets: ts }) => ({ ops: patchAnimationOps(ts, index, { [key]: value } as Partial<LayerAnimation>), label })),
    [run],
  );

  const patchAll = (index: number, change: Partial<Record<keyof LayerAnimation, unknown>>, label: string) =>
    run(({ targets: ts }) => ({ ops: patchAnimationOps(ts, index, change as Partial<LayerAnimation>), label }));
  /** Each trigger has its own settings; leaving one clears what the next cannot use. */
  const pickTrigger = (index: number, trigger: string, first: LayerAnimation) =>
    patchAll(
      index,
      {
        trigger: trigger || undefined,
        scroll: trigger === 'scroll' ? first.scroll : undefined,
        pointer: trigger === 'pointer' ? (first.pointer ?? { axis: 'x' }) : undefined,
        revert: trigger === 'hover' ? first.revert : undefined,
        hoverUp: trigger === 'hover' ? first.hoverUp : undefined,
      },
      'Change animation trigger',
    );

  const addDefault = () => {
    setExpanded(rowCount);
    run(({ targets: ts }) => ({
      ops: addAnimationOps(ts, { presetId: 'fade', durationMs: 300, easing: 'easeOut', iterations: 1, direction: 'normal', fillMode: 'both', trigger: 'load' }),
      label: 'Add animation',
    }));
  };

  const numberField = (index: number, key: 'durationMs' | 'delayMs' | 'posterTimeMs' | 'perspective', label: string, min: number, entries: readonly (LayerAnimation | undefined)[]) => {
    const state = across(entries, (a) => a[key]);
    return (
      <TextEdit
        key={`${key}:${state.mixed ? 'mixed' : num(state.value)}`}
        label={label}
        value={state.mixed ? '' : num(state.value)}
        placeholder={state.mixed ? 'Mixed' : 'Default'}
        disabled={!editable}
        onCommit={(text) => {
          const t = text.trim();
          let parsed = !t ? null : parseTiming(t, key, min);
          if (key === 'perspective' && parsed !== null && parsed !== undefined && parsed <= 0) parsed = undefined;
          if (parsed === undefined) {
            setError(key === 'perspective' ? `${label} must be a positive number.` : `${label} must be ${min}–600000 ms.`);
            return false;
          }
          patch(index, key, parsed === null ? undefined : parsed, `Change animation ${label.toLowerCase()}`);
          return true;
        }}
      />
    );
  };

  const rows: ReactNode[] = [];
  for (let index = 0; index < rowCount; index++) {
    const entries = rowEntries(targets, index);
    const first = entries.find((a): a is LayerAnimation => !!a);
    if (!first) continue;
    const srcState = across(entries, sourceKey);
    const open = expanded === index;
    const customOptions: [string, string][] = Object.keys(keyframes).map((name) => [`custom:${name}`, name]);
    const missingCustom = entries
      .filter((a): a is LayerAnimation => !!a?.keyframesRef)
      .map((a) => a.keyframesRef!)
      .filter((name, i, all) => !Object.hasOwn(keyframes, name) && all.indexOf(name) === i);
    const sourceOptions: [string, string][] = [
      ...ANIMATION_PRESET_IDS.map((id): [string, string] => [`preset:${id}`, ANIMATION_PRESETS[id].label]),
      ...(customOptions.length ? [['__keyframes-heading', 'Custom keyframes'] as [string, string], ...customOptions] : []),
      ...missingCustom.map((name): [string, string] => [`custom:${name}`, `${name} (missing)`]),
    ];
    const sourceValue = srcState.mixed ? '' : srcState.value ?? sourceKey(first);
    const summary = srcState.mixed ? 'Mixed' : sourceLabel(first, keyframes);
    const easingState = across(entries, (a) => a.easing);
    const easingKind = (e: AnimationEasing | undefined) => (e === undefined ? '' : typeof e === 'string' ? e : 'cubicBezier' in e ? '__cubic' : '__steps');
    const easingValue = easingState.mixed ? '' : easingKind(easingState.value);
    const iterationsState = across(entries, (a) => a.iterations);
    const triggerState = across(entries, (a) => a.trigger);
    const durationState = across(entries, (a) => a.durationMs);
    const directionState = across(entries, (a) => a.direction);
    const fillState = across(entries, (a) => a.fillMode);
    const isCubic = !easingState.mixed && typeof easingState.value === 'object' && easingState.value !== null && 'cubicBezier' in easingState.value;
    const stepsEasing = !easingState.mixed && typeof easingState.value === 'object' && easingState.value !== null && 'steps' in easingState.value ? easingState.value : undefined;
    const trigger = triggerState.mixed ? undefined : triggerState.value;
    /** Driven by the scroll position or the cursor: no clock, so no timing fields. */
    const follows = trigger === 'scroll' || trigger === 'pointer';
    rows.push(
      <div className={`anim-row${open ? ' open' : ''}`} key={`animation-${index}`}>
        <div className="anim-row-head">
          <button type="button" className="anim-row-toggle" aria-expanded={open} onClick={() => setExpanded(open ? undefined : index)}>
            <Icon name="chevronDown" size={12} />
            <span className="anim-row-title">{summary}</span>
            <span className="anim-row-meta">
              {follows ? (trigger === 'scroll' ? 'On scroll' : 'Follow cursor') : <>{(triggerState.mixed ? 'Mixed' : (triggerState.value ?? 'load'))} · {durationState.mixed ? 'Mixed' : `${num(durationState.value ?? effectiveDurationMs(first))} ms`}</>}
            </span>
          </button>
          <button type="button" className="dp-icon-btn" aria-label={`Move animation ${index + 1} up`} disabled={!editable || index === 0} onClick={() => run(({ targets: ts }) => ({ ops: moveAnimationOps(ts, index, -1), label: 'Move animation up' }))}>
            <Icon name="arrowUp" size={13} />
          </button>
          <button type="button" className="dp-icon-btn" aria-label={`Move animation ${index + 1} down`} disabled={!editable || index >= rowCount - 1} onClick={() => run(({ targets: ts }) => ({ ops: moveAnimationOps(ts, index, 1), label: 'Move animation down' }))}>
            <Icon name="arrowDown" size={13} />
          </button>
          <button type="button" className="dp-icon-btn" aria-label={`Remove animation ${index + 1}`} disabled={!editable} onClick={() => run(({ targets: ts }) => ({ ops: removeAnimationOps(ts, index), label: 'Remove animation' }))}>
            <Icon name="trash" size={13} />
          </button>
        </div>
        {missingCustom.length > 0 && <div className="anim-warning">Missing keyframes: {missingCustom.join(', ')}</div>}
        {open && (
          <div className="anim-row-body">
            <SelectEdit
              label="Animation"
              value={sourceValue}
              mixed={srcState.mixed}
              disabled={!editable}
              options={sourceOptions.filter(([v]) => v !== '__keyframes-heading')}
              onPick={(v) => {
                const [kind, name] = v.split(':', 2) as [string, string];
                run(({ targets: ts }) => ({ ops: setAnimationSourceOps(ts, index, kind === 'preset' ? { kind: 'preset', id: name as AnimationPresetId } : { kind: 'custom', name }), label: 'Change animation' }));
              }}
            />
            <div className="anim-grid">
              {!follows && numberField(index, 'durationMs', 'Duration', 1, entries)}
              {!follows && numberField(index, 'delayMs', 'Delay', 0, entries)}
              {!follows && <TextEdit
                key={`iterations:${iterationsState.mixed ? 'mixed' : String(iterationsState.value)}`}
                label="Iterations"
                value={iterationsState.mixed ? '' : iterationsState.value === undefined ? '' : String(iterationsState.value)}
                placeholder={iterationsState.mixed ? 'Mixed' : '1'}
                disabled={!editable}
                onCommit={(text) => {
                  const parsed = parseIterations(text);
                  if (parsed === undefined) {
                    setError('Iterations must be a number from 0.01 to 1000, or infinite.');
                    return false;
                  }
                  patch(index, 'iterations', parsed === null ? undefined : parsed, 'Change animation iterations');
                  return true;
                }}
              />}
              {!follows && numberField(index, 'posterTimeMs', 'Poster ms', 0, entries)}
              {numberField(index, 'perspective', 'Perspective', 0, entries)}
              <SelectEdit
                label="Trigger"
                value={triggerState.mixed ? '' : (triggerState.value ?? '')}
                mixed={triggerState.mixed}
                disabled={!editable}
                options={[['', 'Default (load)'], ['load', 'Load'], ['hover', 'Hover'], ['inView', 'In view'], ['scroll', 'On scroll'], ['pointer', 'Follow cursor'], ['prototype', 'Prototype']]}
                onPick={(v) => pickTrigger(index, v, first)}
              />
              <SelectEdit
                label="Direction"
                value={directionState.mixed ? '' : (directionState.value ?? '')}
                mixed={directionState.mixed}
                disabled={!editable}
                options={[['', 'Default'], ['normal', 'Normal'], ['reverse', 'Reverse'], ['alternate', 'Alternate'], ['alternate-reverse', 'Alternate reverse']]}
                onPick={(v) => patch(index, 'direction', v || undefined, 'Change animation direction')}
              />
              <SelectEdit
                label="Fill mode"
                value={fillState.mixed ? '' : (fillState.value ?? '')}
                mixed={fillState.mixed}
                disabled={!editable}
                options={[['', 'Default'], ['none', 'None'], ['forwards', 'Forwards'], ['backwards', 'Backwards'], ['both', 'Both']]}
                onPick={(v) => patch(index, 'fillMode', v || undefined, 'Change animation fill mode')}
              />
              <SelectEdit
                label="Easing"
                value={easingValue}
                mixed={easingState.mixed}
                disabled={!editable}
                options={[['', 'Default'], ...NAMED_EASINGS.map((e): [string, string] => [e, e]), ['__cubic', 'Cubic bezier'], ['__steps', 'Steps']]}
                onPick={(v) => {
                  const next = v === '' ? undefined : v === '__cubic' ? { cubicBezier: [0.4, 0, 0.2, 1] as [number, number, number, number] } : v === '__steps' ? { steps: 2, position: 'end' as const } : v;
                  patch(index, 'easing', next, 'Change animation easing');
                }}
              />
              {isCubic && (
                <TextEdit
                  key={`bezier:${formatCubicBezier(easingState.value)}`}
                  label="Bezier"
                  value={formatCubicBezier(easingState.value)}
                  placeholder="0.4, 0, 0.2, 1"
                  mono
                  disabled={!editable}
                  onCommit={(text) => {
                    const parsed = parseCubicBezier(text);
                    if (!parsed) {
                      setError('Cubic bezier must be four numbers; the first and third x values must be 0–1.');
                      return false;
                    }
                    patch(index, 'easing', parsed, 'Change cubic bezier easing');
                    return true;
                  }}
                />
              )}
              {stepsEasing && (
                <>
                  <TextEdit
                    key={`steps:${stepsEasing.steps}`}
                    label="Steps"
                    value={String(stepsEasing.steps)}
                    disabled={!editable}
                    onCommit={(text) => {
                      const n = parseNumber(text, { min: 1, max: 1000, int: true });
                      if (n === undefined) {
                        setError('Steps must be an integer from 1 to 1000.');
                        return false;
                      }
                      patch(index, 'easing', { ...stepsEasing, steps: n }, 'Change steps easing');
                      return true;
                    }}
                  />
                  <SelectEdit
                    label="Step position"
                    value={stepsEasing.position ?? 'end'}
                    disabled={!editable}
                    options={[
                      ['end', 'End'],
                      ['start', 'Start'],
                    ]}
                    onPick={(v) => patch(index, 'easing', { ...stepsEasing, position: v as 'start' | 'end' }, 'Change step position')}
                  />
                </>
              )}
              <SelectEdit
                label="Combine"
                value={first.composition ?? 'replace'}
                mixed={across(entries, (a) => a.composition).mixed}
                disabled={!editable}
                options={[['replace', 'Replace others'], ['add', 'Add to others']]}
                onPick={(v) => patch(index, 'composition', v === 'add' ? 'add' : undefined, 'Change how animations combine')}
              />
              {[0, 1].map((axis) => {
                const origin = across(entries, (a) => a.origin);
                const label = axis === 0 ? 'Pivot X' : 'Pivot Y';
                return (
                  <TextEdit
                    key={label}
                    label={label}
                    value={origin.mixed || !origin.value ? '' : formatLength(origin.value[axis as 0 | 1])}
                    placeholder={origin.mixed ? 'Mixed' : '50%'}
                    disabled={!editable}
                    onCommit={(text) => {
                      const v = text.trim() ? parseLength(text) : { pct: 0.5 };
                      if (v === undefined) {
                        setError(`${label} must be a number, or a percentage like 50%.`);
                        return false;
                      }
                      const next = [...(first.origin ?? [{ pct: 0.5 }, { pct: 0.5 }])];
                      next[axis] = v;
                      const centered = next.every((o) => typeof o === 'object' && o.pct === 0.5);
                      patch(index, 'origin', centered ? undefined : next, 'Change animation pivot');
                      return true;
                    }}
                  />
                );
              })}
            </div>
            {trigger && <TriggerFields trigger={trigger} entries={entries} first={first} editable={editable} onError={setError} patch={(key, value, label) => patch(index, key, value, label)} />}
          </div>
        )}
      </div>,
    );
  }

  const createKeyframes = (preset: AnimationPresetId | undefined) => {
    run(({ doc: d }) => {
      const table = keyframesOf(d);
      if (Object.keys(table).length >= KEYFRAMES_MAX) return undefined;
      const name = uniqueKeyframeName(table, preset ?? 'custom');
      const def = preset ? presetKeyframes(preset) : DEFAULT_KEYFRAMES;
      setKeyframesOpen(true);
      setEditing(name);
      return { ops: [{ op: 'setKeyframes', keyframes: { [name]: def } }], label: preset ? `Duplicate ${ANIMATION_PRESETS[preset].label} keyframes` : 'Add keyframes' };
    });
  };

  const keyframeItems: Item[] = [
    { label: 'Blank keyframes', icon: 'plus', run: () => { setCreateMenu(undefined); createKeyframes(undefined); } },
    ...ANIMATION_PRESET_IDS.map((id, i): Item => ({ label: `Duplicate ${ANIMATION_PRESETS[id].label}`, key: id, heading: i === 0 ? 'From preset' : undefined, run: () => { setCreateMenu(undefined); createKeyframes(id); } })),
  ];

  const editDef = editing ? keyframes[editing] : undefined;

  const commitDefinition = (name: string, make: (base: KeyframesDef) => KeyframesDef, label: string) => {
    run(({ doc: d }) => {
      const base = keyframesOf(d)[name];
      if (!base) return undefined;
      const next = make(base);
      const invalid = validateKeyframes(next);
      if (invalid) {
        setError(invalid);
        return undefined;
      }
      return { ops: [{ op: 'setKeyframes', keyframes: { [name]: next } }], label };
    });
  };

  return (
    <section className="dp-group" data-section="animation">
      <div className="dp-group-header">
        <h3>Animation</h3>
        <button type="button" className="dp-header-btn" aria-label="Add animation" disabled={!editable || targets.length === 0 || rowCount >= LAYER_ANIMATIONS_MAX} onClick={addDefault}>
          <Icon name="plus" size={13} />
        </button>
      </div>
      <div className="anim-motion-row">
        <button type="button" className="anim-motion-toggle" aria-pressed={playMotion} onClick={() => setPlayMotion(!playMotion)} title="Pause or resume layer animations in this window">
          <Icon name={playMotion ? 'pause' : 'play'} size={12} />
          <span>Preview motion</span>
          <strong>{playMotion ? 'On' : 'Off'}</strong>
        </button>
      </div>
      {differs && <div className="anim-note">Selected layers have different animations. Editing a row changes that position on every selected layer that has it.</div>}
      {error && <div className="anim-error" role="alert">{error}</div>}
      {!primaryList.length && !rowCount && <div className="anim-empty">{targets.length ? 'No animations. Add one to animate this layer.' : 'Select a layer to edit its animations.'}</div>}
      {rows}

      <div className="anim-keyframes">
        <div className="anim-keyframes-head">
          <button type="button" className="anim-subtoggle" aria-expanded={keyframesOpen} onClick={() => setKeyframesOpen(!keyframesOpen)}>
            <Icon name="chevronDown" size={12} />
            <span>Custom keyframes</span>
            <span className="anim-count">{Object.keys(keyframes).length}</span>
          </button>
          <button
            type="button"
            className="dp-header-btn"
            aria-label="Add keyframes"
            disabled={!editable || Object.keys(keyframes).length >= KEYFRAMES_MAX}
            onClick={(e) => setCreateMenu({ x: e.clientX, y: e.clientY })}
          >
            <Icon name="plus" size={13} />
          </button>
        </div>
        {keyframesOpen && (
          <div className="anim-keyframes-body">
            {Object.keys(keyframes).length === 0 && <div className="anim-empty">No custom keyframes yet.</div>}
            {Object.entries(keyframes).map(([name, def]) => (
              <div className={`anim-key-row${editing === name ? ' active' : ''}`} key={name}>
                <button type="button" className="anim-key-name" onClick={() => setEditing(editing === name ? undefined : name)}>
                  <span>{name}</span>
                  <span className="anim-row-meta">{def.steps.length} steps</span>
                </button>
                <button
                  type="button"
                  className="dp-icon-btn"
                  aria-label={`Delete keyframes ${name}`}
                  disabled={!editable}
                  onClick={() => {
                    const uses = keyframeUsages(doc, name);
                    if (uses.length) {
                      setError(`CONFLICT: keyframes "${name}" is used by ${uses.map((u) => u.nodeName).join(', ')}. Remove or change those animations first.`);
                      return;
                    }
                    run(() => ({ ops: [{ op: 'setKeyframes', keyframes: { [name]: null } }], label: `Delete keyframes ${name}` }));
                  }}
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            ))}
            {editing && editDef && <KeyframesEditor name={editing} def={editDef} editable={editable} table={keyframes} onError={setError} commitDefinition={commitDefinition} run={run} />}
          </div>
        )}
      </div>
      {createMenu && <Menu x={createMenu.x} y={createMenu.y} items={keyframeItems} onClose={() => setCreateMenu(undefined)} />}
    </section>
  );
}

/** Settings that only exist for one trigger. */
function TriggerFields({ trigger, entries, first, editable, onError, patch }: { trigger: NonNullable<LayerAnimation['trigger']>; entries: readonly (LayerAnimation | undefined)[]; first: LayerAnimation; editable: boolean; onError: (message: string) => void; patch: (key: keyof LayerAnimation, value: unknown, label: string) => void }) {
  const numeric = (label: string, value: string, placeholder: string, mixed: boolean, max: number | undefined, write: (n: number | undefined) => void) => (
    <TextEdit
      key={label}
      label={label}
      value={mixed ? '' : value}
      placeholder={mixed ? 'Mixed' : placeholder}
      disabled={!editable}
      onCommit={(text) => {
        const t = text.trim().replace(/(%|ms)$/, '');
        const n = t ? parseNumber(t, max === undefined ? {} : { min: 0, max }) : undefined;
        if (t && n === undefined) {
          onError(max === undefined ? `${label} must be a number.` : `${label} must be from 0 to ${max}.`);
          return false;
        }
        write(n);
        return true;
      }}
    />
  );
  if (trigger === 'hover') {
    const up = across(entries, (a) => a.hoverUp ?? 0);
    const levels = Array.from({ length: Math.min(HOVER_UP_MAX, Math.max(6, first.hoverUp ?? 0)) }, (_, i): [string, string] => [String(i + 1), i === 0 ? 'Parent' : `${i + 1} levels up`]);
    return (
      <div className="anim-trigger">
        <SwitchEdit label="Return smoothly" on={first.revert === true} disabled={!editable} onChange={(on) => patch('revert', on || undefined, on ? 'Turn on smooth return' : 'Turn off smooth return')} />
        <SelectEdit label="Hover over" value={up.mixed ? '' : String(up.value ?? 0)} mixed={up.mixed} disabled={!editable} options={[['0', 'This layer'], ...levels]} onPick={(v) => patch('hoverUp', Number(v) || undefined, 'Change hover target')} />
      </div>
    );
  }
  if (trigger === 'scroll') {
    const scroll = first.scroll ?? {};
    const mixed = across(entries, (a) => a.scroll).mixed;
    const page = scroll.source === 'page';
    const range = scroll.range ?? (page ? DEFAULT_PAGE_RANGE : DEFAULT_VIEW_RANGE);
    const k = page ? 1 : 100;
    const write = (next: NonNullable<LayerAnimation['scroll']>, label: string) => {
      const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined));
      patch('scroll', Object.keys(clean).length ? clean : undefined, label);
    };
    const end = (i: 0 | 1, label: string) =>
      numeric(`${label} ${page ? 'px' : '%'}`, formatNumber(+(range[i] * k).toFixed(3)), '', mixed, undefined, (n) => {
        const next: [number, number] = [range[0], range[1]];
        next[i] = n === undefined ? (page ? DEFAULT_PAGE_RANGE : DEFAULT_VIEW_RANGE)[i] : n / k;
        write({ ...scroll, range: next }, 'Change scroll range');
      });
    return (
      <div className="anim-trigger">
        {/* The two sources measure in different units, so a range does not carry over. */}
        <SelectEdit label="Scroll by" value={scroll.source ?? 'view'} mixed={mixed} disabled={!editable} options={[['view', 'Layer on screen'], ['page', 'Page']]} onPick={(v) => write({ source: v === 'page' ? 'page' : undefined, smoothMs: scroll.smoothMs }, 'Change scroll source')} />
        <div className="anim-grid">
          {end(0, 'Start')}
          {end(1, 'End')}
          {numeric('Smoothing ms', num(scroll.smoothMs), '0', mixed, 5000, (n) => write({ ...scroll, smoothMs: n || undefined }, 'Change scroll smoothing'))}
        </div>
      </div>
    );
  }
  if (trigger === 'pointer') {
    const pointer = first.pointer ?? { axis: 'x' as const };
    const mixed = across(entries, (a) => a.pointer).mixed;
    const write = (change: Partial<NonNullable<LayerAnimation['pointer']>>, label: string) => patch('pointer', Object.fromEntries(Object.entries({ ...pointer, ...change }).filter(([, v]) => v !== undefined)), label);
    return (
      <div className="anim-trigger">
        <div className="anim-grid">
          <SelectEdit label="Cursor moves" value={pointer.axis} mixed={mixed} disabled={!editable} options={[['x', 'Left to right'], ['y', 'Top to bottom']]} onPick={(v) => write({ axis: v as 'x' | 'y' }, 'Change cursor direction')} />
          <SelectEdit label="Over" value={pointer.area ?? 'self'} mixed={mixed} disabled={!editable} options={[['self', 'This layer'], ['board', 'Whole board']]} onPick={(v) => write({ area: v === 'board' ? 'board' : undefined }, 'Change cursor area')} />
          {numeric('Smoothing ms', num(pointer.smoothMs), '0', mixed, 5000, (n) => write({ smoothMs: n || undefined }, 'Change cursor smoothing'))}
        </div>
      </div>
    );
  }
  return null;
}

function KeyframesEditor({ name, def, editable, table, onError, commitDefinition, run }: { name: string; def: KeyframesDef; editable: boolean; table: Record<string, KeyframesDef>; onError: (message: string | undefined) => void; commitDefinition: (name: string, make: (base: KeyframesDef) => KeyframesDef, label: string) => void; run: (job: Job) => void }) {
  const commitStep = (index: number, make: (current: KeyframeStep) => KeyframeStep, label: string) =>
    commitDefinition(name, (base) => {
      const current = base.steps[index];
      return current ? setKeyframeStep(base, index, make(current)) : base;
    }, label);
  const invalid = (message: string) => {
    onError(message);
    return false;
  };
  const propNumber = (text: string, label: string): number | null | undefined => {
    const t = text.trim();
    if (!t) return null;
    const n = parseNumber(t);
    if (n === undefined) onError(`${label} must be a number.`);
    return n;
  };

  const stepEditor = (step: KeyframeStep, index: number) => {
    const props = step.props;
    const translate = props.translate;
    const scale = props.scale;
    const sx = scale === undefined ? '' : Array.isArray(scale) ? num(scale[0]) : num(scale);
    const sy = scale === undefined ? '' : Array.isArray(scale) ? num(scale[1]) : num(scale);
    const rotateValue = props.rotate;
    const rot3d = typeof rotateValue === 'object' && rotateValue !== null ? rotateValue : undefined;
    const is3d = rot3d !== undefined;
    const rot2d = typeof rotateValue === 'number' ? rotateValue : undefined;
    const writeProps = (update: (current: KeyframeProps) => KeyframeProps, label: string) => commitStep(index, (current) => ({ ...current, props: update(current.props) }), label);
    return (
      <div className="anim-step" key={`step-${index}`}>
        <div className="anim-step-head">
          <span>Step {index + 1}</span>
          <button type="button" className="dp-icon-btn" aria-label={`Delete step ${index + 1}`} disabled={!editable || def.steps.length <= 1} onClick={() => commitDefinition(name, (base) => removeKeyframeStep(base, index), 'Delete keyframe step')}>
            <Icon name="trash" size={12} />
          </button>
        </div>
        <div className="anim-step-grid">
          <TextEdit
            key={`offset:${index}:${step.offset}`}
            label="Offset %"
            value={formatNumber(step.offset * 100)}
            disabled={!editable}
            onCommit={(text) => {
              const n = parseNumber(text.replace(/%$/, ''), { min: 0, max: 100 });
              if (n === undefined) return invalid('Step offset must be between 0 and 100%.');
              commitStep(index, (current) => ({ ...current, offset: n / 100 }), 'Change keyframe offset');
              return true;
            }}
          />
          <TextEdit
            key={`opacity:${index}:${props.opacity}`}
            label="Opacity %"
            value={props.opacity === undefined ? '' : formatNumber(props.opacity * 100)}
            placeholder="—"
            disabled={!editable}
            onCommit={(text) => {
              const t = text.trim();
              let opacity: number | undefined;
              if (t) {
                const n = parseNumber(t.replace(/%$/, ''), { min: 0, max: 100 });
                if (n === undefined) return invalid('Opacity must be between 0 and 100%.');
                opacity = n / 100;
              }
              writeProps((current) => {
                const next = { ...current };
                if (opacity === undefined) delete next.opacity;
                else next.opacity = opacity;
                return next;
              }, 'Change keyframe opacity');
              return true;
            }}
          />
          {[0, 1].map((axis) => (
            <TextEdit
              key={`translate:${index}:${axis}:${translate?.[axis as 0 | 1]}`}
              label={axis === 0 ? 'Move X' : 'Move Y'}
              value={translate?.[axis as 0 | 1] === undefined ? '' : num(translate[axis as 0 | 1])}
              placeholder="—"
              disabled={!editable}
              onCommit={(text) => {
                const parsed = propNumber(text, axis === 0 ? 'Move X' : 'Move Y');
                if (parsed === undefined) return false;
                writeProps((current) => {
                  const next = { ...current };
                  const currentTranslate = current.translate;
                  const cur: [number, number] = [currentTranslate?.[0] ?? 0, currentTranslate?.[1] ?? 0];
                  if (parsed === null && (currentTranslate?.[axis === 0 ? 1 : 0] ?? 0) === 0) delete next.translate;
                  else {
                    cur[axis as 0 | 1] = parsed ?? 0;
                    next.translate = cur;
                  }
                  return next;
                }, 'Change keyframe translation');
                return true;
              }}
            />
          ))}
          {[0, 1].map((axis) => (
            <TextEdit
              key={`scale:${index}:${axis}:${Array.isArray(scale) ? scale[axis as 0 | 1] : scale}`}
              label={axis === 0 ? 'Scale X' : 'Scale Y'}
              value={axis === 0 ? sx : sy}
              placeholder="—"
              disabled={!editable}
              onCommit={(text) => {
                const parsed = propNumber(text, axis === 0 ? 'Scale X' : 'Scale Y');
                if (parsed === undefined) return false;
                writeProps((current) => {
                  const next = { ...current };
                  const currentScale = current.scale;
                  const cur: [number, number] = [Array.isArray(currentScale) ? currentScale[0] : (currentScale ?? 1), Array.isArray(currentScale) ? currentScale[1] : (currentScale ?? 1)];
                  if (parsed === null && (Array.isArray(currentScale) ? currentScale[axis === 0 ? 1 : 0] : (currentScale ?? 1)) === 1) delete next.scale;
                  else {
                    cur[axis as 0 | 1] = parsed ?? 1;
                    next.scale = cur[0] === cur[1] ? cur[0] : cur;
                  }
                  return next;
                }, 'Change keyframe scale');
                return true;
              }}
            />
          ))}
          <SelectEdit
            label="Rotate"
            value={is3d ? '3d' : '2d'}
            disabled={!editable}
            options={[['2d', '2D'], ['3d', '3D']]}
            onPick={(v) => {
              writeProps((current) => {
                const next = { ...current };
                const rotate = current.rotate;
                const angle = typeof rotate === 'number' ? rotate : rotate?.angle ?? 0;
                next.rotate = v === '3d' ? { x: 0, y: 0, z: 1, angle } : angle;
                return next;
              }, 'Change keyframe rotation type');
            }}
          />
          {!is3d && (
            <TextEdit
              key={`rotate:${index}:${rot2d}`}
              label="Angle °"
              value={rot2d === undefined ? '' : num(rot2d)}
              placeholder="—"
              disabled={!editable}
              onCommit={(text) => {
                const parsed = propNumber(text, 'Rotation angle');
                if (parsed === undefined) return false;
                writeProps((current) => {
                  const next = { ...current };
                  if (parsed === null) delete next.rotate;
                  else next.rotate = parsed;
                  return next;
                }, 'Change keyframe rotation');
                return true;
              }}
            />
          )}
          {is3d && rot3d && (
            <>
              {(['x', 'y', 'z', 'angle'] as const).map((key) => (
                <TextEdit
                  key={`rot3:${index}:${key}:${rot3d[key]}`}
                  label={key === 'angle' ? 'Angle °' : `Axis ${key.toUpperCase()}`}
                  value={num(rot3d[key])}
                  disabled={!editable}
                  onCommit={(text) => {
                    const parsed = propNumber(text, `Rotation ${key}`);
                    if (parsed === undefined || parsed === null) return invalid(`Rotation ${key} must be a number.`);
                    writeProps((current) => ({ ...current, rotate: typeof current.rotate === 'object' && current.rotate !== null ? { ...current.rotate, [key]: parsed } : current.rotate }), 'Change 3D keyframe rotation');
                    return true;
                  }}
                />
              ))}
            </>
          )}
          {fieldsOf(step).flatMap((f) =>
            f.inputs.map((input) => (
              <TextEdit
                key={`${f.prop}:${input.label}`}
                label={input.label}
                value={input.read(props[f.prop]!)}
                mono={input.mono ?? false}
                disabled={!editable}
                onCommit={(text) => {
                  // Clearing the field takes the property out of this step.
                  if (!text.trim()) writeProps((current) => withProp(current, f.prop, undefined), `Remove keyframe ${f.label.toLowerCase()}`);
                  else {
                    const next = input.write(props[f.prop]!, text);
                    if (next === undefined) return invalid(input.hint);
                    writeProps((current) => withProp(current, f.prop, input.write(current[f.prop] ?? f.start, text) ?? next), `Change keyframe ${f.label.toLowerCase()}`);
                  }
                  return true;
                }}
              />
            )),
          )}
          {index < def.steps.length - 1 && (
            <StepEasingEdit
              value={step.easing}
              disabled={!editable}
              onError={onError}
              onChange={(easing) =>
                commitStep(
                  index,
                  ({ easing: _old, ...current }) => ({ ...current, ...(easing !== undefined ? { easing } : {}) }),
                  'Change keyframe easing',
                )
              }
            />
          )}
        </div>
        <Select
          size="sm"
          className="anim-add-prop"
          aria-label={`Add property to step ${index + 1}`}
          value={undefined}
          placeholder="Add property"
          leadingIcon="plus"
          disabled={!editable}
          options={KEYFRAME_FIELDS.filter((f) => props[f.prop] === undefined).map((f) => ({ value: f.prop as string, label: f.label }))}
          onChange={(prop) => {
            const f = KEYFRAME_FIELDS.find((x) => x.prop === prop);
            if (f) commitDefinition(name, (base) => (base.steps[index] ? setKeyframeStep(base, index, { ...base.steps[index], props: withProp(base.steps[index].props, f.prop, startValue(base.steps, index, f)) }) : base), `Add keyframe ${f.label.toLowerCase()}`);
          }}
        />
      </div>
    );
  };

  return (
    <div className="anim-key-editor">
      <div className="anim-key-edit-head">
        <TextEdit
          key={`name:${name}`}
          label="Name"
          value={name}
          mono
          disabled={!editable}
          onCommit={(text) => {
            const next = text.trim();
            if (next === name) return true;
            if (!validKeyframeName(next)) return invalid('Keyframes names must use lowercase letters, numbers, and hyphens, and start with a letter or number.');
            if (Object.hasOwn(table, next)) return invalid(`Keyframes "${next}" already exists.`);
            run(({ doc: d }) => (Object.hasOwn(keyframesOf(d), next) ? undefined : { ops: [{ op: 'renameKeyframe', from: name, to: next }], label: `Rename keyframes to ${next}` }));
            return true;
          }}
        />
        <button type="button" className="dp-header-btn" disabled={!editable || def.steps.length >= KEYFRAME_STEPS_MAX} onClick={() => commitDefinition(name, (base) => addKeyframeStep(base), 'Add keyframe step')}>
          <Icon name="plus" size={13} /> Step
        </button>
      </div>
      {def.steps.map(stepEditor)}
    </div>
  );
}
