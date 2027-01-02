// Rows that run on for ever (logos, cards, words): one steady move whose content comes round again.
import type { Track } from './record';

/** How far a row moves until its repeated content covers the start again, along its longer way. */
export function repeatOf(el: Element, axis: 0 | 1): number | undefined {
  let row: Element = el;
  while (row.children.length === 1) row = row.children[0]!;
  const list = [...row.children].filter((k): k is HTMLElement => k instanceof HTMLElement).slice(0, 300);
  if (list.length < 2) return undefined;
  const picture = (e: Element) => e.getAttribute('src') ?? e.getAttribute('href') ?? e.getAttribute('d') ?? '';
  const look = list.map((k) => `${k.offsetWidth} ${k.offsetHeight} ${k.textContent} ${[...k.querySelectorAll('img, use, path')].slice(0, 12).map(picture).join(' ')} ${getComputedStyle(k).backgroundImage}`);
  for (let n = 1; n <= list.length / 2; n++) {
    if (!look.every((s, i) => i < n || s === look[i - n])) continue;
    const by = axis ? list[n]!.offsetTop - list[0]!.offsetTop : list[n]!.offsetLeft - list[0]!.offsetLeft;
    return Math.abs(by) > 8 ? Math.abs(by) : undefined;
  }
  return undefined;
}

const placeOf = (m: string): [number, number] => {
  const n = m.split(' ').map(Number);
  return n.length === 16 ? [n[12]!, n[13]!] : n.length === 6 ? [n[4]!, n[5]!] : [0, 0];
};
/** The last stretch in which a row ran without starting over. */
export function steady<T>(list: readonly T[], at: (m: T) => readonly number[]): readonly T[] {
  let from = 0;
  for (let i = 1; i < list.length; i++) {
    const [a, b] = [at(list[i - 1]!), at(list[i]!)];
    if (Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!) > 200) from = i;
  }
  return list.slice(from);
}
/** Moves with one speed since `since`, for long enough to know it, and has content that repeats. */
export function isStrip({ el, list }: Track, since: number): boolean {
  const end = list.at(-1)!.t;
  const run = steady(list.filter((m) => m.t >= Math.max(since, end - 1500)).map((m) => ({ t: m.t, p: placeOf(m.look.m!) })), (m) => m.p);
  if (run.length < 6) return false;
  const [a, b] = [run[0]!, run.at(-1)!];
  if (b.t - a.t < 500) return false;
  const go = [b.p[0] - a.p[0], b.p[1] - a.p[1]];
  const axis = Math.abs(go[0]!) >= Math.abs(go[1]!) ? 0 : 1;
  if (Math.abs(go[axis]!) < 4) return false;
  if (!run.every((m) => m.p.every((v, k) => Math.abs(v - a.p[k]! - (go[k]! * (m.t - a.t)) / (b.t - a.t)) < 2))) return false;
  return repeatOf(el, axis) !== undefined;
}
