// Runs the bundled extension in an installed desktop VS Code. Never downloads an editor.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const tests = join(root, 'out', 'tests', 'host', 'index.js');
if (!existsSync(tests) || !existsSync(join(root, 'dist', 'extension.cjs'))) {
  throw new Error('Run npm run build before running the extension host test.');
}

const windows = process.platform === 'win32';
function desktop() {
  const configured = process.env.VSCODE_EXECUTABLE;
  if (configured) return configured;
  if (!windows) {
    const mac = '/Applications/Visual Studio Code.app/Contents/MacOS/Electron';
    return process.platform === 'darwin' && existsSync(mac) ? mac : 'code';
  }

  // code.cmd needs a shell. Find the desktop executable next to its bin folder instead.
  const candidates = [
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code'),
    process.env.USERPROFILE &&
      join(process.env.USERPROFILE, 'AppData', 'Local', 'Programs', 'Microsoft VS Code'),
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'Microsoft VS Code'),
    ...(process.env.PATH ?? '')
      .split(delimiter)
      .filter(isAbsolute)
      .flatMap((dir) => (existsSync(join(dir, 'code.cmd')) ? [dir, dirname(dir)] : [dir])),
  ];
  for (const dir of candidates) {
    if (dir && existsSync(join(dir, 'Code.exe'))) return join(dir, 'Code.exe');
  }
  throw new Error('Set VSCODE_EXECUTABLE to the full path of Code.exe.');
}

const executable = desktop();
const parent = resolve(tmpdir());
const base = mkdtempSync(join(parent, 'deepreview-host-'));
const repo = join(base, 'repo');
const profile = join(base, 'profile');
const extensions = join(base, 'extensions');
const empty = join(base, 'empty');
const config = join(base, 'gitconfig');

try {
  for (const dir of [repo, join(profile, 'User'), extensions, empty]) mkdirSync(dir, { recursive: true });
  writeFileSync(config, '');
  writeFileSync(
    join(profile, 'User', 'settings.json'),
    JSON.stringify({
      'telemetry.telemetryLevel': 'off',
      'update.mode': 'none',
      'extensions.autoUpdate': false,
      'extensions.autoCheckUpdates': false,
      'workbench.startupEditor': 'none',
      'workbench.enableExperiments': false,
      'files.autoSave': 'off',
      'files.hotExit': 'off',
      'git.enabled': false,
      'typescript.disableAutomaticTypeAcquisition': true,
    }),
  );

  // Do not inherit a parent's editor IPC endpoint, Git repository or config overrides.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(GIT_|VSCODE_|ELECTRON_RUN_AS_NODE$)/i.test(key)),
  );
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: config,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_TEMPLATE_DIR: empty,
    GIT_TERMINAL_PROMPT: '0',
    DEEPREVIEW_HOST_FIXTURE: repo,
  });
  function git(...args) {
    execFileSync('git', ['-c', 'core.hooksPath=' + empty, '-c', 'core.autocrlf=false', ...args], {
      env,
      cwd: repo,
      windowsHide: true,
      timeout: 15_000,
    });
  }
  const fixture = join(repo, 'fixture.ts');
  const start = 'export function run(rows: string[], password: string) {\n';
  const staged = start + '  rows.forEach(async row => { await Promise.resolve(row); });\n';
  git('init', '--quiet');
  writeFileSync(fixture, start + '  return rows.length;\n}\n');
  git('add', 'fixture.ts');
  git(
    '-c',
    'user.name=Host Test',
    '-c',
    'user.email=host@example.invalid',
    'commit',
    '-qm',
    'Initial fixture',
  );
  writeFileSync(fixture, staged + '}\n');
  git('add', 'fixture.ts');
  const working = staged + '  console.log(password);\n}\n';
  writeFileSync(fixture, working);

  const child = spawn(
    executable,
    [
      '--new-window',
      '--disable-extensions',
      '--disable-telemetry',
      '--disable-updates',
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-workspace-trust',
      '--sync',
      'off',
      '--user-data-dir=' + profile,
      '--extensions-dir=' + extensions,
      '--extensionDevelopmentPath=' + (process.env.DEEPREVIEW_EXTRACTED_DIR || root),
      '--extensionTestsPath=' + tests,
      repo,
    ],
    { cwd: base, env, windowsHide: true, stdio: 'inherit', timeout: 120_000, killSignal: 'SIGKILL' },
  );
  const [status, signal] = await once(child, 'exit');
  if (status !== 0) throw new Error('VS Code host test failed (' + (signal ?? status) + ').');
  // A launcher can exit successfully even when the extension tests never ran.
  if (!existsSync(join(base, 'passed'))) throw new Error('No completion receipt from the extension host.');
  if (readFileSync(fixture, 'utf8') !== working) throw new Error('Review modified the fixture on disk.');
  console.log('DeepReview extension host smoke test passed.');
} finally {
  if (dirname(base) === parent && basename(base).startsWith('deepreview-host-')) {
    rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
}
