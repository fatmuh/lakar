// Deterministic PRNG seeded by a string (@lakar/sync protocol replay contract). 32-bit FNV-1a over the
// UTF-16 code units of the seed becomes the initial mulberry32 state. Pure, no crypto or IO,
// because schema is used by the viewer, which must not depend on @lakar/core.
//
// Contract: the same seed gives the same sequence of numbers in [0,1) on every machine. The sync server
// transacts ops once with this PRNG; broadcast receivers MUST replay the ops with the seed that is
// sent along (ServerOps.seed) so the IDs minted by IdAllocator are identical on all peers.
// Not for cryptography; mulberry32 quality is enough for picking node IDs.
export function seededRandom(seed: string): () => number {
  // 32-bit FNV-1a: offset basis, then xor+multiply per code unit.
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  let state = h | 0;
  return () => {
    // mulberry32
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}
