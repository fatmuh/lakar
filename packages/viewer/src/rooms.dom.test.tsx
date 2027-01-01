// Room peer palette (spec-no-orange): a peer selection must differ from your own, which uses Lakar blue.
import { expect, it } from 'vitest';
import { PEER_COLORS } from './rooms';

it('peer colours do not include the Lakar colour', () => {
  expect(PEER_COLORS).toEqual(['emerald', 'pink', 'violet', 'codex']);
});
