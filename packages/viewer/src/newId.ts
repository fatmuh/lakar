/** 8-character `[A-Za-z0-9]` id for objects created by the viewer (same form as node ids). */
export function newId(): string {
  const a = new Uint32Array(3);
  crypto.getRandomValues(a);
  const s = [...a].map((n) => n.toString(36)).join('');
  return (s.replace(/[^A-Za-z0-9]/g, '') + '00000000').slice(0, 8);
}
