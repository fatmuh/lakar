// Messages from the page script → extension background.
import type { MotionMode } from '@lakar/codegen/capture';

export type Request = { type: 'access' } | { type: 'options' }
  /** A file of another site. `plain` = without the user's cookies: style sheets and fonts, whose bytes are copied as they are. */
  | { type: 'image'; url: string; plain?: boolean }
  /** Load the tab again and record it from its first frame; the answer is false when that is impossible. */
  | { type: 'reload'; mode: MotionMode }
  /** Put the clock in the page as it is now. */
  | { type: 'clock' }
  /** What this tab was loaded again for, once. */
  | { type: 'resume' };
/** Reply to `image`: the image content, or nothing when refused or failed. */
export type ImageAnswer = { type: string; base64: string } | undefined;

/** Optional permission to read images stored on other sites. */
export const ALL_SITES = { origins: ['http://*/*', 'https://*/*'] };
export const IMAGE_BYTES_MAX = 12 * 1024 * 1024;
export const IMAGE_TIMEOUT_MS = 8000;
export const RELOAD_TIMEOUT_MS = 10_000;

export async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
