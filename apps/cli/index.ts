import { isAbsolute } from 'node:path';
import type { CaptureOptions, Report, Snapshot } from '../../packages/contracts';
import { capture, readAdvisories } from '../../packages/snapshot';
import { dependencyReport } from '../../packages/advisories';
import { review } from '../../packages/review';

const USAGE = [
  'Usage: node dist/cli.cjs [--staged | --file RELATIVE_FILE] [--json]',
  '       node dist/cli.cjs --dependencies [--osv LOCAL_JSON_FILE] [--json]',
  '',
  'Review tracked JS/TS working changes against HEAD from a Git repository root.',
  '  --staged     Compare the index to HEAD, ignoring unstaged edits.',
  '  --file PATH  Review one workspace file, including untracked files.',
  '  --dependencies  Check root npm files against HEAD. No installation or network.',
  '  --osv PATH      Match pinned versions against selected local npm OSV records.',
  '  --json       Print one JSON document, including on error.',
  '  --help       Show this help.',
  '',
  'Local static checks only. No code execution, changes or editor contracts.',
  'Exit codes: 0 complete without new high findings, 1 introduced high,',
  '            2 usage or capture error, 3 incomplete or missing baseline.',
  'A new high finding takes priority over incomplete coverage.',
].join('\n');

// Sanitize all output, even control characters from otherwise valid POSIX file names.
function safe(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '?');
}

function parse(args: string[]): (CaptureOptions & { catalog?: string }) | undefined {
  let selection: CaptureOptions | undefined;
  let catalog: string | undefined;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json' && !json) json = true;
    else if (arg === '--dependencies' && !selection) selection = { mode: 'dependencies' };
    else if (arg === '--osv' && !catalog) {
      const value = args[++i];
      if (!value || value.startsWith('--') || safe(value) !== value || !value.toLowerCase().endsWith('.json'))
        return;
      catalog = value;
    } else if (arg === '--staged' && !selection) selection = { mode: 'staged' };
    else if (arg === '--file' && !selection) {
      const raw = args[++i];
      if (!raw || raw.startsWith('--') || isAbsolute(raw) || safe(raw) !== raw || raw.includes(':')) return;
      const file = (process.platform === 'win32' ? raw.replace(/\\/g, '/') : raw).replace(/^\.\//, '');
      if (file.split('/').some((p) => !p || p === '.' || p === '..') || file.includes('\\')) return;
      selection = { mode: 'file', file };
    } else return;
  }
  if (catalog && selection?.mode !== 'dependencies') return;
  return { ...(selection ?? { mode: 'changes' }), catalog };
}

function emitJSON(value: unknown) {
  console.log(JSON.stringify(value, (_key, field) => (typeof field === 'string' ? safe(field) : field)));
}

function output(snapshot: Snapshot, report: Report, json: boolean): number {
  const unknownBaselines = snapshot.files.filter((f) => f.baseline === 'unknown').map((f) => f.path);
  const newHighCount = report.findings.filter(
    (f) => f.status === 'introduced' && f.severity === 'high',
  ).length;
  const complete = !report.excluded.length && !unknownBaselines.length;
  const status = newHighCount ? 'new-high' : complete ? 'reviewed' : 'incomplete';
  if (json) {
    // Explicitly avoid serializing Snapshot or source/baseline text.
    emitJSON({
      version: 1,
      mode: snapshot.mode,
      status,
      complete,
      fileCount: snapshot.files.length,
      newHighCount,
      unknownBaselines,
      digest: report.digest,
      checks: report.checks,
      advisories: report.advisories,
      excluded: report.excluded,
      findings: report.findings,
    });
  } else {
    console.log(
      'DeepReview • ' +
        snapshot.mode +
        ' • ' +
        snapshot.files.length +
        (snapshot.mode === 'dependencies' ? ' npm file(s) • ' : ' JS/TS file(s) • ') +
        report.findings.length +
        ' finding(s) • ' +
        newHighCount +
        ' new high',
    );
    if (report.checks.length) console.log('Static checks: ' + report.checks.map(safe).join(', '));
    else console.log('No supported files to review.');
    const a = report.advisories;
    if (a) {
      console.log(
        'Local advisories • ' +
          a.status +
          ' • ' +
          a.records +
          ' npm records • ' +
          a.packages +
          ' pinned entries • ' +
          a.matches +
          ' matches',
      );
      if (a.digest) console.log('Catalog SHA-256 • ' + a.digest);
      if (a.modified) console.log('Newest included modification • ' + a.modified);
    }
    for (const f of report.findings) {
      console.log(
        '\n' +
          safe(f.path) +
          ':' +
          f.line +
          ':' +
          f.column +
          '  ' +
          f.severity.toUpperCase() +
          '  ' +
          f.status +
          '  ' +
          safe(f.rule) +
          '  (' +
          f.confidence +
          ' confidence)',
      );
      console.log('  ' + safe(f.title) + '. ' + safe(f.detail));
      console.log('  Evidence: ' + safe(f.evidence));
      console.log('  Next: ' + safe(f.remediation));
    }
    if (!complete) console.log('\nIncomplete coverage');
    for (const e of report.excluded) console.log('  ' + safe(e.path) + ' — ' + safe(e.reason));
    for (const path of unknownBaselines) console.log('  ' + safe(path) + ' — no reliable HEAD baseline');
  }
  return newHighCount ? 1 : complete ? 0 : 3;
}

async function main(args: string[]): Promise<number> {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(USAGE);
    return 0;
  }
  const json = args.includes('--json');
  const options = parse(args);
  if (options) {
    try {
      const snapshot = await capture(process.cwd(), options);
      if (options.mode === 'dependencies') {
        const body = options.catalog ? await readAdvisories(options.catalog) : undefined;
        return output(snapshot, dependencyReport(snapshot, body), json);
      }
      return output(snapshot, review(snapshot, { contracts: [] }), json);
    } catch {
      // Avoid echoing arbitrary file paths, Git errors, or repository content.
    }
  }
  const error =
    options?.mode === 'dependencies'
      ? 'Check workspace access and the optional local OSV JSON file (16 MiB limit).'
      : options
        ? 'Review failed. Check Git and workspace access, open a repository root or use --file RELATIVE_FILE.'
        : 'Invalid arguments. Use node dist/cli.cjs --help for usage.';
  if (json) emitJSON({ version: 1, status: 'error', complete: false, error });
  else console.error(error);
  return 2;
}

void main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
