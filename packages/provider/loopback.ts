import { isUtf8 } from 'node:buffer';
import { Agent, request } from 'node:http';

type Route = '/api/tags' | '/api/show' | '/api/chat';
export type Json = Record<string, unknown>;

export function object(value: unknown): value is Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function cancelled() {
  return new DOMException('Local review cancelled.', 'AbortError');
}

// No URL parsing, name resolution, user headers, retries or automatic redirects.
// A fresh Agent avoids the process-wide proxy configuration of the extension host.
// Use a total timer: a server that dribbles bytes must still hit the deadline.
export function exchange(
  port: number,
  path: Route,
  body: string | undefined,
  signal: AbortSignal,
  timeout: number,
): Promise<Json> {
  return new Promise<Json>((resolve, reject) => {
    if (signal.aborted) {
      reject(cancelled());
      return;
    }
    const limit = path === '/api/chat' ? 64 * 1024 : path === '/api/tags' ? 1024 * 1024 : 4 * 1024 * 1024;
    const agent = new Agent({ keepAlive: false });
    const req = request({
      hostname: '127.0.0.1',
      family: 4,
      port,
      path,
      agent,
      method: body === undefined ? 'GET' : 'POST',
      maxHeaderSize: 16 * 1024,
      headers: {
        Accept: 'application/json',
        Connection: 'close',
        ...(body === undefined
          ? {}
          : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }),
      },
    });
    let finished = false;
    function settle(value: Json | Error) {
      if (finished) return;
      finished = true;
      clearTimeout(timeoutId);
      signal.removeEventListener('abort', abort);
      req.destroy();
      agent.destroy();
      if (value instanceof Error) reject(value);
      else resolve(value);
    }
    const invalid = () => settle(new Error('Local Ollama returned an invalid or incomplete response.'));
    const abort = () => settle(cancelled());
    const timeoutId = setTimeout(
      () => settle(new Error('Local Ollama timed out. Try a smaller model or less context.')),
      timeout,
    );
    signal.addEventListener('abort', abort, { once: true });
    req.on('error', () =>
      settle(new Error('Cannot reach local Ollama. Start the server on the default loopback port.')),
    );
    req.on('upgrade', (_, socket) => {
      socket.destroy();
      invalid();
    });
    req.on('response', (res) => {
      res.on('error', invalid);
      res.on('aborted', invalid);
      if (res.statusCode !== 200) {
        // Do not echo response bodies or Location. They may contain source.
        settle(
          new Error(
            path === '/api/show'
              ? 'Ollama could not verify local model support. Update Ollama or select a different local model.'
              : 'Local Ollama declined the request. No retry was attempted.',
          ),
        );
        return;
      }
      if (
        res.headers['content-encoding'] ||
        !/^application\/json(?:\s*;|$)/i.test(res.headers['content-type'] ?? '') ||
        Number(res.headers['content-length'] ?? 0) > limit
      ) {
        invalid();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > limit) {
          invalid();
          return;
        }
        if (!finished) chunks.push(chunk);
      });
      res.on('end', () => {
        if (finished) return;
        if (!res.complete || !size) return invalid();
        const data = Buffer.concat(chunks, size);
        try {
          if (!isUtf8(data)) return invalid();
          const value: unknown = JSON.parse(data.toString('utf8'));
          if (!object(value) || Object.hasOwn(value, 'error')) return invalid();
          settle(value);
        } catch {
          invalid();
        }
      });
    });
    req.end(body);
  });
}
