// Bootstrap v1 of the login bundle (AD-C10): defensive parsing per Matrix row — broken/missing/version/view/required
// field → fails (does not throw); optional values of the wrong type are dropped; dangerous URLs are dropped.
import { describe, expect, it } from 'vitest';
import { BOOTSTRAP_ELEMENT_ID, parseBootstrap, readBootstrap, safeUrl } from './bootstrap';

const ok = (v: unknown) => {
  const r = parseBootstrap(JSON.stringify(v));
  if (!r.ok) throw new Error(`expected ok: ${r.reason}`);
  return r.value;
};
const bad = (text: string | null | undefined) => expect(parseBootstrap(text).ok).toBe(false);

describe('parseBootstrap', () => {
  it('a valid login is read exactly', () => {
    expect(ok({ v: 1, view: 'login', rid: 'r1', csrf: 'c1', clientName: 'Claude', firstParty: false, providers: ['google', 'email'], oauthStart: { google: 'https://api.lakar.dev/api/auth/google?x=1' }, email: 'a@b.co', error: 'Oops.' })).toEqual({
      v: 1,
      view: 'login',
      rid: 'r1',
      csrf: 'c1',
      clientName: 'Claude',
      firstParty: false,
      providers: ['google', 'email'],
      oauthStart: { google: 'https://api.lakar.dev/api/auth/google?x=1' },
      email: 'a@b.co',
      error: 'Oops.',
    });
  });

  it('missing / empty / broken JSON / not an object → fails without throwing', () => {
    bad(null);
    bad(undefined);
    bad('');
    bad('   ');
    bad('{not json');
    bad('[1]');
    bad('"x"');
  });

  it('v ≠ 1 or unknown view → fails', () => {
    bad(JSON.stringify({ v: 2, view: 'login', rid: 'r', csrf: 'c' }));
    bad(JSON.stringify({ view: 'login', rid: 'r', csrf: 'c' }));
    bad(JSON.stringify({ v: 1, view: 'signup', rid: 'r', csrf: 'c' }));
  });

  it('required fields per view: rid/csrf (login/otp/consent/callback), consent, errorPage', () => {
    for (const view of ['login', 'otp', 'callback']) {
      bad(JSON.stringify({ v: 1, view, csrf: 'c' }));
      bad(JSON.stringify({ v: 1, view, rid: 'r' }));
      expect(parseBootstrap(JSON.stringify({ v: 1, view, rid: 'r', csrf: 'c' })).ok).toBe(true);
    }
    bad(JSON.stringify({ v: 1, view: 'consent', rid: 'r', csrf: 'c' }));
    bad(JSON.stringify({ v: 1, view: 'consent', rid: 'r', csrf: 'c', consent: { kind: 'cimd', userEmail: 'a@b.co' } }));
    expect(ok({ v: 1, view: 'consent', rid: 'r', csrf: 'c', consent: { kind: 'dcr', redirectHost: 'x.dev', userEmail: 'a@b.co' } }).consent).toEqual({ kind: 'dcr', redirectHost: 'x.dev', userEmail: 'a@b.co' });
    bad(JSON.stringify({ v: 1, view: 'error' }));
    bad(JSON.stringify({ v: 1, view: 'error', errorPage: { title: 'T' } }));
    expect(ok({ v: 1, view: 'error', errorPage: { title: 'T', detail: 'D' } }).errorPage).toEqual({ title: 'T', detail: 'D' });
  });

  it('optional values of the wrong type are dropped; providers only known values', () => {
    const v = ok({ v: 1, view: 'login', rid: 'r', csrf: 'c', clientName: 5, firstParty: 'yes', providers: ['email', 'apple', 3, 'google', 'email'], email: [], error: {} });
    expect(v).toEqual({ v: 1, view: 'login', rid: 'r', csrf: 'c', providers: ['google', 'email'] });
  });

  it('dangerous URLs in oauthStart / action.href are dropped', () => {
    const v = ok({
      v: 1,
      view: 'login',
      rid: 'r',
      csrf: 'c',
      oauthStart: { google: 'javascript:alert(1)', github: '/api/auth/github?x=1' },
    });
    expect(v.oauthStart).toEqual({ github: '/api/auth/github?x=1' });
    const e = ok({ v: 1, view: 'error', errorPage: { title: 'T', detail: 'D', action: { label: 'Go', href: 'javascript:alert(1)' } } });
    expect(e.errorPage).toEqual({ title: 'T', detail: 'D' });
    const e2 = ok({ v: 1, view: 'error', errorPage: { title: 'T', detail: 'D', action: { label: 'Go', href: 'https://app.lakar.dev/' } } });
    expect(e2.errorPage?.action).toEqual({ label: 'Go', href: 'https://app.lakar.dev/' });
  });

  it('mcp: absolute url + appUrl required; no rid/csrf; invalid value → fails', () => {
    const mcp = { url: 'https://mcp.lakar.dev/mcp', appUrl: 'https://app.lakar.dev' };
    expect(ok({ v: 1, view: 'mcp', mcp })).toEqual({ v: 1, view: 'mcp', mcp });
    // Unknown mcp fields are dropped.
    expect(ok({ v: 1, view: 'mcp', mcp: { ...mcp, extra: 1 } }).mcp).toEqual(mcp);
    const reason = (v: unknown) => {
      const r = parseBootstrap(JSON.stringify(v));
      return r.ok ? 'ok' : r.reason;
    };
    expect(reason({ v: 1, view: 'mcp' })).toBe('mcp view needs mcp');
    expect(reason({ v: 1, view: 'mcp', mcp: 'x' })).toBe('mcp view needs mcp');
    expect(reason({ v: 1, view: 'mcp', mcp: [mcp] })).toBe('mcp view needs mcp');
    for (const url of ['/mcp', 'javascript:alert(1)', '', 'https://x\n', 'mcp.lakar.dev/mcp', 5]) expect(reason({ v: 1, view: 'mcp', mcp: { ...mcp, url } }), String(url)).toBe('mcp view needs mcp');
    expect(reason({ v: 1, view: 'mcp', mcp: { url: mcp.url } })).toBe('mcp view needs mcp');
    expect(reason({ v: 1, view: 'mcp', mcp: { ...mcp, appUrl: 'javascript:x' } })).toBe('mcp view needs mcp');
    // Other views ignore an invalid mcp; a valid mcp is read too (optional).
    expect(ok({ v: 1, view: 'error', errorPage: { title: 'T', detail: 'D' }, mcp: { url: '/mcp', appUrl: '/' } }).mcp).toBeUndefined();
  });

  it('safeUrl: only absolute http(s) or a path with a single /', () => {
    expect(safeUrl('https://a.dev/x')).toBe('https://a.dev/x');
    expect(safeUrl('http://127.0.0.1:8787/x')).toBe('http://127.0.0.1:8787/x');
    expect(safeUrl('/oauth/resume?rid=1')).toBe('/oauth/resume?rid=1');
    for (const u of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,x', '//evil.dev/x', '/\\evil.dev', '/\t/evil.dev', '/\n/evil.dev', '/\r/evil.dev', 'https://a.dev/\n', 'relative/path', '', 5, undefined]) expect(safeUrl(u), String(u)).toBeUndefined();
  });
});

describe('readBootstrap', () => {
  it('reads the #lakar-login-bootstrap element; no element → fails', () => {
    expect(readBootstrap(document).ok).toBe(false);
    const el = document.createElement('script');
    el.type = 'application/json';
    el.id = BOOTSTRAP_ELEMENT_ID;
    el.textContent = JSON.stringify({ v: 1, view: 'error', errorPage: { title: 'T', detail: 'D' } });
    document.head.append(el);
    try {
      expect(readBootstrap(document)).toEqual({ ok: true, value: { v: 1, view: 'error', errorPage: { title: 'T', detail: 'D' } } });
    } finally {
      el.remove();
    }
  });
});
