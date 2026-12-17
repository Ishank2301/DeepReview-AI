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
