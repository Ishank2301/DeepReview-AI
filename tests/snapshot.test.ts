import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { capture, readAdvisories } from '../packages/snapshot';
import { extendImports } from '../packages/snapshot/imports';
import { relatedCandidates, prepareContext } from '../packages/context';
import { review } from '../packages/review';

function fixture(t: TestContext, init = true) {
  const scratch = mkdtempSync(join(tmpdir(), 'deepreview-snapshot-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 3 }));
  const root = join(scratch, 'repo');
  mkdirSync(root);
  const write = (path: string, body: string | Buffer) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  };
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.autocrlf=false',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=DeepReview',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      {
        cwd: root,
        windowsHide: true,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
        },
      },
    );
  if (init) git('init', '-q');
  const commit = () => {
    git('add', '--all');
    git('commit', '-qm', 'baseline');
  };
  return { root, scratch, git, write, commit };
}

test('tracked import capture keeps staged, working, dirty, ambiguous and untracked sources separate', async (t) => {
  const { root, git, write, commit } = fixture(t);
  const file = 'src/use.ts',
    imported = 'src/api.ts';
  write(file, 'export const value = 0;');
  write(imported, 'export function convert(x){return x.indexValue}');
  commit();
  write(file, 'import {convert} from "./api";\nexport const value=convert(input);');
  git('add', file);
  write(imported, 'export function convert(x){return x.diskValue}');
  write('src/api.js', 'export function convert(x){return x.untrackedValue}');
  const s = await capture(root, { mode: 'staged' });
  const f = await capture(root, { mode: 'file', file });
  const signal = new AbortController().signal;
  const add = (source: typeof s, dirty = new Set<string>()) =>
    extendImports(root, source, relatedCandidates(source, file), dirty, signal);
  const inspect = (source: typeof s) =>
    prepareContext(source, { contracts: [] }, review(source, { contracts: [] }), file, true);
  const staged = await add(s, new Set([imported]));
  assert.match(inspect(staged).prompt, /indexValue/);
  assert.doesNotMatch(inspect(staged).prompt, /diskValue|untrackedValue/);
  const active = await add(f);
  assert.match(inspect(active).prompt, /diskValue/);
  assert.deepEqual(inspect(await add(f, new Set([imported]))).relatedFiles, []);
  write(imported, 'export function convert(x){return x.changed}');
  assert.notEqual(active.digest, (await add(f)).digest);
  assert.equal(staged.digest, (await add(s)).digest);
  git('add', 'src/api.js');
  assert.deepEqual(inspect(await add(f)).relatedFiles, []);
  await assert.rejects(extendImports(root, f, [imported], new Set(), AbortSignal.abort()), {
    name: 'AbortError',
  });
});

test('dependency snapshots compare root manifests to HEAD, bound reads and never follow local links', async (t) => {
  const { root, write, commit } = fixture(t);
  write('package.json', '{}');
  write('package-lock.json', '{"lockfileVersion":3}');
  write('sub/package.json', '{"name":"HIDDEN"}');
  commit();
  const dependencies = await capture(root, {
    mode: 'dependencies',
    overlays: new Map([['package.json', '{"name":"overlay"}']]),
  });
  assert.equal(dependencies.files.length, 2);
  assert.equal(dependencies.files[0].before, '{}');
  assert.match(dependencies.files[0].after, /overlay/);
  assert.doesNotMatch(JSON.stringify(dependencies), /HIDDEN/);
  write('package-lock.json', 'x'.repeat(4194305));
  write('npm-shrinkwrap.json', '{}');
  const large = await capture(root, { mode: 'dependencies' });
  assert.equal(large.files.length, 1);
  assert.ok(large.excluded.some((e) => e.path === 'npm-shrinkwrap.json'));
  assert.ok(large.excluded.some((e) => e.path === 'package-lock.json'));
  write('catalog.json', '[]');
  assert.equal(await readAdvisories(join(root, 'catalog.json')), '[]');
  await assert.rejects(readAdvisories(join(root, 'missing.json')), /OSV/);
});

test('raw HEAD, index, disk and dirty buffers remain distinct, including Unicode paths', async (t) => {
  const { root, git, write, commit } = fixture(t);
  const path = 'src/hello 世界.tsx';
  write(path, 'hello\n');
  write('unchanged.js', 'first\n');
  commit();
  write(path, 'index\n');
  git('add', '--', path);
  write(path, 'disk\n');
  write('untracked.ts', 'private\n');
  write('unchanged.js', 'first\r\n');
  const overlays = new Map([
    [path, 'buffer\n'],
    ['untracked.ts', 'ignored'],
    ['../unsafe.ts', 'ignored'],
  ]);
  const staged = await capture(root, { mode: 'staged', overlays });
  const changes = await capture(root, { mode: 'changes', overlays });
  const disk = await capture(root, { mode: 'changes' });
  const base = { path, before: 'hello\n', baseline: 'known' };
  assert.deepEqual(staged.files, [{ ...base, after: 'index\n' }]);
  assert.deepEqual(changes.files, [{ ...base, after: 'buffer\n' }]);
  assert.deepEqual(disk.files, [{ ...base, after: 'disk\n' }]);
  assert.match(disk.digest, /^[0-9a-f]{64}$/);
  assert.equal(disk.digest, (await capture(root, { mode: 'changes' })).digest);
  assert.notEqual(changes.digest, disk.digest);
  const single = await capture(root, { mode: 'file', file: 'untracked.ts', overlays });
  assert.deepEqual(single.files, [{ path: 'untracked.ts', before: null, after: 'ignored', baseline: 'new' }]);
});

test('unborn HEAD, new staged changes and staged deletion', async (t) => {
  const { root, git, commit, write } = fixture(t);
  write('-a.mjs', 'initial');
  git('add', '--all');
  const staged = await capture(root, { mode: 'staged' });
  assert.deepEqual(staged.files, [{ path: '-a.mjs', before: null, after: 'initial', baseline: 'new' }]);
  commit();
  unlinkSync(join(root, '-a.mjs'));
  write('new.cts', 'new');
  write('doc.md', 'skip');
  git('add', '--all');
  const changed = await capture(root, { mode: 'staged' });
  assert.deepEqual(changed.files, [{ path: 'new.cts', before: null, after: 'new', baseline: 'new' }]);
  assert.deepEqual(
    changed.excluded.map((e) => e.path),
    ['-a.mjs', 'doc.md'],
  );
});

test('file mode needs no repository and rejects unsafe names, binaries and oversize data', async (t) => {
  const { root, write } = fixture(t, false);
  write('ok.jsx', 'on disk');
  write('binary.js', Buffer.from([0, 1]));
  write('latin.ts', Buffer.from([0xfe, 0xff]));
  write('large.ts', 'é'.repeat(131073));
  write('dist/bundle.js', 'unused');
  write('node_modules/mod/index.js', 'unused');
  for (const file of [
    '../external/other.ts',
    '/root.ts',
    '.git/private.ts',
    'a/../ok.jsx',
    'x:other.ts',
    'binary.js',
    'latin.ts',
    'large.ts',
    'dist/bundle.js',
    'node_modules/mod/index.js',
    'ok.json',
  ]) {
    const result = await capture(root, { mode: 'file', file });
    assert.equal(result.files.length, 0, file);
    assert.equal(result.excluded.length, 1, file);
  }
  const result = await capture(root, {
    mode: 'file',
    file: 'ok.jsx',
    overlays: new Map([['ok.jsx', 'overlay']]),
  });
  assert.deepEqual(result.files, [{ path: 'ok.jsx', after: 'overlay', before: null, baseline: 'unknown' }]);
  await assert.rejects(capture(root, { mode: 'changes' }), /repository root/);
});

test('file mode refuses directory symlinks and Windows junctions even with an overlay', async (t) => {
  const { root, scratch } = fixture(t, false);
  mkdirSync(join(scratch, 'external'));
  writeFileSync(join(scratch, 'external', 'other.ts'), 'outside');
  try {
    symlinkSync(
      join(scratch, 'external'),
      join(root, 'link'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return t.skip('Host disallows creating links');
    throw error;
  }
  const file = 'link/other.ts';
  const result = await capture(root, { mode: 'file', file, overlays: new Map([[file, 'overlay']]) });
  assert.equal(result.files.length, 0);
  assert.match(result.excluded[0].reason, /Linked/);
});

test('Git discovery does not run clean filters, hooks, fsmonitor or external diff', async (t) => {
  const { root, write, git, commit } = fixture(t);
  write('src/a.ts', 'first');
  commit();
  const sentinel = join(root, 'unexpected');
  git('config', 'filter.trap.clean', 'echo invoked > unexpected');
  git('config', 'core.fsmonitor', 'echo invoked > unexpected');
  git('config', 'diff.external', 'echo invoked > unexpected');
  write('.gitattributes', '*.ts filter=trap\n');
  write('src/a.ts', 'other');
  const result = await capture(root, { mode: 'changes' });
  assert.equal(result.files[0].after, 'other');
  assert.equal(result.files[0].before, 'first');
  assert.equal(existsSync(sentinel), false);
  await assert.rejects(
    capture(root, { mode: 'changes', git: join(root, 'src', 'a.ts') }),
    /trusted Git executable/,
  );
});

test('per-file, aggregate and count limits retain explicit coverage gaps', async (t) => {
  const { root, git, write } = fixture(t);
  for (let i = 0; i < 101; i++) write('src/' + i + '.ts', 'a');
  git('add', '--all');
  const many = await capture(root, { mode: 'staged' });
  assert.equal(many.files.length, 100);
  assert.match(many.excluded[0].reason, /100-file/);
  for (let i = 0; i < 17; i++) write('src/' + i + '.ts', 'a'.repeat(256 * 1024));
  write('src/18.ts', 'x'.repeat(256 * 1024 + 1));
  const full = await capture(root, { mode: 'changes' });
  assert.ok(full.files.reduce((n, f) => n + Buffer.byteLength(f.after), 0) <= 4 * 1024 * 1024);
  assert.ok(full.excluded.some((e) => e.reason.includes('4 MiB')));
  assert.ok(full.excluded.some((e) => e.reason.includes('256 KiB')));
});

test('cancellation also applies to file mode without Git', async (t) => {
  const { root } = fixture(t, false);
  await assert.rejects(capture(root, { mode: 'file', file: 'a.ts', signal: AbortSignal.abort() }), {
    name: 'AbortError',
  });
});
