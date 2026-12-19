import { Worker } from 'node:worker_threads';
import type { Policy, Snapshot, Report, Validation } from '../../packages/contracts';
import type { ReviewContext } from '../../packages/context/response';
import type { Receipt } from '../../packages/validation';

export type Job =
  | { kind: 'dependencies'; catalog?: string }
  | { kind: 'imports'; file: string }
  | { kind: 'review' }
  | { kind: 'preview'; id: string }
  | { kind: 'validate'; id: string }
  | { kind: 'context'; file: string; report: Report; includeRelated?: boolean };

type JobResult<J extends Job> = J['kind'] extends 'imports'
  ? string[]
  : J['kind'] extends 'review' | 'dependencies'
    ? Report
    : J['kind'] extends 'context'
      ? ReviewContext
      : J['kind'] extends 'validate'
        ? Receipt
        : Validation;

export function executeJob<J extends Job>(
  file: string,
  snapshot: Snapshot,
  policy: Policy,
  signal: AbortSignal,
  job: J,
) {
  signal.throwIfAborted();
  return new Promise<JobResult<J>>((resolve, reject) => {
    const worker = new Worker(file, {
      workerData: { snapshot, policy, job },
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: 256, stackSizeMb: 5 },
      execArgv: [],
    });
    let done = false;
    function finish(err?: Error, value?: JobResult<J>) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      void worker.terminate();
      if (err) reject(err);
      else resolve(value!);
    }
    const abort = () => finish(new DOMException('Cancelled', 'AbortError'));
    const timer = setTimeout(
      () => finish(new Error('Review worker timed out. Try a smaller scope.')),
      job.kind === 'validate' ? 15000 : 30000,
    );
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', (m) => {
      if (m.ok === true) finish(undefined, m.value);
      else
        finish(
          new Error(
            job.kind === 'context'
              ? 'Context withheld. Check for sensitive content, syntax errors or unsupported changes.'
              : 'Worker checks did not complete. The result is unverified.',
          ),
        );
    });
    worker.once('error', () => finish(new Error('Review worker failed. The result is unverified.')));
    worker.once('exit', () => finish(new Error('Review worker stopped. The result is unverified.')));
  });
}
