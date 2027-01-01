import { describe, expect, it } from 'vitest';
import { appDeepLink, nameSlug, parseInvite, parseJoinInput, servedByWebApp, webJoinLink } from './inviteLink.ts';

const TOKEN = 'q8R_2xYz-9AbCdEfGhIjKlMnOpQrStUv';

describe('webJoinLink', () => {
  it('Lakar Cloud room → https://app.lakar.dev/r/<name>#t=<token> (token in the fragment)', () => {
    expect(webJoinLink('wss://sync.lakar.dev', TOKEN, 'My Landing Page')).toBe(`https://app.lakar.dev/r/My-Landing-Page#t=${TOKEN}`);
    // http(s)/ws(s) schemes are both served; no name → empty path.
    expect(webJoinLink('https://sync.lakar.dev', TOKEN)).toBe(`https://app.lakar.dev/r/#t=${TOKEN}`);
  });
  it('a self-hosted server has no web client → undefined', () => {
    expect(webJoinLink('wss://sync.example.com', TOKEN, 'X')).toBeUndefined();
    expect(webJoinLink('not a url', TOKEN)).toBeUndefined();
    expect(servedByWebApp('http://127.0.0.1:7575')).toBe(false);
  });
  it('name → safe path segment (accents, symbols, length)', () => {
    expect(nameSlug('Café — Dashboard v2!')).toBe('Cafe-Dashboard-v2');
    expect(nameSlug('   ')).toBeUndefined();
    expect(nameSlug('日本')).toBeUndefined();
    expect(nameSlug('a'.repeat(100))!.length).toBe(60);
  });
});

describe('parseInvite', () => {
  it('web link round trip (name from the path, default server)', () => {
    expect(parseInvite(webJoinLink('wss://sync.lakar.dev', TOKEN, 'My Landing Page')!)).toEqual({ server: 'wss://sync.lakar.dev', token: TOKEN, name: 'My Landing Page' });
    expect(parseInvite(`https://app.lakar.dev/r#t=${TOKEN}`)).toEqual({ server: 'wss://sync.lakar.dev', token: TOKEN });
  });
  it('web link with an explicit server `s=`', () => {
    const link = `https://app.lakar.dev/r/x#t=${TOKEN}&s=${encodeURIComponent('wss://sync.other.dev')}`;
    expect(parseInvite(link)).toEqual({ server: 'wss://sync.other.dev', token: TOKEN, name: 'x' });
  });
  it('old link /app/#/join and deep link lakar://join', () => {
    expect(parseInvite(`http://127.0.0.1:7466/app/#/join?server=${encodeURIComponent('wss://sync.lakar.dev')}&token=${TOKEN}`)).toEqual({ server: 'wss://sync.lakar.dev', token: TOKEN });
    expect(parseInvite(appDeepLink('wss://sync.lakar.dev', TOKEN))).toEqual({ server: 'wss://sync.lakar.dev', token: TOKEN });
  });
  it('rejects invalid links', () => {
    for (const bad of [
      '',
      'hello',
      `https://app.lakar.dev/r/x?t=${TOKEN}`, // token in the query, not the fragment
      'https://app.lakar.dev/r/x#t=',
      'https://app.lakar.dev/r/x#t=bad token!',
      `https://app.lakar.dev/other#t=${TOKEN}`,
      `https://app.lakar.dev/r/x#t=${TOKEN}&s=ftp://evil`,
      `https://app.lakar.dev/r/x#t=${TOKEN}&s=${encodeURIComponent('wss://u:p@evil.dev')}`,
      `https://app.lakar.dev/r/x#t=${TOKEN}&s=${encodeURIComponent('wss://evil.dev/path')}`,
      `lakar://open?server=wss://sync.lakar.dev&token=${TOKEN}`,
      `lakar://join?token=${TOKEN}`,
      `javascript:alert(1)#t=${TOKEN}`,
    ]) {
      expect(parseInvite(bad), bad).toBeUndefined();
    }
  });
});

describe('appDeepLink', () => {
  it('encoded query', () => {
    expect(appDeepLink('wss://sync.lakar.dev', TOKEN)).toBe(`lakar://join?server=wss%3A%2F%2Fsync.lakar.dev&token=${TOKEN}`);
  });
  it('an optional file name comes along as the room title and reads back', () => {
    const link = appDeepLink('wss://sync.lakar.dev', TOKEN, ' Shady Coffee ');
    expect(link).toBe(`lakar://join?server=wss%3A%2F%2Fsync.lakar.dev&token=${TOKEN}&name=Shady+Coffee`);
    expect(parseInvite(link)).toEqual({ server: 'wss://sync.lakar.dev', token: TOKEN, name: 'Shady Coffee' });
    expect(appDeepLink('wss://sync.lakar.dev', TOKEN, '   ')).not.toContain('name=');
  });
});

describe('parseJoinInput', () => {
  it('any invite link or bare token (default server)', () => {
    expect(parseJoinInput(`https://app.lakar.dev/r/Shady-Coffee#t=${TOKEN}`)).toEqual({ server: 'wss://sync.lakar.dev', token: TOKEN, name: 'Shady Coffee' });
    expect(parseJoinInput(`  ${TOKEN}  `)).toEqual({ server: 'wss://sync.lakar.dev', token: TOKEN });
    expect(parseJoinInput(`http://127.0.0.1:7466/app/#/join?server=wss%3A%2F%2Fsync.example.com&token=${TOKEN}`)).toEqual({ server: 'wss://sync.example.com', token: TOKEN });
    expect(parseJoinInput('not a link')).toBeUndefined();
    expect(parseJoinInput('')).toBeUndefined();
  });
});
