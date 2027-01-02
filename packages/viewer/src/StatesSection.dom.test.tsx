// States section of the Prototype panel (plan-states-editor): what a person sees and does for each row of the plan. The ops
// themselves are applied by the real core in tests/state-model.test.ts.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { SWITCHES_MAX, SWITCH_STATES_MAX, type DocOp, type LakarDocument } from '@lakar/schema';
import { PrototypePanel } from './PrototypePanel';
import type { StatePreview } from './stateModel';
import { pickOption, renderUi, selectValue } from './test/dom';
import { BOARD, CARD, makeDoc, SLUG } from './test/fixtures';

type Loose = Record<string, any>;
const TABS = { id: 'tabs', name: 'Plans', states: ['Overview', 'Pricing', 'FAQ'] };

function setup(change: (board: Loose, card: Loose) => void, selection: string[], over: { editable?: boolean } = {}) {
  const doc = makeDoc(1) as unknown as { pages: { children: Loose[] }[] };
  const board = doc.pages[0]!.children[0]!;
  change(board, board.children[0]);
  const onCommit = vi.fn(async (_ops: DocOp[], _label: string, _error?: unknown, ok?: (rev: number) => void) => (ok?.(1), true));
  const onSelect = vi.fn();
  const seen: (StatePreview | undefined)[] = [];
  function Host({ ids }: { ids: string[] }) {
    const [preview, setPreview] = useState<StatePreview | undefined>(undefined);
    seen.push(preview);
    return <PrototypePanel slug={SLUG} doc={doc as unknown as LakarDocument} selection={ids} editable={over.editable ?? true} onCommit={onCommit} preview={preview} onPreview={setPreview} onSelect={onSelect} />;
  }
  const ui = renderUi(<Host ids={selection} />);
  const ops = async (n = 1): Promise<{ ops: DocOp[]; label: string }> => {
    await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(n));
    const [list, label] = onCommit.mock.calls[n - 1]!;
    return { ops: list, label };
  };
  return { ...ui, board, onCommit, onSelect, ops, preview: () => seen.at(-1), reselect: (ids: string[]) => ui.rerender(<Host ids={ids} />) };
}
const states = () => within(screen.getByRole('region', { name: 'States' }));
const chip = (name: string) => states().getByRole('button', { name });
const menuItem = (name: string) => within(document.querySelector<HTMLElement>('.menu-layer')!).getByText(name).closest('button')!;
const openOptions = () => fireEvent.click(screen.getByLabelText('Options for Plans'));
const patchOf = (o: DocOp) => (o as { patch: Loose }).patch;

describe('board selected', () => {
  it('adds states in one commit, and says why it cannot past the limit', async () => {
    const a = setup(() => {}, [BOARD]);
    fireEvent.click(chip('Add states'));
    expect(await a.ops()).toEqual({ ops: [{ op: 'update', id: BOARD, patch: { switches: [{ id: 'states', name: 'States', states: ['1', '2'] }] } }], label: 'Add states' });
    a.unmount();
    setup((b) => (b.switches = Array.from({ length: SWITCHES_MAX }, (_, i) => ({ id: `s${i}`, name: `S${i}`, states: ['a', 'b'] }))), [BOARD]);
    fireEvent.click(chip('Add states'));
    const item = menuItem('Add states');
    expect(item).toHaveProperty('disabled', true);
    expect(item.title).toMatch(/up to 64/);
  });

  it('shows a picked state on the canvas without saving, until it is stopped or the board is left', async () => {
    const a = setup((b) => (b.switches = [TABS]), [BOARD]);
    expect(chip('Overview').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(chip('Pricing'));
    expect(a.preview()).toEqual({ boardId: BOARD, states: { tabs: 'Pricing' } });
    expect(chip('Pricing').getAttribute('aria-pressed')).toBe('true');
    expect(states().getByRole('status').textContent).toBe('Showing Pricing');
    fireEvent.click(chip('Stop showing'));
    expect(a.preview()).toBeUndefined();
    expect(chip('Overview').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(chip('FAQ'));
    // A layer on the same board keeps it; nothing selected ends it.
    a.reselect([CARD]);
    expect(a.preview()).toBeDefined();
    a.reselect([]);
    expect(a.preview()).toBeUndefined();
    expect(a.onCommit).not.toHaveBeenCalled();
  });

  it('renames a state from the menu and by double-click; a taken or empty name is refused in place', async () => {
    const a = setup((b, card) => {
      b.switches = [TABS];
      card.interactions = [{ id: 'Inter001', trigger: 'click', action: { kind: 'setSwitch', switchId: 'tabs', to: 'Pricing' } }];
    }, [BOARD]);
    fireEvent.click(chip('Pricing'));
    openOptions();
    fireEvent.click(menuItem('Rename'));
    const input = screen.getByLabelText<HTMLInputElement>('Name of state Pricing');
    expect(document.activeElement).toBe(input);
    for (const [name, why] of [['FAQ', /already a state named/], ['  ', /needs a name/]] as const) {
      fireEvent.change(input, { target: { value: name } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(states().getByRole('alert').textContent).toMatch(why);
    }
    expect(a.onCommit).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'Prices' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const { ops } = await a.ops();
    expect(ops).toEqual([
      { op: 'update', id: BOARD, patch: { switches: [{ ...TABS, states: ['Overview', 'Prices', 'FAQ'] }] } },
      { op: 'update', id: CARD, patch: { interactions: [{ id: 'Inter001', trigger: 'click', action: { kind: 'setSwitch', switchId: 'tabs', to: 'Prices' } }] } },
    ]);
    // Escape leaves the name alone.
    fireEvent.doubleClick(chip('FAQ'));
    const again = screen.getByLabelText('Name of state FAQ');
    fireEvent.change(again, { target: { value: 'Help' } });
    fireEvent.keyDown(again, { key: 'Escape' });
    expect(a.onCommit).toHaveBeenCalledTimes(1);
  });

  it('start here, loop, change by itself, move and delete are one commit each', async () => {
    const a = setup((b) => (b.switches = [TABS]), [BOARD]);
    const list = async (n: number) => patchOf((await a.ops(n)).ops[0]!).switches;
    fireEvent.click(chip('Pricing'));
    const run = (name: string) => (openOptions(), act(() => menuItem(name).click()));
    run('Start here');
    expect(await list(1)).toEqual([{ ...TABS, initial: 'Pricing' }]);
    run('Loop');
    await waitFor(() => expect(a.onCommit).toHaveBeenCalledTimes(2), { timeout: 5000 });
    expect(await list(2)).toEqual([{ ...TABS, loop: true }]);
  });

  it('keeps at least two states, and stops adding at the limit', () => {
    const a = setup((b) => (b.switches = [{ ...TABS, states: ['a', 'b'] }]), [BOARD]);
    openOptions();
    expect(menuItem('Delete state')).toHaveProperty('disabled', true);
    a.unmount();
    setup((b) => (b.switches = [{ ...TABS, states: Array.from({ length: SWITCH_STATES_MAX }, (_, i) => `s${i}`) }]), [BOARD]);
    expect(chip('Add a state to Plans')).toHaveProperty('disabled', true);
  });

  it('the seconds of a timed one are checked in place', async () => {
    const a = setup((b) => (b.switches = [{ ...TABS, autoMs: 4000, loop: true }]), [BOARD]);
    const field = screen.getByLabelText<HTMLInputElement>('Seconds between states');
    expect(field.value).toBe('4');
    fireEvent.change(field, { target: { value: '0.1' } });
    fireEvent.blur(field);
    expect(states().getByRole('alert').textContent).toBe('Use 0.5 to 600 seconds.');
    fireEvent.change(field, { target: { value: '2.5' } });
    fireEvent.blur(field);
    expect(patchOf((await a.ops()).ops[0]!).switches[0].autoMs).toBe(2500);
  });
});

describe('layer selected', () => {
  it('writes an entry for the picked state only', async () => {
    const a = setup((b, card) => {
      b.switches = [TABS];
      card.stateStyles = [{ switch: 'tabs', states: ['Pricing', 'FAQ'], props: { opacity: 0.5 } }];
    }, [CARD]);
    expect(states().getByText(/Pick a state/)).toBeTruthy();
    expect(chip('Pricing').className).toContain('marked');
    expect(chip('Overview').className).not.toContain('marked');
    fireEvent.click(chip('Pricing'));
    expect(a.preview()?.states).toEqual({ tabs: 'Pricing' });
    const opacity = screen.getByLabelText<HTMLInputElement>('Opacity %');
    expect(opacity.value).toBe('50');
    fireEvent.change(opacity, { target: { value: '25' } });
    fireEvent.keyDown(opacity, { key: 'Enter' });
    expect((await a.ops()).ops).toEqual([{ op: 'update', id: CARD, patch: { stateStyles: [{ switch: 'tabs', states: ['FAQ'], props: { opacity: 0.5 } }, { switch: 'tabs', states: ['Pricing'], props: { opacity: 0.25 } }] } }]);
  });

  it('hides the layer in a state, and explains the first one', async () => {
    const a = setup((b) => (b.switches = [TABS]), [CARD]);
    fireEvent.click(chip('Overview'));
    expect(states().getByText(/shows first, so the layer itself/)).toBeTruthy();
    expect(screen.queryByLabelText('Opacity %')).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Hidden here' }));
    expect(await a.ops()).toEqual({ ops: [{ op: 'update', id: CARD, patch: { stateStyles: [{ switch: 'tabs', states: ['Overview'], hidden: true }] } }], label: 'Hide in Overview' });
  });

  it('a wrong value is refused with a reason', () => {
    const a = setup((b) => (b.switches = [TABS]), [CARD]);
    fireEvent.click(chip('FAQ'));
    const opacity = screen.getByLabelText('Opacity %');
    fireEvent.change(opacity, { target: { value: '300' } });
    fireEvent.blur(opacity);
    expect(states().getByRole('alert').textContent).toMatch(/between 0 and 100/);
    expect(a.onCommit).not.toHaveBeenCalled();
  });
});

describe('starters', () => {
  it('say what to select, and run as one commit when they can', async () => {
    const more = (b: Loose) => b.children.push({ type: 'frame', id: 'Card0002', name: 'Second', width: 10, height: 10, children: [] });
    const a = setup(more, [BOARD]);
    expect(chip('Make tabs')).toHaveProperty('disabled', true);
    expect(states().getByText(/Select the panels, or a row of buttons/)).toBeTruthy();
    a.reselect([CARD, 'Card0002']);
    fireEvent.click(chip('Make tabs'));
    const { ops, label } = await a.ops();
    expect(label).toBe('Make tabs');
    expect(ops.filter((o) => o.op === 'move').map((o) => (o as { id: string }).id)).toEqual([CARD, 'Card0002']);
    await waitFor(() => expect(a.onSelect).toHaveBeenCalledTimes(1));
  });

  it('a carousel needs to see its slides', async () => {
    setup((_b, card) => (card.children = ['Slide001', 'Slide002'].map((id) => ({ type: 'frame', id, name: id, width: 10, height: 10, children: [] }))), [CARD]);
    fireEvent.click(chip('Make carousel'));
    expect((await states().findByRole('alert')).textContent).toMatch(/Show the layers on the canvas first/);
  });
});

describe('interactions that change a state or scroll', () => {
  const click = (action: Loose) => ({ id: 'Inter001', trigger: 'click', action });
  const written = async (a: ReturnType<typeof setup>, n: number) => patchOf((await a.ops(n)).ops[0]!).interactions[0].action;
  const withClick = (action: Loose) => (b: Loose, card: Loose) => {
    b.switches = [TABS, { id: 'menu', name: 'Menu', states: ['Closed', 'Open'] }];
    b.children.push({ type: 'frame', id: 'Card0002', name: 'Footer', width: 10, height: 10, children: [] });
    card.interactions = [click(action)];
  };

  it('can be made from the action menu', async () => {
    const a = setup(withClick({ kind: 'back' }), [CARD]);
    pickOption(screen.getByLabelText('Action'), 'setSwitch');
    expect(await written(a, 1)).toEqual({ kind: 'setSwitch', switchId: 'tabs', step: 'next' });
    pickOption(screen.getByLabelText('Action'), 'scrollTo');
    expect(await written(a, 2)).toMatchObject({ kind: 'scrollTo' });
  });

  it('which, next, previous and a named state can be picked', async () => {
    const a = setup(withClick({ kind: 'setSwitch', switchId: 'tabs', to: 'Pricing' }), [CARD]);
    expect(selectValue(screen.getByLabelText('Show'))).toBe('to:Pricing');
    pickOption(screen.getByLabelText('Show'), 'previous');
    expect(await written(a, 1)).toEqual({ kind: 'setSwitch', switchId: 'tabs', step: 'previous' });
    pickOption(screen.getByLabelText('Show'), 'to:FAQ');
    expect(await written(a, 2)).toEqual({ kind: 'setSwitch', switchId: 'tabs', to: 'FAQ' });
    pickOption(screen.getByRole('combobox', { name: 'States' }), 'menu');
    expect(await written(a, 3)).toEqual({ kind: 'setSwitch', switchId: 'menu', step: 'next' });
  });

  it('a missing target is shown as missing and can be fixed', async () => {
    const a = setup(withClick({ kind: 'setSwitch', switchId: 'tabs', to: 'Gone' }), [CARD]);
    expect(screen.getByLabelText('Show').textContent).toBe('Gone (missing)');
    a.unmount();
    const b = setup(withClick({ kind: 'scrollTo', nodeId: 'Missing1' }), [CARD]);
    expect(screen.getByLabelText('Target layer').textContent).toBe('Layer (missing)');
    pickOption(screen.getByLabelText('Target layer'), 'Card0002');
    expect(await written(b, 1)).toEqual({ kind: 'scrollTo', nodeId: 'Card0002' });
  });

  it('a board without states says so in the action menu', () => {
    setup((_b, card) => (card.interactions = [click({ kind: 'back' })]), [CARD]);
    fireEvent.click(screen.getByLabelText('Action'));
    const option = document.querySelector('[role="option"][data-value="setSwitch"]')!;
    expect(option.getAttribute('aria-disabled')).toBe('true');
    expect(option.textContent).toContain('Add states to the board first');
  });
});

it('with view access everything can be read and shown, nothing changed', () => {
  const look = (b: Loose, card: Loose) => {
    b.switches = [{ ...TABS, loop: true, autoMs: 3000 }];
    card.stateStyles = [{ switch: 'tabs', states: ['Pricing'], hidden: true }];
    card.interactions = [{ id: 'Inter001', trigger: 'click', action: { kind: 'setSwitch', switchId: 'tabs', to: 'FAQ' } }];
  };
  const a = setup(look, [BOARD], { editable: false });
  expect(states().getByText('Loops')).toBeTruthy();
  fireEvent.click(chip('Pricing'));
  expect(a.preview()).toBeDefined();
  fireEvent.doubleClick(chip('Pricing'));
  expect(screen.queryByLabelText('Name of state Pricing')).toBeNull();
  const locked = () => [...document.querySelectorAll<HTMLInputElement>('.prototype-panel input, .prototype-panel [role=combobox], .prototype-panel [role=switch]')];
  expect(locked().every((e) => e.disabled)).toBe(true);
  expect(chip('Options for Plans')).toHaveProperty('disabled', true);
  a.reselect([CARD]);
  fireEvent.click(chip('Pricing'));
  expect(screen.getByRole('switch', { name: 'Hidden here' }).getAttribute('aria-checked')).toBe('true');
  expect(locked().every((e) => e.disabled)).toBe(true);
});
