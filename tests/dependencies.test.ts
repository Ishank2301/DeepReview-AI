import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Snapshot, Source } from '../packages/contracts';
import { reviewDependencies, lockedPackages } from '../packages/dependencies';

const manifest = 'package.json',
  lock = 'package-lock.json';
const json = (value: unknown) => JSON.stringify(value, null, 2);
function input(path: string, after: string, before?: string): Source {
  return { path, after, before: before ?? null, baseline: before === undefined ? 'new' : 'known' };
}
const check = (...files: Source[]) => {
  const snapshot: Snapshot = { mode: 'dependencies', files, excluded: [], digest: 'sample' };
  return reviewDependencies(snapshot);
};
const lockfile = (root: object, entries: object = {}, lockfileVersion = 3) =>
  json({ lockfileVersion, packages: { '': root, ...entries } });
const pinned = {
  version: '1.2.3',
  resolved: 'https://registry.example.invalid/archive.tgz',
  integrity: 'sha512-synthetic',
};

test('reports plaintext and embedded user information at the right UTF-16 source location without echoing it', () => {
  const value = 'http://user:do-not-log@example.invalid/archive.tgz?secret=HIDDEN';
  const body = '\uFEFF{\r\n  "dependencies": {"h\\u0065llo": "' + value + '"}\r\n}';
  const data = lockfile(
    { dependencies: { hello: value } },
    { 'node_modules/hello': { version: '1.2.3', resolved: value, hasInstallScript: true } },
  );
  const report = check(input(manifest, body), input(lock, data));
  assert.equal(report.digest, 'sample');
  assert.deepEqual(report.excluded, []);
  const high = report.findings.filter((f) => f.severity === 'high');
  assert.equal(high.length, 4);
  assert.ok(high.every((f) => f.status === 'introduced' && !f.fixable));
  const first = high.find((f) => f.path === manifest && f.rule === 'dependency.insecure-transport');
  assert.equal(first?.line, 2);
  assert.equal(first?.column, 20);
  const at = report.findings.find((f) => f.rule === 'dependency.missing-integrity')!;
  assert.ok(
    data
      .split('\n')
      [at.line - 1].slice(at.column - 1)
      .startsWith('"resolved"'),
  );
  assert.ok(report.findings.some((f) => f.rule === 'dependency.install-script' && f.severity === 'low'));
  assert.doesNotMatch(JSON.stringify(report), /example\.invalid|archive\.tgz|do-not-log|HIDDEN|hello/);
});

test('supports npm v2 and v3, avoids false positives on ranges, optional peers, pinned Git and bundled entries', () => {
  const root = {
    dependencies: { foo: '^1.2.0' },
    optionalDependencies: { platform: '~1.0.0' },
    peerDependencies: { react: '*' },
    scripts: { test: 'placeholder' },
  };
  for (const version of [2, 3]) {
    const data = lockfile(
      root,
      {
        'node_modules/foo': pinned,
        'node_modules/foo/node_modules/child': { version: '2.0.0', inBundle: true },
      },
      version,
    );
    assert.deepEqual(check(input(manifest, json(root)), input(lock, data)).findings, []);
    assert.deepEqual(check(input(manifest, json(root)), input(lock, data)).excluded, []);
  }
  const spec = 'git+ssh://git@example.invalid/project.git#' + 'f'.repeat(40);
  const deps = { dependencies: { source: spec } };
  const ignored = check(
    input(manifest, json(deps)),
    input(
      lock,
      lockfile(deps, {
        'node_modules/source': { version: '1.0.0', resolved: spec },
        'node_modules/local': { link: true, resolved: '../test' },
        'node_modules/cache': { version: '2.0.0', resolved: 'file:cache.tar.gz' },
      }),
    ),
  );
  assert.deepEqual(ignored.findings, []);
  assert.ok(ignored.excluded.some((e) => e.reason.includes('pinned npm')));
});

test('checks moving git refs, wildcard requests, root lifecycle scripts and masked source values', () => {
  const deps = {
    dependencies: {
      a: 'github:owner/repo#stable',
      b: 'git+https://owner.invalid/repo.git',
      c: 'owner/repo',
      d: 'latest',
      e: '*',
      f: 'workspace:*',
    },
    scripts: { postinstall: 'echo NOT_DISCLOSED', test: 'noop' },
  };
  const report = check(input(manifest, json(deps)));
  assert.equal(report.findings.filter((f) => f.rule === 'dependency.unpinned-git').length, 3);
  assert.equal(report.findings.filter((f) => f.rule === 'dependency.floating-version').length, 2);
  assert.equal(report.findings.filter((f) => f.rule === 'dependency.install-script').length, 1);
  assert.equal(report.excluded[0].path, lock);
  assert.doesNotMatch(JSON.stringify(report), /NOT_DISCLOSED|owner\.invalid/);
});

test('detects root request drift in both directions, missing direct packages and mismatched exact pins', () => {
  const current = { dependencies: { a: '1.2.3', b: '^2', c: '1.0.0', d: '^1' } };
  const recorded = { dependencies: { a: '1.2.3', b: '^1', c: '1.0.0', extra: '1.2.3' } };
  const data = lockfile(recorded, {
    'node_modules/a': { ...pinned, version: '1.2.4' },
    'node_modules/b': pinned,
  });
  const report = check(input(manifest, json(current)), input(lock, data));
  assert.equal(report.findings.length, 5);
  assert.equal(report.findings.filter((f) => f.path === lock).length, 1);
  assert.ok(
    report.findings.every((f) => f.rule === 'dependency.manifest-drift' && f.status === 'introduced'),
  );
});

test('uses issue identity rather than offsets for Git comparisons, retains findings when baseline is unknown', () => {
  const root = { dependencies: { x: 'http://first.invalid/x' } };
  const before = json(root),
    after = json({ dependencies: { x: root.dependencies.x, y: 'http://second.invalid/y' } });
  const report = check(input(manifest, '\n\n' + after, before));
  assert.deepEqual(
    report.findings.map((f) => f.status),
    ['introduced', 'existing'],
  );
  for (const source of [
    input(manifest, after, '{'),
    { ...input(manifest, after), baseline: 'unknown' as const },
  ])
    assert.ok(check(source).findings.every((f) => f.status === 'unknown'));
});

test('strict inventory extracts scoped and aliased package identities but never exposes arbitrary paths', () => {
  const data = lockfile(
    {},
    {
      'node_modules/pkg/node_modules/@scope/safe': pinned,
      'node_modules/alias': { ...pinned, name: 'other', version: '2.0.0-rc.1+build' },
      'node_modules/not-pinned': { version: '^2.2.1' },
      'node_modules/malformed': { version: '1.2.3', name: 'http://secret.invalid' },
      'node_modules/local': { version: '1.0.0', link: true },
      'node_modules/source': { version: '1.0.0', resolved: 'git+ssh://git@example.invalid/repo.git' },
      'packages/root': { version: '1.0.0' },
    },
  );
  const list = lockedPackages(data);
  assert.deepEqual(
    list.map((p) => [p.name, p.version]),
    [
      ['@scope/safe', '1.2.3'],
      ['other', '2.0.0-rc.1+build'],
    ],
  );
  for (const item of list)
    assert.ok(
      data
        .split('\n')
        [item.line - 1].slice(item.column - 1)
        .startsWith('"version"'),
    );
  assert.doesNotMatch(JSON.stringify(list), /node_modules|secret|invalid/);
});

test('limits malformed, duplicate, oversized, unsupported and deeply nested inputs with static diagnostics', () => {
  for (const data of [
    '[',
    'null',
    '{"hidden":"PRIVATE",}',
    lockfile({}, {}, 1),
    '{"lockfileVersion":3,"packages":{},"pack\\u0061ges":{}}',
    '{"lockfileVersion":3,"packages":{},"other":' + '['.repeat(1000) + ']'.repeat(1000) + '}',
    ' '.repeat(4 * 1024 * 1024 + 1),
  ]) {
    const report = check(input(lock, data));
    assert.ok(report.excluded.some((e) => e.path === lock));
    assert.throws(
      () => lockedPackages(data),
      (error) => error instanceof Error && !error.message.includes('PRIVATE'),
    );
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
  }
  for (const body of [
    json({ dependencies: ['private-value'] }),
    json({ scripts: { prepare: [] } }),
    ' '.repeat(256 * 1024 + 1),
  ]) {
    const report = check(input(manifest, body), input(lock, lockfile({})));
    assert.ok(report.excluded.some((e) => e.path === manifest));
  }
});

test('finding budget retains a high risk even after many lifecycle signals', () => {
  const packages = Object.fromEntries(
    Array.from({ length: 205 }, (_, i) => ['node_modules/p' + i, { ...pinned, hasInstallScript: true }]),
  );
  packages['node_modules/final'] = {
    ...pinned,
    hasInstallScript: false,
    resolved: 'http://example.invalid/final.tgz',
  };
  const data = lockfile({}, packages);
  const report = check(input(manifest, '{}'), input(lock, data));
  assert.equal(report.findings.length, 200);
  assert.equal(report.findings[0].severity, 'high');
  assert.ok(report.excluded.some((e) => e.reason.includes('limit reached')));
});
