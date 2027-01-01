// Snapping, smart guides, Alt+hover distance measure, and zoom menu on the live canvas (design section 11, screens
// fvbjN/GSpGv/pSUKZ): a moved board snaps to a sibling edge with a `danger` guide, Alt+hover draws
// the distance to the selection, and the zoom indicator opens a menu of five commands + shortcuts Ctrl+=/−, Shift+0, Shift+2.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { LakarDocument } from '@lakar/schema';
import { Canvas } from './Canvas';
import { renderUi } from './test/dom';
import { makeDoc, SLUG } from './test/fixtures';

type Props = ComponentProps<typeof Canvas>;

const B1 = 'Board001';
const B2 = 'Board002';

/** Two boards side by side: A 400×300 at x=0, B 400×300 at x=440 (gap 40). */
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
  const doc = over.doc ?? makeDoc(1);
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
const zoomLevel = () => document.querySelector<HTMLElement>('.zoom-level')!;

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

const label = (id: string) => document.querySelector<HTMLElement>(`[data-board-label="${id}"]`)!;

describe('Canvas — snapping & smart guide (desain fvbjN)', () => {
  it('moving board B near board A\'s right edge: snaps, the guide shows, the commit holds a round snapped position', async () => {
    const onCommit = vi.fn(async () => 2);
    renderUi(<Canvas {...baseProps({ doc: docTwo(), editable: true, selection: [B2], onCommit })} />);
    // Drag label B from x=500 to 456 (Δ −44): B's left edge at 396, ≤ 6px from A's right edge (400) → snaps to 400.
    fireEvent.pointerDown(label(B2), { clientX: 500, clientY: 20, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerMove(section(), { clientX: 458, clientY: 20, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerMove(section(), { clientX: 456, clientY: 20, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    await waitFor(() => expect(document.querySelector('.snap-guide')).not.toBeNull());
    // The badge shows the round position to be committed.
    expect(document.querySelector('.size-badge')?.textContent).toBe('400, 0');
    fireEvent.pointerUp(section(), { clientX: 456, clientY: 20, button: 0, pointerId: 1, pointerType: 'mouse' });
    await waitFor(() =>
      expect(onCommit).toHaveBeenCalledWith(
        [
          {
            op: 'update',
            id: B2,
            patch: { x: 400, y: 0 },
          },
        ],
        'Move Beta',
      ),
    );
    // The guide goes away after the gesture ends.
    await waitFor(() => expect(document.querySelector('.snap-guide')).toBeNull());
  });
});

describe('Canvas — Alt+hover distance measure (design GSpGv)', () => {
  it('selection A, Alt held while hovering B: distance 40 drawn + hint "Measuring to Beta · Alt"', async () => {
    renderUi(<Canvas {...baseProps({ doc: docTwo(), selection: [B1] })} />);
    fireEvent.pointerMove(section(), { clientX: 500, clientY: 150, buttons: 0, pointerId: 1, pointerType: 'mouse' });
    await waitFor(() => expect(document.querySelector('.edit-hover')).not.toBeNull());
    fireEvent.keyDown(document.body, { key: 'Alt' });
    await waitFor(() => expect(document.querySelector('.measure-hint')).not.toBeNull());
    expect(document.querySelector('.measure-hint')?.textContent).toBe('Measuring to Beta · Alt');
    const labels = [...document.querySelectorAll('.snap-label')].map((el) => el.textContent);
    expect(labels).toContain('40');
    // An overlapping axis (both boards same height/aligned) is not a distance — no false "300" label.
    expect(labels).not.toContain('300');
    expect(labels).toHaveLength(1);
    expect(document.querySelectorAll('.snap-guide').length).toBeGreaterThan(0);
    // Alt released → the measure overlay goes away.
    fireEvent.keyUp(document.body, { key: 'Alt' });
    await waitFor(() => expect(document.querySelector('.measure-hint')).toBeNull());
  });
});

describe('Canvas — menu zoom (desain pSUKZ)', () => {
  it('the zoom indicator opens a menu of five commands with shortcut labels', async () => {
    const { user } = renderUi(<Canvas {...baseProps({ camera: { x: 0, y: 0, z: 2 } })} />);
    expect(zoomLevel().textContent).toContain('200%');
    await user.click(screen.getByRole('button', { name: 'Zoom 200%' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    for (const label of ['Zoom in', 'Zoom out', 'Zoom to 100%', 'Zoom to fit', 'Zoom to selection']) {
      expect(screen.getByRole('menuitem', { name: new RegExp(label) })).toBeInTheDocument();
    }
    expect(document.querySelectorAll('.menu-shortcut')).toHaveLength(5);
  });

  it('the "Zoom to 100%" item and Shift+0 set cam.z = 1 with the viewport center fixed', async () => {
    const { user } = renderUi(<Canvas {...baseProps({ camera: { x: 0, y: 0, z: 2 } })} />);
    await user.click(screen.getByRole('button', { name: 'Zoom 200%' }));
    await user.click(screen.getByRole('menuitem', { name: /Zoom to 100%/ }));
    await waitFor(() => expect(zoomLevel().textContent).toContain('100%'));
    // The menu is closed after an item is chosen.
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    // Shift+0 from another zoom.
    fireEvent.keyDown(document.body, { key: '=', code: 'Equal', ctrlKey: true });
    await waitFor(() => expect(zoomLevel().textContent).toContain('125%'));
    fireEvent.keyDown(document.body, { key: '0', code: 'Digit0', shiftKey: true });
    await waitFor(() => expect(zoomLevel().textContent).toContain('100%'));
  });

  it('"Zoom to selection" is disabled without a selection; with one it frames its bounds (Shift+2)', async () => {
    viewport(800, 600);
    const { user, rerender } = renderUi(<Canvas {...baseProps()} />);
    await user.click(screen.getByRole('button', { name: 'Zoom 100%' }));
    expect(screen.getByRole('menuitem', { name: /Zoom to selection/ })).toBeDisabled();
    // Close the menu through the backdrop (.menu-layer); canvas shortcuts are blocked while the menu is open.
    fireEvent.mouseDown(document.querySelector('.menu-layer')!);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    rerender(<Canvas {...baseProps({ selection: [B1] })} />);
    fireEvent.keyDown(document.body, { key: '2', code: 'Digit2', shiftKey: true });
    // 400×300 board in an 800×600 viewport: z = min(688/400, 464/300) ≈ 1.5467 → 155%.
    await waitFor(() => expect(zoomLevel().textContent).toContain('155%'));
  });
});
