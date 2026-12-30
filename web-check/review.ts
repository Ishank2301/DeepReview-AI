import ts from 'typescript';
import { inspect } from '../packages/review/rules';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const db = new DatabaseSync(path.join(process.cwd(), 'rules.db'), { readOnly: true });
  try {
    const rules = db.prepare('select id, title from rules order by id').all();
    if (req.method === 'GET') return res.status(rules.length === 3 ? 200 : 503).json({rules});
    if (req.method !== 'POST') return res.status(405).end();
    const source = req.body?.source;
    if (typeof source !== 'string' || !source.trim() || source.length > 18000)
      return res.status(400).json({error:'Enter a snippet of up to 18,000 characters.'});
    const sf = ts.createSourceFile('snippet.ts',source,ts.ScriptTarget.Latest,true);
    if (sf.parseDiagnostics?.length)
      return res.json({error:'The snippet contains a syntax error. Check line ' +
        (sf.getLineAndCharacterOfPosition(sf.parseDiagnostics[0].start ?? 0).line + 1) + '.'});
    const results = [];
    const select = db.prepare('SELECT title,remediation FROM rules WHERE id=?');
    const pending = [sf];
    while (pending.length && results.length < 50) {
      const node = pending.pop();
      inspect(node, issue => {
        if (!issue.rule.startsWith('correctness.')) return;
        const row = select.get(issue.rule);
        if (row) results.push({...row,line:sf.getLineAndCharacterOfPosition(issue.node.getStart(sf)).line + 1});
      });
      ts.forEachChild(node,child=>{pending.push(child)});
    }
    return res.json({results:results.sort((a,b)=>a.line-b.line)});
  } catch {
    return res.status(422).json({error:'Unable to parse this snippet. Try a smaller complete example.'});
  } finally { db.close(); }
}
