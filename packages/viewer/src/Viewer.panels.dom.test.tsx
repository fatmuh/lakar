// Figma-parity right panel: Design | Prototype tabs; Activity and History open from the file title arrow menu and only
// show in the strip while active (click Design to go back).
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { dom, renderUi } from './test/dom';
import { BOARD, makeDoc, SLUG } from './test/fixtures';
import { openMenuPanel } from './test/panels';
import { Viewer } from './Viewer';

const tabNames = () =>
  within(document.querySelector('.side-panel .panel-tabs')!)
    .getAllByRole('tab')
    .map((t) => t.textContent);

async function openViewer() {
  const d = dom().daemon;
  d.on('GET', `/viewer/docs/${SLUG}`, () => ({ doc: makeDoc(1) }));
  d.on('GET', `/viewer/docs/${SLUG}/history`, () => ({ entries: [] }));
  const v = renderUi(<Viewer slug={SLUG} />);
  await waitFor(() => expect(document.querySelector(`[data-layer="${BOARD}"]`)).not.toBeNull());
  return v;
}

describe('Viewer — Activity/History in the title menu', () => {
  it('default: right tabs only Design and Prototype, Design active', async () => {
    await openViewer();
    expect(tabNames()).toEqual(['Design', 'Prototype']);
    expect(screen.getByRole('tab', { name: 'Design' })).toHaveAttribute('aria-selected', 'true');
  });

  it('the title menu holds Activity and Version history; choosing one makes it the focused panel (Design/Prototype hidden); × and Esc close it', async () => {
    const v = await openViewer();
    await v.user.click(screen.getByRole('button', { name: 'File menu' }));
    const items = [...screen.getByRole('menu').querySelectorAll('[role^="menuitem"]')].map((i) => i.textContent ?? '');
    expect(items.slice(0, 2)).toEqual(['Activity', 'Version history']);
    expect(items[2]).toMatch(/^Open/);
    await v.user.keyboard('{Escape}');
    await openMenuPanel(v.user, 'History');
    expect(tabNames()).toEqual(['Version history']);
    expect(screen.getByRole('tab', { name: 'Version history' })).toHaveAttribute('aria-selected', 'true');
    // Menu kini mencentang Version history.
    await v.user.click(screen.getByRole('button', { name: 'File menu' }));
    expect(
      within(screen.getByRole('menu')).getByRole('menuitemradio', {
        name: 'Version history',
      }),
    ).toHaveAttribute('aria-checked', 'true');
    // The first Esc closes the menu, the next one closes the focused panel.
    await v.user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await v.user.keyboard('{Escape}');
    await waitFor(() => expect(tabNames()).toEqual(['Design', 'Prototype']));
    // The × button closes too.
    await openMenuPanel(v.user, 'History');
    await v.user.click(screen.getByRole('button', { name: 'Close version history' }));
    expect(tabNames()).toEqual(['Design', 'Prototype']);
  });

  it('Activity from the menu → the Activity panel shows', async () => {
    const v = await openViewer();
    await openMenuPanel(v.user, 'Activity');
    expect(tabNames()).toEqual(['Activity']);
    expect(await screen.findByText('No agent activity yet')).toBeInTheDocument();
  });
});
