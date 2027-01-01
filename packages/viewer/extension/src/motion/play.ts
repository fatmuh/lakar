// The whole recording in order, within a time limit: opening, scrolling down and back, hover, pointer.
import { playHovers, playPointer, readHovers, type HoverResult } from './hover';
import { now, type Recording } from './record';

export async function playAll(rec: Recording, budget: number): Promise<HoverResult> {
  const end = now() + budget;
  await rec.record(budget);
  const left = () => Math.max(0, end - now());
  const hovers = readHovers(rec, now() + left() * 0.35);
  await playHovers(rec, now() + left() * 0.5);
  await playPointer(rec, now() + left() * 0.7);
  await rec.top();
  rec.stop();
  return hovers;
}
