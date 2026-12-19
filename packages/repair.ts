import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { Policy, Report, Snapshot, Validation } from './contracts';
import type { PublicReceipt } from './session';

export const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex');

export type ReviewedChange = {
  snapshot: Snapshot;
  policy: Policy;
  report: Report;
  demo: boolean;
};

export type Repair = Readonly<{
  path: string;
  original: string;
  candidate: string;
  offset: number;
  removed: string;
  digest: string;
  priorFindings: readonly string[];
}>;

// A result from a model or a webview is never an edit. Join the exact worker
// preview to a validated receipt and the original in-memory manifest.
export function planRepair(review: ReviewedChange, receipt: PublicReceipt, preview: Validation): Repair {
  const { snapshot, report, policy } = review;
  const finding = report.findings.find((f) => f.id === receipt.findingId);
  const sources = snapshot.files.filter((f) => f.path === finding?.path);
  const candidate = preview.proposed;
  if (
    review.demo ||
    !['file', 'changes'].includes(snapshot.mode) ||
    report.excluded.length ||
    snapshot.excluded.length ||
    report.digest !== snapshot.digest ||
    receipt.snapshotDigest !== snapshot.digest ||
    snapshot.digest !== fingerprint(JSON.stringify([snapshot.mode, snapshot.files, snapshot.excluded])) ||
    !finding?.fixable ||
    finding.rule !== 'privacy.public-fields' ||
    sources.length !== 1 ||
    receipt.status !== 'passed' ||
    receipt.before !== 'failed' ||
    receipt.after !== 'passed' ||
    receipt.cases !== 4 ||
    !/^[a-f0-9]{64}$/.test(receipt.environmentDigest) ||
    receipt.sourceDigest !== fingerprint(sources[0].after) ||
    receipt.policyDigest !== fingerprint(JSON.stringify(policy)) ||
    !preview.passed ||
    !preview.removal ||
    !candidate ||
    receipt.patchDigest !== fingerprint(candidate)
  ) {
    throw new Error('A complete working or file review and matching isolated validation are required.');
  }
  const { path, after: original } = sources[0];
  const { start: offset, end } = preview.removal;
  const length = end - offset;
  const removed = original.slice(offset, end);
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(end) ||
    offset < 0 ||
    end > original.length ||
    length <= 0 ||
    length > 12000 ||
    !/^[a-zA-Z0-9_$.,:\t \r\n]+$/.test(removed) ||
    original.slice(0, offset) + original.slice(end) !== candidate ||
    /[\p{Cc}\p{Cf}]/u.test(path) ||
    /(^|\/)\.{1,2}(\/|$)|[\\:]|^\//.test(path)
  ) {
    throw new Error('Only a single verified field removal can be applied.');
  }
  return Object.freeze({
    path,
    original,
    candidate,
    offset,
    removed,
    digest: receipt.patchDigest,
    priorFindings: Object.freeze(
      report.findings
        .filter((f) => f.path === path && f.id !== finding.id)
        .map((f) => f.id)
        .sort(),
    ),
  });
}

export function matchesRescan(repair: Repair, report: Report) {
  const ids = report.findings.map((f) => f.id).sort();
  return (
    !report.excluded.length &&
    ids.length === repair.priorFindings.length &&
    ids.every((id, i) => id === repair.priorFindings[i])
  );
}

type State = {
  document: object;
  version: number;
  text: string;
  dirty: boolean;
  ready: boolean;
};

// The native prompt and asynchronous recapture precede a single synchronous
// handoff to the editor. No reusable approval object crosses the UI boundary.
export class EditApproval {
  private used = false;
  private readonly deadline: number;
  constructor(
    private readonly initial: State,
    private readonly change: Repair,
    private readonly undo: boolean,
    private readonly now = () => performance.now(),
  ) {
    this.deadline = now() + 90_000;
    this.check(initial);
  }
  private check(state: State) {
    if (
      !state.ready ||
      state.document !== this.initial.document ||
      state.version !== this.initial.version ||
      state.dirty !== this.initial.dirty ||
      (!this.undo && state.dirty) ||
      state.text !== (this.undo ? this.change.candidate : this.change.original)
    )
      throw new Error('The file or editor changed. Review a saved file with Auto Save off.');
    if (this.now() >= this.deadline) throw new Error('Approval expired. Inspect the change again.');
  }
  async run(
    confirm: () => Promise<boolean>,
    refresh: () => Promise<void>,
    read: () => State,
    edit: (offset: number, length: number, text: string) => PromiseLike<boolean>,
  ) {
    if (this.used) throw new Error('This approval has already been used.');
    this.used = true;
    if (!(await confirm())) return false;
    this.check(read());
    await refresh();
    this.check(read());
    const { offset, removed } = this.change;
    if (!(await edit(offset, this.undo ? 0 : removed.length, this.undo ? removed : '')))
      throw new Error('VS Code declined the edit. Review the file again.');
    return true;
  }
}
