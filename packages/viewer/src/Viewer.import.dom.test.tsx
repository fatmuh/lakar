// Tombol Import di sebelah Export: menu berisi impor URL dan capture; tidak ada di web client tanpa lakard.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { installViewerHost } from './host';
import { dom, renderUi } from './test/dom';
import { BOARD, makeDoc, SLUG } from './test/fixtures';
import { Viewer } from './Viewer';

afterEach(() => installViewerHost(undefined));

async function openViewer() {
  const d = dom().daemon;
  d.on('GET', `/viewer/docs/${SLUG}`, () => ({ doc: makeDoc(1) }));
  d.on('GET', `/viewer/docs/${SLUG}/history`, () => ({ entries: [] }));
  const view = renderUi(<Viewer slug={SLUG} />);
  await waitFor(() => expect(document.querySelector(`[data-layer="${BOARD}"]`)).not.toBeNull());
  return view;
}

describe('tombol Import', () => {
  it.each([
    ['Import page from URL…', 'Import from URL'],
    ['Capture from your browser…', 'Capture from your browser'],
  ])('%s membuka dialognya', async (item, dialog) => {
    const { user } = await openViewer();
    const button = screen.getByRole('button', { name: 'Import' });
    expect(button.parentElement!.nextElementSibling).toHaveTextContent('Export');
    await user.click(button);
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Import page from URL…', 'Capture from your browser…']);
    await user.click(within(menu).getByRole('menuitem', { name: item }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('dialog', { name: dialog })).toBeVisible();
  });

  it('web client tanpa lakard: tidak ada tombol maupun item impor', async () => {
    installViewerHost({ kind: 'web', fetch: (i, init) => globalThis.fetch(i, init) });
    const { user } = await openViewer();
    expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Add layer' }));
    expect(within(screen.getByRole('menu')).queryByText(/Import page|Capture from/)).toBeNull();
  });
});
