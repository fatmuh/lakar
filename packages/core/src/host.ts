// core is compiled without the DOM lib or @types/node; standard global APIs (Web Crypto, structuredClone)
// are reached through these minimal types, not by importing IO modules.
export const host = globalThis as unknown as {
  structuredClone<T>(v: T): T;
  crypto: { getRandomValues(a: Uint32Array): Uint32Array };
};
