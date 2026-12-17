import test from 'node:test';
import assert from 'node:assert/strict';
import type { Snapshot } from '../packages/contracts';
import { review, validateFix } from '../packages/review';
import { sample, samplePolicy } from '../packages/review/sample';

function make(
  after: string,
  before: string | null = null,
  baseline: 'known' | 'new' | 'unknown' = before === null ? 'new' : 'known',
): Snapshot {
  return { ...sample, files: [{ path: 'src/profile.ts', before, after, baseline }] };
}
const check = (s: Snapshot) => review(s, { contracts: [] });
test('P01 preview restores only the two approved fields and never edits the input', () => {
  const copy = structuredClone(sample);
  const report = review(sample, samplePolicy);
  assert.equal(report.findings.length, 1);
  const f = report.findings[0];
  assert.deepEqual([f.status, f.rule, f.fixable], ['introduced', 'privacy.public-fields', true]);
  const v = validateFix(sample, samplePolicy, f.id);
  assert.ok(v.passed);
  assert.equal(v.proposed, sample.files[0].before);
  assert.deepEqual(sample, copy);
  assert.equal(validateFix(make('const x = 1;'), samplePolicy, f.id).passed, false);
});
test('rule set does not load project code or include secrets', () => {
  const code =
    'const password="not-a-live-value-824"; console.log({password}); users.forEach(async x=>f(x)); if (x = y) alert(1); if (x === NaN) g(); el.innerHTML = html;';
  const r = check(make(code));
  assert.equal(r.findings.length, 6);
  assert.equal(JSON.stringify(r).includes('not-a-live-value'), false);
  assert.ok(r.findings.every((f) => f.status === 'introduced' && !f.fixable));
  assert.equal(
    check(make('// console.log(password)\nconsole.log("token"); const password = "placeholder";')).findings
      .length,
    0,
  );
});
test('matching uses occurrence counts and ignores unrelated line shifts', () => {
  const line = 'console.log(password);';
  const r = check(make('\n' + line + '\n' + line, line));
  assert.deepEqual(
    r.findings.map((f) => f.status),
    ['introduced', 'existing'],
  );
  assert.equal(r.findings[1].id, check(make(line)).findings[0].id);
  assert.equal(check(make(line, null, 'unknown')).findings[0].status, 'unknown');
  assert.equal(check(make(line, 'const = ;')).findings[0].status, 'unknown');
});
test('invalid syntax and unresolved contracts cannot be reported clean', () => {
  assert.ok(check(make('const =')).excluded.length);
  for (const body of ['{ ...p }', '{id:p.id, id:p.id}', 'fetchData()']) {
    const s = make('function publicProfile(p) { return ' + body + ' }');
    assert.ok(review(s, samplePolicy).excluded.length);
  }
});
test('block previews for calls, comments, credential literals and incomplete shapes', () => {
  for (const code of [
    'const publicProfile = p=>({id:p.id, name:p.name, extra:g()})',
    'const publicProfile = p=>({id:p.id, name:p.name, /* keep */ extra:p.a})',
    'const publicProfile = p=>({id:p.id, extra:p.a})',
    'const password="only-test-invalid"; const publicProfile = p=>({id:p.id, name:p.name, extra:p.a})',
  ]) {
    const s = make(code);
    const f = review(s, samplePolicy).findings.find((f) => f.rule === 'privacy.public-fields')!;
    assert.equal(f.fixable, false);
    assert.equal(validateFix(s, samplePolicy, f.id).passed, false);
  }
});
test('arrow contracts safely preview first, middle and last removals', () => {
  for (const body of [
    'x:p.x,id:p.id,name:p.name',
    'id:p.id,x:p.x,name:p.name',
    'id:p.id,name:p.name,x:p.x,',
  ]) {
    const s = make('const publicProfile = p=>({' + body + '})');
    const r = review(s, samplePolicy);
    const v = validateFix(s, samplePolicy, r.findings[0].id);
    assert.ok(v.passed);
    assert.doesNotMatch(v.proposed!, /p\.x/);
  }
});
test('bounded output reports truncation', () => {
  const r = check(make('console.log(password);\n'.repeat(201)));
  assert.equal(r.findings.length, 200);
  assert.ok(r.excluded.length);
});
