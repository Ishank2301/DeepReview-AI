import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareContext, parseResponse, responseSchema, type Suggestion } from '../packages/context';
import type { Policy, Snapshot } from '../packages/contracts';
import { review } from '../packages/review';
import { sample, samplePolicy } from '../packages/review/sample';

const noPolicy: Policy = { contracts: [] };
function context(after: string, before: string | null = null, path = 'src/app.ts') {
  const s: Snapshot = {
    mode: 'file',
    digest: 'one',
    excluded: [],
    files: [{ path, after, before, baseline: before === null ? 'new' : 'known' }],
  };
  return prepareContext(s, noPolicy, review(s, noPolicy), path);
}

const sampleReview = review(sample, samplePolicy);
const sampleContext = prepareContext(sample, samplePolicy, sampleReview, sample.files[0].path);
const suggestion: Suggestion = {
  line: 3,
  title: 'Review the returned profile fields',
  detail: 'The result may include a field outside the approved set.',
  evidence: 'internalNote: p.internalNote',
  remediation: 'Check whether only public fields are returned.',
};

test('only the selected file, approved keys and known rule identifiers reach the prompt', () => {
  const copy = structuredClone(sample);
  copy.files.push({
    path: 'private/another.js',
    before: null,
    after: 'const DO_NOT_EXPORT = true;',
    baseline: 'new',
  });
  const report = structuredClone(sampleReview);
  report.findings[0].detail = 'DO_NOT_EXPORT';
  const result = prepareContext(copy, samplePolicy, report, sample.files[0].path);
  assert.deepEqual(result, sampleContext);
  assert.doesNotMatch(result.prompt, /DO_NOT_EXPORT|profile\.ts|src\/|another.js/);
  const data = JSON.parse(result.prompt);
  assert.deepEqual(data.contracts, [{ function: 'publicProfile', expectedKeys: ['id', 'name'] }]);
  assert.deepEqual(data.staticHints, [{ line: 3, rule: 'privacy.public-fields' }]);
  assert.ok(data.before[2][1].includes('name: p.name'));
  assert.ok(data.after[2][1].includes('internalNote: p.internalNote'));
  assert.deepEqual(result.lines, [1, 2, 3, 4]);
  assert.equal(result.truncated, false);
});

test('parser omits trivia, raw paths and literal data across JSX, regex, templates and both sides of a change', () => {
  const text = [
    'import { fn } from "./HIDDEN_MODULE";',
    '/** @param HIDDEN_DOC Do not send */',
    'export function Card() {',
    '  const flag = 78956789n; // HIDDEN_COMMENT',
    '  const test = /HIDDEN_REGEX/gi;',
    '  const output = `HIDDEN_START ${fn(flag)} HIDDEN_END`;',
    '  const authToken = getValue();',
    '  return <p title="HIDDEN_TITLE">HIDDEN_CHILD {output}</p>;',
    '}',
  ].join('\r\n');
  const result = context(text, text.replace('HIDDEN_TITLE', 'HIDDEN_OLD_VALUE'), 'src/HIDDEN_PATH.tsx');
  assert.doesNotMatch(result.prompt, /HIDDEN|78956789|authToken/);
  assert.match(result.prompt, /fn\(flag\)/);
  assert.match(result.prompt, /<identifier>/);
  assert.match(result.prompt, /<regex>/);
  assert.ok(result.lines.includes(8));
});

test('focus includes changed function and a distant direct caller, never an unrelated line', () => {
  const before = [
    'function profile(p: User) {',
    '  return p.name;',
    '}',
    ...Array(65).fill('void unrelatedMarker;'),
    'profile(user);',
  ].join('\n');
  const result = context(before.replace('p.name', 'p.nickname'), before);
  assert.match(result.prompt, /p.nickname/);
  assert.match(result.prompt, /profile\(user\)/);
  assert.ok(result.lines.includes(1));
  assert.equal(result.truncated, true);
  assert.ok(result.lines.length < 16);
});

test('large selections are bounded, marked incomplete and cannot cite omitted lines', () => {
  const large = Array.from(
    { length: 700 },
    (_, i) => 'export const field' + i + ' = user.profile.longDescriptivePropertyNameForInspection;',
  ).join('\n');
  const ctx = context(large, large.replaceAll('profile', 'account'));
  assert.ok(Buffer.byteLength(ctx.prompt) <= 8192);
  assert.ok(ctx.truncated && ctx.lines.length <= 70);
  assert.ok(ctx.lines.length > 0);
  const omitted = Array.from({ length: 700 }, (_, i) => i + 1).find((i) => !ctx.lines.includes(i))!;
  assert.throws(() =>
    parseResponse(
      JSON.stringify({ suggestions: [{ ...suggestion, line: omitted, evidence: 'user.profile' }] }),
      ctx,
    ),
  );
});

test('sensitive input, invalid syntax and review mismatches fail closed without leaking source', () => {
  for (const run of [
    () => context('const token="HIDDEN_SECRET_VALUE";'),
    () => context('let flag="HIDDEN"', 'const apiKey="HIDDEN_OLDER_VALUE";'),
    () => context('const x = ; // HIDDEN'),
    () => context('const x = true;', null, 'config/secrets.ts'),
    () => context('const x = true;', null, 'app.css'),
    () => context('/* HIDDEN */'),
    () => context('const x = true;', null, '../outside.ts'),
    () => prepareContext(sample, samplePolicy, { ...sampleReview, digest: 'HIDDEN' }, sample.files[0].path),
    () => prepareContext(sample, samplePolicy, sampleReview, 'missing.ts'),
  ])
    assert.throws(
      run,
      (e: unknown) =>
        e instanceof Error && e.message.startsWith('Context withheld') && !e.message.includes('HIDDEN'),
    );
});

test('valid responses keep the exact quote, deduplicate and permit no suggestions', () => {
  assert.equal(responseSchema.additionalProperties, false);
  assert.deepEqual(parseResponse(JSON.stringify({ suggestions: [suggestion, suggestion] }), sampleContext), [
    suggestion,
  ]);
  assert.deepEqual(parseResponse('{"suggestions":[]}', sampleContext), []);
});

test('malformed, deceptive, excessive or ungrounded model replies cannot become review suggestions', () => {
  const variants = [
    { ...suggestion, line: 2 },
    { ...suggestion, line: 999 },
    { ...suggestion, line: '3' },
    { ...suggestion, evidence: 'name: p.name };' },
    { ...suggestion, evidence: 'internal Note' },
    { ...suggestion, evidence: 'nternalNot' },
    { ...suggestion, evidence: 'doesNotExist' },
    { ...suggestion, title: '\u202Ereverse' },
    { ...suggestion, title: 'x'.repeat(121) },
    { ...suggestion, remediation: 'command:openSomething' },
    { ...suggestion, detail: 'https://example.invalid' },
    { ...suggestion, command: 'unsafe' },
  ];
  const raw = JSON.stringify({ suggestions: [suggestion] });
  for (const item of [
    ...variants.map((entry) => JSON.stringify({ suggestions: [entry] })),
    raw.replace('"line":3', '"line":4,"line":3'),
    JSON.stringify({ suggestions: Array(4).fill(suggestion) }),
    JSON.stringify({ suggestions: [], tools: [] }),
    'not JSON',
    ' '.repeat(17000) + '{"suggestions":[]}',
  ])
    assert.throws(() => parseResponse(item, sampleContext), /evidence checks/);
});
