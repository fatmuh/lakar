/** Id 8 karakter `[A-Za-z0-9]` untuk objek yang dibuat viewer (bentuk sama dengan id node). */
export function newId(): string {
  const a = new Uint32Array(3);
  crypto.getRandomValues(a);
  const s = [...a].map((n) => n.toString(36)).join('');
  return (s.replace(/[^A-Za-z0-9]/g, '') + '00000000').slice(0, 8);
}
