// @vitest-environment jsdom
// Names and teams of files gone from the list (team files whose access was revoked) stay known while the window lives.
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { api, type DocSummary } from './api';
import { useDocName, useDocTeam } from './docNames';

it('keeps the last known name and team of a file that left the list, and follows the list for the rest', async () => {
  let changed = () => {};
  const doc = (slug: string, extra: Partial<DocSummary>) => ({ slug, rev: 1, updatedAt: '', boardCount: 0, ...extra }) as DocSummary;
  const list = vi.spyOn(api, 'listDocs').mockResolvedValue([doc('room-a', { name: 'Landing', team: { id: 't1', name: 'Acme' } }), doc('b', { name: 'Old name' })]);
  vi.spyOn(api, 'onDocsChanged').mockImplementation((fn: () => void) => {
    changed = fn;
    return () => {};
  });
  const { result } = renderHook(() => [useDocName('room-a'), useDocTeam('room-a')?.name, useDocName('b')]);
  await waitFor(() => expect(result.current).toEqual(['Landing', 'Acme', 'Old name']));
  list.mockResolvedValue([doc('b', {})]);
  act(() => changed());
  await waitFor(() => expect(result.current).toEqual(['Landing', 'Acme', 'b']));
});
