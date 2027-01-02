// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LakarDocument } from '@lakar/schema';
import { VariablesModal } from './VariablesModal';

afterEach(cleanup);

const doc = (tokens: Record<string, unknown>, tokenModes?: string[]) =>
  ({
    schemaVersion: 27,
    id: 'Doc00001',
    rev: 1,
    pages: [{ id: 'Page0001', name: 'Page', children: [] }],
    tokens,
    ...(tokenModes ? { tokenModes } : {}),
  }) as unknown as LakarDocument;

const TOKENS = {
  'dimension.spacing.4': { type: 'spacing', value: 4 },
  'dimension.spacing.8': { type: 'spacing', value: 8 },
  'dimension.radius.12': { type: 'radius', value: 12 },
  'color.brand.primary': { type: 'color', value: '#3B82F6' },
};

describe('VariablesModal (Figma-style Collections + Groups)', () => {
  it('collections, groups, a table per group; picking a group filters; editing a value = one setTokens commit', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn(async () => true);
    render(<VariablesModal doc={doc(TOKENS)} rev={1} editable onCommit={onCommit} onClose={() => {}} />);
    const cols = screen.getByRole('list', { name: 'Collections' });
    expect(
      within(cols)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Color1', 'Dimension3']);
    await user.click(within(cols).getByRole('button', { name: /Dimension/ }));
    const groups = screen.getByRole('list', { name: 'Groups' });
    expect(
      within(groups)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['All3', 'Radius1', 'Spacing2']);
    expect(screen.getByText('Spacing', { selector: 'th' })).toBeTruthy();
    await user.click(within(groups).getByRole('button', { name: /Radius/ }));
    expect(screen.queryByText('Spacing', { selector: 'th' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Edit dimension.radius.12' }));
    const input = screen.getByRole('textbox', {
      name: 'dimension.radius.12 value',
    });
    await user.clear(input);
    await user.type(input, '16{Enter}');
    expect(onCommit).toHaveBeenCalledWith(
      [
        {
          op: 'setTokens',
          tokens: { 'dimension.radius.12': { type: 'radius', value: 16 } },
        },
      ],
      'Change token dimension.radius.12',
    );
  });

  it('Create variable in the active group; rename group = bulk renameToken; Escape closes', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn(async () => true);
    const onClose = vi.fn();
    const { rerender } = render(<VariablesModal doc={doc(TOKENS)} rev={1} editable onCommit={onCommit} onClose={onClose} />);
    await user.click(within(screen.getByRole('list', { name: 'Collections' })).getByRole('button', { name: /Dimension/ }));
    await user.click(
      within(screen.getByRole('list', { name: 'Groups' })).getByRole('button', {
        name: /Spacing/,
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Create variable' }));
    await user.click(screen.getByRole('menuitem', { name: 'Spacing' }));
    expect(onCommit).toHaveBeenLastCalledWith(
      [
        {
          op: 'setTokens',
          tokens: { 'dimension.spacing.new': { type: 'spacing', value: 8 } },
        },
      ],
      'Add token dimension.spacing.new',
    );
    // Name edit opens by itself: cancel.
    await user.keyboard('{Escape}');
    rerender(<VariablesModal doc={doc(TOKENS)} rev={2} editable onCommit={onCommit} onClose={onClose} />);
    await user.dblClick(
      within(screen.getByRole('list', { name: 'Groups' })).getByRole('button', {
        name: /Spacing/,
      }),
    );
    const name = screen.getByRole('textbox', { name: 'Group name' });
    await user.clear(name);
    await user.type(name, 'Space{Enter}');
    expect(onCommit).toHaveBeenLastCalledWith(
      [
        {
          op: 'renameToken',
          from: 'dimension.spacing.4',
          to: 'dimension.space.4',
        },
        {
          op: 'renameToken',
          from: 'dimension.spacing.8',
          to: 'dimension.space.8',
        },
      ],
      'Rename group dimension.spacing to dimension.space',
    );
    screen.getByRole('dialog', { name: 'Variables' }).focus();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });
});
