// Import from URL dialog helpers (epic adopsi open-pencil story 8): validPageUrl (http(s)+host) and
// importToastTitle (layer count + finalUrl host, fallback when the URL cannot be parsed).
import { describe, expect, it } from 'vitest';
import type { ImportUrlResult } from './api.js';
import { IMPORT_PRESETS, importToastTitle, importView, validPageUrl } from './importUrl.js';

describe('validPageUrl', () => {
  it('accepts http/https with a host; rejects other schemes, no host, and non-URLs', () => {
    for (const u of ['https://example.com/', 'http://example.com:8080/p?q=1', ' http://a.b/c ']) expect(validPageUrl(u), u).toBe(true);
    for (const u of ['', '  ', 'ftp://example.com', 'file:///x', 'javascript:alert(1)', 'data:text/html,x', 'not a url', '//example.com', 'http://']) {
      expect(validPageUrl(u), u).toBe(false);
    }
  });
});

const result = (layers: number, finalUrl: string): ImportUrlResult => ({
  slug: 'a',
  rev: 1,
  created: [],
  inverse: [],
  refs: {},
  nodeId: 'N',
  boardId: 'B',
  report: { kind: 'html', layers, autoLayout: 0, texts: 0, images: 0, vectors: 0, dropped: [] },
  page: { url: 'https://x/', finalUrl },
});

describe('importToastTitle', () => {
  it('"Imported N layers from <host>"; singular "layer"; invalid finalUrl → the URL as is', () => {
    expect(importToastTitle(result(3, 'https://example.com/p?q=1'))).toBe('Imported 3 layers from example.com');
    expect(importToastTitle(result(1, 'https://sub.example.com/'))).toBe('Imported 1 layer from sub.example.com');
    expect(importToastTitle(result(2, 'not-a-url'))).toBe('Imported 2 layers from not-a-url');
  });
});

describe('importView', () => {
  it('Auto uses the screen up to a desktop window; a missing size falls back', () => {
    expect(importView('auto', { width: 2560, height: 1440 }, false)).toEqual({ width: 1440, height: 900, colorScheme: 'light' });
    expect(importView('auto', { width: 1366, height: 768 }, true)).toEqual({ width: 1366, height: 768, colorScheme: 'dark' });
    expect(importView('auto', { width: 390, height: 844 }, true)).toEqual({ width: 390, height: 844, colorScheme: 'dark' });
    expect(importView('auto', { width: 0, height: 0 }, false)).toEqual({ width: 1440, height: 900, colorScheme: 'light' });
    expect(importView('tablet', { width: 2560, height: 1440 }, true)).toEqual({ width: 768, screen: 'app', colorScheme: 'dark' });
  });
});

describe('IMPORT_PRESETS', () => {
  it('Auto first, then Desktop 1440 landing, Tablet 768 app, Mobile 375 mobile', () => {
    expect(IMPORT_PRESETS[0].id).toBe('auto');
    expect(IMPORT_PRESETS.slice(1).map((p) => ('width' in p ? [p.id, p.width, p.screen] : [p.id]))).toEqual([
      ['desktop', 1440, 'landing'],
      ['tablet', 768, 'app'],
      ['mobile', 375, 'mobile'],
    ]);
  });
});
