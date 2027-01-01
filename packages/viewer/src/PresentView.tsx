// Prototype player Present (v13+v18): board live penuh layar, interaksi click/press/hover/drag/afterDelay/key,
// transisi WAAPI parameterized, dan smart-animate name-path. tap/slide v13 tetap alias kompatibilitas.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resolveDocument, resolvedBoard, type Interaction, type InteractionTrigger, type LakarDocument, type ResolvedDocument, type Transition } from '@lakar/schema';
import { api, errorText } from './api';
import { docHash } from './files';
import { activityHub } from './activity';
import { boardDepKeys, ensureFaces, followsScroll, liveScroller, mountLive, RenderDepsCache, repaintAssets, stopLiveMotion } from './liveBoard';
import { Icon } from './icons';
import { interactionsAt, timedInteractions, type NodeEntry } from './interactions';
import { runTransitionPreset, wait } from './prototypeTransitions';
import { runSmartAnimate } from './prototypeSmart';

const depsCache = new RenderDepsCache((keys) => api.renderDeps(keys));
type BoardState = { boardId: string; transition?: Transition | undefined; outgoing?: { boardId: string; transition?: Transition | undefined } | undefined };
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const DRAG_PX = 8;

function nodeIndex(root: { pages: readonly { children: readonly unknown[] }[] }): Map<string, NodeEntry> {
  const m = new Map<string, NodeEntry>();
  const walk = (n: { id: string; type?: string; name?: string; children?: unknown[]; slots?: Record<string, unknown[]>; interactions?: Interaction[] }) => {
    m.set(n.id, n);
    for (const c of n.children ?? []) walk(c as never);
    for (const list of Object.values(n.slots ?? {})) for (const c of list) walk(c as never);
  };
  for (const p of root.pages) for (const b of p.children) walk(b as never);
  return m;
}
const firstBoardId = (doc: ResolvedDocument): string | undefined => doc.pages.flatMap((p) => p.children).find((b) => (b as { type?: string }).type === 'board')?.id as string | undefined;
const canonKind = (t: Transition | undefined): Transition['kind'] => (t?.kind === 'slide' ? 'slideIn' : (t?.kind ?? 'instant'));

function PresentBoard({ doc, boardId, zoom, hidden, onReady }: { doc: ResolvedDocument; boardId: string; zoom: 'fit' | 'fill' | 'full'; hidden?: boolean; onReady?: (() => void) | undefined }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string>();
  const [measured, setMeasured] = useState<number>();
  const [scale, setScale] = useState(1);
  const board = doc.pages.flatMap((p) => p.children).find((b) => (b as { id: string }).id === boardId && (b as { type?: string }).type === 'board') as { id: string; width: number; height: number | 'hug' } | undefined;
  const bh = isNum(board?.height) ? board.height : measured;
  // A board that moves with the scroll position is shown as a page: full width, with the rest below the fold.
  const page = useMemo(() => !!board && followsScroll(board as never), [board]);
  const [screenHeight, setScreenHeight] = useState(0);
  useEffect(() => {
    if (!board) return;
    const fit = () => {
      if (page) {
        const k = zoom === 'fill' ? innerWidth / board.width : zoom === 'full' ? 1 : Math.min(1, innerWidth / board.width);
        setScale(k);
        setScreenHeight(innerHeight / k);
        return;
      }
      const w = innerWidth / board.width;
      const h = innerHeight / (bh ?? 600);
      setScale(zoom === 'full' ? 1 : Math.max(0.05, zoom === 'fill' ? Math.max(w, h) : Math.min(w, h)));
    };
    fit();
    globalThis.addEventListener('resize', fit);
    return () => globalThis.removeEventListener('resize', fit);
  }, [board?.id, board?.width, bh, zoom, page]);
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !board) return;
    let live = true;
    depsCache.ensure(boardDepKeys(board as never)).then(async (d) => {
      await ensureFaces(host.ownerDocument, d.fonts);
      if (!live) return;
      const el = mountLive(host, doc, boardId, d, { animationMode: 'present', scrolls: page });
      if (!isNum(board.height)) setMeasured(el.offsetHeight || undefined);
      onReady?.();
    }).catch((e) => live && setError(errorText(e)));
    return () => { live = false; stopLiveMotion(host); };
  }, [doc, boardId, board, page]);
  if (!board) return <div className="present-error">Board not found</div>;
  const shown = page && screenHeight ? Math.min(screenHeight, bh ?? screenHeight) : (bh ?? 'auto');
  return <div className="present-board" data-board-id={boardId} style={{ width: board.width, height: shown, transform: `translate(-50%, -50%) scale(${scale})`, visibility: hidden ? 'hidden' : 'visible' }}><div ref={hostRef} className="present-host" style={{ width: board.width, height: shown }} />{error && <div className="present-error">{error}</div>}</div>;
}

const ZOOMS = ['fit', 'fill', 'full'] as const;

export function PresentView({ slug, flowId, onExit }: { slug: string; flowId?: string | undefined; onExit: () => void }) {
  const [doc, setDoc] = useState<LakarDocument>();
  const [resolved, setResolved] = useState<ResolvedDocument>();
  const [error, setError] = useState<string>();
  const [current, setCurrent] = useState<BoardState>();
  const [nav, setNav] = useState(0);
  const [hotspots, setHotspots] = useState(false);
  const [spots, setSpots] = useState<{ id: string; x: number; y: number; w: number; h: number }[]>([]);
  const [zoom, setZoom] = useState<(typeof ZOOMS)[number]>('fit');
  const [mounted, setMounted] = useState(0);
  const stackRef = useRef<string[]>([]);
  const stageRef = useRef<HTMLDivElement>(null);
  const indexRef = useRef<{ resolved: Map<string, NodeEntry>; stored: Map<string, NodeEntry> } | undefined>(undefined);
  const temporaryRef = useRef<{ trigger: 'hover' | 'press'; target: string; from: string; transition?: Transition | undefined } | undefined>(undefined);
  const pickStart = useCallback((d: LakarDocument, r: ResolvedDocument) => {
    const flow = flowId ? d.flows?.find((f) => f.id === flowId) : d.flows?.[0];
    return flow && flow.startBoardId ? flow.startBoardId : firstBoardId(r);
  }, [flowId]);

  useEffect(() => {
    let live = true;
    api.getDoc(slug).then((d) => {
      if (!live) return;
      const r = resolveDocument(d);
      setDoc(d); setResolved(r); indexRef.current = { resolved: nodeIndex(r), stored: nodeIndex(d) };
      const start = pickStart(d, r);
      if (start) setCurrent({ boardId: start }); else setError('This file has no boards to present.');
    }).catch((e) => live && setError(errorText(e)));
    return () => { live = false; };
  }, [slug, flowId, pickStart]);

  // Gambar file bersama yang selesai terunduh sesudah board dicat.
  useEffect(
    () => activityHub.listen({ onEvent: (e) => void (e.type === 'assets' && e.assets.slug === slug && e.assets.arrived && repaintAssets(document, e.assets.arrived)) }),
    [slug],
  );

  const restart = useCallback(() => {
    stackRef.current = []; temporaryRef.current = undefined;
    if (!resolved || !doc) return;
    const start = pickStart(doc, resolved);
    if (start) { setNav((n) => n + 1); setCurrent({ boardId: start }); }
  }, [doc, resolved, pickStart]);

  const go = useCallback((i: Interaction, temporary = false) => {
    if (!resolved || !current) return;
    const transition = i.transition;
    if (i.action.kind === 'openLink') { open(i.action.url, '_blank', 'noopener'); return; }
    let target: string | undefined;
    if (i.action.kind === 'navigate') target = i.action.boardId;
    else target = stackRef.current.pop();
    if (!target || !indexRef.current?.resolved.has(target)) return;
    if (!temporary) {
      if (i.action.kind === 'navigate') stackRef.current.push(current.boardId);
      if ((i.trigger === 'hover' || i.trigger === 'press') && i.action.kind === 'navigate') temporaryRef.current = { trigger: i.trigger, target, from: current.boardId, transition };
    } else temporaryRef.current = undefined;
    const kind = canonKind(transition);
    const animated = kind !== 'instant' && target !== current.boardId;
    setNav((n) => n + 1);
    setCurrent({ boardId: target, ...(transition ? { transition } : {}), outgoing: animated ? { boardId: current.boardId, ...(transition ? { transition } : {}) } : undefined });
  }, [current, resolved]);

  // Jalankan preset/smart animate setelah kedua board mounted; board keluar dibersihkan sesudah durasi transisi.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !resolved || !current?.outgoing || mounted !== nav) return;
    const transition = current.transition;
    const timer = setTimeout(() => {
      const incoming = stage.querySelector<HTMLElement>(`.present-board[data-board-id="${current.boardId}"]`) ?? undefined;
      const outgoing = stage.querySelector<HTMLElement>(`.present-board[data-board-id="${current.outgoing!.boardId}"]`) ?? undefined;
      let duration = 0;
      if (canonKind(transition) === 'smartAnimate') {
        const from = resolvedBoard(resolved, current.outgoing!.boardId);
        const to = resolvedBoard(resolved, current.boardId);
        const smart = from && to ? runSmartAnimate(stage, from, to, current.outgoing!.boardId, current.boardId, transition) : false;
        duration = runTransitionPreset(incoming, outgoing, smart ? { kind: 'dissolve', ...(transition ?? {}) } as Transition : transition);
      } else duration = runTransitionPreset(incoming, outgoing, transition);
      void wait(Math.max(20, duration + 30)).then(() => setCurrent((c) => (c?.boardId === current.boardId ? { boardId: c.boardId, ...(c.transition ? { transition: c.transition } : {}) } : c)));
    }, 30);
    return () => clearTimeout(timer);
  }, [current, resolved, mounted]);

  // Timer afterDelay: dihitung ulang tiap board aktif; interaksi pertama yang valid jalan.
  useEffect(() => {
    if (!resolved || !current || !indexRef.current) return;
    const root = indexRef.current.resolved.get(current.boardId) as ({ children?: unknown[] } & NodeEntry) | undefined;
    if (!root) return;
    const ids: string[] = [];
    const walk = (n: NodeEntry & { id?: string; children?: unknown[]; slots?: Record<string, unknown[]> }) => {
      if (n.id) ids.push(n.id);
      for (const c of n.children ?? []) walk(c as never);
      for (const list of Object.values(n.slots ?? {})) for (const c of list) walk(c as never);
    };
    walk(root as never);
    const { resolved: now, stored } = indexRef.current;
    const timers = timedInteractions(ids, (id) => interactionsAt(now, stored, id, 'afterDelay')).map((i) => setTimeout(() => go(i), i.delayMs ?? 1));
    return () => timers.forEach(clearTimeout);
  }, [resolved, current, go]);

  // Pointer triggers + revert sementara hover/press.
  useEffect(() => {
    const stage = stageRef.current; const idx = indexRef.current;
    if (!stage || !idx) return;
    const hit = (e: Event, trigger: InteractionTrigger): { el: HTMLElement; i: Interaction } | undefined => {
      for (const el of e.composedPath() as HTMLElement[]) {
        if (!(el instanceof HTMLElement) || !el.dataset.lakarId) continue;
        const ints = interactionsAt(idx.resolved, idx.stored, el.dataset.lakarId, trigger);
        if (ints.length) return { el, i: ints[0]! };
      }
      return undefined;
    };
    const hovered = new Set<HTMLElement>();
    let drag: { i: Interaction; x: number; y: number } | undefined; let dragFired = false;
    const revert = (trigger: 'hover' | 'press') => {
      const t = temporaryRef.current;
      if (t?.trigger === trigger && current?.boardId === t.target) {
        const trans = t.transition;
        temporaryRef.current = undefined;
        setNav((n) => n + 1);
        setCurrent({ boardId: t.from, ...(trans ? { transition: trans } : {}), outgoing: canonKind(trans) !== 'instant' ? { boardId: t.target, ...(trans ? { transition: trans } : {}) } : undefined });
      }
    };
    const onOver = (e: PointerEvent) => { const h = hit(e, 'hover'); if (h && !hovered.has(h.el)) { hovered.add(h.el); go(h.i); } };
    const onOut = (e: PointerEvent) => { for (const el of e.composedPath()) if (el instanceof HTMLElement) hovered.delete(el); revert('hover'); };
    const onDown = (e: PointerEvent) => { const p = hit(e, 'press'); if (p) go(p.i); const d = hit(e, 'drag'); drag = d ? { i: d.i, x: e.clientX, y: e.clientY } : undefined; dragFired = false; };
    const onMove = (e: PointerEvent) => { if (!drag || dragFired || Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) <= DRAG_PX) return; dragFired = true; go(drag.i); };
    const onUp = () => { drag = undefined; revert('press'); };
    const onClick = (e: MouseEvent) => { if (dragFired) { dragFired = false; return; } const t = hit(e, 'click'); if (t) go(t.i); };
    stage.addEventListener('click', onClick); stage.addEventListener('pointerdown', onDown); stage.addEventListener('pointermove', onMove); stage.addEventListener('pointerup', onUp); stage.addEventListener('pointercancel', onUp); stage.addEventListener('pointerover', onOver); stage.addEventListener('pointerout', onOut);
    return () => { stage.removeEventListener('click', onClick); stage.removeEventListener('pointerdown', onDown); stage.removeEventListener('pointermove', onMove); stage.removeEventListener('pointerup', onUp); stage.removeEventListener('pointercancel', onUp); stage.removeEventListener('pointerover', onOver); stage.removeEventListener('pointerout', onOut); };
  }, [resolved, current, go]);

  const orderedIds = useCallback(() => resolved ? resolved.pages.flatMap((p) => p.children).filter((b) => (b as { type?: string }).type === 'board').map((b) => (b as { id: string }).id) : [], [resolved]);
  const keyInteraction = useCallback((key: string): Interaction | undefined => {
    if (!current || !indexRef.current) return undefined;
    const root = indexRef.current.resolved.get(current.boardId) as (NodeEntry & { id: string; children?: unknown[]; slots?: Record<string, unknown[]> }) | undefined;
    if (!root) return undefined;
    const norm = (k: string) => (k.length === 1 ? k.toLowerCase() : k);
    let found: Interaction | undefined;
    const walk = (n: NodeEntry & { id: string; children?: unknown[]; slots?: Record<string, unknown[]> }) => {
      for (const i of interactionsAt(indexRef.current!.resolved, indexRef.current!.stored, n.id, 'key')) if (!found && norm(i.key ?? '') === norm(key)) found = i;
      for (const c of n.children ?? []) walk(c as never);
      for (const list of Object.values(n.slots ?? {})) for (const c of list) walk(c as never);
    };
    walk(root);
    return found;
  }, [current]);

  const stepBoard = useCallback((dir: 1 | -1) => {
    if (!current) return;
    if (dir === -1) { const prev = stackRef.current.pop(); if (prev) { setNav((n) => n + 1); setCurrent({ boardId: prev }); return; } }
    const ids = orderedIds(); const at = ids.indexOf(current.boardId); const next = ids[at + dir];
    if (at === -1 || next === undefined || !indexRef.current?.resolved.has(next)) return;
    stackRef.current.push(current.boardId); setNav((n) => n + 1); setCurrent({ boardId: next });
  }, [current, orderedIds]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const interaction = keyInteraction(e.key);
      if (interaction) { e.preventDefault(); go(interaction); return; }
      if (e.key === 'Escape') onExit();
      else if (e.key === 'r' || e.key === 'R') restart();
      else if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'n' || e.key === 'N') { e.preventDefault(); stepBoard(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); stepBoard(-1); }
      else if (e.key === 'f' || e.key === 'F') { if (document.fullscreenElement) void document.exitFullscreen(); else void document.documentElement.requestFullscreen?.(); }
      else if (e.key === 'z' || e.key === 'Z') setZoom((z) => ZOOMS[(ZOOMS.indexOf(z) + 1) % ZOOMS.length] ?? 'fit');
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [onExit, restart, stepBoard, keyInteraction, go]);

  useEffect(() => {
    if (!hotspots || !indexRef.current) { setSpots([]); return; }
    const stage = stageRef.current; const host = current ? stage?.querySelector(`.present-board[data-board-id="${current.boardId}"] .present-host`) : undefined;
    if (!stage || !host?.shadowRoot) return;
    const mark = () => {
    const sr = stage.getBoundingClientRect(); const out: { id: string; x: number; y: number; w: number; h: number }[] = [];
    host.shadowRoot!.querySelectorAll<HTMLElement>('[data-lakar-id]').forEach((el) => {
      const id = el.dataset.lakarId!;
      if (!interactionsAt(indexRef.current!.resolved, indexRef.current!.stored, id).length) return;
      const r = el.getBoundingClientRect(); out.push({ id, x: r.left - sr.left, y: r.top - sr.top, w: r.width, h: r.height });
    });
    setSpots(out);
    };
    mark();
    const scroller = liveScroller(host as HTMLElement);
    scroller?.addEventListener('scroll', mark, { passive: true });
    return () => scroller?.removeEventListener('scroll', mark);
  }, [hotspots, current, resolved, mounted]);

  if (error) return <div className="present"><div className="present-empty"><strong>Cannot present this file</strong><span>{error}</span><button type="button" onClick={onExit}>Back to file</button></div></div>;
  const boardName = current && indexRef.current?.resolved.get(current.boardId)?.name;
  return <div className="present" role="application" aria-label="Present">
    <div ref={stageRef} className="present-stage">
      {resolved && current?.outgoing && <PresentBoard key={`${current.outgoing.boardId}:${nav - 1}`} doc={resolved} boardId={current.outgoing.boardId} zoom={zoom} />}
      {resolved && current && <PresentBoard key={`${current.boardId}:${nav}`} doc={resolved} boardId={current.boardId} zoom={zoom} onReady={() => setMounted(nav)} />}
      {!resolved && <Icon name="loaderCircle" size={26} className="spin" />}
      {hotspots && spots.map((s) => <span key={s.id} className="present-hotspot" style={{ left: s.x, top: s.y, width: s.w, height: s.h }} />)}
    </div>
    <div className="present-bar">
      <button type="button" className="present-btn" onClick={onExit} title="Exit presentation (Esc)" aria-label="Exit presentation"><Icon name="x" size={14} /></button>
      <span className="present-title">{boardName ?? slug}</span>
      <button type="button" className={`present-btn${hotspots ? ' active' : ''}`} onClick={() => setHotspots((h) => !h)} aria-pressed={hotspots} title="Show hotspots"><Icon name="pointer" size={14} /></button>
      <button type="button" className="present-btn" onClick={restart} title="Restart (R)"><Icon name="rotateCcw" size={14} /></button>
      <a className="present-btn" href={docHash(slug)} title="Open in editor"><Icon name="pencil" size={14} /></a>
    </div>
  </div>;
}
