// Prototype kode di canvas (spec-code-prototype): halaman HTML/CSS/JS tulisan agen yang dimainkan langsung di tempatnya.
// Isi berjalan di iframe `sandbox` ber-origin opaque (`buildPrototypeDocument`, @lakar/schema): tanpa akses ke
// aplikasi, cookie, atau lakard. Diam = beku di posisi terakhir (`pause`); klik isi atau Play = jalan; Esc di dalam
// halaman (`stop`) atau klik di luar = beku lagi. Seleksi lewat judul: geser, ubah ukuran, ganti nama, hapus.
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { CODE_PROTOTYPE_NAME_MAX, CODE_PROTOTYPE_SANDBOX, buildPrototypeDocument, prototypeAssets, type CodePrototype, type DocOp } from '@lakar/schema';
import type { ToastState } from './AddLayer';
import { copyText } from './copy';
import { Menu, type Item } from './FileMenu';
import { viewerHost } from './host';
import { Icon } from './icons';
import type { Camera } from './viewState';

/** Lebar layar Phone (px); tombolnya hanya ada untuk prototype yang lebih lebar dari ini. */
export const PHONE_WIDTH = 390;
/** Jeda sebelum prototype yang tidak dimainkan dibekukan: animasi masuk sempat selesai. */
export const SETTLE_MS = 1200;
const SIZE_MIN = 120;
const SIZE_MAX = 10000;
/** Lebar bar (px layar) minimum supaya semua kontrol muat; di bawahnya hanya Play dan menu. */
const BAR_FULL = 230;
const BAR_MIN = 90;

/** Prompt untuk agen: prototype baru dari board. */
export const createPrototypePrompt = (slug: string, board: { id: string; name: string }): string =>
  [
    `Build a live prototype of the board "${board.name}" in Lakar.`,
    '',
    `1. Open the document: open_doc with slug "${slug}".`,
    `2. Read the design: screenshot and export_code for board ${board.id}. Match its layout, copy, colors, fonts and images.`,
    `3. Create it with write_prototype, sourceId "${board.id}". Make it scroll, and make every control work: navigation, buttons, tabs, accordions, forms, hover states. Add motion where it helps.`,
    '4. Check it with screenshot_prototype at the default width, at width 390, and after clicks. Fix every error in console.',
  ].join('\n');

/** Prompt untuk agen: ubah prototype yang ada; pengguna menambahkan perubahannya di akhir. */
export const updatePrototypePrompt = (slug: string, p: { id: string; name: string }): string =>
  [
    `Update the live prototype "${p.name}" (${p.id}) in the Lakar document "${slug}".`,
    `Open the document with open_doc, read it with read_prototype, change it with write_prototype (id and edits), then check it with screenshot_prototype.`,
    '',
    'Change: ',
  ].join('\n');

const assetCache = new Map<string, Promise<string | undefined>>();
/** Aset dokumen sebagai data URI (origin opaque tidak bisa memuat `/assets/*` di workspace ber-cookie). */
function assetData(sha: string): Promise<string | undefined> {
  let hit = assetCache.get(sha);
  if (!hit) {
    hit = viewerHost()
      .fetch(`/assets/${sha}`)
      .then(async (r) => {
        if (!r.ok) return undefined;
        const blob = await r.blob();
        return new Promise<string>((resolve, reject) => {
          const f = new FileReader();
          f.onload = () => resolve(String(f.result));
          f.onerror = () => reject(f.error ?? new Error('aset tidak terbaca'));
          f.readAsDataURL(blob);
        });
      })
      .catch(() => undefined);
    // Gagal tidak diingat: dicoba lagi saat prototype dimuat berikutnya.
    void hit.then((v) => v === undefined && assetCache.delete(sha));
    assetCache.set(sha, hit);
  }
  return hit;
}

/** `srcdoc` untuk `html`, dan nomor muatannya; `undefined` selama aset pertama dimuat (muatan lama tetap tampil). */
function useSrcDoc(html: string, enabled: boolean): { doc: string; n: number } | undefined {
  const [state, setState] = useState<{ doc: string; n: number } | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    let stale = false;
    const setDoc = (doc: string) => setState((s) => ({ doc, n: (s?.n ?? 0) + 1 }));
    const shas = prototypeAssets(html);
    if (!shas.length) setDoc(buildPrototypeDocument(html));
    else {
      void Promise.all(shas.map(async (s) => [s, await assetData(s)] as const)).then((all) => {
        if (!stale) setDoc(buildPrototypeDocument(html, { assets: new Map(all.flatMap(([s, d]) => (d ? [[s, d] as const] : []))) }));
      });
    }
    return () => {
      stale = true;
    };
  }, [html, enabled]);
  return state;
}

type Box = { x: number; y: number; width: number; height: number };
const clampSize = (n: number) => Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(n)));

export type PrototypeLayerProps = {
  prototypes: readonly CodePrototype[];
  slug: string;
  cam: Camera;
  /** Ukuran canvas (px): prototype di luar layar tidak dimuat sampai didekati. */
  view: { w: number; h: number };
  /** Prototype yang sedang dimainkan (state di Canvas: tap sentuh dan klik di luar diurus di sana). */
  playing: string | undefined;
  onPlay: (id: string | undefined) => void;
  /** Tool Select aktif: klik mouse milik layer ini; tool lain (Hand, Comment, sisip) tetap milik canvas. */
  interactive: boolean;
  editable: boolean;
  selectedId: string | undefined;
  onSelect: (id: string | undefined) => void;
  onCommit?: ((ops: DocOp[], description: string) => Promise<number | undefined>) | undefined;
  onToast?: ((t: ToastState) => void) | undefined;
  /** Pratinjau versi: tidak ada yang ditampilkan, tetapi yang sudah dikenal tetap diingat. */
  hidden?: boolean;
  /** Prototype baru muncul selama canvas terbuka. */
  onAppear?: ((p: CodePrototype) => void) | undefined;
};

export function PrototypeLayer(props: PrototypeLayerProps) {
  const { prototypes, hidden, onAppear } = props;
  // Yang sudah ada saat canvas dibuka tidak dianimasikan.
  const known = useRef<Set<string> | null>(null);
  known.current ??= new Set(prototypes.map((p) => p.id));
  const fresh = useRef(new Set<string>());
  for (const p of prototypes) {
    if (known.current.has(p.id)) continue;
    known.current.add(p.id);
    fresh.current.add(p.id);
  }
  const appear = useRef(onAppear);
  appear.current = onAppear;
  const seen = useRef(new Set<string>());
  useEffect(() => {
    for (const p of prototypes) {
      if (!fresh.current.has(p.id) || seen.current.has(p.id)) continue;
      seen.current.add(p.id);
      appear.current?.(p);
    }
  }, [prototypes]);
  if (hidden) return null;
  return prototypes.map((p) => <PrototypeFrame key={p.id} {...props} p={p} fresh={fresh.current.has(p.id)} />);
}

function PrototypeFrame({ p, fresh, slug, cam, view, playing: playingId, onPlay, interactive, editable, selectedId, onSelect, onCommit, onToast }: PrototypeLayerProps & { p: CodePrototype; fresh: boolean }) {
  const playing = playingId === p.id;
  const selected = selectedId === p.id;
  const canEdit = editable && onCommit !== undefined;
  const frame = useRef<HTMLIFrameElement>(null);
  const playBtn = useRef<HTMLButtonElement>(null);
  /** Kotak pratinjau selama digeser/di-resize dan sampai commit termuat. */
  const [draft, setDraft] = useState<Box | undefined>(undefined);
  const [phone, setPhone] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [menu, setMenu] = useState<{ x: number; y: number } | undefined>(undefined);
  const [renaming, setRenaming] = useState(false);
  /** Commit yang belum dijawab: selama itu pratinjau tidak dilepas (panah beruntun tidak kehilangan langkah). */
  const pending = useRef(0);
  useEffect(() => {
    if (!pending.current) setDraft(undefined);
  }, [p.x, p.y, p.width, p.height]);

  const box = draft ?? p;
  const wide = box.width > PHONE_WIDTH;
  const width = phone && wide ? PHONE_WIDTH : box.width;
  const left = cam.x + box.x * cam.z;
  const top = cam.y + box.y * cam.z;
  const w = width * cam.z;
  const h = box.height * cam.z;

  // Muat saat pertama mendekati layar, lalu tetap terpasang (posisi scroll dan isi tidak hilang saat di-pan).
  const near = view.w > 0 && left < view.w * 2 && left + w > -view.w && top < view.h * 2 && top + h > -view.h;
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (near) setMounted(true);
  }, [near]);
  const page = useSrcDoc(p.html, mounted);
  // Reveal: prototype baru, atau kodenya diganti selama canvas terbuka.
  const reveal = page !== undefined && (fresh || page.n > 1);

  const playingRef = useRef(playing);
  playingRef.current = playing;
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Origin iframe opaque, jadi targetOrigin hanya bisa '*'; pesannya tidak membawa data.
  const post = (lakar: 'play' | 'pause') => frame.current?.contentWindow?.postMessage({ lakar }, '*');
  useEffect(() => () => clearTimeout(settle.current), []);
  const frameUrl = viewerHost().prototypeFrameUrl;
  /** iframe yang isinya sudah dikirim (jalur `prototypeFrameUrl`). */
  const filled = useRef<HTMLIFrameElement | null>(null);
  const onLoad = () => {
    clearTimeout(settle.current);
    if (frameUrl !== undefined && filled.current !== frame.current) {
      // Halaman wadah siap; `load` kedua datang sesudah isi prototype ditulis.
      filled.current = frame.current;
      frame.current?.contentWindow?.postMessage({ lakarHtml: page?.doc }, '*');
      return;
    }
    if (playingRef.current) frame.current?.focus({ preventScroll: true });
    else settle.current = setTimeout(() => !playingRef.current && post('pause'), SETTLE_MS);
  };
  const wasPlaying = useRef(false);
  useLayoutEffect(() => {
    if (playing === wasPlaying.current) return;
    wasPlaying.current = playing;
    clearTimeout(settle.current);
    post(playing ? 'play' : 'pause');
    if (playing) frame.current?.focus({ preventScroll: true });
    else if (document.activeElement === frame.current) playBtn.current?.focus({ preventScroll: true });
  }, [playing]);
  // Berhenti: Esc di dalam halaman (hanya pesan dari iframe ini yang diterima), Esc di aplikasi (mis. fokus di tombol
  // bar), dan klik di mana pun di luar prototype, termasuk panel samping.
  useEffect(() => {
    if (!playing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.modal-scrim, .menu-layer')) return;
      e.preventDefault();
      e.stopPropagation();
      onPlay(undefined);
    };
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Element && e.target.closest(`[data-code-prototype="${p.id}"]`))) onPlay(undefined);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown, true);
    const onMessage = (e: MessageEvent) => {
      if (e.source && e.source === frame.current?.contentWindow && (e.data as { lakar?: unknown } | null)?.lakar === 'stop') onPlay(undefined);
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('message', onMessage);
    };
  }, [playing, onPlay, p.id]);

  const commit = (patch: Partial<Box> & { name?: string }, description: string) => {
    if (!onCommit) return;
    pending.current++;
    void onCommit([{ op: 'updateCodePrototype', id: p.id, patch }], description).then((rev) => {
      pending.current--;
      if (rev === undefined) setDraft(undefined);
    });
  };
  const remove = () => {
    onSelect(undefined);
    if (playing) onPlay(undefined);
    void onCommit?.([{ op: 'removeCodePrototype', id: p.id }], `Delete prototype ${p.name}`);
  };
  // Terpilih: Delete menghapus, panah menggeser, Esc melepas. Fase capture: mendahului shortcut layer milik Viewer.
  const keys = useRef<(e: KeyboardEvent) => boolean>(() => false);
  keys.current = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    if (e.key === 'Escape') {
      onSelect(undefined);
      return true;
    }
    if (!canEdit) return false;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      remove();
      return true;
    }
    const step = e.shiftKey ? 10 : 1;
    const dir = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!dir) return false;
    const next = { x: box.x + dir[0]!, y: box.y + dir[1]!, width: box.width, height: box.height };
    setDraft(next);
    commit({ x: next.x, y: next.y }, `Move prototype ${p.name}`);
    return true;
  };
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.composedPath()[0];
      if (t instanceof HTMLElement && (t.matches('input, textarea, select') || t.isContentEditable)) return;
      if (document.querySelector('.modal-scrim, .menu-layer')) return;
      if (!keys.current(e)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [selected]);

  /** Pointer milik layer ini (bukan pan, pinch, atau tool lain di canvas). */
  const mine = (e: ReactPointerEvent) => interactive && e.button === 0 && e.pointerType !== 'touch';
  const gesture = useRef<{ id: number; x: number; y: number; from: Box; box?: Box; resize: boolean } | undefined>(undefined);
  const start = (e: ReactPointerEvent<HTMLElement>, resize: boolean) => {
    if (!mine(e)) return;
    e.stopPropagation();
    onSelect(p.id);
    if (!canEdit) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: { x: box.x, y: box.y, width, height: box.height }, resize };
  };
  const move = (e: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    e.stopPropagation();
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (!g.box && Math.hypot(dx, dy) < 3) return;
    g.box = g.resize
      ? { ...g.from, width: clampSize(g.from.width + dx / cam.z), height: clampSize(g.from.height + dy / cam.z) }
      : { ...g.from, width: box.width, x: Math.round(g.from.x + dx / cam.z), y: Math.round(g.from.y + dy / cam.z) };
    if (g.resize) setPhone(false);
    setDraft(g.box);
  };
  const end = (e: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    e.stopPropagation();
    gesture.current = undefined;
    if (!g.box) return;
    if (e.type === 'pointercancel') setDraft(undefined);
    else if (g.resize) commit({ width: g.box.width, height: g.box.height }, `Resize prototype ${p.name}`);
    else commit({ x: g.box.x, y: g.box.y }, `Move prototype ${p.name}`);
  };
  const drag = (resize: boolean) => ({ onPointerDown: (e: ReactPointerEvent<HTMLElement>) => start(e, resize), onPointerMove: move, onPointerUp: end, onPointerCancel: end });

  const copy = (text: string, message: string) =>
    void copyText(text).then(
      () => onToast?.({ message, kind: 'info' }),
      () => onToast?.({ message: 'Couldn’t copy to the clipboard.', kind: 'error' }),
    );
  const items = (): Item[] => {
    const run = (fn: () => void) => () => {
      setMenu(undefined);
      fn();
    };
    return [
      ...(canEdit ? [{ label: 'Copy prompt to update', icon: 'copy' as const, run: run(() => copy(updatePrototypePrompt(slug, p), 'Prompt copied. Paste it to your agent and add your change.')) }] : []),
      { label: 'Copy code', icon: 'code', run: run(() => copy(p.html, 'Prototype code copied')) },
      ...(canEdit
        ? [
            { label: 'Rename', icon: 'pencil' as const, run: run(() => setRenaming(true)) },
            { label: 'Delete', icon: 'trash' as const, shortcut: 'Del', danger: true, separator: true, run: run(remove) },
          ]
        : []),
    ];
  };
  const full = w >= BAR_FULL;
  return (
    <div className={`code-proto${playing ? ' playing' : ''}${selected ? ' selected' : ''}`} data-code-prototype={p.id} style={{ left, top, width: w, height: h }}>
      <div className="code-proto-bar" style={{ width: Math.max(w, BAR_MIN) }}>
        {renaming ? (
          <input
            className="code-proto-rename canvas-overlay-ui"
            aria-label="Prototype name"
            defaultValue={p.name}
            maxLength={CODE_PROTOTYPE_NAME_MAX}
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') e.currentTarget.value = p.name;
              if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
            }}
            onBlur={(e) => {
              const name = e.currentTarget.value.trim();
              setRenaming(false);
              if (name && name !== p.name) commit({ name }, `Rename prototype ${name}`);
            }}
          />
        ) : (
          <div className="code-proto-name" title={p.name} {...drag(false)} onDoubleClick={() => canEdit && setRenaming(true)}>
            <Icon name="code" size={12} />
            <span>{p.name}</span>
          </div>
        )}
        <div className="code-proto-tools canvas-overlay-ui" role="toolbar" aria-label={`${p.name} controls`}>
          {full && wide && (
            <>
              <button type="button" aria-label="Full width" title="Full width" aria-pressed={!phone} onClick={() => setPhone(false)}>
                <Icon name="monitor" size={13} />
              </button>
              <button type="button" aria-label="Phone width" title={`Phone width (${PHONE_WIDTH}px)`} aria-pressed={phone} onClick={() => setPhone(true)}>
                <Icon name="smartphone" size={13} />
              </button>
              <span className="gap" />
            </>
          )}
          {full && (
            <button type="button" aria-label="Restart" title="Restart" onClick={() => setNonce((n) => n + 1)}>
              <Icon name="rotateCcw" size={13} />
            </button>
          )}
          <button ref={playBtn} type="button" className="play" aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause (Esc)' : 'Play'} onClick={() => onPlay(playing ? undefined : p.id)}>
            <Icon name={playing ? 'pause' : 'play'} size={13} />
          </button>
          <button
            type="button"
            aria-label="More"
            title="More"
            aria-haspopup="menu"
            aria-expanded={menu !== undefined}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ x: r.left, y: r.bottom + 4 });
            }}
          >
            <Icon name="ellipsis" size={13} />
          </button>
        </div>
      </div>
      <div key={page?.n} className={`code-proto-view${reveal ? ' reveal' : ''}`}>
        {page && (
          <iframe
            key={nonce}
            ref={frame}
            title={p.name}
            sandbox={CODE_PROTOTYPE_SANDBOX}
            referrerPolicy="no-referrer"
            {...(frameUrl !== undefined ? { src: frameUrl } : { srcDoc: page.doc })}
            inert={!playing}
            onLoad={onLoad}
            style={{ width, height: box.height, transform: `scale(${cam.z})` }}
          />
        )}
        {!playing && (
          <button
            type="button"
            className="code-proto-cover"
            data-prototype-cover={p.id}
            aria-label={`Play ${p.name}`}
            onPointerDown={(e) => mine(e) && e.stopPropagation()}
            onClick={(e) => (interactive || e.detail === 0) && onPlay(p.id)}
          >
            {w >= 120 && h >= 80 && (
              <span>
                <Icon name="play" size={12} />
                Click to play
              </span>
            )}
          </button>
        )}
      </div>
      {reveal && <div key={`line:${page.n}`} className="code-proto-line" aria-hidden="true" />}
      {selected && canEdit && <div className="code-proto-resize" title="Resize" {...drag(true)} />}
      {menu && (
        <div className="canvas-overlay-ui">
          <Menu x={menu.x} y={menu.y} items={items()} onClose={() => setMenu(undefined)} />
        </div>
      )}
    </div>
  );
}
