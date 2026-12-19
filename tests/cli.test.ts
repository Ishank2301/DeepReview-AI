import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'deepreview-cli-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const run = (...args: string[]) => {
    const main = join(__dirname, '..', 'apps', 'cli', 'index.js');
    const result = spawnSync(process.execPath, [main, ...args], {
      cwd,
      env,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    });
    assert.ifError(result.error);
    assert.ok(result.status !== null, 'CLI exited without a status');
    return result;
  };
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=DeepReview',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      { cwd, env, windowsHide: true },
    );
  const write = (path: string, body: string) => writeFileSync(join(cwd, path), body);
  return { cwd, run, git, write };
}

test('CLI keeps index separate from working changes, never prints source, and never executes it', (t) => {
  const { cwd, run, git, write } = fixture(t);
  git('init', '-q');
  write('lib.js', 'const x = 1;\n');
  git('add', '--all');
  git('commit', '-qm', 'base');
  const staged =
    "const apiKey = 'fictional-value-for-testing';\nrequire('fs').writeFileSync('unexpected','');\n";
  write('lib.js', staged);
  git('add', 'lib.js');
  const disk = 'const x = 2;\n';
  write('lib.js', disk);
  const clean = run();
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /1 JS\/TS file\(s\).*0 finding/);
  const result = run('--json', '--staged');
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stderr, '');
  assert.doesNotMatch(result.stdout, /fictional-value|writeFileSync|const apiKey/);
  const report = JSON.parse(result.stdout);
  assert.equal(report.mode, 'staged');
  assert.equal(report.status, 'new-high');
  assert.equal(report.complete, true);
  assert.equal(report.newHighCount, 1);
  assert.equal(report.findings[0].status, 'introduced');
  assert.equal(report.findings[0].rule, 'privacy.credential-literal');
  assert.equal(existsSync(join(cwd, 'unexpected')), false);
  assert.equal(readFileSync(join(cwd, 'lib.js'), 'utf8'), disk);
});

test('CLI reports missing baseline and parse exclusions as incomplete', (t) => {
  const { run, write } = fixture(t);
  write('example.ts', 'console.log(token);\n');
  const result = run('--file', './example.ts', '--json');
  assert.equal(result.status, 3, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.unknownBaselines, ['example.ts']);
  assert.equal(report.findings[0].status, 'unknown');
  assert.equal(report.newHighCount, 0);
  assert.equal(report.complete, false);
  write('broken.ts', 'export const x = ;');
  const invalid = run('--file', 'broken.ts');
  assert.equal(invalid.status, 3);
  assert.match(invalid.stdout, /Incomplete coverage/);
  assert.match(invalid.stdout, /Syntax/);
});

test('dependency review works offline, labels missing OSV data and suppresses raw sources', (t) => {
  const { git, run, write } = fixture(t);
  git('init', '-q');
  write('package.json', '{}');
  write('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { '': {} } }));
  git('add', '--all');
  git('commit', '-qm', 'base');
  const packages = {
    '': {},
    'node_modules/mock-lib': {
      version: '1.0.0',
      resolved: 'https://example.invalid/HIDDEN',
      integrity: 'sha512-1234',
    },
  };
  write('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages }));
  const partial = run('--dependencies', '--json');
  assert.equal(partial.status, 3);
  assert.equal(JSON.parse(partial.stdout).advisories.status, 'not-loaded');
  write(
    'catalog.json',
    JSON.stringify({
      id: 'TEST-0001',
      modified: '2024-01-01T00:00:00Z',
      affected: [{ package: { ecosystem: 'npm', name: 'mock-lib' }, versions: ['1.0.0'] }],
    }),
  );
  const matched = run('--dependencies', '--osv', 'catalog.json', '--json');
  assert.equal(matched.status, 1);
  const report = JSON.parse(matched.stdout);
  assert.equal(report.advisories.matches, 1);
  assert.equal(report.findings[0].rule, 'dependency.osv');
  assert.doesNotMatch(matched.stdout, /HIDDEN|example.invalid/);
  assert.equal(run('--staged', '--dependencies').status, 2);
  assert.equal(run('--osv', 'catalog.json').status, 2);
  assert.equal(run('--dependencies', '--osv', 'missing.json').status, 2);
});

test('CLI rejects ambiguous and unsafe arguments without echoing them', (t) => {
  const { run } = fixture(t);
  for (const args of [
    ['--file', '../outside.ts'],
    ['--file', 'file.ts', '--staged'],
    ['--bad-\x1b[2J'],
    [],
  ]) {
    const result = run(...args, '--json');
    assert.equal(result.status, 2);
    assert.equal(result.stderr, '');
    assert.equal(JSON.parse(result.stdout).status, 'error');
    assert.doesNotMatch(result.stdout, /outside\.ts|\x1b|--bad-/);
  }
  const help = run('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--staged/);
});
