// Device presets for the Frame tool (spec-viewer-device-presets, Figma design frame presets): sizes in points,
// `screen` follows the schema enum ('mobile' for phones, 'app' for tablet/desktop). Pure data — inserting still
// uses the usual board `add` op through codegen.insertBoardPlaced/insertBoardAt.

export type DevicePreset = { name: string; width: number; height: number; screen: 'landing' | 'app' | 'mobile' };

export type DevicePresetGroup = { group: string; presets: readonly DevicePreset[] };

export const DEVICE_PRESETS: readonly DevicePresetGroup[] = [
  {
    group: 'phone',
    presets: [
      { name: 'iPhone 18', width: 393, height: 852, screen: 'mobile' },
      { name: 'iPhone 18 Pro', width: 402, height: 874, screen: 'mobile' },
      { name: 'iPhone 18 Pro Max', width: 440, height: 956, screen: 'mobile' },
      { name: 'iPhone SE', width: 375, height: 667, screen: 'mobile' },
      { name: 'Android Small', width: 360, height: 640, screen: 'mobile' },
      { name: 'Android Medium', width: 360, height: 800, screen: 'mobile' },
      { name: 'Android Large', width: 412, height: 915, screen: 'mobile' },
    ],
  },
  {
    group: 'tablet',
    presets: [
      { name: 'iPad Mini', width: 744, height: 1133, screen: 'app' },
      { name: 'iPad Air', width: 820, height: 1180, screen: 'app' },
      { name: 'iPad Pro 11', width: 834, height: 1194, screen: 'app' },
      { name: 'iPad Pro 13', width: 1024, height: 1366, screen: 'app' },
      { name: 'Android Tablet', width: 800, height: 1280, screen: 'app' },
    ],
  },
  {
    group: 'desktop',
    presets: [
      { name: 'MacBook Air', width: 1280, height: 832, screen: 'app' },
      { name: 'MacBook Pro 14', width: 1512, height: 982, screen: 'app' },
      { name: 'Desktop', width: 1440, height: 1024, screen: 'app' },
      { name: 'Presentation', width: 1280, height: 720, screen: 'app' },
    ],
  },
];

// ---------------------------------------------------------------------------
// Custom sizes (spec-design-batch item 5, design ui-polish-batch.pen c5NBC): CUSTOM group in the frame-presets strip.
// Stored in viewer localStorage (`lakar.devicePresets.custom` = [{name, width, height}]), max 8, newest first; the
// 9th drops the oldest; the same name + size is not duplicated. Width < 600 → `screen: 'mobile'`, otherwise 'app'.
// ---------------------------------------------------------------------------

export const CUSTOM_PRESETS_KEY = 'lakar.devicePresets.custom';
export const CUSTOM_PRESETS_MAX = 8;
/** Widths below this are treated as phones (the `mobile` preset behavior). */
export const MOBILE_MAX_WIDTH = 600;
export const CUSTOM_SIZE_MIN = 1;
export const CUSTOM_SIZE_MAX = 10000;
export const CUSTOM_NAME_MAX = 32;
export const CUSTOM_DEFAULT_NAME = 'Custom';

export type CustomPreset = { name: string; width: number; height: number };

/** Insert preset from a custom size: screen mobile when W < 600. */
export function customDevicePreset(p: CustomPreset): DevicePreset {
  return { name: p.name, width: p.width, height: p.height, screen: p.width < MOBILE_MAX_WIDTH ? 'mobile' : 'app' };
}

/** W/H text → integer 1–10000; otherwise an error message (design c5NBC card c "error · W = 0"). */
export function parseCustomSize(text: string, axis: 'Width' | 'Height'): { value: number } | { error: string } {
  const t = text.trim().replace(/px$/i, '').trim();
  const n = Number(t);
  if (!t || !Number.isInteger(n) || n < CUSTOM_SIZE_MIN || n > CUSTOM_SIZE_MAX) return { error: `${axis} must be ${CUSTOM_SIZE_MIN}–${CUSTOM_SIZE_MAX} px.` };
  return { value: n };
}

/** Optional name: trimmed, max 32 characters, empty → "Custom". */
export const customName = (text: string): string => text.trim().slice(0, CUSTOM_NAME_MAX) || CUSTOM_DEFAULT_NAME;

/** Dialog help line: `saved as app · portrait`, `inserted as mobile · not saved`. */
export function customHint(p: { width: number; height: number }, save: boolean): string {
  const screen = p.width < MOBILE_MAX_WIDTH ? 'mobile' : 'app';
  const shape = p.width === p.height ? 'square' : p.width > p.height ? 'landscape' : 'portrait';
  return save ? `saved as ${screen} · ${shape}` : `inserted as ${screen} · not saved`;
}

const isCustom = (v: unknown): v is CustomPreset => {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  const ok = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= CUSTOM_SIZE_MIN && n <= CUSTOM_SIZE_MAX;
  return typeof o.name === 'string' && o.name.length > 0 && o.name.length <= CUSTOM_NAME_MAX && ok(o.width) && ok(o.height);
};

/** Add `p` in front; an identical entry (name + size) moves to the front instead of being duplicated; max 8. */
export function addCustomPreset(list: readonly CustomPreset[], p: CustomPreset): CustomPreset[] {
  const same = (q: CustomPreset) => q.name === p.name && q.width === p.width && q.height === p.height;
  return [p, ...list.filter((q) => !same(q))].slice(0, CUSTOM_PRESETS_MAX);
}

/** Put `p` back at position `index` (Undo of delete). */
export function restoreCustomPreset(list: readonly CustomPreset[], p: CustomPreset, index: number): CustomPreset[] {
  const next = list.filter((q) => !(q.name === p.name && q.width === p.width && q.height === p.height));
  next.splice(Math.max(0, Math.min(index, next.length)), 0, p);
  return next.slice(0, CUSTOM_PRESETS_MAX);
}

type KV = Pick<Storage, 'getItem' | 'setItem'>;
const defaultStorage = (): KV | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

/** Read the stored list; broken/unavailable → empty (invalid entries are dropped). */
export function loadCustomPresets(storage: KV | undefined = defaultStorage()): CustomPreset[] {
  try {
    const raw = storage?.getItem(CUSTOM_PRESETS_KEY);
    const v: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter(isCustom).slice(0, CUSTOM_PRESETS_MAX) : [];
  } catch {
    return [];
  }
}

/** Save the list (fails silently: private mode / blocked storage). */
export function saveCustomPresets(list: readonly CustomPreset[], storage: KV | undefined = defaultStorage()): void {
  try {
    storage?.setItem(CUSTOM_PRESETS_KEY, JSON.stringify(list.slice(0, CUSTOM_PRESETS_MAX)));
  } catch {
    // abaikan
  }
}
