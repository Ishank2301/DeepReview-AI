import ts from 'typescript';

const sensitive =
  /password|passwd|credential|secret|token|cookie|authorization|api[_$]?key|private[_$]?key|access[_$]?key/i;
const keyMaterial =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-)[A-Za-z0-9_-]{12,}/;
const ordinary = /^[A-Za-z_$][\w$]{0,63}$/;

export function identifier(name: string) {
  if (!ordinary.test(name) || sensitive.test(name) || /[a-f0-9]{20,}/i.test(name) || /\d{7,}/.test(name))
    return '<identifier>';
  return name;
}

interface Span {
  name: string;
  start: number;
  end: number;
}
export interface Redacted {
  code: Map<number, string>;
  functions: Span[];
  calls: Map<string, number[]>;
  truncated: boolean;
}

function refuse(): never {
  throw new Error('Source unavailable for contextual review.');
}

// Emit a closed set of AST tokens. No trivia, user-supplied literal text,
// source slices or printer re-emission. Header comments and JSX text are omitted.
function token(n: ts.Node): string {
  if (ts.isIdentifier(n)) return identifier(n.text);
  if (ts.isPrivateIdentifier(n)) return '#<identifier>';
  if (ts.isStringLiteralLike(n)) return '<string>';
  if (ts.isNumericLiteral(n) || ts.isBigIntLiteral(n)) return '<number>';
  if (ts.isRegularExpressionLiteral(n)) return '<regex>';
  if (ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) return '<template>';
  if (ts.isJsxText(n) || n.kind === ts.SyntaxKind.EndOfFileToken) return '';
  return ts.tokenToString(n.kind) ?? '';
}

export function redact(file: string, text: string, inspect?: (sf: ts.SourceFile) => void): Redacted {
  if (
    !/\.(?:[cm]?[tj]s|[tj]sx)$/i.test(file) ||
    text.includes('\0') ||
    Buffer.byteLength(text) > 256 * 1024 ||
    keyMaterial.test(text)
  )
    refuse();
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const errors = (sf as ts.SourceFile & { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics;
  if (!errors || errors.length) refuse();
  const code = new Map<number, string>(),
    calls = new Map<string, number[]>(),
    functions: Span[] = [];
  let truncated = false,
    visited = 0,
    previous = -1;
  const stack: ts.Node[] = [sf];
  const number = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  while (stack.length) {
    if (++visited > 100_000) refuse();
    const n = stack.pop()!;
    if (ts.isJSDoc(n)) continue;
    if (
      (ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n) || ts.isPropertyDeclaration(n)) &&
      n.initializer &&
      ts.isStringLiteralLike(n.initializer) &&
      (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name)) &&
      sensitive.test(n.name.text)
    )
      refuse();

    if (
      ts.isFunctionDeclaration(n) ||
      ts.isMethodDeclaration(n) ||
      ts.isArrowFunction(n) ||
      ts.isFunctionExpression(n)
    ) {
      const name = ts.isVariableDeclaration(n.parent) ? n.parent.name : n.name;
      if (name && ts.isIdentifier(name))
        functions.push({ name: name.text, start: number(n.getStart(sf)), end: number(n.end) });
    }
    if (ts.isCallExpression(n)) {
      const callee = ts.isPropertyAccessExpression(n.expression) ? n.expression.name : n.expression;
      if (ts.isIdentifier(callee)) {
        const lines = calls.get(callee.text) ?? [];
        if (lines.length < 8) lines.push(number(n.getStart(sf)));
        calls.set(callee.text, lines);
      }
    }
    if (n.kind > ts.SyntaxKind.LastToken) {
      const children = n.getChildren(sf);
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
      continue;
    }
    const piece = token(n);
    if (!piece) continue;
    const pos = n.getStart(sf),
      line = number(pos);
    const current = code.get(line) ?? '';
    const joined = current + (current.length && previous !== pos ? ' ' : '') + piece;
    if (joined.length > 384) {
      truncated = true;
      if (!current.endsWith(' …')) code.set(line, current + ' …');
    } else if (!current.endsWith(' …')) code.set(line, joined);
    previous = n.end;
  }
  // Allow local structural indexing without retaining an AST or reparsing unredacted input.
  inspect?.(sf);
  return { code, functions, calls, truncated };
}
