// Free nodes on the page (v20, Figma parity): shapes outside boards render without board label/background, can be selected,
// moved (update page x/y), dropped into a board (move + board space x/y), and board children released on empty
// canvas come out as free nodes. Insert tools on empty canvas insert free nodes. jsdom has no layout → the measured node
// box is degenerate at its top left corner, so a node is selected by pressing exactly at that point.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { LakarDocument } from '@lakar/schema';
import { Canvas } from './Canvas';
import { renderUi } from './test/dom';
import { BOARD, CARD, makeDoc, SLUG } from './test/fixtures';

type Props = ComponentProps<typeof Canvas>;

const FREE = 'Free0001';
const B2 = 'Board002';

/** Hero (0,0 400×300), Beta (440,0 400×300), and an 80×40 free frame node on the page (900, 0). */
const docFree = (rev = 1): LakarDocument => {
  const doc = makeDoc(rev);
  const kids = doc.pages[0]!.children as unknown[];
  kids.push({ type: 'board', id: B2, name: 'Beta', x: 440, y: 0, width: 400, height: 300, screen: 'landing', children: [] });
  kids.push({ type: 'frame', id: FREE, name: 'Loose', position: 'absolute', x: 900, y: 0, width: 80, height: 40, fills: [{ type: 'solid', color: '#F97316' }], children: [] });
  return doc;
};
const ITEMS = [
  { id: BOARD, name: 'Hero', x: 0, y: 0, width: 400, height: 300 },
  { id: B2, name: 'Beta', x: 440, y: 0, width: 400, height: 300 },
  { id: FREE, name: 'Loose', x: 900, y: 0, width: 80, height: 40, free: 'frame' },
];

function baseProps(over: Partial<Props> = {}): Props {
  const doc = over.doc ?? docFree(1);
  return { slug: SLUG, rev: doc.rev, boards: ITEMS, doc, camera: { x: 0, y: 0, z: 1 }, highlight: undefined, onSelect: vi.fn(), ...over };
}

const section = () => document.querySelector('section.canvas')!;
const liveHost = (id: string) => document.querySelector<HTMLElement>(`[data-live-board="${id}"]`);
const mountedIn = (boardId: string, id: string) => waitFor(() => expect(liveHost(boardId)?.shadowRoot?.querySelector(`[data-lakar-id="${id}"]`) ?? null).not.toBeNull());

const down = (x: number, y: number) => fireEvent.pointerDown(section(), { clientX: x, clientY: y, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
const move = (x: number, y: number) => fireEvent.pointerMove(section(), { clientX: x, clientY: y, buttons: 1, pointerId: 1, pointerType: 'mouse' });
const up = (x: number, y: number) => fireEvent.pointerUp(section(), { clientX: x, clientY: y, button: 0, pointerId: 1, pointerType: 'mouse' });

describe('Canvas — free nodes on the page (v20)', () => {
  it('rendered without board label/background, mounted live, and its size reported through onRootSize', async () => {
    const onRootSize = vi.fn();
    renderUi(<Canvas {...baseProps({ onRootSize })} />);
    const item = document.querySelector<HTMLElement>(`[data-free-root="${FREE}"]`);
    expect(item).not.toBeNull();
    expect(item!.classList.contains('free-root')).toBe(true);
    // Not a board: no label and not an insert target (`data-board`).
    expect(document.querySelector(`[data-board-label="${FREE}"]`)).toBeNull();
    expect(document.querySelector(`[data-board="${FREE}"]`)).toBeNull();
    await mountedIn(FREE, FREE);
    expect(liveHost(FREE)!.classList.contains('free')).toBe(true);
    await waitFor(() => expect(onRootSize).toHaveBeenCalledWith(FREE, expect.any(Number), expect.any(Number)));
  });

  it('clicking a free node selects itself (top layer, not a board)', async () => {
    const onSelect = vi.fn();
    renderUi(<Canvas {...baseProps({ editable: true, onSelect })} />);
    await mountedIn(FREE, FREE);
    down(900, 0);
    up(900, 0);
    await waitFor(() => expect(onSelect).toHaveBeenCalled());
    expect(onSelect.mock.calls.at(-1)![0]).toBe(FREE);
  });

  it('moving a free node on empty canvas → update x/y in page coordinates', async () => {
    const onCommit = vi.fn(async () => 2);
    renderUi(<Canvas {...baseProps({ editable: true, selection: [FREE], onCommit })} />);
    await mountedIn(FREE, FREE);
    down(900, 0);
    move(930, 20);
    move(950, 30);
    up(950, 30);
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: FREE, patch: { x: 950, y: 30 } }], 'Move Loose'));
  });

  it('a free node dragged into a board → move into the board + x/y in board space', async () => {
    const onCommit = vi.fn(async () => 2);
    renderUi(<Canvas {...baseProps({ editable: true, selection: [FREE], onCommit })} />);
    await mountedIn(FREE, FREE);
    down(900, 0);
    move(700, 50);
    move(600, 100);
    await waitFor(() => expect(document.querySelector('.edit-drop-target')).not.toBeNull());
    up(600, 100);
    await waitFor(() =>
      expect(onCommit).toHaveBeenCalledWith(
        [
          { op: 'move', id: FREE, parentId: B2 },
          { op: 'update', id: FREE, patch: { position: 'absolute', x: 160, y: 100 } },
        ],
        'Move Loose to Beta',
      ),
    );
  });

  it('Alt+drag a free node: after the copy mounts, the original returns to its place (selectable) and the ghost is gone', async () => {
    const onCommit = vi.fn(async () => 2);
    const onCommitDuplicate = vi.fn(async () => 2);
    const view = renderUi(<Canvas {...baseProps({ editable: true, selection: [FREE], onCommit, onCommitDuplicate })} />);
    await mountedIn(FREE, FREE);
    const item = () => document.querySelector<HTMLElement>(`[data-free-root="${FREE}"]`)!;
    expect(item().style.left).toBe('900px');
    down(900, 0);
    fireEvent.pointerMove(section(), { clientX: 1000, clientY: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', altKey: true });
    await waitFor(() => expect(document.querySelector('.edit-dup-ghost')).not.toBeNull());
    fireEvent.pointerUp(section(), { clientX: 1000, clientY: 0, button: 0, pointerId: 1, pointerType: 'mouse', altKey: true });
    await waitFor(() => expect(onCommitDuplicate).toHaveBeenCalledWith([{ op: 'duplicate', id: FREE, patch: { x: 1000, y: 0 }, ref: 'dup0' }], 'Duplicate Loose'));
    // Waiting for the rev 2 document: the original still shows at the copy's position (held preview).
    expect(item().style.left).toBe('1000px');
    // Rev 2 holds copy Copy0001 at x=1000; the original is unchanged so it is not remounted.
    const doc2 = docFree(2);
    (doc2.pages[0]!.children as unknown[]).push({ type: 'frame', id: 'Copy0001', name: 'Loose', position: 'absolute', x: 1000, y: 0, width: 80, height: 40, children: [] });
    const items2 = [...ITEMS, { id: 'Copy0001', name: 'Loose', x: 1000, y: 0, width: 80, height: 40, free: 'frame' }];
    view.rerender(<Canvas {...baseProps({ editable: true, selection: ['Copy0001'], onCommit, onCommitDuplicate, doc: doc2, rev: 2, boards: items2 })} />);
    await mountedIn('Copy0001', 'Copy0001');
    await waitFor(() => expect(item().style.left).toBe('900px'));
    expect(document.querySelector('.edit-dup-ghost')).toBeNull();
  });

  it('a board child released on empty canvas → comes out as a free node (move to the page + page x/y)', async () => {
    const onCommit = vi.fn(async () => 2);
    renderUi(<Canvas {...baseProps({ editable: true, selection: [CARD], onCommit })} />);
    await mountedIn(BOARD, CARD);
    down(0, 0);
    move(200, 200);
    move(300, 420);
    // Empty canvas: no target container to highlight.
    expect(document.querySelector('.edit-drop-target')).toBeNull();
    up(300, 420);
    await waitFor(() =>
      expect(onCommit).toHaveBeenCalledWith(
        [
          { op: 'move', id: CARD, parentId: null },
          { op: 'update', id: CARD, patch: { position: 'absolute', x: 300, y: 420, constraints: null } },
        ],
        'Move Card out to canvas',
      ),
    );
  });

  it('insert tools on empty canvas: drag and click insert (not ignored) without a board', async () => {
    const onInsert = vi.fn();
    const t = renderUi(<Canvas {...baseProps({ editable: true, onInsert })} />);
    await t.user.click(screen.getByRole('button', { name: 'Rectangle (R)' }));
    down(500, 400);
    move(600, 460);
    up(600, 460);
    expect(onInsert).toHaveBeenLastCalledWith('rect', { x: 500, y: 400, size: { width: 100, height: 60 } });
    await t.user.click(screen.getByRole('button', { name: 'Ellipse (O)' }));
    down(700, 500);
    up(700, 500);
    expect(onInsert).toHaveBeenLastCalledWith('ellipse', { x: 700, y: 500 });
  });
});

describe('Canvas — Alt+drag an auto layout child (duplicate, not move)', () => {
  /** Hero holds the auto layout Row (LA, LB). */
  const docRow = (): LakarDocument => {
    const doc = makeDoc(1);
    const hero = (doc.pages[0]!.children as unknown as { children: unknown[] }[])[0]!;
    const rect = (id: string) => ({ type: 'rect', id, name: id, width: 60, height: 40, fills: [{ type: 'solid', color: '#22C55E' }] });
    hero.children.push({ type: 'frame', id: 'Row00001', name: 'Row', layout: 'row', gap: 10, position: 'absolute', x: 20, y: 200, children: [rect('LA000001'), rect('LB000001')] });
    return doc;
  };
  const rowProps = (over: Partial<Props>) => baseProps({ doc: docRow(), boards: [ITEMS[0]!], ...over });

  it('Alt on release → duplicate op + the copy moved to the target; the original is not dimmed while Alt is held', async () => {
    const onCommit = vi.fn(async () => 2);
    const onCommitDuplicate = vi.fn(async () => 2);
    renderUi(<Canvas {...rowProps({ editable: true, selection: ['LB000001'], onCommit, onCommitDuplicate })} />);
    await mountedIn(BOARD, 'LB000001');
    const el = () => liveHost(BOARD)!.shadowRoot!.querySelector<HTMLElement>('[data-lakar-id="LB000001"]')!;
    down(0, 0);
    move(150, 100);
    await waitFor(() => expect(el().style.opacity).toBe('0.35'));
    fireEvent.pointerMove(section(), { clientX: 300, clientY: 150, buttons: 1, pointerId: 1, pointerType: 'mouse', altKey: true });
    await waitFor(() => expect(el().style.opacity).toBe(''));
    fireEvent.pointerUp(section(), { clientX: 300, clientY: 150, button: 0, pointerId: 1, pointerType: 'mouse', altKey: true });
    await waitFor(() => expect(onCommitDuplicate).toHaveBeenCalled());
    const [ops, label] = onCommitDuplicate.mock.calls[0] as unknown as [{ op: string; id: string; parentId?: string }[], string];
    expect(label).toBe('Duplicate LB000001');
    expect(ops[0]).toEqual({ op: 'duplicate', id: 'LB000001', ref: 'dup0' });
    expect(ops[1]).toMatchObject({ op: 'move', id: '@dup0' });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('without Alt on release → still an ordinary move (onCommit), not a duplicate', async () => {
    const onCommit = vi.fn(async () => 2);
    const onCommitDuplicate = vi.fn(async () => 2);
    renderUi(<Canvas {...rowProps({ editable: true, selection: ['LB000001'], onCommit, onCommitDuplicate })} />);
    await mountedIn(BOARD, 'LB000001');
    down(0, 0);
    move(150, 100);
    move(300, 150);
    up(300, 150);
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    expect((onCommit.mock.calls[0] as unknown as [unknown])[0]).toEqual([
      { op: 'move', id: 'LB000001', parentId: BOARD },
      { op: 'update', id: 'LB000001', patch: { position: 'absolute', x: 300, y: 150 } },
    ]);
    expect(onCommitDuplicate).not.toHaveBeenCalled();
  });
});

describe('Canvas — Ctrl+click (Figma parity: deepest layer)', () => {
  it('Ctrl+left click (macOS fires contextmenu) does not open the context menu; right click still does', async () => {
    const onContextMenu = vi.fn();
    renderUi(<Canvas {...baseProps({ editable: true, onCommit: vi.fn(async () => 2), onContextMenu })} />);
    await mountedIn(BOARD, CARD);
    const ctrl = fireEvent.contextMenu(section(), { clientX: 30, clientY: 30, button: 0, ctrlKey: true });
    expect(ctrl).toBe(false);
    expect(onContextMenu).not.toHaveBeenCalled();
    fireEvent.contextMenu(section(), { clientX: 30, clientY: 30, button: 2 });
    expect(onContextMenu).toHaveBeenCalled();
  });
});

describe('Canvas — resize from anywhere along the selection sides (Figma parity)', () => {
  it('an editable selection has n/e/s/w edge zones with data-handle; press the right edge + drag = resize (not a move)', async () => {
    const onCommit = vi.fn(async () => 2);
    renderUi(<Canvas {...baseProps({ editable: true, selection: [CARD], onCommit })} />);
    await mountedIn(BOARD, CARD);
    await waitFor(() => expect(document.querySelectorAll('.selection > .edge[data-handle]')).toHaveLength(4));
    const edge = document.querySelector<HTMLElement>('.selection > .edge.e')!;
    fireEvent.pointerDown(edge, { clientX: 0, clientY: 0, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    move(40, 0);
    up(40, 0);
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    const ops = (onCommit.mock.calls[0] as unknown as [{ op: string; id: string; patch: Record<string, unknown> }[]])[0];
    expect(ops[0]).toMatchObject({ op: 'update', id: CARD });
    expect(Object.keys(ops[0]!.patch)).toContain('width');
  });
});

