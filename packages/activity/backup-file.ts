import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { MAX_BACKUP_BYTES } from './library';

function checkPath(path: string) {
  if (
    !isAbsolute(path) ||
    !/\.drb$/i.test(path) ||
    /^[\\/]{2}/.test(path) ||
    (process.platform === 'win32' && path.slice(2).includes(':'))
  )
    throw new Error('Choose a local encrypted backup file ending in .drb.');
}

export async function writeBackup(path: string, data: Buffer) {
  checkPath(path);
  if (!data.length || data.length > MAX_BACKUP_BYTES) throw new Error('Invalid backup size.');
  const file = await open(path, 'wx', 0o600).catch(() => {
    throw new Error('Choose a new backup file in a writable folder. Existing files are never replaced.');
  });
  try {
    await file.writeFile(data);
    await file.sync();
  } catch {
    throw new Error('Backup incomplete. Discard the partial file and retry with a new name.');
  } finally {
    await file.close();
  }
}

export async function readBackup(path: string) {
  checkPath(path);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > MAX_BACKUP_BYTES)
    throw new Error('Choose a regular encrypted backup file within the library size limit.');
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const verify = async () => {
      const current = await file.stat();
      if (
        !current.isFile() ||
        current.nlink !== 1 ||
        current.dev !== stat.dev ||
        current.ino !== stat.ino ||
        current.size !== stat.size ||
        current.mtimeMs !== stat.mtimeMs
      )
        throw new Error('The backup file changed. Select it again.');
    };
    await verify();
    const bytes = Buffer.alloc(stat.size);
    for (let pos = 0; pos < stat.size; ) {
      const { bytesRead } = await file.read(bytes, pos, stat.size - pos, pos);
      if (!bytesRead) throw new Error('Unable to read the complete backup.');
      pos += bytesRead;
    }
    await verify();
    return bytes;
  } finally {
    await file.close();
  }
}
