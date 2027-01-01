import type { SystemFontLookup } from './system-fonts.js';
import { IconCatalog } from '@lakar/icons';
import type { IconCatalogPort } from '@lakar/ports';
import type { IconGlyph } from '@lakar/schema';
import type { Page } from 'playwright-core';
import { ChromiumRenderer } from './chromium.js';
import { connectHost } from './cloud.js';
import { assertBindAllowed, type DaemonConfig } from './config.js';
import { FontRegistry } from './fonts.js';
import { PhotoService } from './photos/service.js';
import { buildServer, type Daemon } from './server.js';
import type { PageFetch, ResourceFetch } from './url-fetch.js';

export type RunningDaemon = Daemon & {
  url: string;
  renderer: ChromiumRenderer;
  /** Warm-up pool render (selesai/gagal; tidak pernah menolak). Listen tidak menunggu ini. */
  warmed: Promise<void>;
  close(): Promise<void>;
};

export type StartOptions = {
  fonts?: FontRegistry;
  icons?: IconCatalogPort<string, IconGlyph>;
  skillsDir?: string;
  /** Layanan foto stok (default: key dari `config.unsplashKeyFile`; tes menginjeksi jaringan palsu). */
  photos?: PhotoService;
  /** Hook tes pool render (crash/macet deterministik). */
  onLease?: (page: Page) => Promise<void> | void;
  /** Mode `--headless` resmi: viewer statis `/app/` tidak disajikan; `/status` menandai `headless:true`. */
  headless?: boolean;
  /** Fetch halaman dan berkas situs untuk impor URL; tes menyuntik palsu. */
  pageFetch?: PageFetch;
  resourceFetch?: ResourceFetch;
  /** Installed replacements for common system fonts (default: this computer's fonts). */
  systemFonts?: SystemFontLookup;
};

/**
 * Rakit + listen di `config.host` (default 127.0.0.1; non-loopback hanya bersama token workspace, AD-14 diubah AD-C3),
 * lalu panaskan pool render di latar (AD-18). Port 0 = port acak (tes).
 */
export async function startDaemon(config: DaemonConfig, opts: StartOptions = {}): Promise<RunningDaemon> {
  // Config yang dirakit langsung (tanpa loadConfig) tetap melewati penjaga bind yang sama.
  assertBindAllowed(config);
  let url = '';
  const fonts = opts.fonts ?? FontRegistry.load();
  const icons = opts.icons ?? IconCatalog.load();
  const renderer = new ChromiumRenderer({
    browsersPath: config.browsersPath,
    pageUrl: () => `${url}/render/page`,
    timeoutMs: config.renderTimeoutMs,
    pages: config.renderPages,
    ...(config.browserChannel ? { browserChannel: config.browserChannel } : {}),
    ...(config.importScripts ? { importScripts: config.importScripts } : {}),
    fonts,
    icons,
    ...(opts.onLease ? { onLease: opts.onLease } : {}),
    // Token workspace: halaman render memuat /render/*, /fonts/*, /assets/* dari daemon ini, jadi butuh Bearer.
    ...(config.workspaceToken !== undefined ? { authToken: config.workspaceToken } : {}),
  });
  const photos = opts.photos ?? new PhotoService({ dataDir: config.dataDir, keyFile: config.pexelsKeyFile, unsplashKeyFile: config.unsplashKeyFile, unsplashAppName: config.unsplashAppName });
  const daemon = buildServer({
    config,
    render: renderer,
    fonts,
    icons,
    photos,
    ...(opts.skillsDir ? { skillsDir: opts.skillsDir } : {}),
    ...(opts.headless ? { headless: true } : {}),
    ...(opts.pageFetch ? { pageFetch: opts.pageFetch } : {}),
    ...(opts.resourceFetch ? { resourceFetch: opts.resourceFetch } : {}),
    ...(opts.systemFonts ? { systemFonts: opts.systemFonts } : {}),
  });
  await daemon.app.listen({ host: config.host, port: config.port });
  const addr = daemon.app.server.address();
  if (!addr || typeof addr === 'string') throw new Error('alamat listen tidak diketahui');
  // Bind wildcard → URL internal 127.0.0.1 (host-resolver render hanya mengecualikan 127.0.0.1/localhost).
  url = `http://${connectHost(config.host)}:${addr.port}`;
  // Warm-up tidak memblokir listen; gagal → status pool lastError, permintaan → RENDER_FAILED retryable.
  const warmed = renderer.warm();
  return {
    ...daemon,
    url,
    renderer,
    warmed,
    async close() {
      await daemon.rooms.close();
      await renderer.close();
      await daemon.app.close();
    },
  };
}
