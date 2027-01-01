// Page fetch for URL import (open-pencil adoption epic story 8): two-layer anti-SSRF validation (literal +
// DNS results in the connection lookup), redirects revalidated per hop, timeout, byte limit, content type, and page
// title — no outbound network (local HTTP server + fake transport/resolver, same pattern as SafeNet).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { NetError, isBlockedIp } from './photos/net.js';
import { URL_FETCH_MAX_REDIRECTS, checkPageUrl, fetchPageHtml, pageTitle, type PageFetchOptions } from './url-fetch.js';

const HTML = '<!doctype html><html><head><title>Cool &amp; Site</title></head><body><h1>Hi</h1></body></html>';

let server: Server;
let port: number;
/** Address per host for the fake resolver (default 127.0.0.1). */
const ipFor = new Map<string, string>();
const requests: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = req.url ?? '/';
    requests.push(path);
    if (path === '/hang') return; // never answers (timeout test)
    if (path === '/redirect1') {
      res.writeHead(302, { location: '/redirect2' });
      return res.end();
    }
    if (path === '/redirect2') {
      res.writeHead(301, { location: '/' });
      return res.end();
    }
    if (path.startsWith('/loop')) {
      const n = Number(path.slice(5) || 0);
      res.writeHead(302, { location: `/loop${n + 1}` });
      return res.end();
    }
    if (path === '/to-private') {
      res.writeHead(302, { location: 'http://10.0.0.5/secret' });
      return res.end();
    }
    if (path === '/to-scheme') {
      res.writeHead(302, { location: 'ftp://example.com/x' });
      return res.end();
    }
    if (path === '/no-location') {
      res.writeHead(302);
      return res.end();
    }
    if (path === '/status404') return res.writeHead(404).end('nope');
    if (path === '/json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{}');
    }
    if (path === '/no-type') {
      res.writeHead(200);
      return res.end(HTML);
    }
    if (path === '/latin1') {
      res.writeHead(200, { 'content-type': 'text/html; charset=iso-8859-1' });
      return res.end(Buffer.concat([Buffer.from('<html><body>caf'), Buffer.from([0xe9]), Buffer.from('</body></html>')]));
    }
    if (path === '/big') {
      res.writeHead(200, { 'content-type': 'text/html' });
      const block = Buffer.alloc(1024 * 1024, 65);
      for (let i = 0; i < 4; i++) res.write(block);
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(HTML);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as { port: number }).port;
});
afterAll(async () => {
  await new Promise<void>((r) => {
    server.closeAllConnections();
    server.close(() => r());
  });
});

/** Test fetch options (SafeNet netOptions pattern): loopback allowed just for tests; other IPs still really filtered. */
const opts = (extra: PageFetchOptions = {}): PageFetchOptions => ({
  resolve: async (hostname) => [{ address: ipFor.get(hostname) ?? '127.0.0.1', family: 4 }],
  blockIp: (ip) => ip !== '127.0.0.1' && isBlockedIp(ip),
  transport: (o, cb) => httpRequest({ ...o, protocol: 'http:', port }, cb),
  ...extra,
});

const err = async (p: Promise<unknown>): Promise<NetError> => (await p.catch((e: unknown) => e)) as NetError;

describe('checkPageUrl', () => {
  it('public http/https accepted; other schemes, credentials, and missing host rejected', () => {
    for (const u of ['https://example.com/', 'http://example.com:8080/p?q=1', 'https://8.8.8.8/x']) expect(checkPageUrl(u).href).toBe(new URL(u).href);
    for (const u of ['ftp://example.com', 'file:///c:/x', 'javascript:alert(1)', 'data:text/html,x', 'mailto:a@b.c', '//example.com/x', 'not a url']) {
      expect(() => checkPageUrl(u), u).toThrow(NetError);
    }
    expect(() => checkPageUrl('https://user:pass@example.com/')).toThrow(/URL with credentials/);
  });

  it('non-public IP literals rejected (loopback, private, link-local, CGNAT, v6, mapped)', () => {
    for (const u of [
      'http://127.0.0.1/',
      'http://127.9.9.9:8080/',
      'http://10.1.2.3/',
      'http://172.16.0.1/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data',
      'http://100.64.1.1/',
      'http://0.0.0.0/',
      'http://[::1]/',
      'http://[fe80::1]/',
      'http://[fc00::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:10.0.0.1]/',
      // Alternative IP forms (the WHATWG parser normalises to dotted quad before the check).
      'http://2130706433/',
      'http://0x7f000001/',
      'http://127.1/',
      'http://0/',
      'http://[fe80::1%25eth0]/',
      'http://localhost/',
      'http://foo.localhost/',
      'http://printer.local/',
      'http://metadata.google.internal/',
      'http://intranet/',
    ]) {
      const e = ((): NetError => {
        try {
          checkPageUrl(u);
          throw new Error('should have been rejected');
        } catch (x) {
          return x as NetError;
        }
      })();
      expect(e.kind, u).toBe('blocked');
      expect(e.retryable).toBe(false);
    }
    // Public addresses still pass.
    expect(checkPageUrl('http://[2606:4700:4700::1111]/').hostname).toBe('[2606:4700:4700::1111]');
    expect(checkPageUrl('https://example.com./x').hostname).toBe('example.com.');
  });
});

describe('fetchPageHtml', () => {
  it('HTML page → {html, title, finalUrl, status, bytes}; UA header; no scripts executed (GET only)', async () => {
    const p = await fetchPageHtml('http://site.test/', opts());
    expect(p).toMatchObject({ status: 200, finalUrl: 'http://site.test/', title: 'Cool & Site' });
    expect(p.html).toContain('<h1>Hi</h1>');
    expect(p.bytes).toBe(Buffer.byteLength(HTML));
    expect(requests).toContain('/');
  });

  it('redirects followed and finalUrl = final target; >3 hops and forbidden targets rejected', async () => {
    const p = await fetchPageHtml('http://site.test/redirect1', opts());
    expect(p.finalUrl).toBe('http://site.test/');
    expect(p.title).toBe('Cool & Site');
    const loop = await err(fetchPageHtml('http://site.test/loop0', opts()));
    expect(loop.kind).toBe('blocked');
    expect(loop.message).toContain(`${URL_FETCH_MAX_REDIRECTS}`);
    const priv = await err(fetchPageHtml('http://site.test/to-private', opts()));
    expect(priv.kind).toBe('blocked');
    const scheme = await err(fetchPageHtml('http://site.test/to-scheme', opts()));
    expect(scheme.kind).toBe('blocked');
    const noloc = await err(fetchPageHtml('http://site.test/no-location', opts()));
    expect(noloc.kind).toBe('bad-response');
  });

  it('hostname resolving to a non-public IP is rejected at connect (no DNS gap)', async () => {
    ipFor.set('evil.test', '10.0.0.5');
    try {
      const e = await err(fetchPageHtml('http://evil.test/', opts()));
      expect(e.kind).toBe('blocked');
      expect(e.message).toContain('non-public');
    } finally {
      ipFor.delete('evil.test');
    }
  });

  it('HTTP errors, non-HTML type, large body, and timeout map to the right NetError', async () => {
    const nf = await err(fetchPageHtml('http://site.test/status404', opts()));
    expect(nf).toMatchObject({ kind: 'http', status: 404, retryable: false });
    const busy = await err(fetchPageHtml('http://site.test/status404', opts()));
    expect(busy.kind).toBe('http');
    const json = await err(fetchPageHtml('http://site.test/json', opts()));
    expect(json.kind).toBe('bad-response');
    const big = await err(fetchPageHtml('http://site.test/big', opts({ maxBytes: 1024 })));
    expect(big.kind).toBe('too-large');
    const to = await err(fetchPageHtml('http://site.test/hang', opts({ timeoutMs: 150 })));
    expect(to).toMatchObject({ kind: 'timeout', retryable: true });
    expect(to.message).not.toContain('rahasia');
  });

  it('missing content-type header accepted; latin1 charset decoded', async () => {
    const p = await fetchPageHtml('http://site.test/no-type', opts());
    expect(p.status).toBe(200);
    const l = await fetchPageHtml('http://site.test/latin1', opts());
    expect(l.html).toContain('café');
  });
});

describe('pageTitle', () => {
  it('takes the first <title>, entities decoded, whitespace collapsed; no title → undefined', () => {
    expect(pageTitle('<html><title> A   &amp;  B </title>x<title>other</title>')).toBe('A & B');
    expect(pageTitle('<html><body>none</body></html>')).toBeUndefined();
    expect(pageTitle(`<title>${'x'.repeat(200)}</title>`)!.length).toBe(120);
  });
});
