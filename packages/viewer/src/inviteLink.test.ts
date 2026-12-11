import { describe, expect, it } from 'vitest';
import { appDeepLink, nameSlug, parseInvite, parseJoinInput, servedByWebApp, webJoinLink } from './inviteLink.ts';

const TOKEN = 'q8R_2xYz-9AbCdEfGhIjKlMnOpQrStUv';

describe('webJoinLink', () => {
  it('room Lakar Cloud → https://app.lakar.dev/r/<nama>#t=<token> (token di fragment)', () => {
    expect(webJoinLink('wss://sync.lakar.dev', TOKEN, 'My Landing Page')).toBe(`https://app.lakar.dev/r/My-Landing-Page#t=${TOKEN}`);
    // Skema http(s)/ws(s) sama-sama dilayani; tanpa nama → path kosong.
    expect(webJoinLink('https://sync.lakar.dev', TOKEN)).toBe(`https://app.lakar.dev/r/#t=${TOKEN}`);
  });
  it('server self-host tidak punya web client → undefined', () => {
    expect(webJoinLink('wss://sync.example.com', TOKEN, 'X')).toBeUndefined();
    expect(webJoinLink('not a url', TOKEN)).toBeUndefined();
    expect(servedByWebApp('http://127.0.0.1:7575')).toBe(false);
  });
  it('nama → segmen path aman (aksen, simbol, panjang)', () => {
    expect(nameSlug('Café — Dashboard v2!')).toBe('Cafe-Dashboard-v2');
    expect(nameSlug('   ')).toBeUndefined();
    expect(nameSlug('日本')).toBeUndefined();
    expect(nameSlug('a'.repeat(100))!.length).toBe(60);
  });
});

describe('parseInvite', () => {
  it('link web bolak-balik (nama dari path, server bawaan)', () => {
    expect(parseInvite(webJoinLink('wss://sync.lakar.dev', TOKEN, 'My Landing Page')!)).toEqual({ server: 'wss://sync.lakar.dev', token: TOKEN, name: 'My Landing Page' });
    expect(parseInvite(`https://app.lakar.dev/r#t=${TOKEN}`)).toEqual({ server: 'wss://sync.lakar.dev', token: TOKEN });
  });
  it('link web dengan server eksplisit `s=`', () => {
    const link = `https://app.lakar.dev/r/x#t=${TOKEN}&s=${encodeURIComponent('wss://sync.other.dev')}`;
    expect(parseInvite(link)).toEqual({ server: 'wss://sync.other.dev', token: TOKEN, name: 'x' });
  });
  it('link lama /app/#/join dan deep link lakar://join', () => {
    expect(parseInvite(`http://127.0.0.1:7466/app/#/join?server=${encodeURIComponent('wss://sync.lakar.dev')}&token=${TOKEN}`)).toEqual({ server: 'wss://sync.lakar.dev', token: TOKEN });
    expect(parseInvite(appDeepLink('wss://sync.lakar.dev', TOKEN))).toEqual({ server: 'wss://sync.lakar.dev', token: TOKEN });
  });
  it('menolak link tidak valid', () => {
    for (const bad of [
      '',
      'hello',
      `https://app.lakar.dev/r/x?t=${TOKEN}`, // token di query, bukan fragment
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
  it('query ter-encode', () => {
    expect(appDeepLink('wss://sync.lakar.dev', TOKEN)).toBe(`lakar://join?server=wss%3A%2F%2Fsync.lakar.dev&token=${TOKEN}`);
  });
  it('nama file opsional ikut sebagai judul room, dan terbaca balik', () => {
    const link = appDeepLink('wss://sync.lakar.dev', TOKEN, ' Rimbun Kopi ');
    expect(link).toBe(`lakar://join?server=wss%3A%2F%2Fsync.lakar.dev&token=${TOKEN}&name=Rimbun+Kopi`);
    expect(parseInvite(link)).toEqual({ server: 'wss://sync.lakar.dev', token: TOKEN, name: 'Rimbun Kopi' });
    expect(appDeepLink('wss://sync.lakar.dev', TOKEN, '   ')).not.toContain('name=');
  });
});

describe('parseJoinInput', () => {
  it('link undangan apa pun atau token polos (server default)', () => {
    expect(parseJoinInput(`https://app.lakar.dev/r/Rimbun-Kopi#t=${TOKEN}`)).toEqual({ server: 'wss://sync.lakar.dev', token: TOKEN, name: 'Rimbun Kopi' });
    expect(parseJoinInput(`  ${TOKEN}  `)).toEqual({ server: 'wss://sync.lakar.dev', token: TOKEN });
    expect(parseJoinInput(`http://127.0.0.1:7466/app/#/join?server=wss%3A%2F%2Fsync.example.com&token=${TOKEN}`)).toEqual({ server: 'wss://sync.example.com', token: TOKEN });
    expect(parseJoinInput('bukan link')).toBeUndefined();
    expect(parseJoinInput('')).toBeUndefined();
  });
});
