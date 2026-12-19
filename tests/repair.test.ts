import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sample, samplePolicy as policy } from '../packages/review/sample';
import { review, validateFix } from '../packages/review';
import { validateIsolated } from '../packages/validation';
import { EditApproval, fingerprint, matchesRescan, planRepair } from '../packages/repair';

async function setup() {
  const report = review(sample, policy);
  const id = report.findings[0].id;
  const input = { snapshot: sample, policy, report, demo: false };
  const { proposed, ...receipt } = await validateIsolated(sample, policy, id);
  const preview = validateFix(sample, policy, id);
  const change = planRepair(input, receipt, preview);
  assert.equal(change.candidate, proposed);
  const state = { document: {}, version: 1, text: change.original, dirty: false, ready: true };
  return { input, receipt, preview, change, state };
}

const yes = async () => true;
const refresh = async () => {};
test('preserves parser boundaries for a shared field prefix, Unicode and CRLF', async () => {
  const snapshot = structuredClone(sample);
  snapshot.files[0].after =
    '// 🏷\r\nfunction publicProfile(p: Profile) {\r\n  return { idPrivate: p.idPrivate,\r\n    id: p.id, name: p.name };\r\n}';
  snapshot.digest = fingerprint(JSON.stringify([snapshot.mode, snapshot.files, snapshot.excluded]));
  const report = review(snapshot, policy);
  const id = report.findings[0].id;
  const receipt = await validateIsolated(snapshot, policy, id);
  const fix = planRepair(
    { snapshot, report, policy, demo: false },
    receipt,
    validateFix(snapshot, policy, id),
  );
  assert.equal(fix.removed, 'idPrivate: p.idPrivate,\r\n    ');
  assert.equal(fix.offset, fix.original.indexOf('idPrivate'));
  assert.equal(fix.candidate, fix.original.replace(fix.removed, ''));
});

test('a verified repair removes just the surplus field and has an exact inverse', async () => {
  const { change, state, input } = await setup();
  const read = () => ({ ...state });
  const edit = async (at: number, len: number, text: string) => {
    state.text = state.text.slice(0, at) + text + state.text.slice(at + len);
    state.version++;
    state.dirty = true;
    return true;
  };
  const grant = new EditApproval(read(), change, false);
  assert.ok(await grant.run(yes, refresh, read, edit));
  assert.equal(state.text, change.candidate);
  assert.equal(state.text, sample.files[0].before);
  await assert.rejects(grant.run(yes, refresh, read, edit), /already/);
  assert.ok(await new EditApproval(read(), change, true).run(yes, refresh, read, edit));
  assert.equal(state.text, change.original);
  assert.equal(state.version, 3);
  assert.ok(!matchesRescan(change, input.report));
  assert.ok(matchesRescan(change, { ...input.report, findings: [] }));
  assert.ok(
    !matchesRescan(change, { ...input.report, findings: [], excluded: [{ path: '*', reason: 'gap' }] }),
  );
});

test('reject mismatched review, policy, candidate and incomplete validation', async () => {
  const { input, receipt, preview } = await setup();
  for (const invalid of [
    { snapshotDigest: '0' },
    { policyDigest: '0' },
    { sourceDigest: '0' },
    { patchDigest: '0' },
    { findingId: '0' },
    { environmentDigest: '' },
    { cases: 3 },
    { status: 'failed' as const },
    { before: 'passed' as const },
    { after: 'unverified' as const },
  ])
    assert.throws(() => planRepair(input, { ...receipt, ...invalid }, preview));
  assert.throws(() => planRepair({ ...input, demo: true }, receipt, preview));
  assert.throws(() => planRepair({ ...input, snapshot: { ...sample, mode: 'staged' } }, receipt, preview));
  assert.throws(() => planRepair({ ...input, policy: { contracts: [] } }, receipt, preview));
  assert.throws(() =>
    planRepair(
      { ...input, report: { ...input.report, excluded: [{ path: '*', reason: 'gap' }] } },
      receipt,
      preview,
    ),
  );
  assert.throws(() => planRepair(input, receipt, { ...preview, passed: false }));
  assert.throws(() => planRepair(input, receipt, { ...preview, removal: undefined }));
  assert.throws(() => planRepair(input, receipt, { ...preview, removal: { start: 1, end: 5 } }));
  const proposed = preview.proposed + '// unexpected edit';
  assert.throws(() =>
    planRepair(input, { ...receipt, patchDigest: fingerprint(proposed) }, { ...preview, proposed }),
  );
});

test('reject dirty, unavailable or wrong-version editors before applying or undoing', async () => {
  const { change, state } = await setup();
  assert.throws(() => new EditApproval({ ...state, dirty: true }, change, false));
  assert.throws(() => new EditApproval({ ...state, ready: false }, change, false));
  assert.throws(() => new EditApproval(state, change, true));
  let writes = 0;
  const write = async () => {
    writes++;
    return true;
  };
  // Deterministic interleavings at both awaits, including an edit-and-revert
  // with identical text, a closed/reopened document and a configuration change.
  for (const undo of [false, true]) {
    const initial = { ...state, text: undo ? change.candidate : change.original, dirty: undo };
    for (const when of ['prompt', 'recapture']) {
      for (const delta of [
        { document: {} },
        { text: 'something else' },
        { dirty: !undo },
        { ready: false },
        { version: 3 },
      ]) {
        for (let version = 1; version <= 50; version++) {
          let current = { ...initial, version: version + 4 };
          const grant = new EditApproval(current, change, undo);
          const interrupt = () => {
            current = { ...current, ...delta };
          };
          await assert.rejects(
            grant.run(
              async () => {
                if (when === 'prompt') interrupt();
                return true;
              },
              async () => {
                if (when === 'recapture') interrupt();
              },
              () => current,
              write,
            ),
            /changed/,
          );
        }
      }
    }
  }
  assert.equal(writes, 0);
});

test('denial, timeout, re-entry, recapture failure and editor rejection consume approval', async () => {
  const { change, state } = await setup();
  const read = () => state;
  let clock = 0,
    writes = 0;
  const grant = () => new EditApproval(state, change, false, () => clock);
  const write = async () => {
    writes++;
    return false;
  };
  const denied = grant();
  assert.equal(await denied.run(async () => false, refresh, read, write), false);
  await assert.rejects(denied.run(yes, refresh, read, write), /already/);
  await assert.rejects(
    grant().run(
      yes,
      async () => {
        clock += 90000;
      },
      read,
      write,
    ),
    /expired/,
  );
  await assert.rejects(
    grant().run(
      yes,
      async () => {
        throw new Error('manifest');
      },
      read,
      write,
    ),
    /manifest/,
  );
  assert.equal(writes, 0);
  const current = grant();
  const pending = current.run(yes, refresh, read, write);
  await assert.rejects(current.run(yes, refresh, read, write), /already/);
  await assert.rejects(pending, /declined/);
  assert.equal(writes, 1);
});
