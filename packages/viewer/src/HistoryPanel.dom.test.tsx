// Version history (Figma parity): only the current version, named versions, and autosave checkpoints (idle gap ≥ 30 minutes)
// show; Save version / Name opens the title + description dialog → POST /versions; Delete → DELETE /versions/:rev.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HistoryPanel } from './HistoryPanel';
import { dom, renderUi } from './test/dom';
import type { HistoryEntry } from './api';

const SLUG = 'doc';
const ENTRIES: HistoryEntry[] = [
  { rev: 3, description: 'Add cards', opsSummary: 'add×3', opCount: 3, at: '2026-01-02T10:00:00Z', session: 'sess-111', snapshot: true },
  { rev: 2, description: 'Rename board', opsSummary: 'rename×1', opCount: 1, at: '2026-01-02T09:00:00Z', session: 'sess-111', snapshot: true },
];

function panel(entries: HistoryEntry[] = ENTRIES, props: { saveRequest?: number } = {}) {
  dom().daemon.on('GET', `/viewer/docs/${SLUG}/history`, () => ({ entries }));
  dom().daemon.on('POST', `/viewer/docs/${SLUG}/versions`, () => ({ rev: entries[0]!.rev, name: 'v', at: '2026-01-02T12:00:00Z' }));
  return renderUi(<HistoryPanel slug={SLUG} rev={entries[0]!.rev} onPreview={vi.fn()} onRestore={vi.fn()} {...props} />);
}

describe('HistoryPanel — version history', () => {
  it('Save version → title + description dialog → POST /versions without rev (current rev); the list reloads', async () => {
    const t = panel();
    await t.findByText('Add cards');
    await t.user.click(screen.getByRole('button', { name: /Save version/ }));
    const dlg = await screen.findByRole('dialog', { name: 'Save version' });
    await t.user.type(within(dlg).getByLabelText('Title'), 'Ready for review');
    await t.user.type(within(dlg).getByLabelText('Description'), 'Hero and pricing done');
    await t.user.click(within(dlg).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(dom().daemon.find('POST', `/viewer/docs/${SLUG}/versions`)).toHaveLength(1));
    expect(dom().daemon.find('POST', `/viewer/docs/${SLUG}/versions`)[0]!.body).toEqual({ name: 'Ready for review', description: 'Hero and pricing done' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('saveRequest (⌥⌘S) opens the Save version dialog; empty title → Save disabled', async () => {
    const t = panel(ENTRIES, { saveRequest: 1 });
    await t.findByText('Add cards');
    const dlg = await screen.findByRole('dialog', { name: 'Save version' });
    expect(within(dlg).getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
  });

  it('close revisions (< 30 minutes) merge into one version; a gap ≥ 30 minutes = autosave checkpoint', async () => {
    const entries: HistoryEntry[] = [
      { ...ENTRIES[0]!, rev: 5, description: 'Latest tweak', at: '2026-01-02T12:10:00Z' },
      { ...ENTRIES[0]!, rev: 4, description: 'Tweak 2', at: '2026-01-02T12:05:00Z' },
      { ...ENTRIES[0]!, rev: 3, description: 'Before lunch', at: '2026-01-02T11:00:00Z' },
      { ...ENTRIES[0]!, rev: 2, description: 'Tweak 1', at: '2026-01-02T10:50:00Z' },
      { ...ENTRIES[0]!, rev: 1, description: 'Create file', at: '2026-01-02T10:45:00Z' },
    ];
    const t = panel(entries);
    await t.findByText('Latest tweak');
    expect(screen.getByText('Current version')).toBeTruthy();
    // rev 3 (65 minute gap after it) = Autosave containing rev 3, 2, 1.
    expect(screen.getAllByText('Autosave')).toHaveLength(1);
    expect(screen.getByText('Before lunch')).toBeTruthy();
    expect(screen.queryByText('Tweak 1')).toBeNull();
    expect(screen.queryByText('Tweak 2')).toBeNull();
    expect(screen.getAllByText(/3 changes$/)).toHaveLength(1);
    expect(screen.getAllByText(/2 changes$/)).toHaveLength(1);
  });

  it('named version: title + description show; Edit info fills the dialog; Delete → DELETE /versions/:rev', async () => {
    const t = panel([{ ...ENTRIES[0]!, label: 'v1 final', versionDescription: 'Signed off by design' }, ENTRIES[1]!]);
    await t.findByText('v1 final');
    expect(screen.getByText('Signed off by design')).toBeTruthy();
    await t.user.click(screen.getByRole('button', { name: /Edit info/ }));
    const dlg = await screen.findByRole('dialog', { name: 'Edit version info' });
    expect((within(dlg).getByLabelText('Title') as HTMLInputElement).value).toBe('v1 final');
    expect((within(dlg).getByLabelText('Description') as HTMLTextAreaElement).value).toBe('Signed off by design');
    await t.user.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    await t.user.click(screen.getByRole('button', { name: 'Delete version v1 final' }));
    await waitFor(() => expect(dom().daemon.find('DELETE', `/viewer/docs/${SLUG}/versions/3`)).toHaveLength(1));
  });

  it('old version → Name opens the dialog for that rev → POST /versions with rev', async () => {
    const t = panel();
    await t.findByText('Rename board');
    const row = screen.getByText('Rename board').closest('.history-entry') as HTMLElement;
    // Old version actions show on hover; fireEvent (without user-event pointer movement, which triggers mouseleave in jsdom).
    fireEvent.mouseEnter(row);
    fireEvent.click(await within(row).findByRole('button', { name: /^Name$/ }));
    const dlg = await screen.findByRole('dialog', { name: 'Name this version' });
    await t.user.type(within(dlg).getByLabelText('Title'), 'Old milestone{Enter}');
    await waitFor(() => expect(dom().daemon.find('POST', `/viewer/docs/${SLUG}/versions`)).toHaveLength(1));
    expect(dom().daemon.find('POST', `/viewer/docs/${SLUG}/versions`)[0]!.body).toEqual({ name: 'Old milestone', rev: 2 });
  });
});
