import { describe, expect, it } from 'vitest';
import { authorName } from './comments.js';

describe('authorName', () => {
  it('shows the account name stored on the message, so peers in a room are told apart', () => {
    expect(authorName({ kind: 'user', name: 'Dewi' })).toBe('Dewi');
    expect(authorName({ kind: 'user', name: 'You' })).toBe('You');
  });

  it('labels agents by harness', () => {
    expect(authorName({ kind: 'agent', name: 'claude-code' })).toBe('Claude Code');
  });
});
