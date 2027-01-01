// Minimal XML parser for SVG paste (AD-15): elements, attributes, and text. Pure, no dependencies. Comments,
// processing instructions, and DOCTYPE are skipped; CDATA becomes text. Standard (&amp; &lt; &gt; &quot; &apos;)
// and numeric entities are decoded; other entities are left as they are (DTD is never processed, so no expansion).

export type XmlElement = { name: string; attrs: Map<string, string>; children: XmlNode[] };
export type XmlNode = XmlElement | { text: string };

export class XmlError extends Error {}

const NAME = /[A-Za-z_:][-A-Za-z0-9_:.]*/y;
/** XML name starting exactly at `at` (sticky regex: no copy of the rest of the string). */
const nameAt = (src: string, at: number): string | undefined => {
  NAME.lastIndex = at;
  return NAME.exec(src)?.[0];
};
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Decodes entities in text/attributes; unknown named entities are left. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9A-Fa-f]+|#\d+|[A-Za-z][A-Za-z0-9]*);?/g, (all, body: string) => {
    if (!all.endsWith(';')) return all;
    const code = body.startsWith('#x') ? parseInt(body.slice(2), 16) : body.startsWith('#') ? parseInt(body.slice(1), 10) : undefined;
    if (code !== undefined) {
      if (!(code >= 0 && code <= 0x10ffff)) throw new XmlError(`numeric entity outside Unicode: ${all}`);
      return String.fromCodePoint(code);
    }
    return Object.hasOwn(ENTITIES, body) ? ENTITIES[body]! : all;
  });
}

/** Parses an XML document → root element. Broken structure → XmlError with position. */
export function parseXml(src: string): XmlElement {
  let i = 0;
  const n = src.length;
  const fail = (msg: string): never => {
    throw new XmlError(`${msg} (position ${i})`);
  };
  const root: XmlElement = { name: '#document', attrs: new Map(), children: [] };
  const stack: XmlElement[] = [root];
  const top = () => stack[stack.length - 1]!;
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt === -1) {
      top().children.push({ text: decodeEntities(src.slice(i)) });
      break;
    }
    if (lt > i) top().children.push({ text: decodeEntities(src.slice(i, lt)) });
    i = lt;
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      if (end === -1) fail('comment is not closed');
      i = end + 3;
    } else if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i + 9);
      if (end === -1) fail('CDATA is not closed');
      top().children.push({ text: src.slice(i + 9, end) });
      i = end + 3;
    } else if (src.startsWith('<?', i)) {
      const end = src.indexOf('?>', i + 2);
      if (end === -1) fail('processing instruction is not closed');
      i = end + 2;
    } else if (src.startsWith('<!', i)) {
      // DOCTYPE (may hold an internal subset [...]): skipped without processing.
      let depth = 0;
      let j = i + 2;
      for (; j < n; j++) {
        const c = src[j];
        if (c === '[') depth++;
        else if (c === ']') depth--;
        else if (c === '>' && depth <= 0) break;
      }
      if (j >= n) fail('<! declaration is not closed');
      i = j + 1;
    } else if (src.startsWith('</', i)) {
      const name = nameAt(src, i + 2);
      if (!name) return fail('closing tag without a name');
      const end = src.indexOf('>', i + 2 + name.length);
      if (end === -1 || src.slice(i + 2 + name.length, end).trim()) fail(`closing tag </${name}> is malformed`);
      const open = stack.pop();
      if (!open || open === root || open.name !== name) fail(`closing tag </${name}> does not match`);
      i = end + 1;
    } else {
      const tag = nameAt(src, i + 1);
      if (!tag) return fail('tag without a name');
      const el: XmlElement = { name: tag, attrs: new Map(), children: [] };
      i += 1 + el.name.length;
      for (;;) {
        while (i < n && /\s/.test(src[i]!)) i++;
        if (i >= n) fail(`tag <${el.name}> is not closed`);
        if (src[i] === '>') {
          i++;
          top().children.push(el);
          stack.push(el);
          break;
        }
        if (src.startsWith('/>', i)) {
          i += 2;
          top().children.push(el);
          break;
        }
        const key = nameAt(src, i);
        if (!key) return fail(`broken attribute in <${el.name}>`);
        i += key.length;
        while (i < n && /\s/.test(src[i]!)) i++;
        if (src[i] !== '=') fail(`attribute ${key} has no value`);
        i++;
        while (i < n && /\s/.test(src[i]!)) i++;
        const q = src[i];
        if (q !== '"' && q !== "'") fail(`the value of attribute ${key} must be quoted`);
        const end = src.indexOf(q!, i + 1);
        if (end === -1) fail(`the value of attribute ${key} is not closed`);
        if (el.attrs.has(key)) fail(`duplicate attribute ${key}`);
        el.attrs.set(key, decodeEntities(src.slice(i + 1, end)));
        i = end + 1;
      }
    }
  }
  if (stack.length > 1) throw new XmlError(`tag <${top().name}> is not closed`);
  const elements = root.children.filter((c): c is XmlElement => 'name' in c);
  if (elements.length !== 1) throw new XmlError(elements.length ? 'the document has more than one root element' : 'no element');
  if (root.children.some((c) => 'text' in c && c.text.trim())) throw new XmlError('text outside the root element');
  return elements[0]!;
}
