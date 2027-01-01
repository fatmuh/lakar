// Run artifacts (pen.dev and Lakar): exclusive copies (bytes, without reading the contents) under the runs root.
import { constants, copyFileSync, existsSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

/** The target must be under `runsRoot` and must not exist yet. Pure: the caller says whether the file exists. */
export function assertSafeDestination(dest: string, runsRoot: string, exists: boolean): void {
  const rel = relative(resolve(runsRoot), resolve(dest));
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`target ${dest} is outside ${runsRoot}`);
  if (exists) throw new Error(`target ${dest} already exists; not overwritten`);
}

/** Copy the bytes `src` → `dest` with COPYFILE_EXCL after assertSafeDestination passes. */
export function copyExclusive(src: string, dest: string, runsRoot: string): void {
  assertSafeDestination(dest, runsRoot, existsSync(dest));
  copyFileSync(src, dest, constants.COPYFILE_EXCL);
}
