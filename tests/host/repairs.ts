import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import * as v from 'vscode';
import { executeJob } from '../../apps/vscode/jobs';
import { EditorRepairs } from '../../apps/vscode/repairs';
import { capture } from '../../packages/snapshot';
import { sample } from '../../packages/review/sample';

// The real editor, worker and filesystem run against a disposable fixture.
// Only the decision normally returned by the native modal is supplied here.
export async function checkRepairs(root: v.Uri, worker: string) {
  const file = 'profile.ts';
  const uri = v.Uri.joinPath(root, file);
  const original = sample.files[0].after.replace(/\n/g, '\r\n');
  const candidate = sample.files[0].before!.replace(/\n/g, '\r\n');
  await writeFile(uri.fsPath, original, { flag: 'wx' });
  const snapshot = await capture(root.fsPath, { mode: 'file', file });
  const policy = { contracts: [{ path: file, functionName: 'publicProfile', allowed: ['id', 'name'] }] };
  const signal = new AbortController().signal;
  const report = await executeJob(worker, snapshot, policy, signal, { kind: 'review' });
  const id = report.findings[0].id;
  const receipt = await executeJob(worker, snapshot, policy, signal, { kind: 'validate', id });
  assert.equal(receipt.status, 'passed');
  const input = { snapshot, policy, report, demo: false };
  const docs = new Map<string, string>();
  const provider = v.workspace.registerTextDocumentContentProvider('deepreview-test', {
    provideTextDocumentContent(uri) {
      return docs.get(uri.path);
    },
  });
  const doc = await v.workspace.openTextDocument(uri);
  await v.window.showTextDocument(doc, { preview: false });
  let accept = false,
    dialogs = 0;
  const controller = new EditorRepairs(
    worker,
    () => root,
    (_, text) => {
      const uri = v.Uri.parse('deepreview-test:/' + docs.size + '.ts');
      docs.set(uri.path, text);
      return uri;
    },
    () => {},
    async (_title, detail, action) => {
      dialogs++;
      assert.ok(detail.includes(receipt.patchDigest));
      assert.ok(detail.includes('internalNote: p.internalNote'));
      assert.ok(detail.includes(file));
      return accept ? action : undefined;
    },
  );
  const listener = v.workspace.onDidChangeTextDocument((e) => {
    if (e.contentChanges.length) controller.changed(e.document);
  });
  const fresh = async () => {
    const current = await capture(root.fsPath, { mode: 'file', file });
    assert.equal(current.digest, snapshot.digest);
  };
  const apply = () => controller.apply(input, receipt, signal, fresh);
  try {
    await apply();
    assert.equal(dialogs, 1);
    assert.equal(doc.getText(), original);
    assert.ok(!doc.isDirty);
    accept = true;
    await apply();
    assert.equal(doc.getText(), candidate);
    assert.equal(controller.view().last?.result, 'passed');
    assert.ok(doc.isDirty);
    assert.equal(await readFile(uri.fsPath, 'utf8'), original);
    assert.ok(!JSON.stringify(controller.view()).includes('internalNote'));
    accept = false;
    await controller.undo();
    assert.equal(doc.getText(), candidate);
    assert.ok(controller.view().last);
    accept = true;
    await controller.undo();
    assert.equal(doc.getText(), original);
    assert.equal(controller.view().last, undefined);
    await assert.rejects(controller.undo(), /unchanged/);
    // A second text edit can leave VS Code dirty even when the bytes match.
    if (doc.isDirty) await v.commands.executeCommand('workbench.action.files.revert');
    await apply();
    assert.equal(doc.getText(), candidate);
    assert.ok(await doc.save());
    await controller.saved(doc);
    assert.equal(controller.view().last?.saved, true);
    assert.equal(await readFile(uri.fsPath, 'utf8'), candidate);
    const editor = await v.window.showTextDocument(doc);
    assert.ok(await editor.edit((b) => b.insert(new v.Position(0, 0), '// user change\r\n')));
    assert.equal(controller.view().last?.result, 'changed');
    await assert.rejects(controller.undo(), /unchanged/);
    assert.ok(doc.getText().startsWith('// user change'));
    assert.equal(await readFile(uri.fsPath, 'utf8'), candidate);
  } finally {
    listener.dispose();
    controller.forget();
    if (doc.isDirty) {
      await v.window.showTextDocument(doc);
      await v.commands.executeCommand('workbench.action.files.revert');
    }
    provider.dispose();
  }
}
