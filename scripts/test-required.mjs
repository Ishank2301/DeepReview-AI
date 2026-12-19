// The pilot gate must fail if the OS prevents a required test from running.
import { run } from 'node:test';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

const files = (await readdir('tests'))
  .filter((f) => f.endsWith('.test.ts'))
  .sort()
  .map((f) => join('out', 'tests', f.replace(/\.ts$/, '.js')));
if (!files.length) throw new Error('No unit tests found.');
let passed = 0,
  failed = 0;
const results = run({ files, concurrency: 3, timeout: 90000 });
for await (const { type, data } of results) {
  if (type !== 'test:fail' && type !== 'test:pass') continue;
  if (type === 'test:pass' && !data.skip && !data.todo) {
    passed++;
    continue;
  }
  failed++;
  console.error(data.name, data.skip || data.todo || data.details.error);
}
console.log('Required tests passed:', passed, 'failed or skipped:', failed);
if (!passed || failed) process.exitCode = 1;
