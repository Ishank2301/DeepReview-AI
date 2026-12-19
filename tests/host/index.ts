import assert from 'node:assert/strict';
import { realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import * as vscode from 'vscode';
import type { Report } from '../../packages/contracts';
import { checkRepairs } from './repairs';

const filename = 'fixture.ts';

async function review(command: string): Promise<Report> {
  const report = await vscode.commands.executeCommand<Report | undefined>('deepreview.' + command);
  assert.ok(report, command + ' did not return a report');
  assert.ok(report.digest, command + ' did not identify its snapshot');
  return report;
}

function checkFindings(report: Report, lines: number[]): void {
  assert.deepEqual(report.excluded, []);
  const findings = [...report.findings].sort((a, b) => a.line - b.line);
  assert.deepEqual(
    findings.map((f) => f.line),
    lines,
  );
  for (const finding of findings) {
    assert.equal(finding.path, filename);
    assert.equal(finding.status, 'introduced');
    assert.equal(finding.rule, finding.line === 2 ? 'correctness.async-foreach' : 'privacy.sensitive-log');
  }
}

// Diagnostic delivery across the host boundary can lag command completion.
async function checkDiagnostics(uri: vscode.Uri, expected: number[]): Promise<void> {
  const deadline = Date.now() + 5_000;
  let lines: number[];
  do {
    lines = vscode.languages
      .getDiagnostics(uri)
      .filter((d) => d.source === 'DeepReview')
      .map((d) => d.range.start.line + 1)
      .sort((a, b) => a - b);
    if (lines.length === expected.length && lines.every((n, i) => n === expected[i])) return;
    await delay(50);
  } while (Date.now() < deadline);
  assert.deepEqual(lines, expected, 'DeepReview diagnostics on the fixture');
}

/** Entry point loaded by the desktop extension test runner. */
export async function run(): Promise<void> {
  const fixture = process.env.DEEPREVIEW_HOST_FIXTURE;
  assert.ok(fixture, 'Use scripts/test-host.mjs to prepare an isolated fixture');
  const folders = vscode.workspace.workspaceFolders;
  assert.ok(folders && folders.length === 1);
  assert.equal(await realpath(folders[0].uri.fsPath), await realpath(fixture));
  assert.ok(vscode.workspace.isTrusted);

  const extension = vscode.extensions.getExtension('ishank2301.deepreview-ai');
  assert.ok(extension, 'Missing extension under development');
  await extension.activate();
  assert.ok(extension.isActive);
  const commands = await vscode.commands.getCommands(true);
  for (const name of [
    'review',
    'related',
    'dependencies',
    'backup',
    'restore',
    'diagnostics',
    'osv',
    'staged',
    'file',
    'clear',
    'sample',
    'show',
    'ai',
    'validate',
    'apply',
    'undo',
  ]) {
    assert.ok(commands.includes('deepreview.' + name), 'Missing command ' + name);
  }

  await vscode.commands.executeCommand('deepreview.show');
  const uri = vscode.Uri.joinPath(folders[0].uri, filename);
  const doc = await vscode.workspace.openTextDocument(uri);
  assert.equal(doc.isDirty, false);
  assert.equal(doc.lineAt(2).text.trim(), 'console.log(password);');
  await vscode.window.showTextDocument(doc);

  const staged = await review('staged');
  checkFindings(staged, [2]);
  await checkDiagnostics(uri, []); // The index is not the open buffer.
  const working = await review('review');
  checkFindings(working, [2, 3]);
  assert.notEqual(staged.digest, working.digest);
  await checkDiagnostics(uri, [2, 3]);

  // Replace the async loop only in memory and move the remaining issue down a line.
  try {
    const editor = await vscode.window.showTextDocument(doc);
    const changed = await editor.edit((edit) =>
      edit.replace(doc.lineAt(1).range, '  // Unsaved change\n  void rows.length;'),
    );
    assert.ok(changed && doc.isDirty);
    await checkDiagnostics(uri, []);
    await vscode.window.showTextDocument(doc);
    const active = await review('file');
    checkFindings(active, [4]);
    assert.notEqual(active.digest, working.digest);
    await checkDiagnostics(uri, [4]);
    await vscode.commands.executeCommand('deepreview.clear');
    await checkDiagnostics(uri, []);
  } finally {
    if (doc.isDirty) {
      await vscode.window.showTextDocument(doc);
      await vscode.commands.executeCommand('workbench.action.files.revert');
    }
  }
  assert.equal(doc.isDirty, false);
  const sample = await review('sample');
  assert.ok(
    sample.findings.some((f) => f.rule === 'privacy.public-fields' && f.fixable),
    'The sample should demonstrate a proposed fix for a public field contract',
  );
  const receipt =
    await vscode.commands.executeCommand<import('../../packages/session').PublicReceipt>(
      'deepreview.validate',
    );
  assert.ok(receipt, 'Missing validation receipt in desktop host');
  assert.equal(receipt.status, 'passed', receipt.reason);
  assert.equal(receipt.snapshotDigest, sample.digest);
  assert.equal(receipt.before, 'failed');
  assert.equal(receipt.after, 'passed');
  assert.ok(receipt.cases >= 3);
  assert.ok(!Object.hasOwn(receipt, 'proposed'));
  await vscode.commands.executeCommand('deepreview.clear');
  const manifest = vscode.Uri.joinPath(folders[0].uri, 'package.json');
  const locked = vscode.Uri.joinPath(folders[0].uri, 'package-lock.json');
  await writeFile(manifest.fsPath, '{"scripts":{"preinstall":"NEVER_EXECUTE_FIXTURE"}}', { flag: 'wx' });
  await writeFile(locked.fsPath, '{"lockfileVersion":3,"packages":{"":{}}}', { flag: 'wx' });
  const pkg = await vscode.workspace.openTextDocument(manifest);
  const pkgEditor = await vscode.window.showTextDocument(pkg, { preview: false });
  // Let workspace file creation notifications settle before starting a fresh scan.
  await delay(600);
  const npm = await review('dependencies');
  assert.equal(npm.advisories?.status, 'not-loaded');
  assert.deepEqual(
    npm.findings.map((f) => f.rule),
    ['dependency.install-script'],
  );
  assert.ok(!JSON.stringify(npm).includes('NEVER_EXECUTE_FIXTURE'));
  await checkDiagnostics(manifest, [1]);
  try {
    assert.ok(await pkgEditor.edit((b) => b.replace(pkg.lineAt(0).range, '{}')));
    await checkDiagnostics(manifest, []);
    const updated = await review('dependencies');
    assert.equal(updated.findings.length, 0);
    assert.notEqual(npm.digest, updated.digest);
  } finally {
    await vscode.window.showTextDocument(pkg);
    if (pkg.isDirty) await vscode.commands.executeCommand('workbench.action.files.revert');
    await vscode.commands.executeCommand('deepreview.clear');
  }
  await checkRepairs(folders[0].uri, join(extension.extensionPath, 'dist', 'worker.cjs'));
  await vscode.commands.executeCommand('deepreview.diagnostics');
  const preview = vscode.window.activeTextEditor?.document;
  assert.equal(preview?.uri.scheme, 'deepreview-snapshot');
  const text = preview!.getText();
  const health = JSON.parse(text);
  assert.equal(health.version, extension.packageJSON.version);
  assert.ok(health.reviewsSinceActivation.completed >= 3);
  assert.doesNotMatch(text, /fixture|password|NEVER_EXECUTE|\.ts|\.drb|[a-f0-9]{32}/i);
  assert.equal(preview!.isDirty, false);
  await writeFile(join(dirname(fixture), 'passed'), 'ok', { flag: 'wx' });
}
