// Export dialog of a React component for a code prototype: preview, copy, download, images in the zip, warnings.
import { screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { CodePrototype } from '@lakar/schema';
import { installViewerHost } from './host';
import { PrototypeExportDialog } from './PrototypeExportDialog';
import { renderUi } from './test/dom';

const save = vi.hoisted(() => vi.fn<(blob: Blob, name: string) => void>());
vi.mock('./ExportPopover', async (original) => ({ ...(await original<object>()), download: save }));

const proto = (html: string): CodePrototype => ({ id: 'Proto001', pageId: 'Page0001', name: 'Hero prototype', x: 0, y: 0, width: 800, height: 500, html });
const SHA = 'b'.repeat(64);

afterEach(() => {
  save.mockReset();
  installViewerHost(undefined);
});

it('shows the code, copies, and downloads the .tsx', async () => {
  const { user } = renderUi(<PrototypeExportDialog prototype={proto('<h1>Hai</h1>')} onClose={vi.fn()} />);
  const code = await screen.findByLabelText('Code of Hero.tsx');
  expect(code.textContent).toContain('export default function Hero()');
  await user.click(screen.getByRole('button', { name: 'Copy code' }));
  expect(await navigator.clipboard.readText()).toContain('<h1>Hai</h1>');
  await user.click(screen.getByRole('button', { name: 'Download .tsx' }));
  expect(save.mock.calls[0]![1]).toBe('Hero.tsx');
  expect(screen.queryByLabelText('Before you use it')).toBeNull();
});

it('document images go into the .zip; unreadable ones become warnings', async () => {
  const fetch = vi.fn(async (url: string) => (url.includes(SHA) ? { ok: true, blob: async () => new Blob(['png'], { type: 'image/png' }) } : { ok: false }));
  installViewerHost({ fetch } as never);
  const { user } = renderUi(<PrototypeExportDialog prototype={proto(`<img src="/assets/${SHA}"><img src="/assets/${'c'.repeat(64)}">`)} onClose={vi.fn()} />);
  await user.click(await screen.findByRole('button', { name: 'Download .zip' }));
  const [blob, name] = save.mock.calls[0]!;
  expect(name).toBe('Hero.zip');
  await waitFor(async () => expect(await blob.text()).toContain('public/hero/bbbbbbbbbbbbbbbb.png'));
  expect(screen.getByLabelText('Before you use it').textContent).toContain('could not be read');
});
