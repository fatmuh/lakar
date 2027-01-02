// Playing a board in place on the canvas: the Play / Pause / Restart buttons on its head, and what keys and clicks do
// while it runs. Nothing here touches the document; stopping mounts the board again the way editing needs it.
import { useEffect, useRef } from 'react';
import type { Interaction, InteractionTrigger } from '@lakar/schema';
import { Icon } from './icons';
import { timedInteractions, type Fired } from './interactions';
import { inPlace } from './liveBoard';

/** Tallest a board of this width stays while it plays; the rest scrolls inside, as in a browser window. */
export const playHeight = (width: number): number => Math.max(900, Math.round(width * 0.625));
/** Narrowest board (screen px) that still has room for the buttons next to its name. */
export const PLAY_TOOLS_MIN = 72;

/** The board being played; `run` goes up on every restart. */
export type BoardPlay = { id: string; run: number };

export function BoardPlayTools({ name, playing, left, top, onPlay, onPause, onRestart }: { name: string; playing: boolean; left: number; top: number; onPlay: () => void; onPause: () => void; onRestart: () => void }) {
  return (
    <div className={`board-play-tools code-proto-tools canvas-overlay-ui${playing ? ' playing' : ''}`} style={{ left, top }} role="group" aria-label={`${name} playback`}>
      {playing && (
        <button type="button" onClick={onRestart} title="Restart" aria-label="Restart">
          <Icon name="rotateCcw" size={13} />
        </button>
      )}
      <button type="button" className="play" onClick={playing ? onPause : onPlay} title={playing ? 'Pause (Esc)' : 'Play'} aria-label={playing ? 'Pause' : 'Play'}>
        <Icon name={playing ? 'pause' : 'play'} size={13} />
      </button>
    </div>
  );
}

/** Interactions that run while a board plays in place. Hover and drag ones need the full Present view. */
export const PLAY_TRIGGERS: ReadonlySet<InteractionTrigger> = new Set(['click', 'tap', 'press', 'key', 'afterDelay']);

type Lookup = (id: string, trigger: InteractionTrigger) => Interaction[];
const ZOOM_KEYS = new Set(['=', '+', '-', '0']);

/**
 * Runs the `afterDelay` interactions of a board once per `visit` (undefined = no board). One that acts on the board
 * itself waits until the board is mounted.
 */
export function useTimed(visit: unknown, mounted: boolean, timed: () => readonly Fired[], run: (fired: Fired) => void): void {
  const latest = useRef({ mounted, timed, run });
  latest.current = { mounted, timed, run };
  const waiting = useRef<Fired[]>([]);
  useEffect(() => {
    if (visit === undefined) return;
    const fire = (f: Fired) => {
      if (inPlace(f.i.action) && !latest.current.mounted) waiting.current.push(f);
      else latest.current.run(f);
    };
    const timers = latest.current.timed().map((f) => setTimeout(() => fire(f), f.i.delayMs ?? 1));
    return () => {
      timers.forEach(clearTimeout);
      waiting.current = [];
    };
  }, [visit]);
  useEffect(() => {
    if (mounted) for (const f of waiting.current.splice(0)) latest.current.run(f);
  }, [mounted]);
}

/**
 * Input while a board plays. Esc and a press outside the board stop it. Other keys belong to the board, so editor
 * shortcuts (Delete, undo, tools) cannot change the document behind it; zooming still works.
 */
export function useBoardPlay({
  play,
  mounted,
  nodeIds,
  lookup,
  onInteraction,
  onStop,
}: {
  play: BoardPlay | undefined;
  /** The board of this play is on screen. */
  mounted: boolean;
  /** Ids of everything on the playing board. */
  nodeIds: () => readonly string[];
  lookup: Lookup;
  onInteraction: (fired: Fired) => void;
  onStop: () => void;
}): void {
  const latest = useRef({ nodeIds, lookup, onInteraction, onStop });
  latest.current = { nodeIds, lookup, onInteraction, onStop };
  useTimed(play, mounted, () => timedInteractions(nodeIds(), (id) => lookup(id, 'afterDelay')), onInteraction);
  useEffect(() => {
    if (!play) return;
    const inside = (e: Event) => e.target instanceof Element && e.target.closest(`[data-board="${CSS.escape(play.id)}"], .board-play-tools, .view-controls, .menu-layer`) !== null;
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('.modal-scrim, .menu-layer')) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        latest.current.onStop();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && ZOOM_KEYS.has(e.key)) return;
      const t = e.composedPath()[0];
      if (t instanceof HTMLElement && (t.isContentEditable || t.matches('input, textarea, select'))) return;
      e.stopImmediatePropagation();
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const same = (k: string) => (k.length === 1 ? k.toLowerCase() : k) === (e.key.length === 1 ? e.key.toLowerCase() : e.key);
      const hit = latest.current.nodeIds().flatMap((from) => latest.current.lookup(from, 'key').map((i) => ({ i, from }))).find(({ i }) => same(i.key ?? ''));
      if (!hit) return;
      e.preventDefault();
      latest.current.onInteraction(hit);
    };
    const at = (e: Event, trigger: InteractionTrigger): Fired | undefined => {
      for (const el of e.composedPath()) {
        const id = el instanceof HTMLElement ? el.dataset.lakarId : undefined;
        const i = id ? latest.current.lookup(id, trigger)[0] : undefined;
        if (id && i) return { i, from: id };
      }
      return undefined;
    };
    const onDown = (e: PointerEvent) => {
      if (!inside(e)) {
        latest.current.onStop();
        return;
      }
      const hit = e.button === 0 ? at(e, 'press') : undefined;
      if (hit) latest.current.onInteraction(hit);
    };
    const onClick = (e: MouseEvent) => {
      const hit = at(e, 'click');
      if (hit) latest.current.onInteraction(hit);
    };
    // Pasting arrives as its own event, whatever happened to the key press.
    const onPaste = (e: Event) => {
      const t = e.composedPath()[0];
      if (t instanceof HTMLElement && (t.isContentEditable || t.matches('input, textarea, select'))) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('paste', onPaste, true);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('paste', onPaste, true);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('click', onClick, true);
    };
  }, [play]);
}

/** Whether a wheel event over a playing board should scroll the board instead of moving the canvas. */
export const scrollsInside = (scroller: HTMLElement | undefined): boolean => scroller !== undefined && scroller.scrollHeight > scroller.clientHeight + 1;
