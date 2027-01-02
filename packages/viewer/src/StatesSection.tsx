// States section of the Prototype panel (plan-states-editor). Board selected: its switches, each with its states as chips.
// Layer selected: how that layer looks in the state that is picked. Picking a state shows it on the canvas; only the other
// edits are saved, one commit each. The ops come from stateModel.ts and stateStarters.ts.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { STATE_DURATION_DEFAULT, SWITCH_AUTO_MAX, SWITCH_AUTO_MIN, SWITCH_STATES_MAX, SWITCH_STATES_MIN, type KeyframeProps, type LakarDocument, type StateStyle, type Switch } from '@lakar/schema';
import { SelectEdit, SwitchEdit, TextEdit, useDraft } from './AnimationFields';
import { formatCubicBezier, NAMED_EASINGS, parseCubicBezier } from './animationModel';
import { commitErrorText, type Commit, type Queue } from './commitQueue';
import { formatNumber, parseNumber } from './designValues';
import { Menu, type Item } from './FileMenu';
import { indexGeo, type GeoNode } from './gesture';
import { Icon, type IconName } from './icons';
import { KeyframePropFields } from './KeyframePropFields';
import { KEYFRAME_FIELDS, withProp, type KeyframeField } from './keyframeFields';
import { newId } from './newId';
import { Select } from './Select';
import {
  addState,
  addSwitch,
  addSwitchProblem,
  boardOf,
  boardSwitches,
  firstState,
  lookIn,
  looksAt,
  moveState,
  patchSwitch,
  refused,
  removeState,
  removeSwitch,
  renameState,
  renameSwitch,
  setLook,
  shownLayers,
  stateNameProblem,
  valueNow,
  type Look,
  type Raw,
  type Result,
  type StatePreview,
} from './stateModel';
import { starter, type StarterKind } from './stateStarters';

const STARTERS: { kind: StarterKind; label: string; icon: IconName; what: string }[] = [
  { kind: 'tabs', label: 'Make tabs', icon: 'panelTop', what: 'One panel at a time, with a button for each.' },
  { kind: 'carousel', label: 'Make carousel', icon: 'arrowLeftRight', what: 'Slides that move on and back.' },
  { kind: 'openClose', label: 'Make open and close', icon: 'toggleRight', what: 'A layer that shows after a click.' },
];
const AUTO_START_MS = 4000;
const SHOWN_MS = 60;

export type StatesProps = {
  doc: LakarDocument;
  selection: readonly string[];
  /** Selected layer as it applies (with overrides), or the board; undefined without a selection. */
  selected: Raw | undefined;
  editable: boolean;
  onCommit: Commit;
  /** States shown on the canvas now, and how to show others; undefined = the first ones. */
  preview?: StatePreview | undefined;
  onPreview?: ((next: StatePreview | undefined) => void) | undefined;
  /** Measured layers of the page (the carousel needs to know where its slides are). */
  scene?: (() => readonly GeoNode[]) | undefined;
  onSelect?: ((ids: string[]) => void) | undefined;
};

export function StatesSection({ doc, selection, selected, editable, queue, preview, onPreview, scene, onSelect }: Omit<StatesProps, 'onCommit'> & { /** Shared with the other edits of the panel. */ queue: Queue<LakarDocument> }) {
  const [error, setError] = useState<string | undefined>(undefined);
  const [menu, setMenu] = useState<{ x: number; y: number; items: (close: () => void) => Item[] } | undefined>(undefined);
  /** The state picked last: its look is the one being edited. */
  const [picked, setPicked] = useState<{ switchId: string; state: string } | undefined>(undefined);
  const address = selection[selection.length - 1];
  const board = useMemo(() => (address ? boardOf(doc, address) : undefined), [doc, address]);
  const switches = boardSwitches(doc, board);
  const layer = selected && board && address !== board.id ? selected : undefined;

  /** Commit the edit `make` gives for the newest document; a refusal is shown instead. */
  const run = (make: (doc: LakarDocument, board: Raw) => (Result & { done?: () => void }) | undefined) => {
    setError(undefined);
    queue((now) => {
      const on = address ? boardOf(now, address) : undefined;
      const made = on && make(now, on);
      if (!made) return undefined;
      if (refused(made)) {
        setError(made.error);
        return undefined;
      }
      return { ...made, failed: (e) => setError(commitErrorText(e)) };
    });
  };

  // ---- preview: only states that exist, only while something on that board is selected ----
  const states = useMemo(() => {
    const out: Record<string, string> = {};
    if (preview && board && preview.boardId === board.id) for (const s of switches) if (Object.hasOwn(preview.states, s.id) && s.states.includes(preview.states[s.id]!)) out[s.id] = preview.states[s.id]!;
    return out;
    // `switches` follows from doc and board.
  }, [preview, board, doc]);
  const showing = switches.flatMap((s) => (states[s.id] === undefined ? [] : [states[s.id]!]));
  const previewRef = useRef(onPreview);
  previewRef.current = onPreview;
  const previewNow = useRef(preview);
  previewNow.current = preview;
  /** A commit can finish after the section is gone; the canvas then stays as it is. */
  const here = useRef(true);
  const show = (next: StatePreview | undefined) => here.current && previewRef.current?.(next);
  const away = preview !== undefined && preview.boardId !== board?.id;
  useEffect(() => {
    if (away) previewRef.current?.(undefined);
  }, [away]);
  // Another tab of the panel: nobody would see why the canvas looks different.
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      previewRef.current?.(undefined);
    };
  }, []);
  const pick = (s: Switch, state: string) => {
    setPicked({ switchId: s.id, state });
    if (board) show({ boardId: board.id, states: { ...states, [s.id]: state } });
  };
  const stop = () => show(undefined);
  /** A state that is shown stays shown under its new name. */
  const renamed = (boardId: string, switchId: string, from: string, to: string) => {
    const now = previewNow.current;
    if (now?.boardId !== boardId || now.states[switchId] !== from) return;
    setPicked((p) => (p?.switchId === switchId && p.state === from ? { switchId, state: to } : p));
    show({ boardId, states: { ...now.states, [switchId]: to } });
  };
  // What was refused belongs to the layer and the state it was for.
  useEffect(() => setError(undefined), [address, picked?.switchId, picked?.state]);
  /** A chip stays picked only as long as the canvas shows it. */
  const isPicked = (s: Switch) => picked?.switchId === s.id && states[s.id] === picked.state;

  const starters = useMemo(() => STARTERS.map((s) => ({ ...s, found: starter(s.kind, doc, selection) })), [doc, selection]);
  const make = (kind: StarterKind) => {
    run((now) => {
      const found = starter(kind, now, selection);
      if (refused(found)) return found;
      const index = indexGeo(scene?.() ?? []);
      const plan = found.plan({
        id: newId,
        box: (id) => {
          const b = index.get(id)?.box;
          return b && (b.w > 0 || b.h > 0) ? b : undefined;
        },
      });
      return refused(plan) ? plan : { ops: plan.ops, label: plan.label, done: () => onSelect?.(plan.select) };
    });
  };
  // A starter measures the slides where they are at the start: another state that is shown goes first.
  const [waiting, setWaiting] = useState<StarterKind | undefined>(undefined);
  const start = (kind: StarterKind) => {
    if (!showing.length) return make(kind);
    stop();
    setWaiting(kind);
  };
  const makeRef = useRef(make);
  makeRef.current = make;
  useEffect(() => {
    if (!waiting || preview) return;
    // The canvas has the first states by now; its places are measured with the next render.
    const timer = setTimeout(() => {
      setWaiting(undefined);
      makeRef.current(waiting);
    }, SHOWN_MS);
    return () => clearTimeout(timer);
  }, [waiting, preview]);
  const addProblem = board ? addSwitchProblem(doc, board) : 'Select a board first.';
  const add = () => run((d, b) => addSwitch(d, b));

  /** Value a look starts with: what the canvas shows, so that adding it changes nothing yet. */
  const shownValue = (f: KeyframeField): NonNullable<KeyframeProps[typeof f.prop]> => {
    let value: unknown;
    for (const l of looksAt(doc, address!, layer)) {
      const s = switches.find((x) => x.id === l.switch);
      if (s && l.states.includes(states[s.id] ?? firstState(s))) value = l.props?.[f.prop] ?? value;
    }
    const now = shownLayers(doc)(address!);
    return structuredClone(value ?? (now && valueNow(now, f.prop, indexGeo(scene?.() ?? []).get(address!)?.box)) ?? f.start) as never;
  };

  const openMenu = (e: MouseEvent<HTMLElement>, items: (close: () => void) => Item[]) => {
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ x: r.right - 200, y: r.bottom + 4, items });
  };
  const addItems = (close: () => void): Item[] => {
    const item = (label: string, icon: IconName, problem: string | undefined, go: () => void): Item => ({
      label,
      icon,
      disabled: problem !== undefined,
      ...(problem !== undefined ? { title: problem } : {}),
      run: () => {
        close();
        go();
      },
    });
    return [item('Add states', 'plus', addProblem, add), ...starters.map((s) => item(s.label, s.icon, refused(s.found) ? s.found.error : undefined, () => start(s.kind)))];
  };

  return (
    <section className="proto-section proto-states" aria-label="States">
      <div className="proto-states-head">
        <h3>States</h3>
        {board && switches.length > 0 && (
          <button type="button" className="proto-icon-btn" aria-label="Add states" title="Add states" aria-haspopup="menu" disabled={!editable} onClick={(e) => openMenu(e, addItems)}>
            <Icon name="plus" size={13} />
          </button>
        )}
      </div>
      {showing.length > 0 && (
        <div className="proto-showing" role="status">
          <span>Showing {showing.join(', ')}</span>
          <button type="button" aria-label="Stop showing" title="Back to the first states (Esc)" onClick={stop}>
            <Icon name="x" size={12} />
          </button>
        </div>
      )}
      {error && (
        <div className="anim-error" role="alert">
          {error}
        </div>
      )}
      {!board && <p className="proto-hint">{selected ? 'Put this layer on a board to give it states.' : 'Select a board or a layer on it to show and change states.'}</p>}
      {board && switches.length === 0 && (
        <>
          <p className="proto-hint">A board can change while people use it: tabs, a carousel, a menu that opens.</p>
          <div className="proto-starters">
            {starters.map((s) => {
              const why = refused(s.found) ? s.found.error : undefined;
              return (
                <button key={s.kind} type="button" className="proto-starter" disabled={!editable || why !== undefined} aria-label={s.label} aria-describedby={`starter-${s.kind}`} onClick={() => start(s.kind)}>
                  <Icon name={s.icon} size={14} />
                  <span>
                    <b>{s.label}</b>
                    <small id={`starter-${s.kind}`}>{why ?? s.what}</small>
                  </span>
                </button>
              );
            })}
          </div>
          <button type="button" className="proto-add" disabled={!editable} onClick={add}>
            <Icon name="plus" size={12} /> Add states
          </button>
        </>
      )}
      {board && !layer && switches.map((s) => <SwitchRow key={`${board.id}:${s.id}`} sw={s} shown={states[s.id] ?? firstState(s)} picked={isPicked(s)} editable={editable} onPick={(state) => pick(s, state)} run={run} onMenu={openMenu} onRenamed={(from, to) => renamed(board.id, s.id, from, to)} />)}
      {board && layer && switches.length > 0 && (
        <LayerLooks key={address} address={address!} layer={layer} list={looksAt(doc, address!, layer)} switches={switches} states={states} picked={switches.find(isPicked)} editable={editable} onPick={pick} run={run} shownValue={shownValue} onError={setError} />
      )}
      {menu && <Menu x={menu.x} y={menu.y} items={menu.items(() => setMenu(undefined))} onClose={() => setMenu(undefined)} />}
    </section>
  );
}

type Run = (make: (doc: LakarDocument, board: Raw) => (Result & { done?: () => void }) | undefined) => void;

type Rename = { editing: string | undefined; begin: (state: string) => void; save: (state: string, name: string) => void; end: () => void; problem: (state: string, name: string) => string | undefined };

/** The name of a state while it is changed. Enter and leaving the input save it, Escape does not. */
function ChipInput({ state, rename, onProblem, problem, onLeave }: { state: string; rename: Rename; problem: string | undefined; onProblem: (why: string | undefined) => void; /** Done with the keyboard: back to the chip. */ onLeave: () => void }) {
  // A name that cannot be used is not saved; the reason was shown while typing.
  const draft = useDraft(state, (name) => void (!rename.problem(state, name) && name.trim() !== state && rename.save(state, name.trim())), true);
  const end = () => {
    onProblem(undefined);
    rename.end();
  };
  return (
    <input
      className={`proto-chip-input${problem ? ' invalid' : ''}`}
      aria-label={`Name of state ${state}`}
      aria-invalid={problem !== undefined}
      title={problem}
      value={draft.shown}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => {
        draft.set(e.currentTarget.value);
        onProblem(rename.problem(state, e.currentTarget.value));
      }}
      onBlur={() => {
        draft.commit();
        end();
      }}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const why = rename.problem(state, e.currentTarget.value);
          if (why) return onProblem(why);
          draft.commit();
        } else if (e.key === 'Escape') draft.drop();
        else return;
        onLeave();
        end();
      }}
    />
  );
}

/** The states of a switch in order; one is always shown. */
function Chips({ sw, shown, marked, onPick, rename }: { sw: Switch; shown: string; /** States in which the selected layer looks different. */ marked?: ReadonlySet<string>; onPick: (state: string) => void; rename?: Rename | undefined }) {
  const [problem, setProblem] = useState<string | undefined>(undefined);
  /** The chip that gets the focus back after its name was typed. */
  const back = useRef<number | undefined>(undefined);
  return (
    <>
      {sw.states.map((state, i) =>
        rename?.editing === state ? (
          <ChipInput key={`edit:${state}`} state={state} rename={rename} problem={problem} onProblem={setProblem} onLeave={() => (back.current = i)} />
        ) : (
          <button
            // By place, so a chip keeps the focus when its state gets another name.
            key={i}
            ref={(el) => {
              if (!el || back.current !== i) return;
              back.current = undefined;
              el.focus();
            }}
            type="button"
            className={`proto-chip${state === shown ? ' shown' : ''}${marked?.has(state) ? ' marked' : ''}`}
            aria-pressed={state === shown}
            title={`${state === firstState(sw) ? 'Shown first. ' : ''}${marked?.has(state) ? 'This layer looks different here. ' : ''}${rename ? 'Double-click to rename' : ''}`.trim() || undefined}
            onClick={() => onPick(state)}
            onDoubleClick={() => rename?.begin(state)}
            onKeyDown={(e) => {
              if (e.key === 'F2' && rename) {
                e.preventDefault();
                rename.begin(state);
              }
            }}
          >
            {state}
          </button>
        ),
      )}
      {problem && (
        <p className="proto-chip-problem" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}

function SwitchRow({ sw, shown, picked, editable, onPick, run, onMenu, onRenamed }: { sw: Switch; shown: string; picked: boolean; editable: boolean; onPick: (state: string) => void; run: Run; onMenu: (e: MouseEvent<HTMLElement>, items: (close: () => void) => Item[]) => void; onRenamed: (from: string, to: string) => void }) {
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [autoProblem, setAutoProblem] = useState<string | undefined>(undefined);
  const first = firstState(sw);
  const set = (patch: Parameters<typeof patchSwitch>[3], label: string) => run((d, b) => patchSwitch(d, b, sw.id, patch, label));
  const full = sw.states.length >= SWITCH_STATES_MAX;
  const items = (close: () => void): Item[] => {
    const at = sw.states.indexOf(shown);
    const go = (f: () => void) => () => {
      close();
      f();
    };
    return [
      { label: 'Start here', heading: `State “${shown}”`, icon: 'flag', checked: shown === first, run: go(() => shown !== first && set({ initial: shown }, `Start with ${shown}`)) },
      { label: 'Rename', icon: 'pencil', run: go(() => setEditing(shown)) },
      { label: 'Move earlier', icon: 'arrowUp', disabled: at <= 0, run: go(() => run((d, b) => moveState(d, b, sw.id, shown, -1))) },
      { label: 'Move later', icon: 'arrowDown', disabled: at >= sw.states.length - 1, run: go(() => run((d, b) => moveState(d, b, sw.id, shown, 1))) },
      { label: 'Delete state', icon: 'trash', danger: true, disabled: sw.states.length <= SWITCH_STATES_MIN, ...(sw.states.length <= SWITCH_STATES_MIN ? { title: `There are always at least ${SWITCH_STATES_MIN} states.` } : {}), run: go(() => run((d, b) => removeState(d, b, sw.id, shown))) },
      { label: 'Loop', heading: sw.name, separator: true, icon: 'refresh', checked: sw.loop === true, run: go(() => set({ loop: !sw.loop }, sw.loop ? 'Stop looping states' : 'Loop states')) },
      { label: 'Change by itself', icon: 'clock', checked: sw.autoMs !== undefined, run: go(() => set({ autoMs: sw.autoMs === undefined ? AUTO_START_MS : undefined }, sw.autoMs === undefined ? 'Change states by themselves' : 'Stop changing states by themselves')) },
      { label: 'Delete', key: 'delete-all', icon: 'trash', danger: true, separator: true, run: go(() => run((d, b) => removeSwitch(d, b, sw.id))) },
    ];
  };
  const name = useDraft(sw.name, (text) => void (text.trim() && text.trim() !== sw.name && run((d, b) => renameSwitch(d, b, sw.id, text.trim()))), true);
  const auto = useDraft(
    sw.autoMs === undefined ? '' : String(sw.autoMs / 1000),
    (text) => {
      const ms = Math.round(Number(text) * 1000);
      const ok = ms >= SWITCH_AUTO_MIN && ms <= SWITCH_AUTO_MAX;
      setAutoProblem(ok ? undefined : `Use ${SWITCH_AUTO_MIN / 1000} to ${SWITCH_AUTO_MAX / 1000} seconds.`);
      if (ok && ms !== sw.autoMs) set({ autoMs: ms }, 'Change time between states');
    },
    true,
  );
  const facts = [...(first !== sw.states[0] ? [`Starts with ${first}`] : []), ...(sw.loop ? ['Loops'] : [])];
  return (
    <div className="proto-switch" role="group" aria-label={sw.name}>
      <div className="proto-row">
        <input
          className="proto-name"
          value={name.shown}
          aria-label="Name of these states"
          disabled={!editable}
          onChange={(e) => name.set(e.currentTarget.value)}
          onBlur={name.commit}
          onKeyDown={(e) => {
            if (e.key === 'Escape') name.drop();
            if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
          }}
        />
        <button type="button" className="proto-icon-btn" aria-label={`Options for ${sw.name}`} title="Options" aria-haspopup="menu" disabled={!editable} onClick={(e) => onMenu(e, items)}>
          <Icon name="ellipsis" size={13} />
        </button>
      </div>
      <div className="proto-chips">
        <Chips
          sw={sw}
          shown={shown}
          onPick={onPick}
          rename={
            editable
              ? {
                  editing,
                  begin: setEditing,
                  problem: (state, name) => stateNameProblem(sw, state, name),
                  end: () => setEditing(undefined),
                  save: (state, to) =>
                    run((d, b) => {
                      const made = renameState(d, b, sw.id, state, to);
                      return refused(made) ? made : { ...made, done: () => onRenamed(state, to) };
                    }),
                }
              : undefined
          }
        />
        <button type="button" className="proto-chip add" aria-label={`Add a state to ${sw.name}`} title={full ? `There can be up to ${SWITCH_STATES_MAX} states.` : 'Add a state'} disabled={!editable || full} onClick={() => run((d, b) => addState(d, b, sw.id))}>
          <Icon name="plus" size={11} />
        </button>
      </div>
      {facts.length > 0 && <p className="proto-facts">{facts.join(' · ')}</p>}
      {sw.autoMs !== undefined && (
        <>
          <label className="proto-auto">
            Change by itself every
            <input
              className="proto-num"
              type="number"
              min={SWITCH_AUTO_MIN / 1000}
              max={SWITCH_AUTO_MAX / 1000}
              step={0.5}
              value={auto.shown}
              disabled={!editable}
              aria-label="Seconds between states"
              onChange={(e) => auto.set(e.currentTarget.value)}
              onBlur={auto.commit}
              onKeyDown={(e) => {
                if (e.key === 'Escape') auto.drop();
                if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
              }}
            />
            s
          </label>
          {autoProblem && (
            <p className="proto-chip-problem" role="alert">
              {autoProblem}
            </p>
          )}
        </>
      )}
      {picked && <p className="proto-facts">Select a layer to change how it looks in “{shown}”.</p>}
    </div>
  );
}

const CURVE = 'curve';

function LayerLooks({ address, layer, list, switches, states, picked, editable, onPick, run, shownValue, onError }: { address: string; layer: Raw; list: readonly StateStyle[]; switches: readonly Switch[]; states: Readonly<Record<string, string>>; picked: Switch | undefined; editable: boolean; onPick: (s: Switch, state: string) => void; run: Run; shownValue: (f: KeyframeField) => NonNullable<KeyframeProps[keyof KeyframeProps]>; onError: (message: string | undefined) => void }) {
  const state = picked && states[picked.id];
  const look = picked && state !== undefined ? lookIn(list, picked.id, state) : undefined;
  const isFirst = picked !== undefined && state === firstState(picked);
  const props = look?.props ?? {};
  const write = (change: (look: Look) => Look | undefined, label: string) => {
    if (!picked || state === undefined) return;
    run((d, b) => setLook(d, b, address, picked.id, state, change, label));
  };
  const writeProps = (update: (current: KeyframeProps) => KeyframeProps, label: string) => write((l) => ({ ...l, props: update(l.props ?? {}) }), label);
  const time = (key: 'durationMs' | 'delayMs', label: string, fallback: number) => (
    <TextEdit
      keep
      label={label}
      value={look?.[key] === undefined ? '' : formatNumber(look[key])}
      placeholder={String(fallback)}
      disabled={!editable || !look}
      onCommit={(text) => {
        const n = text.trim() ? parseNumber(text.trim().replace(/ms$/, ''), { min: 0, max: 600000, int: true }) : undefined;
        if (text.trim() && n === undefined) {
          onError(`${label} must be a whole number of milliseconds.`);
          return false;
        }
        write(({ [key]: _old, ...l }) => ({ ...l, ...(n !== undefined ? { [key]: n } : {}) }), `Change state ${label.toLowerCase()}`);
        return true;
      }}
    />
  );
  const curve = typeof look?.easing === 'object' && 'cubicBezier' in look.easing ? look.easing : undefined;
  const easing = curve ? CURVE : typeof look?.easing === 'object' ? 'steps' : (look?.easing ?? 'easeOut');
  return (
    <>
      {switches.map((s) => (
        <div key={s.id} className="proto-switch" role="group" aria-label={s.name}>
          <p className="proto-switch-name">{s.name}</p>
          <div className="proto-chips">
            <Chips sw={s} shown={states[s.id] ?? firstState(s)} marked={new Set(list.filter((l) => l.switch === s.id).flatMap((l) => l.states))} onPick={(x) => onPick(s, x)} />
          </div>
        </div>
      ))}
      {!picked && <p className="proto-hint">Pick a state to see it on the canvas and change how {layer.name} looks in it.</p>}
      {picked && (
        <div className="proto-look" role="group" aria-label={`${layer.name} in ${state}`}>
          <p className="proto-target">
            <Icon name="eye" size={11} /> {layer.name} in “{state}”
          </p>
          {isFirst && <p className="proto-hint">{look ? `“${state}” shows first, and the layer has its own look here.` : `“${state}” shows first, so the layer itself is how it looks here. Change it in the Design tab.`}</p>}
          <SwitchEdit label="Hidden here" on={look?.hidden === true} disabled={!editable} onChange={(on) => write(({ hidden: _old, ...l }) => (on ? { ...l, hidden: true } : l), on ? `Hide in ${state}` : `Show in ${state}`)} />
          {(!isFirst || look?.props) && (
            <>
              <div className="anim-step-grid">
                <KeyframePropFields key={`${picked.id}:${state}`} props={props} what="state" disabled={!editable} write={writeProps} onError={onError} keep />
              </div>
              <Select
                size="sm"
                className="anim-add-prop"
                aria-label="Add a value to this state"
                value={undefined}
                placeholder="Add property"
                leadingIcon="plus"
                disabled={!editable}
                options={KEYFRAME_FIELDS.filter((f) => props[f.prop] === undefined).map((f) => ({ value: f.prop as string, label: f.label }))}
                onChange={(prop) => {
                  const f = KEYFRAME_FIELDS.find((x) => x.prop === prop);
                  const value = f && shownValue(f);
                  if (f) writeProps((current) => withProp(current, f.prop, value), `Add state ${f.label.toLowerCase()}`);
                }}
              />
            </>
          )}
          {look && (
            <div className="anim-step-grid proto-timing">
              {time('durationMs', 'Time ms', STATE_DURATION_DEFAULT)}
              {time('delayMs', 'Delay ms', 0)}
              <SelectEdit
                label="Easing"
                value={easing}
                disabled={!editable}
                options={[...NAMED_EASINGS.map((e): [string, string] => [e, e]), [CURVE, 'Cubic bezier'], ...(easing === 'steps' ? [['steps', 'Steps'] as [string, string]] : [])]}
                onPick={(v) => v !== 'steps' && write((l) => ({ ...l, easing: v === CURVE ? { cubicBezier: [0.4, 0, 0.2, 1] } : (v as NonNullable<Look['easing']>) }), 'Change state easing')}
              />
              {curve && (
                <TextEdit
                  keep
                  label="Curve"
                  value={formatCubicBezier(curve)}
                  mono
                  disabled={!editable}
                  onCommit={(text) => {
                    const parsed = parseCubicBezier(text);
                    if (parsed) write((l) => ({ ...l, easing: parsed }), 'Change state easing');
                    else onError('A curve is four numbers; the first and third must be from 0 to 1.');
                    return !!parsed;
                  }}
                />
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}
