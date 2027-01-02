// The whole recording in order, within a time limit: opening, scrolling down and back, hover, pointer.
import { playHovers, playPointer, readHovers, type HoverResult } from './hover';
import { now, type Recording } from './record';

/** `part` = only this element: what runs by itself, hover and pointer, without scrolling the page. */
export async function playAll(rec: Recording, budget: number, part?: Element): Promise<HoverResult> {
  const end = now() + budget;
  await rec.record(budget, part);
  const left = () => Math.max(0, end - now());
  const hovers = readHovers(rec, now() + left() * 0.35, part);
  rec.log(`hover rules ${hovers.changes.length}`);
  // Following the pointer takes about a second for each thing that does.
  await playHovers(rec, now() + Math.max(left() * 0.5, left() - 1500 * (1 + Math.min(4, rec.marks.move.size))), part);
  rec.log(`hover scripts of ${rec.marks.hover.size}`);
  await playPointer(rec, now() + left() * 0.7, part);
  rec.log(`pointer ${rec.marks.move.size}`);
  if (!part) await rec.top();
  rec.stop();
  return hovers;
}
