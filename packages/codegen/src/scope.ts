// Ties the motion and state rules of a board with switches to that board. Layer ids and state words repeat: two boards on
// one page share the components between them, and Next.js refuses a CSS module with a selector that has no class of its own.

/** Index after the quoted text or the bracketed group that starts at `i`, or `i + 1` for any other character. */
function past(css: string, i: number): number {
  const c = css[i]!;
  if (c === '\\') return i + 2;
  if (c === '"' || c === "'") {
    let j = i + 1;
    while (j < css.length && css[j] !== c) j += css[j] === '\\' ? 2 : 1;
    return j + 1;
  }
  const close = c === '(' ? ')' : c === '[' ? ']' : c === '{' ? '}' : undefined;
  if (!close) return i + 1;
  let j = i + 1;
  while (j < css.length && css[j] !== close) j = past(css, j);
  return j + 1;
}

function splitSelectors(list: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (let i = 0; i < list.length; i = past(list, i)) {
    if (list[i] !== ',') continue;
    out.push(list.slice(from, i));
    from = i + 1;
  }
  return [...out, list.slice(from)].map((s) => s.trim());
}

/**
 * `css` with every rule limited to the board: `scope` selects the board element, `rootId` is its layer id. Keyframes and
 * registered properties have no selectors and stay as they are.
 */
export function scopeRules(css: string, scope: string, rootId: string): string {
  const own = `[data-lakar-id="${rootId}"]`;
  const selector = (sel: string): string[] => {
    // The states are on the board itself, and a rule for the board's own layer means the same element.
    if (/^(:is\()?\[data-lakar-sw\b/.test(sel) || sel.startsWith(own)) return [`${scope}${sel}`];
    // Rules for all layers at once (reduced motion) count for the board too.
    return /^\[data-lakar-(id|part)\](::after)?$/.test(sel) ? [`${scope} ${sel}`, `${scope}${sel}`] : [`${scope} ${sel}`];
  };
  let out = '';
  for (let i = 0; i < css.length; ) {
    let open = i;
    while (open < css.length && css[open] !== '{') open = past(css, open);
    if (open >= css.length) return out + css.slice(i);
    const end = past(css, open);
    const head = css.slice(i, open);
    const space = /^\s*/.exec(head)![0];
    const name = head.trim();
    const body = css.slice(open + 1, end - 1);
    if (/^@(keyframes|property)\b/.test(name)) out += css.slice(i, end);
    else if (name.startsWith('@')) out += `${head}{${scopeRules(body, scope, rootId)}}`;
    else out += `${space}${splitSelectors(name).flatMap(selector).join(',')}{${body}}`;
    i = end;
  }
  return out;
}
