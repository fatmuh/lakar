// Cloud workspace token (AD-C3) in DaemonClient: the Authorization header is only sent when the `token` option is set.
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DaemonClient } from './client.js';

let url: string;
const seen: IncomingHttpHeaders[] = [];
const server = createServer((req, res) => {
  seen.push(req.headers);
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, data: { version: 'x' } }));
});

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('DaemonClient token workspace', () => {
  it('sends Authorization: Bearer on GET when a token is given', async () => {
    seen.length = 0;
    await new DaemonClient(url, { token: 'workspace-token-1234567890' }).status();
    expect(seen[0]?.authorization).toBe('Bearer workspace-token-1234567890');
  });

  it('sends no Authorization header without a token (local lakard unchanged)', async () => {
    seen.length = 0;
    await new DaemonClient(url).status();
    expect(seen[0]?.authorization).toBeUndefined();
  });
});
