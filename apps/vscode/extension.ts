import * as v from 'vscode';
import { performance } from 'node:perf_hooks';
import { isAbsolute, relative, sep } from 'node:path';
import { executeJob } from './jobs';
import { ReviewSession } from '../../packages/session';
import { listModels, prepareRequest, submit } from '../../packages/provider';
import { parseResponse, responseSchema } from '../../packages/context/response';
import { randomUUID } from 'node:crypto';
import type { Mode, Snapshot, Report, Policy, Finding } from '../../packages/contracts';
import { capture, readAdvisories } from '../../packages/snapshot';
import { extendImports } from '../../packages/snapshot/imports';
import { sample, samplePolicy } from '../../packages/review/sample';
import { parseActivityJsonl } from '../../packages/activity';
import { Activity } from './activity';
import { Panel } from './panel';
import { EditorRepairs } from './repairs';

type Result = {
  snapshot: Snapshot;
  report: Report;
  policy: Policy;
  demo: boolean;
  file?: string;
  imports?: Set<string>;
};
const npmFile = (path: string) => /^(?:package(?:-lock)?|npm-shrinkwrap)\.json$/i.test(path);
let activity: Activity | undefined;
const pathKey = (path: string) => (process.platform === 'win32' ? path.toLowerCase() : path);
function workspace() {
  const roots = v.workspace.workspaceFolders;
  if (!v.workspace.isTrusted || v.env.remoteName || roots?.length !== 1 || roots[0].uri.scheme !== 'file')
    throw new Error('Open one trusted local workspace folder in desktop VS Code.');
  return roots[0].uri;
}
function rel(root: v.Uri, uri: v.Uri) {
  const name = relative(root.fsPath, uri.fsPath);
  return uri.scheme === 'file' &&
    name !== '' &&
    !isAbsolute(name) &&
    name !== '..' &&
    !name.startsWith('..' + sep)
    ? name.split(sep).join('/')
    : undefined;
}
function activeFile() {
  const root = workspace();
  const doc = v.window.activeTextEditor?.document;
  const path = doc && rel(root, doc.uri);
  if (!path || !/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path))
    throw new Error('Open a JavaScript or TypeScript file inside this workspace.');
  return path;
}

export function activate(ctx: v.ExtensionContext) {
  const disposables = ctx.subscriptions;
  const diagnostics = v.languages.createDiagnosticCollection('DeepReview');
  const status = v.window.createStatusBarItem(v.StatusBarAlignment.Left, 10);
  status.command = 'deepreview.show';
  const virtual = new Map<string, string>();
  const scheme = 'deepreview-snapshot';
  const panel = new Panel(ctx, (a, id) => void safe(() => act(a, id)));
  let tab = 'review',
    last: Result | undefined,
    stale = false,
    busy = false,
    problem = '';
  let run: AbortController | undefined;
  let session: ReviewSession | undefined;
  const workerFile = ctx.asAbsolutePath('dist/worker.cjs');
  const repairs = new EditorRepairs(workerFile, workspace, virtualUri, render);
  const tracker = new Activity(ctx, render);
  const counters = { completed: 0, cancelled: 0, failed: 0, below1s: 0, below10s: 0, atLeast10s: 0 };
  activity = tracker;
  const policy = () => ctx.workspaceState.get<Policy>('approved-v1', { contracts: [] });
  function render() {
    const report = last?.report;
    panel.update({
      tab,
      busy,
      problem,
      stale,
      report,
      mode: last?.demo ? 'sample' : last?.snapshot.mode,
      count: last?.snapshot.files.length,
      unknown: last?.snapshot.files.filter((f) => f.baseline === 'unknown').length,
      contracts: policy().contracts,
      activity: tracker.state(),
      extra: tab === 'review' ? session?.view() : undefined,
      repair: repairs.view(),
    });
    status.text =
      '$(shield) DeepReview' +
      (busy ? ' $(loading~spin)' : stale ? ' · stale' : report ? ' · ' + report.findings.length : '') +
      (tracker.recording ? ' $(record) ' + tracker.size : '');
    status.tooltip = tracker.recording
      ? 'Hook recording active. Open DeepReview to stop.'
      : 'Open local review workspace';
    status.show();
  }
  async function safe<T>(fn: () => Promise<T>): Promise<T | undefined> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      // OS errors may contain private paths or native command arguments.
      const msg = err instanceof Error ? err.message : '';
      problem = /^[A-Za-z][A-Za-z0-9 ,.()'’–-]{1,165}$/.test(msg)
        ? msg
        : 'Could not complete this action. Check the workspace, permissions and input format.';
      render();
      void v.window.showWarningMessage('DeepReview · ' + problem);
    }
  }
  async function show() {
    render();
    await v.commands.executeCommand('deepreview.workspace.focus');
  }
  function clear() {
    session?.close();
    session = undefined;
    run?.abort();
    run = undefined;
    last = undefined;
    busy = false;
    stale = false;
    problem = '';
    diagnostics.clear();
    render();
  }
  function invalidate() {
    if (!last || last.demo || stale) return;
    stale = true;
    run?.abort();
    session?.close();
    session = undefined;
    diagnostics.clear();
    render();
  }
  function dirty(uri: v.Uri) {
    if (uri.scheme !== 'file') return;
    const root = v.workspace.workspaceFolders?.[0]?.uri;
    const path = root && rel(root, uri);
    if (!path || path.split('/').some((p) => ['.git', 'node_modules', 'dist', 'out'].includes(p))) return;
    if (!npmFile(path) && !/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path)) return;
    if (busy) {
      run?.abort();
      busy = false;
      problem = 'Files changed during review. Run the review again.';
      render();
    }
    if (
      !last ||
      last.snapshot.mode === 'staged' ||
      npmFile(path) !== (last.snapshot.mode === 'dependencies') ||
      (last.file && pathKey(last.file) !== pathKey(path) && !last.imports?.has(pathKey(path)))
    )
      return;
    invalidate();
  }
  async function snapshot(mode: Mode, file: string | undefined, signal: AbortSignal) {
    const root = workspace(),
      overlays = new Map<string, string>();
    let total = 0;
    if (mode !== 'staged')
      for (const d of v.workspace.textDocuments) {
        if (!d.isDirty) continue;
        const path = rel(root, d.uri);
        if (mode === 'dependencies') {
          if (path && npmFile(path)) {
            if (path.toLowerCase() === 'npm-shrinkwrap.json')
              throw new Error('Save or close shrinkwrap before reviewing dependencies.');
            const text = d.getText();
            if (Buffer.byteLength(text) > 4 * 1024 * 1024)
              throw new Error('Dependency file exceeds the review budget.');
            overlays.set(path.toLowerCase(), text);
          }
          continue;
        }
        if (!path || !/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path) || (file && pathKey(path) !== pathKey(file)))
          continue;
        const text = d.getText();
        total += Buffer.byteLength(text);
        if (total > 4 * 1024 * 1024)
          throw new Error('Unsaved editor content exceeds the review budget. Narrow the scope.');
        overlays.set(path, text);
      }
    return capture(root.fsPath, { mode, file, overlays, signal });
  }
  function mark(result: Result) {
    if (result.demo || result.snapshot.mode === 'staged') return;
    const root = workspace(),
      byFile = new Map<string, v.Diagnostic[]>();
    for (const f of result.report.findings) {
      const range = new v.Range(f.line - 1, f.column - 1, f.line - 1, f.column);
      const d = new v.Diagnostic(
        range,
        f.title + ' · ' + f.detail,
        f.severity === 'high' ? v.DiagnosticSeverity.Warning : v.DiagnosticSeverity.Information,
      );
      d.source = 'DeepReview';
      d.code = f.rule;
      const all = byFile.get(f.path) ?? [];
      all.push(d);
      byFile.set(f.path, all);
    }
    for (const [file, items] of byFile) diagnostics.set(v.Uri.joinPath(root, file), items);
  }
  async function scan(mode: Mode, demo = false, catalogFile?: string) {
    const file = !demo && mode === 'file' ? activeFile() : undefined;
    if (!demo) workspace();
    clear();
    tab = 'review';
    busy = true;
    const current = (run = new AbortController());
    const started = performance.now();
    const signal = current.signal;
    try {
      await show();
      const s = demo ? sample : await snapshot(mode, file, signal);
      const p = demo ? samplePolicy : policy();
      const result =
        mode === 'dependencies'
          ? await executeJob(workerFile, s, { contracts: [] }, signal, {
              kind: 'dependencies',
              catalog: catalogFile ? await readAdvisories(catalogFile) : undefined,
            })
          : await executeJob(workerFile, s, p, signal, { kind: 'review' });
      signal.throwIfAborted();
      if (demo) {
        const data = await v.workspace.fs.readFile(
          v.Uri.joinPath(ctx.extensionUri, 'media', 'session.jsonl'),
        );
        signal.throwIfAborted();
        tracker.sample(parseActivityJsonl(Buffer.from(data).toString()));
      }
      last = { snapshot: s, report: result, policy: p, demo, file };
      const currentResult = last;
      session = new ReviewSession(s.digest, render, async (taskSignal) => {
        if (last !== currentResult || stale) return false;
        if (demo) return true;
        const fresh = await snapshot(s.mode, file, taskSignal);
        if (last !== currentResult || stale) return false;
        if (fresh.digest !== s.digest || JSON.stringify(policy()) !== JSON.stringify(p)) {
          invalidate();
          return false;
        }
        return true;
      });
      mark(last);
      if (!demo) {
        counters.completed++;
        const elapsed = performance.now() - started;
        counters[elapsed < 1000 ? 'below1s' : elapsed < 10000 ? 'below10s' : 'atLeast10s']++;
      }
      return structuredClone(result);
    } catch (error) {
      if (!demo) counters[signal.aborted ? 'cancelled' : 'failed']++;
      throw error;
    } finally {
      if (current === run) {
        busy = false;
        render();
      }
    }
  }
  function virtualUri(path: string, text: string) {
    const uri = v.Uri.from({ scheme, path: '/' + randomUUID() + '/' + path.split('/').pop() });
    if (virtual.size >= 32) virtual.delete(virtual.keys().next().value!);
    virtual.set(uri.toString(), text);
    return uri;
  }
  async function inspect(
    f: Pick<Finding, 'path' | 'line' | 'column' | 'id' | 'fixable'>,
    result: Result,
    preview: boolean,
  ) {
    const file = result.snapshot.files.find((s) => s.path === f.path);
    if (!file || stale || !run) return;
    const signal = run.signal;
    if (!result.demo) {
      const fresh = await snapshot(result.snapshot.mode, result.file, signal);
      if (last !== result) return;
      if (fresh.digest !== result.snapshot.digest) {
        invalidate();
        return;
      }
    }
    if (stale || last !== result) return;
    if (preview && f.fixable) {
      const validation = await executeJob(workerFile, result.snapshot, result.policy, signal, {
        kind: 'preview',
        id: f.id,
      });
      if (stale || last !== result) return;
      if (!validation.passed || validation.proposed === undefined)
        throw new Error('The preview failed revalidation.');
      await v.commands.executeCommand(
        'vscode.diff',
        virtualUri(f.path, file.after),
        virtualUri(f.path, validation.proposed),
        'DeepReview · Proposed fix · Read only',
      );
      void v.window.showInformationMessage(
        validation.checks.join(' · ') + '. Static checks only. Runtime behavior unverified.',
      );
    } else {
      const uri =
        result.demo || result.snapshot.mode === 'staged'
          ? virtualUri(f.path, file.after)
          : v.Uri.joinPath(workspace(), file.path);
      const doc = await v.workspace.openTextDocument(uri);
      if (stale || last !== result) return;
      if (
        doc
          .getText()
          .replace(/^\uFEFF/, '')
          .replace(/\r\n/g, '\n') !== file.after.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
      ) {
        invalidate();
        return;
      }
      await v.window.showTextDocument(doc, {
        selection: new v.Range(f.line - 1, f.column - 1, f.line - 1, f.column),
      });
    }
  }
  async function contract(remove = false) {
    const { contracts } = policy();
    if (remove) {
      const item = await v.window.showQuickPick(
        contracts.map((c) => ({ label: c.functionName, description: c.path, c })),
        { title: 'Remove an approved contract' },
      );
      if (!item) return;
      await ctx.workspaceState.update('approved-v1', { contracts: contracts.filter((c) => c !== item.c) });
      clear();
      return;
    }
    const path = activeFile();
    const valid = (s: string) => /^[a-zA-Z_$][a-zA-Z0-9_$]{0,99}$/.test(s);
    const fn = await v.window.showInputBox({
      title: 'Public response contract · ' + path,
      prompt: 'Enter the exact top-level function name',
      ignoreFocusOut: true,
      validateInput: (s) => (valid(s) ? undefined : 'Enter a single identifier.'),
    });
    if (!fn) return;
    const existing = contracts.find((c) => c.path === path && c.functionName === fn);
    const fields = await v.window.showInputBox({
      title: 'Allowed fields for ' + fn,
      prompt: 'Enter required public keys, separated by commas. Stored in VS Code for this workspace.',
      value: existing?.allowed.join(', '),
      placeHolder: 'id, name',
      ignoreFocusOut: true,
      validateInput: (s) =>
        s.split(',').length <= 32 && s.split(',').every((k) => valid(k.trim()) && k.trim() !== '__proto__')
          ? undefined
          : 'Use up to 32 simple property names.',
    });
    if (!fields) return;
    if (path !== activeFile()) throw new Error('The active file changed. Set the contract again.');
    const allowed = [...new Set(fields.split(',').map((f) => f.trim()))];
    if (!existing && contracts.length >= 64)
      throw new Error('Contract limit reached. Remove an unused contract.');
    await ctx.workspaceState.update('approved-v1', {
      contracts: [...contracts.filter((c) => c !== existing), { path, functionName: fn, allowed }],
    });
    return scan('file');
  }
  async function act(a: string, id = ''): Promise<unknown> {
    problem = '';
    if (repairs.busy && !['reviewTab', 'activityTab', 'history', 'show', 'clear'].includes(a))
      throw new Error('Finish the current editor action first.');
    switch (a) {
      case 'apply': {
        const result = last,
          current = session,
          signal = run?.signal;
        if (
          !result ||
          !current ||
          !signal ||
          stale ||
          result.demo ||
          result.snapshot.mode === 'staged' ||
          current.view().task
        )
          throw new Error('Validate a fix in a working or active file review first.');
        const eligible = current.view().receipts.filter((r) => r.status === 'passed');
        if (!eligible.length) throw new Error('Validate a proposed fix in isolation before applying it.');
        const receipt = id
          ? eligible.find((r) => r.findingId === id)
          : eligible.length === 1
            ? eligible[0]
            : (
                await v.window.showQuickPick(
                  eligible.map((r) => ({
                    label: result.report.findings.find((f) => f.id === r.findingId)!.path,
                    description: r.patchDigest.slice(0, 12),
                    receipt: r,
                  })),
                  { title: 'Select a validated fix' },
                )
              )?.receipt;
        if (!receipt) return;
        tab = 'review';
        await show();
        return repairs.apply(result, receipt, signal, async () => {
          const fresh = await snapshot(result.snapshot.mode, result.file, signal);
          if (
            last !== result ||
            current !== session ||
            stale ||
            current.view().task ||
            !current.view().receipts.includes(receipt) ||
            fresh.digest !== result.snapshot.digest ||
            JSON.stringify(policy()) !== JSON.stringify(result.policy)
          ) {
            if (last === result) invalidate();
            throw new Error('The review changed. Review and validate the file again.');
          }
        });
      }
      case 'undo':
        tab = 'review';
        await show();
        return repairs.undo();
      case 'compareOriginal':
      case 'compareProposed':
        return repairs.compare(a === 'compareOriginal');
      case 'forgetRepair':
        return repairs.forget();
      case 'related':
      case 'ai': {
        const includeRelated = a === 'related';
        if (
          !session ||
          !last ||
          stale ||
          last.snapshot.mode === 'dependencies' ||
          last.snapshot.files.length === 0 ||
          (last.demo && includeRelated)
        )
          throw new Error('Run a review with supported files first.');
        const current = session;
        const result = last;
        tab = 'review';
        await show();
        return current.prepare(async (signal) => {
          const files = result.snapshot.files.map((f) => f.path);
          const file =
            files.length === 1
              ? files[0]
              : await v.window.showQuickPick(files, {
                  title: 'Choose the primary review file',
                  placeHolder: includeRelated
                    ? 'Preview this file and up to two directly imported modules'
                    : 'Only the selected file is eligible for sharing',
                });
          if (!file) return;
          let input = result.snapshot,
            report = result.report;
          let recheck: ((s: AbortSignal) => Promise<boolean>) | undefined;
          result.imports = undefined;
          if (includeRelated) {
            const candidates = await executeJob(workerFile, input, result.policy, signal, {
              kind: 'imports',
              file,
            });
            if (!candidates.length)
              throw new Error('No supported direct imports found. Use the single file preview.');
            result.imports = new Set(candidates.map(pathKey));
            const extend = (s: AbortSignal) => {
              const root = workspace();
              const dirtyPaths = new Set(
                v.workspace.textDocuments
                  .filter((d) => d.isDirty)
                  .map((d) => rel(root, d.uri)?.toLowerCase() ?? ''),
              );
              return extendImports(root.fsPath, result.snapshot, candidates, dirtyPaths, s);
            };
            input = await extend(signal);
            recheck = async (s) => (await extend(s)).digest === input.digest;
            report = await executeJob(workerFile, input, result.policy, signal, { kind: 'review' });
          }
          const context = await executeJob(workerFile, input, result.policy, signal, {
            kind: 'context',
            file,
            report,
            includeRelated,
          });
          if (includeRelated && !context.relatedFiles?.length)
            throw new Error(
              'No safe matching exports found. Check tracked imports or use the single file preview.',
            );
          const models = await listModels(signal);
          if (!models.length)
            throw new Error(
              'No eligible local Ollama model found. Install a local GGUF chat model, then try again. Static review is still available.',
            );
          const model =
            models.length === 1
              ? models[0]
              : await v.window.showQuickPick(models, {
                  title: 'Choose an installed Ollama model',
                  placeHolder: 'Local models only',
                });
          if (!model) return;
          const request = prepareRequest(model, context.prompt, responseSchema);
          return { file, model, context, request, recheck };
        });
      }
      case 'sendAI': {
        if (!session || stale) return;
        return session.approve(
          id,
          async (plan) => {
            const yes = await v.window.showWarningMessage(
              'Send this one review to local Ollama?',
              {
                modal: true,
                detail:
                  'Model ' +
                  plan.model +
                  ' on 127.0.0.1:11434. Sharing redacted code and review metadata from ' +
                  (1 + (plan.relatedFiles?.length ?? 0)) +
                  ' file(s). The local service can retain requests. Proceed only if you trust it.\n\n' +
                  [plan.file, ...(plan.relatedFiles ?? [])].join('\n'),
              },
              'Send once',
            );
            return yes === 'Send once';
          },
          submit,
          parseResponse,
        );
      }
      case 'cancelTask':
        session?.cancel();
        return;
      case 'aiLine': {
        const advisory = session?.view().advisory;
        const note = advisory?.suggestions[Number(id)];
        if (!note || !advisory || !last || stale) return;
        return inspect(
          { path: advisory.file, line: note.line, column: 1, id: '', fixable: false },
          last,
          false,
        );
      }
      case 'validate': {
        if (!last || !session || stale) throw new Error('Run a current review before validation.');
        const current = session;
        const result = last;
        const candidates = result.report.findings.filter((f) => f.fixable);
        const finding = id
          ? candidates.find((f) => f.id === id)
          : candidates.length < 2
            ? candidates[0]
            : (
                await v.window.showQuickPick(
                  candidates.map((f) => ({ label: f.path + ' • ' + f.line, description: f.title, f })),
                  { title: 'Select one fix to validate' },
                )
              )?.f;
        if (!finding) {
          if (candidates.length === 0)
            throw new Error(
              'No eligible patch. Try the sample or review a simple response with an approved public field contract.',
            );
          return;
        }
        tab = 'review';
        await show();
        return current.validate(
          finding.id,
          async () => {
            // The bundled demonstration contains only our own fictional source.
            if (result.demo) return true;
            const answer = await v.window.showInformationMessage(
              'Validate this field projection in isolation?',
              {
                modal: true,
                detail:
                  'Run the selected response function before and after the proposed fix in separate QuickJS WebAssembly contexts with synthetic inputs. No project scripts, dependencies or files are run or changed. This only checks the field contract.',
              },
              'Validate copies',
            );
            return answer === 'Validate copies';
          },
          (signal) =>
            executeJob(workerFile, result.snapshot, result.policy, signal, {
              kind: 'validate',
              id: finding.id,
            }),
        );
      }
      case 'review':
        return scan('changes');
      case 'dependencies':
        return scan('dependencies');
      case 'osv': {
        workspace();
        const chosen = await v.window.showOpenDialog({
          title: 'Select a trusted local OSV JSON file (up to 16 MiB)',
          canSelectFiles: true,
          canSelectFolders: false,
          canSelectMany: false,
          filters: { 'OSV records': ['json'] },
        });
        if (!chosen?.length) return;
        if (chosen[0].scheme !== 'file' || chosen[0].authority) throw new Error('Choose a local JSON file.');
        return scan('dependencies', false, chosen[0].fsPath);
      }
      case 'staged':
        return scan('staged');
      case 'file':
        return scan('file');
      case 'sample':
        return scan('file', true);
      case 'show':
        return show();
      case 'clear':
        virtual.clear();
        repairs.forget();
        return clear();
      case 'contract':
        return contract();
      case 'removeContract':
        return contract(true);
      case 'stop':
        return tracker.stop();
      case 'start':
        tab = 'activity';
        await show();
        return tracker.start(workspace().fsPath);
      case 'import':
        workspace();
        tab = 'activity';
        await show();
        return tracker.importLog();
      case 'diagnostics': {
        workspace();
        // Explicit allowlist. Never attach report contents, exception text or event identifiers.
        const snapshot = {
          version: ctx.extension.packageJSON.version,
          reviewsSinceActivation: { ...counters },
          latest: last
            ? {
                mode: last.demo ? 'sample' : last.snapshot.mode,
                stale,
                findings: last.report.findings.length,
                exclusions: last.report.excluded.length,
                advisoryCoverage: last.report.advisories?.status,
              }
            : null,
          activity: tracker.health(),
        };
        const uri = virtualUri('local-diagnostics.json', JSON.stringify(snapshot, null, 2));
        const doc = await v.workspace.openTextDocument(uri);
        await v.window.showTextDocument(doc, { preview: true });
        return;
      }
      case 'backup':
      case 'restore':
        workspace();
        tab = 'library';
        await show();
        return tracker.transfer(a);
      case 'history':
        workspace();
        tab = 'library';
        await show();
        return tracker.refresh();
      case 'openSession':
        tab = 'activity';
        break;
      case 'save':
      case 'forget':
      case 'deleteSession':
      case 'export':
        break;
      case 'reviewTab':
        tab = 'review';
        render();
        return;
      case 'activityTab':
        tab = 'activity';
        render();
        return;
      case 'open':
      case 'preview':
      case 'guide': {
        const f = last?.report.findings.find((item) => item.id === id);
        if (!f || !last || stale) return;
        if (a === 'guide') {
          const doc = await v.workspace.openTextDocument({
            language: 'plaintext',
            content:
              'Review the ' +
              f.rule +
              ' finding at line ' +
              f.line +
              ' of the selected file.\n\n' +
              f.detail +
              ' ' +
              f.remediation +
              '\n\nExplain your proposed change and the checks you ran. Keep unrelated files untouched. Do not publish changes.',
          });
          await v.window.showTextDocument(doc, { preview: false });
          return;
        }
        return inspect(f, last, a === 'preview');
      }
      default:
        return;
    }
    workspace();
    await tracker.action(a, id);
  }
  const watcher = v.workspace.createFileSystemWatcher('**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts,json}');
  disposables.push(
    status,
    diagnostics,
    watcher,
    watcher.onDidCreate(dirty),
    watcher.onDidDelete(dirty),
    watcher.onDidChange(dirty),
    v.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length) {
        repairs.changed(e.document);
        dirty(e.document.uri);
      }
    }),
    v.workspace.onDidSaveTextDocument((doc) => void repairs.saved(doc)),
    v.workspace.onDidChangeWorkspaceFolders(() => {
      repairs.forget();
      clear();
      void tracker.stop();
    }),
    v.workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent: (uri) => virtual.get(uri.toString()) ?? 'Preview expired.',
    }),
    v.workspace.onDidCloseTextDocument((doc) => {
      repairs.closed(doc);
      if (doc.uri.scheme === scheme) virtual.delete(doc.uri.toString());
    }),
    v.window.registerWebviewViewProvider('deepreview.workspace', panel),
    {
      dispose() {
        repairs.forget(false);
        session?.close();
        run?.abort();
        virtual.clear();
      },
    },
  );
  for (const name of [
    'review',
    'dependencies',
    'osv',
    'related',
    'ai',
    'validate',
    'apply',
    'undo',
    'file',
    'staged',
    'contract',
    'removeContract',
    'show',
    'sample',
    'history',
    'backup',
    'restore',
    'diagnostics',
    'start',
    'stop',
    'import',
    'clear',
  ]) {
    disposables.push(v.commands.registerCommand('deepreview.' + name, () => safe(() => act(name))));
  }
  render();
}
export async function deactivate() {
  await activity?.stop();
  activity = undefined;
}
