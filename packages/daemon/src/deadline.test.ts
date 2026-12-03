// Helper deadline batch (spec-daemon-render-hardening): monoton, race tanpa membatalkan pekerjaan,
// dan timer dibersihkan supaya tidak menahan proses.
import { describe, expect, it, vi } from 'vitest';
import { OutOfTimeError, createDeadline } from './deadline.js';

describe('createDeadline', () => {
  it('remainingMs turun monoton dan expired pada batas', () => {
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

  it('pekerjaan cepat menang race; timer tidak tersisa', async () => {
    vi.useFakeTimers();
    try {
      const d = createDeadline(100);
      await expect(d.race(Promise.resolve('ok'))).resolves.toBe('ok');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('pekerjaan lambat kalah race dengan OutOfTimeError tetapi promise aslinya tetap selesai', async () => {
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

  it('deadline yang sudah habis langsung menolak tanpa menunggu promise', async () => {
    const d = createDeadline(0);
    await expect(d.race(new Promise(() => {}))).rejects.toBeInstanceOf(OutOfTimeError);
  });
});
