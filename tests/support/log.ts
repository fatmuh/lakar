// Diagnostic test logging (latency, sample output). Silent by default; `LAKAR_TEST_LOG=1` shows it.
export function testLog(...args: unknown[]): void {
  if (process.env.LAKAR_TEST_LOG) console.log(...args);
}
