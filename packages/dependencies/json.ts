export type Obj = Record<string, unknown>;
export type Location = { line: number; column: number };
export const object = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export class InvalidInput extends Error {}
function reject(): never {
  throw new InvalidInput('Invalid JSON, duplicate keys or unsupported JSON structure');
}

// Count structure before invoking the native parser. A small file can otherwise
// expand to millions of nested containers. No recursive descent before this gate.
function bound(s: string) {
  let depth = 0,
    items = 0,
    quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted && c === '\\') {
      i++;
      continue;
    }
    if (c === '"') {
      quoted = !quoted;
      continue;
    }
    if (quoted) continue;
    if (c === '[' || c === '{') {
      depth++;
      items++;
    }
    if (c === ']' || c === '}') depth--;
    if (c === ',') items++;
    if (depth < 0 || depth > 64 || items > 150000)
      throw new InvalidInput('JSON exceeds depth or item limits');
  }
}

// Only index documents already accepted by JSON.parse. Scan property names in
// lexical order, preserving UTF-16 editor positions for escaped or repeated
// names, even on a minified line. Reject duplicate keys instead of losing one.
export function document(text: string, limit: number) {
  if (typeof text !== 'string' || text.length > limit || Buffer.byteLength(text) > limit)
    throw new InvalidInput('Dependency file exceeds the size limit');
  const s = text.replace(/^\uFEFF/, '');
  bound(s);
  let root: unknown;
  try {
    root = JSON.parse(s);
  } catch {
    reject();
  }
  if (!object(root)) reject();
  const positions = new WeakMap<Obj, Map<string, Location>>();
  let at = 0,
    line = 1,
    lineStart = 0;
  function peek() {
    while (at < s.length) {
      const c = s[at];
      if (c === '\n' || c === '\r') {
        if (c === '\r' && s[at + 1] === '\n') at++;
        line++;
        lineStart = ++at;
      } else if (c === ' ' || c === '\t') at++;
      else break;
    }
    return s[at];
  }
  function string() {
    if (s[at++] !== '"') reject();
    while (at < s.length) {
      const c = s[at++];
      if (c === '"') return;
      if (c === '\\') at++;
    }
    reject();
  }
  function walk(value: unknown) {
    const c = peek();
    if (c === '"') return string();
    if (c === '{') {
      if (!object(value)) reject();
      const keys = new Map<string, Location>();
      positions.set(value, keys);
      at++;
      while (peek() !== '}') {
        const start = at;
        string();
        if (at - start > 4096) reject();
        const name: string = JSON.parse(s.slice(start, at));
        if (keys.has(name) || !Object.hasOwn(value, name)) reject();
        keys.set(name, { line, column: start - lineStart + 1 });
        if (peek() !== ':') reject();
        at++;
        walk(value[name]);
        if (peek() === ',') at++;
      }
      at++;
    } else if (c === '[') {
      if (!Array.isArray(value)) reject();
      at++;
      for (const item of value) {
        walk(item);
        if (peek() === ',') at++;
      }
      if (peek() !== ']') reject();
      at++;
    } else {
      // Native JSON parsing has validated numbers, booleans and null.
      while (at < s.length && !/[\s,\]}]/.test(s[at])) at++;
    }
  }
  walk(root);
  return {
    root,
    locate: (node: Obj, key: string) => {
      const pos = positions.get(node)?.get(key);
      if (!pos) reject();
      return pos;
    },
  };
}

export type Document = ReturnType<typeof document>;
