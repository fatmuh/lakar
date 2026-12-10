import { defineConfig } from 'vitest/config';

// Dua proyek: `node` (semua tes lama, environment Node) dan `viewer-dom` (tes komponen viewer `*.dom.test.tsx` di
// jsdom, config di packages/viewer/vitest.config.ts). Opsi CLI (mis. `--testTimeout`) berlaku untuk keduanya.
export default defineConfig({
  test: {
    // Hook beforeAll/afterAll membuka/menutup Chromium dan menghapus folder sementara besar; saat seluruh suite
    // berjalan paralel (terutama di macOS) itu bisa lewat dari default 10 detik.
    hookTimeout: 60_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          include: ['packages/*/src/**/*.test.ts', 'packages/render/test/**/*.test.ts', 'bench/src/**/*.test.ts', 'tests/**/*.test.ts'],
        },
      },
      'packages/viewer/vitest.config.ts',
    ],
  },
});
