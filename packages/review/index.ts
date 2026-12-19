import { createHash } from 'node:crypto';
import ts from 'typescript';
import type { Snapshot, Finding, Policy, Report, Validation, Source } from '../contracts';
import { inspect, inspectContract, Issue, securityInspector } from './rules';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const rank = { high: 0, medium: 1, low: 2 };
const maxIssues = 200;
type Located = { issue: Issue; line: number; column: number; signature: string };
type Scan = { entries: Located[]; gaps: string[] };

function scope(node: ts.Node): string {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (
      (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isVariableDeclaration(n)) &&
      n.name &&
      ts.isIdentifier(n.name)
    )
      return n.name.text;
  }
  return '';
}

function scan(path: string, code: string, policy: Policy): Scan {
  const entries: Located[] = [],
    gaps: string[] = [];
  try {
    const sf = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true);
    // This parser exposes diagnostics at runtime. Fail closed on a compiler API change.
    const diagnostics = (sf as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] })
      .parseDiagnostics;
    if (!diagnostics || diagnostics.length)
      return { entries, gaps: ['Syntax could not be parsed completely'] };
    const emit = (issue: Issue) => {
      if (entries.length >= maxIssues) {
        if (!gaps.includes('Finding limit reached')) gaps.push('Finding limit reached');
        return;
      }
      const pos = sf.getLineAndCharacterOfPosition(issue.node.getStart(sf));
      // Location is deliberately excluded. An unchanged finding does not become new when a line moves.
      const signature = hash(
        JSON.stringify([path, issue.rule, scope(issue.node), issue.node.getText(sf), issue.evidence]),
      );
      entries.push({ issue, line: pos.line + 1, column: pos.character + 1, signature });
    };
    const checkSecurity = securityInspector(sf);
    const stack: ts.Node[] = [sf];
    while (stack.length) {
      const n = stack.pop()!;
      inspect(n, emit);
      checkSecurity(n, emit);
      ts.forEachChild(n, (c) => {
        stack.push(c);
      });
    }
    for (const contract of policy.contracts.filter((c) => c.path === path)) {
      const gap = inspectContract(sf, contract, emit);
      if (gap) gaps.push(gap);
    }
  } catch {
    return { entries: [], gaps: ['Parser resource limit or unsupported syntax'] };
  }
  return { entries: entries.sort((a, b) => a.line - b.line || a.column - b.column), gaps };
}

function analyze(file: Source, policy: Policy) {
  const base = file.before === null ? null : scan(file.path, file.before, policy);
  const current = scan(file.path, file.after, policy);
  const counts = new Map<string, number>(),
    order = new Map<string, number>();
  for (const m of base?.entries ?? []) counts.set(m.signature, (counts.get(m.signature) ?? 0) + 1);
  const findings = current.entries.map(({ issue, line, column, signature }) => {
    const nth = (order.get(signature) ?? 0) + 1;
    order.set(signature, nth);
    const known = nth <= (counts.get(signature) ?? 0);
    const status: Finding['status'] = known
      ? 'existing'
      : file.baseline === 'new' || (file.baseline === 'known' && base && !base.gaps.length)
        ? 'introduced'
        : 'unknown';
    const { node, replacement, ...fields } = issue;
    const finding: Finding = {
      ...fields,
      path: file.path,
      line,
      column,
      status,
      id: hash(signature + '#' + nth),
      fixable:
        !!replacement &&
        !current.gaps.length &&
        !current.entries.some((m) => m.issue.rule === 'privacy.credential-literal'),
    };
    return { finding, replacement };
  });
  const gaps = current.gaps.concat((base?.gaps ?? []).map((reason) => 'Baseline • ' + reason));
  return { findings, gaps };
}

export function review(snapshot: Snapshot, policy: Policy): Report {
  const excluded = snapshot.excluded.slice(),
    findings: Finding[] = [];
  for (const file of snapshot.files) {
    if (findings.length >= maxIssues) {
      excluded.push({ path: file.path, reason: 'Review finding limit reached' });
      continue;
    }
    const result = analyze(file, policy);
    for (const reason of result.gaps) excluded.push({ path: file.path, reason });
    if (findings.length + result.findings.length > maxIssues)
      excluded.push({ path: file.path, reason: 'Review finding limit reached' });
    findings.push(...result.findings.slice(0, maxIssues - findings.length).map((f) => f.finding));
  }
  findings.sort(
    (a, b) =>
      rank[a.severity] - rank[b.severity] ||
      Number(a.status === 'existing') - Number(b.status === 'existing') ||
      a.path.localeCompare(b.path) ||
      a.line - b.line,
  );
  const checks = [
    'JS/TS syntax patterns',
    'Credential and log heuristics',
    'Dynamic HTML assignments',
    'Dynamic JavaScript and Node shell calls',
    'Node TLS verification settings',
    'Async callbacks and conditional logic',
  ];
  if (policy.contracts.some((c) => snapshot.files.some((f) => c.path === f.path)))
    checks.push('Public field contracts');
  return { digest: snapshot.digest, findings, excluded, checks: snapshot.files.length ? checks : [] };
}

// A preview receipt only. No project execution or filesystem writes occur here.
export function validateFix(snapshot: Snapshot, policy: Policy, findingId: string): Validation {
  for (const file of snapshot.files) {
    const result = analyze(file, policy);
    const entry = result.findings.find((f) => f.finding.id === findingId);
    if (!entry) continue;
    const change = entry.replacement;
    if (!entry.finding.fixable || !change)
      return { passed: false, checks: ['No narrowly scoped repair available'] };
    const proposed = file.after.slice(0, change.start) + change.text + file.after.slice(change.end);
    const post = analyze({ ...file, after: proposed }, policy);
    const allowed = new Set(result.findings.filter((f) => f !== entry).map((f) => f.finding.id));
    if (
      post.gaps.some((g) => !g.startsWith('Baseline • ')) ||
      post.findings.some((f) => !allowed.has(f.finding.id)) ||
      post.findings.some((f) => f.finding.id === findingId) ||
      post.findings.length !== allowed.size
    )
      return { passed: false, checks: ['Re-scan could not verify a minimal change'] };
    return {
      passed: true,
      proposed,
      removal: change.text === '' ? { start: change.start, end: change.end } : undefined,
      checks: ['Candidate parses', 'Field contract matches', 'No other finding changed'],
    };
  }
  return { passed: false, checks: ['Finding does not belong to this snapshot'] };
}
