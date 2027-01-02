// Live canvas (spec-canvas-agent-effects, spec-progressive-live-build, spec-vektor-5-pen-tool): wiring of agent effects
// (staggered reveal of new nodes, Generating label, Follow to new sections) and the Pen tool (keyboard capture, no request
// for a path < 2 points), tested through the DOM with boards really mounted by @lakar/render into a shadow root.
import { act, createEvent, fireEvent, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildSweepMs, REVEAL_MS, REVEAL_SHELL_MS, REVEAL_STEP_MS, type FadePlan } from './agentEffects';
import { Canvas, type CanvasTool, wheelZoomFactor, wheelZoomStep } from './Canvas';
import type { AgentPresence, PendingAgent } from './presence';
import type { WorkingMark } from './agentWorking';
import { dom, reducedMotion, renderUi } from './test/dom';
import { BOARD, BOARDS, CARD, makeDoc, SLUG, type Extra } from './test/fixtures';

type Props = ComponentProps<typeof Canvas>;

const NEW = { id: 'Newn0001', name: 'New card', x: 200, y: 40, width: 100, height: 60 };

function baseProps(over: Partial<Props> = {}): Props {
  const doc = over.doc ?? makeDoc(1);
  return {
    slug: SLUG,
    rev: doc.rev,
    boards: BOARDS,
    doc,
    camera: { x: 0, y: 0, z: 1 },
    highlight: undefined,
    onSelect: vi.fn(),
    ...over,
  };
}

/** Live board host (shadow root holding the mountBoard result DOM). */
const host = () => document.querySelector<HTMLElement>(`[data-live-board="${BOARD}"]`)!;
/** Wait until node `id` is in the board's shadow root. */
const mounted = (id: string) => waitFor(() => expect(host().shadowRoot?.querySelector(`[data-lakar-id="${id}"]`) ?? null).not.toBeNull());
/** Elements animated through `Element.animate` (Web Animations stub). */
const animatedIds = () => dom().animate.mock.contexts.map((el) => (el as Element).getAttribute('data-lakar-id'));

const plan = (endMs: number): FadePlan => ({ key: 'call-1', rev: 2, endMs, ids: [NEW.id] });

describe('Canvas — fade-in of new agent nodes', () => {
  it('an agent execute that finishes after the canvas opened: its new nodes fade in when the board is mounted from that rev', async () => {
    const { rerender } = renderUi(<Canvas {...baseProps({ fades: [] })} />);
    await mounted(CARD);
    expect(dom().animate).not.toHaveBeenCalled();

    rerender(<Canvas {...baseProps({ doc: makeDoc(2, [NEW]), fades: [plan(Date.now())] })} />);
    await mounted(NEW.id);
    await waitFor(() => expect(animatedIds()).toEqual([NEW.id]));
    const [keyframes, opts] = dom().animate.mock.calls[0] as unknown as [Keyframe[], KeyframeAnimationOptions];
    expect(keyframes[0]).toMatchObject({ opacity: 0, filter: 'blur(4px)' });
    expect(opts).toMatchObject({ duration: REVEAL_MS, delay: 0, fill: 'backwards' });
  });

  it('opening a document: executes finished before the canvas opened play no fade-in', async () => {
    renderUi(<Canvas {...baseProps({ doc: makeDoc(2, [NEW]), fades: [plan(Date.now() - 5_000)] })} />);
    await mounted(NEW.id);
    expect(dom().animate).not.toHaveBeenCalled();
  });

  it('reconnect: plans in the hello snapshot (fadeEpoch up) count as old and are not played', async () => {
    const { rerender } = renderUi(<Canvas {...baseProps({ fades: [], fadeEpoch: 0 })} />);
    await mounted(CARD);
    rerender(<Canvas {...baseProps({ doc: makeDoc(2, [NEW]), fades: [plan(Date.now())], fadeEpoch: 1 })} />);
    await mounted(NEW.id);
    expect(dom().animate).not.toHaveBeenCalled();
  });

  it('prefers-reduced-motion: no animation', async () => {
    reducedMotion(true);
    const { rerender } = renderUi(<Canvas {...baseProps({ fades: [] })} />);
    await mounted(CARD);
    rerender(<Canvas {...baseProps({ doc: makeDoc(2, [NEW]), fades: [plan(Date.now())] })} />);
    await mounted(NEW.id);
    expect(dom().animate).not.toHaveBeenCalled();
  });
});

describe('Canvas — agent is working indicator', () => {
  const mark = (over: Partial<WorkingMark>): WorkingMark => ({
    key: 'board:B1',
    session: 'sess0001',
    color: 'violet',
    tool: 'execute',
    boardId: BOARD,
    created: false,
    lastAt: Date.now(),
    expiresAt: Date.now() + 40_000,
    ...over,
  });

  it('mutated nodes and artboards are drawn as a visual halo, without pointer interaction; preview hides it', () => {
    const marks = [
      mark({ key: `board:${BOARD}` }),
      mark({ key: 'node:Crd00001', nodeId: CARD, rect: [8, 16, 100, 40] }),
    ];
    const { rerender } = renderUi(<Canvas {...baseProps({ working: marks })} />);
    const layer = document.querySelector('.agent-layer');
    expect(layer).toHaveAttribute('aria-hidden', 'true');
    expect(layer).toHaveClass('agent-layer');
    expect(document.querySelector('.agent-working-board')).toHaveClass('agent-working', 'violet');
    const node = document.querySelector('.agent-working-node');
    expect(node).toHaveClass('agent-working', 'violet');
    expect(node).toHaveStyle({ left: '8px', top: '16px', width: '100px', height: '40px' });

    const preview = { rev: 1, label: 'Version 1', canRestore: true, onBack: vi.fn(), onRestore: vi.fn() };
    rerender(<Canvas {...baseProps({ working: marks, preview })} />);
    expect(document.querySelector('.agent-working-board')).toBeNull();
    expect(document.querySelector('.agent-working-node')).toBeNull();
  });
});

describe('Canvas — label Generating', () => {
  const presence = (working: boolean): AgentPresence => ({ session: 's1', label: 'Claude Code', color: 'violet', working, boardId: BOARD, changed: [], createdBoards: [], changedBoards: [] });

  it('board the agent is working on: "✦ Generating · name" label in the session color; done → ordinary board label', () => {
    const { rerender } = renderUi(<Canvas {...baseProps({ presence: [presence(true)] })} />);
    const tag = screen.getByText('✦ Generating · Hero');
    expect(tag).toHaveClass('agent-generating', 'violet');
    expect(document.querySelector(`[data-board-label="${BOARD}"]`)).toHaveClass('generating');

    rerender(<Canvas {...baseProps({ presence: [presence(false)] })} />);
    expect(screen.queryByText('✦ Generating · Hero')).not.toBeInTheDocument();
    expect(document.querySelector(`[data-board-label="${BOARD}"]`)).not.toHaveClass('generating');
  });

  it('the cursor is only a pointer: no harness name, model, or action (spec-agent-scan-build)', () => {
    renderUi(<Canvas {...baseProps({ presence: [{ ...presence(true), model: 'Opus 5.5', action: 'execute · Hero' }] })} />);
    const cursor = document.querySelector('.agent-cursor')!;
    expect(cursor).toHaveClass('violet', 'working');
    expect(cursor.querySelector('svg.agent-cursor-pointer')).not.toBeNull();
    expect(cursor).toHaveTextContent(/^$/);
  });

  it('scan: the whole board while being built (also between executes), only the location node for a small edit, stops when idle', () => {
    const rect: [number, number, number, number] = [8, 16, 100, 40];
    const scans = () => [...document.querySelectorAll('.agent-scan')].map((e) => e.parentElement!.className.split(' ')[0]);
    const { rerender } = renderUi(<Canvas {...baseProps({ presence: [{ ...presence(true), drafting: true, rect }] })} />);
    expect(scans()).toEqual(['agent-outline']);
    rerender(<Canvas {...baseProps({ presence: [{ ...presence(false), drafting: true, building: true, rect }] })} />);
    expect(scans()).toEqual(['agent-outline']);
    rerender(<Canvas {...baseProps({ presence: [{ ...presence(true), rect }] })} />);
    expect(scans()).toEqual(['agent-node-outline']);
    rerender(<Canvas {...baseProps({ presence: [presence(true)] })} />);
    expect(scans()).toEqual(['agent-outline']);
    rerender(<Canvas {...baseProps({ presence: [{ ...presence(false), rect }] })} />);
    expect(scans()).toEqual([]);
    expect(document.querySelector('.agent-outline')).not.toHaveClass('working');
  });

  it('a mutation marker on a board outlined by the same session is not drawn twice; the outline stays bright', () => {
    const mark: WorkingMark = { key: `board:${BOARD}`, session: 's1', color: 'violet', tool: 'execute', boardId: BOARD, created: false, lastAt: Date.now(), expiresAt: Date.now() + 40_000 };
    const { rerender } = renderUi(<Canvas {...baseProps({ presence: [presence(false)], working: [mark] })} />);
    expect(document.querySelector('.agent-working-board')).toBeNull();
    expect(document.querySelector('.agent-outline')).toHaveClass('working');
    rerender(<Canvas {...baseProps({ presence: [presence(false)], working: [{ ...mark, session: 's2' }] })} />);
    expect(document.querySelector('.agent-working-board')).not.toBeNull();
  });

  it('an agent cursor gone from presence leaves with an animation then is removed', async () => {
    const { rerender } = renderUi(<Canvas {...baseProps({ presence: [presence(true)] })} />);
    expect(document.querySelector('.agent-cursor')).not.toHaveClass('exiting');
    rerender(<Canvas {...baseProps({ presence: [] })} />);
    expect(document.querySelector('.agent-cursor')).toHaveClass('exiting');
    await waitFor(() => expect(document.querySelector('.agent-cursor')).toBeNull());
  });

  it('old version preview: no Generating label', () => {
    const preview = { rev: 1, label: 'Version 1', canRestore: true, onBack: vi.fn(), onRestore: vi.fn() };
    renderUi(<Canvas {...baseProps({ presence: [presence(true)], preview })} />);
    expect(screen.queryByText('✦ Generating · Hero')).not.toBeInTheDocument();
  });
});

describe('Canvas — progressive reveal (spec-progressive-live-build)', () => {
  /**
   * New section: a title + a row of three cards (each card has one child = atom). Section and row are split into shells;
   * units = title + three cards, in document order.
   */
  const card = (n: number): Extra => ({ id: `Crd0000${n}`, name: `Card ${n}`, x: (n - 1) * 120, y: 0, width: 110, height: 80, children: [{ id: `Fill000${n}`, name: 'Fill', x: 8, y: 8, width: 40, height: 20 }] });
  const SECTION: Extra = {
    id: 'Sect0001',
    name: 'Section / Features',
    x: 0,
    y: 120,
    width: 400,
    height: 160,
    children: [
      { id: 'Titl0001', name: 'Title', x: 0, y: 0, width: 200, height: 30 },
      { id: 'Rows0001', name: 'Row', x: 0, y: 40, width: 400, height: 100, children: [card(1), card(2), card(3)] },
    ],
  };
  const created = ['Sect0001', 'Titl0001', 'Rows0001', 'Crd00001', 'Fill0001', 'Crd00002', 'Fill0002', 'Crd00003', 'Fill0003'];
  const calls = () => dom().animate.mock.calls.map((c, i) => ({ id: (dom().animate.mock.contexts[i] as Element).getAttribute('data-lakar-id'), keyframes: c[0] as unknown as Keyframe[], opts: c[1] as unknown as KeyframeAnimationOptions }));

  it('a new section enters block by block from the top: units in order with stagger, containers only fade opacity', async () => {
    const { rerender } = renderUi(<Canvas {...baseProps({ fades: [] })} />);
    await mounted(CARD);
    rerender(<Canvas {...baseProps({ doc: makeDoc(2, [SECTION]), fades: [{ key: 'call-s', rev: 2, endMs: Date.now(), ids: created }] })} />);
    await mounted('Crd00003');
    await waitFor(() => expect(dom().animate).toHaveBeenCalled());
    const all = calls();
    const units = all.filter((c) => 'translate' in c.keyframes[0]!);
    const shells = all.filter((c) => !('translate' in c.keyframes[0]!));
    // Document order = top to bottom; the section does not appear as one block.
    expect(units.map((u) => u.id)).toEqual(['Titl0001', 'Crd00001', 'Crd00002', 'Crd00003']);
    expect(units.map((u) => u.opts.delay)).toEqual([0, 1, 2, 3].map((i) => i * REVEAL_STEP_MS));
    expect(units[0]!.keyframes[0]).toMatchObject({ opacity: 0, translate: '0 12px', filter: 'blur(4px)' });
    expect(units[0]!.opts).toMatchObject({ duration: REVEAL_MS, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'backwards' });
    // Shells (section, row) start with their first unit, opacity only.
    expect(shells.map((s) => [s.id, s.opts.delay])).toEqual([
      ['Sect0001', 0],
      ['Rows0001', REVEAL_STEP_MS],
    ]);
    expect(shells[0]!.keyframes).toEqual([{ opacity: 0 }, { opacity: expect.any(String) }]);
    expect(shells[0]!.opts.duration).toBe(REVEAL_SHELL_MS);
    // Only opacity/translate/filter are animated.
    for (const c of all) for (const k of c.keyframes) for (const p of Object.keys(k)) expect(['opacity', 'translate', 'filter']).toContain(p);
  });

  it('measured geometry: the build line descends over the new node region and each unit enters when passed, then the line is removed', async () => {
    const boxes: Record<string, [number, number, number, number]> = { Titl0001: [0, 120, 200, 30], Crd00001: [0, 160, 110, 80], Crd00002: [120, 160, 110, 80], Crd00003: [240, 160, 110, 80] };
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const [x, y, w, h] = boxes[this.getAttribute('data-lakar-id') ?? ''] ?? [0, 0, 0, 0];
      return DOMRect.fromRect({ x, y, width: w, height: h });
    });
    onTestFinished(() => spy.mockRestore());
    const { rerender } = renderUi(<Canvas {...baseProps({ fades: [] })} />);
    await mounted(CARD);
    rerender(<Canvas {...baseProps({ doc: makeDoc(2, [SECTION]), fades: [{ key: 'call-b', rev: 2, endMs: Date.now(), ids: created }] })} />);
    await waitFor(() => expect(document.querySelector('.agent-build')).not.toBeNull());
    expect(document.querySelector('.agent-build')).toHaveClass('lakar');
    expect(document.querySelector('.agent-build')).toHaveStyle({ left: '0px', top: '120px', width: '350px', height: '120px' });
    const sweep = buildSweepMs(120);
    const units = calls().filter((c) => 'translate' in c.keyframes[0]!);
    expect(units.map((u) => u.opts.delay)).toEqual([15, 80, 80, 80].map((y) => Math.round((y / 120) * sweep)));
    await waitFor(() => expect(document.querySelector('.agent-build')).toBeNull(), { timeout: 2000 });
  });

  it('a new execute arrives mid-reveal: the old reveal is finished first, then the new nodes are revealed', async () => {
    const finished: string[] = [];
    Element.prototype.animate = dom().animate.mockImplementation(function (this: Element) {
      const id = this.getAttribute('data-lakar-id') ?? '';
      return { finish: () => finished.push(id), cancel() {}, finished: Promise.resolve() } as unknown as Animation;
    }) as unknown as Element['animate'];
    const { rerender } = renderUi(<Canvas {...baseProps({ fades: [] })} />);
    await mounted(CARD);
    rerender(<Canvas {...baseProps({ doc: makeDoc(2, [SECTION]), fades: [{ key: 'call-1', rev: 2, endMs: Date.now(), ids: created }] })} />);
    await waitFor(() => expect(dom().animate).toHaveBeenCalled());
    const first = dom().animate.mock.calls.length;
    expect(finished).toEqual([]);
    rerender(<Canvas {...baseProps({ doc: makeDoc(3, [SECTION, NEW]), fades: [{ key: 'call-2', rev: 3, endMs: Date.now(), ids: [NEW.id] }] })} />);
    await waitFor(() => expect(dom().animate.mock.calls.length).toBe(first + 1));
    // All first reveal animations are finished (final state) before the second reveal.
    expect(finished.sort()).toEqual(['Crd00001', 'Crd00002', 'Crd00003', 'Rows0001', 'Sect0001', 'Titl0001']);
    expect(animatedIds().at(-1)).toBe(NEW.id);
  });

  it('opening a document whose section is already done: no reveal (reconnect and reduced motion: the fade tests above)', async () => {
    renderUi(<Canvas {...baseProps({ doc: makeDoc(2, [SECTION]), fades: [{ key: 'old', rev: 2, endMs: Date.now() - 5_000, ids: created }] })} />);
    await mounted('Crd00003');
    expect(dom().animate).not.toHaveBeenCalled();
  });
});

describe('Canvas — Follow agent to a new section', () => {
  function viewport(w: number, h: number) {
    const cw = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    const ch = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => w });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => h });
    onTestFinished(() => {
      if (cw) Object.defineProperty(HTMLElement.prototype, 'clientWidth', cw);
      if (ch) Object.defineProperty(HTMLElement.prototype, 'clientHeight', ch);
    });
  }
  const tall = [{ ...BOARDS[0]!, height: 2000 }];
  const boardBox = () => document.querySelector<HTMLElement>(`[data-board="${BOARD}"]`)!.style;

  it('the camera moves to the new section (not just the board) until the section is fully visible', async () => {
    viewport(800, 600);
    reducedMotion(true);
    const onFocused = vi.fn();
    const { rerender } = renderUi(<Canvas {...baseProps({ boards: tall, onFocused })} />);
    rerender(<Canvas {...baseProps({ boards: tall, onFocused, focus: { boardId: BOARD, nonce: 7, rect: [0, 1200, 400, 300] } })} />);
    await waitFor(() => expect(onFocused).toHaveBeenCalledWith(7));
    const top = parseFloat(boardBox().top);
    // Section at y 1200–1500 on screen: inside the 600 viewport (zoom stays 1).
    expect(parseFloat(boardBox().width)).toBe(400);
    expect(top + 1200).toBeGreaterThanOrEqual(18);
    expect(top + 1500).toBeLessThanOrEqual(600);
  });

  it('new section already visible: the camera stays', async () => {
    viewport(800, 600);
    reducedMotion(true);
    const onFocused = vi.fn();
    const { rerender } = renderUi(<Canvas {...baseProps({ boards: tall, onFocused })} />);
    rerender(<Canvas {...baseProps({ boards: tall, onFocused, focus: { boardId: BOARD, nonce: 8, rect: [0, 100, 400, 200] } })} />);
    await waitFor(() => expect(onFocused).toHaveBeenCalledWith(8));
    expect(boardBox().top).toBe('0px');
  });
});

describe('Canvas — Generating label on the first execute', () => {
  const pending: PendingAgent[] = [{ session: 's1', label: 'Claude Code', color: 'violet', action: 'Build navbar and hero' }];

  it('target board not known yet: document level label, not on a board', () => {
    renderUi(<Canvas {...baseProps({ pending })} />);
    const chip = screen.getByText('✦ Generating · Claude Code');
    expect(chip).toHaveClass('agent-generating', 'doc-pending', 'violet');
    expect(chip).toHaveAttribute('title', 'Build navbar and hero');
    expect(document.querySelector(`[data-board-label="${BOARD}"]`)).not.toHaveClass('generating');
  });

  it('empty document: empty canvas without a waiting overlay; the Generating chip stays; version preview → no label', () => {
    const { rerender } = renderUi(<Canvas {...baseProps({ boards: [], pending })} />);
    expect(document.querySelector('.canvas-waiting')).not.toBeInTheDocument();
    expect(screen.getByText('✦ Generating · Claude Code')).toBeInTheDocument();
    rerender(<Canvas {...baseProps({ boards: [] })} />);
    expect(document.querySelector('.canvas-waiting')).not.toBeInTheDocument();
    const preview = { rev: 1, label: 'Version 1', canRestore: true, onBack: vi.fn(), onRestore: vi.fn() };
    rerender(<Canvas {...baseProps({ pending, preview })} />);
    expect(screen.queryByText('✦ Generating · Claude Code')).not.toBeInTheDocument();
  });

  it('a [WIP] board between executes (building): the Generating label stays on the board', () => {
    const p: AgentPresence = { session: 's1', label: 'Claude Code', color: 'lakar', working: false, building: true, boardId: BOARD, changed: [], createdBoards: [], changedBoards: [] };
    renderUi(<Canvas {...baseProps({ presence: [p] })} />);
    expect(screen.getByText('✦ Generating · Hero')).toHaveClass('agent-generating');
  });
});

describe("Canvas — board height:'hug' (spec-board-hug-height)", () => {
  /** Fixture document with a `height:'hug'` board. */
  const hugDoc = () => {
    const doc = makeDoc(1);
    (doc.pages[0]!.children[0] as { height: unknown }).height = 'hug';
    return doc;
  };
  const frameEl = () => document.querySelector<HTMLElement>(`[data-board="${BOARD}"]`)!;

  it('the live host has auto height and its height is reported after mount; the board frame uses the measured height from props', async () => {
    const onHugHeight = vi.fn();
    const boards = [{ ...BOARDS[0]!, height: 900, hug: true as const }];
    const { rerender } = renderUi(<Canvas {...baseProps({ doc: hugDoc(), boards, onHugHeight })} />);
    await mounted(CARD);
    expect(host().style.height).toBe('');
    // jsdom has no layout: offsetHeight 0 (in a browser = height of the shadow root content).
    await waitFor(() => expect(onHugHeight).toHaveBeenCalledWith(BOARD, 0));
    expect(frameEl().style.height).toBe('900px');
    rerender(<Canvas {...baseProps({ doc: hugDoc(), boards: [{ ...boards[0]!, height: 640 }], onHugHeight })} />);
    expect(frameEl().style.height).toBe('640px');
  });

  it('board with a numeric height: host as tall as the board, no height report (old behavior)', async () => {
    const onHugHeight = vi.fn();
    renderUi(<Canvas {...baseProps({ onHugHeight })} />);
    await mounted(CARD);
    expect(host().style.height).toBe('300px');
    expect(onHugHeight).not.toHaveBeenCalled();
  });
});

describe('Canvas — Pen tool', () => {
  function penCanvas() {
    const onSelect = vi.fn();
    const onSelectIds = vi.fn();
    const onInsert = vi.fn();
    const onCommit = vi.fn(async () => 2);
    const onCommitCreate = vi.fn(async () => 'Path0001');
    const view = renderUi(<Canvas {...baseProps({ editable: true, selection: [CARD], onSelect, onSelectIds, onInsert, onCommit, onCommitCreate })} />);
    // Keydown listener outside the canvas (e.g. Viewer's delete node shortcut): must not receive Pen keys.
    const outside = vi.fn();
    window.addEventListener('keydown', outside);
    onTestFinished(() => window.removeEventListener('keydown', outside));
    return { ...view, onSelect, onSelectIds, onInsert, onCommit, onCommitCreate, outside };
  }
  const pen = () => screen.getByRole('button', { name: 'Pen (P)' });
  /** Click at page (x, y) (camera 0,0,1, canvas at 0,0 in jsdom). */
  const tap = (x: number, y: number) => {
    const target = document.querySelector(`[data-board="${BOARD}"]`)!;
    fireEvent.pointerDown(target, { clientX: x, clientY: y, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerUp(target, { clientX: x, clientY: y, button: 0, pointerId: 1, pointerType: 'mouse' });
  };

  it('Escape cancels the path without removing the selection; a Pen tap inserts no layer', async () => {
    const t = penCanvas();
    await mounted(CARD);
    await t.user.click(pen());
    expect(pen()).toHaveAttribute('aria-pressed', 'true');
    tap(60, 60);
    await t.user.keyboard('{Escape}');
    expect(pen()).toHaveAttribute('aria-pressed', 'false');
    expect(t.onSelect).not.toHaveBeenCalled();
    expect(t.onSelectIds).not.toHaveBeenCalled();
    expect(t.onInsert).not.toHaveBeenCalled();
    expect(t.onCommitCreate).not.toHaveBeenCalled();
    expect(t.outside).not.toHaveBeenCalled();
  });

  it('Delete while drawing removes the last point, not the selected node', async () => {
    const t = penCanvas();
    await mounted(CARD);
    await t.user.click(pen());
    tap(60, 60);
    tap(160, 60);
    await t.user.keyboard('{Delete}');
    // Still drawing (one point left); the Delete shortcut outside the canvas gets no event.
    expect(pen()).toHaveAttribute('aria-pressed', 'true');
    expect(t.outside).not.toHaveBeenCalled();
    expect(t.onCommit).not.toHaveBeenCalled();
    // Enter with one point left: no path.
    await t.user.keyboard('{Enter}');
    expect(t.onCommitCreate).not.toHaveBeenCalled();
    expect(pen()).toHaveAttribute('aria-pressed', 'false');
  });

  it('Enter with < 2 points sends no request; with 2 points one add path commit on the board', async () => {
    const t = penCanvas();
    await mounted(CARD);
    const before = dom().daemon.requests.length;
    await t.user.click(pen());
    tap(60, 60);
    await t.user.keyboard('{Enter}');
    expect(t.onCommitCreate).not.toHaveBeenCalled();
    expect(dom().daemon.requests.length).toBe(before);

    await t.user.click(pen());
    tap(60, 60);
    tap(160, 120);
    await t.user.keyboard('{Enter}');
    expect(t.onCommitCreate).toHaveBeenCalledTimes(1);
    expect(t.onCommitCreate).toHaveBeenCalledWith([expect.objectContaining({ op: 'add', parentId: BOARD, ref: 'pen', node: expect.objectContaining({ type: 'path' }) })], 'Draw path');
    expect(t.outside).not.toHaveBeenCalled();
  });
});

describe('Canvas — placeholder skeleton (spec-skeleton-live-build)', () => {
  const SKEL: Extra = { id: 'Skel0001', name: '[Skeleton] Section / Menu', x: 0, y: 120, width: 400, height: 160 };
  const style = () => host().shadowRoot?.querySelector('style[data-lakar-skeleton]')?.textContent ?? '';
  const working = (on: boolean): AgentPresence => ({ session: 's1', label: 'Claude Code', color: 'lakar', working: on, boardId: BOARD, changed: [], createdBoards: [], changedBoards: [] });

  it('placeholder: skeleton + section name label in the shadow root; agent color and line scale only while the board is Generating', async () => {
    const { rerender } = renderUi(<Canvas {...baseProps({ doc: makeDoc(2, [SKEL]), presence: [{ ...working(true), color: 'violet' }] })} />);
    await mounted(SKEL.id);
    await waitFor(() => expect(style()).toContain('[data-lakar-id="Skel0001"]::before'));
    expect(style()).toContain('content:"Menu"');
    expect(host()).toHaveAttribute('data-generating');
    expect(host().style.getPropertyValue('--lakar-skel')).toBe('var(--agent-violet)');
    expect(host().style.getPropertyValue('--lakar-skel-k')).toBe('1');
    rerender(<Canvas {...baseProps({ doc: makeDoc(2, [SKEL]), presence: [working(false)] })} />);
    expect(host()).not.toHaveAttribute('data-generating');
    expect(host().style.getPropertyValue('--lakar-skel')).toBe('');
    // Board without placeholders: no skeleton styles.
    rerender(<Canvas {...baseProps({ doc: makeDoc(3), presence: [] })} />);
    await waitFor(() => expect(host().shadowRoot?.querySelector('style[data-lakar-skeleton]')).toBeNull());
  });

  it('filled in place (name without prefix, same id): the skeleton fades once; the new content is revealed', async () => {
    const { rerender } = renderUi(<Canvas {...baseProps({ doc: makeDoc(2, [SKEL]), fades: [] })} />);
    await mounted(SKEL.id);
    const filled: Extra = { ...SKEL, name: 'Section / Menu', children: [{ id: 'Titl0009', name: 'Title', x: 0, y: 0, width: 200, height: 30 }] };
    rerender(<Canvas {...baseProps({ doc: makeDoc(3, [filled]), fades: [{ key: 'fill', rev: 3, endMs: Date.now(), ids: ['Titl0009'] }] })} />);
    await mounted('Titl0009');
    await waitFor(() => expect(style()).toMatch(/\[data-lakar-id="Skel0001"\]::before\{[^}]*animation:lakar-skel-out 600ms cubic-bezier\(\.16,1,\.3,1\) forwards/));
    expect(style()).not.toContain('content:"Menu"');
    await waitFor(() => expect(animatedIds()).toEqual(['Titl0009']));
  });

  it('opening a document whose placeholders are already filled: no fade (no previous mount)', async () => {
    renderUi(<Canvas {...baseProps({ doc: makeDoc(3, [{ ...SKEL, name: 'Section / Menu' }]) })} />);
    await mounted(SKEL.id);
    expect(host().shadowRoot?.querySelector('style[data-lakar-skeleton]')).toBeNull();
  });
});

describe('Canvas — paced Follow for many small executes (spec-skeleton-live-build)', () => {
  function viewport(w: number, h: number) {
    const cw = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    const ch = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => w });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => h });
    onTestFinished(() => {
      if (cw) Object.defineProperty(HTMLElement.prototype, 'clientWidth', cw);
      if (ch) Object.defineProperty(HTMLElement.prototype, 'clientHeight', ch);
    });
  }
  const tall = [{ ...BOARDS[0]!, height: 2000 }];
  const boardTop = () => document.querySelector<HTMLElement>(`[data-board="${BOARD}"]`)!.style.top;

  it('a tall block mostly visible already: the camera stays', async () => {
    viewport(800, 600);
    reducedMotion(true);
    const onFocused = vi.fn();
    const { rerender } = renderUi(<Canvas {...baseProps({ boards: tall, onFocused })} />);
    // y 300–900: 300 px visible (≥ 40% of the viewport), cut off at the bottom.
    rerender(<Canvas {...baseProps({ boards: tall, onFocused, focus: { boardId: BOARD, nonce: 9, agent: true, rect: [0, 300, 400, 600] } })} />);
    await waitFor(() => expect(onFocused).toHaveBeenCalledWith(9));
    expect(boardTop()).toBe('0px');
  });

  it('an execute without new nodes on a partly visible board: does not jump to the whole board', async () => {
    viewport(800, 600);
    reducedMotion(true);
    const onFocused = vi.fn();
    const { rerender } = renderUi(<Canvas {...baseProps({ boards: tall, onFocused })} />);
    rerender(<Canvas {...baseProps({ boards: tall, onFocused, focus: { boardId: BOARD, nonce: 10, agent: true } })} />);
    await waitFor(() => expect(onFocused).toHaveBeenCalledWith(10));
    expect(boardTop()).toBe('0px');
  });

  it('the user moves the camera while Follow agent waits: that target is dropped, the camera stays the user\'s', async () => {
    viewport(800, 600);
    const onFocused = vi.fn();
    const { rerender } = renderUi(<Canvas {...baseProps({ boards: tall, onFocused })} />);
    // First pan (off screen) → starts the FOLLOW_SETTLE_MS wait.
    rerender(<Canvas {...baseProps({ boards: tall, onFocused, focus: { boardId: BOARD, nonce: 21, agent: true, rect: [0, 1200, 400, 300] } })} />);
    await waitFor(() => expect(onFocused).toHaveBeenCalledWith(21));
    // The second target arrives < 1.2 s later → waits; the user scrolls the canvas.
    rerender(<Canvas {...baseProps({ boards: tall, onFocused, focus: { boardId: BOARD, nonce: 22, agent: true, rect: [0, 1900, 400, 80] } })} />);
    fireEvent.wheel(document.querySelector('section.canvas')!, { deltaY: 40 });
    const top = boardTop();
    await waitFor(() => expect(onFocused).toHaveBeenCalledWith(22), { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 650));
    expect(boardTop()).toBe(top);
  });

  it('a focus chosen by the user (not the agent) still centers a board not fully visible', async () => {
    viewport(800, 600);
    reducedMotion(true);
    const onFocused = vi.fn();
    const { rerender } = renderUi(<Canvas {...baseProps({ boards: tall, onFocused })} />);
    rerender(<Canvas {...baseProps({ boards: tall, onFocused, focus: { boardId: BOARD, nonce: 11 } })} />);
    await waitFor(() => expect(onFocused).toHaveBeenCalledWith(11));
    expect(boardTop()).not.toBe('0px');
  });
});

describe('Canvas — the Frame tool is reported to Viewer (preset panel in the right sidebar, Figma parity)', () => {
  it('no preset popover on the canvas; onToolChange reports the tool; toolRef changes the tool from outside', async () => {
    const onToolChange = vi.fn();
    const toolRef: { current: ((t: CanvasTool) => void) | undefined } = { current: undefined };
    const t = renderUi(<Canvas {...baseProps({ editable: true, onInsert: vi.fn(), onToolChange, toolRef })} />);
    const frameTool = () => screen.getByRole('button', { name: 'Frame (F)' });
    await t.user.click(frameTool());
    expect(onToolChange).toHaveBeenLastCalledWith('frame');
    expect(document.querySelector('.frame-presets')).toBeNull();
    act(() => toolRef.current?.('select'));
    expect(frameTool()).toHaveAttribute('aria-pressed', 'false');
    expect(onToolChange).toHaveBeenLastCalledWith('select');
  });
});

describe('wheelZoomFactor (ctrl/⌘ + wheel, pinch)', () => {
  it('trackpad pinch (small deltas) still follows the fingers: deltaY 4 → ±4%', () => {
    expect(wheelZoomFactor(4)).toBeCloseTo(Math.exp(-0.04));
    expect(wheelZoomFactor(-4)).toBeCloseTo(Math.exp(0.04));
  });

  it('gradual: faster scroll → faster zoom, but flattening (without a kink)', () => {
    const steps = [1, 4, 6, 8, 10, 20, 50, 100, 300, 1000].map(wheelZoomStep);
    for (let i = 1; i < steps.length; i++) expect(steps[i]!).toBeGreaterThan(steps[i - 1]!);
    // Gain per pixel decreases above the linear region.
    expect((wheelZoomStep(20) - wheelZoomStep(10)) / 10).toBeGreaterThan((wheelZoomStep(110) - wheelZoomStep(100)) / 10);
    // Continuous at the linear limit.
    expect(wheelZoomStep(6.001)).toBeCloseTo(6, 2);
  });

  it('one mouse wheel notch (deltaY ±100) ≈ ±18%, not ±2.7×; extreme deltas stay limited', () => {
    expect(wheelZoomFactor(-100)).toBeGreaterThan(1.15);
    expect(wheelZoomFactor(-100)).toBeLessThan(1.2);
    expect(wheelZoomFactor(-1e6)).toBeCloseTo(Math.exp(0.24));
  });

  it('zoom in then zoom out with the same delta returns to the initial zoom', () => {
    expect(wheelZoomFactor(-100) * wheelZoomFactor(100)).toBeCloseTo(1);
  });
});

describe('Canvas — dragging an insert tool shapes it (no click first)', () => {
  function insertCanvas() {
    const onInsert = vi.fn();
    const view = renderUi(<Canvas {...baseProps({ editable: true, onInsert })} />);
    return { ...view, onInsert };
  }
  const board = () => document.querySelector(`[data-board="${BOARD}"]`)!;
  /** Press at a, move to b, release at b (client coordinates = page: camera 0,0,1, canvas at 0,0 in jsdom). */
  const dragOn = (a: [number, number], b: [number, number], mods: { shiftKey?: boolean; altKey?: boolean } = {}) => {
    const el = board();
    fireEvent.pointerDown(el, { clientX: a[0], clientY: a[1], button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerMove(el, { clientX: b[0], clientY: b[1], buttons: 1, pointerId: 1, pointerType: 'mouse', ...mods });
    fireEvent.pointerUp(el, { clientX: b[0], clientY: b[1], button: 0, pointerId: 1, pointerType: 'mouse', ...mods });
  };

  it('Rectangle: drag on a board → inserted with the dragged position and size; preview shows during the drag', async () => {
    const t = insertCanvas();
    await t.user.click(screen.getByRole('button', { name: 'Rectangle (R)' }));
    const el = board();
    fireEvent.pointerDown(el, { clientX: 20, clientY: 30, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerMove(el, { clientX: 120, clientY: 90, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    expect(document.querySelector('.selection .size-badge')?.textContent).toBe('100 × 60');
    fireEvent.pointerUp(el, { clientX: 120, clientY: 90, button: 0, pointerId: 1, pointerType: 'mouse' });
    expect(t.onInsert).toHaveBeenCalledWith('rect', { boardId: BOARD, x: 20, y: 30, size: { width: 100, height: 60 } });
    expect(document.querySelector('.selection .size-badge')).toBeNull();
  });

  it('drag up-left still gives a positive size; Shift = 1:1', async () => {
    const t = insertCanvas();
    await t.user.click(screen.getByRole('button', { name: 'Ellipse (O)' }));
    dragOn([150, 150], [100, 130], { shiftKey: true });
    expect(t.onInsert).toHaveBeenCalledWith('ellipse', { boardId: BOARD, x: 100, y: 100, size: { width: 50, height: 50 } });
  });

  it('a click without drag still inserts the default size; Text: click = auto width, drag = fixed width box', async () => {
    const t = insertCanvas();
    await t.user.click(screen.getByRole('button', { name: 'Rectangle (R)' }));
    dragOn([40, 40], [40, 40]);
    expect(t.onInsert).toHaveBeenLastCalledWith('rect', { boardId: BOARD, x: 40, y: 40 });
    await t.user.click(screen.getByRole('button', { name: 'Text (T)' }));
    dragOn([60, 70], [60, 70]);
    expect(t.onInsert).toHaveBeenLastCalledWith('text', { boardId: BOARD, x: 60, y: 70 });
    await t.user.click(screen.getByRole('button', { name: 'Text (T)' }));
    dragOn([60, 70], [160, 120]);
    expect(t.onInsert).toHaveBeenLastCalledWith('text', { boardId: BOARD, x: 60, y: 70, size: { width: 100, height: 50 } });
  });

  it('holding Space while drawing: the shape moves with the pointer, its size stays', async () => {
    const t = insertCanvas();
    await t.user.click(screen.getByRole('button', { name: 'Rectangle (R)' }));
    const el = board();
    fireEvent.pointerDown(el, { clientX: 20, clientY: 20, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerMove(el, { clientX: 120, clientY: 80, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    fireEvent.pointerMove(el, { clientX: 150, clientY: 100, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    expect(document.querySelector('.selection .size-badge')?.textContent).toBe('100 × 60');
    fireEvent.keyUp(window, { key: ' ', code: 'Space' });
    fireEvent.pointerMove(el, { clientX: 170, clientY: 110, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerUp(el, { clientX: 170, clientY: 110, button: 0, pointerId: 1, pointerType: 'mouse' });
    expect(t.onInsert).toHaveBeenLastCalledWith('rect', { boardId: BOARD, x: 50, y: 40, size: { width: 120, height: 70 } });
  });

  it('Shift pressed without moving the pointer: the preview becomes 1:1 right away', async () => {
    const t = insertCanvas();
    await t.user.click(screen.getByRole('button', { name: 'Rectangle (R)' }));
    const el = board();
    fireEvent.pointerDown(el, { clientX: 20, clientY: 20, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerMove(el, { clientX: 120, clientY: 80, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    expect(document.querySelector('.selection .size-badge')?.textContent).toBe('100 × 60');
    fireEvent.keyDown(window, { key: 'Shift', shiftKey: true });
    await waitFor(() => expect(document.querySelector('.selection .size-badge')?.textContent).toBe('100 × 100'));
  });
});

describe('Canvas — drop image files from the OS (Figma parity)', () => {
  it('dragover of a file is accepted; drop → onDropFiles with the page point', () => {
    const onDropFiles = vi.fn();
    renderUi(<Canvas {...baseProps({ editable: true, onDropFiles })} />);
    const canvas = document.querySelector<HTMLElement>('section.canvas')!;
    const file = new File([new Uint8Array([1])], 'a.png', { type: 'image/png' });
    const dataTransfer = { types: ['Files'], files: [file], getData: () => '', dropEffect: 'none' };
    const over = fireEvent.dragOver(canvas, { dataTransfer, clientX: 50, clientY: 60 });
    expect(over).toBe(false);
    // jsdom DragEvent carries no clientX/clientY: set them directly on the event.
    const drop = createEvent.drop(canvas, { dataTransfer });
    Object.defineProperties(drop, { clientX: { value: 50 }, clientY: { value: 60 } });
    fireEvent(canvas, drop);
    expect(onDropFiles).toHaveBeenCalledWith([file], { x: 50, y: 60 });
  });
});
