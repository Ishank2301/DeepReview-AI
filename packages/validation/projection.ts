import ts from 'typescript';
import type { PublicContract } from '../contracts';

export interface Projection {
  script: string;
  keys: string[];
}

const key = (s: string) =>
  /^[A-Za-z_$][A-Za-z0-9_$]{0,99}$/.test(s) && !['__proto__', 'prototype', 'constructor'].includes(s);

export function supportedContract(c: PublicContract): boolean {
  return (
    key(c.functionName) &&
    c.allowed.length > 0 &&
    c.allowed.length <= 32 &&
    c.allowed.every(key) &&
    new Set(c.allowed).size === c.allowed.length
  );
}

type Fn = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;

function unwrap(expr: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  return expr;
}

// Deliberately independent of the static rule's "fixable" heuristic. In particular,
// no shorthand, closure variables, renamed fields or default parameter expressions.
function singleTarget(sf: ts.SourceFile, name: string): Fn | undefined {
  const targets: Fn[] = [];
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === name) targets.push(stmt);
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.name.text !== name) continue;
      if (!(stmt.declarationList.flags & ts.NodeFlags.Const) || !decl.initializer) return;
      const fn = unwrap(decl.initializer);
      if (!ts.isFunctionExpression(fn) && !ts.isArrowFunction(fn)) return;
      targets.push(fn);
    }
  }
  return targets.length === 1 ? targets[0] : undefined;
}

export function extractProjection(text: string, policy: PublicContract): Projection | undefined {
  const sf = ts.createSourceFile(policy.path, text, ts.ScriptTarget.Latest, true);
  if ((sf as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics?.length !== 0)
    return;
  const fn = singleTarget(sf, policy.functionName);
  if (
    !fn?.body ||
    fn.parameters.length !== 1 ||
    (!ts.isArrowFunction(fn) && fn.asteriskToken) ||
    fn.modifiers?.some(
      (m) => m.kind !== ts.SyntaxKind.ExportKeyword && m.kind !== ts.SyntaxKind.DefaultKeyword,
    )
  )
    return;
  const p = fn.parameters[0];
  if (!ts.isIdentifier(p.name) || p.dotDotDotToken || p.questionToken || p.initializer || p.modifiers?.length)
    return;
  const name = p.name.text;
  if (
    !key(name) ||
    p.name.getText(sf) !== name ||
    ['this', 'arguments', 'eval', 'await', 'yield'].includes(name)
  )
    return;

  const body = fn.body;
  const value = ts.isBlock(body)
    ? body.statements.length === 1 && ts.isReturnStatement(body.statements[0])
      ? body.statements[0].expression
      : undefined
    : body;
  if (!value) return;
  const obj = unwrap(value);
  if (!ts.isObjectLiteralExpression(obj) || !obj.properties.length || obj.properties.length > 33) return;
  const keys: string[] = [];
  for (const property of obj.properties) {
    if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) return;
    const k = property.name.text;
    const rhs = property.initializer;
    if (
      !key(k) ||
      keys.includes(k) ||
      property.name.getText(sf) !== k ||
      !ts.isPropertyAccessExpression(rhs) ||
      rhs.questionDotToken ||
      !ts.isIdentifier(rhs.expression) ||
      rhs.expression.getText(sf) !== name ||
      !ts.isIdentifier(rhs.name) ||
      rhs.name.getText(sf) !== k
    )
      return;
    keys.push(k);
  }

  // Transpile only the gated return expression with its original argument binding.
  // No imports, surrounding statements, names of other declarations or type definitions
  // are passed to the guest. Require exact projection syntax a second time after parsing.
  const expression = obj.getText(sf);
  if (expression.length > 12_000 || !/^[\x20\t\r\nA-Za-z0-9_$.,:{}]+$/.test(expression)) return;
  const transpiled = ts.transpileModule('const project = (' + name + ': Input) => (' + expression + ');', {
    fileName: 'projection.ts',
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.None,
      removeComments: true,
      noResolve: true,
      noLib: true,
      types: [],
    },
    reportDiagnostics: true,
  });
  if (transpiled.diagnostics?.some((d) => d.category === ts.DiagnosticCategory.Error)) return;
  return { script: transpiled.outputText, keys };
}
