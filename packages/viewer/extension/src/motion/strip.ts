// Rows that run on for ever (logos, cards, words): one steady move whose content comes round again.
import type { Track } from './record';
import { readLook } from './style';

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

/** A row of things of which each jumps ahead by the length of the whole row once it has left the window. */
export type Ring = { /** Length of the row, the last gap included. */ by: number; items: { el: HTMLElement; /** Where it is now, from the start of the window the row runs in, and its end. */ from: number; to: number }[]; room: number; /** Some have jumped already. */ turned: boolean };
export function ringOf(el: Element, axis: 0 | 1): Ring | undefined {
  let row: Element = el;
  while (row.children.length === 1) row = row.children[0]!;
  const list = [...row.children].filter((k): k is HTMLElement => k instanceof HTMLElement && k.offsetWidth > 0 && k.offsetHeight > 0);
  if (list.length < 2 || list.length > 200) return undefined;
  const begin = (k: HTMLElement) => (axis ? k.offsetTop : k.offsetLeft), long = (k: HTMLElement) => (axis ? k.offsetHeight : k.offsetWidth);
  const gaps = list.slice(1).map((k, i) => begin(k) - begin(list[i]!) - long(list[i]!));
  if (Math.min(...gaps) < -1 || Math.max(...gaps) - Math.min(...gaps) > 1.5) return undefined;
  const last = list.at(-1)!;
  const by = begin(last) + long(last) - begin(list[0]!) + gaps[0]!;
  let cut = el.parentElement;
  while (cut && cut !== document.body && getComputedStyle(cut)[axis ? 'overflowY' : 'overflowX'] === 'visible') cut = cut.parentElement;
  const whole = !cut || cut === document.body;
  const r = cut?.getBoundingClientRect();
  const start = whole ? 0 : axis ? r!.top : r!.left, room = whole ? (axis ? innerHeight : innerWidth) : axis ? r!.height : r!.width;
  if (by <= room) return undefined;
  const moved = list.map((k) => placeOf(readLook(k).m!)[axis]);
  // Each stands where it was laid out, or one length of the row further.
  if (!moved.every((v) => Math.abs(v) < 1.5 || Math.abs(Math.abs(v) - by) < 1.5)) return undefined;
  const items = list.map((k) => {
    const b = k.getBoundingClientRect();
    return { el: k, from: (axis ? b.top : b.left) - start, to: (axis ? b.bottom : b.right) - start };
  });
  return { by, items, room, turned: moved.some((v) => Math.abs(v) > 1.5) };
}

/**
 * When each thing of a ring jumps, as a part of the lap: as it leaves the window or, when it is out of sight already,
 * halfway to where it is needed at the other side. undefined = the row does not look like one.
 */
export function turnsOf({ items, by, room }: Pick<Ring, 'by' | 'room'> & { items: readonly { from: number; to: number }[] }, go: number): number[] | undefined {
  const out: number[] = [];
  for (const i of items) {
    const gone = go < 0 ? i.to : room - i.from;
    const needed = go < 0 ? i.from + by - room : by - i.to;
    if (gone > by + 2 || (gone < 0 && needed < -2)) return undefined;
    const way = gone >= 0 ? gone : needed / 2;
    out.push(Math.round(Math.min(0.9999, Math.max(1e-5, way / by)) * 1e6) / 1e6);
  }
  return out;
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
  // Without repeated content it has to run for longer before it is believed.
  return repeatOf(el, axis) !== undefined || (b.t - a.t > 1200 && ringOf(el, axis) !== undefined);
}
