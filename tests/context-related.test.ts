import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareContext, parseResponse, relatedCandidates } from '../packages/context';
import type { Snapshot, Source } from '../packages/contracts';
import { review } from '../packages/review';

const policy = { contracts: [] };
const main = 'src/screens/app.ts';
const imported = 'src/lib/HIDDEN_PATH.ts';
const call = 'import { format as print } from "../lib/HIDDEN_PATH";\nprint(user);';

const source = (path: string, after: string, before: string | null = null): Source => ({
  path,
  after,
  before,
  baseline: before === null ? 'new' : 'known',
});
function fixture(code: string, ...related: Source[]): Snapshot {
  return { mode: 'changes', digest: 'v1', files: [source(main, code), ...related], excluded: [] };
}
function prepare(s: Snapshot) {
  return prepareContext(s, policy, review(s, policy), main, true);
}
test('related excerpts require explicit opt-in, redact declared exports and anchor citations in the primary file', () => {
  const body = [
    'import { nested } from "./transitive";',
    'const HIDDEN_STATEMENT = user.data;',
    'export function format(input: User){',
    '  // HIDDEN_COMMENT',
    '  return nested(input.title, "HIDDEN_LITERAL", 786543, input.authToken);',
    '}',
    'export const HIDDEN_EXTRA = false;',
  ].join('\n');
  const s = fixture(
    call,
    source(imported, body, 'export function format() {return HIDDEN_BASELINE}'),
    source('src/lib/transitive.ts', 'export function nested(x) {return x.HIDDEN_NESTED}'),
  );
  const single = prepareContext(s, policy, review(s, policy), main);
  assert.equal(single.relatedFiles, undefined);
  assert.equal(JSON.parse(single.prompt).related, undefined);
  assert.doesNotMatch(single.prompt, /nested/);
  const ctx = prepare(s);
  assert.deepEqual(ctx.relatedFiles, [imported]);
  assert.doesNotMatch(ctx.prompt, /HIDDEN|src\/|\.ts|786543|authToken/);
  assert.match(ctx.prompt, /nested\(input.title, <string>, <number>, input.<identifier>\)/);
  const data = JSON.parse(ctx.prompt);
  assert.equal(data.related.length, 1);
  assert.equal(data.related[0].id, 'R1');
  assert.deepEqual(data.related[0].bindings, [{ imported: 'format', local: 'print', line: 1 }]);
  assert.deepEqual(
    data.related[0].rows.map(([n]: [number]) => n),
    [3, 5, 6],
  );
  assert.deepEqual(ctx.lines, [1, 2]);
  const suggestion = {
    title: 'Check the formatter',
    detail: 'Check the input fields.',
    remediation: 'Review the input type.',
  };
  for (const line of [2, 5]) {
    const suggestions = [{ ...suggestion, line, evidence: 'input.title' }];
    assert.throws(() => parseResponse(JSON.stringify({ suggestions }), ctx), /evidence/);
  }
  const valid = { ...suggestion, line: 2, evidence: 'print(user)' };
  assert.deepEqual(parseResponse(JSON.stringify({ suggestions: [valid] }), ctx), [valid]);
});
test('default, exact, directory index and aliased type imports preserve their associations', () => {
  const s = fixture(
    [
      'import render, { type User as Profile } from "./render.tsx";',
      'import { labels } from "./labels";',
      'export const result = render(labels);',
    ].join('\n'),
    source(
      'src/screens/render.tsx',
      'export interface User { name: string }\nexport default function card(p: User){return <div>{p.name}</div>}',
    ),
    source('src/screens/labels/index.ts', 'export const labels = {name:"HIDDEN_VALUE"};'),
  );
  const ctx = prepare(s);
  const data = JSON.parse(ctx.prompt);
  assert.deepEqual(ctx.relatedFiles, ['src/screens/render.tsx', 'src/screens/labels/index.ts']);
  assert.deepEqual(data.related[0].bindings, [
    { imported: 'default', local: 'render', line: 1 },
    { imported: 'User', local: 'Profile', line: 1 },
  ]);
  assert.deepEqual(data.related[1].bindings, [{ imported: 'labels', local: 'labels', line: 2 }]);
  assert.doesNotMatch(ctx.prompt, /HIDDEN|\.tsx|index\.ts/);
});
test('ambiguous, excluded, sensitive or unsupported secondary files are omitted independently', () => {
  const ok = source(imported, 'export const format = user.HIDDEN;');
  for (const files of [
    [ok, ok],
    [ok, source('src/lib/HIDDEN_PATH.js', ok.after)],
    [ok, source('src/lib/hidden_path.ts', ok.after)],
    [source(imported, 'const format=user.HIDDEN;')],
    [source(imported, 'export const format=user.HIDDEN; const privateValue=1;')],
    [source(imported, 'export {format} from "./HIDDEN";')],
    [source(imported, 'export const format=HIDDEN; \nconst password="private";')],
    [source(imported, ok.after, 'const apiKey="fake";')],
    [source(imported, 'export const format=HIDDEN(')],
  ]) {
    const ctx = prepare(fixture(call, ...files));
    assert.equal(ctx.truncated, true);
    assert.deepEqual(ctx.relatedFiles, []);
    assert.doesNotMatch(ctx.prompt, /HIDDEN/);
  }
  const excluded = fixture(call, ok);
  excluded.excluded.push({ path: 'src/lib/HIDDEN_PATH.js', reason: 'omitted' });
  assert.deepEqual(prepare(excluded).relatedFiles, []);
});
test('candidate selection never requests package, dynamic, escaping, sensitive, generated or namespace imports', () => {
  const s = fixture(
    [
      'import { a } from "npm-package";',
      'import { b } from "../../../outside";',
      'import { c } from "./secrets";',
      'import { d } from "../../node_modules/utils";',
      'import * as hidden from "./namespace";',
      'import "./effects";',
      'const alt=import("./async");',
      'const value=require("./other");',
      call,
    ].join('\n'),
  );
  const candidates = relatedCandidates(s, main);
  assert.ok(candidates.includes(imported));
  assert.equal(candidates.length, 16);
  assert.ok(candidates.every((path) => path.startsWith('src/lib/HIDDEN_PATH')));
  assert.deepEqual(relatedCandidates(fixture('const x = ;\n' + call), main), []);
  assert.deepEqual(relatedCandidates(s, 'missing.ts'), []);
});
test('discovery and review use the same bounded import groups even if only the fifth path is captured', () => {
  const imports = Array.from({ length: 4 }, (_, i) => 'import {foo' + i + '} from "./missing' + i + '";');
  const s = fixture(
    [...imports, call].join('\n'),
    source(imported, 'export function format(){return fifthMarker;}'),
  );
  assert.ok(!relatedCandidates(s, main).includes(imported));
  assert.deepEqual(prepare(s).relatedFiles, []);
  assert.doesNotMatch(prepare(s).prompt, /fifthMarker/);
});

test('a changed import prioritizes a distant call site in the primary file', () => {
  const primary = call.replace('\n', '\n' + 'void untouched;\n'.repeat(90));
  const s = fixture(primary, source(imported, 'export function format(u){return u.title;}'));
  s.files[0] = source(main, primary, primary.replace('HIDDEN_PATH', 'HIDDEN_OTHER'));
  const ctx = prepare(s);
  assert.deepEqual(ctx.relatedFiles, [imported]);
  assert.ok(ctx.lines.includes(92));
  assert.match(ctx.prompt, /print\(user\)/);
  assert.doesNotMatch(ctx.prompt, /HIDDEN/);
});

test('related rows have independent limits within the overall context budget', () => {
  const finite = Array.from({ length: 10 }, (_, n) => 'import { read' + n + ' } from "./module' + n + '";');
  const code = [
    ...finite,
    ...Array(300).fill('user.inspect(longNamedVariable, longNamedVariable, longNamedVariable);'),
  ].join('\n');
  const s = fixture(
    code,
    ...finite.map((_, n) =>
      source(
        'src/screens/module' + n + '.ts',
        'export function read' +
          n +
          '(){\n' +
          Array(120).fill('return veryLongObjectName.availableLongProperty;').join('\n') +
          '\n}',
      ),
    ),
  );
  assert.equal(relatedCandidates(s, main).length, 64);
  const ctx = prepare(s);
  const data = JSON.parse(ctx.prompt);
  assert.equal(data.related.length, 2);
  assert.equal(ctx.truncated, true);
  assert.ok(Buffer.byteLength(ctx.prompt) <= 8192);
  for (const excerpt of data.related) {
    assert.ok(excerpt.rows.length <= 16);
    assert.ok(Buffer.byteLength(JSON.stringify(excerpt)) <= 1200);
    assert.ok(ctx.lines.includes(excerpt.bindings[0].line));
  }
});
