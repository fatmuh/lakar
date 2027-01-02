// Playable captures in the extension: record how the page (or one element) moves, then copy it with its layers.
import type { MotionMode } from '@lakar/codegen/capture';
import { capture, type Captured } from '../capture';
import { declaredClicks } from '../clicks/declared';
import { buildRecording } from './build';
import { playAll } from './play';
import { Recording } from './record';

/** The bar of Lakar Capture sits in the page too. */
export const HOST = 'lakar-capture';
/** Time for playing, in ms: someone is waiting. */
const PAGE_MS = 50_000;
const ELEMENT_MS = 14_000;
const own = (el: Element) => el.localName === HOST || ((el.getRootNode() as Partial<ShadowRoot>).host?.localName === HOST);

// Scripts of an extension share one world per page, out of reach of the page itself.
const shared = globalThis as { lakarRecording?: Recording | undefined };

/** Start recording now. Before the page's scripts this catches its opening. */
export function begin(): Recording {
  return (shared.lakarRecording ??= new Recording({ skip: own }));
}
/** The page was loaded again for a recording that has not been used yet. */
export const begun = (): boolean => shared.lakarRecording !== undefined;

type Options = Omit<Parameters<typeof capture>[1], 'motion' | 'onData' | 'scrolled' | 'hold' | 'onStill'>;

/**
 * Record and copy. A page that `begin` did not see from its start is recorded from now on, and the recording says so. One
 * element: what runs by itself, hover and pointer; the page is not scrolled.
 */
export async function captureMotion(target: Element | 'page', mode: Exclude<MotionMode, 'static'>, opts: Options): Promise<Captured> {
  const early = begun();
  const rec = begin();
  // In use from here on: a bar opened meanwhile does not take it for a page that waits to be recorded.
  shared.lakarRecording = undefined;
  rec.signal = opts.signal;
  const at = { x: scrollX, y: scrollY };
  try {
    if (target === 'page' && !early) rec.skip('opening', 'the page could not be loaded again, so what it shows first was not recorded');
    opts.onStep('Recording motion…');
    const hover = await playAll(rec, target === 'page' ? PAGE_MS : ELEMENT_MS, target === 'page' ? undefined : target);
    return await capture(target, {
      ...opts,
      ...(target === 'page' ? { scrolled: rec.hidden ?? { show: () => () => undefined } } : {}),
      motion: () => ({ mode, ...buildRecording(rec, hover, target === 'page' ? undefined : target) }),
      // Only what the page says itself: nothing is clicked in someone's own browser.
      onData: (data, made) => declaredClicks(data, made, target === 'page', opts.ask).catch(() => undefined),
    });
  } finally {
    rec.free();
    if (early) history.scrollRestoration = 'auto';
    scrollTo({ left: at.x, top: at.y, behavior: 'instant' });
  }
}
