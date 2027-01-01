#!/usr/bin/env node
// `lakard` entry. Service: systemctl --user {start,restart,status} lakard (tools/lakard/install-service.sh).
// Manual: /opt/node-26/bin/node packages/daemon/dist/main.js
import { IconCatalog } from '@lakar/icons';
import { errorMessage } from '@lakar/schema';
import { HOST, loadConfig } from './config.js';
import { FontRegistry } from './fonts.js';
import { PhotoService } from './photos/service.js';
import { startDaemon } from './start.js';

let config;
try {
  config = loadConfig();
} catch (e) {
  console.error(`lakard: ${errorMessage(e)}`);
  process.exit(1);
}

try {
  // `--headless` (spec-collab-cloud story 6): full server API without the static `/app/` viewer (VPS deployment).
  const headless = process.argv.includes('--headless');
  const fonts = FontRegistry.load();
  if (fonts.missing.length) console.warn(`lakard: font packages not found: ${fonts.missing.join(', ')}`);
  // The icon catalog is loaded at start (not on the first request); a missing package → clear start failure.
  const icons = IconCatalog.load();
  // Stock photos: the Unsplash (and old Pexels) key is read from a file (not env) when needed; without a key → Wikimedia → Openverse.
  const photos = new PhotoService({ dataDir: config.dataDir, keyFile: config.pexelsKeyFile, unsplashKeyFile: config.unsplashKeyFile, unsplashAppName: config.unsplashAppName });
  const daemon = await startDaemon(config, { fonts, icons, photos, ...(headless ? { headless: true } : {}) });
  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`lakard: ${signal}, berhenti...`);
    const force = setTimeout(() => process.exit(1), 5000);
    force.unref();
    daemon.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  // Desktop app sidecar: parent dies/closes the pipe → stdin `end` → stop cleanly (no orphan process).
  if (process.env.LAKAR_EXIT_ON_STDIN_CLOSE === '1') {
    const onClose = () => shutdown('stdin ditutup');
    process.stdin.on('end', onClose);
    process.stdin.on('close', onClose);
    process.stdin.on('error', onClose);
    process.stdin.on('data', () => {}); // stdin content is ignored; the data listener keeps the stream flowing until EOF
  }
  // The readiness line is printed AFTER the signal handlers are installed: supervisors (tests, tracer-e2e) may
  // send SIGTERM as soon as they read this line without killing the process through the default action.
  // `daemon.url` = internal URL (wildcard bind → 127.0.0.1): a non-default bind address is printed so it is clear the daemon
  // listens on all interfaces (AD-C3). Default stays byte identical.
  const bind = config.host !== HOST ? `bind ${config.host}, ` : '';
  console.log(`lakard: listening on ${daemon.url} (${bind}data: ${config.dataDir}${headless ? ', headless: no /app/' : ''})`);
  if (config.configPath) console.log(`lakard: config ${config.configPath}`);
  const ph = photos.status();
  console.log(`lakard: stock photos ${ph.provider} (file key: ${ph.keyFile}, imported: ${ph.imported})`);
  void daemon.warmed.then(() => {
    const st = daemon.renderer.status();
    if (st.ready === st.size) console.log(`lakard: render pool ready (${st.ready} pages, chromium ${st.browserVersion ?? '?'})`);
    else console.warn(`lakard: render pool not ready (${st.ready}/${st.size}): ${st.lastError ?? 'unknown'}`);
  });
} catch (e) {
  const err = e as NodeJS.ErrnoException;
  if (err.code === 'EADDRINUSE') {
    console.error(
      `lakard: port ${config.port} di ${config.host} is already used by another process. ` +
        `Stop that process or set LAKAR_PORT to another port (e.g. LAKAR_PORT=7467). The daemon does not try other ports.`,
    );
  } else {
    console.error(`lakard: failed to start: ${err.message}`);
  }
  process.exit(1);
}
