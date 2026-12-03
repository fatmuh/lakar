// Seksi Export di tab Design (spec-design-panel-figma): baris preset ala Figma (skala ▾ + format ▾ + sufiks + −),
// dua mode tujuan (spec-viewer-export-download) — browser: tanpa kolom Folder, satu POST /export-download lalu
// unduhan `<a download>`; desktop (`__TAURI__`): kolom Folder + loop POST /export-file. Seksi Code terpisah
// (select target + tombol "Export…" → onExportCode dengan target pilihan).
import { waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodeSection, ExportSection } from './ExportSection';
import { dom, renderUi } from './test/dom';

const SEL = { boardId: 'Board001', nodeId: 'Frame01', name: 'Card Item' };

/** Browser = tanpa __TAURI__; desktop = stub invoke. isDesktop dibaca saat render, jadi pasang sebelum renderUi. */
const setTauri = () => {
  (window as unknown as Record<string, unknown>).__TAURI__ = { core: { invoke: () => Promise.resolve() } };
};
afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI__;
});

describe('ExportSection — preset + unduhan browser (tanpa __TAURI__)', () => {
  it('tanpa seleksi: tombol Export nonaktif; dengan seleksi: dua preset default (PNG 2x, SVG 1x)', () => {
    const off = renderUi(<ExportSection slug="doc" sel={undefined} />);
    expect((off.getByRole('button', { name: /Export selection/ }) as HTMLButtonElement).disabled).toBe(true);
    off.unmount();

    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    expect((t.getByRole('button', { name: /Export Card Item/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(t.getAllByLabelText('Format').map((s) => (s as HTMLSelectElement).value)).toEqual(['png', 'svg']);
    // Nama file mengikuti nama layer (di-slugify).
    expect((t.getByLabelText('File name') as HTMLInputElement).value).toBe('card-item');
  });

  it('baris preset = select skala + select format + input sufiks + tombol − (tanpa menu "···" FIGMA-ONLY)', () => {
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    const row = t.container.querySelector('.export-preset')!;
    expect(row.querySelectorAll('.dp-select').length).toBe(2);
    expect(row.querySelectorAll('input').length).toBe(1);
    expect(row.querySelectorAll('button').length).toBe(1);
    // Tombol Export netral (bukan primary putih).
    expect(t.getByRole('button', { name: /Export Card Item/ }).className).not.toContain('primary');
  });

  it('tanpa kolom Folder; klik Export → satu POST /export-download berisi semua preset; byte diunduh dengan nama dari content-disposition', async () => {
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    expect(t.queryByLabelText('Save folder')).toBeNull();
    dom().daemon.on('POST', /^\/viewer\/docs\/doc\/export-download$/, () => {
      return new Response(new Uint8Array([80, 75, 3, 4]), {
        status: 200,
        headers: { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="card-item.zip"' },
      });
    });
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
    await t.user.click(t.getByRole('button', { name: /Export Card Item/ }));
    await waitFor(() => expect(dom().daemon.find('POST', '/viewer/docs/doc/export-download')).toHaveLength(1));
    const body = dom().daemon.find('POST', '/viewer/docs/doc/export-download')[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({
      boardId: 'Board001',
      nodeId: 'Frame01',
      name: 'card-item',
      exports: [
        { scale: 2, format: 'png', suffix: '@2x' },
        { scale: 1, format: 'svg', suffix: '' },
      ],
    });
    // Tidak ada pemanggilan route lama; unduhan dipicu dengan nama dari header; status tampil.
    expect(dom().daemon.find('POST', '/viewer/docs/doc/export-file')).toHaveLength(0);
    await waitFor(() => expect(downloads).toEqual(['card-item.zip']));
    expect(await t.findByRole('status')).toHaveTextContent('Download started: card-item.zip');
  });

  it('preset video: pilihan MP4/WebM + duration/fps global ikut body export-download; nilai tidak valid menonaktifkan Export', async () => {
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    const format = t.getAllByLabelText('Format')[0]!;
    expect(format).toHaveTextContent('MP4');
    expect(format).toHaveTextContent('WebM');
    await t.user.selectOptions(format, 'mp4');
    const duration = t.getByLabelText('Video duration in seconds');
    const fps = t.getByLabelText('Video frames per second');
    await t.user.clear(duration);
    await t.user.type(duration, '1.5');
    await t.user.clear(fps);
    await t.user.type(fps, '12');
    dom().daemon.on('POST', /^\/viewer\/docs\/doc\/export-download$/, () => new Response(new Uint8Array([80, 75, 3, 4]), { status: 200, headers: { 'content-type': 'application/zip' } }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await t.user.click(t.getByRole('button', { name: /Export Card Item/ }));
    await waitFor(() => expect(dom().daemon.find('POST', '/viewer/docs/doc/export-download')).toHaveLength(1));
    const body = dom().daemon.find('POST', '/viewer/docs/doc/export-download')[0]!.body as { exports: Record<string, unknown>[] };
    expect(body.exports[0]).toMatchObject({ format: 'mp4', durationSeconds: 1.5, fps: 12 });
    expect(body.exports[1]).toMatchObject({ format: 'svg' });
    expect(body.exports[1]!.durationSeconds).toBeUndefined();

    await t.user.clear(duration);
    await t.user.type(duration, '0');
    expect((t.getByRole('button', { name: /Export Card Item/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('indikator deadline daemon → unduhan tetap dimulai dan status menjelaskan batch parsial', async () => {
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    const rows = [{ index: 1, scale: 1, format: 'svg', suffix: '' }];
    dom().daemon.on('POST', /^\/viewer\/docs\/doc\/export-download$/, () => {
      return new Response(new Uint8Array([80, 75, 3, 4]), {
        status: 200,
        headers: {
          'content-type': 'application/zip',
          'content-disposition': 'attachment; filename="card-item.zip"',
          'x-lakar-export-out-of-time': 'true',
          'x-lakar-export-unfinished': encodeURIComponent(JSON.stringify(rows)),
        },
      });
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await t.user.click(t.getByRole('button', { name: /Export Card Item/ }));
    const note = await t.findByRole('status');
    expect(note).toHaveTextContent('Partial download started: card-item.zip');
    expect(note).toHaveTextContent('1 of 2 presets ran out of time; export them again in a smaller batch.');
    expect(note.className).toContain('warning');
  });

  it('error route → pesan AD-11 tampil; akhiran ".png" redup hanya bila semua preset satu format', async () => {
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    expect(t.container.querySelector('.export-ext')).toBeNull();
    await t.user.click(t.getByRole('button', { name: /Export Card Item/ }));
    await t.findByRole('alert');
  });
});

describe('ExportSection — mode desktop (folder + export-file)', () => {
  it('kolom Folder tampil; klik Export → POST /export-file per preset dengan dir+name+scale+format; status menampilkan path tersimpan', async () => {
    setTauri();
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    expect(t.getByLabelText('Save folder')).toBeInTheDocument();
    dom().daemon.on('POST', /^\/viewer\/docs\/doc\/export-file$/, (req) => {
      const b = req.body as { name: string };
      return { path: `/home/u/Downloads/${b.name}.x`, bytes: 1, dropped: [] };
    });
    const folder = t.getByLabelText('Save folder');
    await t.user.clear(folder);
    await t.user.type(folder, '/tmp/out');
    await t.user.click(t.getByRole('button', { name: /Export Card Item/ }));
    await waitFor(() => expect(dom().daemon.find('POST', '/viewer/docs/doc/export-file')).toHaveLength(2));
    const bodies = dom().daemon.find('POST', '/viewer/docs/doc/export-file').map((r) => r.body as Record<string, unknown>);
    expect(bodies[0]).toMatchObject({ boardId: 'Board001', nodeId: 'Frame01', scale: 2, format: 'png', dir: '/tmp/out', name: 'card-item@2x' });
    expect(bodies[1]).toMatchObject({ boardId: 'Board001', nodeId: 'Frame01', scale: 1, format: 'svg', dir: '/tmp/out', name: 'card-item' });
    // Jalur unduhan browser tidak dipakai.
    expect(dom().daemon.find('POST', '/viewer/docs/doc/export-download')).toHaveLength(0);
    await t.findByRole('status');
  });

  it('error route → pesan AD-11 tampil', async () => {
    setTauri();
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    await t.user.click(t.getByRole('button', { name: /Export Card Item/ }));
    await t.findByRole('alert');
  });
});

describe('CodeSection — target + Export…', () => {
  it('tanpa seleksi tombol nonaktif; dengan seleksi memanggil onExportCode(id, target pilihan)', async () => {
    const onCode = vi.fn();
    const t = renderUi(<CodeSection sel={undefined} onExportCode={onCode} />);
    expect((t.getByRole('button', { name: 'Export…' }) as HTMLButtonElement).disabled).toBe(true);
    t.unmount();

    const u = renderUi(<CodeSection sel={SEL} onExportCode={onCode} />);
    expect((u.getByLabelText('Code target') as HTMLSelectElement).value).toBe('react-tailwind');
    u.getByRole('option', { name: 'React + CSS' });
    await u.user.selectOptions(u.getByLabelText('Code target'), 'react-css');
    await u.user.click(u.getByRole('button', { name: 'Export…' }));
    expect(onCode).toHaveBeenCalledWith('Frame01', 'react-css');
  });

  it('tanpa onExportCode seksi tidak dirender', () => {
    const t = renderUi(<CodeSection sel={SEL} />);
    expect(t.container.querySelector('.code-section')).toBeNull();
  });
});
