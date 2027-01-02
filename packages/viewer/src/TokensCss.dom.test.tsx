// Import CSS variables dialog (spec-design-batch item 1, design ui-polish-batch.pen o5ewg cards 2–3): empty state,
// not CSS, every entry skipped (0 tokens, n skipped + reasons), and import as one op batch with a count summary.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DocOp, LakarDocument } from '@lakar/schema';
import { ImportCssDialog } from './TokensCss';
import { renderUi } from './test/dom';

const DOC = { schemaVersion: 8, id: 'Doc00001', rev: 1, pages: [{ id: 'Page0001', name: 'Page', children: [] }] } as unknown as LakarDocument;

type Build = (d: LakarDocument) => { ops: DocOp[]; label: string; counts?: { new: number; update: number; skipped: number }; css?: string } | { error: string };

function dialog(initialCss?: string) {
  const onImport = vi.fn(async (_build: Build) => undefined as string | undefined);
  const onClose = vi.fn();
  renderUi(<ImportCssDialog doc={DOC} editable onImport={onImport} onClose={onClose} {...(initialCss !== undefined ? { initialCss } : {})} />);
  const paste = (text: string) => fireEvent.change(screen.getByRole('textbox', { name: 'CSS' }), { target: { value: text } });
  return { onImport, onClose, paste };
}

describe('ImportCssDialog — states (design o5ewg)', () => {
  it('empty: paste/drop hint + "Waiting for CSS" footer; Import disabled', () => {
    dialog();
    expect(screen.getByText('Paste a stylesheet or drop a .css file')).toBeTruthy();
    expect(screen.getByText('Waiting for CSS')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('pasted JSON → "This doesn\'t look like CSS" (after the parse delay)', async () => {
    const t = dialog();
    t.paste('{"colors": {"bg": {"$value": "#fff"}}}');
    expect(await screen.findByText("This doesn't look like CSS")).toBeTruthy();
    expect(screen.getByText('0 tokens')).toBeTruthy();
  });

  it('every entry skipped → "Nothing to import — n entries skipped" with lines + reasons', async () => {
    const t = dialog();
    t.paste('.dark {\n  --fg: #f2f2f2;\n}\n:root {\n  --shadow-card: 0 8px 24px #0003;\n}');
    expect(await screen.findByText('Nothing to import — 2 entries skipped')).toBeTruthy();
    expect(screen.getByText('line 1 · .dark')).toBeTruthy();
    expect(screen.getByText('Only :root and [data-theme="…"] blocks are imported.')).toBeTruthy();
  });

  it('Import: one op batch (setTokenModes + setTokens) with a count summary and the source CSS; the dialog closes', async () => {
    const css = ':root { --colors-bg: #ffffff; }\n[data-theme="dark"] { --colors-bg: #0f0f0f; }';
    const t = dialog(css);
    const btn = await screen.findByRole('button', { name: 'Import 1 token' });
    fireEvent.click(btn);
    await waitFor(() => expect(t.onClose).toHaveBeenCalled());
    const built = t.onImport.mock.calls[0]![0](DOC);
    expect(built).toMatchObject({ counts: { new: 1, update: 0, skipped: 0 }, css, label: 'Import 1 token from CSS' });
    expect('ops' in built && built.ops.map((o) => o.op)).toEqual(['setTokenModes', 'setTokens']);
  });

  it('dragging a file over the dialog → "Drop the .css file to read it" overlay', () => {
    dialog();
    const body = document.querySelector('.css-import-dialog .code-body')!;
    fireEvent.dragOver(body, { dataTransfer: { types: ['Files'], dropEffect: 'none' } });
    expect(screen.getByText('Drop the .css file to read it')).toBeTruthy();
  });
});
