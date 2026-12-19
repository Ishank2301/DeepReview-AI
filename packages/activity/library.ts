import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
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
// DRB1 | u8 count | repeated [16-byte ID, u32be size, sealed DRV1 record] | HMAC-SHA256.
// Authenticate the collection as a whole, including order, to detect dropped entries.
const BACKUP = Buffer.from('DRB1');
const TAG_SIZE = 32;
export const MAX_BACKUP_BYTES = 5 + LIMIT * (20 + MAX_SIZE) + TAG_SIZE;
const badBackup = () => new Error('Invalid activity backup or wrong workspace key.');
const missingKey = () => new Error('The original activity key is required for this workspace.');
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

  // Even list can expire files. Serialize every operation across windows so a
  // backup cannot race a deletion, key creation or a partially completed import.
  private run<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.pending.then(async () => {
      await this.privateDirectory();
      const lockPath = join(this.directory, 'saving.lock');
      let lock;
      try {
        lock = await open(lockPath, 'wx', 0o600);
      } catch {
        throw new Error('Activity library is busy or unavailable. Retry after other operations finish.');
      }
      try {
        return await operation();
      } finally {
        await lock.close();
        await unlinkIfPresent(lockPath);
      }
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

  private async read(id: string): Promise<Buffer> {
    const path = this.file(id);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size <= 32 || stat.size > MAX_SIZE) throw invalid();
    const handle = await open(path, constants.O_RDONLY | noFollow);
    const blob = Buffer.alloc(stat.size);
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || stat.dev !== opened.dev || stat.ino !== opened.ino || stat.size !== opened.size)
        throw invalid();
      let offset = 0;
      while (offset < blob.length) {
        const { bytesRead } = await handle.read(blob, offset, blob.length - offset, offset);
        if (!bytesRead) throw invalid();
        offset += bytesRead;
      }
    } finally {
      await handle.close();
    }
    return blob;
  }

  private decode(id: string, key: Buffer, blob: Buffer): Entry {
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

  private async scan(key: Buffer | undefined, capture?: Map<string, Buffer>): Promise<Entry[]> {
    const result: Entry[] = [];
    this.failed = [];
    const cutoff = Date.now() - RETENTION_MS;
    const files = (await readdir(this.directory)).filter((f) => NAME.test(f));
    if (files.length > LIMIT) throw new Error('Unexpected activity file count. Inspect local storage.');
    for (const name of files) {
      const id = name.slice(0, 32);
      let entry: Entry;
      let blob: Buffer;
      try {
        if (!key) throw invalid();
        blob = await this.read(id);
        entry = this.decode(id, key, blob);
      } catch {
        // A bad file cannot hide the rest of the library. If its authenticated
        // timestamp is unavailable, fall back to its filesystem age for expiry.
        const stat = await lstat(this.file(id)).catch(() => undefined);
        if (stat?.isFile() && stat.mtimeMs <= cutoff) await unlinkIfPresent(this.file(id));
        else this.failed.push(id);
        continue;
      }
      if (entry.createdAt <= cutoff) await unlinkIfPresent(this.file(id));
      else {
        result.push(entry);
        capture?.set(id, blob);
      }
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
        await this.publish(id, blob, false);
        return entry;
      } finally {
        key?.fill(0);
      }
    });
  }

  private async publish(id: string, blob: Buffer, restoring: boolean): Promise<void> {
    const file = this.file(id);
    const temp = (restoring ? this.file(randomBytes(16).toString('hex')) : file) + '.tmp';
    const out = await open(temp, 'wx', 0o600);
    try {
      try {
        await out.writeFile(blob);
        await out.sync();
      } finally {
        await out.close();
      }
      // A restore uses an archive-supplied ID. Atomically publish only if absent.
      if (restoring) await link(temp, file);
      else await rename(temp, file);
    } finally {
      await unlinkIfPresent(temp);
    }
  }

  private tag(key: Buffer, payload: Buffer): Buffer {
    const auth = Buffer.from(hkdfSync('sha256', key, '', this.keyName + '/backup/v1', 32));
    try {
      return createHmac('sha256', auth).update(payload).digest();
    } finally {
      auth.fill(0);
    }
  }

  backup(): Promise<Buffer> {
    return this.run(async () => {
      const key = await this.key();
      if (!key) throw missingKey();
      try {
        const records = new Map<string, Buffer>();
        await this.scan(key, records);
        if (this.unreadable) throw new Error('Resolve unreadable entries before backing up the library.');
        if (!records.size) throw new Error('No saved activity to back up.');
        const parts: Buffer[] = [BACKUP, Buffer.from([records.size])];
        for (const [id, blob] of records) {
          const size = Buffer.alloc(4);
          size.writeUInt32BE(blob.length);
          parts.push(Buffer.from(id, 'hex'), size, blob);
        }
        const archive = Buffer.concat([...parts, Buffer.alloc(TAG_SIZE)]);
        const payload = archive.subarray(0, -TAG_SIZE);
        this.tag(key, payload).copy(archive, payload.length);
        return archive;
      } finally {
        key.fill(0);
      }
    });
  }

  private unpack(key: Buffer, archive: Buffer) {
    const payload = archive.subarray(0, -TAG_SIZE);
    if (!timingSafeEqual(this.tag(key, payload), archive.subarray(-TAG_SIZE))) throw badBackup();
    const count = payload[4];
    if (!payload.subarray(0, 4).equals(BACKUP) || !count || count > LIMIT) throw badBackup();
    const records = new Map<string, { blob: Buffer; createdAt: number }>();
    let offset = 5;
    for (let i = 0; i < count; i++) {
      if (offset + 20 > payload.length) throw badBackup();
      const id = payload.toString('hex', offset, offset + 16);
      const size = payload.readUInt32BE(offset + 16);
      offset += 20;
      if (records.has(id) || size <= 32 || size > MAX_SIZE || offset + size > payload.length)
        throw badBackup();
      const blob = payload.subarray(offset, offset + size);
      const { createdAt } = this.decode(id, key, blob);
      if (createdAt > Date.now()) throw badBackup();
      records.set(id, { blob, createdAt });
      offset += size;
    }
    if (offset !== payload.length) throw badBackup();
    return records;
  }

  async restore(data: Buffer): Promise<{ restored: number; skipped: number }> {
    if (!Buffer.isBuffer(data) || data.length < 5 + TAG_SIZE || data.length > MAX_BACKUP_BYTES)
      throw badBackup();
    // Take ownership before queueing so the caller cannot change authenticated bytes.
    const archive = Buffer.from(data);
    return this.run(async () => {
      const key = await this.key();
      if (!key) throw missingKey();
      let records;
      try {
        records = this.unpack(key, archive);
      } catch {
        throw badBackup();
      } finally {
        key.fill(0);
      }
      const existing = new Set((await readdir(this.directory)).filter((f) => NAME.test(f)));
      const pending = new Map<string, { blob: Buffer; createdAt: number }>();
      for (const [id, record] of records) {
        if (record.createdAt <= Date.now() - RETENTION_MS) continue;
        if (!existing.has(id + '.dr')) pending.set(id, record);
        else if (!(await this.read(id)).equals(record.blob))
          throw new Error('An existing activity entry conflicts with the backup. Nothing restored.');
      }
      if (existing.size + pending.size > LIMIT)
        throw new Error('Insufficient library space. Open the library and free space before restoring.');
      // Each published entry is complete. A retry skips already published IDs.
      let restored = 0;
      for (const [id, { blob, createdAt }] of pending) {
        if (createdAt <= Date.now() - RETENTION_MS) continue;
        try {
          await this.publish(id, blob, true);
        } catch {
          throw new Error('Restore interrupted. Check disk space and hard link support, then retry.');
        }
        restored++;
      }
      return { restored, skipped: records.size - restored };
    });
  }

  remove(id: string): Promise<void> {
    return this.run(async () => {
      await unlinkIfPresent(this.file(id));
      this.failed = this.failed.filter((x) => x !== id);
    });
  }
}
