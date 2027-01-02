// Controls of a page that was just read: try them (Import from URL), then add what they do to the capture.
import type { CaptureData, CaptureFonts } from '@lakar/codegen/capture';
import type { SnapElement } from '@lakar/codegen/html-snapshot';
import { CLOCK_EVENT } from '@lakar/codegen/capture-motion/clock';
import type { ImageAnswer } from '../messages';
import { now, type Recording } from '../motion/record';
import { buildClicks } from './build';
import { Explorer } from './explore';
import { Page } from './state';

/** A capture with the elements it was made from. */
export type Kept = { data: CaptureData; made: ReadonlyMap<Element, SnapElement>; /** The scripts of the site ran. */ scripts?: boolean };

/** Fonts of both; files are counted on. */
export function joinFonts(a: CaptureFonts | undefined, b: CaptureFonts | undefined): CaptureFonts | undefined {
  if (!a || !b) return a ?? b;
  const keyOf = (f: CaptureFonts['faces'][number]) => [f.family.toLowerCase(), f.weight, f.style, f.range ?? ''].join('|');
  const had = new Set(a.faces.map(keyOf));
  const files = [...a.files];
  const faces = [...a.faces];
  const moved = new Map<number, number>();
  for (const f of b.faces) {
    if (had.has(keyOf(f))) continue;
    if (f.file === undefined) faces.push(f);
    else {
      if (!moved.has(f.file)) moved.set(f.file, files.push(b.files[f.file]!) - 1);
      faces.push({ ...f, file: moved.get(f.file)! });
    }
  }
  return { faces, files, system: { ...b.system, ...a.system }, failed: [...new Set([...a.failed, ...b.failed])] };
}

/** `budget` in ms. The page has to stand as it was read. Returns the capture with its controls, or nothing when there is nothing to add. */
export async function captureClicks(rec: Recording, { data, made, scripts }: Kept, budget: number, ask: (url: string) => Promise<ImageAnswer>): Promise<CaptureData | undefined> {
  const end = now() + budget;
  // Who listens to clicks by now.
  document.dispatchEvent(new CustomEvent(CLOCK_EVENT, { detail: 'mark' }));
  const page = new Page(made, data.body);
  if (!page.items.length) return undefined;
  rec.log(`controls: ${page.items.length} elements`);
  const found = await new Explorer(rec, page, rec.marks.click, end - budget * 0.15).run(scripts !== false);
  rec.log(`controls tried, ${found.groups.length} switches`);
  const got = await buildClicks(page, found, made, ask);
  if (!got) return undefined;
  const fonts = joinFonts(data.fonts, got.fonts);
  return { ...data, ...(fonts ? { fonts } : {}), clicks: got.clicks };
}
