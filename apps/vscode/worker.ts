import { workerData, parentPort } from 'node:worker_threads';
import type { Policy, Snapshot } from '../../packages/contracts';
import { review, validateFix } from '../../packages/review';
import { prepareContext, relatedCandidates } from '../../packages/context';
import { dependencyReport } from '../../packages/advisories';
import { validateIsolated } from '../../packages/validation';
import type { Job } from './jobs';

const { snapshot, policy, job } = workerData as { snapshot: Snapshot; policy: Policy; job: Job };
async function run() {
  switch (job.kind) {
    case 'dependencies':
      return dependencyReport(snapshot, job.catalog);
    case 'imports':
      return relatedCandidates(snapshot, job.file);
    case 'review':
      return review(snapshot, policy);
    case 'preview':
      return validateFix(snapshot, policy, job.id);
    case 'context':
      return prepareContext(snapshot, policy, job.report, job.file, job.includeRelated);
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
