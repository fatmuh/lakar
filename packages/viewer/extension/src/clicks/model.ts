// What a control does, worked out from where its clicks led (plan-import-clicks). Pure: states are numbers, 0 is the page
// as it was read.

/** From which state a click led to which. */
export type Moves = ReadonlyMap<number, number>;
export type Act =
  | { step: 'next' | 'previous' }
  /** `back`: where the same control goes once `to` shows. */
  | { to: number; back?: number };

/** What one control does, or nothing when its clicks follow no rule a switch can follow. */
export function actOf(moves: Moves, states: number): Act | undefined {
  // A click that changes nothing is not a move; it only tells that the control stops there.
  const all = [...moves].filter(([from, to]) => from !== to);
  if (!all.length) return undefined;
  const targets = new Set(all.map(([, to]) => to));
  const stays = [...moves].filter(([from, to]) => from === to).map(([from]) => from);
  if (targets.size === 1) {
    const to = all[0]![1];
    if (stays.every((s) => s === to)) {
      // One step that was seen only once can be either: where there are just two states, `to` says the same.
      return { to };
    }
  }
  // There and back again.
  if (states === 2) return { step: 'next' };
  const by = (d: number) => all.every(([from, to]) => to === (from + d + states) % states) && stays.every((s) => s === (d > 0 ? states - 1 : 0));
  if (by(1)) return { step: 'next' };
  if (by(-1)) return { step: 'previous' };
  // Opens its own state from anywhere, and closes it again. The first state is its own only when other states show that.
  for (const own of [...targets].sort((a, b) => b - a)) {
    const back = moves.get(own);
    if (back !== undefined && back !== own && all.every(([from, to]) => to === own || from === own)) return { to: own, back };
  }
  return undefined;
}

/** Whether the states come round: the last one leads back to the first. */
export const comesRound = (moves: Moves, states: number): boolean => moves.get(states - 1) === 0;

/** Names for the states of a switch, all different and at most `max` letters. */
export function unique(names: readonly string[], max = 60): string[] {
  const seen = new Set<string>();
  return names.map((raw, i) => {
    const base = raw.replace(/\s+/g, ' ').trim().slice(0, max).trim() || `State ${i + 1}`;
    let name = base;
    for (let n = 2; seen.has(name.toLowerCase()); n++) name = `${base.slice(0, max - 4)} ${n}`;
    seen.add(name.toLowerCase());
    return name;
  });
}

/**
 * Time between changes that come by themselves, ms; nothing when there was only one or they do not come evenly.
 * `at`: when each change began.
 */
export function everyMs(at: readonly number[]): number | undefined {
  const gaps = at.slice(1).map((t, i) => t - at[i]!);
  if (!gaps.length) return undefined;
  const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  if (mean < 500 || mean > 60_000 || gaps.some((g) => Math.abs(g - mean) > Math.max(250, mean * 0.25))) return undefined;
  return Math.round(mean / 100) * 100;
}
