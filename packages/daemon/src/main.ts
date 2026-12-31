#!/usr/bin/env node
// Entry `lakard`. Service: systemctl --user {start,restart,status} lakard (tools/lakard/install-service.sh).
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
  // `--headless` (spec-collab-cloud story 6): server API penuh tanpa viewer statis `/app/` (deployment VPS).
  const headless = process.argv.includes('--headless');
  const fonts = FontRegistry.load();
  if (fonts.missing.length) console.warn(`lakard: paket font tidak ditemukan: ${fonts.missing.join(', ')}`);
  // Katalog ikon dimuat saat start (bukan di permintaan pertama); paket hilang → gagal start yang jelas.
  const icons = IconCatalog.load();
  // Foto stok: key Unsplash (dan Pexels lama) dibaca dari file (bukan env) saat dibutuhkan; tanpa key → Wikimedia → Openverse.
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
  // Sidecar aplikasi desktop: parent mati/menutup pipe → stdin `end` → berhenti rapi (tidak jadi proses yatim).
  if (process.env.LAKAR_EXIT_ON_STDIN_CLOSE === '1') {
    const onClose = () => shutdown('stdin ditutup');
    process.stdin.on('end', onClose);
    process.stdin.on('close', onClose);
    process.stdin.on('error', onClose);
    process.stdin.on('data', () => {}); // isi stdin diabaikan; listener data menjaga stream mengalir sampai EOF
  }
  // Baris kesiapan dicetak SETELAH handler sinyal terpasang: pengawas (tes, tracer-e2e) boleh
  // langsung mengirim SIGTERM begitu membaca baris ini tanpa membunuh proses lewat aksi default.
  // `daemon.url` = URL internal (bind wildcard → 127.0.0.1): alamat bind non-default dicetak supaya jelas daemon
  // mendengarkan di semua antarmuka (AD-C3). Default tetap byte-identik.
  const bind = config.host !== HOST ? `bind ${config.host}, ` : '';
  console.log(`lakard: mendengarkan ${daemon.url} (${bind}data: ${config.dataDir}${headless ? ', headless: tanpa /app/' : ''})`);
  if (config.configPath) console.log(`lakard: config ${config.configPath}`);
  const ph = photos.status();
  console.log(`lakard: foto stok ${ph.provider} (file key: ${ph.keyFile}, terimpor: ${ph.imported})`);
  void daemon.warmed.then(() => {
    const st = daemon.renderer.status();
    if (st.ready === st.size) console.log(`lakard: pool render siap (${st.ready} halaman, chromium ${st.browserVersion ?? '?'})`);
    else console.warn(`lakard: pool render belum siap (${st.ready}/${st.size}): ${st.lastError ?? 'tidak diketahui'}`);
  });
} catch (e) {
  const err = e as NodeJS.ErrnoException;
  if (err.code === 'EADDRINUSE') {
    console.error(
      `lakard: port ${config.port} di ${config.host} sudah dipakai proses lain. ` +
        `Hentikan proses itu atau set LAKAR_PORT ke port lain (mis. LAKAR_PORT=7467). Daemon tidak mencoba port lain.`,
    );
  } else {
    console.error(`lakard: gagal start: ${err.message}`);
  }
  process.exit(1);
}
