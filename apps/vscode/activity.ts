import * as v from 'vscode';
import { readBackup, writeBackup } from '../../packages/activity/backup-file';
import { constants } from 'node:fs';
import { access, realpath, open, lstat } from 'node:fs/promises';
import { join, delimiter, isAbsolute, relative, sep } from 'node:path';
import {
  ActivityEvent,
  Entry,
  Library,
  Observer,
  MAX_IMPORT_BYTES,
  parseActivityJsonl,
  startObserver,
  summarizeActivity,
  describeActivity,
} from '../../packages/activity';

async function binary(root: string, name: string) {
  const base = await realpath(root);
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    const path = await realpath(join(dir, name + (process.platform === 'win32' ? '.exe' : ''))).catch(
      () => undefined,
    );
    if (!path) continue;
    const r = relative(base, path);
    if (!isAbsolute(r) && !r.startsWith('..' + sep)) continue;
    if (!(await lstat(path)).isFile() || /[\r\n]/.test(path)) continue;
    if (
      await access(path, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return path;
  }
  throw new Error(
    'Install ' + name + ' on PATH outside this workspace. A native executable is required on Windows.',
  );
}

export class Activity {
  private observer?: Observer;
  private terminal?: v.Terminal;
  private pending = false;
  private transferring = false;
  private events: ActivityEvent[] = [];
  private source: Entry['source'] | 'sample' = 'observer';
  private entries: Entry[] = [];
  private selectedId?: string;
  private library?: Library;
  private token = 0;
  private timer?: NodeJS.Timeout;

  constructor(
    private context: v.ExtensionContext,
    private update: () => void,
  ) {
    const dir = context.storageUri;
    if (dir?.scheme === 'file') this.library = new Library(join(dir.fsPath, 'activity-v1'), context.secrets);
    context.subscriptions.push(
      v.window.onDidCloseTerminal((t) => {
        if (t === this.terminal)
          void this.stop().catch(() =>
            v.window.showWarningMessage('Could not remove all temporary observer files.'),
          );
      }),
    );
  }
  get recording() {
    return !!this.observer;
  }
  get size() {
    return this.events.length;
  }
  health() {
    return {
      recording: this.recording,
      events: this.events.length,
      gaps: this.events.filter((e) => e.kind === 'gap').length,
      storageAvailable: !!this.library,
      unreadableAtLastScan: this.library?.unreadable ?? null,
    };
  }
  state() {
    return {
      recording: this.recording,
      source: this.source,
      transferring: this.transferring,
      total: this.size,
      summary: summarizeActivity(this.events),
      events: this.events.map((e) => ({
        label: describeActivity(e),
        time: e.received_at,
        kind: e.kind,
        phase: e.phase,
      })),
      entries: this.entries.map((e) => ({
        id: e.id,
        at: e.createdAt,
        source: e.source,
        count: e.events.length,
        summary: summarizeActivity(e.events),
      })),
      unreadable: this.library?.unreadable ?? 0,
    };
  }
  sample(events: ActivityEvent[]) {
    if (!this.recording && !this.pending && !this.size) {
      this.source = 'sample';
      this.events = events;
    }
  }
  async refresh() {
    this.entries = (await this.library?.list()) ?? [];
    if (this.selectedId && !this.entries.some((e) => e.id === this.selectedId)) {
      this.selectedId = undefined;
      this.events = [];
    }
    this.update();
  }
  private ensureIdle() {
    if (this.pending || this.recording)
      throw new Error('Stop tracking before replacing the current timeline.');
  }
  async start(root: string) {
    this.ensureIdle();
    this.pending = true;
    const token = ++this.token;
    try {
      const [nodePath, claude] = await Promise.all([binary(root, 'node'), binary(root, 'claude')]);
      const ok = await v.window.showWarningMessage(
        'Track a new Claude Code session?',
        {
          modal: true,
          detail:
            'Launch the interactive CLI with temporary, passive tool hooks. Requires support for command hooks with args. Only minimized events are kept in memory until you explicitly save. Raw inputs, file contents and tool output are discarded. Coverage is partial. Claude uses its own network and permissions. The current timeline will be replaced.\n\n' +
            claude +
            '\n' +
            nodePath,
        },
        'Launch and track',
      );
      if (!ok || token !== this.token) return;
      const observer = await startObserver({
        root,
        nodePath,
        hookPath: this.context.asAbsolutePath('dist/hook.cjs'),
        onEvent: (e) => {
          if (token !== this.token) return;
          this.events.push(e);
          this.timer ??= setTimeout(() => {
            this.timer = undefined;
            this.update();
          }, 200);
        },
      });
      if (token !== this.token) {
        await observer.dispose();
        return;
      }
      this.observer = observer;
      try {
        this.terminal = v.window.createTerminal({
          name: 'DeepReview · Claude',
          shellPath: claude,
          shellArgs: ['--settings', observer.settingsPath],
          cwd: root,
          env: { NODE_OPTIONS: null, NODE_PATH: null, ELECTRON_RUN_AS_NODE: null },
        });
        this.events = [];
        this.selectedId = undefined;
        this.source = 'observer';
        this.terminal.show();
      } catch {
        await this.stop();
        throw new Error('Could not start the Claude terminal.');
      }
    } finally {
      this.pending = false;
      this.update();
    }
  }
  async stop() {
    this.token++;
    clearTimeout(this.timer);
    this.timer = undefined;
    const previous = this.observer;
    this.observer = undefined;
    this.terminal = undefined;
    this.update();
    await previous?.dispose();
  }
  async transfer(action: 'backup' | 'restore') {
    const library = this.library;
    if (!library) throw new Error('Local workspace storage is unavailable.');
    if (this.transferring) throw new Error('Finish the current library transfer first.');
    this.transferring = true;
    this.update();
    try {
      const filters = { 'Encrypted DeepReview backup': ['drb'] };
      if (action === 'backup') {
        const uri = await v.window.showSaveDialog({
          title: 'Back up saved sessions to a new encrypted file',
          filters,
        });
        if (!uri) return;
        if (uri.scheme !== 'file' || uri.authority) throw new Error('Choose a local backup destination.');
        if (
          !(await v.window.showWarningMessage(
            'Back up all saved sessions?',
            {
              modal: true,
              detail:
                'Only the original workspace with its VS Code secret key can restore this backup. Store it privately outside the repository. Delete it separately when no longer needed.\n\n' +
                uri.fsPath,
            },
            'Create backup',
          ))
        )
          return;
        const data = await library.backup();
        await writeBackup(uri.fsPath, data);
        void v.window.showInformationMessage('Encrypted DeepReview backup saved. The key stays in VS Code.');
      } else {
        const selected = await v.window.showOpenDialog({
          title: 'Restore a DeepReview backup',
          filters,
          canSelectMany: false,
          canSelectFolders: false,
        });
        const uri = selected?.[0];
        if (!uri) return;
        if (uri.scheme !== 'file' || uri.authority) throw new Error('Select a local backup file.');
        const data = await readBackup(uri.fsPath);
        if (
          !(await v.window.showWarningMessage(
            'Restore missing saved sessions?',
            {
              modal: true,
              detail:
                'This may bring back deleted sessions. Identical or expired sessions are skipped. Nothing is overwritten. Original expiry dates still apply.\n\n' +
                uri.fsPath,
            },
            'Restore sessions',
          ))
        )
          return;
        const result = await library.restore(data);
        void v.window.showInformationMessage(
          'DeepReview restored ' + result.restored + ' sessions and skipped ' + result.skipped + '.',
        );
      }
    } finally {
      this.transferring = false;
      this.update();
      await this.refresh();
    }
  }
  async importLog() {
    this.ensureIdle();
    const choice = await v.window.showOpenDialog({
      title: 'Load a minimized DeepReview JSONL session',
      canSelectMany: false,
      canSelectFolders: false,
      filters: { 'Minimized activity': ['jsonl'] },
    });
    if (!choice) return;
    const uri = choice[0];
    if (uri.scheme !== 'file') throw new Error('Select a local JSONL file.');
    const stat = await lstat(uri.fsPath);
    if (!stat.isFile() || stat.size > MAX_IMPORT_BYTES)
      throw new Error('Choose a regular JSONL file up to 1 MiB.');
    const handle = await open(uri.fsPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const data = Buffer.alloc(MAX_IMPORT_BYTES + 1);
      const { bytesRead } = await handle.read(data);
      if (bytesRead !== stat.size) throw new Error('The activity file changed or is too large.');
      const events = parseActivityJsonl(data.toString('utf8', 0, bytesRead));
      this.ensureIdle();
      this.selectedId = undefined;
      this.source = 'import';
      this.events = events;
      this.update();
    } finally {
      await handle.close();
    }
  }
  async action(action: string, id: string) {
    if (this.transferring && ['save', 'deleteSession'].includes(action))
      throw new Error('Finish the current library transfer first.');
    const entry = this.entries.find((e) => e.id === id);
    if (action === 'save') {
      this.ensureIdle();
      if (!this.library || !this.events.length || this.source === 'sample') return;
      const current = this.events;
      if (
        !(await v.window.showInformationMessage(
          'Save this minimized session on this device?',
          {
            modal: true,
            detail:
              'Encrypted with a key held by VS Code. Retained for up to 30 days, with expiry checked when the library opens. Existing local backups may persist.',
          },
          'Save locally',
        ))
      )
        return;
      this.ensureIdle();
      if (this.events !== current) return;
      const saved = await this.library.save(this.source, current);
      if (this.events === current) this.selectedId = saved.id;
      await this.refresh();
      void v.window.showInformationMessage('Session saved in the local DeepReview library.');
    } else if (action === 'forget') {
      this.ensureIdle();
      this.events = [];
      this.selectedId = undefined;
      this.source = 'observer';
      this.update();
    } else if (entry && action === 'openSession') {
      this.ensureIdle();
      this.selectedId = id;
      this.events = entry.events;
      this.source = entry.source;
      this.update();
    } else if (entry && action === 'deleteSession') {
      if (
        !(await v.window.showWarningMessage('Delete this saved activity session?', { modal: true }, 'Delete'))
      )
        return;
      await this.library?.remove(id);
      await this.refresh();
    } else if (action === 'export' && this.events.length) {
      this.ensureIdle();
      const events = this.events;
      const uri = await v.window.showSaveDialog({
        title: 'Export minimized activity as unencrypted JSONL',
        filters: { JSONL: ['jsonl'] },
      });
      if (!uri || uri.scheme !== 'file') return;
      if (!/\.jsonl$/i.test(uri.fsPath)) throw new Error('Choose a new file ending in .jsonl.');
      const handle = await open(uri.fsPath, 'wx', 0o600);
      try {
        await handle.writeFile(events.map((e) => JSON.stringify(e)).join('\n') + '\n');
      } finally {
        await handle.close();
      }
    }
  }
}
