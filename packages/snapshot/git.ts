import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, realpath } from 'node:fs/promises';
import { delimiter, isAbsolute, join, relative, sep } from 'node:path';
import { isUtf8 } from 'node:buffer';
import type { CaptureOptions } from '../contracts';

export interface Entry {
  mode: string;
  id: string;
  conflict: boolean;
}

// Never ask Windows to search the checkout for git.exe or trust a relative PATH entry.
async function executable(root: string, configured?: string): Promise<string> {
  const candidates = configured
    ? [configured]
    : (process.env.PATH ?? '')
        .split(delimiter)
        .filter(isAbsolute)
        .map((dir) => join(dir, process.platform === 'win32' ? 'git.exe' : 'git'));
  for (const candidate of candidates) {
    if (!isAbsolute(candidate)) continue;
    const resolved = await realpath(candidate).catch(() => null);
    if (!resolved) continue;
    const rel = relative(root, resolved);
    if (!isAbsolute(rel) && !rel.startsWith('..' + sep)) continue;
    if (process.platform === 'win32' && !resolved.toLowerCase().endsWith('.exe')) continue;
    if (
      await access(resolved, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return resolved;
  }
  throw new Error('A trusted Git executable outside the workspace is required.');
}

/** Read only tree/index metadata and raw blobs. Even a normal Git diff of a worktree
 * can run a repository-configured clean filter, so worktree comparisons happen in JS. */
export class Git {
  private constructor(
    private root: string,
    private binary: string,
    private signal?: AbortSignal,
  ) {}

  static async open(root: string, opts: CaptureOptions): Promise<Git> {
    const meta = await lstat(join(root, '.git')).catch(() => null);
    if (!meta?.isDirectory() || meta.isSymbolicLink()) {
      throw new Error('Open a repository root with a local .git directory or review a single file.');
    }
    return new Git(root, await executable(root, opts.git), opts.signal);
  }

  private run(args: string[], input = '', allowMissing = false): Promise<Buffer> {
    this.signal?.throwIfAborted();
    // Do not inherit GIT_DIR, GIT_CONFIG_*, alternate object stores, helpers or credentials.
    const env: NodeJS.ProcessEnv = {
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_ATTR_NOSYSTEM: '1',
      GIT_NO_LAZY_FETCH: '1',
      GIT_ALLOW_PROTOCOL: '',
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_OPTIONAL_LOCKS: '0',
      LC_ALL: 'C',
    };
    if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot;
    return new Promise((resolve, reject) => {
      const child = execFile(
        this.binary,
        [
          '--no-pager',
          '--literal-pathspecs',
          '--git-dir=' + join(this.root, '.git'),
          '--work-tree=' + this.root,
          '-c',
          'core.fsmonitor=false',
          '-c',
          'core.untrackedCache=false',
          ...args,
        ],
        {
          cwd: this.root,
          windowsHide: true,
          shell: false,
          env,
          encoding: 'buffer',
          timeout: 10000,
          signal: this.signal,
          maxBuffer: 10 * 1024 * 1024,
        },
        (error, output) => {
          if (this.signal?.aborted) return reject(this.signal.reason);
          if (allowMissing && error?.code === 1) return resolve(Buffer.alloc(0));
          if (error)
            return reject(new Error('Cannot read Git metadata within safety limits. Try a single file.'));
          resolve(output);
        },
      );
      // A Git failure can close stdin before a batch request finishes writing.
      child.stdin?.on('error', () => child.kill());
      child.stdin?.end(input);
    });
  }

  async head(file?: string): Promise<Map<string, Entry>> {
    const revision = await this.run(['rev-parse', '--verify', '--quiet', 'HEAD^{tree}'], '', true);
    if (!revision.length) {
      // A new repository has a symbolic HEAD pointing to a ref that does not yet exist.
      const ref = (await this.run(['symbolic-ref', '--quiet', 'HEAD'])).toString().trim();
      if (
        !ref.startsWith('refs/heads/') ||
        (await this.run(['rev-parse', '--verify', '--quiet', 'HEAD'], '', true)).length
      ) {
        throw new Error('Cannot resolve HEAD. Check the repository or review a single file.');
      }
      return new Map();
    }
    const tree = revision.toString().trim();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree)) throw new Error('Invalid Git tree.');
    return entries(await this.run(['ls-tree', '-z', '-r', tree, '--', ...(file ? [file] : [])]));
  }

  async index(): Promise<Map<string, Entry>> {
    return entries(await this.run(['ls-files', '-z', '--stage', '--']));
  }

  /** Inspect sizes before materializing blobs. Only object IDs enter this protocol. */
  async blobs(ids: string[], maxSize: number, maxTotal: number): Promise<Map<string, Buffer>> {
    const result = new Map<string, Buffer>();
    const requested = [...new Set(ids)];
    if (!requested.length) return result;
    const sizes = (await this.run(['cat-file', '--batch-check'], requested.join('\n') + '\n'))
      .toString()
      .trimEnd()
      .split('\n');
    const accepted: string[] = [];
    for (const [i, id] of requested.entries()) {
      const [oid, type, raw] = (sizes[i] ?? '').split(' ');
      const size = Number(raw);
      if (oid !== id || type !== 'blob' || !Number.isSafeInteger(size) || size < 0) continue;
      if (size > maxSize || size > maxTotal) continue;
      maxTotal -= size;
      accepted.push(id);
    }
    if (!accepted.length) return result;
    const bytes = await this.run(['cat-file', '--batch'], accepted.join('\n') + '\n');
    let offset = 0;
    for (const id of accepted) {
      const end = bytes.indexOf(10, offset);
      const [oid, type, raw] = bytes.toString('ascii', offset, end).split(' ');
      const size = Number(raw);
      if (
        end < 0 ||
        oid !== id ||
        type !== 'blob' ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        size > maxSize ||
        bytes[end + 1 + size] !== 10
      ) {
        throw new Error('Cannot read Git blobs safely. Refresh the review.');
      }
      result.set(id, bytes.subarray(end + 1, end + 1 + size));
      offset = end + size + 2;
    }
    return result;
  }
}

function entries(raw: Buffer): Map<string, Entry> {
  const out = new Map<string, Entry>();
  if (!isUtf8(raw)) throw new Error('Non-UTF-8 Git path. Review a single file instead.');
  for (const row of raw.toString().split('\0')) {
    if (!row) continue;
    const m = /^(\d{6}) (?:(?:blob|commit) )?([a-f0-9]{40}|[a-f0-9]{64})(?: ([0-3]))?\t(.+)$/s.exec(row);
    if (!m) throw new Error('Unexpected Git metadata.');
    out.set(m[4], { mode: m[1], id: m[2], conflict: Boolean(m[3] && m[3] !== '0') });
    if (out.size > 25000) throw new Error('Repository exceeds 25,000 paths. Review a single file.');
  }
  return out;
}
