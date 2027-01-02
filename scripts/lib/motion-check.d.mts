import type { Browser, BrowserType } from 'playwright-core';
import type { FontRegistry } from '../../packages/daemon/src/fonts.ts';
import type { CaptureImport } from '../../packages/daemon/src/paste/capture.ts';

type Kind = { layers: number; samples: number; meanPx: number; maxPx: number; meanOpacity: number; maxOpacity: number; over: number; worst: unknown[] };
export type Recorded = { payload: string; imported: CaptureImport; truth: unknown[]; ms: { play: number; import: number } };
export declare function bundles(): Promise<{ reader: string; player: string }>;
export declare function recordPage(o: { chromium: BrowserType; page: { html: string; url: string }; fetch: (url: string) => Promise<never>; reader: string; scripts?: boolean; width?: number; height?: number; play?: 'playable' | 'both' }): Promise<Recorded>;
export declare function compareMotion(browser: Browser, recorded: Recorded, player: string, o?: { width?: number; height?: number; limit?: number; registry?: FontRegistry; whole?: CaptureImport['node'] }): Promise<{ /** Layers with another width than on the page, at rest. */ sizes: { ref: string; name?: string; page: number; board: number }[]; /** Layers that rest somewhere else than on the page, the outermost ones. */ moved: { ref: string; name?: string; by: number[] }[]; kinds: Partial<Record<string, Kind>>; /** Layers further off than their label says. */ wrong: string[]; waiting: string[]; /** Animated, but measured somewhere other than where the board has them. */ elsewhere: string[]; missed: { ref: string; kind: string; name?: string }[] }>;
