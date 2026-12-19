import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateReview } from '../packages/pilot/review';
import { fixtures } from '../packages/pilot/fixtures';
import { review } from '../packages/review';

test('synthetic review gate checks every paired fixture with independent location labels', () => {
  const pairs = fixtures();
  assert.equal(new Set(pairs.map((p) => p.name)).size, pairs.length);
  for (const p of pairs) {
    assert.notEqual(p.control, p.changed.replace('§', ''));
    assert.notEqual(p.control, p.before);
  }
  const result = evaluateReview();
  assert.equal(result.evidence, 'synthetic-regression-only');
  assert.equal(result.passed, true, JSON.stringify(result.failures));
  assert.equal(result.pairs, 62);
  assert.equal(result.changes, 124);
  assert.equal(Object.keys(result.byRule).length, 10);
  assert.equal(result.highPrecision.denominator, 50);
  assert.equal(result.highPrecision.rate, 1);
  assert.equal(result.supportedRecall.numerator, 62);
  assert.equal(result.cleanNoise.rate, 0);
  assert.ok(result.cleanNoise.interval95![1] > 0.05);
  assert.ok(Math.abs(result.highPrecision.interval95![0] - 0.92865) < 0.00001);
  assert.doesNotMatch(JSON.stringify(result), /BENIGN_FIXTURE_VALUE|console\.|\.ts/);
});

test('errors and skipped files remain in denominators without exposing exception details', () => {
  const result = evaluateReview((s) => {
    if (s.digest.endsWith('-issue')) throw new Error('PRIVATE_LOCAL_DATA');
    return {
      digest: s.digest,
      checks: [],
      excluded: [{ path: 'PRIVATE_LOCAL_DATA', reason: 'gap' }],
      findings: [],
    };
  });
  assert.equal(result.passed, false);
  assert.equal(result.missedScans, result.changes);
  assert.equal(result.supportedRecall.numerator, 0);
  assert.equal(result.supportedRecall.denominator, result.pairs);
  assert.equal(result.highPrecision.rate, null);
  assert.equal(result.cleanNoise.rate, null);
  assert.equal(result.missedControls, result.pairs);
  assert.equal(result.highPrecision.interval95, null);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_LOCAL_DATA/);
});

test('one match per issue, exact positions, status, severity and noisy controls gate regressions', () => {
  const result = evaluateReview((snapshot, policy) => {
    const report = review(snapshot, policy);
    const f = report.findings[0];
    switch (snapshot.digest) {
      case 'signin-issue':
        report.findings.push({ ...f });
        break;
      case 'profile-issue':
        f.column++;
        break;
      case 'proxy-issue':
        f.line++;
        break;
      case 'retry-issue':
        f.path = 'wrong.ts';
        break;
      case 'browser-issue':
        f.rule = 'other';
        break;
      case 'connect-issue':
        f.status = 'existing';
        break;
      case 'cache-issue':
        f.severity = 'medium';
        break;
      case 'settings-control':
        return review(
          {
            ...snapshot,
            files: [{ ...snapshot.files[0], after: 'console.log(password); console.log(secret);' }],
          },
          policy,
        );
    }
    return report;
  });
  assert.equal(result.passed, false);
  assert.equal(result.duplicates, 1);
  assert.equal(result.unexpected, 8);
  assert.equal(result.highPrecision.denominator, 52);
  assert.equal(result.cleanNoise.numerator, 1);
  assert.equal(result.supportedRecall.numerator, 56);
  assert.equal(result.byRule['privacy.sensitive-log'].numerator, 7);
});
