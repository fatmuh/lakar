// Helpers for the Import from URL dialog (epic adopsi open-pencil story 8, design section 11): board width presets,
// client-side URL validation (the full anti-SSRF check stays in the daemon), and the result toast title.
import type { ImportMotion, ImportUrlBody, ImportUrlResult } from './api.js';

/** "Board width" choices: Auto first, then the three sizes New file has. */
export const IMPORT_PRESETS = [
  { id: 'auto', label: 'Auto' },
  { id: 'desktop', label: 'Desktop', width: 1440, screen: 'landing' },
  { id: 'tablet', label: 'Tablet', width: 768, screen: 'app' },
  { id: 'mobile', label: 'Mobile', width: 375, screen: 'mobile' },
] as const;
export type ImportPresetId = (typeof IMPORT_PRESETS)[number]['id'];

/** How much of the site's motion comes along. */
export const MOTION_CHOICES = [
  { id: 'static', label: 'Static', note: 'One still board', hint: 'A still board of the page as it looks once everything has appeared.' },
  { id: 'playable', label: 'Playable', note: 'One moving board', hint: 'Animations, hovers, and what buttons, tabs and menus do become editable. Press Play on the board to try them.' },
  { id: 'both', label: 'Both', note: 'Side by side', hint: 'A still board and a playable one next to each other.' },
] as const satisfies readonly { id: ImportMotion; label: string; note: string; hint: string }[];

type Screen = { width: number; height: number };
/** Limits the daemon accepts. */
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(n)));

/**
 * Most sites keep their content about 1200 px wide, so on a large screen the rest of the board would be empty: Auto is
 * this screen, up to an ordinary desktop window.
 */
const WINDOW: Screen = { width: 1440, height: 900 };

/** Width shown for a choice. */
export const presetWidth = (id: ImportPresetId, screen: Screen): number => {
  const p = IMPORT_PRESETS.find((x) => x.id === id);
  return p && 'width' in p ? p.width : clamp(screen.width || WINDOW.width, 320, WINDOW.width);
};

/** The part of the request that says how the site should see us: size and theme. */
export function importView(id: ImportPresetId, screen: Screen, dark: boolean): Pick<ImportUrlBody, 'width' | 'height' | 'screen' | 'colorScheme'> {
  const p = IMPORT_PRESETS.find((x) => x.id === id);
  return {
    width: presetWidth(id, screen),
    ...(p && 'screen' in p ? { screen: p.screen } : { height: screen.width > WINDOW.width ? WINDOW.height : clamp(screen.height || WINDOW.height, 200, 4320) }),
    colorScheme: dark ? 'dark' : 'light',
  };
}

/** Progress steps shown while an import runs (design: Fetched page → Rendered → Converting to layers). */
export const IMPORT_STEPS = ['Fetched page', 'Rendered', 'Converting to layers'] as const;

/** A URL worth sending: http(s) with a host. The daemon still rejects local/private addresses (its error message is shown). */
export function validPageUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname;
  } catch {
    return false;
  }
}

/** Success toast title: "Imported N layers from <host>" (N from the HTML report; host falls back to the target URL's). */
export function importToastTitle(r: ImportUrlResult): string {
  const layers = r.report.kind === 'html' ? r.report.layers : r.created.length;
  let host = r.page.finalUrl;
  try {
    host = new URL(r.page.finalUrl).hostname;
  } catch {
    /* use the URL as is */
  }
  return `Imported ${layers} ${layers === 1 ? 'layer' : 'layers'} from ${host}`;
}
