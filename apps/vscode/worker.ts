import { workerData, parentPort } from 'node:worker_threads';
import type { Policy, Snapshot } from '../../packages/contracts';
import { review, validateFix } from '../../packages/review';
import { prepareContext } from '../../packages/context';
import { validateIsolated } from '../../packages/validation';
import type { Job } from './jobs';

const { snapshot, policy, job } = workerData as { snapshot: Snapshot; policy: Policy; job: Job };
async function run() {
  switch (job.kind) {
    case 'review':
      return review(snapshot, policy);
    case 'preview':
      return validateFix(snapshot, policy, job.id);
    case 'context':
      return prepareContext(snapshot, policy, job.report, job.file);
    case 'validate':
      return validateIsolated(snapshot, policy, job.id);
    default:
      throw new Error('Unknown review job');
  }
}
void run().then(
  (value) => parentPort!.postMessage({ ok: true, value }),
  () => parentPort!.postMessage({ ok: false }),
);
