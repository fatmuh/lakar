// Font files of a React export (v26): the document fonts used by the code are copied from the asset store to
// `<dataDir>/exports/<slug>/code-<id>-r<rev>/fonts/`, with the names `fonts.css` refers to.
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { CodegenFontFile } from '@lakar/codegen';
import { LakarError, errorMessage } from '@lakar/schema';
import { readAsset, writeFileAtomic } from './assets.js';
import { fileSafe, type BundleWarning } from './flutter-bundle.js';

export type CodeFontBundle = {
  /** Absolute folder: copy `fonts/` from here next to `fonts.css` in the project. */
  dir: string;
  fonts: { family: string; weight: number | readonly [number, number]; style: 'normal' | 'italic'; path: string }[];
};

/** Writes the files; one that is not in the asset store becomes a warning, not an error. */
export async function writeCodeFonts(args: { dataDir: string; slug: string; id: string; rev: number; files: readonly CodegenFontFile[] }): Promise<{ bundle: CodeFontBundle; warnings: BundleWarning[] }> {
  const dir = join(args.dataDir, 'exports', args.slug, `code-${fileSafe(args.id)}-r${args.rev}`);
  const warnings: BundleWarning[] = [];
  const fonts: CodeFontBundle['fonts'] = [];
  try {
    for (const f of args.files) {
      const asset = await readAsset(args.dataDir, f.assetId);
      if (!asset) {
        warnings.push(fontFileMissing(f));
        continue;
      }
      const path = join(dir, f.path);
      await mkdir(dirname(path), { recursive: true });
      await writeFileAtomic(path, asset.body);
      fonts.push({ family: f.family, weight: f.weight, style: f.style, path });
    }
  } catch (e) {
    throw new LakarError('EXPORT_FAILED', `Could not write the font files to ${dir}: ${errorMessage(e)}`, {
      hint: `Check permissions and free disk space for ${join(args.dataDir, 'exports')}, then try again.`,
      retryable: true,
    });
  }
  return { bundle: { dir, fonts }, warnings };
}

export const fontFileMissing = (f: Pick<CodegenFontFile, 'path' | 'family'>): BundleWarning => ({
  code: 'font-file-missing',
  message: `The font file ${f.path} (${f.family}) was not exported because it can't be found. Add it yourself, or the text shows in a fallback font.`,
});
