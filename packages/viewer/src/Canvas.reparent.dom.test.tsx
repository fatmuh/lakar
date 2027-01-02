// Reparenting from a drag on the live canvas (spec-figma-parity-next §D): a node dragged to another container is committed
// as {op:'move',parentId} + x/y update in the new parent space; Space suppresses reparenting both ways; a board released
// in a section region sends an update {section}; Shift+marquee adds to the selection. jsdom has no layout → board child
// boxes are degenerate {0,0,0,0} at (0,0), so a node is selected by pressing exactly at (0,0).
import { fireEvent, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LakarDocument } from '@lakar/schema';
import { Canvas } from './Canvas';
import { renderUi } from './test/dom';
import { BOARD, CARD, makeDoc, SLUG } from './test/fixtures';

type Props = ComponentProps<typeof Canvas>;

const B1 = 'Board001';
const B2 = 'Board002';

/** Two boards side by side: Hero 400×300 at x=0, Beta 400×300 at x=440 (gap 40). */
const BOARDS2 = [
  { id: B1, name: 'Hero', x: 0, y: 0, width: 400, height: 300 },
  { id: B2, name: 'Beta', x: 440, y: 0, width: 400, height: 300 },
];
const docTwo = (rev = 1): LakarDocument => {
  const doc = makeDoc(rev);
  (doc.pages[0]!.children as unknown[]).push({ type: 'board', id: B2, name: 'Beta', x: 440, y: 0, width: 400, height: 300, screen: 'landing', children: [] });
  return doc;
};

function baseProps(over: Partial<Props> = {}): Props {
  const doc = over.doc ?? docTwo(1);
  return {
    slug: SLUG,
    rev: doc.rev,
    boards: BOARDS2,
    doc,
    camera: { x: 0, y: 0, z: 1 },
    highlight: undefined,
    onSelect: vi.fn(),
    ...over,
  };
}

const section = () => document.querySelector('section.canvas')!;
/** Live board host (shadow root holding the mountBoard result DOM). */
const host = () => document.querySelector<HTMLElement>(`[data-live-board="${BOARD}"]`)!;
/** Wait until node `id` is in the board's shadow root. */
const mounted = (id: string) => waitFor(() => expect(host().shadowRoot?.querySelector(`[data-lakar-id="${id}"]`) ?? null).not.toBeNull());
const label = (id: string) => document.querySelector<HTMLElement>(`[data-board-label="${id}"]`)!;

const down = (x: number, y: number, init: PointerEventInit = {}) => fireEvent.pointerDown(section(), { clientX: x, clientY: y, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', ...init });
const move = (x: number, y: number, init: PointerEventInit = {}) => fireEvent.pointerMove(section(), { clientX: x, clientY: y, buttons: 1, pointerId: 1, pointerType: 'mouse', ...init });
const up = (x: number, y: number, init: PointerEventInit = {}) => fireEvent.pointerUp(section(), { clientX: x, clientY: y, button: 0, pointerId: 1, pointerType: 'mouse', ...init });

describe('Canvas — reparenting from a drag (spec-figma-parity-next §D)', () => {
  it('an absolute child dragged to another board: drop-target preview then commit move + x/y update in the new board space', async () => {
    const onCommit = vi.fn(async () => 2);
    renderUi(<Canvas {...baseProps({ editable: true, selection: [CARD], onCommit })} />);
    await mounted(CARD);
    down(0, 0);
    move(300, 100);
    // Still on its own board: same result → no target outline.
    expect(document.querySelector('.edit-drop-target')).toBeNull();
    move(600, 150);
    await waitFor(() => expect(document.querySelector('.edit-drop-target')).not.toBeNull());
    up(600, 150);
    // Drop box = {600,150} → x/y in Beta space (x−440): {position:'absolute', x:160, y:150}.
    await waitFor(() =>
      expect(onCommit).toHaveBeenCalledWith(
        [
          { op: 'move', id: CARD, parentId: B2 },
          { op: 'update', id: CARD, patch: { position: 'absolute', x: 160, y: 150 } },
        ],
        'Move Card to Beta',
      ),
    );
  });

  it('Space held mid-drag: reparenting suppressed — the node moves in the old parent (x/y update only)', async () => {
    const onCommit = vi.fn(async () => 2);
    renderUi(<Canvas {...baseProps({ editable: true, selection: [CARD], onCommit })} />);
    await mounted(CARD);
    down(0, 0);
    move(300, 100);
    fireEvent.keyDown(document.body, { key: ' ', code: 'Space' });
    move(600, 150);
    await waitFor(() => expect(document.querySelector('section.canvas')).toHaveClass('hand'));
    expect(document.querySelector('.edit-drop-target')).toBeNull();
    up(600, 150);
    // Stored position 20,20 + Δ(600,150) → new x/y in the old parent; no move op.
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: CARD, patch: { x: 620, y: 170 } }], 'Move Card'));
  });

  it('a board released in another board\'s section region: update {section} along with the x/y update', async () => {
    const onCommit = vi.fn(async () => 2);
    const boards = [BOARDS2[0]!, { ...BOARDS2[1]!, section: 'Beta group' }];
    renderUi(<Canvas {...baseProps({ boards, editable: true, onCommit })} />);
    await mounted(CARD);
    // Region 'Beta group' = union of board Beta + pad 40 (x ≥ 400); the Hero label is dragged to (470,220) inside it.
    fireEvent.pointerDown(label(B1), { clientX: 50, clientY: 20, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    move(400, 200);
    move(470, 220);
    fireEvent.pointerUp(section(), { clientX: 470, clientY: 220, button: 0, pointerId: 1, pointerType: 'mouse' });
    await waitFor(() =>
      expect(onCommit).toHaveBeenCalledWith(
        [
          { op: 'update', id: B1, patch: { x: 420, y: 200 } },
          { op: 'update', id: B1, patch: { section: 'Beta group' } },
        ],
        'Move Hero',
      ),
    );
  });

  it('Shift+marquee adds the hit nodes to the selection (like Figma); without Shift it replaces the selection', async () => {
    const onSelectIds = vi.fn();
    const first = renderUi(<Canvas {...baseProps({ editable: true, selection: [B2], onSelectIds })} />);
    await mounted(CARD);
    // A rect from empty canvas at the edge crossing Hero only: B1 is added to selection [B2].
    down(430, 350, { shiftKey: true });
    move(10, 10, { shiftKey: true });
    up(10, 10, { shiftKey: true });
    await waitFor(() => expect(onSelectIds).toHaveBeenLastCalledWith([B2, B1]));
    first.unmount();

    onSelectIds.mockClear();
    renderUi(<Canvas {...baseProps({ editable: true, selection: [B2], onSelectIds })} />);
    await mounted(CARD);
    down(430, 350);
    move(10, 10);
    up(10, 10);
    await waitFor(() => expect(onSelectIds).toHaveBeenLastCalledWith([B1]));
  });
});

describe('Canvas — move and resize modifiers like Figma', () => {
  const handle = (h: string) => document.querySelector<HTMLElement>(`[data-handle="${h}"]`)!;

  it('while another state is shown, layers can be selected but a drag or a resize is refused, with one hint each', async () => {
    const onCommit = vi.fn(async () => 2);
    const onRefuseGesture = vi.fn();
    const onSelectIds = vi.fn();
    const props = baseProps({ editable: true, onCommit, onSelectIds, onRefuseGesture });
    const view = renderUi(<Canvas {...props} selection={[]} />);
    await mounted(CARD);
    down(0, 0, { ctrlKey: true });
    up(0, 0, { ctrlKey: true });
    expect(onSelectIds).toHaveBeenLastCalledWith([CARD]);
    expect(onRefuseGesture).not.toHaveBeenCalled();
    view.rerender(<Canvas {...props} selection={[CARD]} />);
    down(0, 0);
    move(100, 50);
    move(200, 90);
    up(200, 90);
    expect(onRefuseGesture).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(handle('se'), { clientX: 0, clientY: 0, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    move(80, 60);
    up(80, 60);
    expect(onRefuseGesture).toHaveBeenCalledTimes(2);
    await new Promise((r) => setTimeout(r, 30));
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('Shift while moving: motion locked to the dominant axis', async () => {
    const onCommit = vi.fn(async () => 2);
    renderUi(<Canvas {...baseProps({ editable: true, selection: [CARD], onCommit })} />);
    await mounted(CARD);
    down(0, 0);
    move(300, 100, { shiftKey: true });
    up(300, 100, { shiftKey: true });
    // Stored position 20,20 + Δ(300, 0): the y axis is locked.
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: CARD, patch: { x: 320, y: 20 } }], 'Move Card'));
  });

  it('Alt while moving: the original copy shows in place, release → duplicate op at the new position (the original is not moved)', async () => {
    const onCommit = vi.fn(async () => 2);
    const onCommitDuplicate = vi.fn(async () => 2);
    renderUi(
      <Canvas
        {...baseProps({
          editable: true,
          selection: [CARD],
          onCommit,
          onCommitDuplicate,
        })}
      />,
    );
    await mounted(CARD);
    down(0, 0);
    move(100, 50, { altKey: true });
    expect(document.querySelector('.edit-dup-ghost')).not.toBeNull();
    up(100, 50, { altKey: true });
    await waitFor(() =>
      expect(onCommitDuplicate).toHaveBeenCalledWith([{ op: 'duplicate', id: CARD, patch: { x: 120, y: 70 }, ref: 'dup0' }], 'Duplicate Card'),
    );
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('Alt pressed then released mid-drag by keyboard: the copy appears then disappears, the commit is an ordinary move', async () => {
    const onCommit = vi.fn(async () => 2);
    const onCommitDuplicate = vi.fn(async () => 2);
    renderUi(
      <Canvas
        {...baseProps({
          editable: true,
          selection: [CARD],
          onCommit,
          onCommitDuplicate,
        })}
      />,
    );
    await mounted(CARD);
    down(0, 0);
    move(100, 50);
    fireEvent.keyDown(window, { key: 'Alt', altKey: true });
    await waitFor(() => expect(document.querySelector('.edit-dup-ghost')).not.toBeNull());
    fireEvent.keyUp(window, { key: 'Alt', altKey: false });
    await waitFor(() => expect(document.querySelector('.edit-dup-ghost')).toBeNull());
    up(100, 50);
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: CARD, patch: { x: 120, y: 70 } }], 'Move Card'));
    expect(onCommitDuplicate).not.toHaveBeenCalled();
  });

  it('Shift while resizing: ratio kept (400×300 → 480×360)', async () => {
    const onCommit = vi.fn(async () => 2);
    renderUi(<Canvas {...baseProps({ editable: true, selection: [B1], onCommit })} />);
    await mounted(CARD);
    fireEvent.pointerDown(handle('se'), {
      clientX: 400,
      clientY: 300,
      button: 0,
      buttons: 1,
      pointerId: 1,
      pointerType: 'mouse',
    });
    move(480, 305, { shiftKey: true });
    up(480, 305, { shiftKey: true });
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: B1, patch: { width: 480, height: 360 } }], 'Resize Hero'));
  });

  it('Alt while resizing: from the center — both sides move, the center stays', async () => {
    const onCommit = vi.fn(async () => 2);
    renderUi(<Canvas {...baseProps({ editable: true, selection: [B1], onCommit })} />);
    await mounted(CARD);
    fireEvent.pointerDown(handle('se'), {
      clientX: 400,
      clientY: 300,
      button: 0,
      buttons: 1,
      pointerId: 1,
      pointerType: 'mouse',
    });
    move(440, 330, { altKey: true });
    up(440, 330, { altKey: true });
    await waitFor(() =>
      expect(onCommit).toHaveBeenCalledWith(
        [
          {
            op: 'update',
            id: B1,
            patch: { x: -40, y: -30, width: 480, height: 360 },
          },
        ],
        'Resize Hero',
      ),
    );
  });
});

describe('Canvas — inline text editing like Figma', () => {
  // jsdom has no execCommand/innerText: minimal stubs (innerText = textContent) for this describe only.
  const hadInner = 'innerText' in HTMLElement.prototype;
  const hadExec = 'execCommand' in Document.prototype;
  beforeAll(() => {
    if (!hadInner)
      Object.defineProperty(HTMLElement.prototype, 'innerText', {
        configurable: true,
        get(this: HTMLElement) {
          return this.textContent ?? '';
        },
      });
    if (!hadExec)
      Object.defineProperty(Document.prototype, 'execCommand', {
        configurable: true,
        value: () => true,
      });
  });
  afterAll(() => {
    if (!hadInner) delete (HTMLElement.prototype as { innerText?: unknown }).innerText;
    if (!hadExec) delete (Document.prototype as { execCommand?: unknown }).execCommand;
  });
  const TEXT = 'Text0001';
  const docText = (): LakarDocument => {
    const doc = docTwo(1);
    (doc.pages[0]!.children[0] as unknown as { children: unknown[] }).children.push({
      type: 'text',
      id: TEXT,
      name: 'Title',
      content: 'Hello',
      size: 16,
      position: 'absolute',
      x: 10,
      y: 10,
    });
    return doc;
  };
  const textEl = () => host().shadowRoot!.querySelector<HTMLElement>(`[data-lakar-id="${TEXT}"]`)!;
  async function startEdit() {
    const onCommit = vi.fn(async () => 2);
    renderUi(
      <Canvas
        {...baseProps({
          editable: true,
          doc: docText(),
          selection: [TEXT],
          onCommit,
        })}
      />,
    );
    await mounted(TEXT);
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(textEl().hasAttribute('data-lakar-editing')).toBe(true));
    return onCommit;
  }

  it('new text from the Text tool (`editText`): inline editing is active as soon as it mounts, then the request is cleared', async () => {
    const onEditTextStarted = vi.fn();
    renderUi(
      <Canvas
        {...baseProps({
          editable: true,
          doc: docText(),
          selection: [TEXT],
          onCommit: vi.fn(async () => 2),
          editText: TEXT,
          onEditTextStarted,
        })}
      />,
    );
    await waitFor(() => expect(textEl()?.hasAttribute('data-lakar-editing')).toBe(true));
    expect(onEditTextStarted).toHaveBeenCalledTimes(1);
  });

  it('Escape leaves editing and SAVES the text (does not cancel)', async () => {
    const onCommit = await startEdit();
    textEl().textContent = 'Hello world';
    fireEvent.input(textEl());
    const esc = fireEvent.keyDown(textEl(), { key: 'Escape' });
    expect(esc).toBe(false);
    await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(1));
    expect((onCommit.mock.calls[0] as unknown[])[0]).toEqual([{ op: 'update', id: TEXT, patch: { content: 'Hello world' } }]);
    expect(textEl().hasAttribute('data-lakar-editing')).toBe(false);
  });

  it('Enter = new line (keeps editing, no commit); ⌘+Enter saves', async () => {
    const onCommit = await startEdit();
    const enter = fireEvent.keyDown(textEl(), { key: 'Enter' });
    expect(enter).toBe(false);
    expect(textEl().hasAttribute('data-lakar-editing')).toBe(true);
    expect(onCommit).not.toHaveBeenCalled();
    textEl().textContent = 'Hi';
    fireEvent.input(textEl());
    fireEvent.keyDown(textEl(), { key: 'Enter', metaKey: true });
    await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(1));
    expect(textEl().hasAttribute('data-lakar-editing')).toBe(false);
  });
});