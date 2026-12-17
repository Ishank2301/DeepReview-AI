import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import {
  ActivityEvent,
  describeActivity,
  isActivityEvent,
  MAX_EVENTS,
  MAX_IMPORT_BYTES,
  parseActivityJsonl,
  startObserver,
  summarizeActivity,
} from '../packages/activity';
import { HOOK_LIMIT, normalizeHook } from '../packages/activity/normalize';

const fixture = readFileSync('docs/blueprint/contracts/session-S17.jsonl', 'utf8');
const secret = Buffer.alloc(32, 9);
const marker = 'PRIVATEMARKER';
const base = {
  hook_event_name: 'PreToolUse',
  session_id: marker,
  tool_use_id: 'call-' + marker,
  agent_id: marker,
  tool_name: 'Read',
  tool_input: { file_path: '/private/' + marker + '.md' },
  transcript_path: marker,
  cwd: marker,
  prompt: marker,
  env: { API_KEY: marker },
};

test('S17 import deduplicates replay and cites evidence without attributing a decision to a prompt', () => {
  const events = parseActivityJsonl(fixture.trimEnd() + '\n' + fixture);
  assert.equal(events.length, 10);
  assert.equal(events[5].call, null);
  assert.equal(events[6].decision_source, 'user_reject');
  assert.notEqual(events[6].call, events[8].call);
  const summary = summarizeActivity(events);
  assert.match(summary, /decision unknown.*E06/);
  assert.match(summary, /user declined a test command.*E07/);
  assert.match(summary, /test command tool reported completion without an exit status.*E09/);
  assert.match(summary, /Test results unverified/);
  assert.doesNotMatch(summary, /accepted|approved|passed/);
  assert.match(describeActivity(events[6]), /C3.*claude\.otel/);
  assert.match(summarizeActivity([]), /unknown/);
});

test('rejects unknown fields, contradictory evidence, invalid timestamps, duplicate keys and unbounded imports', () => {
  const events = parseActivityJsonl(fixture);
  const [first] = events;
  for (const bad of [
    { ...first, prompt: marker },
    { ...first, alias: '/' + marker },
    { ...first, seq: -1 },
    { ...first, received_at: '2026-02-30T00:00:00Z' },
    { ...first, alias: undefined },
    { ...first, target: 'sensitive' },
    { ...first, command_family: 'build' },
    { ...first, exit_code: 0 },
    { ...first, source: 'local.validator' },
    { ...first, quality: 'observed' },
    { ...events[5], call: 'C3' },
    { ...events[6], phase: 'accepted' },
    { ...events[6], decision_source: 'user_abort' },
    { ...events[6], source: 'claude.hook' },
    { ...events[9], phase: 'passed' },
  ])
    assert.throws(() => parseActivityJsonl(JSON.stringify(bad)), /line 1/);
  for (const bad of [
    '',
    '{',
    '[]',
    JSON.stringify(first).replace('{', '{"id":"DUP",'),
    fixture.trimEnd() + '\n' + JSON.stringify({ ...first, target: 'other' }),
    fixture.trimEnd() + '\n' + JSON.stringify({ ...first, id: 'E21', session: 'S22' }),
    fixture.trimEnd() + '\n' + JSON.stringify({ ...first, id: 'E21', workspace: 'W2' }),
    'a'.repeat(MAX_IMPORT_BYTES + 1),
    '\n'.repeat(MAX_EVENTS + 1),
  ])
    assert.throws(() => parseActivityJsonl(bad), /activity|Activity/);
  const projected = parseActivityJsonl(JSON.stringify({ ...first, workspace: marker, alias: marker }));
  assert.ok(!JSON.stringify(projected).includes(marker));
  assert.ok(projected.every(isActivityEvent));
});

test('only opaque aliases and coarse categories survive normalization', () => {
  const pre = normalizeHook(base, secret);
  const post = normalizeHook(
    { ...base, hook_event_name: 'PostToolUse', tool_response: { text: marker }, duration_ms: 5 },
    secret,
  );
  assert.equal(pre.alias, post.alias);
  assert.equal(pre.call, post.call);
  assert.notEqual(pre.id, post.id);
  assert.notEqual(pre.alias, normalizeHook(base, Buffer.alloc(32, 7)).alias);
  assert.equal(post.phase, 'completed');
  assert.equal(post.target, 'docs');
  assert.equal(post.duration_ms, 5);
  assert.ok(isActivityEvent(post));
  assert.ok(!JSON.stringify(post).includes(marker));
  for (const [file_path, expected] of [
    ['C:\\App\\src\\profile.ts', 'source'],
    ['C:\\App\\tests\\profile.ts', 'tests'],
    ['C:\\App\\.env.local', 'sensitive'],
    ['C:\\App\\private.pem', 'sensitive'],
    ['/tools/credentials.json', 'sensitive'],
    ['/app/package-lock.json', 'dependency'],
    ['/app/AGENTS.md', 'instructions'],
    ['/app/config.yaml', 'configuration'],
  ]) {
    const event = normalizeHook({ ...base, tool_input: { file_path } }, secret);
    assert.equal(event.target, expected);
    if (expected === 'sensitive') assert.equal(event.alias, null);
    assert.ok(!JSON.stringify(event).includes(file_path));
  }
  const rules = normalizeHook(
    { hook_event_name: 'InstructionsLoaded', session_id: marker, file_path: '/project/CLAUDE.md' },
    secret,
  );
  assert.equal(rules.action, 'instructions');
  assert.equal(rules.target, 'instructions');
  const mcp = normalizeHook({ ...base, tool_name: 'mcp__' + marker }, secret);
  assert.equal(mcp.action, 'mcp');
  assert.ok(!JSON.stringify(mcp).includes(marker));
});

test('hooks alone never invent approval or process outcomes', () => {
  const shell = { ...base, tool_name: 'PowerShell', tool_input: { command: 'npm test -- ' + marker } };
  const request = normalizeHook(
    { ...shell, hook_event_name: 'PermissionRequest', permissionDecision: 'allow' },
    secret,
  );
  assert.equal(request.call, null);
  assert.equal(request.decision_source, null);
  assert.equal(request.command_family, 'test');
  const denied = normalizeHook({ ...shell, hook_event_name: 'PermissionDenied' }, secret);
  assert.equal(denied.decision_source, 'auto');
  assert.equal(denied.phase, 'rejected');
  const post = { ...shell, hook_event_name: 'PostToolUse' };
  const success = normalizeHook({ ...post, tool_response: { stdout: marker } }, secret);
  assert.equal(success.exit_code, null);
  const failed = normalizeHook({ ...post, tool_response: { exitCode: 2 } }, secret);
  assert.equal(failed.phase, 'failed');
  const interrupted = normalizeHook(
    { ...shell, hook_event_name: 'PostToolUseFailure', is_interrupt: true, error: marker },
    secret,
  );
  assert.equal(interrupted.phase, 'interrupted');
  const started = normalizeHook({ ...post, tool_response: { backgroundTaskId: marker } }, secret);
  assert.equal(started.phase, 'started');
  const gap = normalizeHook({ ...shell, tool_use_id: undefined }, secret);
  assert.equal(gap.kind, 'gap');
  const events = [request, denied, success, failed, interrupted, started, gap];
  assert.ok(events.every(isActivityEvent));
  assert.ok(!JSON.stringify(events).includes(marker));
  assert.match(summarizeActivity([request, success]), /No permission decisions recorded/);
  assert.match(summarizeActivity(events), /capture gap/);
});

// Execute only the compiled, passive helper. No provider, shell, repository code or user settings.
async function runHelper(args: string[], input: string): Promise<void> {
  const child = spawn(process.execPath, args, { stdio: 'pipe', windowsHide: true, timeout: 5000 });
  let bytes = 0;
  child.stdout.on('data', (data) => {
    bytes += data.length;
  });
  child.stderr.on('data', (data) => {
    bytes += data.length;
  });
  child.stdin.on('error', () => {}); // Receiver may have been deliberately disposed.
  const result = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  child.stdin.end(input);
  assert.equal(await result, 0);
  assert.equal(bytes, 0, 'Passive command hooks must not emit decisions or diagnostics');
}

test('per-launch private IPC receives minimized hooks, marks gaps and disconnects on dispose', async (t) => {
  const events: ActivityEvent[] = [];
  const hookPath = join(__dirname, '../packages/activity/hook.js');
  const observer = await startObserver({
    root: process.cwd(),
    nodePath: process.execPath,
    hookPath,
    onEvent: (e) => events.push(e),
  });
  t.after(() => observer.dispose());
  const settings = JSON.parse(readFileSync(observer.settingsPath, 'utf8'));
  assert.deepEqual(Object.keys(settings), ['hooks']);
  const command = settings.hooks.PreToolUse[0].hooks[0];
  assert.equal(command.command, process.execPath);
  assert.equal(command.args[0], hookPath);
  for (const input of [JSON.stringify(base), JSON.stringify(base), '{broken', 'x'.repeat(HOOK_LIMIT + 1)]) {
    await runHelper(command.args, input);
  }
  for (let i = 0; i < 40 && events.length < 3; i++) await wait(25);
  assert.deepEqual(
    events.map((e) => e.kind),
    ['tool', 'gap', 'gap'],
  );
  assert.ok(events.every((e) => e.launch === observer.launch && isActivityEvent(e)));
  const exported = events.map((e) => JSON.stringify(e)).join('\n');
  assert.deepEqual(
    parseActivityJsonl(exported).map((e) => e.kind),
    ['tool', 'gap', 'gap'],
  );
  assert.ok(!JSON.stringify(events).includes(marker));
  await observer.dispose();
  assert.ok(!existsSync(observer.settingsPath));
  assert.ok(!existsSync(command.args[1]));
  await runHelper(command.args, JSON.stringify(base));
  assert.equal(events.length, 3);
});
