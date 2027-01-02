// Exports that cannot carry switches (v27): Flutter, and a layer without its board. They show the board the way it first
// appears: the looks of the initial states are written into the stored document before anything else reads it, so the
// generator sees ordinary layers. A document without switches is returned as it is. React exports of a whole board keep
// the switches (states.ts).
import { activeStateStyles, expandBreakpoints, expandInstances, switchStart, visitStored, type ExpandedBoardNode, type ExpandedChildNode, type KeyframeProps, type LakarDocument, type StateStyle } from '@lakar/schema';
import { layerName } from './names.js';
import { everySwitch } from './states.js';
import { locate, type CodegenWarning } from './tree.js';

type Bag = Record<string, unknown>;
type Matrix = readonly number[];

/** Fields a look may write. */
const FIELDS = ['hidden', 'opacity', 'blur', 'fills', 'color', 'stroke', 'radius', 'width', 'height', 'letterSpacing', 'shadows', 'transform'] as const;

const times = (m: Matrix, n: Matrix): Matrix => {
  const [a, b, c, d, e, f] = m as [number, number, number, number, number, number];
  const [g, h, i, j, k, l] = n as [number, number, number, number, number, number];
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
};
const turn = (deg: number): Matrix => {
  const r = (deg * Math.PI) / 180;
  return [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];
};
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * The layer's own matrix with the motion values of a look folded in. CSS applies them outside the layer's rotation and
 * mirroring, while the document's matrix comes after those, hence the change of base. Undefined = 3D, which has no equivalent.
 */
function transformWith(n: Bag, p: KeyframeProps): Bag | undefined {
  const own = (n.transform as { matrix?: Matrix } | undefined)?.matrix;
  if ((own && own.length !== 6) || (p.matrix && p.matrix.length !== 6) || (p.rotate !== undefined && !isNum(p.rotate))) return undefined;
  const scale = p.scale === undefined ? [1, 1] : isNum(p.scale) ? [p.scale, p.scale] : p.scale;
  const moved = times(times([1, 0, 0, 1, ...(p.translate ?? [0, 0])], turn((p.rotate as number | undefined) ?? 0)), [scale[0]!, 0, 0, scale[1]!, 0, 0]);
  const flip: Matrix = [n.flipX === true ? -1 : 1, 0, 0, n.flipY === true ? -1 : 1, 0, 0];
  const r = isNum(n.rotation) ? n.rotation : 0;
  const tan = (deg: number) => Math.tan((deg * Math.PI) / 180);
  const all = [flip, turn(-r), moved, turn(r), flip, own ?? [1, 0, 0, 1, 0, 0], p.skew ? [1, tan(p.skew[1]), tan(p.skew[0]), 1, 0, 0] : [1, 0, 0, 1, 0, 0], (p.matrix as Matrix | undefined) ?? [1, 0, 0, 1, 0, 0]].reduce(times);
  return { ...(n.transform as Bag | undefined), matrix: all.map((v) => +v.toFixed(6) + 0) };
}

/** What the looks in `active` change on layer `n`, as ordinary fields; `skipped` gets the values without an equivalent. */
function fieldsOf(n: Bag, active: readonly StateStyle[], skipped: Set<string>): Bag {
  const p = Object.assign({}, ...active.map((s) => s.props ?? {})) as KeyframeProps;
  const out: Bag = {};
  const box = n.type === 'frame' || n.type === 'rect' || (n.type === 'ellipse' && n.arc === undefined);
  const letters = n.type === 'text' || n.type === 'icon';
  const used = new Set<string>();
  const put = (key: keyof KeyframeProps, field: string, value: unknown, when = true) => {
    if (p[key] === undefined || !when) return;
    used.add(key);
    out[field] = value;
  };
  if (active.some((s) => s.hidden)) out.hidden = true;
  put('opacity', 'opacity', p.opacity);
  put('blur', 'blur', p.blur);
  put('shadows', 'shadows', p.shadows);
  put('width', 'width', p.width);
  put('height', 'height', p.height);
  put('radius', 'radius', p.radius, n.type === 'frame' || n.type === 'rect');
  put('letterSpacing', 'letterSpacing', p.letterSpacing, n.type === 'text');
  put('strokeColor', 'stroke', { ...(n.stroke as Bag | undefined), color: p.strokeColor }, n.stroke !== undefined);
  put('fill', 'color', p.fill, letters);
  put('color', 'color', p.color, letters);
  const fills = Array.isArray(n.fills) ? (n.fills as Bag[]) : [];
  put('fill', 'fills', [{ type: 'solid', color: p.fill }, ...fills.slice(1)], (box || n.type === 'path' || n.type === 'ellipse') && (!fills.length || fills[0]!.type === 'solid'));
  const motion = (['translate', 'rotate', 'scale', 'skew', 'matrix'] as const).filter((k) => p[k] !== undefined);
  const transform = motion.length ? transformWith(n, p) : undefined;
  if (transform) {
    out.transform = transform;
    motion.forEach((k) => used.add(k));
  }
  for (const k of Object.keys(p)) if (!used.has(k)) skipped.add(k);
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Whether React code of `nodeId` is written with switches in mind: it is a board, and some board of the document has them.
 * The board may have none itself, but the components it shares with the others are written the same.
 */
export function keepsSwitches(doc: LakarDocument, nodeId: string): boolean {
  const boards = doc.pages.flatMap((p) => p.children).filter((b) => b.type === 'board');
  return boards.some((b) => b.id === nodeId) && everySwitch(doc).length > 0;
}

/** The document with the board of `nodeId` in its initial states and no switches left, plus what the export leaves out. */
export function stillDocument(doc: LakarDocument, nodeId: string): { doc: LakarDocument; warnings: CodegenWarning[] } {
  let used = doc.pages.some((p) => p.children.some((b) => b.type === 'board' && b.switches !== undefined));
  visitStored(doc, ({ node }) => void (used ||= node.stateStyles !== undefined || (node.type === 'instance' && JSON.stringify(node.overrides ?? {}).includes('"stateStyles"'))));
  if (!used) return { doc, warnings: [] };

  const out = JSON.parse(JSON.stringify(doc)) as LakarDocument;
  const expand = (d: LakarDocument) => expandBreakpoints(expandInstances(d));
  const hit = locate(expand(out), nodeId);
  const baseId = hit && (hit.board.breakpoint?.baseId ?? hit.board.id);
  const warnings: CodegenWarning[] = [];
  const stored = new Map<string, Bag>();
  visitStored(out, ({ node }) => void stored.set(node.id as string, node as Bag));
  const boards = out.pages.flatMap((p) => p.children).filter((b) => b.type === 'board');
  for (const b of boards) stored.set(b.id, b as Bag);

  /** Every layer of a board as it first shows, by address. */
  const wanted = (board: ExpandedBoardNode): Map<string, Bag> => {
    const shown = switchStart(board);
    const list = new Map<string, Bag>();
    const walk = (n: ExpandedChildNode) => {
      const active = activeStateStyles(n.stateStyles, shown);
      const skipped = new Set<string>();
      list.set(n.id, active.length ? { ...n, ...fieldsOf(n as unknown as Bag, active, skipped) } : (n as unknown as Bag));
      if (skipped.size) warnings.push({ code: 'switch-state-skipped', nodeId: n.id, message: `The first state of ${JSON.stringify(layerName(n.name))} changes ${[...skipped].join(', ')}; the export shows the layer without that.` });
      if (n.type === 'frame') n.children.forEach(walk);
    };
    board.children.forEach(walk);
    return list;
  };
  const boardOf = (id: string) => expand(out).pages.flatMap((p) => p.children as ExpandedBoardNode[]).find((b) => b.id === id);

  // The base board first: its breakpoint boards show the same layers.
  const ids = baseId ? [baseId, ...boards.filter((b) => b.type === 'board' && b.breakpoint?.baseId === baseId).map((b) => b.id)] : [];
  const goals = ids.flatMap((id) => {
    const board = boardOf(id);
    return board?.type === 'board' && board.switches?.length ? [{ id, layers: wanted(board), name: board.name }] : [];
  });
  for (const { id, layers } of goals) {
    for (const [address, want] of layers) {
      const own = stored.get(address);
      if (own && own.type !== 'instance') for (const k of FIELDS) if (!same(own[k], want[k])) own[k] = want[k];
    }
    // Layers of an instance or a breakpoint board are copies: where they differ from the original now, they get an override.
    const walk = (n: ExpandedChildNode) => {
      const want = layers.get(n.id);
      const [owner, ...rest] = n.id.split('/');
      const holder = stored.get(owner!);
      if (want && holder && (holder.type === 'instance' || holder.type === 'board')) {
        const patch = Object.fromEntries(FIELDS.filter((k) => !same((n as unknown as Bag)[k], want[k])).map((k) => [k, want[k] ?? null]));
        if (Object.keys(patch).length) {
          const at = (holder.type === 'board' ? (holder.breakpoint as Bag) : holder) as { overrides?: Record<string, Bag> };
          const key = rest.join('/') || (holder.componentId as string);
          at.overrides = { ...at.overrides, [key]: { ...at.overrides?.[key], ...patch } };
        }
      }
      if (n.type === 'frame') n.children.forEach(walk);
    };
    boardOf(id)?.children.forEach(walk);
  }
  const shownBoard = goals.find((g) => g.id === hit?.board.id);
  if (shownBoard) {
    warnings.unshift({
      code: 'switch-not-exported',
      nodeId: shownBoard.id,
      message: `The switches of ${JSON.stringify(layerName(shownBoard.name))} are not in this export: the code shows each of them in its first state, and clicks that move them do nothing.`,
    });
  }

  for (const node of stored.values()) {
    delete node.switches;
    delete node.stateStyles;
    for (const layer of Object.values((node.overrides ?? (node.breakpoint as Bag | undefined)?.overrides ?? {}) as Record<string, Bag>)) delete layer.stateStyles;
  }
  return { doc: out, warnings: [...new Map(warnings.map((w) => [`${w.code} ${w.nodeId}`, w])).values()] };
}
