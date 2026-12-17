// Standalone Node entry point. No decisions, terminal reads, stdout, stderr or raw logs.
import { open } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { HOOK_LIMIT, endpoint, mac, normalizeHook } from './normalize';

async function receiveInput(): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size <= HOOK_LIMIT) chunks.push(chunk);
  }
  if (!size || size > HOOK_LIMIT) return null;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

async function observe(): Promise<void> {
  const keyPath = process.argv[2];
  const keyFile = await open(keyPath, 'r');
  const key = Buffer.alloc(32);
  try {
    const stat = await keyFile.stat();
    if (!stat.isFile() || stat.size !== key.length || (await keyFile.read(key)).bytesRead !== key.length)
      return;
  } finally {
    await keyFile.close();
  }
  const body = JSON.stringify(normalizeHook(await receiveInput(), key));
  const channel = createConnection(endpoint(key, keyPath));
  channel.on('error', () => channel.destroy());
  channel.once('connect', () => channel.end(mac(key, body) + '\n' + body));
}

// Even a blocked input or unreachable receiver must leave Claude's own controls untouched.
setTimeout(() => process.exit(0), 1500).unref();
void observe().catch(() => process.exit(0));
