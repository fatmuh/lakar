// How the picker looks on the page: Lakar's canvas style (floating toolbar, thin blue selection with four handles).
import inter from '@fontsource/inter/files/inter-latin-500-normal.woff2?inline';

/** A name of its own, so it doesn't clash with the page's Inter. */
const FAMILY = 'Lakar Capture UI';

/** Inter for this UI. Added from bytes, not an address, so the page's CSP `font-src` doesn't refuse it. */
export function loadFont(): FontFace {
  const bytes = Uint8Array.from(atob(inter.slice(inter.indexOf(',') + 1)), (c) => c.charCodeAt(0));
  const face = new FontFace(FAMILY, bytes, { weight: '500' });
  document.fonts.add(face);
  void face.load().catch(() => undefined);
  return face;
}

const stroke = (size: number, paths: string) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
export const ICONS = {
  mark: '<svg width="18" height="18" viewBox="125.17 12.32 1247.05 1478.38" aria-hidden="true"><path fill="currentColor" d="M 125.167969 1157.773438 C 227.242188 1119.96875 326.761719 1065.089844 423.726562 993.148438 C 449.566406 973.976562 474.441406 954.175781 498.355469 933.75 C 481.4375 850.15625 470.90625 760.269531 466.761719 664.085938 C 461.210938 535.417969 467.597656 410.429688 485.914062 289.132812 C 498.738281 212.164062 527.070312 149.054688 570.898438 99.792969 C 614.945312 50.289062 667.792969 21.132812 729.441406 12.324219 C 790.945312 3.539062 847.742188 16.582031 899.832031 51.453125 C 951.90625 86.3125 988.511719 136.976562 1009.644531 203.445312 C 1041.074219 309.820312 1037.332031 424.664062 998.417969 547.972656 C 964.105469 656.707031 904.867188 764.628906 820.710938 871.734375 C 786.4375 915.355469 749.441406 957.09375 709.726562 996.941406 C 770.089844 1199.390625 864.472656 1300.617188 992.878906 1300.617188 C 1085.566406 1300.617188 1162.976562 1262.648438 1225.105469 1186.714844 L 1372.21875 1307.078125 C 1272.066406 1429.492188 1145.621094 1490.695312 992.878906 1490.695312 C 872.675781 1490.695312 770.035156 1444.085938 684.953125 1350.867188 C 632.78125 1293.710938 589.515625 1220.796875 555.148438 1132.125 C 549.140625 1136.714844 543.085938 1141.269531 536.992188 1145.792969 C 425.492188 1228.523438 310.222656 1291.933594 191.183594 1336.019531 Z M 664.476562 762.835938 C 666.746094 760 669.003906 757.152344 671.25 754.296875 C 741.144531 665.339844 789.777344 577.496094 817.148438 490.769531 C 844.414062 404.378906 847.816406 326.554688 827.355469 257.304688 C 820.429688 235.582031 809.339844 219.613281 794.09375 209.40625 C 782.351562 201.546875 769.761719 198.574219 756.324219 200.496094 C 740.59375 202.742188 726.121094 211.292969 712.902344 226.144531 C 693.386719 248.082031 680.222656 279.492188 673.40625 320.378906 C 657.226562 427.636719 651.644531 539.476562 656.664062 655.902344 C 658.246094 692.679688 660.851562 728.324219 664.476562 762.835938 Z M 664.476562 762.835938"/></svg>',
  close: stroke(16, '<path d="M18 6 6 18M6 6l12 12"/>'),
  page: stroke(15, '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M4 8h16"/>'),
  check: stroke(14, '<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  alert: stroke(14, '<path d="M12 6v7M12 17.5v.01"/>'),
  image: stroke(15, '<path d="m3 3 18 18M8 4h10a2 2 0 0 1 2 2v10M4 6.5V18a2 2 0 0 0 2 2h11.5M4 16l4.5-4.5 8 8"/>'),
};

export const CSS_TEXT = `
:host { all: initial; }
* { box-sizing: border-box; margin: 0; }
.ui { --surface: #fff; --hover: #f0f0f0; --line: #e3e3e3; --text: #171717; --soft: #6b6b6b; --key: #f5f5f5; --on: #fff; --edge: #0000001a; --accent: #3B82F6; --fill: #2563EB; --fill-hover: #1D4ED8; --bad: #DC2626; }
@media (prefers-color-scheme: dark) { .ui { --surface: #2a2a2a; --hover: #383838; --line: #3f3f3f; --text: #f2f2f2; --soft: #a8a8a8; --key: #363636; --on: #4d4d4d; --edge: #ffffff1f; --bad: #F87171; } }
.shield { position: fixed; inset: 0; cursor: crosshair; }

.box { position: fixed; display: none; outline: 1px solid var(--accent); background: #3B82F60F; pointer-events: none; }
.box.working { background: none; }
.box i { position: absolute; width: 7px; height: 7px; border: 1px solid var(--accent); border-radius: 1px; background: #fff; }
.box i:nth-child(1) { left: -4px; top: -4px; } .box i:nth-child(2) { right: -4px; top: -4px; }
.box i:nth-child(3) { left: -4px; bottom: -4px; } .box i:nth-child(4) { right: -4px; bottom: -4px; }
.box.working i, .box.working .tag { display: none; }
.tag { position: fixed; display: flex; gap: 6px; padding: 0 6px; border-radius: 4px; background: var(--fill); color: #fff; font: 500 11px/18px '${FAMILY}', system-ui, sans-serif; font-variant-numeric: tabular-nums; white-space: nowrap; transform: translateX(-50%); }
.tag span { opacity: .78; }

.bar { position: fixed; left: 0; right: 0; bottom: 20px; width: max-content; max-width: calc(100vw - 24px); margin: 0 auto; overflow: hidden; border: 1px solid var(--edge); border-radius: 14px; background: var(--surface); background-clip: padding-box; color: var(--text); font: 500 13px/18px '${FAMILY}', system-ui, sans-serif; letter-spacing: -.003em; -webkit-font-smoothing: antialiased; box-shadow: 0 1px 2px #00000014, 0 4px 12px #00000014, 0 16px 40px #00000029; animation: in .2s ease-out both; }
.row { display: flex; align-items: center; gap: 8px; min-height: 48px; padding: 8px; }
.mark { display: grid; place-items: center; width: 32px; height: 32px; flex: none; }
.rule { width: 1px; height: 20px; flex: none; background: var(--line); }
.say { flex: 1; padding: 0 8px; text-wrap: pretty; }
.soft { display: flex; align-items: center; gap: 4px; padding-right: 8px; color: var(--soft); white-space: nowrap; }
kbd { display: inline-grid; place-items: center; min-width: 20px; height: 20px; padding: 0 5px; border: 1px solid var(--line); border-radius: 5px; background: var(--key); color: var(--text); font: 500 11px/1 '${FAMILY}', system-ui, sans-serif; }
.soft kbd + kbd { margin-left: -1px; }
.note { min-height: 0; padding: 7px 8px 7px 16px; border-top: 1px solid var(--line); color: var(--soft); font-size: 12px; line-height: 16px; }
.note > svg { flex: none; }
.note .say { padding: 0; }

.choices { display: flex; flex: none; gap: 2px; height: 32px; padding: 2px; border-radius: 6px; background: var(--key); }
.choices label { position: relative; display: grid; padding: 0 10px; border-radius: 4px; color: var(--soft); cursor: pointer; transition: background-color .12s, color .12s; }
.choices label span { align-self: center; }
.choices input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; }
.choices label:has(:checked) { background: var(--on); color: var(--text); box-shadow: 0 0 0 1px var(--line), 0 1px 2px #00000014; }
.choices label:has(:focus-visible) { outline: 2px solid var(--accent); outline-offset: 1px; }

button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; flex: none; height: 32px; padding: 0 12px; border: 0; border-radius: 6px; background: transparent; color: inherit; font: inherit; white-space: nowrap; cursor: pointer; -webkit-tap-highlight-color: transparent; transition: background-color .12s, scale .15s ease-out; }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
button.primary { padding-left: 10px; background: var(--fill); color: #fff; }
button.plain { background: var(--key); box-shadow: inset 0 0 0 1px var(--line); }
button.icon { width: 32px; padding: 0; color: var(--soft); }
button.link { height: 24px; padding: 0 8px; color: var(--text); }
@media (hover: hover) {
  button:hover { background: var(--hover); }
  button.primary:hover { background: var(--fill-hover); }
  button.icon:hover, .choices label:hover { color: var(--text); }
}

.badge { display: grid; place-items: center; width: 22px; height: 22px; margin: 0 -2px 0 8px; flex: none; border-radius: 50%; background: var(--fill); color: #fff; }
.badge.bad { background: none; box-shadow: inset 0 0 0 1.5px var(--bad); color: var(--bad); }
.spin { width: 16px; height: 16px; margin: 0 0 0 10px; flex: none; border: 1.5px solid var(--line); border-top-color: var(--accent); border-radius: 50%; animation: turn .8s linear infinite; }
.busy { min-width: 280px; }
.track { position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: var(--accent); transform: scaleX(0); transform-origin: left; transition: transform .2s ease-out; }

@keyframes in { from { opacity: 0; transform: translateY(12px); } }
@keyframes fade { from { opacity: 0; } }
@keyframes turn { to { transform: rotate(1turn); } }
@media (prefers-reduced-motion: no-preference) { button:active { scale: .96; } }
@media (prefers-reduced-motion: reduce) { .bar { animation-name: fade; } .spin { animation-duration: 3s; } .track { transition: none; } }
@media (max-width: 820px) { .soft.keys { display: none; } }
@media (max-width: 640px) { .soft.size { display: none; } .bar { width: auto; margin: 0 12px; } .row { flex-wrap: wrap; } .row > .rule { display: none; } .row > .icon { margin-left: auto; } }
@media (forced-colors: active) { .bar, button, kbd, .choices label:has(:checked) { border: 1px solid; } }
`;

const NAMES: Record<string, string> = { a: 'Link', button: 'Button', img: 'Image', picture: 'Image', svg: 'Icon', video: 'Video', canvas: 'Canvas', input: 'Field', textarea: 'Field', select: 'Field', form: 'Form', nav: 'Navigation', header: 'Header', footer: 'Footer', main: 'Main', section: 'Section', article: 'Article', aside: 'Sidebar', ul: 'List', ol: 'List', li: 'List item', table: 'Table', tr: 'Row', td: 'Cell', th: 'Cell', p: 'Text', span: 'Text', label: 'Label', body: 'Page' };
/** Names designers know, not tag names. */
export const nameOf = (el: Element): string => (/^h[1-6]$/.test(el.localName) ? 'Heading' : NAMES[el.localName]) ?? 'Frame';
