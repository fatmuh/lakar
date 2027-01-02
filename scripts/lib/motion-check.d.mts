import type { Browser, BrowserType } from 'playwright-core';
import type { CaptureImport } from '../../packages/daemon/src/paste/capture.ts';

type Kind = { layers: number; samples: number; meanPx: number; maxPx: number; meanOpacity: number; maxOpacity: number; over: number; worst: unknown[] };
export type Recorded = { payload: string; imported: CaptureImport; truth: unknown[]; ms: { play: number; import: number } };
export declare function bundles(): Promise<{ reader: string; player: string }>;
export declare function recordPage(o: { chromium: BrowserType; page: { html: string; url: string }; fetch: (url: string) => Promise<never>; reader: string; scripts?: boolean; width?: number; height?: number; play?: 'playable' | 'both' }): Promise<Recorded>;
export declare function compareMotion(browser: Browser, recorded: Recorded, player: string, o?: { width?: number; height?: number; limit?: number; whole?: CaptureImport['node'] }): Promise<{ kinds: Partial<Record<string, Kind>>; /** Layers further off than their label says. */ wrong: string[]; waiting: string[]; /** Animated, but measured somewhere other than where the board has them. */ elsewhere: string[]; missed: { ref: string; kind: string; name?: string }[] }>;
