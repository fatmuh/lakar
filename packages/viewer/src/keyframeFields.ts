// The keyframe properties added in schema v26, described as small text fields for the Animation panel: how each value is
// shown, parsed, and started. Pure; the panel only renders what is listed here.
import type { KeyframeProps, KeyframeStep } from '@lakar/schema';
import { formatNumber, parseHex, parseNumber } from './designValues.js';

type Prop = keyof KeyframeProps;
type Value = NonNullable<KeyframeProps[Prop]>;
type Length = number | { pct: number };
/** One text field of a property. `write` gets the whole current value and returns the next one, or undefined if the text is not valid. */
export type KeyframeInput = { label: string; read: (v: Value) => string; write: (v: Value, text: string) => Value | undefined; hint: string; mono?: boolean };
export type KeyframeField = { prop: Prop; label: string; start: Value; inputs: readonly KeyframeInput[] };

/** `12`, `12px` → px; `50%` → a fraction of the box. */
export function parseLength(text: string): Length | undefined {
  const t = text.trim();
  if (!t.endsWith('%')) return parseNumber(t);
  const n = parseNumber(t.slice(0, -1));
  return n === undefined ? undefined : { pct: n / 100 };
}
export const formatLength = (v: Length): string => (typeof v === 'number' ? formatNumber(v) : `${formatNumber(+(v.pct * 100).toFixed(4))}%`);

const plain = (prop: Prop, label: string, start: number, o: { scale?: number; min?: number; max?: number; unit?: string } = {}): KeyframeField => {
  const k = o.scale ?? 1;
  const range = o.min !== undefined && o.max !== undefined ? ` from ${o.min} to ${o.max}` : o.min !== undefined ? `, ${o.min} or more` : '';
  return {
    prop,
    label,
    start,
    inputs: [
      {
        label: o.unit ? `${label} ${o.unit}` : label,
        read: (v) => formatNumber(+((v as number) * k).toFixed(4)),
        write: (_v, text) => {
          const n = parseNumber(text.trim().replace(/[%°]$/, ''), { ...(o.min !== undefined ? { min: o.min } : {}), ...(o.max !== undefined ? { max: o.max } : {}) });
          return n === undefined ? undefined : n / k;
        },
        hint: `${label} must be a number${range}.`,
      },
    ],
  };
};
const color = (prop: Prop, label: string, start: string): KeyframeField => ({
  prop,
  label,
  start,
  inputs: [{ label, mono: true, read: (v) => String(v), write: (_v, text) => parseHex(text), hint: `${label} must be a hex color, like #3B82F6.` }],
});
/** A property made of several parts, one field each. */
const parts = (prop: Prop, label: string, start: Value, names: readonly string[], item: { read: (v: unknown) => string; parse: (text: string) => unknown; hint: string }): KeyframeField => ({
  prop,
  label,
  start,
  inputs: names.map((name, i) => ({
    label: name,
    read: (v) => item.read((v as unknown as unknown[])[i]),
    write: (v, text) => {
      const next = item.parse(text);
      return next === undefined ? undefined : ((v as unknown as unknown[]).map((x, j) => (j === i ? next : x)) as unknown as Value);
    },
    hint: `${name} ${item.hint}`,
  })),
});
const length = { read: (v: unknown) => formatLength(v as Length), parse: parseLength, hint: 'must be a number, or a percentage like 50%.' };

const numbers = (text: string): number[] | undefined => {
  const list = text.replace(/^matrix(3d)?\(|\)$/g, '').split(/[\s,]+/).filter(Boolean).map(Number);
  return list.every((n) => Number.isFinite(n)) ? list : undefined;
};

type Shadow = NonNullable<KeyframeProps['shadows']>[number];
const shadowText = (s: Shadow): string => `${s.type === 'inner' ? 'inner ' : ''}${[s.x, s.y, s.blur, s.spread ?? 0].map((n) => formatNumber(n)).join(' ')} ${s.color}`;
/** `0 8 16 0 #00000040`, several separated by commas; `none` for no shadow. */
function parseShadows(text: string): Shadow[] | undefined {
  const t = text.trim();
  if (!t || t.toLowerCase() === 'none') return [];
  const out: Shadow[] = [];
  for (const item of t.split(',')) {
    const words = item.trim().split(/\s+/);
    const inner = /^(inner|inset)$/i.test(words[0] ?? '');
    if (inner) words.shift();
    const c = parseHex(words.pop() ?? '');
    const [x, y, blur, spread, ...extra] = words.map((w) => parseNumber(w));
    if (!c || x === undefined || y === undefined || extra.length || (words.length > 2 && (blur === undefined || blur < 0)) || (words.length > 3 && spread === undefined)) return undefined;
    out.push({ ...(inner ? { type: 'inner' as const } : {}), x, y, blur: blur ?? 0, ...(spread ? { spread } : {}), color: c });
  }
  return out.length <= 8 ? out : undefined;
}

/** In the order they are offered under "Add property". */
export const KEYFRAME_FIELDS: readonly KeyframeField[] = [
  color('fill', 'Fill color', '#3B82F6'),
  color('color', 'Text color', '#3B82F6'),
  color('strokeColor', 'Stroke color', '#3B82F6'),
  plain('blur', 'Blur', 0, { min: 0 }),
  plain('brightness', 'Brightness', 1, { scale: 100, min: 0, unit: '%' }),
  plain('contrast', 'Contrast', 1, { scale: 100, min: 0, unit: '%' }),
  plain('saturate', 'Saturation', 1, { scale: 100, min: 0, unit: '%' }),
  plain('grayscale', 'Grayscale', 0, { scale: 100, min: 0, unit: '%' }),
  plain('hueRotate', 'Hue shift', 0, { unit: '°' }),
  {
    prop: 'shadows',
    label: 'Shadow',
    start: [{ x: 0, y: 8, blur: 24, color: '#00000033' }],
    inputs: [{ label: 'Shadow', mono: true, read: (v) => (v as Shadow[]).map(shadowText).join(', ') || 'none', write: (_v, text) => parseShadows(text), hint: 'Shadow must look like 0 8 24 0 #00000033 (x, y, blur, spread, color), or none.' }],
  },
  {
    prop: 'radius',
    label: 'Corner radius',
    start: 0,
    inputs: [
      {
        label: 'Corner radius',
        read: (v) => (Array.isArray(v) ? (v as number[]).map((n) => formatNumber(n)).join(', ') : formatNumber(v as number)),
        write: (_v, text) => {
          const list = numbers(text);
          if (!list || list.some((n) => n < 0)) return undefined;
          return list.length === 1 ? list[0]! : list.length === 4 ? (list as [number, number, number, number]) : undefined;
        },
        hint: 'Corner radius must be one number, or four separated by commas.',
      },
    ],
  },
  plain('width', 'Width', 100, { min: 0 }),
  plain('height', 'Height', 100, { min: 0 }),
  parts('skew', 'Skew', [0, 0], ['Skew X °', 'Skew Y °'], { read: (v) => formatNumber(v as number), parse: (t) => parseNumber(t.trim().replace(/°$/, '')), hint: 'must be a number.' }),
  parts('clip', 'Crop', [0, 0, 0, 0], ['Crop top', 'Crop right', 'Crop bottom', 'Crop left'], length),
  parts('trim', 'Line drawing', [0, 1], ['Line start %', 'Line end %'], {
    read: (v) => formatNumber(+((v as number) * 100).toFixed(4)),
    parse: (t) => {
      const n = parseNumber(t.trim().replace(/%$/, ''), { min: 0, max: 100 });
      return n === undefined ? undefined : n / 100;
    },
    hint: 'must be from 0 to 100.',
  }),
  parts('fillPosition', 'Fill position', [{ pct: 0 }, { pct: 0 }], ['Fill X', 'Fill Y'], length),
  plain('letterSpacing', 'Letter spacing', 0, { scale: 100, unit: '%' }),
  {
    prop: 'matrix',
    label: 'Matrix',
    start: [1, 0, 0, 1, 0, 0],
    inputs: [
      {
        label: 'Matrix',
        mono: true,
        read: (v) => (v as number[]).map((n) => +n.toFixed(4)).join(', '),
        write: (_v, text) => {
          const list = numbers(text);
          return list && (list.length === 6 || list.length === 16) ? (list as Value) : undefined;
        },
        hint: 'Matrix must be 6 or 16 numbers.',
      },
    ],
  },
];

export const fieldsOf = (step: KeyframeStep): KeyframeField[] => KEYFRAME_FIELDS.filter((f) => step.props[f.prop] !== undefined);

/** Value a property starts with in step `index`: the closest step that already sets it, so adding it does not jump. */
export function startValue(steps: readonly KeyframeStep[], index: number, field: KeyframeField): Value {
  const at = steps[index]?.offset ?? 0;
  const near = steps.filter((s) => s.props[field.prop] !== undefined).sort((a, b) => Math.abs(a.offset - at) - Math.abs(b.offset - at))[0];
  return structuredClone((near?.props[field.prop] ?? field.start) as Value);
}

/** `props` with one property set, or removed when `value` is undefined. */
export function withProp(props: KeyframeProps, prop: Prop, value: Value | undefined): KeyframeProps {
  const next = { ...props } as Record<string, unknown>;
  if (value === undefined) delete next[prop];
  else next[prop] = value;
  return next as KeyframeProps;
}
