import ts from 'typescript';
import { inspect } from '../packages/review/rules';
import correctness from '../packages/review/correctness.json';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

type Request = { method?: string; body?: unknown };
type Response = {
  setHeader(key: string, value: string): void;
  status(code: number): Response;
  end(): void;
  json(body: unknown): void;
};
type Rule = { id: string; title: string; remediation: string };
const expected = Object.values(correctness);
const limit = 50;

function catalog(): Rule[] {
  const db = new DatabaseSync(path.join(process.cwd(), 'rules.db'), { readOnly: true });
  try {
    const rows = db.prepare('SELECT id, title, remediation FROM rules ORDER BY id').all();
    const byId = new Map(rows.map((r) => [r.id, r]));
    if (
      rows.length !== expected.length ||
      expected.some((rule) => {
        const row = byId.get(rule.rule);
        return row?.title !== rule.title || row.remediation !== rule.remediation;
      })
    )
      throw new Error('Catalog mismatch');
    return rows.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      remediation: String(row.remediation),
    }));
  } finally {
    db.close();
  }
}

export default function handler(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).end();
  let rules: Rule[];
  try {
    rules = catalog();
  } catch {
    return res.status(503).json({ error: 'Review rules unavailable. Try again later.' });
  }
  if (req.method === 'GET') return res.json({ rules: rules.map(({ id, title }) => ({ id, title })) });
  const body = req.body;
  const source = body && typeof body === 'object' && 'source' in body ? body.source : null;
  if (typeof source !== 'string' || !source.trim() || source.length > 18000)
    return res.status(400).json({ error: 'Enter a snippet of up to 18,000 characters.' });
  try {
    const sf = ts.createSourceFile('snippet.ts', source, ts.ScriptTarget.Latest, true);
    const diagnostics = (sf as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] })
      .parseDiagnostics;
    if (!diagnostics) throw new Error('Parser unavailable');
    if (diagnostics.length)
      return res
        .status(422)
        .json({
          error:
            'Check the syntax on line ' +
            (sf.getLineAndCharacterOfPosition(diagnostics[0].start ?? 0).line + 1) +
            '.',
        });
    const results: (Rule & { line: number })[] = [];
    const pending: ts.Node[] = [sf];
    while (pending.length && results.length <= limit) {
      const node = pending.pop()!;
      inspect(node, (issue) => {
        const rule = rules.find((r) => r.id === issue.rule);
        if (rule)
          results.push({ ...rule, line: sf.getLineAndCharacterOfPosition(issue.node.getStart(sf)).line + 1 });
      });
      const children: ts.Node[] = [];
      ts.forEachChild(node, (child) => {
        children.push(child);
      });
      for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
    }
    return res.json({ results: results.slice(0, limit), truncated: results.length > limit });
  } catch {
    return res.status(422).json({ error: 'Unable to parse this snippet. Try a smaller complete example.' });
  }
}
