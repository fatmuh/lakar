// Shared bench CLI helpers (pen.dev, Lakar, rounds): stderr log, preflight Abort, series timestamp, canonical JSON, sleep.

/** A preflight/harness failure that stops the command with exit 1 (not a crash). */
export class Abort extends Error {}

export const log = (m: string): void => {
  process.stderr.write(`bench: ${m}\n`);
};

/** `20261117T231042Z` from a date (UTC, no milliseconds). */
export function stamp(d = new Date()): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

/** JSON with sorted object keys (for comparing configurations). */
export function canonical(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonical).join(',')}]`;
  if (x && typeof x === 'object')
    return `{${Object.keys(x)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((x as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(x);
}

/** Pause for `ms` milliseconds (one helper for every retry wait in the harness). */
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
