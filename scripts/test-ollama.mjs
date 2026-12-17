// Optional live smoke test. Never load a workspace file, start a server or pull a model.
// The only possible review input is the same fictional field projection as the sample.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { sample, samplePolicy } = require('../out/packages/review/sample.js');
const { executeJob } = require('../out/apps/vscode/jobs.js');
const { parseResponse, responseSchema } = require('../out/packages/context/response.js');
const api = require('../out/packages/provider/index.js');

async function main() {
  const [selection, ...extra] = process.argv.slice(2);
  if (!selection || extra.length) throw new Error('Specify --list or one installed model name and tag.');
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  const { signal } = controller;
  const models = await api.listModels(signal);
  if (selection === '--list') {
    console.log('Local Ollama inventory only. No inference requested.');
    console.log(models.length ? models.join('\n') : 'No eligible installed models.');
    return;
  }
  if (!models.includes(selection)) throw new Error('Model unavailable. Run npm run test:ollama -- --list.');
  const worker = fileURLToPath(new URL('../dist/worker.cjs', import.meta.url));
  const job = (request) => executeJob(worker, sample, samplePolicy, signal, request);
  const report = await job({ kind: 'review' });
  const context = await job({ kind: 'context', file: sample.files[0].path, report });
  const request = api.prepareRequest(selection, context.prompt, responseSchema);
  console.log('Reviewing the built-in fictional profile with ' + selection + ' on local Ollama.');
  const text = await api.submit(request, request.digest, signal);
  const notes = parseResponse(text, context);
  const finding = report.findings.find((f) => f.rule === 'privacy.public-fields');
  if (!finding || !notes.some((n) => n.line === finding.line && /\binternalNote\b/.test(n.evidence)))
    throw new Error('Response passed structural checks, but missed the expected extra-field citation.');
  console.log('Live smoke test passed. The response cited the expected field on the correct line.');
}
main().catch((err) => {
  console.error('Live Ollama check failed. ' + err.message);
  process.exitCode = 1;
});
