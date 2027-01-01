// Normalisasi JSON token sebelum parser DTCG (`parseDtcgTokens`): import variabel menerima berbagai bentuk JSON,
// bukan hanya W3C DTCG murni —
//   • DTCG (`$value`/`$type`, alias `{a.b}`), termasuk ekspor Variables Figma (warna objek `{hex, alpha}`/`components`,
//     `$type: number`)
//   • Tokens Studio (`value`/`type` tanpa `$`, tipe `spacing`/`borderRadius`/`fontSizes`/…)
//   • JSON biasa: `{"spacing": {"4": 4}, "color": {"primary": "#3B82F6"}}`
// Nama grup/token dirapikan menjadi segmen Lakar (huruf kecil, `-`): "Font Size" → `font-size`, "fontSize" →
// `font-size`. `collection` (opsional) membungkus semuanya di bawah satu segmen (collection ala Figma).

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Segmen nama token Lakar: huruf kecil, digit, `-`; camelCase dan spasi/underscore/garis miring → `-`. */
export function tokenSegment(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/\./g, '-')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/** Tipe Tokens Studio / Figma → `$type` DTCG + tipe Lakar eksplisit (bila nama tidak cukup memberi petunjuk). */
const STUDIO_TYPES: Record<string, { dtcg?: string; lakar?: string }> = {
  color: { dtcg: 'color' },
  spacing: { dtcg: 'dimension', lakar: 'spacing' },
  sizing: { dtcg: 'dimension', lakar: 'spacing' },
  dimension: { dtcg: 'dimension' },
  borderradius: { dtcg: 'dimension', lakar: 'radius' },
  radius: { dtcg: 'dimension', lakar: 'radius' },
  borderwidth: { dtcg: 'dimension', lakar: 'spacing' },
  fontsizes: { dtcg: 'dimension', lakar: 'fontSize' },
  fontsize: { dtcg: 'dimension', lakar: 'fontSize' },
  fontweights: { dtcg: 'fontWeight' },
  fontweight: { dtcg: 'fontWeight' },
  fontfamilies: { dtcg: 'fontFamily' },
  fontfamily: { dtcg: 'fontFamily' },
  lineheights: { lakar: 'lineHeight' },
  lineheight: { lakar: 'lineHeight' },
  letterspacing: { lakar: 'letterSpacing' },
  number: {},
  float: {},
};

/** "16px"/"1.5rem"/"0.02em" → dimension DTCG; angka dalam string → angka; selain itu apa adanya. */
function dimensionOf(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  const m = /^\s*(-?\d*\.?\d+)\s*(px|rem|em)?\s*$/i.exec(v);
  if (!m) return v;
  const n = Number(m[1]);
  return m[2] ? { value: n, unit: m[2].toLowerCase() } : n;
}

/** Warna objek (DTCG 2025 / Figma: `{hex, alpha}` atau `{components:[r,g,b], alpha}`) → `#RRGGBB[AA]`. */
function colorOf(v: unknown): unknown {
  if (!isObj(v)) return v;
  const alpha =
    typeof v.alpha === 'number' && v.alpha < 1
      ? Math.round(Math.max(0, v.alpha) * 255)
          .toString(16)
          .padStart(2, '0')
      : '';
  if (typeof v.hex === 'string' && /^#?[0-9a-f]{6}$/i.test(v.hex)) return `#${v.hex.replace('#', '')}${alpha}`.toUpperCase();
  const c = v.components;
  if (Array.isArray(c) && c.length >= 3 && c.every((x) => typeof x === 'number')) {
    const hx = (x: number) =>
      Math.round(Math.min(1, Math.max(0, x)) * 255)
        .toString(16)
        .padStart(2, '0');
    return `#${hx(c[0] as number)}${hx(c[1] as number)}${hx(c[2] as number)}${alpha}`.toUpperCase();
  }
  return v;
}

const COLOR_TEXT = /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\()/i;

/** Token mentah (objek ber-`$value`/`value`, atau nilai primitif daun) → token DTCG; undefined = bukan token. */
function tokenOf(v: unknown, inheritedType: string | undefined): Obj | undefined {
  if (isObj(v)) {
    const hasDollar = Object.hasOwn(v, '$value');
    // Tokens Studio: objek ber-`value` (dan biasanya `type`) yang tidak berisi grup anak.
    const studio = !hasDollar && Object.hasOwn(v, 'value') && (typeof v.type === 'string' || Object.entries(v).every(([k, x]) => k === 'value' || !isObj(x)));
    if (!hasDollar && !studio) return undefined;
    const rawType = (hasDollar ? v.$type : v.type) ?? inheritedType;
    const mapped = typeof rawType === 'string' ? STUDIO_TYPES[rawType.toLowerCase().replace(/[^a-z]/g, '')] : undefined;
    let value = hasDollar ? v.$value : v.value;
    const out: Obj = {};
    const ext: Obj = isObj(v.$extensions) ? { ...v.$extensions } : {};
    if (rawType === 'color' || (typeof value === 'string' && COLOR_TEXT.test(value)) || (isObj(value) && ('hex' in value || 'components' in value))) {
      out.$type = 'color';
      value = colorOf(value);
    } else if (mapped) {
      if (mapped.dtcg) out.$type = mapped.dtcg;
      if (mapped.lakar)
        ext['com.lakar'] = {
          ...(isObj(ext['com.lakar']) ? ext['com.lakar'] : {}),
          type: mapped.lakar,
        };
      value = mapped.dtcg === 'fontFamily' || mapped.dtcg === 'fontWeight' ? value : dimensionOf(value);
    } else if (typeof rawType === 'string') {
      out.$type = rawType;
    } else {
      value = dimensionOf(value);
      if (isObj(value)) out.$type = 'dimension';
    }
    out.$value = value;
    if (Object.keys(ext).length) out.$extensions = ext;
    if (typeof v.$description === 'string') out.$description = v.$description;
    return out;
  }
  if (typeof v === 'string') {
    if (COLOR_TEXT.test(v)) return { $type: 'color', $value: v };
    const d = dimensionOf(v);
    if (isObj(d)) return { $type: 'dimension', $value: d };
    if (typeof d === 'number') return { $value: d, $extensions: { 'com.lakar': { type: 'spacing' } } };
    return { $type: 'fontFamily', $value: v };
  }
  if (typeof v === 'number' && Number.isFinite(v)) return { $value: v };
  return undefined;
}

/**
 * Normalisasi `root` (objek JSON hasil parse) ke DTCG. Kunci `$…` tingkat akar (mis. `$extensions` ekspor Lakar)
 * dipertahankan; grup bertingkat dirapikan namanya; angka polos tanpa petunjuk tipe dari nama menjadi spacing.
 */
export function normalizeTokenJson(root: unknown, collection?: string): unknown {
  if (!isObj(root)) return root;
  const walk = (node: Obj, inherited: string | undefined, path: string[]): Obj => {
    const out: Obj = {};
    const type = typeof node.$type === 'string' ? node.$type : typeof node.type === 'string' && !Object.hasOwn(node, 'value') ? node.type : inherited;
    for (const [k, v] of Object.entries(node)) {
      if (k.startsWith('$')) {
        if (path.length === 0 || k === '$type') out[k] = v;
        continue;
      }
      if (k === 'type' && typeof v === 'string' && !isObj(node.value)) continue;
      const seg = tokenSegment(k);
      if (!seg) continue;
      const tok = tokenOf(v, type);
      if (tok) {
        // Angka polos tanpa tipe: nama (mis. "radius", "font-size") memberi petunjuk; selain itu spacing.
        if (tok.$type === undefined && !isObj(tok.$extensions)) {
          const hinted =
            /radius|radii|rounded|corner|size|weight|leading|line-?height|tracking|letter|spacing|space|gap|padding|margin|breakpoint|container/.test(
              [...path, seg].join('.'),
            );
          if (!hinted) tok.$extensions = { 'com.lakar': { type: 'spacing' } };
        }
        out[seg] = tok;
      } else if (isObj(v)) out[seg] = walk(v, type, [...path, seg]);
    }
    return out;
  };
  const body = walk(root, undefined, []);
  const seg = collection ? tokenSegment(collection) : '';
  if (!seg) return body;
  const { $extensions, $type, ...rest } = body;
  return {
    ...($extensions !== undefined ? { $extensions } : {}),
    [seg]: { ...($type !== undefined ? { $type } : {}), ...rest },
  };
}
