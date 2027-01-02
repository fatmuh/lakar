import { describe, expect, it } from 'vitest';
import { viewerDocHash, viewerDocUrl } from './index.js';

describe('viewer links (AD-C6)', () => {
  it('Viewer hash route: #/d/<slug>', () => {
    expect(viewerDocHash('landing-coffee')).toBe('#/d/landing-coffee');
    expect(viewerDocHash('a b/c')).toBe('#/d/a%20b%2Fc');
  });

  it('full URL: <origin>/#/d/<slug> (cloud viewer at the root), the trailing slash of the origin is removed', () => {
    expect(viewerDocUrl('https://ws.example', 'landing-coffee')).toBe('https://ws.example/#/d/landing-coffee');
    expect(viewerDocUrl('https://ws.example/', 'x')).toBe('https://ws.example/#/d/x');
    expect(viewerDocUrl('https://app.lakar.dev', 'a b')).toBe('https://app.lakar.dev/#/d/a%20b');
    expect(viewerDocUrl('https://ws.example//', 'x')).toBe('https://ws.example/#/d/x');
  });
});
