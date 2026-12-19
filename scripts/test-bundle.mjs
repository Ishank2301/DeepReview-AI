// Exercise the real bundled worker and an isolated Ollama-compatible HTTP fixture.
// This test never requires an installed model or sends project data to a service.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { sample, samplePolicy } = require('../out/packages/review/sample.js');
const { executeJob } = require('../out/apps/vscode/jobs.js');
const { ReviewSession } = require('../out/packages/session/index.js');
const { parseResponse, responseSchema } = require('../out/packages/context/response.js');
const { createProvider } = require('../out/packages/provider/client.js');
const directory = process.env.DEEPREVIEW_EXTRACTED_DIR || resolve('.');
const worker = join(directory, 'dist', 'worker.cjs');
const job = (request, signal = new AbortController().signal) =>
  executeJob(worker, sample, samplePolicy, signal, request);
const file = sample.files[0].path;
const report = await job({ kind: 'review' });
const context = await job({ kind: 'context', file, report });
assert.ok(context.lines.includes(3));
assert.ok(!context.prompt.includes(file));
const controller = new AbortController();
const run = (snapshot, request) => executeJob(worker, snapshot, samplePolicy, controller.signal, request);
const related = structuredClone(sample);
const linkedPath = 'src/private-models.ts';
related.files[0].after = related.files[0].after.replace(
  /^interface .+/,
  'import { Profile } from "./private-models";',
);
related.files.push({
  path: linkedPath,
  before: null,
  baseline: 'new',
  after: 'export interface Profile { id: string; name: string; internalNote: string } // WITHHELD',
});
const stamp = (s) =>
  require('node:crypto')
    .createHash('sha256')
    .update(JSON.stringify([s.mode, s.files, s.excluded]))
    .digest('hex');
related.digest = stamp(related);
const paths = await run(related, { kind: 'imports', file });
assert.ok(paths.includes(linkedPath));
const cross = await run(related, {
  kind: 'context',
  file,
  report: await run(related, { kind: 'review' }),
  includeRelated: true,
});
assert.deepEqual(cross.relatedFiles, [linkedPath]);
assert.match(cross.prompt, /export interface Profile/);
assert.doesNotMatch(cross.prompt, /private-models|WITHHELD/);
const dep = {
  mode: 'dependencies',
  excluded: [],
  files: [
    { path: 'package.json', before: null, baseline: 'new', after: '{}' },
    {
      path: 'package-lock.json',
      before: null,
      baseline: 'new',
      after: JSON.stringify({
        lockfileVersion: 3,
        packages: { '': {}, 'node_modules/fixture-lib': { version: '1.2.3', integrity: 'sha512-synthetic' } },
      }),
    },
  ],
};
dep.digest = stamp(dep);
const catalog = JSON.stringify({
  id: 'TEST-0001',
  modified: '2024-01-01T00:00:00Z',
  affected: [
    {
      package: { ecosystem: 'npm', name: 'fixture-lib' },
      ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '1.3.0' }] }],
    },
  ],
});
const matches = await run(dep, { kind: 'dependencies', catalog });
assert.equal(matches.advisories.matches, 1);
assert.equal(matches.findings[0].rule, 'dependency.osv');
const model = 'synthetic:latest';
const entry = { name: model, model, details: { format: 'gguf' }, size: 12345, digest: 'd'.repeat(64) };
let chats = 0,
  payload = '';
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString();
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [entry] }));
  if (req.url === '/api/show') return res.end(JSON.stringify({ ...entry, capabilities: ['completion'] }));
  if (req.url === '/api/chat') {
    chats++;
    payload = body;
    const content = JSON.stringify({
      suggestions: [
        {
          line: 3,
          title: 'Check the public field list',
          detail: 'The response includes an internal note.',
          evidence: 'internalNote: p.internalNote',
          remediation: 'Return only approved fields.',
        },
      ],
    });
    return res.end(
      JSON.stringify({ model, done: true, done_reason: 'stop', message: { role: 'assistant', content } }),
    );
  }
  res.writeHead(404);
  res.end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const aiSession = new ReviewSession(
  related.digest,
  () => {},
  async () => true,
);
const session = new ReviewSession(
  sample.digest,
  () => {},
  async () => true,
);
try {
  const api = createProvider(server.address().port);
  await aiSession.prepare(async (signal) => {
    const [name] = await api.listModels(signal);
    const request = api.prepareRequest(name, cross.prompt, responseSchema);
    return { model: name, file, context: cross, request };
  });
  const plan = aiSession.view().plan;
  assert.deepEqual(plan.relatedFiles, [linkedPath]);
  assert.equal(chats, 0);
  await aiSession.approve(plan.token, async () => true, api.submit, parseResponse);
  assert.equal(chats, 1);
  assert.equal(payload, plan.body);
  assert.doesNotMatch(payload, /private-models|WITHHELD/);
  assert.equal(aiSession.view().advisory.suggestions[0].line, 3);
  const id = report.findings[0].id;
  const preview = await job({ kind: 'preview', id });
  const receipt = await session.validate(
    id,
    async () => true,
    (signal) => job({ kind: 'validate', id }, signal),
  );
  assert.equal(receipt.status, 'passed', receipt.reason);
  assert.equal(receipt.before, 'failed');
  assert.equal(receipt.after, 'passed');
  assert.equal(receipt.cases, 4);
  assert.equal(
    receipt.patchDigest,
    require('node:crypto').createHash('sha256').update(preview.proposed).digest('hex'),
  );
  assert.ok(!('proposed' in receipt));
  console.log(
    'Bundle passed · cross-file HTTP fixture, exact consent, citations, offline OSV match and isolated repair.',
  );
} finally {
  aiSession.close();
  session.close();
  server.closeAllConnections();
  server.close();
}
