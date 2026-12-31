import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { build } from 'esbuild';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

const root = import.meta.dirname;
const out = resolve(process.argv[2]);
mkdirSync(join(out, 'api'), { recursive: true });
const metadata = JSON.parse(readFileSync(join(root, '../packages/review/correctness.json'), 'utf8'));
const rows = Object.values(metadata);
if (
  !rows.length ||
  new Set(rows.map((row) => row.rule)).size !== rows.length ||
  Object.entries(metadata).some(
    ([key, row]) => row.rule !== 'correctness.' + key || !row.title?.trim() || !row.remediation?.trim(),
  )
)
  throw Error('Invalid correctness metadata');
const db = new DatabaseSync(':memory:');
try {
  db.exec('CREATE TABLE rules(id TEXT PRIMARY KEY,title TEXT NOT NULL,remediation TEXT NOT NULL)');
  const insert = db.prepare('INSERT INTO rules VALUES(?,?,?)');
  for (const row of rows) insert.run(row.rule, row.title, row.remediation);
  const next = join(out, 'rules.' + randomUUID() + '.db');
  db.prepare('VACUUM INTO ?').run(next);
  renameSync(next, join(out, 'rules.db'));
} finally {
  db.close();
}
copyFileSync(join(root, 'index.html'), join(out, 'index.html'));
writeFileSync(join(out, 'package.json'), JSON.stringify({ private: true, engines: { node: '24.x' } }));
writeFileSync(
  join(out, 'vercel.json'),
  JSON.stringify({
    functions: { 'api/review.js': { includeFiles: 'rules.db' } },
    rewrites: [{ source: '/api/health', destination: '/api/review' }],
  }),
);
await build({
  entryPoints: [join(root, 'review.ts')],
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  bundle: true,
  outfile: join(out, 'api/review.js'),
  minify: true,
  legalComments: 'inline',
});
