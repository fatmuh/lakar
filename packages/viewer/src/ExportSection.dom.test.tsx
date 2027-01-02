// Export section in the Design tab (spec-design-panel-figma): Figma-like preset rows (scale ▾ + format ▾ + suffix + −).
// Desktop without a Folder/Name form; the browser keeps the old Name as a base override. File names get a
// compact local timestamp; one timestamp for all presets of one click. Browser: one POST /export-download
// then an `<a download>`; desktop (`__TAURI__`): clicking Export opens the native directory picker then loops
// POST /export-file. The Code section is separate.
import { act, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodeSection, ExportSection, EXPORT_DIR_KEY } from './ExportSection';
import { dom, pickOption, renderUi, selectValue } from './test/dom';

const SEL = { boardId: 'Board001', nodeId: 'Frame01', name: 'Card Item' };
const AUTO_BASE = /^card-item-(\d{8}-\d{6})/;

type InvokeCall = { cmd: string; args: unknown };

/** Browser = without __TAURI__; desktop = stubbed invoke. isDesktop is read on render, so install before renderUi. */
const setTauri = (respond?: (cmd: string, args: unknown) => unknown): InvokeCall[] => {
  const calls: InvokeCall[] = [];
  (window as unknown as Record<string, unknown>).__TAURI__ = {
    core: {
      invoke: (cmd: string, args?: unknown) => {
        calls.push({ cmd, args });
        try {
          return Promise.resolve(respond?.(cmd, args));
        } catch (e) {
          return Promise.reject(e);
        }
      },
    },
  };
  return calls;
};

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const timestampOf = (name: unknown) => (typeof name === 'string' ? AUTO_BASE.exec(name)?.[1] : undefined);

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI__;
});

describe('ExportSection — presets + browser download (without __TAURI__)', () => {
  it('without selection: Export button disabled; with selection: two default presets and the browser Name field remains', () => {
    const off = renderUi(<ExportSection slug="doc" sel={undefined} />);
    expect((off.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(true);
    off.unmount();

    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    const run = t.getByRole('button', { name: 'Export' }) as HTMLButtonElement;
    expect(run.disabled).toBe(false);
    expect(run).toHaveTextContent('Export');
    expect(t.queryByRole('button', { name: /Export Card Item/ })).toBeNull();
    expect(t.getAllByLabelText('Format').map((s) => selectValue(s))).toEqual(['png', 'svg']);
    expect(t.queryByLabelText('Save folder')).toBeNull();
    expect((t.getByLabelText('File name') as HTMLInputElement).value).toBe('card-item');
  });

  it('preset row = scale select + format select + suffix input + − button (without the FIGMA-ONLY "···" menu)', () => {
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    const row = t.container.querySelector('.export-preset')!;
    expect(row.querySelectorAll('.dp-select').length).toBe(2);
    expect(row.querySelectorAll('input').length).toBe(1);
    expect(row.querySelectorAll('button:not([role="combobox"])').length).toBe(1);
    // The Export button is neutral (not white primary) and its label is static.
    const run = t.getByRole('button', { name: 'Export' });
    expect(run.className).not.toContain('primary');
  });

  it('clicking Export → one POST /export-download with all presets; the automatic timestamped name is used for the download', async () => {
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    dom().daemon.on('POST', /^\/viewer\/docs\/doc\/export-download$/, (req) => {
      const name = (req.body as { name?: string }).name ?? 'export';
      return new Response(new Uint8Array([80, 75, 3, 4]), {
        status: 200,
        headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${name}.zip"` },
      });
    });
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
    await t.user.click(t.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(dom().daemon.find('POST', '/viewer/docs/doc/export-download')).toHaveLength(1));
    const body = dom().daemon.find('POST', '/viewer/docs/doc/export-download')[0]!.body as { name: string; exports: Record<string, unknown>[] };
    expect(body.name).toMatch(/^card-item-\d{8}-\d{6}$/);
    expect(body).toMatchObject({
      boardId: 'Board001',
      nodeId: 'Frame01',
      exports: [
        { scale: 2, format: 'png', suffix: '@2x' },
        { scale: 1, format: 'svg', suffix: '' },
      ],
    });
    // The old route is not called; the zip name follows the automatic base sent by the viewer.
    expect(dom().daemon.find('POST', '/viewer/docs/doc/export-file')).toHaveLength(0);
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]).toBe(`${body.name}.zip`);
    expect(await t.findByRole('status')).toHaveTextContent(`Download started: ${body.name}.zip`);
  });

  it('the browser Name is still the old base override; the automatic timestamp is still added', async () => {
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    const input = t.getByLabelText('File name');
    await t.user.clear(input);
    await t.user.type(input, 'custom');
    dom().daemon.on('POST', /^\/viewer\/docs\/doc\/export-download$/, () => new Response(new Uint8Array([80, 75, 3, 4]), { status: 200, headers: { 'content-type': 'application/zip' } }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    await t.user.click(t.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(dom().daemon.find('POST', '/viewer/docs/doc/export-download')).toHaveLength(1));
    const body = dom().daemon.find('POST', '/viewer/docs/doc/export-download')[0]!.body as { name: string };
    expect(body.name).toMatch(/^custom-\d{8}-\d{6}$/);
  });

  it('video preset: MP4/WebM choice + global duration/fps go in the export-download body; invalid values disable Export', async () => {
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    const format = t.getAllByLabelText('Format')[0]!;
    await t.user.click(format);
    t.getByRole('option', { name: 'MP4' });
    t.getByRole('option', { name: 'WebM' });
    await t.user.click(format);
    pickOption(format, 'mp4');
    const duration = t.getByLabelText('Video duration in seconds');
    const fps = t.getByLabelText('Video frames per second');
    await t.user.clear(duration);
    await t.user.type(duration, '1.5');
    await t.user.clear(fps);
    await t.user.type(fps, '12');
    dom().daemon.on('POST', /^\/viewer\/docs\/doc\/export-download$/, () => new Response(new Uint8Array([80, 75, 3, 4]), { status: 200, headers: { 'content-type': 'application/zip' } }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await t.user.click(t.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(dom().daemon.find('POST', '/viewer/docs/doc/export-download')).toHaveLength(1));
    const body = dom().daemon.find('POST', '/viewer/docs/doc/export-download')[0]!.body as { exports: Record<string, unknown>[] };
    expect(body.exports[0]).toMatchObject({ format: 'mp4', durationSeconds: 1.5, fps: 12 });
    expect(body.exports[1]).toMatchObject({ format: 'svg' });
    expect(body.exports[1]!.durationSeconds).toBeUndefined();

    await t.user.clear(duration);
    await t.user.type(duration, '0');
    expect((t.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('daemon deadline indicator → the download still starts and the status explains the partial batch', async () => {
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    const rows = [{ index: 1, scale: 1, format: 'svg', suffix: '' }];
    dom().daemon.on('POST', /^\/viewer\/docs\/doc\/export-download$/, (req) => {
      const name = (req.body as { name?: string }).name ?? 'export';
      return new Response(new Uint8Array([80, 75, 3, 4]), {
        status: 200,
        headers: {
          'content-type': 'application/zip',
          'content-disposition': `attachment; filename="${name}.zip"`,
          'x-lakar-export-out-of-time': 'true',
          'x-lakar-export-unfinished': encodeURIComponent(JSON.stringify(rows)),
        },
      });
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await t.user.click(t.getByRole('button', { name: 'Export' }));
    const note = await t.findByRole('status');
    expect(note).toHaveTextContent(/Partial download started: card-item-\d{8}-\d{6}\.zip/);
    expect(note).toHaveTextContent('1 of 2 presets ran out of time; export them again in a smaller batch.');
    expect(note.className).toContain('warning');
  });

  it('route error → the AD-11 message shows', async () => {
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    await t.user.click(t.getByRole('button', { name: 'Export' }));
    await t.findByRole('alert');
  });
});

describe('ExportSection — mode desktop (picker native + export-file)', () => {
  it('clicking Export opens the picker right away; choosing starts the /export-file loop with automatic names sharing a timestamp', async () => {
    const pick = deferred<string | null>();
    const calls = setTauri((cmd) => (cmd === 'plugin:dialog|open' ? pick.promise : undefined));
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    expect(t.queryByLabelText('Save folder')).toBeNull();
    expect(t.queryByLabelText('File name')).toBeNull();
    dom().daemon.on('POST', /^\/viewer\/docs\/doc\/export-file$/, (req) => {
      const b = req.body as { name: string };
      return { path: `/picked/out/${b.name}.x`, bytes: 1, dropped: [] };
    });

    await t.user.click(t.getByRole('button', { name: 'Export' }));
    // The picker opens before any export request.
    expect(calls).toEqual([{ cmd: 'plugin:dialog|open', args: { options: { directory: true, multiple: false, title: 'Choose export folder' } } }]);
    expect(dom().daemon.find('POST', '/viewer/docs/doc/export-file')).toHaveLength(0);

    pick.resolve('/picked/out');
    await waitFor(() => expect(dom().daemon.find('POST', '/viewer/docs/doc/export-file')).toHaveLength(2));
    const bodies = dom().daemon.find('POST', '/viewer/docs/doc/export-file').map((r) => r.body as Record<string, unknown>);
    expect(bodies[0]).toMatchObject({ boardId: 'Board001', nodeId: 'Frame01', scale: 2, format: 'png', dir: '/picked/out' });
    expect(bodies[1]).toMatchObject({ boardId: 'Board001', nodeId: 'Frame01', scale: 1, format: 'svg', dir: '/picked/out' });
    expect(bodies[0]!.name).toMatch(/^card-item-\d{8}-\d{6}@2x$/);
    expect(bodies[1]!.name).toMatch(/^card-item-\d{8}-\d{6}$/);
    expect(timestampOf(bodies[0]!.name)).toBeDefined();
    expect(timestampOf(bodies[1]!.name)).toBe(timestampOf(bodies[0]!.name));
    // The browser download path is not used; the chosen folder is remembered for the next picker.
    expect(dom().daemon.find('POST', '/viewer/docs/doc/export-download')).toHaveLength(0);
    expect(localStorage.getItem(EXPORT_DIR_KEY)).toBe('/picked/out');
    expect(await t.findByRole('status')).toHaveTextContent('Saved 2 files to /picked/out');
  });

  it('the last picker folder becomes defaultPath; cancel writes no storage and calls no export', async () => {
    localStorage.setItem(EXPORT_DIR_KEY, '/remembered/out');
    const calls = setTauri(() => null);
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);

    await t.user.click(t.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ cmd: 'plugin:dialog|open', args: { options: { directory: true, multiple: false, title: 'Choose export folder', defaultPath: '/remembered/out' } } });
    await waitFor(() => expect((t.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(false));
    expect(dom().daemon.find('POST', '/viewer/docs/doc/export-file')).toHaveLength(0);
    expect(t.queryByRole('alert')).toBeNull();
    expect(t.queryByRole('status')).toBeNull();
    expect(localStorage.getItem(EXPORT_DIR_KEY)).toBe('/remembered/out');
  });

  it('cancel the picker without a stored folder → silent no-op and no defaultPath', async () => {
    const calls = setTauri(() => null);
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);

    await t.user.click(t.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ cmd: 'plugin:dialog|open', args: { options: { directory: true, multiple: false, title: 'Choose export folder' } } });
    await waitFor(() => expect((t.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(false));
    expect(dom().daemon.find('POST', '/viewer/docs/doc/export-file')).toHaveLength(0);
    expect(t.queryByRole('alert')).toBeNull();
    expect(t.queryByRole('status')).toBeNull();
    expect(localStorage.getItem(EXPORT_DIR_KEY)).toBeNull();
  });

  it('a `~` memory from old manual input is not sent as the native defaultPath', async () => {
    localStorage.setItem(EXPORT_DIR_KEY, '~/Downloads');
    const calls = setTauri(() => null);
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);

    await t.user.click(t.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ cmd: 'plugin:dialog|open', args: { options: { directory: true, multiple: false, title: 'Choose export folder' } } });
    expect(localStorage.getItem(EXPORT_DIR_KEY)).toBe('~/Downloads');
  });

  it('repeated clicks while the picker is open do not open a second picker', async () => {
    const pick = deferred<string | null>();
    const calls = setTauri(() => pick.promise);
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    const button = t.getByRole('button', { name: 'Export' }) as HTMLButtonElement;

    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(calls).toHaveLength(1);
    await waitFor(() => expect(button.disabled).toBe(true));

    pick.resolve(null);
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(calls).toHaveLength(1);
    expect(dom().daemon.find('POST', '/viewer/docs/doc/export-file')).toHaveLength(0);
  });

  it('multiple presets of the same format do not clash: suffixes differentiate names with the same timestamp', async () => {
    setTauri(() => '/picked/out');
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    // The second preset starts as SVG 1x with an empty suffix; change to PNG so two PNG names differ only by suffix.
    pickOption(t.getAllByLabelText('Format')[1]!, 'png');
    dom().daemon.on('POST', /^\/viewer\/docs\/doc\/export-file$/, (req) => {
      const b = req.body as { name: string };
      return { path: `/picked/out/${b.name}.png`, bytes: 1, dropped: [] };
    });

    await t.user.click(t.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(dom().daemon.find('POST', '/viewer/docs/doc/export-file')).toHaveLength(2));
    const bodies = dom().daemon.find('POST', '/viewer/docs/doc/export-file').map((r) => r.body as Record<string, unknown>);
    expect(bodies.map((b) => b.format)).toEqual(['png', 'png']);
    expect(bodies[0]!.name).toMatch(/^card-item-\d{8}-\d{6}@2x$/);
    expect(bodies[1]!.name).toMatch(/^card-item-\d{8}-\d{6}$/);
    expect(bodies[0]!.name).not.toBe(bodies[1]!.name);
    expect(timestampOf(bodies[0]!.name)).toBe(timestampOf(bodies[1]!.name));
  });

  it('desktop video preset still carries duration/fps under the same automatic name', async () => {
    setTauri(() => '/picked/out');
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    pickOption(t.getAllByLabelText('Format')[0]!, 'mp4');
    expect(t.getByLabelText('Video duration in seconds')).toBeInTheDocument();
    dom().daemon.on('POST', /^\/viewer\/docs\/doc\/export-file$/, (req) => {
      const b = req.body as { name: string; format: string };
      return { path: `/picked/out/${b.name}.${b.format}`, bytes: 1, dropped: [] };
    });

    await t.user.click(t.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(dom().daemon.find('POST', '/viewer/docs/doc/export-file')).toHaveLength(2));
    const bodies = dom().daemon.find('POST', '/viewer/docs/doc/export-file').map((r) => r.body as Record<string, unknown>);
    expect(bodies[0]).toMatchObject({ format: 'mp4', durationSeconds: 10, fps: 30 });
    expect(bodies[0]!.name).toMatch(/^card-item-\d{8}-\d{6}@2x$/);
    expect(bodies[1]).toMatchObject({ format: 'svg' });
    expect(bodies[1]!.durationSeconds).toBeUndefined();
    expect(timestampOf(bodies[0]!.name)).toBe(timestampOf(bodies[1]!.name));
  });

  it('dialog errors show as status; route errors keep the AD-11 message', async () => {
    const calls = setTauri(() => {
      throw new Error('dialog unavailable');
    });
    const t = renderUi(<ExportSection slug="doc" sel={SEL} />);
    await t.user.click(t.getByRole('button', { name: 'Export' }));
    expect(await t.findByRole('alert')).toHaveTextContent('dialog unavailable');
    expect(calls).toHaveLength(1);
    expect(dom().daemon.find('POST', '/viewer/docs/doc/export-file')).toHaveLength(0);
    t.unmount();

    setTauri(() => '/picked/out');
    const u = renderUi(<ExportSection slug="doc" sel={SEL} />);
    await u.user.click(u.getByRole('button', { name: 'Export' }));
    await u.findByRole('alert');
  });
});

describe('CodeSection — target + Export…', () => {
  it('without selection the button is disabled; with selection calls onExportCode(id, chosen target)', async () => {
    const onCode = vi.fn();
    const t = renderUi(<CodeSection sel={undefined} onExportCode={onCode} />);
    expect((t.getByRole('button', { name: 'Export…' }) as HTMLButtonElement).disabled).toBe(true);
    t.unmount();

    const u = renderUi(<CodeSection sel={SEL} onExportCode={onCode} />);
    expect(selectValue(u.getByLabelText('Code target'))).toBe('react-tailwind');
    await u.user.click(u.getByLabelText('Code target'));
    u.getByRole('option', { name: 'React + CSS' });
    await u.user.click(u.getByLabelText('Code target'));
    pickOption(u.getByLabelText('Code target'), 'react-css');
    await u.user.click(u.getByRole('button', { name: 'Export…' }));
    expect(onCode).toHaveBeenCalledWith('Frame01', 'react-css');
  });

  it('without onExportCode the section is not rendered', () => {
    const t = renderUi(<CodeSection sel={SEL} />);
    expect(t.container.querySelector('.code-section')).toBeNull();
  });
});
