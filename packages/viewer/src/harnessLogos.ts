// Logo produk harness untuk baris "Install in an agent" (spec-agent-install-acp; sumber + aturan render di board
// I6aHN `design/agent-install-acp.pen`). Aset lokal di bundle viewer (penggunaan nominatif, tidak pernah hotlink).
// Mark warna merek dipakai apa adanya (`src`); mark monokrom dikirim dua varian — `dark` berwarna teks tema gelap
// (#F2F2F2), `light` berwarna teks tema terang (#171717) — dan CSS memilih sesuai `data-theme`.
import amp from './assets/harness-logos/amp.svg';
import claudeCode from './assets/harness-logos/claude-code.svg';
import claudeDesktop from './assets/harness-logos/claude-desktop.svg';
import clineDark from './assets/harness-logos/cline-dark.svg';
import clineLight from './assets/harness-logos/cline-light.svg';
import codexDark from './assets/harness-logos/codex-dark.svg';
import codexLight from './assets/harness-logos/codex-light.svg';
import continueDark from './assets/harness-logos/continue-dark.svg';
import continueLight from './assets/harness-logos/continue-light.svg';
import cursorDark from './assets/harness-logos/cursor-dark.svg';
import cursorLight from './assets/harness-logos/cursor-light.svg';
import geminiCli from './assets/harness-logos/gemini-cli.svg';
import gooseDark from './assets/harness-logos/goose-dark.svg';
import gooseLight from './assets/harness-logos/goose-light.svg';
import junie from './assets/harness-logos/junie.svg';
import kiro from './assets/harness-logos/kiro.svg';
import opencodeDark from './assets/harness-logos/opencode-dark.svg';
import opencodeLight from './assets/harness-logos/opencode-light.svg';
import pi from './assets/harness-logos/pi.svg';
import vscode from './assets/harness-logos/vscode.png';
import windsurfDark from './assets/harness-logos/windsurf-dark.svg';
import windsurfLight from './assets/harness-logos/windsurf-light.svg';
import zedDark from './assets/harness-logos/zed-dark.svg';
import zedLight from './assets/harness-logos/zed-light.svg';

export type HarnessLogo = { src: string } | { dark: string; light: string };

/** Logo per id harness; id tanpa logo (`other`) memakai ikon plug. */
export const HARNESS_LOGOS: Record<string, HarnessLogo> = {
  amp: { src: amp },
  'claude-code': { src: claudeCode },
  'claude-desktop': { src: claudeDesktop },
  cline: { dark: clineDark, light: clineLight },
  codex: { dark: codexDark, light: codexLight },
  continue: { dark: continueDark, light: continueLight },
  cursor: { dark: cursorDark, light: cursorLight },
  'gemini-cli': { src: geminiCli },
  goose: { dark: gooseDark, light: gooseLight },
  junie: { src: junie },
  kiro: { src: kiro },
  opencode: { dark: opencodeDark, light: opencodeLight },
  pi: { src: pi },
  vscode: { src: vscode },
  windsurf: { dark: windsurfDark, light: windsurfLight },
  zed: { dark: zedDark, light: zedLight },
};
