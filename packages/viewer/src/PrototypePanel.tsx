// Prototype panel (spec-prototype-mode): Present button to the `#/p/<slug>` route, list of flows (entry points), and
// the interaction editor for the selected node. v18 adds click/afterDelay/key triggers and smart-animate/move/push transitions; tap/drag are still read as legacy data. Interactions are written with the `update` op (`patch.interactions`, `null`
// removes the key); flows with `setFlows` (replaces the whole array). On an instance, interactions are read from the stored node
// (first segment), so what is written matches the Present mode hit-test. v27: clicks can also change a state of the board
// (StatesSection makes those) or scroll to a layer.
import { useMemo } from 'react';
import type { Flow, Interaction, LakarDocument, Transition } from '@lakar/schema';
import { useCommitQueue } from './commitQueue';
import { effectiveNode, isComposite } from './componentModel';
import { presentHash } from './files';
import { presentStart } from './presentStart';
import { Icon } from './icons';
import { newId } from './newId';
import { Select, type SelectOption } from './Select';
import { boardOf, boardSwitches, storedNode, switchOwner, walkStored, type Raw as Node } from './stateModel';
import { StatesSection, type StatesProps } from './StatesSection';

type Raw = { id: string; name: string; type: string; interactions?: Interaction[] };
type Action = Interaction['action'];
type Kind = Action['kind'];

const TRIGGERS: { value: Interaction['trigger']; label: string }[] = [
  { value: 'click', label: 'Click' },
  { value: 'hover', label: 'Hover' },
  { value: 'press', label: 'Press' },
  { value: 'afterDelay', label: 'After delay' },
  { value: 'key', label: 'Key' },
  { value: 'tap', label: 'Tap (legacy)' },
  { value: 'drag', label: 'Drag (legacy)' },
];
const ACTIONS: { value: Interaction['action']['kind']; label: string }[] = [
  { value: 'navigate', label: 'Navigate to' },
  { value: 'back', label: 'Back' },
  { value: 'openLink', label: 'Open link' },
  { value: 'setSwitch', label: 'Change state' },
  { value: 'scrollTo', label: 'Scroll to layer' },
];
const TRANSITIONS: { value: Transition['kind']; label: string }[] = [
  { value: 'instant', label: 'Instant' },
  { value: 'dissolve', label: 'Dissolve' },
  { value: 'smartAnimate', label: 'Smart animate' },
  { value: 'moveIn', label: 'Move in' },
  { value: 'moveOut', label: 'Move out' },
  { value: 'push', label: 'Push' },
  { value: 'slideIn', label: 'Slide in' },
  { value: 'slideOut', label: 'Slide out' },
  { value: 'slide', label: 'Slide (legacy)' },
];
const EASINGS = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'easeInBack', 'easeOutBack', 'easeInOutBack'] as const;
const DIRECTIONAL = new Set<Transition['kind']>(['moveIn', 'moveOut', 'push', 'slideIn', 'slideOut', 'slide']);
const DIRECTIONS: { value: NonNullable<Transition['direction']>; label: string }[] = [
  { value: 'left', label: 'Left' },
  { value: 'right', label: 'Right' },
  { value: 'up', label: 'Up' },
  { value: 'down', label: 'Down' },
];

/** A kind from a newer version: shown as one line and only ever deleted, never changed. */
const unknown = (i: Interaction): boolean => !ACTIONS.some((o) => o.value === i.action.kind);
/** An option for a target that is gone, so the field shows it and another one can be picked. */
const missing = (value: string, label: string): SelectOption => ({ value, label: `${label} (missing)`, disabled: true });

const select = (v: string, opts: readonly SelectOption[], onChange: (v: string) => void, label: string, disabled = false) => (
  <Select size="sm" className="proto-select" aria-label={label} value={v} disabled={disabled} onChange={onChange} options={opts} />
);

/** The layer whose interactions are edited: in a component copy as it applies, otherwise as stored. */
const nodeAt = (doc: LakarDocument, id: string) => (isComposite(id) ? effectiveNode(doc, id) : storedNode(doc, id)) as Raw | undefined;

export function PrototypePanel({ slug, doc, pageId, selection, editable, onCommit, preview, onPreview, scene, onSelect }: { slug: string; pageId?: string | undefined } & Omit<StatesProps, 'selected'>) {
  const roots = useMemo(() => doc.pages.flatMap((p) => p.children as unknown as Raw[]), [doc]);
  const boards = useMemo(() => roots.filter((r) => r.type === 'board'), [roots]);
  const flows = (doc.flows ?? []) as Flow[];
  const selectedId = selection[selection.length - 1];
  const start = useMemo(() => presentStart(doc, selection, pageId), [doc, selection, pageId]);
  // Selected node: composite address → expanded node (master interactions + overrides); instance id → stored node.
  const selected = useMemo((): Raw | undefined => (selectedId ? nodeAt(doc, selectedId) : undefined), [doc, selectedId]);
  const interactions = selected?.interactions ?? [];

  const board = useMemo(() => (selectedId ? boardOf(doc, selectedId) : undefined), [doc, selectedId]);
  const switches = boardSwitches(doc, board);
  /** Layers a click can scroll to: the board itself, then what is stored on it (a breakpoint shows the layers of its base). */
  const layers = useMemo((): SelectOption[] => {
    const base = board && (storedNode(doc, (board.breakpoint as { baseId: string } | undefined)?.baseId ?? board.id) ?? switchOwner(doc, board));
    return base ? [...walkStored(base)].flatMap((n: Node) => (n.id === selectedId && n.id !== base.id ? [] : [{ value: n.id, label: n.id === base.id ? `${n.name} (top)` : n.name, textValue: n.name }])) : [];
  }, [doc, board, selectedId]);

  const setFlows = (next: Flow[] | null) => void onCommit([{ op: 'setFlows', flows: next as never }], 'Edit flows');
  const queue = useCommitQueue(doc, doc.rev, onCommit);
  /** Change the newest list: another edit may still be on its way. */
  const editInteractions = (change: (list: Interaction[]) => Interaction[]) =>
    queue((now) => {
      const node = selectedId ? nodeAt(now, selectedId) : undefined;
      if (!node) return undefined;
      const list = node.interactions ?? [];
      const next = change(list);
      if (next.length === list.length && next.every((i, at) => i === list[at])) return undefined;
      return { ops: [{ op: 'update', id: selectedId!, patch: { interactions: next.length ? next : null } }], label: 'Edit interactions' };
    });
  const changeInteraction = (id: string, change: (i: Interaction) => Interaction) => editInteractions((list) => list.map((i) => (i.id === id ? change(i) : i)));
  const patchInteraction = (id: string, p: Partial<Interaction>) => changeInteraction(id, (i) => ({ ...i, ...p }));
  const deleteInteraction = (id: string) => editInteractions((list) => list.filter((i) => i.id !== id));
  // A conditional trigger carries its required fields; other triggers' fields are dropped so the document stays valid v18.
  const changeTrigger = (id: string, trigger: Interaction['trigger']) =>
    changeInteraction(id, (i) => {
      const clean: Interaction = { id: i.id, trigger, action: i.action, ...(i.transition ? { transition: i.transition } : {}) };
      if (trigger === 'afterDelay') clean.delayMs = i.delayMs ?? 800;
      if (trigger === 'key') clean.key = i.key ?? 'Enter';
      return clean;
    });
  const patchTransition = (id: string, p: Partial<Transition> | null) =>
    changeInteraction(id, (i) => ({ ...i, transition: p === null ? undefined : { ...(i.transition ?? { kind: 'instant' }), ...p } }));

  /** What a new action of each kind starts with; undefined when the board has nothing for it yet. */
  const fresh = (kind: Kind): Action | undefined => {
    if (kind === 'navigate') return { kind, boardId: boards[0]?.id ?? '' };
    if (kind === 'openLink') return { kind, url: 'https://' };
    if (kind === 'setSwitch') return switches[0] && { kind, switchId: switches[0].id, step: 'next' };
    if (kind === 'scrollTo') return layers[1] && { kind, nodeId: layers[1].value };
    return { kind: 'back' };
  };
  const actionOptions = (now: Kind): SelectOption[] =>
    ACTIONS.map((a) => {
      const why = a.value === now || fresh(a.value) ? undefined : a.value === 'setSwitch' ? 'Add states to the board first' : 'There is no other layer on the board';
      return { ...a, ...(why ? { disabled: true, description: why } : {}) };
    });
  const changeAction = (i: Interaction, kind: Kind) => {
    const action = fresh(kind);
    if (action) patchInteraction(i.id, { action });
  };
  const stateFields = (i: Interaction, a: Extract<Action, { kind: 'setSwitch' }>) => {
    const sw = switches.find((s) => s.id === a.switchId);
    const to = a.to !== undefined ? `to:${a.to}` : a.step!;
    return (
      <div className="proto-row">
        {select(a.switchId, [...(sw ? [] : [missing(a.switchId, a.switchId)]), ...switches.map((s) => ({ value: s.id, label: s.name }))], (v) => patchInteraction(i.id, { action: { kind: 'setSwitch', switchId: v, step: a.step ?? 'next' } }), 'States', !editable)}
        {select(
          to,
          [
            { value: 'next', label: 'Next' },
            { value: 'previous', label: 'Previous' },
            ...(a.to !== undefined && !sw?.states.includes(a.to) ? [missing(to, a.to)] : []),
            ...(sw?.states ?? []).map((s) => ({ value: `to:${s}`, label: s })),
          ],
          (v) => patchInteraction(i.id, { action: { kind: 'setSwitch', switchId: a.switchId, ...(v.startsWith('to:') ? { to: v.slice(3) } : { step: v as 'next' | 'previous' }) } }),
          'Show',
          !editable,
        )}
      </div>
    );
  };
  const scrollField = (i: Interaction, a: Extract<Action, { kind: 'scrollTo' }>) => {
    const known = layers.some((l) => l.value === a.nodeId);
    // Inside a component copy the target is often a layer of the component.
    const other = known ? undefined : storedNode(doc, a.nodeId);
    const extra = known ? [] : other && (other.id === selectedId || (selectedId && isComposite(selectedId))) ? [{ value: a.nodeId, label: other.name }] : [missing(a.nodeId, other?.name ?? 'Layer')];
    return <div className="proto-row">{select(a.nodeId, [...extra, ...layers], (v) => patchInteraction(i.id, { action: { kind: 'scrollTo', nodeId: v } }), 'Target layer', !editable)}</div>;
  };

  return (
    <div className="prototype-panel">
      <div className="proto-head">
        <button type="button" className="proto-present" disabled={!boards.length} title={!boards.length ? 'No boards to present' : start?.name ? `Present from “${start.name}”` : 'Present prototype'} onClick={() => (location.hash = presentHash(slug, { board: start?.id }))}>
          <Icon name="play" size={13} />
          Present
        </button>
      </div>

      <section className="proto-section">
        <h3>Flows</h3>
        {flows.length === 0 && <p className="proto-hint">No flows. The presentation starts at the first board.</p>}
        {flows.map((f) => (
          <div key={f.id} className="proto-flow">
            <Icon name="flag" size={12} />
            <input key={`${f.id}:${f.name}`} className="proto-name" defaultValue={f.name} aria-label="Flow name" disabled={!editable} onBlur={(e) => e.currentTarget.value !== f.name && e.currentTarget.value.trim() && setFlows(flows.map((x) => (x.id === f.id ? { ...x, name: e.currentTarget.value.trim() } : x)))} />
            {select(f.startBoardId, boards.map((b) => ({ value: b.id, label: b.name })), (v) => setFlows(flows.map((x) => (x.id === f.id ? { ...x, startBoardId: v } : x))), 'Starting board', !editable)}
            <button type="button" className="proto-icon-btn" aria-label={`Present flow ${f.name}`} title={`Present “${f.name}”`} onClick={() => (location.hash = presentHash(slug, { flow: f.id }))}>
              <Icon name="play" size={12} />
            </button>
            <button type="button" className="proto-icon-btn" aria-label="Delete flow" disabled={!editable} onClick={() => setFlows(flows.filter((x) => x.id !== f.id).length ? flows.filter((x) => x.id !== f.id) : null)}>
              <Icon name="x" size={12} />
            </button>
          </div>
        ))}
        {boards.length > 0 && (
          <button type="button" className="proto-add" disabled={!editable} onClick={() => setFlows([...flows, { id: newId(), name: `Flow ${flows.length + 1}`, startBoardId: boards[0]!.id }])}>
            <Icon name="plus" size={12} /> Add flow
          </button>
        )}
      </section>

      <StatesSection doc={doc} selection={selection} selected={selected as Node | undefined} editable={editable} queue={queue} preview={preview} onPreview={onPreview} scene={scene} onSelect={onSelect} />

      <section className="proto-section">
        <h3>Interactions</h3>
        {!selected && <p className="proto-hint">Select a layer to add interactions.</p>}
        {selected && (
          <>
            <p className="proto-target">
              <Icon name="pointer" size={11} /> {selected.name}
            </p>
            {interactions.map((i) =>
              unknown(i) ? (
              <div key={i.id} className="proto-interaction">
                <div className="proto-row">
                  <span className="proto-fixed">
                    {TRIGGERS.find((t) => t.value === i.trigger)?.label ?? i.trigger}: Made in a newer version of Lakar
                  </span>
                  <button type="button" className="proto-icon-btn" aria-label="Delete interaction" disabled={!editable} onClick={() => deleteInteraction(i.id)}>
                    <Icon name="x" size={12} />
                  </button>
                </div>
              </div>
              ) : (
              <div key={i.id} className="proto-interaction">
                <div className="proto-row">
                  {select(i.trigger, TRIGGERS, (v) => changeTrigger(i.id, v as Interaction['trigger']), 'Trigger', !editable)}
                  {select(
                    i.action.kind,
                    actionOptions(i.action.kind),
                    (v) => changeAction(i, v as Kind),
                    'Action',
                    !editable,
                  )}
                  <button type="button" className="proto-icon-btn" aria-label="Delete interaction" disabled={!editable} onClick={() => deleteInteraction(i.id)}>
                    <Icon name="x" size={12} />
                  </button>
                </div>
                {i.action.kind === 'navigate' && (
                  <div className="proto-row">
                    {select(i.action.boardId, boards.map((b) => ({ value: b.id, label: b.name })), (v) => patchInteraction(i.id, { action: { kind: 'navigate', boardId: v } }), 'Target board', !editable)}
                    {select(i.transition?.kind ?? 'instant', TRANSITIONS, (v) => patchTransition(i.id, v === 'instant' ? null : { kind: v as Transition['kind'] }), 'Transition', !editable)}
                  </div>
                )}
                {i.action.kind === 'navigate' && i.transition && i.transition.kind !== 'instant' && (
                  <div className="proto-row">
                    {DIRECTIONAL.has(i.transition.kind)
                      ? select(i.transition.direction ?? 'left', DIRECTIONS, (v) => patchTransition(i.id, { direction: v as Transition['direction'] }), 'Direction', !editable)
                      : null}
                    <input
                      key={`${i.id}:${i.transition.durationMs ?? 300}`}
                      className="proto-num"
                      type="number"
                      min={1}
                      step={50}
                      aria-label="Duration (ms)"
                      title="Duration (ms)"
                      defaultValue={i.transition.durationMs ?? 300}
                      disabled={!editable}
                      onBlur={(e) => Number(e.currentTarget.value) > 0 && patchTransition(i.id, { durationMs: Number(e.currentTarget.value) })}
                    />
                    {typeof i.transition.easing !== 'object' &&
                      select(i.transition.easing ?? 'easeInOut', EASINGS.map((e) => ({ value: e, label: e })), (v) => patchTransition(i.id, { easing: v as Transition['easing'] }), 'Easing', !editable)}
                  </div>
                )}
                {i.action.kind === 'setSwitch' && stateFields(i, i.action)}
                {i.action.kind === 'scrollTo' && scrollField(i, i.action)}
                {i.trigger === 'afterDelay' && (
                  <div className="proto-row">
                    <input key={`${i.id}:delay:${i.delayMs ?? 800}`} className="proto-num" type="number" min={1} step={100} aria-label="Delay (ms)" title="Delay (ms)" defaultValue={i.delayMs ?? 800} disabled={!editable} onBlur={(e) => Number(e.currentTarget.value) > 0 && patchInteraction(i.id, { delayMs: Math.round(Number(e.currentTarget.value)) })} />
                  </div>
                )}
                {i.trigger === 'key' && (
                  <div className="proto-row">
                    <input key={`${i.id}:key:${i.key ?? 'Enter'}`} className="proto-url" defaultValue={i.key ?? 'Enter'} aria-label="Keyboard key" placeholder="Enter" disabled={!editable} onBlur={(e) => e.currentTarget.value.trim() && patchInteraction(i.id, { key: e.currentTarget.value.trim() })} />
                  </div>
                )}
                {i.action.kind === 'openLink' && (
                  <div className="proto-row">
                    <input
                      key={`${i.id}:${(i.action as { kind: 'openLink'; url: string }).url}`}
                      className="proto-url"
                      defaultValue={(i.action as { kind: 'openLink'; url: string }).url}
                      aria-label="Link URL"
                      placeholder="https://…"
                      disabled={!editable}
                      onBlur={(e) => e.currentTarget.value.trim() && patchInteraction(i.id, { action: { kind: 'openLink', url: e.currentTarget.value.trim() } })}
                    />
                  </div>
                )}
              </div>
              ),
            )}
            <button type="button" className="proto-add" disabled={!editable || !boards.length} onClick={() => editInteractions((list) => [...list, { id: newId(), trigger: 'click', action: { kind: 'navigate', boardId: boards[0]!.id } }])}>
              <Icon name="plus" size={12} /> Add interaction
            </button>
            {selected.type === 'board' && interactions.length === 0 && <p className="proto-hint">Board-level interactions apply to taps anywhere on the board.</p>}
          </>
        )}
      </section>
    </div>
  );
}
