import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { ActivityEvent, isActivityEvent, MAX_EVENTS, MAX_IMPORT_BYTES, sameActivityScope } from './events';

export type Entry = {
  id: string;
  createdAt: number;
  source: 'import' | 'observer';
  events: ActivityEvent[];
};
interface Secrets {
  get(k: string): PromiseLike<string | undefined>;
  store(k: string, v: string): PromiseLike<void>;
}

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const LIMIT = 50;
const ID = /^[0-9a-f]{32}$/;
const NAME = /^([0-9a-f]{32})\.dr$/;
// On disk: version, 96-bit random IV, 128-bit authentication tag, ciphertext.
const MAGIC = Buffer.from('DRV1');
const MAX_SIZE = MAX_IMPORT_BYTES + 1024;
const noFollow = constants.O_NOFOLLOW ?? 0;
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';
const invalid = () => new Error('Expected a bounded session of minimized activity events.');

function validateEvents(source: Entry['source'], events: readonly ActivityEvent[]): ActivityEvent[] {
  if (
    !['import', 'observer'].includes(source) ||
    !Array.isArray(events) ||
    !events.length ||
    events.length > MAX_EVENTS
  ) {
    throw invalid();
  }
  const seen = new Set<string>();
  const result: ActivityEvent[] = [];
  for (const value of events) {
    // Reconstruct plain data, dropping prototypes and non-enumerable fields before serialization.
    const e = { ...value };
    if (
      !isActivityEvent(e) ||
      seen.has(e.id) ||
      e.workspace !== events[0].workspace ||
      (source === 'observer' &&
        (e.launch !== events[0].launch || !['claude.hook', 'collector'].includes(e.source)))
    ) {
      throw invalid();
    }
    // The importer and observer generate only numbered or HMAC-based handles.
    // A syntactically uppercase prompt must not pass as a pseudonym.
    for (const handle of [e.id, e.workspace, e.session, e.launch, e.actor, e.alias, e.call]) {
      if (handle !== null && !/^(?:[A-Z]\d{1,6}|PX\d{1,5}|[A-Z][A-F0-9]{16}|LOCAL)$/.test(handle))
        throw invalid();
    }
    seen.add(e.id);
    result.push(e);
  }
  if (source === 'import' && !sameActivityScope(result)) throw invalid();
  return result;
}

async function unlinkIfPresent(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (err) {
    if (!missing(err)) throw err;
  }
}

/** Explicit saves only. SecretStorage holds the workspace key. Disk holds encrypted entries. */
export class Library {
  private readonly directory: string;
  private readonly keyName: string;
  private failed: string[] = [];
  private pending = Promise.resolve();

  constructor(
    directory: string,
    private readonly secrets: Secrets,
  ) {
    if (!isAbsolute(directory)) throw new Error('Use an absolute workspace storage path.');
    this.directory = resolve(directory);
    const scope = createHash('sha256').update(this.directory).digest('hex');
    this.keyName = 'deepreview.activity.v1.' + scope;
  }

  get unreadable(): number {
    return this.failed.length;
  }
  get unreadableIds(): readonly string[] {
    return [...this.failed];
  }

  private file(id: string): string {
    if (!ID.test(id)) throw new Error('Invalid library entry ID.');
    return join(this.directory, id + '.dr');
  }

  private async privateDirectory(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const dir = await lstat(this.directory);
    if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error('Unsafe activity storage directory.');
    // Recover from an extension-host crash during a save. Only our reserved,
    // old regular files qualify. Fresh files can belong to another window.
    for (const name of await readdir(this.directory)) {
      if (!/^(?:saving\.lock|[0-9a-f]{32}\.dr\.tmp)$/.test(name)) continue;
      const path = join(this.directory, name);
      const stat = await lstat(path).catch(() => undefined);
      if (stat?.isFile() && stat.mtimeMs < Date.now() - 60 * 60 * 1000) await unlinkIfPresent(path);
    }
  }

  // Serialize list, expiry, save and deletion in the extension host.
  private run<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.pending.then(async () => {
      await this.privateDirectory();
      return operation();
    });
    this.pending = task.then(
      () => {},
      () => {},
    );
    return task;
  }

  private async key(): Promise<Buffer | undefined> {
    const value = await this.secrets.get(this.keyName);
    if (value === undefined) return undefined;
    if (!/^[0-9a-f]{64}$/.test(value)) throw new Error('The activity key is unavailable.');
    return Buffer.from(value, 'hex');
  }

  private async read(id: string, key: Buffer): Promise<Entry> {
    const path = this.file(id);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size <= 32 || stat.size > MAX_SIZE) throw invalid();
    const handle = await open(path, constants.O_RDONLY | noFollow);
    const blob = Buffer.alloc(stat.size);
    try {
      let offset = 0;
      while (offset < blob.length) {
        const { bytesRead } = await handle.read(blob, offset, blob.length - offset, offset);
        if (!bytesRead) throw invalid();
        offset += bytesRead;
      }
    } finally {
      await handle.close();
    }
    if (!blob.subarray(0, 4).equals(MAGIC)) throw invalid();
    const cipher = createDecipheriv('aes-256-gcm', key, blob.subarray(4, 16));
    cipher.setAAD(Buffer.from(this.keyName + '/' + id));
    cipher.setAuthTag(blob.subarray(16, 32));
    const clear = Buffer.concat([cipher.update(blob.subarray(32)), cipher.final()]);
    try {
      const entry = JSON.parse(clear.toString('utf8')) as Entry;
      if (entry.id !== id || !Number.isSafeInteger(entry.createdAt) || entry.createdAt < 0) throw invalid();
      return {
        id,
        createdAt: entry.createdAt,
        source: entry.source,
        events: validateEvents(entry.source, entry.events),
      };
    } finally {
      clear.fill(0);
    }
  }

  private async scan(key: Buffer | undefined): Promise<Entry[]> {
    const result: Entry[] = [];
    this.failed = [];
    const cutoff = Date.now() - RETENTION_MS;
    const files = (await readdir(this.directory)).filter((f) => NAME.test(f));
    if (files.length > LIMIT) throw new Error('Unexpected activity file count. Inspect local storage.');
    for (const name of files) {
      const id = name.slice(0, 32);
      let entry: Entry;
      try {
        if (!key) throw invalid();
        entry = await this.read(id, key);
      } catch {
        // A bad file cannot hide the rest of the library. If its authenticated
        // timestamp is unavailable, fall back to its filesystem age for expiry.
        const stat = await lstat(this.file(id)).catch(() => undefined);
        if (stat?.isFile() && stat.mtimeMs <= cutoff) await unlinkIfPresent(this.file(id));
        else this.failed.push(id);
        continue;
      }
      if (entry.createdAt <= cutoff) await unlinkIfPresent(this.file(id));
      else result.push(entry);
    }
    return result.sort((a, b) => b.createdAt - a.createdAt);
  }

  list(): Promise<Entry[]> {
    return this.run(async () => {
      const key = await this.key();
      try {
        return await this.scan(key);
      } finally {
        key?.fill(0);
      }
    });
  }

  async save(source: Entry['source'], events: readonly ActivityEvent[]): Promise<Entry> {
    const snapshot = validateEvents(source, events);
    return this.run(async () => {
      // A second VS Code window must not race the first workspace key creation.
      const lockPath = join(this.directory, 'saving.lock');
      let lock;
      try {
        lock = await open(lockPath, 'wx', 0o600);
      } catch {
        throw new Error('Activity library is busy or unavailable. Retry after other saves finish.');
      }
      let key: Buffer | undefined;
      try {
        key = await this.key();
        const entries = await this.scan(key);
        if (entries.length + this.unreadable >= LIMIT)
          throw new Error('Library full. Remove an entry before saving.');
        if (!key) {
          if (this.unreadable) throw new Error('Missing activity key. Restore access before saving.');
          key = randomBytes(32);
          await this.secrets.store(this.keyName, key.toString('hex'));
        }
        const id = randomBytes(16).toString('hex');
        const entry: Entry = { id, createdAt: Date.now(), source, events: snapshot };
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, iv);
        cipher.setAAD(Buffer.from(this.keyName + '/' + id));
        const body = Buffer.concat([cipher.update(JSON.stringify(entry), 'utf8'), cipher.final()]);
        const blob = Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
        if (blob.length > MAX_SIZE) throw invalid();
        const file = this.file(id);
        const temp = file + '.tmp';
        const out = await open(temp, 'wx', 0o600);
        try {
          try {
            await out.writeFile(blob);
            await out.sync();
          } finally {
            await out.close();
          }
          await rename(temp, file);
        } finally {
          await unlinkIfPresent(temp);
        }
        return entry;
      } finally {
        key?.fill(0);
        await lock.close();
        await unlinkIfPresent(lockPath);
      }
    });
  }

  remove(id: string): Promise<void> {
    return this.run(async () => {
      await unlinkIfPresent(this.file(id));
      this.failed = this.failed.filter((x) => x !== id);
    });
  }
}
