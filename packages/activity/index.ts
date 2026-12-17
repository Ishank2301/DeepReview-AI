import { randomBytes, timingSafeEqual } from 'node:crypto';
import { access, mkdtemp, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { createServer, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { ActivityEvent, isActivityEvent, MAX_EVENTS } from './events';
import { endpoint, gap, HOOK_NAMES, mac, opaque } from './normalize';
export * from './events';
export { Library, type Entry } from './library';

export interface Observer {
  settingsPath: string;
  launch: string;
  dispose(): Promise<void>;
}
interface Options {
  root: string;
  nodePath: string;
  hookPath: string;
  onEvent: (event: ActivityEvent) => void;
}

// Only the temporary settings file is supplied to the CLI. No token in arguments or
// environment and no HTTP listener, shell interpolation, workspace files or global config.
export async function startObserver(options: Options): Promise<Observer> {
  const { root, nodePath, hookPath, onEvent } = options;
  if (![root, nodePath, hookPath].every(isAbsolute)) throw new Error('Absolute observer paths required.');
  await Promise.all([access(nodePath), access(hookPath)]);
  const temp = await realpath(tmpdir());
  const rel = relative(await realpath(root), temp);
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) {
    throw new Error('Cannot put the observer in the workspace.');
  }
  const key = randomBytes(32);
  const launch = opaque(key, 'L');
  const directory = await mkdtemp(join(temp, 'dr-'));
  const keyPath = join(directory, 'key');
  const settingsPath = join(directory, 'settings.json');
  const socketPath = endpoint(key, keyPath);
  const clients = new Set<Socket>();
  const seen = new Set<string>();
  let cancelled = false;
  let full = false;

  function accept(input: Buffer): void {
    if (cancelled || full || input.length < 66 || input[64] !== 10) return;
    const body = input.subarray(65).toString('utf8');
    if (!timingSafeEqual(input.subarray(0, 64), Buffer.from(mac(key, body)))) return;
    let e: unknown;
    try {
      e = JSON.parse(body);
    } catch {
      return;
    }
    if (
      !isActivityEvent(e) ||
      e.launch !== launch ||
      e.workspace !== opaque(key, 'W') ||
      !(e.source === 'claude.hook' || e.source === 'collector') ||
      seen.has(e.id)
    )
      return;
    seen.add(e.id);
    full = seen.size >= MAX_EVENTS;
    // Reserve the last event for a gap marker instead of silently truncating a session.
    const event = full ? { ...gap(key), session: e.session } : e;
    try {
      void Promise.resolve(onEvent(event)).catch(() => {});
    } catch {
      /* passive consumer */
    }
  }

  const server = createServer((socket) => {
    clients.add(socket);
    socket.setTimeout(1200, () => socket.destroy());
    const chunks: Buffer[] = [];
    let size = 0;
    socket.on('data', (part: Buffer) => {
      size += part.length;
      if (size > 2048) socket.destroy();
      else chunks.push(part);
    });
    socket.once('end', () => {
      if (size <= 2048) accept(Buffer.concat(chunks));
    });
    socket.on('error', () => socket.destroy());
    socket.once('close', () => clients.delete(socket));
  });
  server.maxConnections = 24;

  async function dispose(): Promise<void> {
    if (cancelled) return;
    cancelled = true;
    for (const socket of clients) socket.destroy();
    if (server.listening) await new Promise<void>((done) => server.close(() => done()));
    key.fill(0);
    for (const path of [keyPath, settingsPath]) {
      await unlink(path).catch((err) => {
        if (err.code !== 'ENOENT') throw err;
      });
    }
    await rmdir(directory);
  }

  try {
    if (process.platform !== 'win32' && Buffer.byteLength(socketPath) >= 104) {
      throw new Error('Temporary path too long for private observer socket.');
    }
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => {
        server.removeListener('error', reject);
        server.on('error', () => {
          void dispose().catch(() => {});
        });
        resolve();
      });
    });
    const handler = { type: 'command', command: nodePath, args: [hookPath, keyPath], timeout: 2 };
    const hooks = Object.fromEntries(HOOK_NAMES.map((name) => [name, [{ hooks: [handler] }]]));
    await writeFile(keyPath, key, { mode: 0o600, flag: 'wx' });
    await writeFile(settingsPath, JSON.stringify({ hooks }), { mode: 0o600, flag: 'wx' });
    return { settingsPath, launch, dispose };
  } catch {
    await dispose().catch(() => {});
    throw new Error('Could not start the private activity observer.');
  }
}
