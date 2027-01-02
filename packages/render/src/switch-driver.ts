/// <reference lib="dom" />
// Moves the switches of a playing board (v27). Which state each switch is in lives in one attribute on the board element;
// the compiled CSS does the rest, so nothing is mounted again. `startSwitches` must stay self-contained like
// `startMotion`: no imports and no references to anything outside it, because exported code carries its text (`switch-page.ts`).

/** One switch as the driver needs it (the board's `switches`, as they are). */
export type SwitchSpec = {
  readonly id: string;
  readonly states: readonly string[];
  readonly initial?: string | undefined;
  readonly loop?: boolean | undefined;
  readonly autoMs?: number | undefined;
};

export type SwitchOptions = {
  /** Called after a switch moved. */
  onChange?: ((id: string, state: string) => void) | undefined;
};

export type SwitchDriver = {
  /** Name of the state a switch is in; undefined when the board does not have it. */
  get(id: string): string | undefined;
  /** Go to a state by name. Returns whether anything changed; unknown names change nothing. */
  set(id: string, state: string): boolean;
  /** Go one state on or back; past the end only when the switch loops. */
  step(id: string, direction: 'next' | 'previous'): boolean;
  /** Stop the timers. The states stay as they are, and nothing moves them any more. */
  stop(): void;
};

/**
 * Value of `data-lakar-sw` before anything moved: one word `<switch id>:<state index>` per switch. `shown` picks other
 * states than the initial ones (an editor preview).
 */
export function switchWords(switches: readonly SwitchSpec[], shown: Readonly<Record<string, string>> = {}): string {
  const at = (s: SwitchSpec) => (Object.hasOwn(shown, s.id) ? s.states.indexOf(shown[s.id]!) : -1);
  return switches.map((s) => `${s.id}:${Math.max(0, at(s) < 0 ? s.states.indexOf(s.initial ?? '') : at(s))}`).join(' ');
}

/** Take over the switches of a mounted board, from the states its attribute says, and run the timed ones. */
export function startSwitches(board: HTMLElement, switches: readonly SwitchSpec[], options: SwitchOptions = {}): SwitchDriver {
  const ATTR = 'data-lakar-sw';
  const win = board.ownerDocument.defaultView;
  const reduced = typeof win?.matchMedia === 'function' ? win.matchMedia('(prefers-reduced-motion: reduce)') : undefined;
  const at = new Map<string, number>();
  const timers = new Map<string, number>();
  let stopped = false;

  const words = (board.getAttribute(ATTR) ?? '').split(' ');
  for (const s of switches) {
    const word = words.find((w) => w.startsWith(`${s.id}:`));
    const start = word ? Number(word.slice(s.id.length + 1)) : s.states.indexOf(s.initial ?? '');
    at.set(s.id, s.states[start] === undefined ? 0 : start);
  }

  /** `<tabs:0` names the state that was just left: the way back to a layer's own look takes its timing from there. */
  const write = (left?: string) => board.setAttribute(ATTR, [...switches.map((s) => `${s.id}:${at.get(s.id)}`), ...(left ? [`<${left}`] : [])].join(' '));

  const stepped = (s: SwitchSpec, by: 1 | -1): number => {
    const n = s.states.length;
    const to = at.get(s.id)! + by;
    return s.loop ? (to + n) % n : Math.min(n - 1, Math.max(0, to));
  };
  /** (Re)start the wait of a timed switch; any change of that switch starts it again. */
  const wait = (s: SwitchSpec) => {
    if (!win || !s.autoMs) return;
    win.clearTimeout(timers.get(s.id));
    timers.delete(s.id);
    if (stopped || reduced?.matches || stepped(s, 1) === at.get(s.id)) return;
    timers.set(s.id, win.setTimeout(() => move(s, stepped(s, 1)), s.autoMs));
  };
  const move = (s: SwitchSpec, to: number): boolean => {
    const from = at.get(s.id)!;
    if (to !== from) {
      at.set(s.id, to);
      write(`${s.id}:${from}`);
    }
    wait(s);
    if (to !== from) options.onChange?.(s.id, s.states[to]!);
    return to !== from;
  };

  const find = (id: string) => (stopped ? undefined : switches.find((s) => s.id === id));
  const waitAll = () => switches.forEach(wait);
  write();
  waitAll();
  reduced?.addEventListener?.('change', waitAll);
  return {
    get: (id) => {
      const s = switches.find((x) => x.id === id);
      return s?.states[at.get(id)!];
    },
    set: (id, state) => {
      const s = find(id);
      const to = s ? s.states.indexOf(state) : -1;
      return s !== undefined && to >= 0 && move(s, to);
    },
    step: (id, direction) => {
      const s = find(id);
      return s !== undefined && move(s, stepped(s, direction === 'next' ? 1 : -1));
    },
    stop: () => {
      stopped = true;
      for (const t of timers.values()) win?.clearTimeout(t);
      timers.clear();
      reduced?.removeEventListener?.('change', waitAll);
    },
  };
}
