import { createHash, randomUUID } from 'node:crypto';
import type { ReviewContext, Suggestion } from '../context/response';
import type { PreparedRequest } from '../provider';
import type { Receipt } from '../validation';

export type Advisory = {
  file: string;
  model: string;
  truncated: boolean;
  suggestions: Suggestion[];
  relatedFiles?: string[];
};
export type PublicReceipt = Omit<Receipt, 'proposed'>;
type Draft = {
  recheck?: (signal: AbortSignal) => Promise<boolean>;
  file: string;
  model: string;
  context: ReviewContext;
  request: PreparedRequest;
  token: string;
  expires: number;
};
type Plan = {
  relatedFiles?: string[];
  file: string;
  model: string;
  truncated: boolean;
  body: string;
  token: string;
  digest: string;
  lines: number;
};
type Task = 'Preparing local context' | 'Reviewing with Ollama' | 'Validating isolated copies';

// Single-flight state scoped to one frozen review. Only view() is sent to the sidebar.
export class ReviewSession {
  private active?: { controller: AbortController; task: Task };
  private draft?: Draft;
  private expiry?: NodeJS.Timeout;
  private closed = false;
  private advisory?: Advisory;
  private receipts = new Map<string, PublicReceipt>();

  constructor(
    readonly digest: string,
    private readonly update: () => void,
    private readonly fresh: (signal: AbortSignal) => Promise<boolean>,
    private readonly now = Date.now,
  ) {}

  view() {
    const d = this.draft;
    const plan: Plan | undefined =
      d && d.expires > this.now()
        ? {
            file: d.file,
            model: d.model,
            truncated: d.context.truncated,
            body: d.request.body,
            token: d.token,
            digest: d.request.digest,
            lines: d.context.lines.length,
            relatedFiles: d.context.relatedFiles,
          }
        : undefined;
    return { task: this.active?.task, plan, advisory: this.advisory, receipts: [...this.receipts.values()] };
  }
  private erase() {
    clearTimeout(this.expiry);
    this.draft = undefined;
  }
  cancel() {
    this.erase();
    this.active?.controller.abort();
    this.active = undefined;
    if (!this.closed) this.update();
  }
  close() {
    this.closed = true;
    this.cancel();
    this.receipts.clear();
    this.advisory = undefined;
  }
  private async check(signal: AbortSignal, recheck?: Draft['recheck']) {
    signal.throwIfAborted();
    const ok = (await this.fresh(signal)) && (!recheck || (await recheck(signal)));
    signal.throwIfAborted();
    if (!ok || this.closed) throw new Error('The review changed. Review it again before continuing.');
  }
  private async use<T>(task: Task, work: (signal: AbortSignal) => Promise<T>) {
    if (this.active || this.closed) throw new Error('Finish or cancel the current review task first.');
    const controller = new AbortController();
    this.active = { controller, task };
    this.update();
    try {
      return await work(controller.signal);
    } catch (err) {
      if (controller.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      throw err;
    } finally {
      if (this.active?.controller === controller) {
        this.active = undefined;
        this.update();
      }
    }
  }
  async prepare(create: (signal: AbortSignal) => Promise<Omit<Draft, 'expires' | 'token'> | undefined>) {
    return this.use('Preparing local context', async (signal) => {
      this.erase();
      this.advisory = undefined;
      const draft = await create(signal);
      if (!draft) return;
      await this.check(signal, draft.recheck);
      this.draft = { ...draft, token: randomUUID(), expires: this.now() + 4 * 60_000 };
      this.expiry = setTimeout(() => {
        this.erase();
        this.update();
      }, 4 * 60_000);
      this.expiry.unref();
    });
  }
  async approve(
    token: string,
    consent: (plan: Plan) => Promise<boolean>,
    send: (r: PreparedRequest, digest: string, s: AbortSignal) => Promise<string>,
    parse: (text: string, c: ReviewContext) => Suggestion[],
  ) {
    const draft = this.draft;
    const preview = this.view().plan;
    if (!draft || !preview || token !== draft.token)
      throw new Error('The request expired or changed. Prepare it again.');
    if (this.active || this.closed) throw new Error('Finish or cancel the current review task first.');
    this.erase();
    return this.use('Reviewing with Ollama', async (signal) => {
      if (!(await consent(preview))) return;
      await this.check(signal, draft.recheck);
      if (
        this.now() >= draft.expires ||
        draft.request.body !== preview.body ||
        draft.request.digest !== preview.digest
      )
        throw new Error('The request expired or changed. Prepare it again.');
      const text = await send(draft.request, preview.digest, signal);
      await this.check(signal, draft.recheck);
      const suggestions = parse(text, draft.context);
      this.advisory = {
        file: draft.file,
        model: draft.model,
        relatedFiles: draft.context.relatedFiles,
        truncated: draft.context.truncated,
        suggestions,
      };
    });
  }
  async validate(
    id: string,
    confirm: () => Promise<boolean>,
    execute: (signal: AbortSignal) => Promise<Receipt>,
  ): Promise<PublicReceipt | undefined> {
    return this.use('Validating isolated copies', async (signal) => {
      this.erase();
      this.receipts.delete(id);
      if (!(await confirm())) return;
      await this.check(signal);
      const { proposed, ...receipt } = await execute(signal);
      await this.check(signal);
      if (receipt.snapshotDigest !== this.digest || receipt.findingId !== id)
        throw new Error('Validation does not match the active change.');
      if (
        receipt.status === 'passed' &&
        (!proposed ||
          receipt.cases < 1 ||
          receipt.after !== 'passed' ||
          receipt.before !== 'failed' ||
          receipt.patchDigest !== createHash('sha256').update(proposed).digest('hex'))
      ) {
        throw new Error('The proposed change could not be verified.');
      }
      this.receipts.set(id, receipt);
      return structuredClone(receipt);
    });
  }
}
