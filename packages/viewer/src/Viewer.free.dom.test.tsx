// Viewer + free nodes (v20, Figma parity): nodes outside boards show on the canvas (without board chrome) and in Layers
// as the page's topmost layers; dragging an insert tool on empty canvas writes a free node to the active page.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { LakarDocument } from '@lakar/schema';
import { dom, renderUi } from './test/dom';
import { BOARD, makeDoc, SLUG } from './test/fixtures';
import { Viewer } from './Viewer';

const FREE = 'Free0001';

const docFree = (): LakarDocument => {
  const doc = makeDoc(1);
  (doc.pages[0]!.children as unknown[]).push({ type: 'rect', id: FREE, name: 'Loose', position: 'absolute', x: 700, y: 40, width: 90, height: 50, fills: [{ type: 'solid', color: '#F97316' }] });
  return doc;
};

function routes() {
  const d = dom().daemon;
  d.on('GET', `/viewer/docs/${SLUG}`, () => ({ doc: docFree() }));
  d.on('GET', `/viewer/docs/${SLUG}/history`, () => ({ entries: [] }));
  d.on('POST', '/sessions', () => ({ sessionId: 'sess-1' }));
  d.on('POST', '/docs/open', () => ({ rev: 1 }));
  d.on('POST', '/execute', () => ({ rev: 2, created: [{ id: 'Rect0002', name: 'Rectangle' }], inverse: [], refs: {} }));
  return d;
}

const section = () => document.querySelector('section.canvas')!;
const pointer = { button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' };

describe('Viewer — free nodes on the page', () => {
  it('a free node shows on the canvas (without a board label) and in Layers', async () => {
    routes();
    renderUi(<Viewer slug={SLUG} />);
    await waitFor(() => expect(document.querySelector(`[data-layer="${FREE}"]`)).not.toBeNull());
    expect(document.querySelector(`[data-layer="${BOARD}"]`)).not.toBeNull();
    await waitFor(() => expect(document.querySelector(`[data-free-root="${FREE}"]`)).not.toBeNull());
    expect(document.querySelector(`[data-board-label="${FREE}"]`)).toBeNull();
    await waitFor(() => expect(document.querySelector(`[data-live-board="${FREE}"]`)?.shadowRoot?.querySelector(`[data-lakar-id="${FREE}"]`) ?? null).not.toBeNull());
  });

  it('Rectangle dragged on empty canvas → execute add an absolute free node to the active page', async () => {
    const d = routes();
    const v = renderUi(<Viewer slug={SLUG} />);
    await waitFor(() => expect(document.querySelector(`[data-layer="${BOARD}"]`)).not.toBeNull());
    await v.user.click(screen.getByRole('button', { name: 'Rectangle (R)' }));
    // The initial camera may shift the page; a point far below every item stays empty canvas.
    fireEvent.pointerDown(section(), { clientX: 600, clientY: 2000, ...pointer });
    fireEvent.pointerMove(section(), { clientX: 700, clientY: 2060, ...pointer });
    fireEvent.pointerUp(section(), { clientX: 700, clientY: 2060, ...pointer, buttons: 0 });
    await waitFor(() => expect(d.find('POST', '/execute')).toHaveLength(1));
    const body = d.find('POST', '/execute')[0]!.body as { code: string; description: string };
    expect(body.code).toMatch(/^add\("Page0001", \{/);
    expect(body.code).toContain('"type":"rect"');
    expect(body.code).toContain('"position":"absolute"');
    expect(body.code).toContain('"width":100');
    expect(body.code).toContain('"height":60');
    expect(body.description).toBe('Insert rectangle on canvas');
  });
});
