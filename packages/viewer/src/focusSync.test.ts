import { describe, expect, it } from 'vitest';
import { openTabRequest, type StreamEvent } from './activity.js';
import { FocusReporter, attachFocusReporter } from './focusSync.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Fake sender: each PUT waits until `settle` (arrival order = `sent` order). */
function harness() {
  const sent: { slug: string | null; keepalive?: boolean }[] = [];
  const waiting: { ok: () => void; fail: () => void }[] = [];
  const send = (slug: string | null, opts?: { keepalive?: boolean }) =>
    new Promise<void>((ok, fail) => {
      sent.push({ slug, ...(opts?.keepalive ? { keepalive: true } : {}) });
      if (opts?.keepalive) ok();
      else waiting.push({ ok, fail: () => fail(new Error('offline')) });
    });
  /** Finish every PUT in flight (and followers) until the queue is empty. */
  const drain = async (fail = false) => {
    while (waiting.length) {
      const w = waiting.shift()!;
      if (fail) w.fail();
      else w.ok();
      await tick();
    }
  };
  const slugs = () => sent.map((x) => x.slug);
  return { sent, send, drain, slugs, inflight: () => waiting.length };
}

describe('FocusReporter', () => {
  it('update sends only changes; refresh always sends the current value; dispose releases the document', async () => {
    const h = harness();
    const r = new FocusReporter(h.send, 'a');
    r.update('a');
    await h.drain();
    expect(h.slugs()).toEqual(['a']);
    r.update('a');
    r.update(null);
    await h.drain();
    r.update('b');
    await h.drain();
    expect(h.slugs()).toEqual(['a', null, 'b']);
    r.refresh();
    await h.drain();
    expect(h.slugs()).toEqual(['a', null, 'b', 'b']);
    r.dispose();
    await h.drain();
    expect(h.slugs()).toEqual(['a', null, 'b', 'b', null]);
    r.update('c');
    r.refresh();
    r.dispose();
    await h.drain();
    expect(h.sent).toHaveLength(5);
  });

  it('serial: one PUT in flight; an old refresh then a new update arrive in order, only the latest value waits', async () => {
    const h = harness();
    const r = new FocusReporter(h.send, 'a');
    r.refresh(); // window focused: send 'a'
    r.update('b'); // hash changes while PUT 'a' runs → waits
    r.update('c'); // menggantikan 'b'
    expect(h.slugs()).toEqual(['a']);
    expect(h.inflight()).toBe(1);
    await h.drain();
    expect(h.slugs()).toEqual(['a', 'c']);
    // The waiting value equals the last sent → not sent again.
    r.update('d');
    r.update('c');
    await h.drain();
    expect(h.slugs()).toEqual(['a', 'c', 'd', 'c']);
    r.refresh();
    r.refresh();
    await h.drain();
    expect(h.slugs()).toEqual(['a', 'c', 'd', 'c', 'c']);
  });

  it('dispose without a sent document does not send null', async () => {
    const h = harness();
    const r = new FocusReporter(h.send, null);
    r.update(null);
    r.dispose();
    await h.drain();
    expect(h.slugs()).toEqual([null]);
  });

  it('send failures are swallowed and it may be sent again', async () => {
    const h = harness();
    const r = new FocusReporter(h.send, null);
    r.update('a');
    await h.drain(true);
    r.update('a');
    await h.drain();
    expect(h.slugs()).toEqual(['a', 'a']);
  });

  it('hide: null right away with keepalive outside the queue; a later update sends again', async () => {
    const h = harness();
    const r = new FocusReporter(h.send, 'a');
    r.refresh();
    r.update('b');
    r.hide();
    expect(h.sent).toEqual([{ slug: 'a' }, { slug: null, keepalive: true }]);
    await h.drain();
    expect(h.sent).toHaveLength(2); // the waiting 'b' is dropped
    r.update('b');
    await h.drain();
    expect(h.slugs()).toEqual(['a', null, 'b']);
  });
});

describe('attachFocusReporter', () => {
  it('initial send; window active again and stream reconnect → resend; dispose removes listeners + null', async () => {
    const h = harness();
    let reconnect: (() => void) | undefined;
    let activate: (() => void) | undefined;
    let offStream = 0;
    let offActivate = 0;
    const r = attachFocusReporter(
      'a',
      h.send,
      (l) => {
        reconnect = l.onReconnect;
        return () => void offStream++;
      },
      (fn) => {
        activate = fn;
        return () => void offActivate++;
      },
    );
    expect(h.slugs()).toEqual(['a']);
    await h.drain();
    activate!();
    await h.drain();
    reconnect!();
    await h.drain();
    expect(h.slugs()).toEqual(['a', 'a', 'a']);
    r.update(null);
    await h.drain();
    activate!();
    await h.drain();
    expect(h.slugs()).toEqual(['a', 'a', 'a', null, null]);
    r.update('b');
    await h.drain();
    r.dispose();
    await h.drain();
    expect(h.slugs()).toEqual(['a', 'a', 'a', null, null, 'b', null]);
    expect([offStream, offActivate]).toEqual([1, 1]);
  });
});

describe('openTabRequest', () => {
  const ev = (openTab: { slug: string; origin?: string }): StreamEvent => ({ seq: 1, type: 'openTab', openTab });
  it('for this window or without origin → slug; another window or event → undefined', () => {
    expect(openTabRequest(ev({ slug: 'untitled' }), 'winA')).toBe('untitled');
    expect(openTabRequest(ev({ slug: 'untitled', origin: 'winA' }), 'winA')).toBe('untitled');
    expect(openTabRequest(ev({ slug: 'untitled', origin: 'winB' }), 'winA')).toBeUndefined();
    expect(openTabRequest(ev({ slug: '' }), 'winA')).toBeUndefined();
    expect(openTabRequest({ seq: 2, type: 'change', change: { kind: 'create', slug: 'x' } }, 'winA')).toBeUndefined();
  });
});
