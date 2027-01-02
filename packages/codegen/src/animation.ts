// Export of v17 animations to strict zero-JS production CSS. The inView trigger has no pure CSS equivalent,
// so it falls back to load with a comment; prototype triggers (editor/Present only) are skipped with a warning.
// Exports with v26 motion differ: CSS still does what it can (hover transitions, scroll timelines), and a small script
// file follows the cursor, smooths scrolling, and starts `inView` animations.
import { ANIMATION_PRESETS, type AnyNode, type KeyframesDef, type LayerAnimation, type LakarDocument } from '@lakar/schema';
import { compileAnimationCss, motionSpecs, type MotionSpec } from '@lakar/render';
import { isRich } from './motion.js';
import { looksHere, switchesOf } from './states.js';
import type { CodegenWarning } from './tree.js';

function rewrite(n: AnyNode, warnings: CodegenWarning[], inView: { value: boolean }): AnyNode {
  const animations = (n.animations ?? []).flatMap((a): LayerAnimation[] => {
    if ((a.trigger ?? 'load') === 'prototype') {
      warnings.push({ code: 'prop-unsupported', nodeId: n.id, message: `Prototype-triggered animation on ${n.name} is skipped in production export.` });
      return [];
    }
    if ((a.trigger ?? 'load') === 'inView') {
      inView.value = true;
      return [{ ...a, trigger: 'load' }];
    }
    return [a];
  });
  const out: Record<string, unknown> = { ...(n as Record<string, unknown>) };
  if (animations.length) out.animations = animations;
  else delete out.animations;
  if ('children' in n) out.children = n.children.map((c) => rewrite(c as AnyNode, warnings, inView));
  return out as AnyNode;
}

/** Animation CSS for the export subtree; empty when nothing can be exported. */
export function exportAnimationCss(doc: LakarDocument, node: AnyNode): { css: string; warnings: CodegenWarning[] } {
  const warnings: CodegenWarning[] = [];
  const inView = { value: false };
  const rewritten = rewrite(node, warnings, inView);
  const compiled = compileAnimationCss(rewritten, {
    keyframes: doc.keyframes as Readonly<Record<string, KeyframesDef>> | undefined,
    presets: ANIMATION_PRESETS,
    mode: 'present',
  });
  if (!compiled.css) return { css: '', warnings };
  const comment = inView.value ? '/* inView animations fall back to load trigger because exported code is strictly zero-JS. */\n' : '';
  return { css: `${comment}${compiled.css}\n`, warnings };
}

/** Name of the script file, without its extension. */
export const MOTION_FILE = 'lakar-motion';

export type MotionExport = { css: string; warnings: CodegenWarning[]; specs: MotionSpec[] };

/**
 * Stylesheet and script input for an export with v26 motion or switches, or undefined when it has neither. `node` is the exported
 * layer and `components` the looks of each React component next to it; `ids` are the layer ids that were really
 * written, so a layer that became part of a component is described once, by that component.
 */
export function exportMotion(doc: LakarDocument, node: AnyNode, components: readonly AnyNode[], ids: ReadonlySet<string>): MotionExport | undefined {
  const switches = switchesOf(node);
  if (!switches && !isRich(doc, node)) return undefined;
  const keyframes = doc.keyframes as Readonly<Record<string, KeyframesDef>> | undefined;
  const warnings: CodegenWarning[] = [];
  const css: string[] = [];
  const specs: MotionSpec[] = [];
  const rules = new Set<string>();
  const done = new Set<string>();
  for (const root of [node, ...components]) {
    const kept = written(root, ids, done, warnings, switches);
    // A component has no states of its own: its looks follow the board around it.
    const board = switches && root !== node ? ({ type: 'board', id: '', switches, children: [kept] } as unknown as AnyNode) : kept;
    const compiled = compileAnimationCss(board, { keyframes, presets: ANIMATION_PRESETS, mode: 'present', strokeAfter: true, scrollTimelines: true });
    for (const w of compiled.warnings) warnings.push({ code: 'prop-unsupported', nodeId: w.nodeId, message: w.message });
    // Shared keyframes and the reduced-motion block repeat per root; one of each is enough.
    for (const line of compiled.css.split('\n')) {
      if (!line || rules.has(line)) continue;
      rules.add(line);
      css.push(line);
    }
    specs.push(...motionSpecs(kept, keyframes, ANIMATION_PRESETS, { inView: true, native: true }));
  }
  return { css: css.length ? `${css.join('\n')}\n` : '', warnings, specs };
}

/** The tree with only the animations and looks that reach the exported code and were not described yet (`done`). */
function written(n: AnyNode, ids: ReadonlySet<string>, done: Set<string>, warnings: CodegenWarning[], switches: ReturnType<typeof switchesOf>): AnyNode {
  const out: Record<string, unknown> = { ...(n as Record<string, unknown>) };
  const fresh = ids.has(n.id) && !done.has(n.id);
  const all = fresh ? (n.animations ?? []) : [];
  const looks = fresh ? looksHere(n, switches) : [];
  if (all.length || looks.length) done.add(n.id);
  if (looks.length) out.stateStyles = looks;
  else delete out.stateStyles;
  const animations = all.filter((a) => a.trigger !== 'prototype');
  if (animations.length < all.length) warnings.push({ code: 'prop-unsupported', nodeId: n.id, message: `Prototype-triggered animation on ${n.name} is skipped in production export.` });
  if (animations.length) out.animations = animations;
  else delete out.animations;
  if ('children' in n) out.children = n.children.map((c) => written(c as AnyNode, ids, done, warnings, switches));
  return out as AnyNode;
}

/** Perspective of the first animation on the node (the compiler merges it into the static transform). */
export function animationPerspective(_doc: LakarDocument | undefined, n: AnyNode): number | undefined {
  return (n.animations ?? []).map((a) => a.perspective).find((v): v is number => typeof v === 'number');
}

/** Flutter warning: animations are not represented yet and are left out on purpose rather than failing the export. */
export function flutterAnimationWarnings(_doc: LakarDocument, node: AnyNode): CodegenWarning[] {
  const out: CodegenWarning[] = [];
  const walk = (n: AnyNode) => {
    if (n.animations?.length) out.push({ code: 'flutter-unsupported', nodeId: n.id, message: `Animations on ${n.name} are omitted by Flutter export.` });
    if ('children' in n) for (const c of n.children) walk(c as AnyNode);
  };
  walk(node);
  return out;
}
