import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { CaptureOptions, Exclusion, Snapshot, Source } from '../contracts';
import { Git, type Entry } from './git';

const FILE_BYTES = 256 * 1024;
const TOTAL_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 100;
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const IGNORED = /^(?:\.git|\.hg|\.svn|node_modules|dist|build|vendor|coverage|\.next|\.yarn|\.nuxt|out)$/i;
const UNSAFE = /[<>:"\\|?*\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const regular = (e: Entry) => e.mode === '100644' || e.mode === '100755';

function rejectPath(path: string): string | undefined {
  const parts = path.split('/');
  if (
    path.length > 1024 ||
    parts.length > 64 ||
    UNSAFE.test(path) ||
    parts.some((p) => !p || /[. ]$/.test(p) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p))
  ) {
    return 'Unsafe workspace path';
  }
  if (parts.some((p) => IGNORED.test(p)) || /\.min\.[cm]?js$/i.test(path))
    return 'Excluded directory or generated file';
  if (!SOURCE.test(path)) return 'Only JavaScript and TypeScript source files are supported';
  return undefined;
}

class Skip extends Error {}

function text(bytes: Buffer): string {
  if (bytes.includes(0) || !isUtf8(bytes)) throw new Skip('Binary or non-UTF-8 source');
  return bytes.toString('utf8');
}

/** Bound actual reads, including files growing between stat and read. Verify the
 * file identity before reading. Never follow an existing symlink or junction. */
async function readSource(root: string, path: string, overlay?: string, limit = FILE_BYTES): Promise<string> {
  let leaf = root;
  const parts = path.split('/');
  for (const component of parts.slice(0, -1)) {
    leaf = join(leaf, component);
    const dir = await lstat(leaf);
    if (dir.isSymbolicLink() || !dir.isDirectory()) throw new Skip('Linked or invalid parent directory');
  }
  leaf = join(root, path);
  const stat = await lstat(leaf, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1n || relative(leaf, await realpath(leaf))) {
    throw new Skip('Linked or non-regular file');
  }
  if (overlay !== undefined) {
    if (Buffer.byteLength(overlay) > limit) throw new Skip('Editor buffer exceeds the file budget');
    if (overlay.includes('\0') || Buffer.from(overlay).toString() !== overlay)
      throw new Skip('Invalid editor text');
    return overlay;
  }
  if (stat.size > limit) throw new Skip('File exceeds ' + limit / 1024 + ' KiB');
  const handle = await open(
    leaf,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const current = await handle.stat({ bigint: true });
    if (
      current.dev !== stat.dev ||
      current.ino !== stat.ino ||
      current.ctimeNs !== stat.ctimeNs ||
      current.size !== stat.size ||
      relative(leaf, await realpath(leaf))
    ) {
      throw new Skip('File changed during capture');
    }
    const data = Buffer.alloc(Number(stat.size) + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (BigInt(offset) !== stat.size || (await handle.stat({ bigint: true })).ctimeNs !== stat.ctimeNs) {
      throw new Skip('File changed during capture');
    }
    return text(data.subarray(0, offset));
  } finally {
    await handle.close();
  }
}

export async function readTrackedImport(root: string, path: string, staged?: { bytes?: Buffer }) {
  if (rejectPath(path) || path.split('/').some((part) => part.startsWith('.')))
    throw new Skip('Invalid import path');
  if (!staged) return readSource(root, path);
  if (!staged.bytes || staged.bytes.length > FILE_BYTES) throw new Skip('Staged import unavailable');
  return text(staged.bytes);
}

function matchesBlob(after: string, id: string): boolean {
  const hash = (s: string) =>
    createHash(id.length === 40 ? 'sha1' : 'sha256')
      .update('blob ' + Buffer.byteLength(s) + '\0')
      .update(s)
      .digest('hex');
  return hash(after) === id || (after.includes('\r\n') && hash(after.replace(/\r\n/g, '\n')) === id);
}

// The catalog must be explicitly selected by the user. Never take a file
// path from a manifest, repository configuration, model, or webview message.
export async function readAdvisories(filename: string): Promise<string> {
  try {
    const path = resolve(filename);
    if (
      !/\.json$/i.test(path) ||
      /^(?:\\\\|\/\/)/.test(filename) ||
      /[<>:"|?*\x00-\x1f]/.test(basename(path)) ||
      relative(path, await realpath(path))
    )
      throw new Error();
    return await readSource(dirname(path), basename(path), undefined, 16 * 1024 * 1024);
  } catch {
    throw new Error('Select a readable local OSV JSON file up to 16 MiB without links.');
  }
}

export const npmInputs = ['package.json', 'package-lock.json'] as const;
async function manifests(root: string, options: CaptureOptions, files: Source[], excluded: Exclusion[]) {
  const signal = options.signal;
  let head: Map<string, Entry> | undefined;
  let blobs = new Map<string, Buffer>();
  try {
    const git = await Git.open(root, options);
    const tree = await git.head();
    const ids = npmInputs.flatMap((path) => {
      const e = tree.get(path);
      return e && regular(e) ? [e.id] : [];
    });
    blobs = await git.blobs(ids, TOTAL_BYTES, TOTAL_BYTES + FILE_BYTES);
    head = tree;
  } catch {
    signal?.throwIfAborted();
  }
  const shrinkwrap = 'npm-shrinkwrap.json';
  try {
    await lstat(join(root, shrinkwrap));
    excluded.push({
      path: shrinkwrap,
      reason: 'Shrinkwrap takes precedence. Only package-lock.json is analyzed.',
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      excluded.push({ path: shrinkwrap, reason: 'Cannot verify shrinkwrap status' });
  }
  for (const path of npmInputs) {
    signal?.throwIfAborted();
    const limit = path === 'package.json' ? FILE_BYTES : TOTAL_BYTES;
    let after: string;
    try {
      after = await readSource(root, path, options.overlays?.get(path), limit);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        excluded.push({
          path,
          reason: error instanceof Skip ? error.message : 'Cannot read dependency file safely',
        });
      continue;
    }
    const entry = head?.get(path);
    const prior = entry && regular(entry) ? blobs.get(entry.id) : undefined;
    let before: string | null = null;
    try {
      if (prior && prior.length <= limit) before = text(prior);
    } catch {
      /* Unavailable baseline */
    }
    const baseline = before !== null ? 'known' : head && !entry ? 'new' : 'unknown';
    files.push({ path, before, after, baseline });
  }
  signal?.throwIfAborted();
}

interface Candidate {
  path: string;
  head?: Entry;
  staged?: Entry;
  after?: string;
}

/** Snapshot contents stay in memory. Source order, exclusion order, and digest
 * do not depend on absolute workspace paths, timestamps or editor map order. */
export async function capture(root: string, options: CaptureOptions): Promise<Snapshot> {
  const { mode, signal } = options;
  signal?.throwIfAborted();
  if (mode !== 'file' && mode !== 'changes' && mode !== 'staged' && mode !== 'dependencies')
    throw new Error('Invalid review mode.');
  if (mode === 'file' && !options.file) throw new Error('Choose a workspace file to review.');
  const files: Source[] = [];
  const excluded: Exclusion[] = [];
  let omitted = 0;
  function exclude(path: string, reason: string) {
    if (excluded.length >= 200) {
      omitted++;
      return;
    }
    excluded.push({ path: UNSAFE.test(path) || path.length > 1024 ? '[invalid path]' : path, reason });
  }
  function finish(): Snapshot {
    signal?.throwIfAborted();
    if (omitted) excluded.push({ path: '*', reason: omitted + ' additional exclusions' });
    const digest = createHash('sha256')
      .update(JSON.stringify([mode, files, excluded]))
      .digest('hex');
    return { mode, digest, files, excluded };
  }

  const selected = mode === 'file' ? options.file! : undefined;
  if (selected) {
    const reason = rejectPath(selected);
    if (reason) {
      exclude(selected, reason);
      return finish();
    }
  }
  root = resolve(root);
  if (!(await lstat(root)).isDirectory()) throw new Error('Choose a real workspace directory.');
  root = await realpath(root);
  if (mode === 'dependencies') {
    await manifests(root, options, files, excluded);
    return finish();
  }
  let git: Git | undefined;
  let head = new Map<string, Entry>();
  try {
    git = await Git.open(root, options);
    head = await git.head(selected);
  } catch (error) {
    signal?.throwIfAborted();
    if (!selected) throw error;
    git = undefined; // Explicit file review still works without a Git baseline.
  }
  const index = selected ? new Map<string, Entry>() : await git!.index();
  const paths = selected ? [selected] : [...new Set([...head.keys(), ...index.keys()])].sort();
  const candidates: Candidate[] = [];
  let inspected = 0;
  let remaining = TOTAL_BYTES;
  let discovery = 64 * 1024 * 1024;
  for (const path of paths) {
    signal?.throwIfAborted();
    const prior = head.get(path);
    const entry = index.get(path);
    const sameIndex = prior && entry && !entry.conflict && entry.id === prior.id && entry.mode === prior.mode;
    if (mode === 'staged' && sameIndex) continue;
    // Never read unrelated types or dependencies just to discover their dirty status.
    const reason = rejectPath(path);
    if (reason) {
      if (!sameIndex) exclude(path, reason);
      continue;
    }
    if (!selected && !entry) {
      exclude(path, 'Deleted or removed from index');
      continue;
    }
    if (entry?.conflict) {
      exclude(path, 'Unresolved Git conflict');
      continue;
    }
    if (entry && !regular(entry)) {
      exclude(path, 'Git link or non-regular file');
      continue;
    }
    if (mode === 'staged') {
      if (candidates.length >= MAX_FILES) {
        exclude(path, '100-file review limit');
        continue;
      }
      candidates.push({ path, head: prior, staged: entry });
      continue;
    }
    if (++inspected > 2000 || discovery < FILE_BYTES) {
      exclude('*', 'Workspace discovery limit reached. Use staged or single-file review.');
      break;
    }
    try {
      const after = await readSource(root, path, options.overlays?.get(path));
      const bytes = Buffer.byteLength(after);
      discovery -= bytes;
      if (!selected && prior && regular(prior) && matchesBlob(after, prior.id)) continue;
      if (candidates.length >= MAX_FILES) throw new Skip('100-file review limit');
      if (bytes > remaining) throw new Skip('4 MiB review limit');
      remaining -= bytes;
      candidates.push({ path, head: prior, after });
    } catch (error) {
      // The amount read before a failed decode or a concurrent edit is unknown.
      discovery -= FILE_BYTES;
      exclude(
        path,
        error instanceof Skip
          ? error.message
          : (error as NodeJS.ErrnoException).code === 'ENOENT'
            ? 'Deleted or missing file'
            : 'Unable to read file safely',
      );
    }
  }

  let blobs = new Map<string, Buffer>();
  if (git) {
    const ids = candidates.flatMap((c) =>
      [c.staged, c.head].filter((e): e is Entry => !!e && regular(e)).map((e) => e.id),
    );
    try {
      blobs = await git.blobs(ids, FILE_BYTES, 2 * TOTAL_BYTES);
    } catch (error) {
      signal?.throwIfAborted();
      if (!selected) throw error;
    }
  }
  let baselineBudget = TOTAL_BYTES;
  for (const c of candidates) {
    signal?.throwIfAborted();
    let after = c.after;
    if (c.staged) {
      const data = blobs.get(c.staged.id);
      if (!data || data.length > remaining) {
        exclude(c.path, 'Staged blob unavailable or over size limit');
        continue;
      }
      try {
        after = text(data);
      } catch {
        exclude(c.path, 'Binary or non-UTF-8 source');
        continue;
      }
      remaining -= data.length;
    }
    if (after === undefined) throw new Error('Incomplete review snapshot.');
    let before: string | null = null;
    if (c.head && regular(c.head)) {
      const data = blobs.get(c.head.id);
      if (data && data.length <= baselineBudget) {
        baselineBudget -= data.length;
        try {
          before = text(data);
        } catch {
          /* Preserve the new file with unknown baseline. */
        }
      }
    }
    const baseline = before !== null ? 'known' : git && !c.head ? 'new' : 'unknown';
    if (c.head && baseline === 'unknown') exclude(c.path, 'HEAD baseline unavailable or unsupported');
    files.push({ path: c.path, before, after, baseline });
  }
  return finish();
}
