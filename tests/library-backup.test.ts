import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { Library, MAX_BACKUP_BYTES } from '../packages/activity/library';
import { parseActivityJsonl } from '../packages/activity/events';

const events = parseActivityJsonl(readFileSync('docs/blueprint/contracts/session-S17.jsonl', 'utf8'));

async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'dr-backup-'));
  t.after(async () => {
    for (const file of await readdir(directory)) await unlink(join(directory, file));
    await rmdir(directory);
  });
  const secrets = {
    value: undefined as string | undefined,
    async get() {
      return this.value;
    },
    async store(_k: string, value: string) {
      this.value = value;
    },
  };
  const path = (id: string) => join(directory, id + '.dr');
  return { directory, secrets, path, library: new Library(directory, secrets) };
}

test('encrypted backup recovers exact sealed bytes, preserves other entries and supports retry', async (t) => {
  const { library, directory, path, secrets } = await setup(t);
  const a = await library.save('import', events);
  const b = await library.save('import', events);
  const sealed = await readFile(path(a.id));
  await writeFile(join(directory, 'ignore.dr'), 'unrelated-marker');
  const backup = await library.backup();
  for (const raw of ['claude.hook', 'received_at', 'unrelated-marker', secrets.value!, directory])
    assert.ok(!backup.includes(raw));
  assert.ok(backup.includes(sealed));
  const c = await library.save('import', events);
  await library.remove(a.id);
  const reopened = new Library(directory, secrets);
  const attempt = Buffer.from(backup);
  const restore = reopened.restore(attempt);
  attempt.fill(0);
  assert.deepEqual(await restore, { restored: 1, skipped: 1 });
  assert.deepEqual(await readFile(path(a.id)), sealed);
  assert.deepEqual(await reopened.restore(backup), { restored: 0, skipped: 2 });
  assert.deepEqual(new Set(await reopened.list()), new Set([a, b, c]));
});

test('restore rejects altered, truncated, wrong-workspace and keyless archives before writing', async (t) => {
  const { library, secrets, directory } = await setup(t);
  const a = await library.save('import', events);
  const b = await library.save('import', events);
  const backup = await library.backup();
  await library.remove(a.id);
  await library.remove(b.id);
  await assert.rejects(library.backup(), /No saved/);
  const other = await setup(t);
  other.secrets.value = secrets.value; // Even a matching key cannot cross storage scopes.
  await assert.rejects(other.library.restore(backup), /Invalid activity backup/);
  const tampered = Buffer.from(backup);
  tampered[tampered.length - 33] ^= 1;
  for (const input of [
    tampered,
    backup.subarray(0, -1),
    Buffer.concat([backup, Buffer.alloc(1)]),
    Buffer.alloc(MAX_BACKUP_BYTES + 1),
  ]) {
    await assert.rejects(library.restore(input), /Invalid activity backup/);
  }
  secrets.value = undefined;
  await assert.rejects(library.restore(backup), /original activity key/);
  assert.equal(secrets.value, undefined);
  assert.deepEqual(await readdir(directory), []);
  assert.deepEqual(await readdir(other.directory), []);
});

test('restore skips expired entries and never resets the sealed 30-day retention clock', async (t) => {
  const { library } = await setup(t);
  const a = await library.save('import', events);
  const day = 86400000;
  const now = t.mock.method(Date, 'now', () => a.createdAt + day);
  const b = await library.save('import', events);
  const backup = await library.backup();
  await library.remove(a.id);
  await library.remove(b.id);
  now.mock.mockImplementation(() => a.createdAt + 30 * day);
  assert.deepEqual(await library.restore(backup), { restored: 1, skipped: 1 });
  assert.deepEqual(await library.list(), [b]);
  now.mock.mockImplementation(() => a.createdAt + 31 * day);
  assert.deepEqual(await library.list(), []);
});

test('busy library, conflicting sealed data or insufficient capacity prevent publication', async (t) => {
  const { library, directory, path } = await setup(t);
  const first = await library.save('import', events);
  const second = await library.save('import', events);
  const backup = await library.backup();
  await library.remove(first.id);
  await library.remove(second.id);
  const lock = join(directory, 'saving.lock');
  await writeFile(lock, '');
  await assert.rejects(library.restore(backup), /busy/);
  await unlink(lock);
  const conflict = Buffer.alloc(100);
  await writeFile(path(second.id), conflict);
  await assert.rejects(library.restore(backup), /conflicts/);
  await assert.rejects(library.backup(), /unreadable/);
  assert.deepEqual(await readdir(directory), [second.id + '.dr']);
  assert.deepEqual(await readFile(path(second.id)), conflict);
  await library.remove(second.id);
  for (let i = 0; i < 49; i++) await writeFile(path(i.toString(16).padStart(32, '0')), conflict);
  await assert.rejects(library.restore(backup), /space/);
  assert.equal((await readdir(directory)).length, 49);
});

test('retry resumes after a publication failure without rewriting previously restored records', async (t) => {
  const { library, path } = await setup(t);
  const a = await library.save('import', events);
  const b = await library.save('import', events);
  const backup = await library.backup();
  await library.remove(a.id);
  await library.remove(b.id);
  const target = library as unknown as {
    publish(id: string, blob: Buffer, restoring: boolean): Promise<void>;
  };
  const original = target.publish.bind(library);
  let published = '';
  const failure = t.mock.method(target, 'publish', async (id: string, blob: Buffer, restoring: boolean) => {
    if (published) throw new Error('fixture interruption');
    await original(id, blob, restoring);
    published = id;
  });
  await assert.rejects(library.restore(backup), /interrupted/);
  failure.mock.restore();
  const sealed = await readFile(path(published));
  assert.equal((await library.list()).length, 1);
  assert.deepEqual(await library.restore(backup), { restored: 1, skipped: 1 });
  assert.deepEqual(await readFile(path(published)), sealed);
  assert.deepEqual(new Set(await library.list()), new Set([a, b]));
});
