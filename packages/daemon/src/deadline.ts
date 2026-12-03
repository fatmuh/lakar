// Anggaran waktu batch (spec-daemon-render-hardening): deadline monoton kecil yang bisa me-race pekerjaan
// tanpa membatalkan pekerjaan itu sendiri. Pekerjaan yang kalah race tetap berjalan di latar sampai selesai
// atau sampai timeout pemiliknya (pool render), tetapi hasilnya tidak ikut respons batch.
import { performance } from 'node:perf_hooks';

/** Baris batch belum selesai saat anggaran waktu habis. */
export class OutOfTimeError extends Error {
  constructor(message = 'batch kehabisan waktu') {
    super(message);
    this.name = 'OutOfTimeError';
  }
}

export type BatchDeadline = {
  /** Sisa waktu ms (tidak pernah negatif). */
  remainingMs(): number;
  /** true bila deadline sudah lewat. */
  expired(): boolean;
  /** Race pekerjaan terhadap deadline; kalah → OutOfTimeError. */
  race<T>(work: Promise<T>): Promise<T>;
};

/** Deadline `budgetMs` dari sekarang; `now` dapat diinjeksikan tes. */
export function createDeadline(budgetMs: number, now: () => number = () => performance.now()): BatchDeadline {
  const stopAt = now() + Math.max(0, budgetMs);
  const remainingMs = () => Math.max(0, stopAt - now());
  return {
    remainingMs,
    expired: () => remainingMs() <= 0,
    race<T>(work: Promise<T>): Promise<T> {
      const left = remainingMs();
      if (left <= 0) {
        work.catch(() => {});
        return Promise.reject(new OutOfTimeError());
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new OutOfTimeError()), left);
      });
      // Timeout yang kalah race pun tetap tertangani; work yang kalah race juga tidak boleh menjadi unhandled.
      timeout.catch(() => {});
      work.catch(() => {});
      return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
    },
  };
}
