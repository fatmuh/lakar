// Seksi Theme di tab Design (spec-viewer-merged-design-tab): menu "⋯" berisi Import (CSS variables, DTCG tokens),
// export token (Copy tokens as CSS, Export/Copy DTCG JSON), dan aksi mode; seksi harus dibuka lewat header dulu.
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

describe('ThemeSection: header + menu aksi', () => {
  it('collapsed menampilkan ringkasan jumlah token ("N tokens"); klik membuka isi', async () => {
    const t = renderSection();
    const head = t.getByRole('button', { name: /^Theme\d+ tokens/ });
    expect(head.textContent).toContain('2 tokens');
    await t.user.click(head);
    // Mode switch + grup jenis token tampil.
    t.getByRole('radiogroup', { name: 'Token mode' });
    t.getByRole('button', { name: /^Color/ });
  });

  it('menu ⋯: Import CSS variables… dan Import DTCG tokens (.json)… memanggil callback masing-masing', async () => {
    const t = renderSection();
    await t.user.click(t.getByRole('button', { name: 'Theme actions' }));
    await t.user.click(t.getByRole('menuitem', { name: 'Import CSS variables…' }));
    expect(t.onImportCss).toHaveBeenCalledTimes(1);
    expect(t.onImportDtcg).not.toHaveBeenCalled();
    await t.user.click(t.getByRole('button', { name: 'Theme actions' }));
    await t.user.click(t.getByRole('menuitem', { name: 'Import DTCG tokens (.json)…' }));
    expect(t.onImportDtcg).toHaveBeenCalledTimes(1);
  });

  it('menu ⋯: Copy tokens as CSS membuka popover; Copy DTCG JSON menyalin byte codegen', async () => {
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

  it('menu ⋯: Rename mode… membuka input yang mengirim ops rename', async () => {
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

// spec-design-batch item 1 (desain ui-polish-batch.pen o5ewg kartu 1): dua tombol header + Copy instan → toast.
describe('ThemeSection: tombol header Import CSS variables + Copy tokens as CSS', () => {
  it('Import CSS variables membuka dialog; tooltip terhubung lewat aria-describedby', async () => {
    const t = renderSection();
    const btn = t.getByRole('button', { name: /^Import CSS variables/ });
    expect(btn.getAttribute('aria-describedby')).toBe('theme-import-tip');
    expect(t.getByRole('tooltip', { hidden: true }).textContent).toBe('Create tokens from a .css file — nothing changes until you import');
    await t.user.click(btn);
    expect(t.onImportCss).toHaveBeenCalledTimes(1);
  });

  it('Copy tokens as CSS: salin tokensCss ke clipboard + toast "Copied N tokens as CSS · M modes" 4 dtk', async () => {
    const onToast = vi.fn();
    const t = renderUi(<ThemeSection doc={DOC} rev={1} editable onCommit={vi.fn(async () => true)} onImportCss={vi.fn()} onToast={onToast} />);
    await t.user.click(t.getByRole('button', { name: 'Copy tokens as CSS' }));
    await vi.waitFor(() => expect(onToast).toHaveBeenCalledTimes(1));
    expect(onToast.mock.calls[0]![0]).toEqual({ message: 'Copied 2 tokens as CSS · 2 modes', kind: 'info', duration: 4000 });
    expect(await navigator.clipboard.readText()).toBe(tokensCss(DOC));
    // Tanpa dialog (Copy = instan).
    expect(t.queryByRole('dialog', { name: 'Copy tokens' })).toBeNull();
  });

  it('clipboard ditolak → toast lekat "Couldn\'t copy" dengan Show CSS yang membuka popover Copy tokens', async () => {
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

  it('tanpa token: Copy nonaktif dengan title "No tokens to copy yet"; baca-saja menyembunyikan Import', () => {
    const empty = { ...DOC, tokens: {} } as unknown as LakarDocument;
    const t = renderUi(<ThemeSection doc={empty} rev={1} editable={false} onCommit={vi.fn(async () => true)} onImportCss={vi.fn()} />);
    const copy = t.getByRole('button', { name: 'Copy tokens as CSS' }) as HTMLButtonElement;
    expect(copy.disabled).toBe(true);
    expect(copy.title).toBe('No tokens to copy yet');
    expect(t.queryByRole('button', { name: /^Import CSS variables/ })).toBeNull();
  });
});
