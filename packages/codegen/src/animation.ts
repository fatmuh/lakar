// Ekspor animasi v17 ke CSS produksi strict zero-JS. Trigger inView tidak punya padanan CSS murni,
// jadi jatuh ke load dengan komentar; trigger prototype (khusus editor/Present) dilewati dengan warning.
import { ANIMATION_PRESETS, type AnyNode, type KeyframesDef, type LayerAnimation, type LakarDocument } from '@lakar/schema';
import { compileAnimationCss } from '@lakar/render';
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

/** CSS animasi untuk subtree ekspor; kosong bila tidak ada yang bisa diekspor. */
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

/** Perspective animasi pertama pada node (compiler menggabungkannya ke transform statis). */
export function animationPerspective(_doc: LakarDocument | undefined, n: AnyNode): number | undefined {
  return (n.animations ?? []).map((a) => a.perspective).find((v): v is number => typeof v === 'number');
}

/** Peringatan Flutter: animasi belum direpresentasikan dan sengaja dihilangkan, bukan menggagalkan ekspor. */
export function flutterAnimationWarnings(_doc: LakarDocument, node: AnyNode): CodegenWarning[] {
  const out: CodegenWarning[] = [];
  const walk = (n: AnyNode) => {
    if (n.animations?.length) out.push({ code: 'flutter-unsupported', nodeId: n.id, message: `Animations on ${n.name} are omitted by Flutter export.` });
    if ('children' in n) for (const c of n.children) walk(c as AnyNode);
  };
  walk(node);
  return out;
}
