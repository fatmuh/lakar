/// <reference lib="dom" />
// Drives the compiled animations that follow the scroll position or the pointer instead of a clock, and starts `inView`
// ones. Used as is by the canvas, Present, and exported code, so this function must stay self-contained: no imports and
// no references to anything outside it (the code export copies its compiled text).

/** One driven animation: layer id and position in the compiled `animation-name` list. */
export type MotionSpec = {
  id: string;
  i: number;
  type: 'inView' | 'scroll' | 'pointer';
  source?: 'view' | 'page';
  range?: [number, number];
  axis?: 'x' | 'y';
  area?: 'self' | 'board';
  smooth?: number;
  /** Only needed where the browser has no scroll timelines. */
  fallback?: boolean;
};

export type MotionOptions = {
  /** Element that scrolls; without it, the page does. */
  scroller?: HTMLElement | undefined;
  /** Id of the board, for `area: 'board'`. */
  board?: string | undefined;
};

/** Start driving `specs` inside `root`. Returns a function that stops and leaves the animations where they are. */
export function startMotion(root: ParentNode, specs: readonly MotionSpec[], options: MotionOptions = {}): () => void {
  const REST = 0.5;
  /** A pointer that leaves glides back even when following is set to be immediate. */
  const LEAVE_MS = 300;
  const doc = ((root as Node).ownerDocument ?? root) as Document;
  const win = doc.defaultView;
  if (!win || !specs.length) return () => {};
  const reduce = typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const native = typeof win.CSS?.supports === 'function' && win.CSS.supports('animation-timeline: view()');
  const scroller = options.scroller;
  const find = (id: string) => Array.from(root.querySelectorAll<HTMLElement>('[data-lakar-id]')).filter((el) => el.getAttribute('data-lakar-id') === id);

  const undo: (() => void)[] = [];
  const listen = (target: EventTarget, type: string, fn: (e: Event) => void, capture = false) => {
    target.addEventListener(type, fn, { passive: true, capture });
    undo.push(() => target.removeEventListener(type, fn, { capture }));
  };

  /**
   * Distance from the layer's top to the top of the scrolled content, from layout boxes. Transforms are left out on
   * purpose: the animation itself moves the layer, and reading that back would make it chase itself.
   */
  const topOf = (el: HTMLElement): number => {
    let y = 0;
    let at: HTMLElement | null = el;
    while (at && at !== scroller) {
      y += at.offsetTop;
      const parent: HTMLElement | null = at.offsetParent as HTMLElement | null;
      // The offset parent can sit outside the scroller when the scroller is not positioned.
      if (scroller && parent && !scroller.contains(parent) && parent !== scroller) return y - scroller.offsetTop;
      at = parent;
    }
    return y;
  };
  const viewHeight = () => (scroller ? scroller.clientHeight : win.innerHeight);
  const scrolled = () => (scroller ? scroller.scrollTop : win.scrollY);

  // --- in view -------------------------------------------------------------------------------------------------------
  const watched = specs.filter((s) => s.type === 'inView').flatMap((s) => find(s.id));
  if (watched.length) {
    if (reduce || typeof win.IntersectionObserver !== 'function') for (const el of watched) el.setAttribute('data-lakar-inview', '');
    else {
      const show = (el: Element) => el.setAttribute('data-lakar-inview', '');
      const seen = new win.IntersectionObserver((list) => {
        for (const e of list)
          if (e.isIntersecting) {
            show(e.target);
            seen.unobserve(e.target);
          }
      }, scroller ? { root: scroller, threshold: 0.15 } : { threshold: 0.15 });
      /**
       * Moved out of a box that cuts it off (a word below its line, a card beside the window), or cut away by its own first
       * step: too little of it is ever seen there.
       */
      const cutOff = (el: HTMLElement): boolean => {
        const r = el.getBoundingClientRect();
        let [left, top, right, bottom] = [Math.max(r.left, 0), r.top, Math.min(r.right, win.innerWidth), r.bottom];
        for (let p: HTMLElement | null = el; p && p !== scroller; p = p.parentElement) {
          const cs = win.getComputedStyle(p);
          if (cs.clipPath && cs.clipPath !== 'none') return true;
          if (p === el || !cs.overflowY || cs.overflowY === 'visible') continue;
          const b = p.getBoundingClientRect();
          [left, top, right, bottom] = [Math.max(left, b.left), Math.max(top, b.top), Math.min(right, b.right), Math.min(bottom, b.bottom)];
        }
        return right <= left || bottom <= top || (right - left) * (bottom - top) < r.width * r.height * 0.2;
      };
      // Those, and layers too tall to ever show 15 % at once, start by where their box is without the animation.
      let boxed = watched.filter((el) => el.offsetHeight * 0.15 > viewHeight() * 0.9 || cutOff(el));
      for (const el of watched) if (!boxed.includes(el)) seen.observe(el);
      const look = () => {
        boxed = boxed.filter((el) => {
          const top = topOf(el) - scrolled();
          // One that grows from nothing has no height yet.
          const tall = Math.max(1, el.offsetHeight);
          const visible = Math.min(top + tall, viewHeight()) - Math.max(top, 0);
          if (visible <= 0 || visible < Math.min(tall * 0.15, viewHeight() * 0.3)) return true;
          show(el);
          return false;
        });
      };
      if (boxed.length) {
        listen(scroller ?? win, 'scroll', look);
        listen(win, 'resize', look);
        look();
      }
      undo.push(() => seen.disconnect());
    }
  }
  const stop = () => {
    for (const f of undo.splice(0)) f();
  };
  // Scroll and pointer animations already rest in a readable state, so there is nothing to drive.
  if (reduce) return stop;

  // --- scroll and pointer --------------------------------------------------------------------------------------------
  type Driven = { spec: MotionSpec; el: HTMLElement; anims: Animation[]; now: number | undefined; to: number; tau: number };
  const driven: Driven[] = [];
  for (const spec of specs) {
    if (spec.type === 'inView' || (spec.fallback && native)) continue;
    for (const el of find(spec.id)) driven.push({ spec, el, anims: [], now: undefined, to: spec.type === 'scroll' ? 1 : REST, tau: 0 });
  }
  if (!driven.length) return stop;

  /** The CSS animations of `d`: on the layer, on its `::after`, or on an inner part, at position `i` of the name list. */
  const collect = (d: Driven) => {
    if (typeof d.el.getAnimations !== 'function') return;
    d.anims = d.el.getAnimations({ subtree: true }).filter((a) => {
      const name = (a as CSSAnimation).animationName;
      const effect = a.effect as KeyframeEffect | null;
      const target = effect?.target;
      if (!name || !target || target.closest('[data-lakar-id]') !== d.el) return false;
      const names = win.getComputedStyle(target, effect.pseudoElement ?? undefined).animationName.split(',');
      return names[d.spec.i]?.trim() === name;
    });
  };
  const apply = (d: Driven, p: number) => {
    d.now = p;
    if (!d.anims.length || d.anims.some((a) => a.playState === 'idle')) collect(d);
    for (const a of d.anims) {
      const t = a.effect?.getTiming();
      if (t) a.currentTime = (t.delay ?? 0) + p * Number(t.duration);
    }
  };

  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const scrollProgress = (d: Driven): number => {
    const [from, to] = d.spec.range ?? [0, 1];
    const y = scrolled();
    const v = d.spec.source === 'page' ? y : (y + viewHeight() - topOf(d.el)) / (viewHeight() + d.el.offsetHeight || 1);
    return from === to ? (v >= to ? 1 : 0) : clamp((v - from) / (to - from));
  };

  let frame = 0;
  let last = 0;
  const tick = (time: number) => {
    frame = 0;
    const dt = last ? Math.min(100, time - last) : 16;
    last = time;
    let moving = false;
    for (const d of driven) {
      if (d.now === undefined || d.now === d.to) continue;
      // Exponential chase; `smooth` is roughly the time to arrive (three time constants).
      const k = d.tau > 0 ? 1 - Math.exp((-3 * dt) / d.tau) : 1;
      const next = d.now + (d.to - d.now) * k;
      const done = Math.abs(d.to - next) < 0.0005;
      apply(d, done ? d.to : next);
      moving ||= !done;
    }
    if (moving) frame = win.requestAnimationFrame(tick);
    else last = 0;
  };
  const wake = () => {
    if (!frame) frame = win.requestAnimationFrame(tick);
  };
  undo.push(() => {
    if (frame) win.cancelAnimationFrame(frame);
  });

  const byScroll = driven.filter((d) => d.spec.type === 'scroll');
  if (byScroll.length) {
    const read = () => {
      for (const d of byScroll) {
        d.to = scrollProgress(d);
        d.tau = d.spec.smooth ?? 0;
        // The first position is where the page already is, not something to chase.
        if (d.now === undefined) apply(d, d.to);
      }
      wake();
    };
    listen(scroller ?? win, 'scroll', read);
    listen(win, 'resize', read);
    read();
  }

  const byPointer = driven.filter((d) => d.spec.type === 'pointer');
  if (byPointer.length) {
    for (const d of byPointer) apply(d, REST);
    const areaOf = (d: Driven): Element => {
      if (d.spec.area !== 'board') return d.el;
      const board = options.board ? d.el.closest(`[data-lakar-id="${options.board.replace(/["\\]/g, '\\$&')}"]`) : null;
      return board ?? doc.documentElement;
    };
    /** The area on screen. Of a board longer than its window only the window counts: that is where the pointer can be. */
    const boxOf = (d: Driven): { left: number; top: number; width: number; height: number } => {
      const r = areaOf(d).getBoundingClientRect();
      if (d.spec.area !== 'board') return r;
      const s = scroller?.getBoundingClientRect() ?? { left: 0, top: 0, width: win.innerWidth, height: win.innerHeight };
      const wide = r.width > s.width + 1;
      const tall = r.height > s.height + 1;
      return { left: wide ? s.left : r.left, width: wide ? s.width : r.width, top: tall ? s.top : r.top, height: tall ? s.height : r.height };
    };
    const leave = (d: Driven) => {
      if (d.to === REST) return;
      d.to = REST;
      d.tau = Math.max(d.spec.smooth ?? 0, LEAVE_MS);
    };
    const move = (e: Event) => {
      const p = e as PointerEvent;
      if (p.pointerType === 'touch') return;
      for (const d of byPointer) {
        const r = boxOf(d);
        const inside = r.width > 0 && r.height > 0 && p.clientX >= r.left && p.clientX <= r.left + r.width && p.clientY >= r.top && p.clientY <= r.top + r.height;
        if (!inside) {
          leave(d);
          continue;
        }
        d.to = clamp(d.spec.axis === 'y' ? (p.clientY - r.top) / r.height : (p.clientX - r.left) / r.width);
        d.tau = d.spec.smooth ?? 0;
      }
      wake();
    };
    const gone = () => {
      byPointer.forEach(leave);
      wake();
    };
    listen(win, 'pointermove', move);
    listen(doc.documentElement, 'pointerleave', gone);
    listen(win, 'blur', gone);
  }
  return stop;
}
