import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import variant from '@jitl/quickjs-singlefile-cjs-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import ts from 'typescript';
import type { Snapshot, Policy } from '../contracts';
import { review, validateFix } from '../review';
import { extractProjection, supportedContract, type Projection } from './projection';

type Outcome = 'passed' | 'failed' | 'unverified';
export interface Receipt {
  status: Outcome;
  reason: string;
  checks: string[];
  cases: number;
  before: Outcome;
  after: Outcome;
  snapshotDigest: string;
  findingId: string;
  sourceDigest: string;
  patchDigest: string;
  policyDigest: string;
  environmentDigest: string;
  scope: string;
  proposed?: string;
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const limits = { heapBytes: 4 * 1024 * 1024, stackBytes: 128 * 1024, milliseconds: 500 };
const environmentDigest = digest(
  JSON.stringify({
    runner: 'projection-v1',
    quickjs: 'quickjs-singlefile-cjs-release-sync@0.32.0',
    compiler: ts.version,
    limits,
  }),
);
const snapshotHash = (s: Snapshot) => digest(JSON.stringify([s.mode, s.files, s.excluded]));
type RecordInput = Record<string, string | number | boolean | null>;

// No user-supplied fixture values, test files or runtime configuration.
function fixtures(keys: string[]): RecordInput[] {
  const values = (i: number) => ['sample_' + i, i + 19, [null, false, '', 0][i % 4], '雪 🌿 ' + i];
  return [0, 1, 2, 3].map((n) => Object.fromEntries(keys.map((k, i) => [k, values(i)[n]])));
}

// This function is private. Only pass output from the independent structural gate.
// The tests can compare untrusted data, but cannot grant capabilities to the guest.
async function evaluate(projection: Projection, inputs: RecordInput[]): Promise<unknown> {
  const module = await newQuickJSWASMModuleFromVariant(variant);
  const runtime = module.newRuntime();
  try {
    runtime.setMemoryLimit(limits.heapBytes);
    runtime.setMaxStackSize(limits.stackBytes);
    const end = performance.now() + limits.milliseconds;
    runtime.setInterruptHandler(() => performance.now() >= end);
    // QuickJS needs the Eval intrinsic to compile a script. Remove the global
    // dynamic-code entry points before the projection is reached. Install no
    // module loader, host functions, process, timers, I/O or network interfaces.
    const context = runtime.newContext({ intrinsics: { BaseObjects: true, JSON: true, Eval: true } });
    try {
      const script = [
        '"use strict";',
        'delete globalThis.eval; delete globalThis.Function;',
        projection.script,
        'JSON.stringify(' + JSON.stringify(inputs) + '.map(x=>project(Object.freeze(x))))',
      ].join('\n');
      const result = context.evalCode(script, 'projection.js', { type: 'global' });
      if (result.error) {
        result.error.dispose();
        throw new Error('Guest did not complete.');
      }
      try {
        if (performance.now() >= end || context.typeof(result.value) !== 'string')
          throw new Error('Missing guest output.');
        const data = context.getString(result.value);
        if (data.length > 32768) throw new Error('Oversized guest output.');
        return JSON.parse(data);
      } finally {
        result.value.dispose();
      }
    } finally {
      context.dispose();
    }
  } finally {
    runtime.dispose();
  }
}

function matches(output: unknown, inputs: RecordInput[], fields: string[]): boolean {
  return (
    Array.isArray(output) &&
    output.length === inputs.length &&
    inputs.every((input, i) => {
      const item = output[i];
      return (
        item !== null &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        Object.keys(item).length === fields.length &&
        fields.every((f) => Object.hasOwn(item, f) && item[f] === input[f])
      );
    })
  );
}

/**
 * Both versions are derived from a single immutable review, never supplied
 * scripts. The negative control must reproduce the actual extra field. These
 * checks apply to the selected projection on plain objects, not its callers.
 */
export async function validateIsolated(
  snapshot: Snapshot,
  policy: Policy,
  findingId: string,
): Promise<Receipt> {
  const receipt: Receipt = {
    status: 'unverified',
    reason: 'The review identity could not be verified.',
    checks: [],
    cases: 0,
    before: 'unverified',
    after: 'unverified',
    snapshotDigest: snapshot.digest,
    findingId,
    sourceDigest: '',
    patchDigest: '',
    policyDigest: digest(JSON.stringify(policy)),
    environmentDigest,
    scope: 'One public field projection on synthetic plain objects. No callers or project tests ran.',
  };
  const stop = (reason: string): Receipt => ({ ...receipt, reason });
  try {
    if (snapshotHash(snapshot) !== snapshot.digest || !/^[a-f0-9]{64}$/.test(findingId)) return receipt;
    const report = review(snapshot, policy);
    const finding = report.findings.find((f) => f.id === findingId);
    if (!finding || !finding.fixable || finding.rule !== 'privacy.public-fields')
      return stop('No supported repair matches the selected finding.');
    const sources = snapshot.files.filter((f) => f.path === finding.path);
    const contracts = policy.contracts.filter((c) => c.path === finding.path);
    if (sources.length !== 1 || contracts.length !== 1 || !supportedContract(contracts[0]))
      return stop('Validation requires one unambiguous public field contract for this file.');
    const original = sources[0].after;
    const contract = contracts[0];
    receipt.sourceDigest = digest(original);
    const candidate = validateFix(snapshot, policy, findingId);
    if (!candidate.passed || !candidate.proposed) return stop('Static revalidation did not complete.');
    receipt.patchDigest = digest(candidate.proposed);
    receipt.checks.push(...candidate.checks);
    const before = extractProjection(original, contract);
    const after = extractProjection(candidate.proposed, contract);
    if (!before || !after) return stop('Only direct one-argument field projections can run in isolation.');
    const allowed = contract.allowed.slice();
    const extras = before.keys.filter((k) => !allowed.includes(k));
    if (
      extras.length !== 1 ||
      before.keys.length !== allowed.length + 1 ||
      !allowed.every((k) => before.keys.includes(k)) ||
      after.keys.length !== allowed.length ||
      !allowed.every((k) => after.keys.includes(k))
    )
      return stop('The proposal does not remove exactly one surplus field.');
    receipt.checks.push('Original and proposed projections passed structural checks');
    const inputs = fixtures(before.keys);
    const negative = await evaluate(before, inputs);
    if (!matches(negative, inputs, before.keys))
      return stop('Could not reproduce the original contract violation.');
    receipt.before = 'failed';
    receipt.checks.push('Original returned the extra field in all fixture cases');
    const positive = await evaluate(after, inputs);
    if (
      snapshotHash(snapshot) !== receipt.snapshotDigest ||
      digest(JSON.stringify(policy)) !== receipt.policyDigest
    )
      return stop('The source or policy changed during validation.');
    receipt.cases = inputs.length;
    if (!matches(positive, inputs, allowed)) {
      return {
        ...receipt,
        after: 'failed',
        status: 'failed',
        reason: 'The proposal did not preserve all approved keys and values.',
      };
    }
    receipt.checks.push('Candidate returned exactly the approved fields and preserved their values');
    return {
      ...receipt,
      after: 'passed',
      status: 'passed',
      reason: 'All synthetic field checks passed.',
      proposed: candidate.proposed,
    };
  } catch {
    // Exceptions can include source fragments or runtime internals. Never expose them.
    return stop('The isolated runner did not complete. No validation result is available.');
  }
}
