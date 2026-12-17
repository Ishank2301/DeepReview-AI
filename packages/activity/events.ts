// Closed pilot contract, kept in sync with docs/blueprint/contracts/event.schema.json.
// Only flat records are accepted. Never include a rejected field or value in an error.
const fields = {
  source: ['claude.hook', 'claude.otel', 'local.snapshot', 'local.validator', 'collector'],
  kind: ['tool', 'permission', 'change', 'check', 'gap'],
  action: [
    'read',
    'write',
    'edit',
    'shell',
    'instructions',
    'mcp',
    'other',
    'snapshot',
    'validate',
    'capture',
  ],
  phase: [
    'proposed',
    'started',
    'completed',
    'failed',
    'interrupted',
    'requested',
    'accepted',
    'rejected',
    'dismissed',
    'unknown',
    'observed',
    'passed',
    'skipped',
  ],
  target: [
    'source',
    'docs',
    'instructions',
    'tests',
    'dependency',
    'configuration',
    'sensitive',
    'other',
    'unknown',
  ],
  command_family: ['test', 'build', 'git', 'package', 'other', null],
  decision_source: [
    'user_temporary',
    'user_permanent',
    'user_reject',
    'user_abort',
    'config',
    'hook',
    'auto',
    null,
  ],
  quality: ['reported', 'observed'],
} as const;
type Fields = typeof fields;
export type ActivityEvent = { -readonly [K in keyof Fields]: Fields[K][number] } & {
  v: 1;
  id: string;
  workspace: string;
  session: string;
  launch: string;
  actor: string;
  received_at: string;
  source_at: string | null;
  seq: number | null;
  call: string | null;
  alias: string | null;
  exit_code: number | null;
  duration_ms: number | null;
};

export const MAX_EVENTS = 1000;
export const MAX_IMPORT_BYTES = 1024 * 1024;
const idKeys = ['id', 'workspace', 'session', 'launch', 'actor', 'call', 'alias'] as const;
const keys = [
  ...idKeys,
  ...Object.keys(fields),
  'v',
  'received_at',
  'source_at',
  'seq',
  'exit_code',
  'duration_ms',
];
function timestamp(x: unknown): boolean {
  if (typeof x !== 'string' || x.length > 40) return false;
  const m =
    /^(\d{4})-(\d\d)-(\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.exec(
      x,
    );
  if (!m || !Number.isFinite(Date.parse(x))) return false;
  // Date.parse silently rolls some invalid calendar days into the next month.
  return new Date(x.slice(0, 10) + 'T00:00:00Z').getUTCDate() === Number(m[3]);
}

export function isActivityEvent(raw: unknown): raw is ActivityEvent {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(raw, k))
  )
    return false;
  const e = raw as ActivityEvent;
  if (e.v !== 1 || !timestamp(e.received_at) || (e.source_at !== null && !timestamp(e.source_at)))
    return false;
  for (const k of idKeys) {
    const s = e[k];
    if ((k === 'call' || k === 'alias') && s === null) continue;
    if (typeof s !== 'string' || !/^[A-Z][A-Z0-9]{1,31}$/.test(s)) return false;
  }
  for (const k of Object.keys(fields) as (keyof Fields)[]) {
    if (!(fields[k] as readonly unknown[]).includes(e[k])) return false;
  }
  for (const n of [e.seq, e.duration_ms]) if (n !== null && (!Number.isSafeInteger(n) || n < 0)) return false;
  if (
    e.exit_code !== null &&
    (!Number.isSafeInteger(e.exit_code) ||
      !['completed', 'passed', 'failed', 'interrupted'].includes(e.phase))
  )
    return false;
  if (e.target === 'sensitive' && e.alias !== null) return false;
  if (e.action !== 'shell' && e.command_family !== null) return false;
  if (!['accepted', 'rejected', 'dismissed'].includes(e.phase) && e.decision_source !== null) return false;
  if (e.kind === 'tool' || e.kind === 'permission') {
    if (
      e.quality !== 'reported' ||
      !['claude.hook', 'claude.otel'].includes(e.source) ||
      ['snapshot', 'validate', 'capture'].includes(e.action)
    )
      return false;
    if (e.kind === 'tool') {
      return ['proposed', 'started', 'completed', 'failed', 'unknown', 'interrupted'].includes(e.phase);
    }
    if (e.exit_code !== null) return false;
    switch (e.phase) {
      case 'requested':
        return e.source === 'claude.hook' && !e.call;
      case 'accepted':
        return (
          e.source === 'claude.otel' &&
          !!e.call &&
          ['config', 'hook', 'user_permanent', 'user_temporary'].includes(e.decision_source ?? '')
        );
      case 'rejected':
        return (
          !!e.call &&
          (e.source === 'claude.hook'
            ? e.decision_source === 'auto'
            : ['config', 'hook', 'user_reject', 'auto'].includes(e.decision_source ?? ''))
        );
      case 'dismissed':
        return e.source === 'claude.otel' && !!e.call && e.decision_source === 'user_abort';
      case 'unknown':
        return true;
      default:
        return false;
    }
  }
  if (e.quality !== 'observed' || e.call !== null) return false;
  switch (e.kind) {
    case 'change':
      return e.source === 'local.snapshot' && e.action === 'snapshot' && e.phase === 'observed';
    case 'check':
      return (
        e.source === 'local.validator' &&
        e.action === 'validate' &&
        ['passed', 'failed', 'skipped', 'unknown'].includes(e.phase)
      );
    case 'gap':
      return (
        e.source === 'collector' && e.action === 'capture' && ['unknown', 'interrupted'].includes(e.phase)
      );
  }
}

/** A malformed hook can be linked to its launch but has no trustworthy session ID.
 * Keep this distinction when an exported launch is read back from disk. */
export function sameActivityScope(events: readonly ActivityEvent[]): boolean {
  const first = events.find((e) => e.kind !== 'gap') ?? events[0];
  return events.every(
    (e) =>
      e.workspace === first.workspace &&
      (e.session === first.session || (e.kind === 'gap' && e.launch === first.launch)),
  );
}

/** Strict JSONL for a single session. Do not import arbitrary provider transcripts. */
export function parseActivityJsonl(text: string): ActivityEvent[] {
  if (Buffer.byteLength(text) > MAX_IMPORT_BYTES) throw new Error('Activity import exceeds 1 MiB.');
  const lines = text
    .replace(/^\uFEFF/, '')
    .replace(/\r?\n$/, '')
    .split(/\r?\n/);
  if (lines.length > MAX_EVENTS) throw new Error('Activity import exceeds 1,000 rows.');
  const events = new Map<string, ActivityEvent>();
  const aliases = new Map<string, string>();
  for (const [i, line] of lines.entries()) {
    const invalid = new Error(
      'Invalid or conflicting activity at line ' + (i + 1) + '. Expected minimized v1 JSONL.',
    );
    if (!line.trim() || line.length > 4096) throw invalid;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      throw invalid;
    }
    if (!isActivityEvent(event)) throw invalid;
    // JSON.parse otherwise silently accepts duplicate keys. The schema allows only scalar values.
    const tokens = line.match(/"(?:[^"\\]|\\.)*"(?:\s*:)?/g) ?? [];
    if (tokens.filter((t) => t.endsWith(':')).length !== keys.length) throw invalid;
    // Uppercase data can still contain names or secrets. Keep only short numbered
    // fixture handles. Re-alias everything else consistently within the import.
    for (const k of idKeys) {
      const value: string | null = event[k];
      if (value === null || /^[A-Z]\d{1,6}$/.test(value) || (k === 'actor' && value === 'LOCAL')) continue;
      const key = k + '/' + value;
      if (!aliases.has(key)) aliases.set(key, 'PX' + aliases.size);
      event[k] = aliases.get(key)!;
    }
    const previous = events.get(event.id);
    if (
      previous &&
      keys.some(
        (k) => previous[k as keyof ActivityEvent] !== (event as ActivityEvent)[k as keyof ActivityEvent],
      )
    ) {
      throw invalid;
    }
    events.set(event.id, event);
  }
  const result = [...events.values()];
  if (!sameActivityScope(result)) throw new Error('Expected one workspace and session per activity import.');
  return result;
}

function subject(e: ActivityEvent): string {
  if (e.action === 'shell')
    return e.command_family && e.command_family !== 'other' ? e.command_family + ' command' : 'shell command';
  const action = {
    snapshot: 'file change',
    validate: 'validation',
    instructions: 'instructions loaded',
    capture: 'capture gap',
    read: 'read',
    write: 'write',
    edit: 'edit',
    mcp: 'MCP tool',
    other: 'other tool',
  }[e.action];
  return e.target === 'unknown' || e.action === 'instructions' ? action : action + ' · ' + e.target;
}

function fact(e: ActivityEvent): string {
  if (e.kind === 'permission') {
    const decision = e.phase === 'requested' ? 'requested (unlinked, decision unknown)' : e.phase;
    return (
      'permission ' + decision + (e.decision_source ? ' via ' + e.decision_source : '') + ' for ' + subject(e)
    );
  }
  return subject(e) + ' · ' + e.phase + (e.exit_code === null ? '' : ' · exit ' + e.exit_code);
}

export function describeActivity(e: ActivityEvent): string {
  return [
    e.id,
    fact(e),
    e.alias,
    e.call,
    e.quality,
    e.source,
    e.duration_ms === null ? '' : e.duration_ms + ' ms',
  ]
    .filter(Boolean)
    .join(' · ');
}

function sentence(e: ActivityEvent): string {
  if (e.kind === 'gap') return 'A capture gap left part of this session unknown.';
  if (e.kind === 'permission') {
    const tool = subject(e).split(' · ')[0];
    if (e.phase === 'requested')
      return 'The agent requested permission for a ' + tool + '. No matching ID, decision unknown.';
    if (e.decision_source === 'user_reject')
      return 'The provider reported that the user declined a ' + tool + '.';
    if (e.decision_source === 'user_abort')
      return 'The provider reported a dismissed permission prompt for a ' + tool + '.';
    return (
      'Reported permission for ' +
      tool +
      ' · ' +
      e.phase +
      ' (' +
      (e.decision_source ?? 'unknown source') +
      ').'
    );
  }
  if (e.kind === 'change') return 'A file change was recorded locally. Authorship is unconfirmed.';
  if (e.kind === 'check') return 'Recorded validation result · ' + e.phase + '.';
  if (e.action === 'shell' && e.phase === 'completed' && e.exit_code === null)
    return 'The ' + subject(e) + ' tool reported completion without an exit status.';
  if (e.phase === 'completed' && ['read', 'write', 'edit'].includes(e.action)) {
    const category = e.target === 'docs' ? 'documentation' : e.target === 'source' ? 'source code' : e.target;
    const verb = e.action === 'read' ? 'reading' : e.action === 'write' ? 'writing' : 'editing';
    return 'The agent reported ' + verb + ' ' + category + '.';
  }
  return 'Reported ' + fact(e) + '.';
}

/** Count records by evidence type. Never pair permission prompts to calls by order. */
export function summarizeActivity(events: readonly ActivityEvent[]): string {
  if (!events.length) return 'No activity recorded. Tool usage and permissions are unknown.';
  const groups = new Map<string, string[]>();
  const key = (e: ActivityEvent) => [e.workspace, e.launch, e.session, e.actor, e.call].join('/');
  const answered = new Set(
    events
      .filter(
        (e) =>
          e.call &&
          ((e.kind === 'tool' && ['completed', 'failed', 'interrupted'].includes(e.phase)) ||
            (e.kind === 'permission' && ['rejected', 'dismissed'].includes(e.phase))),
      )
      .map(key),
  );
  for (const e of events) {
    if ((e.phase === 'proposed' || e.phase === 'started') && e.call && answered.has(key(e))) continue;
    const label = sentence(e);
    const ids = groups.get(label) ?? [];
    ids.push(e.id);
    groups.set(label, ids);
  }
  const priority = (s: string) =>
    /gap|failed|interrupted/.test(s) ? 0 : /permission|declined/.test(s) ? 1 : 2;
  const summary = [...groups]
    .sort(([a], [b]) => priority(a) - priority(b))
    .slice(0, 9)
    .map(
      ([label, ids]) =>
        label +
        (ids.length > 1 ? ' (' + ids.length + ' events)' : '') +
        ' [' +
        ids.slice(0, 2).join(', ') +
        (ids.length > 2 ? ', …' : '') +
        ']',
    );
  if (groups.size > summary.length) summary.push('More evidence in the timeline.');
  if (!events.some((e) => e.kind === 'permission' && e.decision_source))
    summary.push('No permission decisions recorded.');
  if (
    events.some((e) => e.action === 'shell' && e.command_family === 'test') &&
    !events.some((e) => e.kind === 'check')
  ) {
    summary.push('Test results unverified.');
  }
  return summary.join(' • ');
}
