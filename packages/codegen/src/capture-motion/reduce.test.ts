import { describe, expect, it } from 'vitest';
import { activePart, bezierAt, catchUpMs, findPeriod, fitScroll, fitSteps, onePeriod, stepsAt, type Bezier, type Point } from './reduce.js';

const DT = 1000 / 60;
const record = (ms: number, f: (t: number) => number[]): Point[] => Array.from({ length: Math.round(ms / DT) + 1 }, (_, i) => ({ t: i * DT, v: f(i * DT) }));
const off = (points: readonly Point[], fit: { steps: Parameters<typeof stepsAt>[0] }) => Math.max(...points.map((p) => Math.max(...stepsAt(fit.steps, p.t).map((v, k) => Math.abs(v - p.v[k]!)))));
const between = (e: Bezier, from: number, to: number, ms: number) => (t: number) => from + (to - from) * bezierAt(e, t / ms);

describe('keyframes from recorded motion', () => {
  it('finds one easing for a single move', () => {
    for (const e of [[0.25, 0.1, 0.25, 1], [0.16, 1, 0.3, 1], [0.34, 1.56, 0.64, 1], [0.72, 0.04, 0.3, 0.9]] as Bezier[]) {
      const move = between(e, 80, 0, 900);
      const points = record(900, (t) => [0, move(t)]);
      const fit = fitSteps(points, [0.5, 0.5]);
      expect(fit.steps).toHaveLength(2);
      expect(off(points, fit)).toBeLessThan(0.6);
    }
    expect(fitSteps(record(500, (t) => [t / 500]), [0.005]).steps[0]!.ease).toBe('linear');
  });

  it('follows the easing functions of GSAP and a spring', () => {
    const out4 = record(1000, (t) => [300 * (1 - (1 - t / 1000) ** 5)]);
    expect(fitSteps(out4, [1]).steps.length).toBeLessThanOrEqual(3);
    const spring = record(1600, (t) => [200 - 200 * Math.exp(-t / 220) * Math.cos(t / 90)]);
    const fit = fitSteps(spring, [1]);
    expect(fit.steps.length).toBeLessThanOrEqual(12);
    expect(off(spring, fit)).toBeLessThan(1.5);
  });

  it('says how far off it is when twelve steps are not enough', () => {
    const noise = record(4000, (t) => [60 * Math.sin(t / 37) * Math.cos(t / 91)]);
    const fit = fitSteps(noise, [0.5]);
    expect(fit.steps.length).toBeLessThanOrEqual(12);
    expect(fit.error).toBeGreaterThan(1);
  });

  it('cuts waiting time from both ends', () => {
    const points = record(1200, (t) => [t < 300 ? 0 : t > 800 ? 1 : (t - 300) / 500]);
    const part = activePart(points, [0.02])!;
    expect(part[0]!.t).toBeGreaterThan(280);
    expect(part[0]!.t).toBeLessThan(310);
    expect(part.at(-1)!.t).toBeGreaterThan(780);
    expect(activePart(points, [2])).toBeUndefined();
  });

  it('finds the loop of a marquee and of floating', () => {
    const marquee = record(14_000, (t) => [-((t * 0.12) % 600)]);
    const { points: loop } = onePeriod(marquee, findPeriod(marquee, [1])!);
    expect(loop.at(-1)!.t).toBeGreaterThan(4980);
    expect(loop.at(-1)!.t).toBeLessThan(5020);
    const fit = fitSteps(loop, [1]);
    expect(fit.steps).toHaveLength(2);
    expect(fit.steps[1]!.v[0]! - fit.steps[0]!.v[0]!).toBeCloseTo(-600, -1);
    const float = record(9000, (t) => [12 * Math.sin((t / 3000) * 2 * Math.PI)]);
    expect(findPeriod(float, [0.5])!.lag).toBeCloseTo(180, -1);
    const turn = onePeriod(float, findPeriod(float, [0.5])!);
    expect(turn.turn).toBeCloseTo(3000, -1);
    expect(fitSteps(turn.points, [0.5]).steps.length).toBeLessThanOrEqual(5);
    // Two that take turns keep their distance, whatever frame the recording is cut at.
    const late = onePeriod(float.slice(37), findPeriod(float.slice(37), [0.5])!, 0).points;
    expect(Math.abs(late[0]!.v[0]!)).toBeLessThan(0.6);
    expect(findPeriod(record(5000, (t) => [t]), [1])).toBeUndefined();
  });

  it('puts the corners of a scrubbed value where they are', () => {
    const y = (s: number) => Math.min(1, Math.max(0, (s - 437) / 611)) * -240;
    const points = Array.from({ length: 50 }, (_, i) => ({ t: i * 60, v: [y(i * 60)] }));
    const fit = fitScroll(points, [0.5]);
    expect(fit.steps).toHaveLength(4);
    expect(fit.steps[1]!.t).toBeCloseTo(437, 0);
    expect(fit.steps[2]!.t).toBeCloseTo(1048, 0);
  });

  it('measures how long a smoothed value takes', () => {
    expect(catchUpMs(record(1500, (t) => [1 - Math.exp(-t / 150)]))).toBeGreaterThan(400);
    expect(catchUpMs(record(1500, (t) => [t > 0 ? 1 : 0]))).toBe(0);
  });
});

it('does not swing between samples that stand still', () => {
  // A script that only moved every tenth of a second: each curve has to stay between its neighbours there.
  const stairs = record(900, (t) => [600 * Math.exp(-Math.floor(t / 150) * 0.8)]);
  const { steps } = fitSteps(stairs, [0.5]);
  for (let t = 0; t < 899; t += 4) {
    const near = stairs.filter((p) => Math.abs(p.t - t) <= DT * 1.01).map((p) => p.v[0]!);
    const v = stepsAt(steps, t)[0]!;
    const give = (Math.max(...near) - Math.min(...near)) / 2 + 6;
    expect(v).toBeGreaterThan(Math.min(...near) - give);
    expect(v).toBeLessThan(Math.max(...near) + give);
  }
});
