// Banner offline (spec-viewer-cloud-parity): desktop/browser lokal tetap menampilkan perintah restart lakard;
// workspace cloud (status live atau status terakhir yang diketahui saat `/status` gagal) → copy workspace tanpa
// perintah systemctl. Retry tetap di keduanya.
import { waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { OfflineBanner } from './OfflineBanner';
import { dom, fail, renderUi } from './test/dom';

const LOCAL = { version: '0.1.0', host: '127.0.0.1', port: 7466, dataDir: '/data' };
const CLOUD = { ...LOCAL, host: '0.0.0.0', cloud: true };

const banner = () => document.querySelector<HTMLElement>('.offline-banner')!;
const statusIs = (s: unknown) => dom().daemon.on('GET', '/status', () => s);
const statusFails = () =>
  dom().daemon.on('GET', '/status', () => {
    throw fail('INTERNAL', 503, 'down');
  });

describe('OfflineBanner', () => {
  it('desktop: "Can\'t reach lakard" + perintah systemctl + Retry', async () => {
    statusIs(LOCAL);
    const { getByText } = renderUi(<OfflineBanner />);
    await waitFor(() => expect(dom().daemon.find('GET', '/status')).toHaveLength(1));
    expect(banner().textContent).toContain("Can't reach lakard at");
    expect(banner().querySelector('code')!.textContent).toBe('systemctl --user restart lakard');
    getByText('Retry');
  });

  it('cloud (status live): copy workspace, tanpa perintah', async () => {
    statusIs(CLOUD);
    const { getByText } = renderUi(<OfflineBanner />);
    await waitFor(() => expect(banner().textContent).toContain("Can't reach your Lakar workspace"));
    expect(banner().textContent).toContain("Changes from agents will show here once it's back. Your files are safe in your workspace.");
    expect(banner().querySelector('code')).toBeNull();
    expect(banner().textContent).not.toContain('systemctl');
    getByText('Retry');
  });

  it('cloud terlihat sebelumnya, lalu /status gagal saat offline → tetap copy cloud', async () => {
    statusIs(CLOUD);
    const first = renderUi(<OfflineBanner />);
    await waitFor(() => expect(banner().textContent).toContain("Can't reach your Lakar workspace"));
    first.unmount();
    statusFails();
    renderUi(<OfflineBanner />);
    await waitFor(() => expect(dom().daemon.find('GET', '/status')).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(banner().textContent).toContain("Can't reach your Lakar workspace");
    expect(banner().querySelector('code')).toBeNull();
  });

  it('/status gagal tanpa status sebelumnya → banner desktop lama', async () => {
    statusFails();
    renderUi(<OfflineBanner />);
    await waitFor(() => expect(dom().daemon.find('GET', '/status')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(banner().querySelector('code')!.textContent).toBe('systemctl --user restart lakard');
  });
});
