import test from 'node:test';
import assert from 'node:assert/strict';
import { ReviewSession } from '../packages/session';
import { sample, samplePolicy } from '../packages/review/sample';
import { review } from '../packages/review';
import { validateIsolated } from '../packages/validation';
import { prepareContext, parseResponse } from '../packages/context';

const report = review(sample, samplePolicy);
const findingId = report.findings[0].id;
const file = sample.files[0].path;
const context = prepareContext(sample, samplePolicy, report, file);
const model = 'fixture:1';
function draft() {
  return {
    file,
    model,
    context,
    request: { model, modelDigest: 'abc', body: context.prompt, digest: 'approval' },
  };
}
const response = JSON.stringify({
  suggestions: [
    {
      line: 3,
      title: 'Unexpected field',
      detail: 'The return includes a support field.',
      evidence: 'internalNote: p.internalNote',
      remediation: 'Check the approved response fields.',
    },
  ],
});
const accept = async () => true;
async function setup() {
  let now = 0,
    ok = true,
    calls = 0;
  const session = new ReviewSession(
    sample.digest,
    () => {},
    async () => ok,
    () => now,
  );
  await session.prepare(async () => draft());
  const token = session.view().plan!.token;
  const send = async () => {
    calls++;
    return response;
  };
  return {
    session,
    token,
    send,
    get count() {
      return calls;
    },
    expire: () => {
      now += 300000;
    },
    stale: () => {
      ok = false;
    },
  };
}
test('a changed import cancels approval before sending or discards an in-flight response', async () => {
  for (const edit of ['before', 'during']) {
    const f = await setup();
    let current = true;
    await f.session.prepare(async () => ({
      ...draft(),
      context: { ...context, relatedFiles: ['lib.ts'] },
      recheck: async () => current,
    }));
    const plan = f.session.view().plan!;
    assert.deepEqual(plan.relatedFiles, ['lib.ts']);
    await assert.rejects(
      f.session.approve(
        plan.token,
        async () => {
          current = edit !== 'before';
          return true;
        },
        async () => {
          current = false;
          return f.send();
        },
        parseResponse,
      ),
      /changed/,
    );
    assert.equal(f.count, edit === 'before' ? 0 : 1);
    assert.equal(f.session.view().advisory, undefined);
    f.session.close();
  }
});

test('one exact preview receives advisory suggestions only after separate consent', async () => {
  const f = await setup();
  assert.equal(f.count, 0);
  await f.session.approve(
    f.token,
    async (plan) => {
      assert.equal(plan.body, context.prompt);
      assert.equal(plan.file, file);
      return true;
    },
    f.send,
    parseResponse,
  );
  assert.equal(f.count, 1);
  assert.equal(f.session.view().advisory?.suggestions[0].line, 3);
  assert.equal(f.session.view().plan, undefined);
  await assert.rejects(f.session.approve(f.token, accept, f.send, parseResponse));
  f.session.close();
  assert.equal(f.session.view().advisory, undefined);
});
test('denied, stale, expired and mismatched approvals cannot send context', async () => {
  const f = await setup();
  await assert.rejects(f.session.approve('wrong', accept, f.send, parseResponse));
  await f.session.approve(f.token, async () => false, f.send, parseResponse);
  assert.equal(f.count, 0);
  for (const key of ['stale', 'expire'] as const) {
    const g = await setup();
    await assert.rejects(
      g.session.approve(
        g.token,
        async () => {
          g[key]();
          return true;
        },
        g.send,
        parseResponse,
      ),
    );
    assert.equal(g.count, 0);
    assert.equal(g.session.view().plan, undefined);
  }
});
test('ignore concurrent or late responses after edits, cancellation or disposal', async () => {
  for (const change of ['edit', 'cancel', 'close'] as const) {
    const f = await setup();
    await assert.rejects(
      f.session.approve(
        f.token,
        accept,
        async () => {
          await assert.rejects(f.session.prepare(async () => draft()));
          if (change === 'edit') f.stale();
          else f.session[change]();
          return response;
        },
        parseResponse,
      ),
    );
    assert.equal(f.session.view().advisory, undefined);
  }
});
test('a malformed or unsupported answer never becomes an advisory', async () => {
  const f = await setup();
  await assert.rejects(
    f.session.approve(
      f.token,
      accept,
      async () => response.replace('internalNote: p.internalNote', 'inventedPath'),
      parseResponse,
    ),
  );
  assert.equal(f.session.view().advisory, undefined);
});
test('validation gates execution and strips candidate source from the public receipt', async () => {
  const f = await setup();
  let ran = false;
  const result = await validateIsolated(sample, samplePolicy, findingId);
  const execute = async () => {
    ran = true;
    return result;
  };
  await f.session.validate(findingId, async () => false, execute);
  assert.equal(ran, false);
  const receipt = await f.session.validate(findingId, accept, execute);
  assert.equal(receipt?.status, 'passed', receipt?.reason);
  assert.equal('proposed' in receipt!, false);
  assert.doesNotMatch(JSON.stringify(f.session.view()), /publicProfile|internalNote/);
  for (const wrong of [
    { patchDigest: 'x' },
    { snapshotDigest: 'x' },
    { findingId: 'x' },
    { cases: 0 },
    { proposed: 'different' },
  ]) {
    await assert.rejects(f.session.validate(findingId, accept, async () => ({ ...result, ...wrong })));
    assert.deepEqual(f.session.view().receipts, []);
  }
  await assert.rejects(
    f.session.validate(findingId, accept, async () => {
      f.stale();
      return result;
    }),
  );
  assert.deepEqual(f.session.view().receipts, []);
});
