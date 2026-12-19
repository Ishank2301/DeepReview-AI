import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { review, validateFix } from '../packages/review';
import { sample } from '../packages/review/sample';
import type { Snapshot } from '../packages/contracts';

const code = 'security.dynamic-code';
const shell = 'security.dynamic-shell';
const tls = 'security.tls-verification';
function fixture(after: string, before: string | null = null, path = 'src/review.ts'): Snapshot {
  return { ...sample, files: [{ path, after, before, baseline: before === null ? 'new' : 'known' }] };
}
function check(after: string, before: string | null = null, path?: string) {
  const report = review(fixture(after, before, path), { contracts: [] });
  assert.deepEqual(report.excluded, []);
  return report.findings;
}
function ids(after: string) {
  return check(after).map((f) => f.rule);
}

test('lexical checks never ask the TypeScript system to read a project or follow references', (t) => {
  const read = t.mock.method(ts.sys, 'readFile', () => undefined);
  const exists = t.mock.method(ts.sys, 'fileExists', () => false);
  const source = [
    '/// <reference path="../unavailable.d.ts" />',
    '/// <reference types="unavailable" />',
    "import './not-on-disk';",
    "import {exec} from 'node:child_process';",
    'exec(value);',
  ].join('\n');
  assert.deepEqual(ids(source), [shell]);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(exists.mock.callCount(), 0);
});

test('only relevant dynamic arguments on global eval and Function trigger review', () => {
  assert.deepEqual(
    ids(
      [
        'eval(source);',
        'new Function(body);',
        'Function(dynamicParameter, "return 1");',
        "globalThis['eval'](incoming as string);",
        'globalThis.Function(`return ${input}`);',
      ].join('\n'),
    ),
    [code, code, code, code, code],
  );
  assert.deepEqual(
    ids(
      [
        'eval("2 + 2");eval(1);eval(""); eval();',
        'new Function(); new Function("return 1"); eval("fixed" + "text");',
        'obj.eval(input); obj.Function(input);',
        'function scoped(eval, Function, globalThis) { eval(input); Function(body);globalThis.eval(input); }',
        'function inner(){ Function(s); const Function = builder; }',
        'try {} catch (eval) { eval(input); }',
        '{ const {Function}=tools; new Function(data); }',
        'const example = "eval(untrusted)"; // Function(input);',
      ].join('\n'),
    ),
    [],
  );
});

test('recognizes explicit Node child process imports and command options', () => {
  const text = [
    "import {exec as run, execSync,spawn, spawnSync} from 'node:child_process';",
    "import cp from 'child_process';",
    "import * as child from 'node:child_process';",
    'run(command);',
    "execSync('tool ' + value);",
    'cp.exec(command);',
    "child['exec'](input);",
    "spawn('tool', [value], {shell:true});",
    'spawnSync(command, {shell:true});',
    "child.execFile('tool', args, {shell:'custom'});",
    "child.execFileSync('tool', [value], {shell:true});",
  ].join('\n');
  const calls = check(text);
  assert.deepEqual(
    calls.map((f) => f.rule),
    Array(8).fill(shell),
  );
  assert.deepEqual(
    calls.map((f) => f.line),
    [4, 5, 6, 7, 8, 9, 10, 11],
  );
  assert.ok(calls.every((f) => f.confidence === 'medium' && !f.fixable));
});

test('CommonJS aliases resolve in actual JS including shadowed identifiers', () => {
  const source = [
    "const {exec: launch}=require('child_process');",
    "const child=require('node:child_process');",
    "const run=require('child_process').execSync;",
    "launch(text); child.exec(text); run(text); require('node:child_process').exec(text);",
    'function nested(launch,child,run){launch(text); child.exec(text);run(text);}',
    "function other(require){ const c=require('node:child_process'); c.exec(text); }",
  ].join('\n');
  assert.deepEqual(
    check(source, null, 'src/fixture.js').map((f) => f.rule),
    Array(4).fill(shell),
  );
});

test('avoids unrelated libraries, static shell commands and shell-free argument arrays', () => {
  assert.deepEqual(
    ids(
      [
        "import cp from 'node:child_process';",
        "import {exec} from './tools';",
        "import type {execSync} from 'child_process';",
        'exec(value); execSync(value); regex.exec(input);',
        "cp.exec('fixed'); cp.spawn('tool',[arg]);cp.execFile(file, args, {shell:false});",
        "cp.spawn('tool',['ok'],{shell:true});cp.spawn(file,{shell:false});",
        "cp.spawn('tool',[arg],{shell:true, ...options});",
        "cp.spawn('tool',[arg],{shell:true, shell:false});",
        'function stub(){ cp.exec(text); var cp = sandbox; }',
        'for(const cp of workers){cp.exec(text);}',
        "const local=require('./child_process'); local.exec(input);",
      ].join('\n'),
    ),
    [],
  );
});

test('detects Node client TLS verification overrides and process-wide changes', () => {
  const text = [
    "import https from 'node:https';",
    "import { connect as dial } from 'tls';",
    "import {env as settings} from 'node:process';",
    'https.request({rejectUnauthorized: false});',
    "https.get(uri, { 'rejectUnauthorized': (false as const) });",
    'new https.Agent({...other,rejectUnauthorized:false});',
    'dial(port, host, {rejectUnauthorized:false});',
    "process.env.NODE_TLS_REJECT_UNAUTHORIZED='0';",
    "settings['NODE_TLS_REJECT_UNAUTHORIZED']='0';",
    "require('node:tls').connect({rejectUnauthorized:false});",
  ].join('\n');
  const warnings = check(text);
  assert.deepEqual(
    warnings.map((f) => f.rule),
    Array(7).fill(tls),
  );
  assert.deepEqual(
    warnings.map((f) => f.line),
    [4, 5, 6, 7, 8, 9, 10],
  );
  assert.ok(warnings.every((f) => f.severity === 'high' && !f.fixable));
});

test('TLS checks do not guess at object contents, server policies or shadowed bindings', () => {
  assert.deepEqual(
    ids(
      [
        "import {get} from 'https';",
        "import tls from 'node:tls';",
        'const fake={rejectUnauthorized:false};',
        'get(url,{rejectUnauthorized:false,...config});',
        'get(url,{rejectUnauthorized:false,rejectUnauthorized:true});',
        'get(url,{rejectUnauthorized:flag});',
        'get(url,{rejectUnauthorized:true});',
        'tls.createServer({rejectUnauthorized:false});',
        'other.request({rejectUnauthorized:false});',
        "function local(process,get){process.env.NODE_TLS_REJECT_UNAUTHORIZED='0'; get({rejectUnauthorized:false});}",
        "process.env.NODE_TLS_REJECT_UNAUTHORIZED='1';",
        'const path=process.env.NODE_TLS_REJECT_UNAUTHORIZED;',
      ].join('\n'),
    ),
    [],
  );
});

test('security findings are stable across line shifts, source-free and never auto-fixable', () => {
  const before = "import {exec} from 'node:child_process';\nexec('SYNTHETIC_MARKER'+value);";
  const after = '\n' + before + '\neval(SYNTHETIC_MARKER);';
  const entries = check(after, before);
  assert.deepEqual(
    entries.map((f) => [f.status, f.rule]),
    [
      ['introduced', code],
      ['existing', shell],
    ],
  );
  assert.ok(!JSON.stringify(entries).includes('SYNTHETIC_MARKER'));
  assert.equal(entries[1].id, check(before)[0].id);
  for (const f of entries) {
    assert.equal(f.fixable, false);
    assert.equal(validateFix(fixture(after, before), { contracts: [] }, f.id).passed, false);
  }
});

test('a changed import binding can introduce a finding even if the call line is unchanged', () => {
  const before = "import {exec} from './local';\nexec(command);";
  const after = before.replace('./local', 'node:child_process');
  const entries = check(after, before);
  assert.deepEqual(
    entries.map((f) => [f.status, f.rule]),
    [['introduced', shell]],
  );
  assert.deepEqual(check(before, after), []);
});
