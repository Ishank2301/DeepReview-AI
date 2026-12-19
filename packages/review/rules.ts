import ts from 'typescript';
import type { Finding, PublicContract } from '../contracts';

export type Issue = Pick<
  Finding,
  'rule' | 'severity' | 'confidence' | 'title' | 'detail' | 'evidence' | 'remediation'
> & {
  node: ts.Node;
  replacement?: { start: number; end: number; text: string };
};

const credential =
  /^(?:(?:db|admin|user|client|auth|aws|app|access|refresh|private|api|service|session|bearer|secret)?(?:token|password|passwd|secret|secretkey|apikey)|privatekey|authorization|cookie)$/i;
const sensitive = (name: string) => credential.test(name.replace(/[-_]/g, ''));
const placeholder = /^(?:example|dummy|placeholder|sample|changeme|replace[_ -]?me|your[_ -]|x{5}|<|\$\{)/i;
const hasLiteral = (value: string) => value.trim().length >= 8 && !placeholder.test(value.trim());
const propertyName = (n: ts.Node) => (ts.isIdentifier(n) || ts.isStringLiteral(n) ? n.text : undefined);

function riskyValue(node: ts.Node): boolean {
  if (ts.isIdentifier(node)) return sensitive(node.text);
  if (ts.isPropertyAccessExpression(node)) return sensitive(node.name.text);
  if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression))
    return sensitive(node.argumentExpression.text);
  if (ts.isObjectLiteralExpression(node))
    return node.properties.some((p) =>
      ts.isShorthandPropertyAssignment(p)
        ? sensitive(p.name.text)
        : ts.isPropertyAssignment(p) && riskyValue(p.initializer),
    );
  if (ts.isTemplateExpression(node)) return node.templateSpans.some((s) => riskyValue(s.expression));
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return riskyValue(node.left) || riskyValue(node.right);
  }
  return false;
}

// Deliberately exclude inferred data flows and never interpolate source into messages.
export function inspect(node: ts.Node, emit: (issue: Issue) => void): void {
  if (
    (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) &&
    node.initializer &&
    ts.isStringLiteralLike(node.initializer) &&
    sensitive(propertyName(node.name) ?? '') &&
    hasLiteral(node.initializer.text)
  ) {
    emit({
      node: node.name,
      rule: 'privacy.credential-literal',
      severity: 'high',
      confidence: 'medium',
      title: 'Possible credential stored in source',
      detail: 'A reusable secret could be included in repository history or a build.',
      evidence: 'A credential-like name is assigned a nontrivial string literal. The value is withheld.',
      remediation:
        'Check whether the value is real. If exposed, revoke and replace it, then use an approved secret store.',
    });
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const callee = node.expression;
    if (
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === 'console' &&
      /^(?:log|warn|error|info|debug|trace|dir)$/.test(callee.name.text) &&
      node.arguments.some(riskyValue)
    ) {
      emit({
        node,
        rule: 'privacy.sensitive-log',
        severity: 'high',
        confidence: 'medium',
        title: 'A log may contain sensitive data',
        detail: 'Console output can reach shared logs and diagnostic reports.',
        evidence: 'A console call includes a value with a credential-like name. No value was retained.',
        remediation: 'Remove the sensitive argument or log an approved, non-sensitive identifier.',
      });
    }
    if (
      callee.name.text === 'forEach' &&
      node.arguments[0] &&
      (ts.isArrowFunction(node.arguments[0]) || ts.isFunctionExpression(node.arguments[0])) &&
      node.arguments[0].modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
    ) {
      emit({
        node,
        rule: 'correctness.async-foreach',
        severity: 'medium',
        confidence: 'medium',
        title: 'Async work may finish after its caller',
        detail: 'Array.forEach does not wait for promises returned by its callback.',
        evidence: 'An async callback is supplied to a method named forEach. Confirm this is an array.',
        remediation:
          'For an array, await an explicit loop or await a collection of promises. Test completion and error handling.',
      });
    }
  }
  if (ts.isBinaryExpression(node)) {
    if (
      [
        ts.SyntaxKind.EqualsEqualsToken,
        ts.SyntaxKind.EqualsEqualsEqualsToken,
        ts.SyntaxKind.ExclamationEqualsToken,
        ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ].includes(node.operatorToken.kind) &&
      [node.left, node.right].some((n) => ts.isIdentifier(n) && n.text === 'NaN')
    ) {
      emit({
        node,
        rule: 'correctness.nan-comparison',
        severity: 'medium',
        confidence: 'high',
        title: 'Equality cannot detect NaN',
        detail: 'The standard NaN value is unequal to itself.',
        evidence: 'An equality or inequality expression directly compares a value with NaN.',
        remediation: 'Use Number.isNaN for a numeric value. Test both a normal number and NaN.',
      });
    }
    if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      if (
        ts.isIfStatement(node.parent) ||
        ts.isWhileStatement(node.parent) ||
        ts.isDoStatement(node.parent)
      ) {
        emit({
          node,
          rule: 'correctness.condition-assignment',
          severity: 'medium',
          confidence: 'medium',
          title: 'A condition changes a value',
          detail: 'An assignment can change the branch outcome and mutate state.',
          evidence: 'A direct assignment is the test of an if or loop statement.',
          remediation:
            'Check whether equality was intended. If mutation is deliberate, make the assignment explicit before testing.',
        });
      }
      if (
        ts.isPropertyAccessExpression(node.left) &&
        /^(?:innerHTML|outerHTML)$/.test(node.left.name.text) &&
        !ts.isStringLiteralLike(node.right)
      ) {
        emit({
          node: node.left,
          rule: 'security.dynamic-html',
          severity: 'medium',
          confidence: 'medium',
          title: 'Review dynamic HTML rendering',
          detail: 'Content from outside the application may be interpreted as markup.',
          evidence:
            'A nonliteral expression is assigned to an HTML property. Trust and sanitization are unverified.',
          remediation:
            'Prefer textContent for plain text. For required markup, verify the approved sanitization boundary.',
        });
      }
    }
  }
}

function unwrap(n: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(n)) n = n.expression;
  return n;
}

// Resolve lexical declarations only. The host can serve this exact in-memory
// source and nothing else, even for triple-slash references or type imports.
function localBindings(sf: ts.SourceFile) {
  const program = ts.createProgram(
    [sf.fileName],
    {
      target: ts.ScriptTarget.Latest,
      allowJs: true,
      noLib: true,
      noResolve: true,
      types: [],
    },
    {
      getSourceFile: (path) => (path === sf.fileName ? sf : undefined),
      getCurrentDirectory: () => '',
      getCanonicalFileName: (path) => path,
      getDefaultLibFileName: () => '',
      fileExists: (path) => path === sf.fileName,
      readFile: () => undefined,
      resolveModuleNames: (names) => names.map(() => undefined),
      resolveTypeReferenceDirectives: (names) => names.map(() => undefined),
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => '\n',
      writeFile: () => {},
    },
  );
  if (program.getSourceFile(sf.fileName) !== sf) throw new Error('Unavailable lexical scope');
  const checker = program.getTypeChecker();
  return (id: ts.Identifier) => checker.resolveName(id.text, id, ts.SymbolFlags.Value, false)?.declarations;
}

function valueExpression(expr: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(expr) ||
    ts.isNonNullExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isTypeAssertionExpression(expr) ||
    ts.isSatisfiesExpression(expr)
  )
    expr = expr.expression;
  return expr;
}

function member(expr: ts.Expression) {
  const n = valueExpression(expr);
  if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.name))
    return { base: n.expression, key: n.name.text };
  if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression))
    return { base: n.expression, key: n.argumentExpression.text };
  return undefined;
}

function moduleName(source: ts.Expression) {
  if (!ts.isStringLiteralLike(source)) return undefined;
  const name = source.text.replace(/^node:/, '');
  return /^(?:child_process|https|tls|process)$/.test(name) ? name : undefined;
}

function builtins(sf: ts.SourceFile) {
  let lookup: ReturnType<typeof localBindings> | undefined;
  const bindings = (id: ts.Identifier) => (lookup ??= localBindings(sf))(id);
  function required(expr: ts.Expression) {
    const value = valueExpression(expr);
    if (
      ts.isCallExpression(value) &&
      value.arguments.length === 1 &&
      ts.isIdentifier(value.expression) &&
      value.expression.text === 'require' &&
      !bindings(value.expression)?.length
    )
      return moduleName(value.arguments[0]);
    return undefined;
  }
  // Only recognize direct built-in bindings. Never infer a sink from a method
  // name on an arbitrary object or follow assignments, wrappers or re-exports.
  function resolve(expr: ts.Expression, depth = 0): string | undefined {
    if (depth > 2) return;
    const n = valueExpression(expr);
    const m = member(n);
    if (m) {
      const base = resolve(m.base, depth + 1);
      return base && base + '.' + m.key;
    }
    if (!ts.isIdentifier(n)) return required(n);
    const decls = bindings(n);
    if (!decls?.length) {
      if (n.text === 'globalThis') return 'globalThis';
      if (n.text === 'process') return 'process';
      if (n.text === 'eval' || n.text === 'Function') return 'globalThis.' + n.text;
      return;
    }
    if (decls.length !== 1) return;
    const decl = decls[0];
    if (ts.isImportSpecifier(decl) || ts.isImportClause(decl) || ts.isNamespaceImport(decl)) {
      const clause = ts.isImportSpecifier(decl)
        ? decl.parent.parent
        : ts.isImportClause(decl)
          ? decl
          : decl.parent;
      if (clause.isTypeOnly || !ts.isImportDeclaration(clause.parent)) return;
      const source = moduleName(clause.parent.moduleSpecifier);
      if (!ts.isImportSpecifier(decl)) return source;
      if (!source || decl.isTypeOnly) return;
      const name = (decl.propertyName ?? decl.name).text;
      return name === 'default' ? source : source + '.' + name;
    }
    if (
      ts.isImportEqualsDeclaration(decl) &&
      !decl.isTypeOnly &&
      ts.isExternalModuleReference(decl.moduleReference)
    )
      return moduleName(decl.moduleReference.expression);
    const variable = ts.isBindingElement(decl) ? decl.parent.parent : decl;
    if (
      !ts.isVariableDeclaration(variable) ||
      !variable.initializer ||
      !(variable.parent.flags & ts.NodeFlags.Const)
    )
      return;
    const source = required(variable.initializer);
    if (ts.isBindingElement(decl)) {
      if (!source || decl.dotDotDotToken || decl.initializer || !ts.isObjectBindingPattern(decl.parent))
        return;
      const name = propertyName(decl.propertyName ?? decl.name);
      return name && source + '.' + name;
    }
    if (source) return source;
    const ref = member(variable.initializer);
    if (!ref) return;
    const namespace = required(ref.base);
    return namespace && namespace + '.' + ref.key;
  }
  return resolve;
}

function dynamic(expr: ts.Expression): boolean {
  const n = valueExpression(expr);
  if (
    ts.isStringLiteralLike(n) ||
    ts.isNumericLiteral(n) ||
    ts.isBigIntLiteral(n) ||
    n.kind === ts.SyntaxKind.TrueKeyword ||
    n.kind === ts.SyntaxKind.FalseKeyword ||
    n.kind === ts.SyntaxKind.NullKeyword
  )
    return false;
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken)
    return dynamic(n.left) || dynamic(n.right);
  if (ts.isTemplateExpression(n)) return n.templateSpans.some((span) => dynamic(span.expression));
  if (ts.isConditionalExpression(n)) return dynamic(n.whenTrue) || dynamic(n.whenFalse);
  return true;
}

// Work backwards so a later override, spread or unknown key cannot be ignored.
function option(expr: ts.Expression | undefined, key: string) {
  const obj = expr && valueExpression(expr);
  if (!obj || !ts.isObjectLiteralExpression(obj)) return;
  for (let i = obj.properties.length - 1; i >= 0; i--) {
    const prop = obj.properties[i];
    if (ts.isSpreadAssignment(prop) || ts.isComputedPropertyName(prop.name)) return;
    if (propertyName(prop.name) === key)
      return ts.isPropertyAssignment(prop) ? valueExpression(prop.initializer) : undefined;
  }
  return;
}

function usesShell(target: string, args: readonly ts.Expression[]) {
  if (target === 'child_process.exec' || target === 'child_process.execSync') return dynamic(args[0]);
  if (!/^child_process\.(?:spawn|execFile)(?:Sync)?$/.test(target)) return false;
  const second = args[1] && valueExpression(args[1]);
  const hasOptions = second && ts.isObjectLiteralExpression(second);
  const shell = option(hasOptions ? second : args[2], 'shell');
  if (!shell || !(shell.kind === ts.SyntaxKind.TrueKeyword || (ts.isStringLiteralLike(shell) && shell.text)))
    return false;
  return (
    dynamic(args[0]) ||
    (!hasOptions &&
      second &&
      (ts.isArrayLiteralExpression(second) ? second.elements.some(dynamic) : dynamic(second)))
  );
}

function tlsIssue(node: ts.Node, processWide: boolean): Issue {
  return {
    node,
    rule: 'security.tls-verification',
    severity: 'high',
    confidence: 'high',
    title: 'TLS settings disable certificate verification',
    detail: 'The connection may accept a certificate that does not belong to a trusted server.',
    evidence: processWide
      ? 'An assignment disables Node TLS certificate checks through the process environment.'
      : 'A Node TLS client or HTTPS agent explicitly disables peer certificate verification.',
    remediation:
      'Keep certificate verification enabled. Configure the intended trust store or test CA instead.',
  };
}

export function securityInspector(sf: ts.SourceFile) {
  const resolve = builtins(sf);
  // Most files have no relevant module specifier. Avoid constructing a binder
  // just for unrelated calls. Escaped source still gets checked.
  const mayImport = /child_process|https|tls|\\[ux]/.test(sf.text);
  return (node: ts.Node, emit: (issue: Issue) => void) => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const prop = member(node.left);
      if (prop?.key !== 'NODE_TLS_REJECT_UNAUTHORIZED' || ts.findAncestor(node, ts.isWithStatement)) return;
      const value = valueExpression(node.right);
      if (
        (ts.isStringLiteralLike(value) || ts.isNumericLiteral(value)) &&
        value.text === '0' &&
        resolve(prop.base) === 'process.env'
      )
        emit(tlsIssue(node, true));
      return;
    }
    if ((!ts.isCallExpression(node) && !ts.isNewExpression(node)) || !node.arguments?.length) return;
    const callee = valueExpression(node.expression);
    const key = ts.isIdentifier(callee) ? callee.text : member(callee)?.key;
    if (!key || (!mayImport && key !== 'eval' && key !== 'Function')) return;
    const target = resolve(callee);
    if (!target || ts.findAncestor(node, ts.isWithStatement)) return;
    const args = node.arguments;
    if (
      (target === 'globalThis.eval' && ts.isCallExpression(node) && dynamic(args[0])) ||
      (target === 'globalThis.Function' && args.some(dynamic))
    ) {
      emit({
        node,
        rule: 'security.dynamic-code',
        severity: 'medium',
        confidence: 'medium',
        title: 'Review dynamic JavaScript evaluation',
        detail: 'Dynamically supplied text could become executable code. Input trust is unknown.',
        evidence: 'A global eval call or Function constructor uses an argument beyond simple literals.',
        remediation: 'Use a data parser or dispatch through a fixed set of permitted operations.',
      });
    } else if (ts.isCallExpression(node) && usesShell(target, args)) {
      emit({
        node,
        rule: 'security.dynamic-shell',
        severity: 'medium',
        confidence: 'medium',
        title: 'Review dynamic input to a shell',
        detail: 'A shell can interpret input as command syntax. This check cannot verify the input source.',
        evidence: 'A Node child process call passes a dynamic command or arguments through a shell.',
        remediation:
          'Use a fixed executable with validated arguments passed separately and shell mode disabled.',
      });
    } else {
      const limit =
        target === 'tls.connect'
          ? 3
          : target === 'https.Agent'
            ? 1
            : target === 'https.request' || target === 'https.get'
              ? 2
              : 0;
      for (const arg of args.slice(0, limit)) {
        const verify = option(arg, 'rejectUnauthorized');
        if (verify?.kind === ts.SyntaxKind.FalseKeyword) {
          emit(tlsIssue(verify.parent, false));
          return;
        }
      }
    }
  };
}

// Only recommend a removal on a single direct return, with every required field
// present and no computed keys, comments, spreads, nested calls or duplicate keys.
export function inspectContract(
  sf: ts.SourceFile,
  contract: PublicContract,
  emit: (issue: Issue) => void,
): string | undefined {
  const bodies: ts.ConciseBody[] = [];
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === contract.functionName && stmt.body)
      bodies.push(stmt.body);
    if (ts.isVariableStatement(stmt))
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || decl.name.text !== contract.functionName || !decl.initializer)
          continue;
        const fn = unwrap(decl.initializer);
        if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) bodies.push(fn.body);
      }
  }
  if (bodies.length !== 1) return 'Contract target missing or ambiguous';
  const body = bodies[0];
  const value = ts.isBlock(body)
    ? body.statements.length === 1 && ts.isReturnStatement(body.statements[0])
      ? body.statements[0].expression
      : undefined
    : body;
  const obj = value && unwrap(value);
  if (!obj || !ts.isObjectLiteralExpression(obj)) return 'Contract needs a single object return';
  const props = [...obj.properties];
  const keys = props.map((p) => p.name && propertyName(p.name));
  if (keys.some((k) => k === undefined || k === '__proto__') || new Set(keys).size !== keys.length)
    return 'Contract has dynamic, spread or duplicate keys';
  const extras = props.filter((_, i) => !contract.allowed.includes(keys[i]!));
  const missing = contract.allowed.some((k) => !keys.includes(k));
  if (!extras.length && !missing) return;
  const target = extras[0] ?? obj;
  const issue: Issue = {
    node: target,
    rule: 'privacy.public-fields',
    severity: extras.length ? 'high' : 'medium',
    confidence: 'high',
    title: extras.length
      ? 'Public response exceeds its field contract'
      : 'Public response omits an expected field',
    detail: extras.length
      ? 'The returned object contains fields outside your approved set. Verify where this response is used.'
      : 'Callers may receive incomplete data.',
    evidence:
      extras.length +
      ' extra and ' +
      contract.allowed.filter((k) => !keys.includes(k)).length +
      ' missing fields against the approved contract.',
    remediation:
      'Return exactly the approved fields. Check normal output and verify that extra properties stay private.',
  };
  const simple = props.every(
    (p) =>
      (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer) ||
      (ts.isPropertyAssignment(p) &&
        (ts.isIdentifier(p.initializer) ||
          (ts.isPropertyAccessExpression(p.initializer) && ts.isIdentifier(p.initializer.expression)))),
  );
  if (extras.length === 1 && !missing && simple && props.length > 1 && !/\/[/*]/.test(obj.getText(sf))) {
    const idx = props.indexOf(target);
    const start = idx === 0 ? target.getStart(sf) : props[idx - 1].end;
    const end = idx === 0 ? props[1].getStart(sf) : target.end;
    issue.replacement = { start, end, text: '' };
  }
  emit(issue);
}
