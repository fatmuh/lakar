// Theme section in the Design tab (spec-viewer-merged-design-tab): the "⋯" menu holds Import (CSS variables, DTCG tokens),
// token export (Copy tokens as CSS, Export/Copy DTCG JSON), and mode actions; the section must first be opened from the header.
import { describe, expect, it, vi } from 'vitest';
import type { DocOp, LakarDocument } from '@lakar/schema';
import { dtcgTokensJson, tokensCss } from '@lakar/codegen';
import { act } from '@testing-library/react';
import { renderUi } from './test/dom';
import { ThemeSection } from './ThemeSection';

const DOC = {
  schemaVersion: 8,
  id: 'Doc00001',
  rev: 1,
  pages: [{ id: 'Page0001', name: 'Page', children: [] }],
  tokenModes: ['light', 'dark'],
  tokens: {
    'colors.bg': { type: 'color', value: '#FFFFFF', modes: { dark: '#0F0F0F' } },
    'radius.md': { type: 'radius', value: 12 },
  },
} as unknown as LakarDocument;

function renderSection() {
  const onCommit = vi.fn(async (_ops: DocOp[], _label: string) => true);
  const onImportCss = vi.fn();
  const onImportDtcg = vi.fn();
  const ui = renderUi(<ThemeSection doc={DOC} rev={1} editable onCommit={onCommit} onImportCss={onImportCss} onImportDtcg={onImportDtcg} />);
  return { onCommit, onImportCss, onImportDtcg, ...ui };
}

describe('ThemeSection: header + action menu', () => {
  it('collapsed shows a token count summary ("N tokens"); clicking opens the content', async () => {
    const t = renderSection();
    const head = t.getByRole('button', { name: /^Theme\d+ tokens/ });
    expect(head.textContent).toContain('2 tokens');
    await t.user.click(head);
    // Mode switch + token type groups show.
    t.getByRole('radiogroup', { name: 'Token mode' });
    t.getByRole('button', { name: /^Color/ });
  });

  it('⋯ menu: Import CSS variables… and Import variables (.json)… call their callbacks', async () => {
    const t = renderSection();
    await t.user.click(t.getByRole('button', { name: 'Theme actions' }));
    await t.user.click(t.getByRole('menuitem', { name: 'Import CSS variables…' }));
    expect(t.onImportCss).toHaveBeenCalledTimes(1);
    expect(t.onImportDtcg).not.toHaveBeenCalled();
    await t.user.click(t.getByRole('button', { name: 'Theme actions' }));
    await t.user.click(t.getByRole('menuitem', { name: 'Import variables (.json)…' }));
    expect(t.onImportDtcg).toHaveBeenCalledTimes(1);
  });

  it('⋯ menu: Copy tokens as CSS opens the popover; Copy DTCG JSON copies the codegen bytes', async () => {
    const t = renderSection();
    await t.user.click(t.getByRole('button', { name: 'Theme actions' }));
    for (const name of ['Copy tokens as CSS', 'Export DTCG JSON', 'Copy DTCG JSON']) {
      expect(t.getByRole('menuitem', { name })).toBeTruthy();
    }
    await t.user.click(t.getByRole('menuitem', { name: 'Copy tokens as CSS' }));
    expect(t.getByRole('dialog', { name: 'Copy tokens' })).toBeTruthy();
    await t.user.click(t.getByRole('button', { name: 'Theme actions' }));
    await t.user.click(t.getByRole('menuitem', { name: 'Copy DTCG JSON' }));
    expect(await navigator.clipboard.readText()).toBe(dtcgTokensJson(DOC));
  });

  it('⋯ menu: Rename mode… opens an input that sends rename ops', async () => {
    const t = renderSection();
    await t.user.click(t.getByRole('button', { name: /^Theme\d+ tokens/ }));
    await t.user.click(t.getByRole('button', { name: 'Theme actions' }));
    await t.user.click(t.getByRole('menuitem', { name: 'Rename Light…' }));
    const input = t.getByRole('textbox', { name: 'Rename mode Light' });
    await t.user.clear(input);
    await t.user.type(input, 'day{Enter}');
    expect(t.onCommit).toHaveBeenCalledTimes(1);
  });
});

// spec-design-batch item 1 (design ui-polish-batch.pen o5ewg card 1): two header buttons + instant Copy → toast.
describe('ThemeSection: Import CSS variables + Copy tokens as CSS header buttons', () => {
  it('Import CSS variables opens the dialog; the tooltip is connected through aria-describedby', async () => {
    const t = renderSection();
    const btn = t.getByRole('button', { name: /^Import CSS variables/ });
    expect(btn.getAttribute('aria-describedby')).toBe('theme-import-tip');
    expect(t.getByRole('tooltip', { hidden: true }).textContent).toBe('Create tokens from a .css file — nothing changes until you import');
    await t.user.click(btn);
    expect(t.onImportCss).toHaveBeenCalledTimes(1);
  });

  it('Copy tokens as CSS: copies tokensCss to the clipboard + "Copied N tokens as CSS · M modes" toast for 4 s', async () => {
    const onToast = vi.fn();
    const t = renderUi(<ThemeSection doc={DOC} rev={1} editable onCommit={vi.fn(async () => true)} onImportCss={vi.fn()} onToast={onToast} />);
    await t.user.click(t.getByRole('button', { name: 'Copy tokens as CSS' }));
    await vi.waitFor(() => expect(onToast).toHaveBeenCalledTimes(1));
    expect(onToast.mock.calls[0]![0]).toEqual({ message: 'Copied 2 tokens as CSS · 2 modes', kind: 'info', duration: 4000 });
    expect(await navigator.clipboard.readText()).toBe(tokensCss(DOC));
    // No dialog (Copy = instant).
    expect(t.queryByRole('dialog', { name: 'Copy tokens' })).toBeNull();
  });

  it('clipboard denied → sticky "Couldn\'t copy" toast with Show CSS opening the Copy tokens popover', async () => {
    const onToast = vi.fn();
    const t = renderUi(<ThemeSection doc={DOC} rev={1} editable onCommit={vi.fn(async () => true)} onToast={onToast} />);
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('blocked'));
    const exec = vi.fn(() => false);
    (document as unknown as { execCommand: unknown }).execCommand = exec;
    await t.user.click(t.getByRole('button', { name: 'Copy tokens as CSS' }));
    await vi.waitFor(() => expect(onToast).toHaveBeenCalledTimes(1));
    const toast = onToast.mock.calls[0]![0] as { message: string; kind: string; duration: number; action: { label: string; run: () => void } };
    expect(toast).toMatchObject({ message: "Couldn't copy — clipboard access was blocked", kind: 'error', duration: 0 });
    expect(toast.action.label).toBe('Show CSS');
    act(() => toast.action.run());
    expect(t.getByRole('dialog', { name: 'Copy tokens' })).toBeTruthy();
    write.mockRestore();
  });

  it('without tokens: Copy disabled with title "No tokens to copy yet"; read-only hides Import', () => {
    const empty = { ...DOC, tokens: {} } as unknown as LakarDocument;
    const t = renderUi(<ThemeSection doc={empty} rev={1} editable={false} onCommit={vi.fn(async () => true)} onImportCss={vi.fn()} />);
    const copy = t.getByRole('button', { name: 'Copy tokens as CSS' }) as HTMLButtonElement;
    expect(copy.disabled).toBe(true);
    expect(copy.title).toBe('No tokens to copy yet');
    expect(t.queryByRole('button', { name: /^Import CSS variables/ })).toBeNull();
  });
});
