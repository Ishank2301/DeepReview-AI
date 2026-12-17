import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rmdir, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { TestContext } from 'node:test';
import { Library, MAX_EVENTS, parseActivityJsonl } from '../packages/activity';
import { normalizeHook } from '../packages/activity/normalize';

const events = parseActivityJsonl(readFileSync('docs/blueprint/contracts/session-S17.jsonl', 'utf8'));

async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'deepreview-library-'));
  t.after(async () => {
    for (const name of await readdir(directory)) await unlink(join(directory, name));
    await rmdir(directory);
  });
  const keys = new Map<string, string>();
  const secrets = {
    async get(k: string) {
      return keys.get(k);
    },
    async store(k: string, v: string) {
      keys.set(k, v);
    },
  };
  return {
    keys,
    secrets,
    directory,
    library: new Library(directory, secrets),
    path: (id: string) => join(directory, id + '.dr'),
  };
}

test('only explicit saves create a key, entries survive reopening and have no on-disk plaintext', async (t) => {
  const { keys, secrets, directory, library, path } = await setup(t);
  assert.deepEqual(await library.list(), []);
  assert.equal(keys.size, 0);
  const [a, b] = await Promise.all([library.save('import', events), library.save('import', events)]);
  assert.notEqual(a.id, b.id);
  assert.equal(keys.size, 1);
  const sealed = await readFile(path(a.id));
  assert.notDeepEqual(sealed, await readFile(path(b.id)));
  for (const raw of ['claude.hook', 'user_reject', 'received_at', 'command_family', ...keys.values()]) {
    assert.equal(sealed.includes(raw), false);
  }
  if (process.platform !== 'win32') assert.equal((await stat(path(a.id))).mode & 0o777, 0o600);
  assert.equal((await readdir(directory)).length, 2);
  const reopened = new Library(directory, secrets);
  const list = await reopened.list();
  assert.deepEqual(
    list.find((e) => e.id === a.id),
    a,
  );
  assert.equal(reopened.unreadable, 0);
  await reopened.remove(a.id);
  await reopened.remove(a.id);
  assert.deepEqual(await reopened.list(), [b]);
  await assert.rejects(reopened.remove('../outside'), /Invalid/);
});

test('authenticated entries cannot be swapped or modified, partial corruption preserves good entries', async (t) => {
  const { library, path } = await setup(t);
  const a = await library.save('import', events);
  const b = await library.save('import', events);
  const c = await library.save('import', events);
  const blob = await readFile(path(b.id));
  await writeFile(path(a.id), blob);
  blob[blob.length - 1] ^= 1;
  await writeFile(path(b.id), blob);
  assert.deepEqual(await library.list(), [c]);
  assert.equal(library.unreadable, 2);
  assert.deepEqual(new Set(library.unreadableIds), new Set([a.id, b.id]));
  await library.remove(a.id);
  await library.remove(b.id);
  assert.equal(library.unreadable, 0);
});

test('missing SecretStorage key does not overwrite prior data or silently generate a new key', async (t) => {
  const { library, keys } = await setup(t);
  const saved = await library.save('import', events);
  const [[name, value]] = keys;
  keys.clear();
  assert.deepEqual(await library.list(), []);
  assert.equal(library.unreadable, 1);
  await assert.rejects(library.save('import', events), /Missing activity key/);
  assert.equal(keys.size, 0);
  keys.set(name, value);
  assert.deepEqual(await library.list(), [saved]);
});

test('30-day expiry uses sealed creation time and recovers stale partial saves', async (t) => {
  const { library, path, directory } = await setup(t);
  const old = await library.save('import', events);
  const stale = new Date(old.createdAt - 2 * 60 * 60 * 1000);
  for (const file of [join(directory, 'saving.lock'), path(old.id) + '.tmp']) {
    await writeFile(file, 'aborted');
    await utimes(file, stale, stale);
  }
  const now = t.mock.method(Date, 'now', () => old.createdAt + 29 * 86400000);
  const recent = await library.save('import', events);
  assert.deepEqual(await library.list(), [recent, old]);
  now.mock.mockImplementation(() => old.createdAt + 30 * 86400000);
  assert.deepEqual(await library.list(), [recent]);
  assert.deepEqual(await readdir(directory), [recent.id + '.dr']);
});

test('invalid records never reach disk or SecretStorage, live observer records round-trip', async (t) => {
  const { library, keys, directory } = await setup(t);
  const marker = 'HIDDENPRIVATEKEY';
  const extra = { ...events[0], output: marker };
  await assert.rejects(library.save('import', [extra]), /minimized/);
  await assert.rejects(library.save('import', [{ ...events[0], id: marker }]), /minimized/);
  await assert.rejects(library.save('observer', events), /minimized/);
  await assert.rejects(library.save('import', new Array(MAX_EVENTS + 1).fill(events[0])), /minimized/);
  await assert.rejects(library.save('import', [events[0], events[0]]), /minimized/);
  assert.equal(keys.size, 0);
  assert.deepEqual(await readdir(directory), []);
  const observed = normalizeHook(
    {
      session_id: marker,
      hook_event_name: 'PreToolUse',
      tool_name: 'Read',
      tool_use_id: 't1',
      tool_input: { file_path: '/tmp/private.ts' },
    },
    Buffer.alloc(32, 3),
  );
  const entry = await library.save('observer', [observed]);
  assert.deepEqual(await library.list(), [entry]);
  assert.doesNotMatch(JSON.stringify(entry), /private|HIDDENPRIVATEKEY/i);
});
