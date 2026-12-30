import {build} from 'esbuild';
import {DatabaseSync} from 'node:sqlite';
import {copyFileSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';

const root = import.meta.dirname;
const out = resolve(process.argv[2]);
mkdirSync(join(out,'api'),{recursive:true});
const text=readFileSync(join(root,'../packages/review/rules.ts'),'utf8');
const rows=Array.from(text.matchAll(/rule: '(correctness[.][^']+)'[\s\S]*?title: '([^']+)'[\s\S]*?remediation:\s*'([^']+)'/g));
if(rows.length!==3)throw Error('Review rule definitions before packaging.');
const db=new DatabaseSync(join(out,'rules.db'));
db.exec('CREATE TABLE IF NOT EXISTS rules(id TEXT PRIMARY KEY,title TEXT,remediation TEXT)');
for(const [,id,title,tip] of rows)db.prepare('INSERT OR REPLACE INTO rules VALUES(?,?,?)').run(id,title,tip);
db.close();
copyFileSync(join(root,'index.html'),join(out,'index.html'));
writeFileSync(join(out,'package.json'),JSON.stringify({private:true,engines:{node:'24.x'}}));
writeFileSync(join(out,'vercel.json'),JSON.stringify({
 functions:{'api/review.js':{includeFiles:'rules.db'}},
 rewrites:[{source:'/api/health',destination:'/api/review'}]
}));
await build({entryPoints:[join(root,'review.ts')],platform:'node',format:'cjs',target:'node24',bundle:true,
  outfile:join(out,'api/review.js'),minify:true,legalComments:'inline'});
