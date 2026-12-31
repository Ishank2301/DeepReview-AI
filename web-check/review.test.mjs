import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = process.cwd();
const release = mkdtempSync(join(tmpdir(), 'deepreview-check-'));
const prepare = () => execFileSync(process.execPath, [join(root, 'web-check', 'prepare.mjs'), release]);
test('release catalog, parser bounds and result ordering', (t) => {
  t.after(() => {
    process.chdir(root);
    rmSync(release, { recursive: true, force: true });
  });
  prepare();
  process.chdir(release);
  const handler = createRequire(import.meta.url)(join(release, 'api', 'review.js')).default;
  function check(source) {
    let code = 200,
      body;
    handler(
      { method: source === undefined ? 'GET' : 'POST', body: { source } },
      {
        setHeader() {},
        status(c) {
          code = c;
          return this;
        },
        json(value) {
          body = value;
        },
      },
    );
    return { code, ...body };
  }
  assert.equal(check().rules.length, 3);
  assert.equal(check('  ').code, 400);
  assert.equal(check('const x =').code, 422);
  assert.equal(check('x'.padEnd(18000)).code, 200);
  assert.equal(check('x'.padEnd(18001)).code, 400);
  const findings = check('x === NaN;\n'.repeat(52));
  assert.equal(findings.truncated, true);
  assert.deepEqual(
    findings.results.map((x) => x.line),
    Array.from({ length: 50 }, (_, i) => i + 1),
  );
  assert.equal(check('x === NaN;\n'.repeat(50)).truncated, false);
  assert.deepEqual(check('Number.isNaN(x)').results, []);
  const db = new DatabaseSync('rules.db');
  db.exec("UPDATE rules SET id='unknown' WHERE id='correctness.nan-comparison'");
  db.close();
  assert.equal(check().code, 503);
  prepare();
  assert.equal(check().code, 200);
  renameSync('rules.db', 'hidden.db');
  assert.equal(check('x').code, 503);
  assert.ok(!check().error.includes(release));
});
