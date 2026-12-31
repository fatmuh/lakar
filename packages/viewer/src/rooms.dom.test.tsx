// Palet peer room (spec-no-orange): seleksi peer harus beda dari seleksi sendiri, yang memakai biru Lakar.
import { expect, it } from 'vitest';
import { PEER_COLORS } from './rooms';

it('warna peer tidak memuat warna Lakar', () => {
  expect(PEER_COLORS).toEqual(['emerald', 'pink', 'violet', 'codex']);
});
