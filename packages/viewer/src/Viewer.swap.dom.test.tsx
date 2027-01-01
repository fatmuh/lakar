// Swap component and Select all instances (spec-swap-instance) through the Layers menu and Design panel.
import type { LakarDocument } from '@lakar/schema';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { dom, renderUi } from './test/dom';
import { makeDoc, SLUG } from './test/fixtures';
import { Viewer } from './Viewer';

const OPS = `/viewer/docs/${SLUG}/ops`;
const row = (id: string) => document.querySelector<HTMLElement>(`[data-layer="${id}"]`)!;

/** Board with masters Alpha and Beta, two Alpha instances, and one Alpha instance on the second page. */
function swapDoc(): LakarDocument {
  const doc = makeDoc(1) as unknown as { pages: { id: string; name: string; children: Record<string, unknown>[] }[] };
  const board = doc.pages[0]!.children[0]!;
  const master = (id: string, name: string, x: number) => ({ id, type: 'frame', name, position: 'absolute', x, y: 10, width: 60, height: 20, children: [], component: { props: [], slots: [] } });
  const inst = (id: string, y: number) => ({ id, type: 'instance', name: 'Alpha', componentId: 'Alpha001', position: 'absolute', x: 10, y });
  board.children = [master('Alpha001', 'Alpha', 10), master('Beta0001', 'Beta', 90), inst('InstOne1', 60), inst('InstTwo2', 100)];
  doc.pages.push({ id: 'Page0002', name: 'Second', children: [{ ...board, id: 'Board002', children: [inst('InstFar3', 10)] }] });
  return doc as unknown as LakarDocument;
}

async function open() {
  const d = dom().daemon;
  d.on('GET', `/viewer/docs/${SLUG}`, () => ({ doc: swapDoc() }));
  d.on('POST', '/sessions', () => ({ sessionId: 'sess-1' }));
  d.on('POST', '/docs/open', () => ({ rev: 1 }));
  d.on('POST', OPS, () => ({ rev: 2, inverse: [], created: [], refs: {} }));
  renderUi(<Viewer slug={SLUG} />);
  await waitFor(() => expect(row('InstOne1')).not.toBeNull());
  return d;
}

describe('Viewer — swap component', () => {
  it('right-click an instance → Select all instances → Swap in the panel → one request for all of them', async () => {
    const d = await open();
    fireEvent.contextMenu(row('InstOne1'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Select all instances' }));
    await waitFor(() => expect(screen.getByText('2 instances')).toBeInTheDocument());
    expect(screen.getByText('Selected 2 instances · 1 more on other pages')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Swap component, currently Alpha' }));
    const search = await screen.findByRole('combobox', { name: 'Search components' });
    expect(screen.getByRole('option', { name: /Alpha/ })).toHaveAttribute('aria-selected', 'true');
    fireEvent.change(search, { target: { value: 'be' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    await waitFor(() => expect(d.find('POST', OPS)).toHaveLength(1));
    const patch = { componentId: 'Beta0001', name: 'Beta' };
    expect((d.find('POST', OPS)[0]!.body as { ops: unknown[] }).ops).toEqual([
      { op: 'update', id: 'InstOne1', patch },
      { op: 'update', id: 'InstTwo2', patch },
    ]);
    expect(screen.queryByRole('dialog', { name: 'Swap 2 instances' })).toBeNull();
  });

  it('Escape closes the picker without writing; ordinary layers have neither menu', async () => {
    const d = await open();
    fireEvent.contextMenu(row('InstOne1'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Swap component…' }));
    fireEvent.keyDown(await screen.findByRole('combobox', { name: 'Search components' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Swap component' })).toBeNull());
    expect(d.find('POST', OPS)).toHaveLength(0);
    fireEvent.contextMenu(row('Board001'));
    await screen.findByRole('menuitem', { name: 'Group' });
    expect(screen.queryByRole('menuitem', { name: 'Swap component…' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Select all instances' })).toBeNull();
  });

  it('master → the panel offers select all instances, no swap', async () => {
    await open();
    fireEvent.click(row('Alpha001'));
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 3 instances' }));
    await waitFor(() => expect(screen.getByText('2 instances')).toBeInTheDocument());
  });
});
