// Batch deadline helper (spec-daemon-render-hardening): monotonic, race without cancelling the work,
// and timers are cleared so they do not keep the process alive.
import { describe, expect, it, vi } from 'vitest';
import { OutOfTimeError, createDeadline } from './deadline.js';

describe('createDeadline', () => {
  it('remainingMs decreases monotonically and expires at the limit', () => {
    let now = 1000;
    const d = createDeadline(50, () => now);
    expect(d.remainingMs()).toBe(50);
    now = 1049;
    expect(d.remainingMs()).toBe(1);
    expect(d.expired()).toBe(false);
    now = 1050;
    expect(d.remainingMs()).toBe(0);
    expect(d.expired()).toBe(true);
  });

  it('fast work wins the race; no timer is left', async () => {
    vi.useFakeTimers();
    try {
      const d = createDeadline(100);
      await expect(d.race(Promise.resolve('ok'))).resolves.toBe('ok');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('slow work loses the race with OutOfTimeError but its original promise still settles', async () => {
    vi.useFakeTimers();
    try {
      let done = false;
      const work = new Promise<string>((resolve) => setTimeout(() => {
        done = true;
        resolve('late');
      }, 200));
      const raced = createDeadline(50).race(work);
      const assertion = expect(raced).rejects.toBeInstanceOf(OutOfTimeError);
      await vi.advanceTimersByTimeAsync(50);
      await assertion;
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(150);
      await expect(work).resolves.toBe('late');
      expect(done).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an expired deadline rejects at once without waiting for the promise', async () => {
    const d = createDeadline(0);
    await expect(d.race(new Promise(() => {}))).rejects.toBeInstanceOf(OutOfTimeError);
  });
});
