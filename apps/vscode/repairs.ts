import * as v from 'vscode';
import { capture } from '../../packages/snapshot';
import {
  EditApproval,
  matchesRescan,
  planRepair,
  type Repair,
  type ReviewedChange,
} from '../../packages/repair';
import type { PublicReceipt } from '../../packages/session';
import { executeJob } from './jobs';

type RecordOfEdit = {
  root: v.Uri;
  doc: v.TextDocument;
  version: number;
  change: Repair;
  result: 'checking' | 'passed' | 'unverified' | 'changed';
  saved: boolean;
};

type Dialog = (title: string, detail: string, action: string) => PromiseLike<string | undefined>;
const nativeDialog: Dialog = (title, detail, action) =>
  v.window.showWarningMessage(title, { modal: true, detail }, action);

async function disk(root: v.Uri, path: string, expected: string) {
  const current = await capture(root.fsPath, { mode: 'file', file: path });
  if (current.files.length !== 1 || current.files[0].after !== expected)
    throw new Error('The file on disk changed or could not be verified. No edit was made.');
}

function unchanged(record: RecordOfEdit) {
  return (
    !record.doc.isClosed &&
    record.doc.version === record.version &&
    record.doc.getText() === record.change.candidate
  );
}

export class EditorRepairs {
  private last?: RecordOfEdit;
  private generation = 0;
  private task?: string;

  constructor(
    private readonly worker: string,
    private readonly root: () => v.Uri,
    private readonly virtual: (path: string, text: string) => v.Uri,
    private readonly update: () => void,
    private readonly dialog: Dialog = nativeDialog,
  ) {}

  get busy() {
    return !!this.task;
  }
  view() {
    const r = this.last;
    return {
      task: this.task,
      last: r && { path: r.change.path, digest: r.change.digest, saved: r.saved, result: r.result },
    };
  }

  forget(notify = true) {
    this.generation++;
    this.last = undefined;
    if (notify) this.update();
  }
  closed(doc: v.TextDocument) {
    if (this.last?.doc === doc) this.forget();
  }
  changed(doc: v.TextDocument) {
    const r = this.last;
    if (r && r.doc === doc && !unchanged(r)) {
      r.result = 'changed';
      r.saved = false;
      this.update();
    }
  }
  async saved(doc: v.TextDocument) {
    const r = this.last;
    if (!r || r.doc !== doc || r.result === 'changed') return;
    try {
      await disk(r.root, r.change.path, r.change.candidate);
      if (r !== this.last) return;
      if (!unchanged(r)) throw new Error();
      r.saved = true;
    } catch {
      if (r !== this.last) return;
      r.result = 'changed';
      r.saved = false;
    }
    this.update();
  }

  private async diff(path: string, before: string, after: string, title: string) {
    await v.commands.executeCommand(
      'vscode.diff',
      this.virtual(path, before),
      this.virtual(path, after),
      title,
    );
  }
  async compare(original: boolean) {
    const r = this.last;
    if (!r || r.doc.isClosed) throw new Error('There is no open repair to compare.');
    await this.diff(
      r.change.path,
      original ? r.change.original : r.change.candidate,
      r.doc.getText(),
      original ? 'DeepReview · Original and current' : 'DeepReview · Proposed and current',
    );
  }

  private async lock(title: string, work: (valid: () => boolean) => Promise<void>) {
    if (this.busy) throw new Error('Finish the editor action first.');
    const generation = this.generation;
    this.task = title;
    this.update();
    try {
      await work(() => generation === this.generation);
    } finally {
      this.task = undefined;
      this.update();
    }
  }

  private async edit(
    root: v.Uri,
    doc: v.TextDocument,
    change: Repair,
    undo: boolean,
    valid: () => boolean,
    refresh: () => Promise<void>,
  ) {
    let editor: v.TextEditor | undefined;
    const read = () => ({
      document: doc,
      version: doc.version,
      text: doc.getText(),
      dirty: doc.isDirty,
      ready:
        valid() &&
        !doc.isClosed &&
        !doc.isUntitled &&
        v.workspace.isTrusted &&
        root.toString() === this.root().toString() &&
        doc.uri.toString() === v.Uri.joinPath(root, change.path).toString() &&
        (!editor || (editor.document === doc && v.window.activeTextEditor === editor)) &&
        v.workspace.getConfiguration('files', doc).get<string>('autoSave') === 'off',
    });
    const before = undo ? change.candidate : change.original;
    const after = undo ? change.original : change.candidate;
    const action = undo ? 'Undo in editor' : 'Apply to editor';
    const initial = read();
    const approval = new EditApproval(initial, change, undo);
    const accepted = await approval.run(
      async () => {
        // Pin the real editor before opening the read-only diff in a preview tab.
        await v.window.showTextDocument(doc, { preview: false });
        await this.diff(change.path, before, after, 'DeepReview · ' + action + ' · ' + change.path);
        if (!valid()) return false;
        const detail = [
          change.path,
          (undo ? 'Restore ' : 'Remove ') + change.removed.replace(/\s+/g, ' ').trim(),
          undo
            ? 'Restore the removed field. This reverses the privacy fix.'
            : 'The original returned an extra field. The proposal preserved the approved fields in all four synthetic cases. No application tests ran.',
          'Validated candidate SHA-256 · ' + change.digest,
          'One editor change only. No save or staging. Confirm within 90 seconds.',
          !undo && this.last ? 'This replaces the previous DeepReview undo record.' : '',
        ]
          .filter(Boolean)
          .join('\n\n');
        return (
          (await this.dialog(
            undo ? 'Restore the original field mapping?' : 'Apply this verified field removal?',
            detail,
            action,
          )) === action
        );
      },
      async () => {
        editor = await v.window.showTextDocument(doc, { preview: false });
        await refresh();
      },
      read,
      (offset, length, text) => {
        // TextEditor.edit captures the document version synchronously. Never
        // retry a rejection against a newer buffer or fall back to disk writes.
        const range = new v.Range(doc.positionAt(offset), doc.positionAt(offset + length));
        if (doc.offsetAt(range.start) !== offset || doc.offsetAt(range.end) !== offset + length)
          throw new Error('The proposed range cannot be represented in the editor.');
        return editor!.edit((builder) => builder.replace(range, text), {
          undoStopBefore: true,
          undoStopAfter: true,
        });
      },
    );
    if (!accepted) return false;
    if (doc.isClosed || doc.version !== initial.version + 1 || doc.getText() !== after)
      throw new Error('The editor changed during the edit. Inspect the result before continuing.');
    return true;
  }

  async apply(
    review: ReviewedChange,
    receipt: PublicReceipt,
    signal: AbortSignal,
    fresh: () => Promise<void>,
  ) {
    await this.lock('Reviewing proposed edit', async (valid) => {
      const root = this.root();
      const preview = await executeJob(this.worker, review.snapshot, review.policy, signal, {
        kind: 'preview',
        id: receipt.findingId,
      });
      const change = planRepair(review, receipt, preview);
      await fresh();
      signal.throwIfAborted();
      const doc = await v.workspace.openTextDocument(v.Uri.joinPath(root, change.path));
      const approved = await this.edit(
        root,
        doc,
        change,
        false,
        () => valid() && !signal.aborted,
        async () => {
          await fresh();
          await disk(root, change.path, change.original);
        },
      );
      if (!approved || !valid()) return;
      const record: RecordOfEdit = {
        root,
        doc,
        version: doc.version,
        change,
        result: 'checking',
        saved: false,
      };
      this.last = record;
      this.task = 'Rechecking editor content';
      this.update();
      try {
        const post = await capture(root.fsPath, {
          mode: 'file',
          file: change.path,
          overlays: new Map([[change.path, doc.getText()]]),
        });
        if (post.files.length !== 1 || post.files[0].after !== change.candidate) throw new Error();
        const report = await executeJob(this.worker, post, review.policy, new AbortController().signal, {
          kind: 'review',
        });
        if (report.digest !== post.digest || !matchesRescan(change, report)) throw new Error();
        if (unchanged(record) && record.result === 'checking') record.result = 'passed';
      } catch {
        if (unchanged(record) && record.result === 'checking') record.result = 'unverified';
      }
      if (!unchanged(record)) record.result = 'changed';
    });
  }
  async undo() {
    await this.lock('Reviewing undo', async (valid) => {
      const r = this.last;
      if (!r || !unchanged(r) || r.result === 'changed')
        throw new Error('No unchanged editor result is available for undo.');
      const accepted = await this.edit(
        r.root,
        r.doc,
        r.change,
        true,
        () => valid() && this.last === r && unchanged(r) && r.result !== 'changed',
        async () => {
          try {
            await disk(r.root, r.change.path, r.saved ? r.change.candidate : r.change.original);
          } catch (error) {
            r.result = 'changed';
            r.saved = false;
            throw error;
          }
        },
      );
      if (accepted && valid()) {
        this.last = undefined;
        void v.window.showInformationMessage(
          'DeepReview restored the original editor text. Check the file before saving.',
        );
      }
    });
  }
}
