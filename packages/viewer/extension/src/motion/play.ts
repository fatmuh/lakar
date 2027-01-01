// The whole recording in order, within a time limit: opening, scrolling down and back, hover, pointer.
import { playHovers, playPointer, readHovers, type HoverResult } from './hover';
import { now, type Recording } from './record';

/** `part` = only this element: what runs by itself, hover and pointer, without scrolling the page. */
export async function playAll(rec: Recording, budget: number, part?: Element): Promise<HoverResult> {
  const end = now() + budget;
  await rec.record(budget, part);
  const left = () => Math.max(0, end - now());
  const hovers = readHovers(rec, now() + left() * 0.35, part);
  await playHovers(rec, now() + left() * 0.5, part);
  await playPointer(rec, now() + left() * 0.7, part);
  if (!part) await rec.top();
  rec.stop();
  return hovers;
}
