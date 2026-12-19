// Local regression evidence only. No real workspace files, agent CLI or network services.
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
const require = createRequire(import.meta.url);
const { evaluateReview } = require('../out/packages/pilot/review.js');
const { startObserver, isActivityEvent, summarizeActivity } = require('../out/packages/activity/index.js');
const { review } = require('../out/packages/review/index.js');
const { version } = require('../package.json');

function timing(samples, targetMs) {
  const values = samples.map(Math.ceil).sort((a, b) => a - b);
  const p95Ms = values[Math.ceil(0.95 * values.length) - 1];
  return { samples: values.length, p95Ms, targetMs, belowTarget: p95Ms < targetMs };
}

async function capture() {
  const events = [],
    durations = [];
  const marker = 'PILOT_RAW_SENTINEL';
  const hook = resolve('dist/hook.cjs');
  const observer = await startObserver({
    root: process.cwd(),
    nodePath: process.execPath,
    hookPath: hook,
    onEvent: (event) => events.push(event),
  });
  let silent = true;
  const cases = [
    ['PreToolUse', 'Read', 'proposed', 'read'],
    ['PostToolUse', 'Read', 'completed', 'read'],
    ['PermissionRequest', 'Bash', 'requested', 'shell'],
    ['PermissionDenied', 'Bash', 'rejected', 'shell'],
    ['PostToolUseFailure', 'Edit', 'failed', 'edit'],
    ['PostToolUse', 'Write', 'interrupted', 'write'],
    ['InstructionsLoaded', 'Read', 'completed', 'instructions'],
    ['PostToolUse', 'Bash', 'started', 'shell'],
    ['PostToolUse', 'Bash', 'completed', 'shell'],
    ['PostToolUse', 'Read', 'completed', 'read'],
  ];
  const expected = [];
  try {
    const config = JSON.parse(await readFile(observer.settingsPath, 'utf8'));
    const emit = async (name, input) => {
      const keyPath = config.hooks[name][0].hooks[0].args[1];
      const start = performance.now();
      const child = spawn(process.execPath, [hook, keyPath], {
        windowsHide: true,
        timeout: 5000,
        stdio: 'pipe',
      });
      child.stdin.on('error', () => {
        silent = false;
      });
      for (const stream of [child.stdout, child.stderr])
        stream.on('data', () => {
          silent = false;
        });
      const done = once(child, 'close');
      child.stdin.end(JSON.stringify(input));
      const [status] = await done;
      durations.push(performance.now() - start);
      silent &&= status === 0;
    };
    for (let batch = 0; batch < 2; batch++) {
      for (const [index, [name, tool, phase, action]] of cases.entries()) {
        const raw = {
          hook_event_name: name,
          session_id: marker,
          tool_name: tool,
          tool_use_id: marker + batch + '-' + (index === 1 ? 0 : index),
          agent_id: marker,
          file_path: marker + '/CLAUDE.md',
          tool_input: {
            file_path: marker + (index === 9 ? '/.env' : '/guide.md'),
            command: 'npm test ' + marker,
          },
          tool_response: {
            stdout: marker,
            interrupted: phase === 'interrupted',
            isAsync: phase === 'started',
          },
        };
        await emit(name, raw);
        if (index === 0) await emit(name, raw); // same keyed delivery must not create a second event
        expected.push([phase, action]);
      }
    }
    await emit('PreToolUse', { session_id: marker });
    expected.push(['unknown', 'capture']);
    for (let i = 0; i < 40 && events.length < expected.length; i++) await delay(25);
  } finally {
    await observer.dispose();
  }
  const matched = expected.filter(([phase, action], i) => {
    const e = events[i];
    if (!e || !isActivityEvent(e) || e.phase !== phase || e.action !== action) return false;
    if (phase === 'requested') return e.call === null && e.decision_source === null;
    if (phase === 'rejected') return e.call !== null && e.decision_source === 'auto';
    if (i % 10 === 9) return e.alias === null && e.target === 'sensitive';
    if (i % 10 === 1) return e.target === 'docs' && e.call === events[i - 1]?.call;
    if (action === 'shell') return e.command_family === 'test' && e.exit_code === null;
    return true;
  }).length;
  const summary = summarizeActivity(events);
  const privateOutput = !JSON.stringify([summary, events]).includes(marker);
  const uncertain =
    summary.includes('Test results unverified.') && !events.some((e) => e.phase === 'accepted');
  return {
    passed:
      events.length === expected.length &&
      matched === expected.length &&
      privateOutput &&
      silent &&
      uncertain,
    expected: expected.length,
    received: events.length,
    matched,
    privateOutput,
    silent,
    uncertain,
    processLatency: timing(durations, 100),
  };
}

function benchmark() {
  const files = Array.from({ length: 20 }, (_, i) => {
    const before = Array.from({ length: 25 }, (_, j) => 'export const item' + j + ' = ' + (i + j) + ';').join(
      '\n',
    );
    return { path: 'module' + i + '.ts', baseline: 'known', before, after: before.replace('item0', 'first') };
  });
  const snapshot = { mode: 'changes', digest: 'synthetic', files, excluded: [] };
  const times = [];
  for (let i = 0; i <= 20; i++) {
    const t = performance.now();
    const report = review(snapshot, { contracts: [] });
    if (report.excluded.length || report.findings.length || !report.checks.length)
      throw new Error('Incomplete benchmark scan.');
    if (i) times.push(performance.now() - t);
  }
  return timing(times, 10000);
}

const sha256 = createHash('sha256')
  .update(await readFile('dist/deepreview-ai.vsix'))
  .digest('hex');
const evaluation = evaluateReview();
const observation = await capture();
const warmEngine = benchmark();
const report = {
  version,
  sha256,
  generatedAt: new Date().toISOString(),
  evidence: 'Synthetic TypeScript changes and local hook replay only',
  regressionPassed: evaluation.passed && observation.passed,
  fieldReadiness: 'unverified',
  pending: [
    'Independent blinded labels',
    'Live provider coverage',
    'Reference-machine latency',
    'Publisher signing',
    'Opt-in pilot feedback',
  ],
  evaluation,
  observation,
  warmEngine,
};
await writeFile('dist/pilot.json', JSON.stringify(report, null, 2) + '\n');
console.log(
  JSON.stringify(
    {
      version,
      sha256,
      regressionPassed: report.regressionPassed,
      fieldReadiness: report.fieldReadiness,
      changes: evaluation.changes,
      observation,
      warmEngine,
    },
    null,
    2,
  ),
);
if (!report.regressionPassed) process.exitCode = 1;
