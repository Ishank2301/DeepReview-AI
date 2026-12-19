import assert from 'node:assert/strict';
import test from 'node:test';
import type { Snapshot } from '../packages/contracts';
import { dependencyReport } from '../packages/advisories';

const name = '@demo/fixture';
const lock = (version: string) =>
  JSON.stringify(
    {
      lockfileVersion: 3,
      packages: {
        '': {},
        ['node_modules/' + name]: { version, integrity: 'sha512-abcdef' },
        ['node_modules/other/node_modules/' + name]: { version, integrity: 'sha512-abcdef' },
      },
    },
    null,
    2,
  );
function sample(version: string, prior = '5.1.1'): Snapshot {
  return {
    digest: 'snapshot',
    mode: 'dependencies',
    excluded: [],
    files: [
      { path: 'package.json', before: '{}', after: '{}', baseline: 'known' },
      { path: 'package-lock.json', before: lock(prior), after: lock(version), baseline: 'known' },
    ],
  };
}
const definition = {
  package: { name, ecosystem: 'npm' },
  versions: ['4.0.0'],
  ranges: [
    {
      type: 'SEMVER',
      events: [
        { introduced: '0' },
        { fixed: '1.0.0' },
        { introduced: '1.2.0' },
        { last_affected: '1.5.0' },
        { introduced: '2.0.0-rc.1' },
        { limit: '3.0.0' },
      ],
    },
  ],
};
const entry = {
  id: 'TEST-1234',
  modified: '2024-03-01T00:00:00Z',
  details: 'HIDDEN DATA',
  affected: [definition],
};
const body = JSON.stringify(entry);
test('offline advisory checks handle multiple intervals, fixed endpoints, prereleases and duplicate installations', () => {
  for (const v of ['0.0.0', '0.9.0', '1.2.0', '1.5.0', '2.0.0-rc.1', '2.4.0', '4.0.0']) {
    const result = dependencyReport(sample(v), body);
    assert.equal(result.advisories?.matches, 1, v);
    assert.equal(result.advisories?.packages, 2);
    assert.equal(result.advisories?.status, 'checked');
    assert.match(result.advisories!.digest!, /^[a-f0-9]{64}$/);
    assert.equal(result.findings[0].status, 'introduced');
    assert.equal(result.findings[0].severity, 'high');
    assert.equal(result.findings[0].fixable, false);
    assert.ok(result.findings[0].line > 1);
    assert.doesNotMatch(JSON.stringify(result), /HIDDEN/);
  }
  for (const v of ['1.0.0', '1.1.0', '1.5.1', '2.0.0-alpha', '3.0.0', '5.1.1']) {
    const result = dependencyReport(sample(v), body);
    assert.equal(result.advisories?.matches, 0, v);
    assert.deepEqual(result.excluded, []);
  }
});
test('withdrawn and non-npm advisories do not trigger findings and an existing match stays existing', () => {
  const items = [
    entry,
    { ...entry, id: 'TEST-B', withdrawn: '2024-04-01T00:00:00Z' },
    { ...entry, id: 'TEST-C', affected: [{ ...definition, package: { name, ecosystem: 'Other' } }] },
  ];
  const result = dependencyReport(sample('1.2.0', '1.2.0'), JSON.stringify(items));
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].status, 'existing');
  assert.equal(result.advisories?.records, 1);
});
test('no false assurance from missing, malformed, duplicate or unsupported advisory records', () => {
  const input = sample('1.2.0');
  assert.equal(dependencyReport(input).advisories?.status, 'not-loaded');
  for (const invalid of [
    '[',
    '[]',
    body + ',"unexpected":true',
    JSON.stringify([entry, entry]),
    body.replace('"id":', '"id":"DUP","id":'),
    JSON.stringify({ ...entry, modified: 'no' }),
    JSON.stringify({ ...entry, id: 'url://HIDDEN' }),
    JSON.stringify({ ...entry, affected: [] }),
  ]) {
    const result = dependencyReport(input, invalid);
    assert.equal(result.advisories?.status, 'unavailable');
    assert.ok(result.excluded.length);
    assert.doesNotMatch(JSON.stringify(result), /HIDDEN/);
  }
  const partial = dependencyReport(
    input,
    JSON.stringify({ ...entry, affected: [definition, { ...definition, ranges: [{ type: 'GIT' }] }] }),
  );
  assert.equal(partial.advisories?.status, 'partial');
  assert.equal(partial.advisories?.matches, 1);
  assert.ok(partial.excluded.length);
});
