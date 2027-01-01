// Open fonts with the same letter widths as the common system fonts (Arial, Times, Courier…), when they are installed on
// this computer. Pages that use those system fonts keep their line breaks without copying a commercial font.
import { readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type SystemFontFile = { weight: 400 | 700; style: 'normal' | 'italic'; bytes: Buffer };
/** `family` = the replacement's own name. */
export type SystemFont = { family: string; files: SystemFontFile[] };
/** CSS family name or generic → an installed replacement with the same metrics; undefined = none. */
export type SystemFontLookup = (family: string) => SystemFont | undefined;

/** Replacement families per system font: [name in the document, file name prefix]. */
const SANS = [['Liberation Sans', 'LiberationSans'], ['Arimo', 'Arimo']] as const;
const SERIF = [['Liberation Serif', 'LiberationSerif'], ['Tinos', 'Tinos']] as const;
const MONO = [['Liberation Mono', 'LiberationMono'], ['Cousine', 'Cousine']] as const;
const SAME_WIDTHS: Record<string, readonly (readonly [string, string])[]> = {
  arial: SANS,
  helvetica: SANS,
  'helvetica neue': SANS,
  arimo: SANS,
  'liberation sans': SANS,
  times: SERIF,
  'times new roman': SERIF,
  tinos: SERIF,
  'liberation serif': SERIF,
  serif: SERIF,
  courier: MONO,
  'courier new': MONO,
  cousine: MONO,
  'liberation mono': MONO,
  monospace: MONO,
  calibri: [['Carlito', 'Carlito']],
  cambria: [['Caladea', 'Caladea']],
  georgia: [['Gelasio', 'Gelasio']],
};
const STYLES = [
  ['Regular', 400, 'normal'],
  ['Italic', 400, 'italic'],
  ['Bold', 700, 'normal'],
  ['BoldItalic', 700, 'italic'],
] as const;

const fontDirs = () => ['/usr/share/fonts', '/usr/local/share/fonts', join(homedir(), '.local/share/fonts'), join(homedir(), '.fonts'), join(homedir(), 'Library/Fonts'), '/Library/Fonts'];

/** Font files under `dirs` (at most four levels deep), by file name. */
function scan(dirs: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (dir: string, depth: number) => {
    let list;
    try {
      list = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of list) {
      if (e.isDirectory() && depth < 4) visit(join(dir, e.name), depth + 1);
      else if (/\.(ttf|otf)$/i.test(e.name) && !out.has(e.name)) out.set(e.name, join(dir, e.name));
    }
  };
  for (const d of dirs) visit(d, 0);
  return out;
}

/** Looks the fonts up once per process; the files themselves are read when first needed. */
export function systemFonts(dirs: readonly string[] = fontDirs()): SystemFontLookup {
  let files: Map<string, string> | undefined;
  const found = new Map<string, SystemFont | undefined>();
  return (family) => {
    const key = family.trim().toLowerCase();
    const options = Object.hasOwn(SAME_WIDTHS, key) ? SAME_WIDTHS[key]! : undefined;
    if (!options) return undefined;
    if (found.has(key)) return found.get(key);
    files ??= scan(dirs);
    let hit: SystemFont | undefined;
    for (const [name, prefix] of options) {
      const own = STYLES.flatMap(([suffix, weight, style]): SystemFontFile[] => {
        const path = files!.get(`${prefix}-${suffix}.ttf`) ?? files!.get(`${prefix}-${suffix}.otf`);
        try {
          return path ? [{ weight, style, bytes: readFileSync(path) }] : [];
        } catch {
          return [];
        }
      });
      if (!own.some((f) => f.weight === 400 && f.style === 'normal')) continue;
      hit = { family: name, files: own };
      break;
    }
    found.set(key, hit);
    return hit;
  };
}
