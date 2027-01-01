// Play on the canvas (plan-import-exact-motion): the buttons on a board's head, a tall board scrolling inside its
// 900 px frame, and stopping with everything as it was. The motion itself is tested in Chromium (packages/render).
import { fireEvent, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { LakarDocument } from '@lakar/schema';
import { Canvas } from './Canvas';
import { PLAY_HEIGHT } from './boardPlay';
import { liveScroller } from './liveBoard';
import { renderUi } from './test/dom';
import { BOARD, BOARDS, CARD, makeDoc, SLUG } from './test/fixtures';

type Props = ComponentProps<typeof Canvas>;
type Loose = Record<string, any>;
const NEXT = 'Board002';

/** The fixture board, 3000 px tall, with an animated and clickable card, plus a second board to go to. */
function playDoc(card: Loose = { animations: [{ presetId: 'fade' }] }): LakarDocument {
  const doc = makeDoc(1) as unknown as { pages: { children: Loose[] }[] };
  const board = doc.pages[0]!.children[0]!;
  board.height = 3000;
  Object.assign(board.children[0], card);
  doc.pages[0]!.children.push({ ...structuredClone(board), id: NEXT, name: 'Detail', x: 500, height: 300, children: [{ ...board.children[0], id: 'Card0002', animations: [{ presetId: 'spin' }], interactions: [{ id: 'IntBack1', trigger: 'click', action: { kind: 'back' } }] }] });
  return doc as unknown as LakarDocument;
}
const boards = [{ ...BOARDS[0]!, height: 3000 }, { ...BOARDS[0]!, id: NEXT, name: 'Detail', x: 500 }];

const props = (over: Partial<Props> = {}): Props => ({
  slug: SLUG,
  rev: 1,
  boards,
  doc: playDoc(),
  camera: { x: 0, y: 40, z: 1 },
  highlight: undefined,
  onSelect: vi.fn(),
  editable: true,
  onCommit: vi.fn(),
  ...over,
});
const host = (id = BOARD) => document.querySelector<HTMLElement>(`[data-live-board="${id}"]`)!;
const frame = (id = BOARD) => document.querySelector<HTMLElement>(`[data-board="${id}"]`)!;
const node = async (id: string, board = BOARD) => {
  await waitFor(() => expect(host(board)?.shadowRoot?.querySelector(`[data-lakar-id="${id}"]`) ?? null).not.toBeNull());
  return host(board).shadowRoot!.querySelector<HTMLElement>(`[data-lakar-id="${id}"]`)!;
};
const play = (name = 'Hero') => screen.getByRole('group', { name: `${name} playback` }).querySelector<HTMLButtonElement>('.play')!;
const playing = (id = BOARD) => waitFor(() => expect(liveScroller(host(id))).toBeDefined());
const stopped = (id = BOARD) => waitFor(() => expect(liveScroller(host(id))).toBeUndefined());

describe('Play on the canvas', () => {
  it('shows only on boards with an animation or an interaction', async () => {
    const plain = makeDoc(1);
    const { rerender } = renderUi(<Canvas {...props({ doc: plain, boards: BOARDS })} />);
    await node(CARD);
    expect(screen.queryByRole('button', { name: 'Play' })).toBeNull();
    rerender(<Canvas {...props({ doc: playDoc({ interactions: [{ id: 'IntOpen1', trigger: 'click', action: { kind: 'navigate', boardId: NEXT } }] }) })} />);
    await waitFor(() => expect(play()).toHaveAccessibleName('Play'));
  });

  it('runs a tall board in a 900 px frame without selection, and Esc brings back exactly what was there', async () => {
    const p = props({ selection: [CARD], onSelectIds: vi.fn(), onHugHeight: vi.fn() });
    renderUi(<Canvas {...p} />);
    await node(CARD);
    const before = { frame: frame().getAttribute('style'), host: host().getAttribute('style'), css: host().shadowRoot!.innerHTML };
    fireEvent.click(play());
    await playing();
    expect(frame()).toHaveClass('playing');
    expect(frame().style.height).toBe(`${PLAY_HEIGHT}px`);
    expect(host().style.height).toBe(`${PLAY_HEIGHT}px`);
    expect(play()).toHaveAccessibleName('Pause');
    expect(document.querySelector('[data-handle]')).toBeNull();

    // Editor shortcuts do not reach the document while the board has the keyboard.
    const shortcut = vi.fn();
    window.addEventListener('keydown', shortcut);
    onTestFinished(() => window.removeEventListener('keydown', shortcut));
    fireEvent.keyDown(document.body, { key: 'Delete' });
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    fireEvent.pointerDown(await node(CARD), { button: 0, composed: true });
    expect(shortcut).not.toHaveBeenCalled();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    await stopped();
    expect(shortcut).not.toHaveBeenCalled();
    expect(frame()).not.toHaveClass('playing');
    expect({ frame: frame().getAttribute('style'), host: host().getAttribute('style'), css: host().shadowRoot!.innerHTML.replace(' tabindex="-1"', '') }).toEqual(before);
    expect(p.onCommit).not.toHaveBeenCalled();
    expect(p.onSelectIds).not.toHaveBeenCalled();
    expect(p.onSelect).not.toHaveBeenCalled();
  });

  it('Pause and a press elsewhere stop it; Restart mounts the board again', async () => {
    renderUi(<Canvas {...props()} />);
    await node(CARD);
    fireEvent.click(play());
    await playing();
    const first = await node(CARD);
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    await waitFor(async () => expect(await node(CARD)).not.toBe(first));
    expect(liveScroller(host())).toBeDefined();
    fireEvent.click(play());
    await stopped();
    fireEvent.click(play());
    await playing();
    fireEvent.pointerDown(document.body, { button: 0 });
    await stopped();
  });

  it('the wheel scrolls the playing board, and still zooms with Ctrl', async () => {
    renderUi(<Canvas {...props()} />);
    await node(CARD);
    fireEvent.click(play());
    await playing();
    const page = liveScroller(host())!;
    Object.defineProperties(page, { scrollHeight: { value: 3000 }, clientHeight: { value: 900 } });
    // `fireEvent` returns false when the canvas took the event for itself.
    expect(fireEvent.wheel(host(), { deltaY: 100 })).toBe(true);
    expect(fireEvent.wheel(host(), { deltaY: 100, ctrlKey: true })).toBe(false);
  });

  it('a click interaction plays the next board, and `back` returns', async () => {
    renderUi(<Canvas {...props({ doc: playDoc({ interactions: [{ id: 'IntOpen1', trigger: 'click', action: { kind: 'navigate', boardId: NEXT } }] }) })} />);
    await node(CARD);
    fireEvent.click(play());
    await playing();
    fireEvent.click(await node(CARD), { composed: true });
    await playing(NEXT);
    await stopped();
    fireEvent.click(await node('Card0002', NEXT), { composed: true });
    await playing();
    await stopped(NEXT);
  });
});
