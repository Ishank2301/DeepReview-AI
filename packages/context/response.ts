// This file is safe to import from the extension host without bundling the TS parser.
export interface ReviewContext {
  prompt: string;
  lines: number[];
  truncated: boolean;
  // Local-only preview labels in related excerpt order. Never serialize with the provider request.
  relatedFiles?: string[];
}

export interface Suggestion {
  line: number;
  title: string;
  detail: string;
  evidence: string;
  remediation: string;
}

const limits = { title: 120, detail: 480, evidence: 180, remediation: 320 } as const;
type Field = keyof typeof limits;
const fields = Object.keys(limits) as Field[];
const maxSuggestions = 3;
export const responseSchema: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['suggestions'],
  properties: {
    suggestions: {
      type: 'array',
      maxItems: maxSuggestions,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['line', ...fields],
        properties: {
          line: { type: 'integer', minimum: 1 },
          ...Object.fromEntries(
            fields.map((k) => [k, { type: 'string', minLength: 3, maxLength: limits[k] }]),
          ),
        },
      },
    },
  },
};
function fail(): never {
  throw new Error('The model response did not pass structure and evidence checks.');
}

function strictObject(value: unknown, keys: string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((k) => Object.hasOwn(value, k))
  );
}

function clean(value: unknown, field: Field): string {
  if (typeof value !== 'string' || value.length > limits[field] || value.trim().length < 3) fail();
  if (
    /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]|\b(?:https?|javascript|command|vscode|file|data):(?:\/\/|(?=[^\s]))|\x60{3}/iu.test(
      value,
    )
  )
    fail();
  return value.trim();
}

// Validate against the actual serialized after-image, never against the full snapshot.
function afterRows(ctx: ReviewContext): Map<number, string> {
  const payload = JSON.parse(ctx.prompt);
  const rows = new Map<number, string>();
  for (const [line, code] of payload.after) {
    if (typeof code !== 'string' || !ctx.lines.includes(line) || rows.has(line)) fail();
    rows.set(line, code);
  }
  if (rows.size !== ctx.lines.length) fail();
  return rows;
}

/** Never promote model claims to rule findings or executable edits. A citation
 * verifies the location and quoted syntax only, not the proposed interpretation. */
export function parseResponse(text: string, context: ReviewContext): Suggestion[] {
  try {
    if (typeof text !== 'string' || Buffer.byteLength(text) > 16 * 1024) fail();
    const raw: unknown = JSON.parse(text);
    if (
      !strictObject(raw, ['suggestions']) ||
      !Array.isArray(raw.suggestions) ||
      raw.suggestions.length > maxSuggestions
    )
      fail();
    // JSON.parse collapses duplicate keys. Count syntactic keys, including escaped
    // spellings, after checking the allowed flat shape and its total size.
    const tokens = text.match(/"(?:[^"\\]|\\.)*"(?:\s*:)?/g) ?? [];
    const keyCount = tokens.filter((t) => t.endsWith(':')).length;
    if (keyCount !== 1 + raw.suggestions.length * (fields.length + 1)) fail();

    const rows = afterRows(context);
    const accepted: Suggestion[] = [];
    const seen = new Set<string>();
    for (const item of raw.suggestions) {
      if (!strictObject(item, ['line', ...fields])) fail();
      const line = item.line;
      if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) fail();
      const code = rows.get(line);
      const evidence = clean(item.evidence, 'evidence');
      const meaningful = evidence.replace(/<(?:identifier|string|number|regex|template)>/g, '');
      if (!code || !/[a-z_$]/i.test(meaningful) || !code.includes(evidence)) fail();
      // The evidence cannot be an arbitrary substring of an unrelated identifier.
      let matched = false;
      for (let at = code.indexOf(evidence); at >= 0; at = code.indexOf(evidence, at + 1)) {
        const left = /[\w$]/.test(evidence[0]) && /[\w$]/.test(code[at - 1] ?? '');
        const right = /[\w$]/.test(evidence.at(-1)!) && /[\w$]/.test(code[at + evidence.length] ?? '');
        if (!left && !right) {
          matched = true;
          break;
        }
      }
      if (!matched) fail();
      const result: Suggestion = {
        line,
        evidence,
        title: clean(item.title, 'title'),
        detail: clean(item.detail, 'detail'),
        remediation: clean(item.remediation, 'remediation'),
      };
      const key = line + '/' + evidence.replace(/\s+/g, '');
      if (!seen.has(key)) accepted.push(result);
      seen.add(key);
    }
    return accepted;
  } catch {
    fail();
  }
}
