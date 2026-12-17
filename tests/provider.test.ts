import test, { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, ServerResponse } from 'node:http';
import { once } from 'node:events';
import { createProvider } from '../packages/provider/client';
import { exchange } from '../packages/provider/loopback';

const model = 'review-fixture:latest';
const marker = 'SYNTHETIC-CONTEXT-π';
const schema = { type: 'object', properties: { suggestions: { type: 'array' } } };
const details = { format: 'gguf' };
const tag = { name: model, model, size: 123, digest: 'a'.repeat(64), details };
const shown = { details, capabilities: ['completion'] };
const message = { role: 'assistant', content: '{"suggestions":[]}', thinking: 'discard-this' };
const answer = { model, done: true, done_reason: 'stop', message };
const signal = new AbortController().signal;

async function fixture(t: TestContext) {
  const requests: { route: string; body: string; method?: string }[] = [];
  const data: Record<string, unknown> = {
    '/api/tags': { models: [tag] },
    '/api/show': shown,
    '/api/chat': answer,
  };
  const overrides: Record<string, (res: ServerResponse) => void> = {};
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const route = req.url ?? '';
    requests.push({ route, body: Buffer.concat(chunks).toString(), method: req.method });
    if (overrides[route]) return overrides[route](res);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(data[route]));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  let clock = 0;
  const provider = createProvider(addr.port, { metadata: 3000, chat: 3000 }, () => clock);
  const prepare = () => provider.prepareRequest(model, marker, schema);
  return {
    requests,
    data,
    overrides,
    provider,
    port: addr.port,
    prepare,
    expire() {
      clock += 300000;
    },
  };
}

test('only installed local models are offered and only approved bytes reach the chat endpoint', async (t) => {
  const { requests, provider, prepare } = await fixture(t);
  assert.throws(prepare, /unavailable/);
  assert.deepEqual(await provider.listModels(signal), [model]);
  const draft = prepare();
  assert.ok(Object.isFrozen(draft));
  assert.equal(requests.length, 1);
  assert.equal(await provider.submit(draft, draft.digest, signal), message.content);
  assert.deepEqual(
    requests.map((r) => [r.method, r.route]),
    [
      ['GET', '/api/tags'],
      ['POST', '/api/show'],
      ['GET', '/api/tags'],
      ['POST', '/api/chat'],
    ],
  );
  assert.ok(requests.slice(0, 3).every((r) => !r.body.includes(marker)));
  assert.equal(requests[3].body, draft.body);
  const payload = JSON.parse(draft.body);
  assert.equal(payload.model, model + ':local');
  assert.equal(JSON.parse(requests[1].body).model, payload.model);
  assert.equal(payload.messages[1].content, marker);
  assert.equal(payload.tools, undefined);
  assert.deepEqual(payload.format, schema);
  assert.equal(payload.stream, false);
  await assert.rejects(provider.submit(draft, draft.digest, signal), /consent/);
  assert.equal(requests.length, 4);
});

test('empty or oversized prompts, remote aliases, bad metadata and duplicate tags fail closed', async (t) => {
  const { data, provider, prepare } = await fixture(t);
  await provider.listModels(signal);
  assert.throws(() => provider.prepareRequest(model, ' ', schema));
  assert.throws(() => provider.prepareRequest(model, 'π'.repeat(13000), schema));
  assert.throws(() => provider.prepareRequest(model, marker, { type: 'array' }));
  assert.throws(() => provider.prepareRequest(model, marker, { ...schema, big: 's'.repeat(66000) }));
  const named = (name: string) => ({ ...tag, name, model: name });
  data['/api/tags'] = {
    models: [
      tag,
      tag,
      named('alias:cloud'),
      named('alias-cloud:latest'),
      named('a/b/c/d/v'),
      named('alias:local'),
      named('https://example.invalid/model'),
      named('../bad'),
      { ...named('tiny'), size: 0 },
      { ...named('broken'), digest: 'bogus' },
      { ...named('mismatched'), model: 'different' },
      { ...named('embed'), capabilities: ['embedding'] },
      { ...named('aliased'), remote_host: 'example.invalid' },
      { ...named('nested'), details: { ...details, remote_model: 'remote' } },
      { ...named('other'), details: { format: 'not-gguf' } },
      null,
      named('approved:1.5b'),
    ],
  };
  assert.deepEqual(await provider.listModels(signal), ['approved:1.5b']);
  assert.throws(prepare, /unavailable/);
});

test('consent is request-specific, non-copyable, expiring and consumed even by a failed attempt', async (t) => {
  const { requests, provider, expire, prepare } = await fixture(t);
  await provider.listModels(signal);
  const a = prepare(),
    b = prepare(),
    c = prepare();
  assert.notEqual(a.digest, b.digest);
  await assert.rejects(provider.submit({ ...a, body: marker }, a.digest, signal), /consent/);
  await assert.rejects(provider.submit(a, b.digest, signal), /consent/);
  await assert.rejects(provider.submit(a, a.digest, signal), /consent/);
  await assert.rejects(provider.submit(c, c.digest, AbortSignal.abort()), { name: 'AbortError' });
  await assert.rejects(provider.submit(c, c.digest, signal), /consent/);
  expire();
  await assert.rejects(provider.submit(b, b.digest, signal), /consent/);
  assert.equal(requests.length, 1);
});

test('model metadata and manifest are rechecked before sharing any context', async (t) => {
  const { requests, provider, data, prepare } = await fixture(t);
  await provider.listModels(signal);
  for (const d of [
    { ...shown, remote_model: 'other' },
    { ...shown, remote_host: 'example.invalid' },
    { ...shown, capabilities: ['embedding'] },
    { ...shown, details: { format: 'other' } },
  ]) {
    data['/api/show'] = d;
    const p = prepare();
    await assert.rejects(provider.submit(p, p.digest, signal), /unavailable/);
  }
  data['/api/show'] = shown;
  data['/api/tags'] = { models: [{ ...tag, digest: 'b'.repeat(64) }] };
  const p = prepare();
  await assert.rejects(provider.submit(p, p.digest, signal), /unavailable/);
  assert.ok(requests.every((r) => !r.body.includes(marker) && r.route !== '/api/chat'));
});

test('declines truncated, foreign, tool-bearing and malformed chat responses without echoing their content', async (t) => {
  const { provider, prepare, data } = await fixture(t);
  await provider.listModels(signal);
  const invalidMessages = [
    { ...message, role: 'user' },
    { ...message, content: ' ' },
    { ...message, tool_calls: [{ name: marker }] },
    { ...message, function_call: marker },
    { ...message, content: 'b'.repeat(32 * 1024 + 1) },
  ];
  for (const invalid of [
    { ...answer, model: 'another' },
    { ...answer, done: false },
    { ...answer, done_reason: 'length' },
    { ...answer, remote_host: marker },
    { ...answer, remote_model: marker },
    { error: marker },
    null,
    ...invalidMessages.map((m) => ({ ...answer, message: m })),
  ]) {
    const p = prepare();
    data['/api/chat'] = invalid;
    await assert.rejects(
      provider.submit(p, p.digest, signal),
      (err: unknown) =>
        err instanceof Error && !err.message.includes(marker) && /incomplete/.test(err.message),
    );
  }
});

test('rejects redirects, HTTP failures, oversize chunks, compression, bad encodings and broken transport', async (t) => {
  const { overrides, port, requests } = await fixture(t);
  const handlers: ((res: ServerResponse) => void)[] = [
    (r) => r.writeHead(307, { location: 'http://127.0.0.1:' + port + '/forbidden' }).end(marker),
    (r) => r.writeHead(401).end(marker),
    (r) => r.writeHead(200, { 'Content-Type': 'text/html' }).end(marker),
    (r) => r.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }).end('{}'),
    (r) => r.writeHead(200, { 'Content-Type': 'application/json' }).end(Buffer.from([0xc0, 0xff])),
    (r) => r.writeHead(200, { 'Content-Type': 'application/json' }).end('{'),
    (r) => r.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '999999' }).end('{}'),
    (r) => {
      r.writeHead(200, { 'Content-Type': 'application/json' });
      r.write(' '.repeat(65536));
      r.end('{}');
    },
    (r) => r.destroy(),
  ];
  for (const handler of handlers) {
    overrides['/api/chat'] = handler;
    await assert.rejects(
      exchange(port, '/api/chat', '{}', signal, 1500),
      (err: unknown) =>
        err instanceof Error && !err.message.includes(marker) && !err.message.includes('forbidden'),
    );
  }
  assert.equal(requests.length, handlers.length);
  assert.ok(requests.every((r) => r.route === '/api/chat'));
});

test('aborting an in-flight transfer and an absolute deadline both terminate the request', async (t) => {
  const { port, overrides } = await fixture(t);
  const aborter = new AbortController();
  overrides['/api/chat'] = (res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{');
    aborter.abort();
  };
  await assert.rejects(exchange(port, '/api/chat', '{}', aborter.signal, 1500), { name: 'AbortError' });
  overrides['/api/chat'] = (res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const timer = setInterval(() => res.write(' '), 5);
    res.on('close', () => clearInterval(timer));
  };
  await assert.rejects(exchange(port, '/api/chat', '{}', signal, 60), /timed out/);
});

test('the request expires even during metadata preflight, with no chat call or fallback', async (t) => {
  const { provider, prepare, requests, overrides, expire } = await fixture(t);
  await provider.listModels(signal);
  overrides['/api/show'] = (res) => {
    expire();
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(shown));
  };
  const p = prepare();
  await assert.rejects(provider.submit(p, p.digest, signal), /expired/);
  assert.ok(requests.every((r) => r.route !== '/api/chat'));
});
