// The switch driver keeps its own copy of the two rules it needs (its text has to run without imports): it must always
// agree with the helpers in @lakar/schema. Timers and the attribute are checked with a stand-in element.
import { describe, expect, it, vi } from 'vitest';
import { switchNext, switchStart, type SwitchMove } from '@lakar/schema';
import { startSwitches, switchWords, type SwitchSpec } from './switch-driver.js';

/** Board element with its window; `reduced` can change while it runs. */
function stage(words: string, reduced = false) {
  let value = words;
  const listeners = new Set<() => void>();
  const media = { matches: reduced, addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f) };
  const el = {
    getAttribute: () => value,
    setAttribute: (_: string, v: string) => void (value = v),
    ownerDocument: { defaultView: { matchMedia: () => media, setTimeout: (f: () => void, ms: number) => setTimeout(f, ms), clearTimeout: (t: never) => clearTimeout(t) } },
  } as unknown as HTMLElement;
  return { el, words: () => value, listeners, reduce: (on: boolean) => ((media.matches = on), listeners.forEach((f) => f())) };
}

const SETS: SwitchSpec[] = [
  { id: 'a', states: ['1', '2', '3'] },
  { id: 'b', states: ['1', '2', '3'], loop: true, initial: '3' },
  { id: 'c', states: ['Closed', 'Open'], loop: true },
];

describe('startSwitches', () => {
  it('moves exactly like switchNext from @lakar/schema', () => {
    for (const sw of SETS) {
      const s = stage(switchWords([sw]));
      const driver = startSwitches(s.el, [sw]);
      let state = switchStart({ switches: [sw] })[sw.id]!;
      expect(driver.get(sw.id)).toBe(state);
      for (const move of [{ step: 'next' }, { step: 'next' }, { step: 'next' }, { step: 'previous' }, { to: '1' }, { step: 'previous' }, { to: 'nope' }, { to: '2' }, { step: 'next' }] satisfies SwitchMove[] as SwitchMove[]) {
        const next = switchNext(sw, state, move);
        const moved = move.step ? driver.step(sw.id, move.step) : driver.set(sw.id, move.to!);
        expect([driver.get(sw.id), moved], `${sw.id} ${state} ${JSON.stringify(move)}`).toEqual([next, next !== state]);
        state = next;
      }
      driver.stop();
    }
  });

  it('writes every switch, and the state that was just left', () => {
    const s = stage(switchWords(SETS));
    expect(s.words()).toBe('a:0 b:2 c:0');
    const changes: string[] = [];
    const driver = startSwitches(s.el, SETS, { onChange: (id, state) => changes.push(`${id}=${state}`) });
    driver.step('b', 'next');
    expect(s.words()).toBe('a:0 b:0 c:0 <b:2');
    driver.set('c', 'Open');
    expect(s.words()).toBe('a:0 b:0 c:1 <c:0');
    driver.set('c', 'Open');
    driver.set('gone', 'Open');
    driver.step('gone', 'next');
    expect(s.words()).toBe('a:0 b:0 c:1 <c:0');
    expect(driver.get('gone')).toBeUndefined();
    expect(changes).toEqual(['b=1', 'c=Open']);
    driver.stop();
    expect(driver.step('a', 'next')).toBe(false);
  });

  it('starts from the states the board shows', () => {
    const s = stage(switchWords(SETS, { a: '2' }));
    expect(startSwitches(s.el, SETS).get('a')).toBe('2');
    expect(switchWords(SETS, { a: 'unknown', constructor: 'x' } as never)).toBe('a:0 b:2 c:0');
    expect(switchWords(SETS, { b: 'unknown', c: 'Open' })).toBe('a:0 b:2 c:1');
  });

  it('a timed switch goes on by itself; a click starts the wait again; stop ends it', () => {
    vi.useFakeTimers();
    try {
      const timed: SwitchSpec[] = [{ id: 't', states: ['1', '2', '3'], loop: true, autoMs: 4000 }];
      const s = stage(switchWords(timed));
      const driver = startSwitches(s.el, timed);
      vi.advanceTimersByTime(4000);
      expect(driver.get('t')).toBe('2');
      vi.advanceTimersByTime(3000);
      driver.step('t', 'next');
      vi.advanceTimersByTime(3000);
      expect(driver.get('t')).toBe('3');
      vi.advanceTimersByTime(1000);
      expect(driver.get('t')).toBe('1');
      driver.stop();
      vi.advanceTimersByTime(20_000);
      expect(driver.get('t')).toBe('1');
      expect([vi.getTimerCount(), s.listeners.size]).toEqual([0, 0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('without a loop a timed switch ends at the last state; with reduced motion it waits', () => {
    vi.useFakeTimers();
    try {
      const once: SwitchSpec[] = [{ id: 't', states: ['1', '2'], autoMs: 500 }];
      const a = startSwitches(stage(switchWords(once)).el, once);
      vi.advanceTimersByTime(5000);
      expect([a.get('t'), vi.getTimerCount()]).toEqual(['2', 0]);
      const s = stage(switchWords(once), true);
      const b = startSwitches(s.el, once);
      vi.advanceTimersByTime(5000);
      expect(b.get('t')).toBe('1');
      s.reduce(false);
      vi.advanceTimersByTime(500);
      expect(b.get('t')).toBe('2');
    } finally {
      vi.useRealTimers();
    }
  });

  it('its text runs on its own', () => {
    const alone = new Function(`return (${startSwitches.toString()})`)() as typeof startSwitches;
    const s = stage(switchWords(SETS));
    expect(alone(s.el, SETS).step('a', 'next')).toBe(true);
    expect(s.words()).toBe('a:1 b:2 c:0 <a:0');
  });
});
