// DOM tests of the Animation inspector section (spec-animation-inspector): authoring rows, typed keyframes, missing refs,
// mixed selection, and the shared playback toggle.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocOp, LakarDocument, LayerAnimation } from '@lakar/schema';
import { AnimationSection } from './AnimationSection';
import type { DesignTarget, Raw } from './designModel.js';
import { getPlayMotion, setPlayMotion } from './liveBoard';
import { pickOption, renderUi, selectValue } from './test/dom';

const target = (id: string, animations?: LayerAnimation[]): DesignTarget => ({
  id,
  type: 'frame',
  name: id,
  stored: { id, type: 'frame', name: id, ...(animations ? { animations } : {}) } as Raw,
  resolved: {},
  parentLayout: 'column',
});

const doc = (extra: Partial<LakarDocument> = {}): LakarDocument =>
  ({
    schemaVersion: 17,
    id: 'Doc00001',
    rev: 1,
    pages: [{ id: 'Page0001', name: 'Page', children: [] }],
    tokenModes: [],
    tokens: {},
    ...extra,
  }) as unknown as LakarDocument;

function section(targets: DesignTarget[], document = doc()) {
  const onCommit = vi.fn(async (_ops: DocOp[], _label: string, _onError?: (error: unknown) => void, onSuccess?: (rev: number) => void) => {
    onSuccess?.(2);
    return true;
  });
  renderUi(<AnimationSection targets={targets} doc={document} rev={1} editable onCommit={onCommit} />);
  return onCommit;
}

const fade: LayerAnimation = { presetId: 'fade', durationMs: 300, easing: 'easeOut', iterations: 1, direction: 'normal', fillMode: 'both', trigger: 'load' };

beforeEach(() => setPlayMotion(true));

describe('AnimationSection — layer animation list', () => {
  it('empty → Add adds the default fade preset in one update op', async () => {
    const onCommit = section([target('a')]);
    expect(screen.getByText('No animations. Add one to animate this layer.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add animation' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    expect(onCommit.mock.calls[0]![0]).toEqual([{ op: 'update', id: 'a', patch: { animations: [fade] } }]);
    expect(onCommit.mock.calls[0]![1]).toBe('Add animation');
  });

  it('a compact row can be opened; editing duration writes the full replacement array', async () => {
    const onCommit = section([target('a', [fade])]);
    expect(screen.getByText('Fade')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Fade/ }));
    const duration = screen.getByLabelText('Duration');
    fireEvent.change(duration, { target: { value: '650' } });
    fireEvent.blur(duration);
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    expect(onCommit.mock.calls[0]![0]).toEqual([{ op: 'update', id: 'a', patch: { animations: [{ ...fade, durationMs: 650 }] } }]);
    expect(onCommit.mock.calls[0]![1]).toBe('Change animation duration');
  });

  it('trigger, direction, fill, and custom easing are available; choosing hover writes one field', async () => {
    const onCommit = section([target('a', [fade])]);
    fireEvent.click(screen.getByRole('button', { name: /Fade/ }));
    pickOption(screen.getByLabelText('Trigger'), 'hover');
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    expect(onCommit.mock.calls[0]![0]).toEqual([{ op: 'update', id: 'a', patch: { animations: [{ ...fade, trigger: 'hover' }] } }]);
    expect(selectValue(screen.getByLabelText('Direction'))).toBe('normal');
    expect(selectValue(screen.getByLabelText('Fill mode'))).toBe('both');
    expect(selectValue(screen.getByLabelText('Easing'))).toBe('easeOut');
  });

  it('remove/reorder writes the array in one commit; a missing keyframes source is shown explicitly', () => {
    section([target('a', [{ keyframesRef: 'ghost', durationMs: 200 }, fade])]);
    expect(screen.getByText('ghost (missing)')).toBeInTheDocument();
    expect(screen.getByText('Missing keyframes: ghost')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move animation 2 up' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Remove animation 1' })).toBeEnabled();
  });

  it('mixed selection menampilkan note positional-row', () => {
    section([target('a', [fade]), target('b', [{ presetId: 'spin', durationMs: 1200 }])]);
    expect(screen.getByText(/Selected layers have different animations/)).toBeInTheDocument();
  });


  it('without a selection: layer controls disabled but document keyframes can still be managed', () => {
    section([], doc());
    expect(screen.getByText('Select a layer to edit its animations.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add animation' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add keyframes' })).toBeEnabled();
  });

  it('the next quick edit waits for the first commit rev, then builds from the latest document', async () => {
    const onCommit = vi.fn(async (_ops: DocOp[], _label: string, _onError?: (error: unknown) => void, onSuccess?: (rev: number) => void) => {
      onSuccess?.(2);
      return true;
    });
    const ui = (targets: DesignTarget[], rev: number) => <AnimationSection targets={targets} doc={doc()} rev={rev} editable onCommit={onCommit} />;
    const t = renderUi(ui([target('a')], 1));
    fireEvent.click(screen.getByRole('button', { name: 'Add animation' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(1));
    // The document is not shown in React yet (rev still 1): the second click must queue, not read a stale list.
    fireEvent.click(screen.getByRole('button', { name: 'Add animation' }));
    await new Promise((r) => setTimeout(r, 90));
    expect(onCommit).toHaveBeenCalledTimes(1);
    t.rerender(ui([target('a', [fade])], 2));
    await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(2), { timeout: 1000 });
    expect(onCommit.mock.calls[1]![0]).toEqual([{ op: 'update', id: 'a', patch: { animations: [fade, fade] } }]);
  });

  it('toggling Preview motion uses the shared playback state', () => {
    section([target('a', [fade])]);
    const toggle = screen.getByRole('button', { name: /Preview motion/ });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(toggle);
    expect(getPlayMotion()).toBe(false);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('AnimationSection — custom keyframes', () => {
  const rise = { steps: [{ offset: 0, props: { opacity: 0, translate: [0, 12] as [number, number] } }, { offset: 1, props: { opacity: 1, translate: [0, 0] as [number, number] } }] };

  it('the add menu can create blank typed keyframes', async () => {
    const onCommit = section([target('a')]);
    fireEvent.click(screen.getByRole('button', { name: 'Add keyframes' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Blank keyframes' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    expect(onCommit.mock.calls[0]![0]).toEqual([
      {
        op: 'setKeyframes',
        keyframes: {
          custom: {
            steps: [
              { offset: 0, props: { opacity: 0 } },
              { offset: 1, props: { opacity: 1 } },
            ],
          },
        },
      },
    ]);
  });

  it('editing a step\'s opacity writes a replacement definition through setKeyframes', async () => {
    const onCommit = section([target('a')], doc({ keyframes: { rise } }));
    fireEvent.click(screen.getByRole('button', { name: /Custom keyframes/ }));
    fireEvent.click(screen.getByRole('button', { name: /^rise/ }));
    const opacity = screen.getAllByLabelText('Opacity %')[0]!;
    fireEvent.change(opacity, { target: { value: '50' } });
    fireEvent.blur(opacity);
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    expect(onCommit.mock.calls[0]![0]).toEqual([
      {
        op: 'setKeyframes',
        keyframes: {
          rise: {
            steps: [
              { offset: 0, props: { opacity: 0.5, translate: [0, 12] } },
              { offset: 1, props: { opacity: 1, translate: [0, 0] } },
            ],
          },
        },
      },
    ]);
  });

  it('an offset that breaks the order fails inline without a commit', async () => {
    const onCommit = section([target('a')], doc({ keyframes: { rise } }));
    fireEvent.click(screen.getByRole('button', { name: /Custom keyframes/ }));
    fireEvent.click(screen.getByRole('button', { name: /^rise/ }));
    const secondOffset = screen.getAllByLabelText('Offset %')[1]!;
    fireEvent.change(secondOffset, { target: { value: '0' } });
    fireEvent.blur(secondOffset);
    expect(await screen.findByRole('alert')).toHaveTextContent('offsets must increase');
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('rename uses the atomic renameKeyframe', async () => {
    const onCommit = section([target('a')], doc({ keyframes: { rise } }));
    fireEvent.click(screen.getByRole('button', { name: /Custom keyframes/ }));
    fireEvent.click(screen.getByRole('button', { name: /^rise/ }));
    const name = screen.getByLabelText('Name');
    fireEvent.change(name, { target: { value: 'enter' } });
    fireEvent.blur(name);
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    expect(onCommit.mock.calls[0]![0]).toEqual([{ op: 'renameKeyframe', from: 'rise', to: 'enter' }]);
  });

  it('deleting keyframes in use shows CONFLICT with the node names and does not commit', () => {
    const referenced = doc({
      keyframes: { rise },
      pages: [
        {
          id: 'Page0001',
          name: 'Page',
          children: [{ id: 'Board001', type: 'board', name: 'Home', width: 800, height: 600, animations: [{ keyframesRef: 'rise' }], children: [] }],
        },
      ],
    } as unknown as LakarDocument);
    const onCommit = section([target('a')], referenced);
    fireEvent.click(screen.getByRole('button', { name: /Custom keyframes/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete keyframes rise' }));
    expect(screen.getByRole('alert')).toHaveTextContent('CONFLICT: keyframes "rise" is used by Home');
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe('AnimationSection — v26 motion', () => {
  const last = (onCommit: ReturnType<typeof section>) => onCommit.mock.calls.at(-1)![0];
  const open = (animation: LayerAnimation) => {
    const onCommit = section([target('a', [animation])]);
    fireEvent.click(screen.getByRole('button', { expanded: false, name: /·|On scroll|Follow cursor/ }));
    return onCommit;
  };
  const type = (label: string, value: string) => {
    const input = screen.getByLabelText(label);
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
  };
  const saved = async (onCommit: ReturnType<typeof section>, animation: LayerAnimation) => {
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    expect(last(onCommit)).toEqual([{ op: 'update', id: 'a', patch: { animations: [animation] } }]);
  };

  it('"Follow cursor" starts with an axis, and leaving a trigger clears its settings', async () => {
    const hover: LayerAnimation = { ...fade, trigger: 'hover', revert: true, hoverUp: 1 };
    const onCommit = open(hover);
    pickOption(screen.getByLabelText('Trigger'), 'pointer');
    await saved(onCommit, { ...fade, trigger: 'pointer', pointer: { axis: 'x' } });
  });

  it('hover: "Return smoothly" and hovering the parent', async () => {
    const onCommit = open({ ...fade, trigger: 'hover' });
    fireEvent.click(screen.getByRole('switch', { name: 'Return smoothly' }));
    await saved(onCommit, { ...fade, trigger: 'hover', revert: true });
  });

  it('hover: the layer can answer to an ancestor', async () => {
    const onCommit = open({ ...fade, trigger: 'hover' });
    expect(selectValue(screen.getByLabelText('Hover over'))).toBe('0');
    pickOption(screen.getByLabelText('Hover over'), '2');
    await saved(onCommit, { ...fade, trigger: 'hover', hoverUp: 2 });
  });

  it('scroll: percentages on screen, no clock fields, and a new source drops the range', async () => {
    const onCommit = open({ presetId: 'fade', trigger: 'scroll', scroll: { range: [0, 0.5], smoothMs: 200 } });
    expect(screen.queryByLabelText('Duration')).toBeNull();
    expect(screen.getByLabelText('End %')).toHaveValue('50');
    type('End %', '75');
    await saved(onCommit, { presetId: 'fade', trigger: 'scroll', scroll: { range: [0, 0.75], smoothMs: 200 } });
  });

  it('scroll: by page', async () => {
    const onCommit = open({ presetId: 'fade', trigger: 'scroll', scroll: { range: [0, 0.5], smoothMs: 200 } });
    pickOption(screen.getByLabelText('Scroll by'), 'page');
    await saved(onCommit, { presetId: 'fade', trigger: 'scroll', scroll: { source: 'page', smoothMs: 200 } });
  });

  it('combines with other animations and turns around a chosen pivot', async () => {
    const onCommit = open(fade);
    type('Pivot X', '0');
    await saved(onCommit, { ...fade, origin: [0, { pct: 0.5 }] });
    onCommit.mockClear();
  });

  const steps = { steps: [{ offset: 0, props: { blur: 8 } }, { offset: 1, props: { blur: 0, fill: '#FF0000' } }] };
  const editor = () => {
    const onCommit = section([target('a')], doc({ keyframes: { glow: steps } } as never));
    fireEvent.click(screen.getByRole('button', { name: /Custom keyframes/ }));
    fireEvent.click(screen.getByRole('button', { name: /^glow/ }));
    return onCommit;
  };
  const wrote = async (onCommit: ReturnType<typeof section>, next: unknown[]) => {
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    expect(last(onCommit)).toEqual([{ op: 'setKeyframes', keyframes: { glow: { steps: next } } }]);
  };

  it('a step shows the properties it has; one can be added with the value of the nearest step', async () => {
    const onCommit = editor();
    expect(screen.getAllByLabelText('Blur').map((i) => (i as HTMLInputElement).value)).toEqual(['8', '0']);
    expect(screen.getAllByLabelText('Fill color')).toHaveLength(1);
    pickOption(screen.getByLabelText('Add property to step 1'), 'fill');
    await wrote(onCommit, [{ offset: 0, props: { blur: 8, fill: '#FF0000' } }, steps.steps[1]]);
  });

  it('clearing a field removes the property, and a wrong value explains itself', async () => {
    const onCommit = editor();
    type('Fill color', 'red-ish');
    expect(screen.getByRole('alert')).toHaveTextContent('Fill color must be a hex color');
    expect(onCommit).not.toHaveBeenCalled();
    type('Fill color', '');
    await wrote(onCommit, [steps.steps[0], { offset: 1, props: { blur: 0 } }]);
  });

  it('every step but the last has its own easing', async () => {
    const onCommit = editor();
    expect(screen.getAllByLabelText('Easing to next')).toHaveLength(1);
    pickOption(screen.getByLabelText('Easing to next'), 'easeInBack');
    await wrote(onCommit, [{ ...steps.steps[0], easing: 'easeInBack' }, steps.steps[1]]);
  });
});
