// Lakar Chromium probe for tests (not part of any package dist): tests needing a real Chromium use it
// for `describe.skipIf`. Default path same as the daemon `config.ts` (C9: Lakar's own browser cache).
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** `LAKAR_BROWSERS_PATH` or `~/.cache/lakar/ms-playwright`. */
export const DEFAULT_BROWSERS_PATH = process.env.LAKAR_BROWSERS_PATH || join(homedir(), '.cache', 'lakar', 'ms-playwright');

/** chromium-headless-shell fully installed (`INSTALLATION_COMPLETE`) in `browsersPath`. */
export function chromiumInstalled(browsersPath: string = DEFAULT_BROWSERS_PATH): boolean {
  return (
    existsSync(browsersPath) &&
    readdirSync(browsersPath).some((d) => d.startsWith('chromium_headless_shell-') && existsSync(join(browsersPath, d, 'INSTALLATION_COMPLETE')))
  );
}
