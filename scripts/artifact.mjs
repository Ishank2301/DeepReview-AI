import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { crc32 } from 'node:zlib';
import yauzl from 'yauzl';
// Pinned vsce processors generate the two XML documents and rewrite README links.
// Supply an independent allowlist rather than trusting .vscodeignore or the ZIP.
import { createDefaultProcessors, processFiles } from '@vscode/vsce/out/package.js';

const name = 'deepreview-ai.vsix',
  bom = 'sbom.cdx.json',
  receipt = 'SHA256SUMS';
const digest = (b) => createHash('sha256').update(b).digest('hex');
const check = (ok, why) => {
  if (!ok) throw new Error(why);
};
const json = (b) => JSON.parse(b.toString('utf8'));
const versionPattern = /^\d+\.\d+\.\d+$/;
const licenseFiles = new Map([
  ['typescript', ['LICENSE.txt', 'TypeScript-LICENSE.txt']],
  ['semver', ['LICENSE', 'semver-LICENSE.txt']],
  ['@jitl/quickjs-singlefile-cjs-release-sync', ['LICENSE', 'QuickJS-LICENSE.txt']],
  ['@jitl/quickjs-ffi-types', ['LICENSE', 'QuickJS-core-LICENSE.txt']],
  ['quickjs-emscripten-core', ['LICENSE', 'QuickJS-core-LICENSE.txt']],
]);
const bundles = ['dist/extension.cjs', 'dist/worker.cjs', 'dist/hook.cjs'];
const inputs = [
  ...new Set([
    'package.json',
    'CHANGELOG.md',
    'README.md',
    'media/icon.svg',
    'media/panel.js',
    'media/panel.css',
    'media/session.jsonl',
    ...bundles,
    ...Array.from(licenseFiles.values(), ([, file]) => 'dist/' + file),
    'dist/TypeScript-ThirdPartyNoticeText.txt',
  ]),
].sort();
const limit = 16 * 1024 * 1024;

async function regular(path) {
  const st = await lstat(path);
  check(st.isFile() && st.size > 0 && st.size <= limit, 'Expected bounded regular file: ' + path);
  return readFile(path);
}
async function directory(path) {
  check((await lstat(path)).isDirectory(), 'Expected local directory: ' + path);
}

export async function expectedFiles() {
  const manifest = json(await regular('package.json'));
  check(
    manifest.name === 'deepreview-ai' &&
      manifest.publisher === 'ishank2301' &&
      versionPattern.test(manifest.version),
    'Unexpected package identity',
  );
  const files = await processFiles(
    createDefaultProcessors(manifest, { dependencies: false, preRelease: true, skipLicense: true }),
    inputs.map((localPath) => ({ path: 'extension/' + localPath, localPath })),
  );
  const expected = new Map();
  for (const f of files)
    expected.set(f.path, f.contents === undefined ? await regular(f.localPath) : Buffer.from(f.contents));
  check(expected.size === inputs.length + 2, 'Unexpected packaging transforms');
  return expected;
}

export async function checkZip(bytes, expected) {
  check(bytes.length <= limit, 'Oversized VSIX');
  const zip = await yauzl.fromBufferPromise(bytes, { strictFileNames: true });
  const pending = new Map(expected);
  try {
    check(zip.entryCount === pending.size && !zip.comment, 'Unexpected VSIX entry count or comment');
    for await (const e of zip.eachEntry()) {
      const path = e.fileName,
        wanted = pending.get(path);
      check(
        wanted &&
          e.uncompressedSize === wanted.length &&
          e.externalFileAttributes >>> 28 === 8 &&
          !e.extraFields.length &&
          !e.fileComment &&
          !e.isEncrypted(),
        'Unexpected VSIX entry or size: ' + path,
      );
      const local = await zip.readLocalFileHeaderPromise(e);
      check(
        local.fileName.equals(Buffer.from(path)) &&
          !local.extraFieldLength &&
          local.generalPurposeBitFlag === e.generalPurposeBitFlag &&
          local.compressionMethod === e.compressionMethod,
        'Inconsistent ZIP headers',
      );
      const data = await buffer(await zip.openReadStreamPromise(e));
      check(crc32(data) === e.crc32 && data.equals(wanted), 'VSIX content mismatch: ' + path);
      pending.delete(path);
    }
    check(!pending.size, 'Incomplete VSIX');
  } finally {
    zip.close();
  }
}

export async function inventory(expected, bytes) {
  const pkg = json(expected.get('extension/package.json'));
  const lock = json(await regular('package-lock.json'));
  check(
    lock.version === pkg.version && lock.packages[''].version === pkg.version,
    'Lockfile version mismatch',
  );
  const { outputs } = json(await regular('dist/metafile.json'));
  const used = new Set();
  for (const out of bundles) {
    check(outputs[out]?.bytes === expected.get('extension/' + out).length, 'Stale build metadata: ' + out);
    for (const [file, details] of Object.entries(outputs[out].inputs)) {
      if (!details.bytesInOutput || !file.includes('node_modules/')) continue;
      const key = file.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1];
      check(
        licenseFiles.has(key) && file.lastIndexOf('node_modules/') === 0,
        'Unreviewed bundled dependency: ' + file,
      );
      used.add(key);
    }
  }
  check(used.size === licenseFiles.size, 'Incomplete dependency inventory');
  const components = [];
  for (const key of [...used].sort()) {
    const dir = 'node_modules/' + key;
    const record = lock.packages[dir],
      installed = json(await regular(dir + '/package.json'));
    check(
      installed.name === key &&
        installed.version === record?.version &&
        installed.license === record.license &&
        /^sha512-[A-Za-z0-9+/]{86}==$/.test(record.integrity),
      'Dependency metadata mismatch: ' + key,
    );
    const [source, target] = licenseFiles.get(key);
    check(
      (await regular(dir + '/' + source)).equals(expected.get('extension/dist/' + target)),
      'Stale notice: ' + target,
    );
    const purl = 'pkg:npm/' + key.replace('@', '%40') + '@' + installed.version;
    components.push({
      type: 'library',
      name: key,
      version: installed.version,
      purl,
      'bom-ref': purl,
      licenses: [{ license: { id: installed.license } }],
      hashes: [{ alg: 'SHA-512', content: Buffer.from(record.integrity.slice(7), 'base64').toString('hex') }],
    });
  }
  check(
    (await regular('node_modules/typescript/ThirdPartyNoticeText.txt')).equals(
      expected.get('extension/dist/TypeScript-ThirdPartyNoticeText.txt'),
    ),
    'Stale TypeScript notices',
  );
  const report = {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    version: 1,
    metadata: {
      component: {
        type: 'application',
        name: pkg.name,
        version: pkg.version,
        hashes: [{ alg: 'SHA-256', content: digest(bytes) }],
      },
    },
    components,
  };
  return Buffer.from(JSON.stringify(report, null, 2) + '\n');
}

function checksums(bytes, sbom) {
  return Buffer.from(digest(bytes) + '  ' + name + '\n' + digest(sbom) + '  ' + bom + '\n');
}

// Retained artifacts are verified without consulting the current checkout.
// A checksum is useful only when compared to an independently trusted value.
export async function retained(root, id) {
  check(/^\d+\.\d+\.\d+-[a-f0-9]{64}$/.test(id), 'Expected version-sha256');
  const folder = join(root, id);
  await directory(root);
  await directory(folder);
  const archive = await regular(join(folder, name)),
    report = await regular(join(folder, bom));
  const component = json(report).metadata.component;
  check(
    id === component.version + '-' + digest(archive) &&
      component.hashes[0].content === digest(archive) &&
      (await regular(join(folder, receipt))).equals(checksums(archive, report)),
    'Retained artifact checksum mismatch',
  );
}

export async function preserve(root, bytes, report) {
  const id = json(report).metadata.component.version + '-' + digest(bytes);
  check(versionPattern.test(json(report).metadata.component.version), 'Invalid version');
  await mkdir(root, { recursive: true });
  await directory(root);
  const temp = await mkdtemp(join(root, '.pending-'));
  try {
    for (const [path, data] of [
      [name, bytes],
      [bom, report],
      [receipt, checksums(bytes, report)],
    ]) {
      await writeFile(join(temp, path), data, { flag: 'wx', flush: true });
    }
    try {
      await rename(temp, join(root, id));
    } catch (e) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(e.code)) throw e;
    }
    await retained(root, id);
    check((await regular(join(root, id, bom))).equals(report), 'Retained SBOM differs');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  return id;
}

async function main(args) {
  const verify = args[0] === '--verify',
    root = 'dist/releases';
  check(
    args.length === 0 || (verify && args.length <= 2),
    'Usage: node scripts/artifact.mjs [--verify [version-sha256]]',
  );
  await directory('dist');
  if (args.length === 2) {
    await retained(root, args[1]);
    console.log('Retained archive checksums verified', args[1]);
    return;
  }
  const bytes = await regular('dist/' + name),
    expected = await expectedFiles();
  await checkZip(bytes, expected);
  const report = await inventory(expected, bytes);
  const id = json(report).metadata.component.version + '-' + digest(bytes);
  if (!verify) await preserve(root, bytes, report);
  else await retained(root, id);
  for (const [path, data] of [
    [bom, report],
    [receipt, checksums(bytes, report)],
  ]) {
    const target = 'dist/' + path;
    if (!verify) {
      const temp = await mkdtemp('dist/.receipt-');
      try {
        await writeFile(join(temp, path), data, { flag: 'wx', flush: true });
        await rename(join(temp, path), target);
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    }
    check((await regular(target)).equals(data), 'Artifact receipt mismatch: ' + path);
  }
  console.log('VSIX and CycloneDX inventory verified', root + '/' + id);
}
// Node 24.0 and 24.1 predate import.meta.main. Never skip a CLI check there.
if (import.meta.main ?? import.meta.filename === process.argv[1]) await main(process.argv.slice(2));
