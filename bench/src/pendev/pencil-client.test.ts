import { describe, expect, it } from 'vitest';
import type { Transport } from '@modelcontextprotocol/client';
import { PencilClient, type StdioServerConfig } from './pencil-client.js';

const CFG: StdioServerConfig = { type: 'stdio', command: '/nonexistent/pencil-mcp', args: [], env: {} };

describe('PencilClient.connect', () => {
  it('the transport fails to start → it is closed, the original error is thrown again', async () => {
    let closed = 0;
    const fake: Transport = {
      start: async () => {
        throw new Error('spawn pencil failed');
      },
      send: async () => {},
      close: async () => {
        closed++;
      },
    };
    await expect(PencilClient.connect(CFG, () => fake)).rejects.toThrow('spawn pencil failed');
    expect(closed).toBeGreaterThanOrEqual(1);
  });

  it('the command does not exist (real stdio transport) → connect rejects without hanging', async () => {
    await expect(PencilClient.connect(CFG)).rejects.toThrow();
  });
});
