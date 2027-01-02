// Play on the canvas (plan-import-exact-motion): the buttons on a board's head, a tall board scrolling inside its
// 900 px frame, and stopping with everything as it was. The motion itself is tested in Chromium (packages/render).
import { fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { LakarDocument } from '@lakar/schema';
import { Canvas } from './Canvas';
import { playHeight, useTimed } from './boardPlay';
import type { Fired } from './interactions';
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
    // Hover navigation only works in Present, so Play would do nothing here.
    rerender(<Canvas {...props({ doc: playDoc({ interactions: [{ id: 'IntOver1', trigger: 'hover', action: { kind: 'navigate', boardId: NEXT } }] }) })} />);
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Hero playback' })).toBeNull());
  });

  it('an interaction on an instance makes the board playable, and its timer fires once', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    onTestFinished(() => open.mockRestore());
    const doc = playDoc({}) as unknown as { pages: { children: Loose[] }[] };
    const [hero, detail] = doc.pages[0]!.children as [Loose, Loose];
    const layer = (id: string) => ({ type: 'rect', id, name: id, width: 10, height: 10 });
    detail.children.push({ type: 'frame', id: 'Master01', name: 'Banner', layout: 'row', width: 40, height: 20, component: { props: [], slots: [] }, children: [layer('Layer001'), layer('Layer002')] });
    hero.children.push({ type: 'instance', id: 'Inst0001', name: 'Banner', componentId: 'Master01', interactions: [{ id: 'IntTime1', trigger: 'afterDelay', delayMs: 5, action: { kind: 'openLink', url: 'https://example.com' } }] });
    renderUi(<Canvas {...props({ doc: doc as unknown as LakarDocument })} />);
    await node('Inst0001/Layer001');
    fireEvent.click(play());
    await waitFor(() => expect(open).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('the frame of a playing board has the shape of a window, never lower than 900', () => {
    expect([375, 1440, 2560].map(playHeight)).toEqual([900, 900, 1600]);
  });

  it('runs a tall board in a 900 px frame without selection, and Esc brings back exactly what was there', async () => {
    const p = props({ selection: [CARD], onSelectIds: vi.fn(), onHugHeight: vi.fn() });
    renderUi(<Canvas {...p} />);
    await node(CARD);
    const before = { frame: frame().getAttribute('style'), host: host().getAttribute('style'), css: host().shadowRoot!.innerHTML };
    fireEvent.click(play());
    await playing();
    expect(frame()).toHaveClass('playing');
    expect(frame().style.height).toBe('900px');
    expect(host().style.height).toBe('900px');
    expect(play()).toHaveAccessibleName('Pause');
    expect(document.querySelector('[data-handle]')).toBeNull();

    // Editor shortcuts do not reach the document while the board has the keyboard.
    const shortcut = vi.fn();
    window.addEventListener('keydown', shortcut);
    onTestFinished(() => window.removeEventListener('keydown', shortcut));
    fireEvent.keyDown(document.body, { key: 'Delete' });
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    window.addEventListener('paste', shortcut);
    onTestFinished(() => window.removeEventListener('paste', shortcut));
    fireEvent.paste(document.body);
    fireEvent.pointerDown(await node(CARD), { button: 0, composed: true });
    expect(shortcut).not.toHaveBeenCalled();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    await stopped();
    expect(shortcut).not.toHaveBeenCalled();
    expect(frame()).not.toHaveClass('playing');
    expect({ frame: frame().getAttribute('style'), host: host().getAttribute('style'), css: host().shadowRoot!.innerHTML }).toEqual(before);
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

describe('Play on the canvas: switches', () => {
  const SWITCHES = [{ id: 'tabs', name: 'Tabs', states: ['A', 'B', 'C'] }];
  const act = (id: string, action: Loose, trigger = 'click', more: Loose = {}) => ({ type: 'rect', id, name: id, width: 20, height: 20, interactions: [{ id: `I${id.slice(1)}`, trigger, action, ...more }] });
  const switchDoc = (children: Loose[], switches: Loose[] = SWITCHES) => {
    const doc = playDoc({}) as unknown as { pages: { children: Loose[] }[] };
    Object.assign(doc.pages[0]!.children[0]!, { switches });
    doc.pages[0]!.children[0]!.children.push(...children);
    return doc as unknown as LakarDocument;
  };
  const words = () => host().shadowRoot!.querySelector(`[data-lakar-id="${BOARD}"]`)!.getAttribute('data-lakar-sw');

  it('a click moves the switch without mounting the board again or writing anything; Esc puts everything back', async () => {
    const p = props({ doc: switchDoc([act('Next0001', { kind: 'setSwitch', switchId: 'tabs', step: 'next' }), act('Jump0001', { kind: 'setSwitch', switchId: 'tabs', to: 'C' }), act('Gone0001', { kind: 'setSwitch', switchId: 'gone', step: 'next' }), act('Wrong001', { kind: 'setSwitch', switchId: 'tabs', to: 'Z' })]) });
    renderUi(<Canvas {...p} />);
    await node('Next0001');
    expect(words()).toBe('tabs:0');
    const before = host().shadowRoot!.innerHTML;
    fireEvent.click(play());
    await playing();
    const next = await node('Next0001');
    fireEvent.click(next);
    expect(words()).toBe('tabs:1 <tabs:0');
    fireEvent.click(await node('Jump0001'));
    expect(words()).toBe('tabs:2 <tabs:1');
    for (const id of ['Next0001', 'Gone0001', 'Wrong001']) fireEvent.click(await node(id));
    expect(words()).toBe('tabs:2 <tabs:1');
    expect(await node('Next0001')).toBe(next);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await stopped();
    expect(host().shadowRoot!.innerHTML).toBe(before);
    expect(p.onCommit).not.toHaveBeenCalled();
  });

  it('Restart starts from the initial states; a key and a timer move a switch too', async () => {
    renderUi(<Canvas {...props({ doc: switchDoc([act('Key00001', { kind: 'setSwitch', switchId: 'tabs', step: 'next' }, 'key', { key: 'n' }), act('Time0001', { kind: 'setSwitch', switchId: 'tabs', to: 'C' }, 'afterDelay', { delayMs: 300 })]) })} />);
    await node('Key00001');
    fireEvent.click(play());
    await playing();
    await node('Key00001');
    fireEvent.keyDown(document.body, { key: 'n' });
    expect(words()).toBe('tabs:1 <tabs:0');
    await waitFor(() => expect(words()).toBe('tabs:2 <tabs:1'));
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(words()).toBe('tabs:0'));
  });

  it('a timed action on the board waits until the board is mounted; the others do not', async () => {
    const timed = (id: string, action: Loose): Fired => ({ i: { id, trigger: 'afterDelay', delayMs: 1, action } as never, from: 'Layer001' });
    const list = [timed('IntMove1', { kind: 'setSwitch', switchId: 'tabs', step: 'next' }), timed('IntOpen1', { kind: 'navigate', boardId: NEXT })];
    const ran: string[] = [];
    const run = (f: Fired) => void ran.push(f.i.id);
    const { rerender } = renderHook(({ visit, mounted }) => useTimed(visit, mounted, () => list, run), { initialProps: { visit: 1, mounted: false } });
    await waitFor(() => expect(ran).toEqual(['IntOpen1']));
    rerender({ visit: 1, mounted: true });
    expect(ran).toEqual(['IntOpen1', 'IntMove1']);
    // What waited for a board that is gone is dropped.
    rerender({ visit: 2, mounted: false });
    await waitFor(() => expect(ran).toHaveLength(3));
    rerender({ visit: 3, mounted: true });
    await waitFor(() => expect(ran).toHaveLength(5));
    expect(ran.slice(2)).toEqual(['IntOpen1', 'IntMove1', 'IntOpen1']);
  });

  it('a board whose only life is a timed switch can be played, and the timer ends with Play', async () => {
    renderUi(<Canvas {...props({ doc: switchDoc([], [{ ...SWITCHES[0]!, loop: true, autoMs: 500 }]) })} />);
    await node(CARD);
    fireEvent.click(play());
    await playing();
    await waitFor(() => expect(words()).toBe('tabs:1 <tabs:0'), { timeout: 2000 });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await stopped();
    await new Promise((r) => setTimeout(r, 700));
    expect(words()).toBe('tabs:0');
  });

  it('scrollTo scrolls the playing board at any zoom; a missing layer and an unknown action do nothing', async () => {
    renderUi(<Canvas {...props({ doc: switchDoc([act('Down0001', { kind: 'scrollTo', nodeId: 'Far00001' }), act('Lost0001', { kind: 'scrollTo', nodeId: 'Missing1' }), { type: 'rect', id: 'Far00001', name: 'Far', width: 20, height: 20 }]) })} />);
    await node('Down0001');
    fireEvent.click(play());
    await playing();
    const page = liveScroller(host())!;
    const scrollTo = vi.fn();
    Object.assign(page, { scrollTo });
    Object.defineProperty(page, 'offsetHeight', { value: 900 });
    page.getBoundingClientRect = () => ({ top: 100, height: 450 }) as DOMRect;
    const far = await node('Far00001');
    far.getBoundingClientRect = () => ({ top: 700 }) as DOMRect;
    far.getClientRects = () => [{}] as unknown as DOMRectList;
    fireEvent.click(await node('Lost0001'));
    expect(scrollTo).not.toHaveBeenCalled();
    fireEvent.click(await node('Down0001'));
    expect(scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: 'smooth' });
    // Hidden: there is no place to go to.
    far.getClientRects = () => [] as unknown as DOMRectList;
    fireEvent.click(await node('Down0001'));
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });
});
