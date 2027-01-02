import { describe, expect, it } from 'vitest';
import { SELECTION_MAX } from '@lakar/schema';
import { SELECTION_DEBOUNCE_MS, SelectionReporter, attachSelectionReporter, reportable } from './selectionSync.js';

const A = 'Aaaaaaa1';
const B = 'Bbbbbbb2';

function harness(fail = false) {
  const sent: { slug: string; addresses: string[] }[] = [];
  const timers = new Map<number, () => void>();
  let next = 0;
  const r = new SelectionReporter(
    'coffee',
    async (slug, addresses) => {
      sent.push({ slug, addresses });
      if (fail) throw new Error('offline');
    },
    {
      setTimeout: (fn, ms) => {
        expect(ms).toBe(SELECTION_DEBOUNCE_MS);
        timers.set(++next, fn);
        return next;
      },
      clearTimeout: (h) => timers.delete(h as number),
    },
  );
  const flush = () => {
    const fns = [...timers.values()];
    timers.clear();
    for (const f of fns) f();
  };
  return { r, sent, timers, flush };
}

describe('SelectionReporter', () => {
  it('debounce: rapid changes = one send with the last selection', () => {
    const h = harness();
    h.r.update([A]);
    h.r.update([A, B]);
    expect(h.timers.size).toBe(1);
    expect(h.sent).toEqual([]);
    h.flush();
    expect(h.sent).toEqual([{ slug: 'coffee', addresses: [A, B] }]);
  });

  it('a selection equal to the last sent one is not resent; an initial empty one is not sent', () => {
    const h = harness();
    h.r.update([]);
    h.flush();
    expect(h.sent).toEqual([]);
    h.r.update([A]);
    h.flush();
    h.r.update([B]);
    h.r.update([A]);
    h.flush();
    expect(h.sent.map((s) => s.addresses)).toEqual([[A]]);
    h.r.update([]);
    h.flush();
    expect(h.sent.map((s) => s.addresses)).toEqual([[A], []]);
  });

  it('resend sends the current selection at once (no debounce); empty is not sent', () => {
    const h = harness();
    h.r.resend();
    expect(h.sent).toEqual([]);
    h.r.update([A]);
    h.flush();
    h.r.resend();
    expect(h.sent.map((s) => s.addresses)).toEqual([[A], [A]]);
  });

  it('dispose: schedule cancelled; sent selection not empty → send []; silent afterwards', () => {
    const h = harness();
    h.r.update([A]);
    h.flush();
    h.r.update([B]);
    h.r.dispose();
    expect(h.timers.size).toBe(0);
    expect(h.sent.map((s) => s.addresses)).toEqual([[A], []]);
    h.r.update([A]);
    h.r.resend();
    h.r.dispose();
    expect(h.sent).toHaveLength(2);
    const quiet = harness();
    quiet.r.dispose();
    expect(quiet.sent).toEqual([]);
  });

  it('a failed send is ignored (no unhandled rejection) and the same selection may be sent again', async () => {
    const h = harness(true);
    h.r.update([A]);
    h.flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.sent).toHaveLength(1);
    h.r.update([A]);
    h.flush();
    expect(h.sent).toHaveLength(2);
  });

  it('attachSelectionReporter: initial selection + updates sent, reconnect → resend, dispose → [] and listener removed', () => {
    const sent: string[][] = [];
    const timers: (() => void)[] = [];
    const listeners = new Set<{ onReconnect?: () => void }>();
    const a = attachSelectionReporter(
      'coffee',
      [A],
      async (_slug, addresses) => {
        sent.push(addresses);
      },
      (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      { setTimeout: (fn) => timers.push(fn), clearTimeout: () => {} },
    );
    timers.splice(0).forEach((f) => f());
    expect(sent).toEqual([[A]]);
    a.update([A, B]);
    timers.splice(0).forEach((f) => f());
    expect(sent.at(-1)).toEqual([A, B]);
    expect(listeners.size).toBe(1);
    for (const l of listeners) l.onReconnect?.();
    expect(sent).toEqual([[A], [A, B], [A, B]]);
    a.dispose();
    expect(sent.at(-1)).toEqual([]);
    expect(listeners.size).toBe(0);
  });

  it('reportable: drop invalid shapes and duplicates, at most SELECTION_MAX', () => {
    expect(reportable([A, 'page-1', A, `${A}/${B}`, ''])).toEqual([A, `${A}/${B}`]);
    const many = Array.from({ length: SELECTION_MAX + 5 }, (_, i) => `N${String(i).padStart(7, '0')}`);
    expect(reportable(many)).toHaveLength(SELECTION_MAX);
  });
});
