import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import yazl from 'yazl';
import { checkZip, expectedFiles, inventory, preserve, retained } from './artifact.mjs';

const expected = await expectedFiles();
const actual = await readFile('dist/deepreview-ai.vsix');
await checkZip(actual, expected);
const report = await inventory(expected, actual);
assert.deepEqual(report, await readFile('dist/sbom.cdx.json'));
assert.deepEqual(
  JSON.parse(report).components.map((x) => x.name),
  [
    '@jitl/quickjs-ffi-types',
    '@jitl/quickjs-singlefile-cjs-release-sync',
    'quickjs-emscripten-core',
    'semver',
    'typescript',
  ],
);
async function pack(entries) {
  const zip = new yazl.ZipFile();
  for (const [path, bytes] of entries) zip.addBuffer(bytes, path);
  zip.end();
  return buffer(zip.outputStream);
}
const entries = [...expected];
const valid = await pack(entries);
await checkZip(valid, expected);
for (const mutation of [
  entries.slice(1),
  [...entries, ['extension/extra.js', Buffer.from('extra')]],
  [...entries.slice(1), entries.at(-1)],
])
  await assert.rejects(checkZip(await pack(mutation), expected), /Unexpected VSIX/);
for (const path of [
  'extension.vsixmanifest',
  'extension/package.json',
  'extension/dist/semver-LICENSE.txt',
  'extension/dist/worker.cjs',
]) {
  const mutant = new Map(expected);
  const bad = Buffer.from(mutant.get(path));
  bad[2] ^= 1;
  mutant.set(path, bad);
  await assert.rejects(checkZip(await pack(mutant), expected), /content mismatch/);
}
const local = Buffer.from(valid);
local[30] ^= 1;
await assert.rejects(checkZip(local, expected), /Inconsistent ZIP headers/);
await assert.rejects(checkZip(valid.subarray(0, -20), expected));

const temp = await mkdtemp('dist/artifact-test-');
try {
  const first = await preserve(temp, actual, report);
  assert.equal(await preserve(temp, actual, report), first);
  const second = await preserve(temp, valid, await inventory(expected, valid));
  assert.notEqual(first, second);
  await retained(temp, first);
  await retained(temp, second);
  await assert.rejects(retained(temp, '../' + first), /Expected version/);
  const badPath = join(temp, first, 'deepreview-ai.vsix');
  await writeFile(badPath, 'modified');
  await assert.rejects(retained(temp, first), /checksum mismatch/);
  await assert.rejects(preserve(temp, actual, report), /checksum mismatch/);
  assert.equal(await readFile(badPath, 'utf8'), 'modified');
  await writeFile(join(temp, second, 'SHA256SUMS'), 'modified');
  await assert.rejects(retained(temp, second), /checksum mismatch/);
} finally {
  await rm(temp, { recursive: true, force: true });
}
console.log('Artifact tests passed for ZIP contents, metadata, checksums and rollback retention.');
