import { createHash } from 'node:crypto';
import { realpath, lstat } from 'node:fs/promises';
import type { Snapshot } from '../contracts';
import { Git } from './git';
import { readTrackedImport } from './index';

// Only the parser's direct candidates are considered. Git's index is the
// allowlist, including for file reviews. Never traverse untracked directories.
export async function extendImports(
  root: string,
  base: Snapshot,
  candidates: string[],
  dirty: Set<string>,
  signal: AbortSignal,
): Promise<Snapshot> {
  signal.throwIfAborted();
  if (!candidates.length || base.mode === 'dependencies' || candidates.length > 64) return base;
  const wanted = new Set(candidates.map((s) => s.toLowerCase()));
  if (!(await lstat(root)).isDirectory()) throw new Error('Open a local workspace folder.');
  root = await realpath(root);
  const git = await Git.open(root, { mode: base.mode, signal });
  const index = await git.index();
  const selected = [...index].filter(
    ([path]) =>
      wanted.has(path.toLowerCase()) &&
      !base.files.some((f) => f.path === path) &&
      !base.excluded.some((e) => e.path === path),
  );
  if (selected.length > 8) throw new Error('Too many possible imports. Use a single file request.');
  const staged = base.mode === 'staged';
  const blobs = staged
    ? await git.blobs(
        selected.map(([, e]) => e.id),
        256 * 1024,
        2 * 1024 * 1024,
      )
    : undefined;
  const files = base.files.slice(),
    excluded = base.excluded.slice();
  for (const [path, entry] of selected) {
    signal.throwIfAborted();
    try {
      if (
        entry.conflict ||
        !['100644', '100755'].includes(entry.mode) ||
        !candidates.includes(path) ||
        (!staged && dirty.has(path.toLowerCase()))
      )
        throw new Error();
      const after = await readTrackedImport(root, path, staged ? { bytes: blobs?.get(entry.id) } : undefined);
      files.push({ path, before: null, after, baseline: 'unknown' });
    } catch {
      // Keep the path only in memory so ambiguous resolutions stay ambiguous.
      excluded.push({ path, reason: 'Import unavailable for this review' });
    }
  }
  signal.throwIfAborted();
  const digest = createHash('sha256')
    .update(JSON.stringify([base.mode, files, excluded]))
    .digest('hex');
  return { mode: base.mode, files, excluded, digest };
}
