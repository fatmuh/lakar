// Per-document ID allocator (AD-3). No IO.
import type { AnyNode, LakarDocument as Doc } from '@lakar/schema';
import { host } from './host.js';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Random source 0..1 (injected in tests). Default: global Web Crypto, without IO imports. */
export type RandomSource = () => number;
const cryptoRandom: RandomSource = () => {
  const buf = new Uint32Array(1);
  host.crypto.getRandomValues(buf);
  return buf[0]! / 0x1_0000_0000;
};

/** Allocator of 8 character `[A-Za-z0-9]` IDs, unique per document. */
export class IdAllocator {
  readonly #used = new Set<string>();
  readonly #random: RandomSource;
  constructor(existing: Iterable<string> = [], random: RandomSource = cryptoRandom) {
    for (const id of existing) this.#used.add(id);
    this.#random = random;
  }
  next(): string {
    for (let attempt = 0; attempt < 1000; attempt++) {
      let id = '';
      for (let i = 0; i < 8; i++) id += ALPHABET[Math.floor(this.#random() * ALPHABET.length)];
      if (!this.#used.has(id)) {
        this.#used.add(id);
        return id;
      }
    }
    throw new Error('IdAllocator: no unique ID after 1000 attempts');
  }
  /** Marks `id` as used (an ID re-inserted by `insert`); `next()` will not return it. */
  reserve(id: string): void {
    this.#used.add(id);
  }
  static forDocument(doc: Doc, random?: RandomSource): IdAllocator {
    return new IdAllocator(collectIds(doc), random);
  }
}

export function collectIds(doc: Doc): string[] {
  const ids = [doc.id];
  const walk = (n: AnyNode) => {
    ids.push(n.id);
    if ('children' in n) n.children.forEach(walk);
    // Instance slot content (AD-12) is stored nodes with their own IDs.
    if (n.type === 'instance') for (const list of Object.values(n.slots ?? {})) list.forEach(walk);
  };
  for (const p of doc.pages) {
    ids.push(p.id);
    p.children.forEach(walk);
  }
  // Comment thread IDs (v10) share the namespace, so they are never allocated to a new node/thread.
  for (const t of doc.comments ?? []) ids.push(t.id);
  for (const p of doc.codePrototypes ?? []) ids.push(p.id);
  return ids;
}
