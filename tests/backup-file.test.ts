import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readBackup, writeBackup } from '../packages/activity/backup-file';

test('backup picker I/O requires a new destination and a bounded local regular file', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'deepreview-transfer-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'library.drb');
  const bytes = Buffer.from('fixture');
  for (const invalid of ['library.drb', join(root, 'library.json'), '//example.invalid/path/a.drb']) {
    await assert.rejects(writeBackup(invalid, bytes), /local/);
    await assert.rejects(readBackup(invalid), /local/);
  }
  await assert.rejects(writeBackup(path, Buffer.alloc(0)), /size/);
  await writeBackup(path, bytes);
  assert.deepEqual(await readBackup(path), bytes);
  await assert.rejects(writeBackup(path, Buffer.from('replacement')), /never replaced/);
  assert.deepEqual(await readFile(path), bytes);
  const other = join(root, 'other.drb');
  await writeFile(other, '');
  await assert.rejects(readBackup(other), /regular/);
  await link(path, join(root, 'copy.drb'));
  await assert.rejects(readBackup(path), /regular/);
});
