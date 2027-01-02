// The check Lakar makes of its own recording (Lakar Capture's `motion/replay.ts`): each animation is played against the
// places that were measured, with the motion of its parents, and keeps its label, gets a lower one, or goes.
import { describe, expect, it } from 'vitest';

type Steps = { offset: number; props: Record<string, unknown>; easing?: unknown }[];
type Played = { trigger: string; steps: Steps; how: string; plain?: Steps } & Record<string, unknown>;
type Place = { x: number; top: number; w: number; h: number; o: number; l: number };
type Replayer = { plays: Map<string, Played[]> };
// The extension's sources need browser types, which these tests leave out.
const at = (name: string): string => `../packages/viewer/extension/src/motion/${name}.ts`;
const { Replay, Judge } = (await import(at('replay'))) as {
  Replay: new (parts: unknown[], window: { width: number; height: number }) => Replayer;
  Judge: new (replay: Replayer, samples: unknown[]) => { settle(gone: (ref: string) => void): void };
};
const { turnsOf } = (await import(at('strip'))) as { turnsOf(ring: { by: number; room: number; items: { from: number; to: number }[] }, go: number): number[] | undefined };

const FRAME = 1000 / 60;
const rest = { x: 100, top: 200, w: 200, h: 100, o: 1, l: 200, tall: 900 };
const part = (ref: string, more: object = {}) => ({ ref, rest, lin: [1, 0, 0, 1], own: [1, 0, 0, 1, 0, 0], size: { w: 200, h: 100 }, origin: [0.5, 0.5], middle: [200, 250], opacity: 1, veil: 1, ...more });
/** Places of an element during the opening, every fifth frame. */
const seen = (ref: string, ms: number, place: (t: number) => Partial<Place>, kind = 'load') => Array.from({ length: Math.ceil(ms / FRAME / 5) }, (_, i) => i * 5 * FRAME).map((t) => ({ ...rest, ...place(t), ref, kind, t, y: 0, phase: 0, abs: t }));
const slide = (from: number, more: object = {}): Played => ({ trigger: 'load', how: 'exact', phase: 0, durationMs: 1000, delayMs: 0, iterations: 1, fillMode: 'backwards', steps: [{ offset: 0, props: { translate: [0, from] } }, { offset: 1, props: { translate: [0, 0] } }], ...more });
const line = (from: number) => (t: number) => ({ top: 200 + from * (1 - Math.min(1, t / 1000)) });

function judge(parts: unknown[], plays: Record<string, Played[]>, samples: unknown[]) {
  const replay = new Replay(parts, { width: 1000, height: 900 });
  for (const [ref, list] of Object.entries(plays)) replay.plays.set(ref, list);
  const gone: string[] = [];
  new Judge(replay, samples).settle((ref) => gone.push(ref));
  return { kept: Object.fromEntries([...replay.plays].map(([ref, list]) => [ref, list.map((a) => a.how)])), gone, plays: replay.plays };
}

describe('checking what was recorded', () => {
  it('keeps what is right, and says so when it is only nearly right', () => {
    expect(judge([part('m1')], { m1: [slide(300)] }, seen('m1', 1500, line(300)))).toMatchObject({ kept: { m1: ['exact'] }, gone: [] });
    expect(judge([part('m1')], { m1: [slide(300)] }, seen('m1', 1500, line(310)))).toMatchObject({ kept: { m1: ['rough'] }, gone: [] });
  });

  it('takes the plain samples where the fitted curve is off, and leaves out what is wrong either way', () => {
    const wrong = [{ offset: 0, props: { translate: [0, 300] }, easing: { cubicBezier: [0, 1, 0, 1] } }, { offset: 1, props: { translate: [0, 0] } }];
    const r = judge([part('m1')], { m1: [slide(300, { steps: wrong, plain: slide(300).steps })] }, seen('m1', 1500, line(300)));
    expect(r).toMatchObject({ kept: { m1: ['exact'] }, gone: [] });
    expect(r.plays.get('m1')![0]!.steps).toEqual(slide(300).steps);
    expect(judge([part('m1')], { m1: [slide(-300)] }, seen('m1', 1500, line(300)))).toMatchObject({ kept: { m1: [] }, gone: ['m1'] });
  });

  it('counts what the layers around it do', () => {
    const parts = [part('m1'), part('m2', { up: 'm1' })];
    const samples = [...seen('m1', 1500, line(300)), ...seen('m2', 1500, line(300))];
    // The child only goes along; a move of its own on top of that is one too many.
    expect(judge(parts, { m1: [slide(300)], m2: [slide(300)] }, samples)).toMatchObject({ kept: { m1: ['exact'], m2: [] }, gone: ['m2'] });
  });

  it('does not keep a reveal nobody saw', () => {
    expect(judge([part('m1', { rest: { ...rest, l: 2000 } })], { m1: [slide(300, { trigger: 'inView', phase: 3 })] }, seen('m1', 1500, line(300)))).toMatchObject({ kept: { m1: [] } });
  });

  it('looks again at the opening when a reveal on top of it goes', () => {
    // Hidden until it is revealed: without the reveal the opening would show it all the time.
    const reveal = slide(0, { trigger: 'inView', phase: 7, steps: [{ offset: 0, props: { opacity: 0 } }, { offset: 1, props: { opacity: 1 } }] });
    const low = part('m1', { rest: { ...rest, l: 2000 } });
    const r = judge([low], { m1: [slide(300), reveal] }, seen('m1', 1500, (t) => ({ ...line(300)(t), o: 0 })));
    expect(r).toMatchObject({ kept: { m1: [] }, gone: ['m1', 'm1'] });
  });

  it('follows a reveal that began at the end of a stop into the next one', () => {
    const reveal = slide(0, { trigger: 'inView', phase: 1, durationMs: 500, delayMs: 100, steps: [{ offset: 0, props: { opacity: 0 } }, { offset: 1, props: { opacity: 1 } }] });
    const o = (abs: number) => Math.min(1, Math.max(0, (abs - 100) / 500));
    const next = (shown: (abs: number) => number) => [0, 1, 2, 3, 4, 5].map((i) => 150 + i * 100).map((abs) => ({ ...rest, l: 2000, o: shown(abs), ref: 'm1', kind: 'stop', phase: 2, t: abs - 120, y: 1500, abs }));
    const other = { ...rest, ref: 'm9', kind: 'stop', phase: 1, t: 20, y: 1200, abs: 20 };
    const low = part('m1', { rest: { ...rest, l: 2000 } });
    expect(judge([low], { m1: [reveal] }, [other, ...next(o)]).kept).toEqual({ m1: ['exact'] });
    expect(judge([low], { m1: [reveal] }, [other, ...next((abs) => 1 - o(abs))]).kept).toEqual({ m1: [] });
  });

  it('never skips the moment the page changes, however many samples there are', () => {
    // One blink in a long stop, which the animation knows nothing of.
    const long = seen('m1', 20_000, (t) => ({ ...line(300)(t), o: Math.abs(t - 9000) < 45 ? 0 : 1 }));
    expect(long.filter((s) => s.o === 0)).toHaveLength(1);
    expect(judge([part('m1')], { m1: [slide(300)] }, long).kept).toEqual({ m1: [] });
  });

  it('calls it approximated inside a box that changes its size', () => {
    const parts = [part('m1'), part('m2', { up: 'm1', size: { w: 50, h: 20 }, rest: { ...rest, w: 50, h: 20 } })];
    const wide = slide(0, { steps: [{ offset: 0, props: { width: 160 } }, { offset: 1, props: { width: 200 } }] });
    const fade = slide(0, { steps: [{ offset: 0, props: { opacity: 0 } }, { offset: 1, props: { opacity: 1 } }] });
    const samples = [...seen('m1', 1500, (t) => ({ w: 160 + 40 * Math.min(1, t / 1000) })), ...seen('m2', 1500, (t) => ({ w: 50, h: 20, o: Math.min(1, t / 1000) }))];
    expect(judge(parts, { m1: [wide], m2: [fade] }, samples).kept).toEqual({ m1: ['exact'], m2: ['rough'] });
  });

  it('compares an endless row by its speed, wherever it is on its way', () => {
    const run = (ms: number): Played => slide(0, { iterations: 'infinite', durationMs: ms, fillMode: 'both', steps: [{ offset: 0, props: { translate: [0, 0] } }, { offset: 1, props: { translate: [-600, 0] } }] });
    const samples = seen('m1', 5000, (t) => ({ x: 100 - ((t * 0.2 + 250) % 600) }));
    expect(judge([part('m1', { loops: true })], { m1: [run(3000)] }, samples).kept).toEqual({ m1: ['exact'] });
    expect(judge([part('m1', { loops: true })], { m1: [run(4000)] }, samples).kept).toEqual({ m1: [] });
  });
});

describe('rows whose things jump ahead', () => {
  const items = [0, 310, 620, 930].map((from) => ({ from, to: from + 300 }));
  it('lets each jump as it leaves the window', () => {
    expect(turnsOf({ by: 1240, room: 800, items }, -1)!.map((t) => Math.round(t * 1240))).toEqual([300, 610, 920, 1230]);
  });
  it('lets what is out of sight already jump before it is needed', () => {
    // To the right: the last one is beyond the window and has to be at the left end in time.
    expect(turnsOf({ by: 1240, room: 800, items }, 1)!.map((t) => Math.round(t * 1240))).toEqual([800, 490, 180, 5]);
  });
  it('gives up on something that would be missing in the window', () => {
    expect(turnsOf({ by: 1240, room: 800, items: [{ from: 1300, to: 1600 }] }, -1)).toBeUndefined();
  });
});
