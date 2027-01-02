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
  /** Render pool warm-up (done/failed; never rejects). Listen does not wait for it. */
  warmed: Promise<void>;
  close(): Promise<void>;
};

export type StartOptions = {
  fonts?: FontRegistry;
  icons?: IconCatalogPort<string, IconGlyph>;
  skillsDir?: string;
  /** Stock photo service (default: key from `config.unsplashKeyFile`; tests inject a fake network). */
  photos?: PhotoService;
  /** Render pool test hook (deterministic crash/hang). */
  onLease?: (page: Page) => Promise<void> | void;
  /** Official `--headless` mode: the static `/app/` viewer is not served; `/status` marks `headless:true`. */
  headless?: boolean;
  /** Fetch of site pages and files for URL import; tests inject a fake. */
  pageFetch?: PageFetch;
  resourceFetch?: ResourceFetch;
  /** Installed replacements for common system fonts (default: this computer's fonts). */
  systemFonts?: SystemFontLookup;
};

/**
 * Assemble + listen on `config.host` (default 127.0.0.1; non-loopback only together with a workspace token, AD-14 amended by AD-C3),
 * then warm up the render pool in the background (AD-18). Port 0 = random port (tests).
 */
export async function startDaemon(config: DaemonConfig, opts: StartOptions = {}): Promise<RunningDaemon> {
  // A config built directly (without loadConfig) still goes through the same bind guard.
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
    // Workspace token: the render page loads /render/*, /fonts/*, /assets/* from this daemon, so it needs Bearer.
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
  if (!addr || typeof addr === 'string') throw new Error('unknown listen address');
  // Wildcard bind → internal URL 127.0.0.1 (the render host resolver only excludes 127.0.0.1/localhost).
  url = `http://${connectHost(config.host)}:${addr.port}`;
  // Warm-up does not block listen; failure → pool status lastError, requests → retryable RENDER_FAILED.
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
