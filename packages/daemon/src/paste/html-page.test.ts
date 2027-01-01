// Isolated HTML paste page (epic paste-vektor story 4, follow-up story 5): a stuck snapshot past
// `timeoutMs` is closed by force. Fake browser: `evaluate` never finishes until its context is closed (Playwright
// behaviour: pending operations reject with "Target closed"). No Chromium.
import { describe, expect, it } from 'vitest';
import type { Browser } from 'playwright-core';
import { PASTE_RENDER_CSP, snapshotHtml } from './html-page.js';

const noFonts = { families: () => [], entry: () => undefined, filePath: () => undefined } as never;

function hangingBrowser() {
  const calls = { close: 0, timeouts: [] as number[] };
  let rejectPending: ((e: Error) => void)[] = [];
  const hang = () =>
    new Promise<never>((_, reject) => {
      rejectPending.push(reject);
    });
  const context = {
    setDefaultTimeout: (ms: number) => calls.timeouts.push(ms),
    route: async () => {},
    newPage: async () => ({ goto: async () => null, evaluate: hang, screenshot: hang, on: () => {} }),
    close: async () => {
      calls.close++;
      const pending = rejectPending;
      rejectPending = [];
      for (const r of pending) r(new Error('Target page, context or browser has been closed'));
    },
  };
  const browser = { newContext: async () => context } as unknown as Browser;
  return { browser, calls };
}

describe('snapshotHtml: time limit', () => {
  it('a stuck evaluate past timeoutMs → the context is closed by force and the snapshot rejects', async () => {
    const { browser, calls } = hangingBrowser();
    const t0 = Date.now();
    await expect(snapshotHtml(browser, '<p>x</p>', { width: 320, fonts: noFonts, timeoutMs: 50 })).rejects.toThrow(/closed/);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(calls.close).toBeGreaterThanOrEqual(1);
    expect(calls.timeouts).toEqual([50]);
  });
});

describe('paste page CSP', () => {
  it('script-src none and no external origins; only inline styles, internal/data fonts, data images', () => {
    expect(PASTE_RENDER_CSP).toContain("default-src 'none'");
    expect(PASTE_RENDER_CSP).toContain("script-src 'none'");
    expect(PASTE_RENDER_CSP).not.toContain("script-src 'unsafe-inline'");
    expect(PASTE_RENDER_CSP).toContain("connect-src 'none'");
    expect(PASTE_RENDER_CSP).toContain('img-src data:');
    expect(PASTE_RENDER_CSP).toContain("font-src 'self' data:");
  });
});
