import { defineConfig } from 'vitest/config';

// Two projects: `node` (all the older tests, Node environment) and `viewer-dom` (viewer component tests `*.dom.test.tsx`
// in jsdom, configured in packages/viewer/vitest.config.ts). CLI options (e.g. `--testTimeout`) apply to both.
export default defineConfig({
  test: {
    // The beforeAll/afterAll hooks open/close Chromium and delete large temp folders; when the whole suite
    // runs in parallel (especially on macOS) that can take longer than the default 10 seconds.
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
