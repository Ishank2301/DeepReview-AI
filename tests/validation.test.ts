import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import variant from '@jitl/quickjs-singlefile-cjs-release-sync';
import type { Snapshot, Policy } from '../packages/contracts';
import { review, validateFix } from '../packages/review';
import { sample, samplePolicy } from '../packages/review/sample';
import { validateIsolated } from '../packages/validation';
import { extractProjection } from '../packages/validation/projection';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const contract = samplePolicy.contracts[0];
const fixture = (after: string): Snapshot => {
  const files = [{ ...sample.files[0], after }];
  return { ...sample, files, digest: sha(JSON.stringify([sample.mode, files, []])) };
};
function find(s: Snapshot, p: Policy = samplePolicy) {
  const f = review(s, p).findings.find((f) => f.rule === 'privacy.public-fields');
  assert.ok(f);
  return f;
}

test('isolated sample reproduces the original extra field, preserves values, binds the exact patch', async (t) => {
  const loader = t.mock.method(variant, 'importModuleLoader');
  const saved = structuredClone(sample);
  const f = find(sample);
  const receipt = await validateIsolated(sample, samplePolicy, f.id);
  assert.equal(loader.mock.callCount(), 2, 'expected a new WASM module for each version');
  assert.equal(receipt.status, 'passed');
  assert.equal(receipt.before, 'failed');
  assert.equal(receipt.after, 'passed');
  assert.equal(receipt.cases, 4);
  assert.equal(receipt.proposed, sample.files[0].before);
  assert.equal(receipt.proposed, validateFix(sample, samplePolicy, f.id).proposed);
  assert.equal(receipt.patchDigest, sha(receipt.proposed!));
  assert.equal(receipt.snapshotDigest, sample.digest);
  assert.equal(receipt.sourceDigest, sha(sample.files[0].after));
  assert.equal(receipt.findingId, f.id);
  assert.equal(receipt.policyDigest, sha(JSON.stringify(samplePolicy)));
  assert.match(receipt.environmentDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(sample, saved);
});

test('only the selected projection is compiled, independent of imports or top-level work', async () => {
  const code = [
    'import { unrelated } from "./missing";',
    'throw new Error("unrelated-module-marker");',
    'export const publicProfile = (x: Type) => ({extra:x.extra, id:x.id, name:x.name,});',
  ].join('\n');
  const projection = extractProjection(code, contract);
  assert.ok(projection);
  assert.doesNotMatch(projection.script, /unrelated|missing|Error|Type/);
  const s = fixture(code);
  const r = await validateIsolated(s, samplePolicy, find(s).id);
  assert.equal(r.status, 'passed');
  const { proposed, ...publicReceipt } = r;
  assert.doesNotMatch(JSON.stringify(publicReceipt), /unrelated-module-marker|missing|profile\.ts/);
  assert.match(proposed!, /unrelated-module-marker/);
});

test('requires exact review identity and a supported contract before initializing a guest', async (t) => {
  const loader = t.mock.method(variant, 'importModuleLoader');
  const id = find(sample).id;
  const changed = structuredClone(sample);
  changed.files[0].after += '\n';
  const attempts: [Snapshot, Policy, string][] = [
    [changed, samplePolicy, id],
    [sample, samplePolicy, '0'.repeat(64)],
    [sample, { contracts: [] }, id],
    [sample, { contracts: [contract, contract] }, id],
    [sample, { contracts: [{ ...contract, allowed: ['name', 'id', 'internalNote'] }] }, id],
  ];
  for (const [s, p, k] of attempts) {
    const r = await validateIsolated(s, p, k);
    assert.equal(r.status, 'unverified');
    assert.equal(r.cases, 0);
    assert.equal(r.proposed, undefined);
  }
  assert.equal(loader.mock.callCount(), 0);
});

test('the runtime gate is stricter than a syntactically previewable patch', async (t) => {
  const loader = t.mock.method(variant, 'importModuleLoader');
  const cases = [
    'async function publicProfile(p){ return {id:p.id,name:p.name,x:p.x} }',
    'function* publicProfile(p){ return {id:p.id,name:p.name,x:p.x} }',
    'function publicProfile(p = makeInput()){ return {id:p.id,name:p.name,x:p.x} }',
    'let publicProfile = p=>({id:p.id,name:p.name,x:p.x})',
    'const publicProfile = p=>({id:p.id,name:p.name,x:external.x})',
    'const publicProfile = p=>({id:p.id,name:p.name,x:p.y})',
    'const publicProfile = p=>({id:p.id,name:p.name,x:p?.x})',
    'const publicProfile = p=>({id:p.id,name:p.name,x})',
    'const publicProfile = p=>({id:p.id,name:p.name,constructor:p.constructor})',
    'const publicProfile = (p,extra)=>({id:p.id,name:p.name,extra:extra.extra})',
  ];
  for (const code of cases) {
    const s = fixture(code);
    const f = find(s);
    assert.equal(f.fixable, true, code);
    const r = await validateIsolated(s, samplePolicy, f.id);
    assert.equal(r.status, 'unverified', code);
    assert.equal(r.proposed, undefined);
  }
  assert.equal(loader.mock.callCount(), 0);
});

test('reject dynamic or ambiguous expressions at the extraction boundary', () => {
  for (const source of [
    'const publicProfile = p=>({...p,id:p.id,name:p.name})',
    'const publicProfile = p=>({get id(){return p.id},name:p.name})',
    'const publicProfile = p=>({[key]:p.id,name:p.name})',
    'const publicProfile = p=>({id:p.id,id:p.id,name:p.name})',
    'const publicProfile = p=>({id:compute(p),name:p.name})',
    'const publicProfile = p=>({id:p.id,name:p.name,__proto__:p.__proto__})',
    'function publicProfile(p){ log(); return {id:p.id,name:p.name} }',
    'function publicProfile(p){return {id:p.id}} function publicProfile(p){return {name:p.name}}',
  ])
    assert.equal(extractProjection(source, contract), undefined, source);
});

test('a changed policy or source while the WASM runtime starts cannot produce a pass', async () => {
  for (const target of ['policy', 'source']) {
    const s = structuredClone(sample),
      p = structuredClone(samplePolicy);
    const run = validateIsolated(s, p, find(s, p).id);
    if (target === 'policy') p.contracts[0].allowed.push('extra');
    else s.files[0].after += '\n';
    const r = await run;
    assert.equal(r.status, 'unverified');
    assert.equal(r.proposed, undefined);
  }
});

test('WASM initialization failure is explicit and never exposes internal diagnostics', async (t) => {
  t.mock.method(variant, 'importModuleLoader', () => {
    throw new Error('private-diagnostic-marker');
  });
  const r = await validateIsolated(sample, samplePolicy, find(sample).id);
  assert.equal(r.status, 'unverified');
  assert.equal(r.after, 'unverified');
  assert.equal(r.proposed, undefined);
  assert.doesNotMatch(JSON.stringify(r), /private-diagnostic-marker/);
});
