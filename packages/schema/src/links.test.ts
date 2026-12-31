import { describe, expect, it } from 'vitest';
import { viewerDocHash, viewerDocUrl } from './index.js';

describe('link viewer (AD-C6)', () => {
  it('hash route Viewer: #/d/<slug>', () => {
    expect(viewerDocHash('landing-kopi')).toBe('#/d/landing-kopi');
    expect(viewerDocHash('a b/c')).toBe('#/d/a%20b%2Fc');
  });

  it('URL lengkap: <origin>/app/#/d/<slug>, garis miring akhir origin dibuang', () => {
    expect(viewerDocUrl('https://ws.example', 'landing-kopi')).toBe('https://ws.example/app/#/d/landing-kopi');
    expect(viewerDocUrl('https://ws.example/', 'x')).toBe('https://ws.example/app/#/d/x');
    expect(viewerDocUrl('http://127.0.0.1:7466', 'x')).toBe('http://127.0.0.1:7466/app/#/d/x');
  });
});
