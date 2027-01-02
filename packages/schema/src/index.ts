// Lakar document schema v7 (AD-2, AD-11, AD-12, AD-13, AD-14, AD-15, AD-16). One source of truth; no IO.
import { z } from 'zod';
import { LakarDocument, NodeInput } from './nodes.js';

export const PACKAGE = '@lakar/schema';

export * from './animation.js';
export * from './breakpoint-issues.js';
export * from './breakpoints.js';
export * from './code-prototype.js';
export * from './component-issues.js';
export * from './components.js';
export * from './content-rules.js';
export * from './contrast-rules.js';
export * from './design-tokens.js';
export * from './custom-icons.js';
export * from './display.js';
export * from './errors.js';
export * from './findings.js';
export * from './glyphs.js';
export * from './icons.js';
export * from './links.js';
export * from './nodes.js';
export * from './ops.js';
export * from './prototype.js';
export * from './override-map.js';
export * from './random.js';
export * from './resolve.js';
export * from './selection.js';
export * from './switches.js';
export * from './tokens.js';
export * from './version.js';

/** JSON Schema (draft 2020-12) generated from zod, not written by hand (AD-2). */
export function jsonSchemas(): { document: Record<string, unknown>; node: Record<string, unknown> } {
  return {
    document: z.toJSONSchema(LakarDocument) as Record<string, unknown>,
    node: z.toJSONSchema(NodeInput) as Record<string, unknown>,
  };
}
